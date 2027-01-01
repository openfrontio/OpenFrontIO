import { GameType } from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { UserMeResponseSchema } from "@openfront/shared/ApiSchemas";
import {
  LevelBadge,
  packLevelBadge,
  unpackLevelBadge,
} from "@openfront/shared/LevelBadgeWire";
import { GameInfo, ServerMessage } from "@openfront/shared/WireSchemas";
import {
  decodeServerMessage,
  encodeServerMessage,
} from "@openfront/shared/ZbinWire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  decoyLevelBadge,
  decoyRandomFor,
  levelBadgeForPlayer,
  levelBadgeFromProgress,
} from "../../src/server/LevelBadge";
import { makeClient, makeGame } from "../util/GameServerHarness";

// The game server stamps each signed-in player's level onto the lobby roster
// from its own /users/@me lookup (Worker.ts join -> levelBadgeForPlayer ->
// Client.levelBadge -> NameVisibility.lobbyClients). Display-only.

const progress = {
  prestige: 2,
  level: 37,
  xpInLevel: 120,
  xpForNext: 900,
  lifetimeXp: 123456,
  legend: false,
  canPrestige: false,
};

function userMe(player: Record<string, unknown> = {}) {
  return UserMeResponseSchema.parse({
    user: { email: "player@example.com" },
    player: {
      publicId: "abc",
      adfree: false,
      unlimitedRanked: false,
      canCreatePublicLobbies: false,
      achievements: { singleplayerMap: [] },
      friends: [],
      subscription: null,
      ...player,
    },
  });
}

describe("levelBadgeFromProgress: stamping from /users/@me", () => {
  it("stamps level, prestige and legend from the response's progress", () => {
    expect(
      levelBadgeFromProgress(userMe({ progress }).player.progress),
    ).toEqual({ level: 37, prestige: 2, legend: false });
    expect(
      levelBadgeFromProgress(
        userMe({
          progress: { ...progress, level: 100, prestige: 10, legend: true },
        }).player.progress,
      ),
    ).toEqual({ level: 100, prestige: 10, legend: true });
  });

  it("stamps nothing when the response has no progress (progression off)", () => {
    expect(levelBadgeFromProgress(userMe().player.progress)).toBeUndefined();
  });

  it("stamps nothing for a malformed progress object", () => {
    // UserMeResponseSchema reads it as absent rather than failing the join.
    const me = userMe({ progress: { level: "ten" } });
    expect(levelBadgeFromProgress(me.player.progress)).toBeUndefined();
  });

  it("stamps nothing for values the wire cannot carry", () => {
    // The roster packs a badge into one integer (level 1..100, prestige
    // 0..10); anything outside that is dropped rather than sent wrong.
    for (const bad of [
      { level: 0 },
      { level: -1 },
      { level: 12.5 },
      { level: Number.NaN },
      { prestige: -1 },
      { prestige: 1.5 },
      { level: Number.MAX_SAFE_INTEGER + 2 },
      { level: 101 },
      { level: 128 },
      { prestige: 11 },
      { prestige: 16 },
    ]) {
      expect(levelBadgeFromProgress({ ...progress, ...bad })).toBeUndefined();
    }
  });

  it("stamps the edge values", () => {
    for (const edge of [
      { level: 1, prestige: 0, legend: false },
      { level: 100, prestige: 10, legend: true },
    ]) {
      expect(levelBadgeFromProgress({ ...progress, ...edge })).toEqual(edge);
    }
  });

  it("stamps nothing for a guest (no lookup at all)", () => {
    expect(levelBadgeFromProgress(undefined)).toBeUndefined();
  });
});

describe("levelBadgeForPlayer: hide my level", () => {
  it("parses /users/@me with and without levelHidden", () => {
    expect(userMe({ progress }).player.levelHidden).toBeUndefined();
    expect(userMe({ progress, levelHidden: true }).player.levelHidden).toBe(
      true,
    );
    expect(userMe({ progress, levelHidden: false }).player.levelHidden).toBe(
      false,
    );
  });

  it("reads a malformed levelHidden as hidden instead of failing the parse", () => {
    for (const bad of [null, "yes", "true", 1, 0, {}]) {
      const me = userMe({ progress, levelHidden: bad });
      expect(me.player.levelHidden).toBe(true);
      expect(me.player.progress).toBeDefined();
      // Fails closed: the real level is not sent for a setting that can't be read.
      expect(levelBadgeForPlayer(me.player, () => 0)).toEqual({
        level: 1,
        prestige: 0,
        legend: false,
      });
    }
  });

  it("stamps a made-up badge, not the real one, when the player hides their level", () => {
    const me = userMe({ progress, levelHidden: true });
    expect(levelBadgeForPlayer(me.player, () => 0)).toEqual({
      level: 1,
      prestige: 0,
      legend: false,
    });
  });

  it("stamps the badge when the level is shown", () => {
    const me = userMe({ progress, levelHidden: false });
    expect(levelBadgeForPlayer(me.player)).toEqual({
      level: 37,
      prestige: 2,
      legend: false,
    });
  });

  it("stamps the badge when an older API omits the setting", () => {
    expect(levelBadgeForPlayer(userMe({ progress }).player)).toEqual({
      level: 37,
      prestige: 2,
      legend: false,
    });
  });

  it("a real level 1 player keeps their badge, hidden or not", () => {
    const fresh = { ...progress, level: 1, prestige: 0, xpInLevel: 0 };
    const one = { level: 1, prestige: 0, legend: false };
    expect(levelBadgeForPlayer(userMe({ progress: fresh }).player)).toEqual(
      one,
    );
    // Rank 1 leaves only 1 to draw.
    expect(
      levelBadgeForPlayer(
        userMe({ progress: fresh, levelHidden: true }).player,
      ),
    ).toEqual(one);
  });

  it("still stamps nothing without progress, hidden or not", () => {
    expect(levelBadgeForPlayer(userMe().player)).toBeUndefined();
    expect(
      levelBadgeForPlayer(userMe({ levelHidden: false }).player),
    ).toBeUndefined();
  });

  it("a hidden player's entry carries a made-up badge on the wire, for anyone", () => {
    const game = makeGame({ config: { gameType: GameType.Private } });
    game.joinClient(
      makeClient({
        clientID: "hide0001",
        username: "Hider",
        publicId: "hide-pub",
        levelBadge: levelBadgeForPlayer(
          userMe({ progress, levelHidden: true }).player,
          () => 0,
        ),
      }),
    );
    game.joinClient(
      makeClient({ clientID: "peer0001", username: "Peer", publicId: "p-pub" }),
    );
    for (const viewer of ["hide0001", "peer0001"]) {
      const msg: ServerMessage = {
        type: "lobby_info",
        lobby: game.gameInfo(viewer),
        myClientID: viewer,
      };
      const back = decodeServerMessage(
        encodeServerMessage(msg, undefined),
        undefined,
      );
      if (back.type !== "lobby_info") throw new Error("wrong type");
      expect(badgeOf(back.lobby, "hide0001")).toEqual({
        level: 1,
        prestige: 0,
        legend: false,
      });
    }
  });
});

describe("decoy badge for a player who hides their level", () => {
  const real = (level: number, prestige: number, legend = false) => ({
    level,
    prestige,
    legend,
  });

  it("draws a rank from 1 up to the real one: above 100 means prestige", () => {
    // Level 34 at prestige 1 is rank 134.
    expect(decoyLevelBadge(real(34, 1), () => 0)).toEqual(real(1, 0));
    expect(decoyLevelBadge(real(34, 1), () => 99.5 / 134)).toEqual(
      real(100, 0),
    );
    expect(decoyLevelBadge(real(34, 1), () => 100.5 / 134)).toEqual(real(1, 1));
    expect(decoyLevelBadge(real(34, 1), () => 0.999999)).toEqual(real(34, 1));
  });

  it("never goes above the real rank or prestige 1, and never a legend", () => {
    for (const r of [real(1, 0), real(34, 1), real(100, 0), real(57, 4)]) {
      const rank = Math.min(r.prestige * 100 + r.level, 199);
      const seen = new Set<number>();
      for (let i = 0; i < 3000; i++) {
        const d = decoyLevelBadge(r);
        const dRank = d.prestige * 100 + d.level;
        expect(dRank).toBeGreaterThanOrEqual(1);
        expect(dRank).toBeLessThanOrEqual(rank);
        expect(d.level).toBeGreaterThanOrEqual(1);
        expect(d.level).toBeLessThanOrEqual(100);
        expect(d.legend).toBe(false);
        expect(packLevelBadge(d)).toBeDefined();
        seen.add(dRank);
      }
      expect(seen.size).toBeGreaterThan(Math.min(rank, 100) / 2);
    }
  });

  it("a higher prestige player draws from 1..199, prestige 0 or 1", () => {
    expect(decoyLevelBadge(real(57, 4), () => 0.999999)).toEqual(real(99, 1));
    expect(decoyLevelBadge(real(100, 10, true), () => 0.999999)).toEqual(
      real(99, 1),
    );
  });

  it("the same player in the same game gets the same badge on every join", () => {
    // A reconnect before the start joins them again from scratch.
    const hidden = userMe({ progress, levelHidden: true }).player;
    const first = levelBadgeForPlayer(
      hidden,
      decoyRandomFor("game0001", "p-1"),
    );
    for (let i = 0; i < 5; i++) {
      expect(
        levelBadgeForPlayer(hidden, decoyRandomFor("game0001", "p-1")),
      ).toEqual(first);
    }
  });

  it("another game or another player can draw a different badge", () => {
    const top = real(57, 1);
    const badges = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const b = decoyLevelBadge(top, decoyRandomFor(`game${i}`, "p-1"));
      badges.add(`${b.prestige}:${b.level}`);
    }
    expect(badges.size).toBeGreaterThan(10);
    const players = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const b = decoyLevelBadge(top, decoyRandomFor("game0001", `p-${i}`));
      players.add(`${b.prestige}:${b.level}`);
    }
    expect(players.size).toBeGreaterThan(10);
  });

  it("the draw is a number from 0 up to but not including 1", () => {
    for (let i = 0; i < 200; i++) {
      const n = decoyRandomFor(`g${i}`, `p${i}`)();
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(1);
    }
  });

  it("a level 1 player can only show level 1", () => {
    expect(decoyLevelBadge(real(1, 0), () => 0.7)).toEqual(real(1, 0));
  });

  it("a player with no progress still gets no badge, hidden or not", () => {
    expect(levelBadgeForPlayer(userMe({ levelHidden: true }).player)).toBe(
      undefined,
    );
  });
});

const VET: LevelBadge = { level: 100, prestige: 10, legend: true };
const MID: LevelBadge = { level: 37, prestige: 2, legend: false };
const byId = (info: GameInfo, id: string) =>
  info.clients!.find((c) => c.clientID === id)!;
// The entry's badge, unpacked from its wire form.
const badgeOf = (info: GameInfo, id: string) =>
  unpackLevelBadge(byId(info, id).levelBadge);

describe("lobby roster carries the server-stamped badge", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  function lobby(
    config: Partial<GameConfig> = {},
    matchmakingTeams?: string[][],
  ) {
    const game = makeGame({
      config: { gameType: GameType.Private, ...config },
      matchmakingTeams,
    });
    game.joinClient(
      makeClient({
        clientID: "vet00001",
        username: "Veteran",
        publicId: "vet-pub",
        levelBadge: VET,
      }),
    );
    game.joinClient(
      makeClient({
        clientID: "mid00001",
        username: "Middling",
        publicId: "mid-pub",
        levelBadge: MID,
      }),
    );
    game.joinClient(
      makeClient({
        clientID: "guest001",
        username: "Guest",
        publicId: "g-pub",
      }),
    );
    return game;
  }

  it("names on: every signed-in player's badge, none for the guest", () => {
    const info = lobby().gameInfo("guest001");
    // On the roster as the packed integer, decoding to the stamped badge.
    expect(byId(info, "vet00001").levelBadge).toBe(packLevelBadge(VET));
    expect(badgeOf(info, "vet00001")).toEqual(VET);
    expect(badgeOf(info, "mid00001")).toEqual(MID);
    expect(byId(info, "guest001").levelBadge).toBeUndefined();
  });

  it("survives the lobby_info encoding end to end", () => {
    const game = lobby();
    const msg: ServerMessage = {
      type: "lobby_info",
      lobby: game.gameInfo("guest001"),
      myClientID: "guest001",
    };
    const back = decodeServerMessage(
      encodeServerMessage(msg, undefined),
      undefined,
    );
    if (back.type !== "lobby_info") throw new Error("wrong type");
    expect(badgeOf(back.lobby, "vet00001")).toEqual(VET);
    expect(byId(back.lobby, "guest001").levelBadge).toBeUndefined();
  });

  it("anonymizeNames: anonymized entries carry no badge", () => {
    const info = lobby({ anonymizeNames: true }).gameInfo("guest001");
    for (const id of ["vet00001", "mid00001"]) {
      const entry = byId(info, id);
      expect(["Veteran", "Middling"]).not.toContain(entry.username);
      expect(entry.levelBadge).toBeUndefined();
      expect(entry).not.toHaveProperty("levelBadge");
    }
  });

  it("anonymizeNames: a player still sees their own badge", () => {
    const info = lobby({ anonymizeNames: true }).gameInfo("vet00001");
    expect(badgeOf(info, "vet00001")).toEqual(VET);
    expect(byId(info, "mid00001").levelBadge).toBeUndefined();
  });

  it("anonymizeNames: a viewer granted real names sees the badges too", () => {
    const info = lobby({
      anonymizeNames: true,
      nameReveals: ["guest001"],
    }).gameInfo("guest001");
    expect(badgeOf(info, "vet00001")).toEqual(VET);
    expect(badgeOf(info, "mid00001")).toEqual(MID);
  });

  it("anonymizeNames: a pinned teammate's badge shows with their real name", () => {
    const info = lobby({ anonymizeNames: true }, [
      ["vet-pub", "mid-pub"],
      ["g-pub"],
    ]).gameInfo("mid00001");
    expect(byId(info, "vet00001").username).toBe("Veteran");
    expect(badgeOf(info, "vet00001")).toEqual(VET);
  });

  it("anonymizeNames: the public HTTP view (no viewer) shows no badges", () => {
    const info = lobby({ anonymizeNames: true }).gameInfo();
    for (const c of info.clients!) expect(c.levelBadge).toBeUndefined();
  });

  it("names on: a hidden player's entry has a made-up badge, even in the public HTTP view", () => {
    const game = lobby();
    game.joinClient(
      makeClient({
        clientID: "hide0001",
        username: "Hider",
        publicId: "hide-pub",
        levelBadge: levelBadgeForPlayer(
          userMe({ progress, levelHidden: true }).player,
          () => 0,
        ),
      }),
    );
    for (const viewer of [undefined, "hide0001", "vet00001"]) {
      const info = game.gameInfo(viewer);
      expect(byId(info, "hide0001").username).toBe("Hider");
      expect(badgeOf(info, "hide0001")).toEqual({
        level: 1,
        prestige: 0,
        legend: false,
      });
      expect(badgeOf(info, "vet00001")).toEqual(VET);
    }
  });
});

describe("Client packs its badge once, at construction", () => {
  it("holds the wire form beside the readable one", () => {
    const c = makeClient({ clientID: "vet00001", levelBadge: VET });
    expect(c.levelBadge).toEqual(VET);
    expect(c.wireLevelBadge).toBe(packLevelBadge(VET));
  });

  it("has no wire badge for a guest or a badge it cannot pack", () => {
    expect(makeClient({ clientID: "guest001" }).wireLevelBadge).toBeUndefined();
    const odd = makeClient({
      clientID: "odd00001",
      levelBadge: { level: 101, prestige: 0, legend: false },
    });
    expect(odd.wireLevelBadge).toBeUndefined();
  });
});
