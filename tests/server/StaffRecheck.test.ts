import { GameType } from "@openfront/engine-api/game/GameTypes";
import { createGameWireContext } from "@openfront/shared/ZbinWire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GamePhase } from "../../src/server/GameServer";
import {
  reattachThenRecheckStaff,
  type StaffLookup,
} from "../../src/server/StaffRecheck";
import {
  cid,
  makeClient,
  makeGame,
  makeMockWs,
  mockWsOf,
} from "../util/GameServerHarness";

// A staff player's pre-start reconnect: reattached at once, as every other
// reconnect is, then the account is looked up in the background. A tag turned
// off since the first join (or a failed lookup) takes the tag and the staff
// trackers away from that lobby entry, and never adds anything.

const HOST = "host-pid";
const TOKEN = "token";

const staffCard = () =>
  ({
    background: "bg",
    trackers: [
      { stat: "cases_reviewed", value: 9 },
      { stat: "players_banned", value: 4 },
      { stat: "wins", value: 1 },
    ],
  }) as any;

const staffClient = (tag: string, persistentID: string) =>
  makeClient({
    clientID: cid(tag),
    persistentID,
    cosmetics: { staff: "lead_mod" } as any,
    card: staffCard(),
  });

// A lookup the test answers when it chooses.
function heldLookup() {
  let answer!: (r: Awaited<ReturnType<StaffLookup>>) => void;
  const lookup = vi.fn<StaffLookup>(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  return { lookup, answer: (r: Awaited<ReturnType<StaffLookup>>) => answer(r) };
}

const account = (showStaffTag: boolean) =>
  ({
    type: "success",
    response: { player: { staffRole: "lead_mod", showStaffTag } },
  }) as any;

const lobbyInfos = (ws: ReturnType<typeof makeMockWs>) =>
  ws.sent().filter((m) => m.type === "lobby_info").length;

function privateLobby() {
  const game = makeGame({
    creatorPersistentID: HOST,
    config: { gameType: GameType.Private },
  });
  const host = staffClient("host", HOST);
  const guest = makeClient({ clientID: cid("guest"), persistentID: "g-pid" });
  game.joinClient(host);
  game.joinClient(guest);
  return { game, host, guest };
}

function reconnect(
  game: ReturnType<typeof makeGame>,
  lookup: StaffLookup,
  opts: { needsStaffRecheck?: boolean; token?: string | null } = {},
) {
  const ws = makeMockWs();
  const result = reattachThenRecheckStaff({
    rejoin: () => game.rejoinClient(ws as any, HOST),
    game,
    persistentID: HOST,
    needsStaffRecheck: opts.needsStaffRecheck ?? true,
    token: opts.token === undefined ? TOKEN : opts.token,
    lookup,
  });
  return { ws, ...result };
}

describe("reattachThenRecheckStaff", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("keeps a private lobby open when its staff host refreshes and the lookup stalls", async () => {
    const { game, host, guest } = privateLobby();
    const oldWs = mockWsOf(host);
    const { lookup } = heldLookup();

    const { ws, reattached } = reconnect(game, lookup);

    // Reattached before the lookup has answered.
    expect(reattached).toBe(true);
    expect(lookup).toHaveBeenCalledWith(TOKEN);
    expect(host.ws).toBe(ws);

    // The old socket's close arrives while the lookup is still out.
    await oldWs.trigger("close");

    expect(game.phase()).not.toBe(GamePhase.Finished);
    expect(mockWsOf(guest).close).not.toHaveBeenCalled();
    expect(ws.close).not.toHaveBeenCalled();
  });

  it("removes the tag and staff trackers, and re-sends the lobby, once the lookup says the tag is off", async () => {
    const { game, host, guest } = privateLobby();
    const { lookup, answer } = heldLookup();
    const { recheck } = reconnect(game, lookup);
    const before = lobbyInfos(mockWsOf(guest));

    answer(account(false));
    expect(await recheck).toBe(true);

    expect(host.cosmetics?.staff).toBeUndefined();
    expect(host.card?.trackers.map((t) => t.stat)).toEqual(["wins"]);
    expect(lobbyInfos(mockWsOf(guest))).toBe(before + 1);
  });

  it("changes nothing when the tag is still on", async () => {
    const { game, host, guest } = privateLobby();
    const { lookup, answer } = heldLookup();
    const { recheck } = reconnect(game, lookup);
    const before = lobbyInfos(mockWsOf(guest));

    answer(account(true));
    expect(await recheck).toBe(false);

    expect(host.cosmetics?.staff).toBe("lead_mod");
    expect(host.card?.trackers).toHaveLength(3);
    expect(lobbyInfos(mockWsOf(guest))).toBe(before);
  });

  it.each([
    ["an API error", async () => ({ type: "error", message: "502" }) as const],
    [
      "an Unauthorized answer",
      async () => ({ type: "error", status: 401, message: "401" }) as const,
    ],
    [
      "a lookup that throws",
      async () => {
        throw new Error("network");
      },
    ],
  ])("hides staff after %s, and never closes the socket", async (_, fn) => {
    const { game, host, guest } = privateLobby();
    const { ws, recheck } = reconnect(game, vi.fn<StaffLookup>(fn as any));

    expect(await recheck).toBe(true);

    expect(host.cosmetics?.staff).toBeUndefined();
    expect(host.card?.trackers.map((t) => t.stat)).toEqual(["wins"]);
    expect(ws.close).not.toHaveBeenCalled();
    expect(mockWsOf(guest).close).not.toHaveBeenCalled();
    expect(game.phase()).not.toBe(GamePhase.Finished);
  });

  it("reports a failed lookup, and survives a logger that throws", async () => {
    const { game, host } = privateLobby();
    const ws = makeMockWs();
    const onError = vi.fn(() => {
      throw new Error("logger down");
    });
    const { recheck } = reattachThenRecheckStaff({
      rejoin: () => game.rejoinClient(ws as any, HOST),
      game,
      persistentID: HOST,
      needsStaffRecheck: true,
      token: TOKEN,
      lookup: async () => ({ type: "error", message: "502 Bad Gateway" }),
      onError,
    });

    expect(await recheck).toBe(true);
    expect(onError).toHaveBeenCalledWith("502 Bad Gateway");
    expect(host.cosmetics?.staff).toBeUndefined();
  });

  it("changes nothing for a player kicked while the lookup was out", async () => {
    const { game, host } = privateLobby();
    const { lookup, answer } = heldLookup();
    const { recheck } = reconnect(game, lookup);

    game.kickClient(host.clientID);
    answer(account(false));
    expect(await recheck).toBe(false);
    expect(host.cosmetics?.staff).toBe("lead_mod");
  });

  it("changes nothing once the game has ended", async () => {
    const { game, host } = privateLobby();
    const { lookup, answer } = heldLookup();
    const { recheck } = reconnect(game, lookup);

    await game.end();
    answer(account(false));
    expect(await recheck).toBe(false);
    expect(host.cosmetics?.staff).toBe("lead_mod");
  });

  it("hides staff without a lookup when the reconnect has no account token", async () => {
    const { game, host } = privateLobby();
    const lookup = vi.fn<StaffLookup>();
    const { recheck } = reconnect(game, lookup, { token: null });

    expect(await recheck).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
    expect(host.cosmetics?.staff).toBeUndefined();
  });

  it("leaves a newer record for the same account alone", async () => {
    // Not the host, so the lobby stays open when the first record leaves.
    const game = makeGame({ config: { gameType: GameType.Private } });
    const first = staffClient("first", HOST);
    game.joinClient(first);
    const { lookup, answer } = heldLookup();
    const { ws, recheck } = reconnect(game, lookup);

    // The reattached socket drops (the record is forgotten), and a fresh
    // admission for the same account takes its place with the tag shown.
    await ws.trigger("close");
    const second = staffClient("second", HOST);
    expect(game.joinClient(second)).toBe("joined");

    answer(account(false));
    expect(await recheck).toBe(false);

    expect(second.cosmetics?.staff).toBe("lead_mod");
    expect(second.card?.trackers).toHaveLength(3);
  });

  it("still removes staff during prestart, before the start message is built", async () => {
    const { game, host, guest } = privateLobby();
    const { lookup, answer } = heldLookup();
    const { recheck } = reconnect(game, lookup);

    game.prestart();
    answer(account(false));
    expect(await recheck).toBe(true);
    expect(host.cosmetics?.staff).toBeUndefined();

    game.start();
    const ctx = createGameWireContext([
      { clientID: host.clientID },
      { clientID: guest.clientID },
    ]);
    const start = mockWsOf(guest)
      .sent(ctx)
      .find((m) => m.type === "start");
    if (start?.type !== "start") throw new Error("no start frame");
    const entry = start.gameStartInfo.players.find(
      (p) => p.clientID === host.clientID,
    );
    expect(entry?.cosmetics?.staff).toBeUndefined();
    expect(entry?.card?.trackers.map((t) => t.stat)).toEqual(["wins"]);
  });

  it("changes nothing once the start message has been built", async () => {
    const { game, host } = privateLobby();
    const { lookup, answer } = heldLookup();
    const { recheck } = reconnect(game, lookup);

    game.prestart();
    game.start();
    answer(account(false));
    expect(await recheck).toBe(false);

    expect(host.cosmetics?.staff).toBe("lead_mod");
    expect(host.card?.trackers).toHaveLength(3);
  });

  it("makes no lookup for a reconnect that needs no staff recheck", () => {
    const { game } = privateLobby();
    const lookup = vi.fn<StaffLookup>();

    const { reattached, recheck } = reconnect(game, lookup, {
      needsStaffRecheck: false,
    });

    expect(reattached).toBe(true);
    expect(recheck).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  });

  it("makes no lookup when the reconnect could not reattach", () => {
    const game = makeGame({ config: { gameType: GameType.Private } });
    const lookup = vi.fn<StaffLookup>();

    const { reattached, recheck } = reconnect(game, lookup);

    expect(reattached).toBe(false);
    expect(recheck).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  });
});
