import {
  Difficulty,
  Duos,
  GameMapSize,
  GameMapType,
  GameMode,
  HumansVsNations,
  PublicGameModifiers,
  Quads,
  Trios,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { KING_OF_THE_HILL_MAPS } from "@openfront/engine-lib/game/KingOfTheHill";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MapPlaylist } from "../../src/server/MapPlaylist";

vi.mock("../../src/server/MapLandTiles", () => ({
  getMapLandTiles: async () => 1_000_000,
}));
type Internals = {
  playlists: {
    specialFfa: GameMapType[];
    specialTeam: GameMapType[];
  };
  getSpecialConfig(
    trusted: boolean,
    koth?: boolean,
    mode?: GameMode,
  ): Promise<GameConfig>;
  getRandomSpecialGameModifiers(
    excluded?: string[],
    count?: number,
    reduction?: number,
  ): PublicGameModifiers & { isKingOfTheHill?: boolean };
  getTeamCount(map: GameMapType, kingOfTheHill?: boolean): number | string;
};
const internal = (p: MapPlaylist) => p as unknown as Internals;
afterEach(() => vi.restoreAllMocks());

describe("KOTH public rotation", () => {
  it("honors zero Special weights and keeps drawing from the other Throne maps", async () => {
    const playlist = new MapPlaylist();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const [first, second] = KING_OF_THE_HILL_MAPS;
    const roll = () =>
      internal(playlist).getSpecialConfig(false, true, GameMode.FFA);
    expect((await roll()).gameMap).toBe(first);

    playlist.setWeights({ [first]: { specialWeight: 0 } });
    expect(await roll()).toMatchObject({
      gameMap: second,
      kingOfTheHill: true,
    });

    playlist.setWeights(
      Object.fromEntries(
        KING_OF_THE_HILL_MAPS.map((map) => [map, { specialWeight: 0 }]),
      ),
    );
    internal(playlist).playlists.specialFfa = [GameMapType.Europe];
    const config = await roll();
    expect(config.gameMap).toBe(GameMapType.Europe);
    expect(config.kingOfTheHill).toBeUndefined();
  });

  it("honors each eligible ticket's weight when picking one bonus", () => {
    const p = internal(new MapPlaylist());
    const random = new PseudoRandom(73);
    vi.spyOn(Math, "random").mockImplementation(() => random.next());
    const incompatible = [
      "isKingOfTheHill",
      "isCrowded",
      "isNukesDisabled",
      "isWaterNukes",
      "startingGold25M",
      "isDoomsdayClock",
    ];
    const tries = 30_000;
    let randomSpawn = 0;
    let goldMultiplier = 0;
    let hardNations = 0;
    for (let i = 0; i < tries; i++) {
      const modifiers = p.getRandomSpecialGameModifiers(incompatible, 1);
      if (modifiers.isRandomSpawn) randomSpawn++;
      if (modifiers.goldMultiplier) goldMultiplier++;
      if (modifiers.isHardNations) hardNations++;
    }
    expect(Math.abs(randomSpawn / tries - 4 / 24)).toBeLessThan(0.01);
    expect(Math.abs(goldMultiplier / tries - 6 / 24)).toBeLessThan(0.01);
    expect(Math.abs(hardNations / tries - 1 / 24)).toBeLessThan(0.005);
  });

  it("uses the ordinary modifier picker with KOTH-specific exclusions", async () => {
    const p = internal(new MapPlaylist());
    const picker = vi.spyOn(p, "getRandomSpecialGameModifiers");
    const random = new PseudoRandom(43);
    vi.spyOn(Math, "random").mockImplementation(() => random.next());
    const modes = new Set<GameMode>();
    const modifiers = new Set<string>();
    const startingGoldTiers = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const c = await p.getSpecialConfig(i % 2 === 0, true);
      modes.add(c.gameMode);
      expect(c.kingOfTheHill).toBe(true);
      expect(c.nations).toBe(
        c.gameMode === GameMode.Team ? "disabled" : "default",
      );
      expect(picker.mock.lastCall?.[0]?.includes("isHardNations")).toBe(
        c.gameMode === GameMode.Team,
      );
      if (c.gameMode === GameMode.Team) {
        expect(c.publicGameModifiers?.isHardNations).toBeUndefined();
      }
      expect(c.difficulty).toBe(
        c.publicGameModifiers?.isHardNations
          ? Difficulty.Hard
          : Difficulty.Medium,
      );
      expect(c.playerTeams).not.toBe(HumansVsNations);
      expect(c.waterNukes).not.toBe(true);
      expect(c.doomsdayClock).toBeUndefined();
      expect(c.overtime).toBeUndefined();
      if (typeof c.startingGold === "number")
        startingGoldTiers.add(c.startingGold);
      expect(c.startingGold).not.toBe(25_000_000);
      if (c.startingGold === 5_000_000) {
        expect(c.spawnImmunityDuration).toBe(
          c.publicGameModifiers?.isPeaceTime ? 2400 : 450,
        );
      }
      for (const u of [
        UnitType.AtomBomb,
        UnitType.HydrogenBomb,
        UnitType.MIRV,
        UnitType.MissileSilo,
      ])
        expect(c.disabledUnits).not.toContain(u);
      expect(c.publicGameModifiers).not.toHaveProperty("isKingOfTheHill");
      const active = Object.entries(c.publicGameModifiers ?? {}).filter(
        ([, v]) => !!v,
      );
      expect(active.length).toBeGreaterThanOrEqual(1);
      expect(active.length).toBeLessThanOrEqual(3);
      for (const [key] of active) modifiers.add(key);
      if (i % 2 === 0) expect(c.maxPlayers).toBeLessThanOrEqual(25);
    }
    expect(modes).toEqual(new Set([GameMode.FFA, GameMode.Team]));
    expect(startingGoldTiers).toEqual(new Set([1_000_000, 5_000_000]));
    expect(modifiers).toEqual(
      new Set([
        "goldMultiplier",
        "isAlliancesDisabled",
        "isCompact",
        "isHardNations",
        "isPeaceTime",
        "isRandomSpawn",
        "isSAMsDisabled",
        "startingGold",
      ]),
    );
    for (const [excluded] of picker.mock.calls)
      expect(excluded).toEqual(
        expect.arrayContaining([
          "isKingOfTheHill",
          "isCrowded",
          "isNukesDisabled",
          "isWaterNukes",
          "startingGold25M",
          "isDoomsdayClock",
        ]),
      );
  });

  it("still rolls 25M in ordinary Special games", async () => {
    const p = internal(new MapPlaylist());
    p.playlists.specialFfa = Array<GameMapType>(200).fill(GameMapType.Europe);
    const random = new PseudoRandom(57);
    vi.spyOn(Math, "random").mockImplementation(() => random.next());

    const configs: GameConfig[] = [];
    for (let i = 0; i < 200; i++) {
      configs.push(await p.getSpecialConfig(false, false, GameMode.FFA));
    }

    expect(
      configs.some((c) => !c.kingOfTheHill && c.startingGold === 25_000_000),
    ).toBe(true);
  });

  it("selects KOTH as a mode and rerolls all three modifier slots normally", async () => {
    const p = new MapPlaylist();
    const engine = internal(p);
    engine.playlists.specialFfa = [GameMapType.Luna, GameMapType.Surrounded];
    const picker = vi
      .spyOn(engine, "getRandomSpecialGameModifiers")
      .mockReturnValueOnce({ isKingOfTheHill: true })
      .mockReturnValue({
        isRandomSpawn: true,
        goldMultiplier: 2,
        startingGold: 5_000_000,
      });
    vi.spyOn(Math, "random").mockReturnValue(0.1);
    const c = await p.gameConfig("special");
    expect(c).toMatchObject({
      kingOfTheHill: true,
      gameMode: GameMode.FFA,
      randomSpawn: true,
      startingGold: 5_000_000,
      goldMultiplier: 2,
      spawnImmunityDuration: 450,
    });
    expect(Object.values(c.publicGameModifiers!).filter(Boolean)).toHaveLength(
      3,
    );
    expect(picker).toHaveBeenCalledTimes(2);
    expect((await p.gameConfig("special")).gameMap).toBe(GameMapType.Luna);
  });

  it("advances the ordinary Special queue once per overlapping team lobby", async () => {
    const p = new MapPlaylist();
    const engine = internal(p);
    const maps = [GameMapType.Luna, GameMapType.Surrounded];
    engine.playlists.specialTeam = [...maps];
    vi.spyOn(Math, "random").mockReturnValue(0.8);
    vi.spyOn(engine, "getRandomSpecialGameModifiers").mockReturnValue({});

    const configs = await Promise.all([
      p.gameConfig("special"),
      p.gameConfig("special"),
    ]);

    expect(configs.map((config) => config.gameMap)).toEqual(maps);
    expect(engine.playlists.specialTeam).toEqual([]);
  });

  it.each([0.1, 0.4, 0.8])(
    "uses the lowest Normal tier regardless of the roll (%s)",
    async (roll) => {
      const p = internal(new MapPlaylist());
      vi.spyOn(Math, "random").mockReturnValue(roll);
      vi.spyOn(p, "getRandomSpecialGameModifiers").mockReturnValue({
        goldMultiplier: 2,
      });
      vi.spyOn(p, "getTeamCount").mockReturnValue(3);
      const ffa = await p.getSpecialConfig(false, true, GameMode.FFA);
      const team = await p.getSpecialConfig(false, true, GameMode.Team);
      expect(ffa.gameMapSize).toBe(GameMapSize.Normal);
      expect(ffa.maxPlayers).toBe(25);
      expect(team.gameMapSize).toBe(GameMapSize.Normal);
      expect(team.playerTeams).toBe(3);
      expect(team.maxPlayers).toBe(24);
    },
  );

  it.each([
    [0.1, 12, 12],
    [0.4, 10, 12],
    [0.8, 6, 8],
  ])(
    "uses the normal Compact sizing rules at roll %s",
    async (roll, ffaCapacity, teamCapacity) => {
      const p = internal(new MapPlaylist());
      vi.spyOn(Math, "random").mockReturnValue(roll);
      vi.spyOn(p, "getRandomSpecialGameModifiers").mockReturnValue({
        isCompact: true,
      });
      vi.spyOn(p, "getTeamCount").mockReturnValue(2);
      const ffa = await p.getSpecialConfig(false, true, GameMode.FFA);
      const team = await p.getSpecialConfig(false, true, GameMode.Team);
      expect(ffa.gameMapSize).toBe(GameMapSize.Compact);
      expect(ffa.maxPlayers).toBe(ffaCapacity);
      expect(team.gameMapSize).toBe(GameMapSize.Compact);
      expect(team.maxPlayers).toBe(teamCapacity);
    },
  );

  it("uses the default team weights without Humans vs Nations or map overrides", () => {
    const p = internal(new MapPlaylist());
    const random = vi.spyOn(Math, "random");
    const counts = new Map<number | string, number>();
    // Surrounded ordinarily forces four teams on 75% of rolls.
    random.mockReturnValue(0.01);
    expect(p.getTeamCount(GameMapType.Surrounded)).toBe(4);
    for (let i = 0; i < 800; i++) {
      random.mockReturnValue((i + 0.5) / 800);
      const teams = p.getTeamCount(GameMapType.Surrounded, true);
      counts.set(teams, (counts.get(teams) ?? 0) + 1);
    }
    expect(counts).toEqual(
      new Map<number | string, number>([
        [2, 100],
        [3, 100],
        [4, 100],
        [5, 100],
        [6, 100],
        [7, 100],
        [Duos, 50],
        [Trios, 75],
        [Quads, 75],
      ]),
    );
  });
});
