import {
  Difficulty,
  Duos,
  GameMapSize,
  GameMapType,
  GameMode,
  GameType,
  Trios,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfig, GameConfigPatch } from "@openfront/engine-api/Schemas";
import { describe, expect, it } from "vitest";
import {
  applyGameConfigPatch,
  hostCheatsEnabled,
} from "../../src/server/ConfigPatch";
import { testGameConfig } from "../util/Wire";

// One value per key the host may edit, each different from testGameConfig's
// default so a copy is observable.
const EDITABLE: { [K in keyof GameConfig]?: GameConfig[K] } = {
  gameMap: GameMapType.Europe,
  gameMapSize: GameMapSize.Compact,
  difficulty: Difficulty.Hard,
  nations: "disabled",
  bots: 42,
  infiniteGold: true,
  donateGold: false,
  infiniteTroops: true,
  donateTroops: false,
  instantBuild: true,
  randomSpawn: true,
  gameMode: GameMode.Team,
  disabledUnits: [UnitType.AtomBomb],
  playerTeams: 3,
  allowedPublicIds: ["pub-a"],
  trusted: true,
  doomsdayClock: { enabled: true, speed: "fast" },
  overtime: { enabled: true, startMinutes: 20 },
  anonymizeNames: true,
  nameReveals: ["c1000000"],
  nameRevealPublicIds: ["pub-b"],
  disableClanTags: true,
  crowdControl: true,
};

// `.nullable().optional()` in the schema: null clears, undefined leaves alone.
const NULLABLE: { [K in keyof GameConfig]?: NonNullable<GameConfig[K]> } = {
  maxTimerValue: 30,
  winThresholdTenths: 755,
  startDelay: 10,
  spawnImmunityDuration: 50,
  goldMultiplier: 2,
  startingGold: 1000,
  disableAlliances: true,
  customAllianceDuration: 5,
  waterNukes: true,
};

describe("applyGameConfigPatch", () => {
  it.each(Object.entries(EDITABLE))(
    "copies %s when the patch carries it",
    (key, value) => {
      const target = testGameConfig();
      applyGameConfigPatch(target, { [key]: value });
      expect(target[key as keyof GameConfig]).toEqual(value);
    },
  );

  it("leaves every key alone when the patch omits it", () => {
    const target = testGameConfig({ ...EDITABLE, ...NULLABLE });
    const before = structuredClone(target);
    applyGameConfigPatch(target, {});
    expect(target).toEqual({ ...before, hostCheats: undefined });
  });

  it.each(Object.entries(NULLABLE))(
    "sets %s from a value and clears it to undefined from null",
    (key, value) => {
      const target = testGameConfig();
      applyGameConfigPatch(target, { [key]: value });
      expect(target[key as keyof GameConfig]).toEqual(value);

      applyGameConfigPatch(target, { [key]: null });
      expect(key in target).toBe(true);
      expect(target[key as keyof GameConfig]).toBeUndefined();
    },
  );

  it("replaces hostCheats unconditionally, so omitting it clears it", () => {
    // The host's full config carries hostCheats: undefined when the toggle
    // is off; that has to clear, not preserve.
    const target = testGameConfig({ hostCheats: { infiniteGold: true } });
    applyGameConfigPatch(target, { bots: 1 });
    expect(target.hostCheats).toBeUndefined();

    applyGameConfigPatch(target, { hostCheats: { startingGold: 5 } });
    expect(target.hostCheats).toEqual({ startingGold: 5 });
  });

  it("ignores gameType, which has its own guarded path", () => {
    const target = testGameConfig({ gameType: GameType.Private });
    applyGameConfigPatch(target, { gameType: GameType.Public });
    expect(target.gameType).toBe(GameType.Private);
  });

  it("sets the maxPlayers cap from a value, clears it from null, keeps it when omitted", () => {
    const target = testGameConfig({ maxPlayers: 4 });
    applyGameConfigPatch(target, {});
    expect(target.maxPlayers).toBe(4);

    applyGameConfigPatch(target, { maxPlayers: 20 });
    expect(target.maxPlayers).toBe(20);

    applyGameConfigPatch(target, { maxPlayers: null });
    expect(target.maxPlayers).toBeUndefined();
  });

  it("adjusts maxPlayers for team games", () => {
    const target = testGameConfig({
      gameMode: GameMode.Team,
      playerTeams: Trios,
    });
    applyGameConfigPatch(target, { maxPlayers: 100 });
    expect(target.maxPlayers).toBe(99);

    // Recalculates when playerTeams changes even if maxPlayers is omitted.
    applyGameConfigPatch(target, { playerTeams: Duos });
    expect(target.maxPlayers).toBe(98);

    // Preserves cap when neither team setting changes.
    applyGameConfigPatch(target, { bots: 50 });
    expect(target.maxPlayers).toBe(98);

    // Lifts cap when maxPlayers is explicitly null.
    applyGameConfigPatch(target, { maxPlayers: null });
    expect(target.maxPlayers).toBeUndefined();

    // Enforces at least a full team size when cap is smaller than team size.
    applyGameConfigPatch(target, { playerTeams: Trios, maxPlayers: 2 });
    expect(target.maxPlayers).toBe(3);

    // Leaves configured cap unchanged for numeric team counts (number of teams, not team size).
    applyGameConfigPatch(target, { playerTeams: 3, maxPlayers: 5 });
    expect(target.maxPlayers).toBe(5);

    // Recalculates when gameMode changes to team.
    const ffa = testGameConfig({ gameMode: GameMode.FFA, maxPlayers: 100 });
    applyGameConfigPatch(ffa, {
      gameMode: GameMode.Team,
      playerTeams: Trios,
    });
    expect(ffa.maxPlayers).toBe(99);
  });

  it("ignores pool, which every member of a pool has to agree on", () => {
    // A patch reaches exactly one GameServer, so a copied pool could only
    // describe a group that disagrees with itself about who goes where.
    const target = testGameConfig();
    applyGameConfigPatch(target, {
      pool: { id: "pool-1", siblings: ["aaaa1111", "bbbb2222"] },
    });
    expect(target.pool).toBeUndefined();
  });

  it("round-trips disableClanTags for both true and false", () => {
    const target = testGameConfig();
    applyGameConfigPatch(target, { disableClanTags: true });
    expect(target.disableClanTags).toBe(true);

    applyGameConfigPatch(target, { disableClanTags: false });
    expect(target.disableClanTags).toBe(false);
  });

  it("ignores keys that are not part of GameConfig at all", () => {
    // e.g. the listing flag, which lives on the GameServer, not the config.
    const target = testGameConfig();
    applyGameConfigPatch(target, { listed: true } as GameConfigPatch);
    expect("listed" in target).toBe(false);
  });
});

describe("hostCheatsEnabled", () => {
  it("is off without a block, or with a block that grants nothing", () => {
    expect(hostCheatsEnabled(undefined)).toBe(false);
    expect(hostCheatsEnabled({})).toBe(false);
    expect(
      hostCheatsEnabled({
        infiniteGold: false,
        infiniteTroops: false,
        goldMultiplier: null,
        startingGold: null,
      }),
    ).toBe(false);
  });

  it.each([
    { infiniteGold: true },
    { infiniteTroops: true },
    { goldMultiplier: 1 },
    { startingGold: 0 },
  ])("is on when %o grants something", (block) => {
    expect(hostCheatsEnabled(block)).toBe(true);
  });
});
