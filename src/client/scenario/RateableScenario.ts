import type { GameConfig } from "@openfront/engine-api/Schemas";

/** The published scenario or map a game was played on, to rate. */
export interface RateableScenario {
  id: string;
  kind: "scenario" | "map";
}

/**
 * What a finished game can be rated as: the published scenario it started
 * from, else the published map it was played on. Version 0 names a draft
 * (the editor's test play), which can't be rated.
 */
export function rateableScenario(
  config: GameConfig,
  scenario: NonNullable<GameConfig["customMap"]> | null,
): RateableScenario | null {
  if (scenario !== null && scenario.version > 0) {
    return { id: scenario.id, kind: "scenario" };
  }
  const map = config.customMap;
  if (map !== undefined && map.version > 0) {
    return { id: map.id, kind: "map" };
  }
  return null;
}
