import {
  GameMapId,
  GameMapSize,
  GameMapType,
  GameMode,
  GameType,
  HumansVsNations,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { isKingOfTheHillGame } from "./KingOfTheHill";

type NationSelectionConfig = Pick<
  GameConfig,
  | "nations"
  | "gameType"
  | "gameMode"
  | "playerTeams"
  | "gameMap"
  | "gameMapSize"
  | "kingOfTheHill"
  | "randomSpawn"
>;

// Counts of authored Nation spawns on throne placement tiles. The lobby
// uses these without loading terrain. KingOfTheHillMaps.test.ts checks them
// against the same Normal and Compact terrain used to build the roster.
const throneZoneNationCounts: Partial<Record<GameMapId, number>> = {
  [GameMapType.Surrounded]: 1,
  [GameMapType.WarshipWarship]: 2,
  [GameMapType.Sierpinski]: 8,
  [GameMapType.Sol]: 1,
  [GameMapType.Luna]: 1,
  [GameMapType.IrishSea]: 1,
  [GameMapType.Levant]: 1,
  [GameMapType.ChannelIslands]: 1,
  [GameMapType.ClearwaterLakes]: 1,
  [GameMapType.Conakry]: 2,
  [GameMapType.GulfOfGuinea]: 4,
  [GameMapType.Hawaii]: 1,
  [GameMapType.China]: 2,
  [GameMapType.IndianSubcontinent]: 1,
  [GameMapType.BranchingPaths]: 4,
  [GameMapType.Svalmel]: 1,
};

export function usesFixedThroneNationSpawns(
  config: Pick<
    NationSelectionConfig,
    "gameMap" | "gameType" | "kingOfTheHill" | "randomSpawn"
  >,
): boolean {
  return !config.randomSpawn && isKingOfTheHillGame(config);
}

// Which nations a game gets: the rules createNationsForGame (engine
// NationCreation.ts) follows, here so code outside the simulation can count
// them the same way (nationCountForGame).
export type NationPick =
  // No nations.
  | { kind: "none" }
  // Every manifest nation, in manifest order.
  | { kind: "manifest" }
  // `count` nations drawn at random from the manifest, topped up from the
  // map's additional nations and then generated names when it has too few.
  | { kind: "random"; count: number };

// If config.nations is a number (custom count), uses that exact count.
// If config.nations is "disabled", no nations.
// If config.nations is "default":
//   - Public HumansVsNations: matches nation count to human player count
//   - Public or Throne compact maps: uses 25% of eligible nations, with a
//     minimum of one on public maps with nations
//   - Otherwise: uses all eligible manifest nations
// `manifestNationCount` is the available roster after filtering fixed spawns.
export function nationPickForGame(
  config: NationSelectionConfig,
  manifestNationCount: number,
  numHumans: number,
): NationPick {
  if (config.nations === "disabled") {
    return { kind: "none" };
  }
  if (typeof config.nations === "number") {
    return { kind: "random", count: config.nations };
  }
  const isPublic = config.gameType === GameType.Public;
  if (
    isPublic &&
    config.gameMode === GameMode.Team &&
    config.playerTeams === HumansVsNations
  ) {
    return { kind: "random", count: numHumans };
  }
  if (
    config.gameMapSize === GameMapSize.Compact &&
    (isPublic || isKingOfTheHillGame(config))
  ) {
    const minimum = isPublic && manifestNationCount > 0 ? 1 : 0;
    return {
      kind: "random",
      count: Math.max(minimum, Math.floor(manifestNationCount * 0.25)),
    };
  }
  return { kind: "manifest" };
}

// How many nations the game gets (see nationPickForGame).
export function nationCountForGame(
  config: NationSelectionConfig,
  manifestNationCount: number,
  numHumans: number,
): number {
  const excluded = usesFixedThroneNationSpawns(config)
    ? (throneZoneNationCounts[config.gameMap] ?? 0)
    : 0;
  const available = Math.max(0, manifestNationCount - excluded);
  const pick = nationPickForGame(config, available, numHumans);
  switch (pick.kind) {
    case "none":
      return 0;
    case "manifest":
      return available;
    case "random":
      return pick.count;
  }
}
