import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameManager } from "../../src/server/GameManager";
import { rejoinOrClose } from "../../src/server/Rejoin";
import type { StaffLookup } from "../../src/server/StaffRecheck";
import {
  cid,
  makeClient,
  makeMockWs,
  mockLogger,
  mockWsOf,
  startGame,
} from "../util/GameServerHarness";

// A rejoin the worker cannot place is routine (mostly a tab rejoining after
// its game ended), so it must not log at warn: at warn it was a quarter of
// prod game-server warn volume and read as a rising fault.
describe("rejoinOrClose", () => {
  let log: any;
  let gm: GameManager;

  beforeEach(() => {
    vi.useFakeTimers();
    log = mockLogger();
    gm = new GameManager(log);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("closes with GameNotFound and logs at info when the game is gone", () => {
    const ws = makeMockWs();
    void rejoinOrClose(gm, log, 3, ws as any, "p1-pid", cid("gone"), 0);

    expect(ws.close).toHaveBeenCalledWith(
      CloseCode.GameNotFound,
      CloseReason.GameNotFound,
    );
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(
      `game ${cid("gone")} not found on worker 3`,
      { gameID: cid("gone") },
    );
  });

  it("reports an ended game not yet pruned as not found", async () => {
    const gameID = cid("ended");
    const game = gm.createGame(gameID, undefined)!;
    game.joinClient(
      makeClient({ clientID: cid("p1"), persistentID: "p1-pid" }),
    );
    await game.end();
    const ws = makeMockWs();
    void rejoinOrClose(gm, log, 3, ws as any, "p1-pid", gameID, 0);

    expect(ws.close).toHaveBeenCalledWith(
      CloseCode.GameNotFound,
      CloseReason.GameNotFound,
    );
    expect(log.info).toHaveBeenCalledWith(
      `game ${gameID} not found on worker 3`,
      { gameID },
    );
  });

  it("says the client is not in the game when the game exists", () => {
    const gameID = cid("live");
    gm.createGame(gameID, undefined);
    const ws = makeMockWs();
    void rejoinOrClose(gm, log, 3, ws as any, "stranger-pid", gameID, 0);

    expect(ws.close).toHaveBeenCalledWith(
      CloseCode.GameNotFound,
      CloseReason.GameNotFound,
    );
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(
      `rejoining client not in game ${gameID}`,
      { gameID },
    );
  });

  it("hands the socket over without closing it when the client is in the game", () => {
    const gameID = cid("live");
    const game = gm.createGame(gameID, undefined)!;
    game.joinClient(
      makeClient({ clientID: cid("p1"), persistentID: "p1-pid" }),
    );
    const ws = makeMockWs();
    void rejoinOrClose(gm, log, 3, ws as any, "p1-pid", gameID, 0);

    expect(ws.close).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalledWith(
      expect.stringContaining("not found on worker"),
      expect.anything(),
    );
  });
});

// A "rejoin" message (a network blip, no refresh) runs the same staff recheck
// as a reconnecting join: a staff player who turned "Show staff tag" off loses
// the tag and the staff trackers once the lookup answers.
describe("rejoinOrClose staff recheck", () => {
  let log: any;
  let gm: GameManager;
  const gameID = cid("staff");

  beforeEach(() => {
    vi.useFakeTimers();
    log = mockLogger();
    gm = new GameManager(log);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const staffClient = () =>
    makeClient({
      clientID: cid("mod"),
      persistentID: "mod-pid",
      cosmetics: { staff: "mod" } as any,
      card: {
        background: "bg",
        trackers: [
          { stat: "cases_reviewed", value: 9 },
          { stat: "players_banned", value: 4 },
          { stat: "wins", value: 1 },
        ],
      } as any,
    });

  const account = (showStaffTag: boolean) =>
    ({
      type: "success",
      response: { player: { staffRole: "mod", showStaffTag } },
    }) as any;

  function lobby() {
    const game = gm.createGame(gameID, undefined)!;
    const mod = staffClient();
    const other = makeClient({ clientID: cid("other"), persistentID: "o-pid" });
    game.joinClient(mod);
    game.joinClient(other);
    return { game, mod, other };
  }

  const rejoin = (
    persistentID: string,
    lookup: StaffLookup,
    token: string | null = "tok",
    id = gameID,
  ) => {
    const ws = makeMockWs();
    const recheck = rejoinOrClose(gm, log, 3, ws as any, persistentID, id, 0, {
      token,
      lookup,
    });
    return { ws, recheck };
  };

  const lobbyInfos = (client: ReturnType<typeof makeClient>) =>
    mockWsOf(client)
      .sent()
      .filter((m) => m.type === "lobby_info").length;

  it("removes the tag and staff trackers and re-sends the lobby when the tag is off", async () => {
    const { mod, other } = lobby();
    const lookup = vi.fn<StaffLookup>(async () => account(false));
    const before = lobbyInfos(other);

    const { ws, recheck } = rejoin("mod-pid", lookup);

    expect(mod.ws).toBe(ws);
    expect(ws.close).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalledWith("tok");
    expect(await recheck).toBe(true);
    expect(mod.cosmetics?.staff).toBeUndefined();
    expect(mod.card?.trackers.map((t) => t.stat)).toEqual(["wins"]);
    expect(lobbyInfos(other)).toBe(before + 1);
  });

  it("changes nothing when the tag is still on", async () => {
    const { mod, other } = lobby();
    const before = lobbyInfos(other);

    const { recheck } = rejoin(
      "mod-pid",
      vi.fn<StaffLookup>(async () => account(true)),
    );

    expect(await recheck).toBe(false);
    expect(mod.cosmetics?.staff).toBe("mod");
    expect(mod.card?.trackers).toHaveLength(3);
    expect(lobbyInfos(other)).toBe(before);
  });

  it("hides staff without a lookup when the rejoin has no account token", async () => {
    const { mod } = lobby();
    const lookup = vi.fn<StaffLookup>();

    const { recheck } = rejoin("mod-pid", lookup, null);

    expect(await recheck).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
    expect(mod.cosmetics?.staff).toBeUndefined();
  });

  it("makes no lookup for a player who isn't staff", () => {
    lobby();
    const lookup = vi.fn<StaffLookup>();

    const { ws, recheck } = rejoin("o-pid", lookup);

    expect(recheck).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    expect(ws.close).not.toHaveBeenCalled();
  });

  it("still rechecks during prestart, before the start message is built", async () => {
    const { game, mod } = lobby();
    game.prestart();
    const lookup = vi.fn<StaffLookup>(async () => account(false));

    const { recheck } = rejoin("mod-pid", lookup);

    expect(lookup).toHaveBeenCalledOnce();
    expect(await recheck).toBe(true);
    expect(mod.cosmetics?.staff).toBeUndefined();
  });

  it("makes no lookup once the game has started", () => {
    const { game, mod } = lobby();
    startGame(game);
    const lookup = vi.fn<StaffLookup>();

    const { recheck } = rejoin("mod-pid", lookup);

    expect(recheck).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    expect(mod.cosmetics?.staff).toBe("mod");
  });

  it("still closes with GameNotFound, and makes no lookup, when the game is missing", () => {
    const lookup = vi.fn<StaffLookup>();

    const { ws, recheck } = rejoin("mod-pid", lookup, "tok", cid("gone"));

    expect(recheck).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    expect(ws.close).toHaveBeenCalledWith(
      CloseCode.GameNotFound,
      CloseReason.GameNotFound,
    );
  });

  it("still closes with GameNotFound, and makes no lookup, when the game has ended", async () => {
    const { game } = lobby();
    await game.end();
    const lookup = vi.fn<StaffLookup>();

    const { ws, recheck } = rejoin("mod-pid", lookup);

    expect(recheck).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    expect(ws.close).toHaveBeenCalledWith(
      CloseCode.GameNotFound,
      CloseReason.GameNotFound,
    );
  });
});
