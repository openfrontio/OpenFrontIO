/**
 * A scenario or map picked in the scenario browser, handed to the Solo or
 * Host modal to open with it already picked. Kept apart from the browser
 * so the homepage (GameModeSelector, which opens those modals) can take the
 * request without loading the browser.
 */

/** A published entry: what the Solo and Host pickers show for a pick. */
export interface BrowserPickEntry {
  id: string;
  name: string;
  description: string;
  version: number;
}

export interface BrowserPick {
  kind: "scenario" | "map";
  entry: BrowserPickEntry;
}

/** The detail of a PLAY_SCENARIO_EVENT on `document`. */
export interface PlayScenarioRequest {
  mode: "solo" | "host";
  pick: BrowserPick;
}

/** Asks the homepage to open Solo or Host with a pick. */
export const PLAY_SCENARIO_EVENT = "play-scenario";

/**
 * The pick in a modal's open() args (`pick`), or null. Args can come from
 * the URL as well, where a pick never is: only an object passes.
 */
export function browserPickFrom(
  args: Record<string, unknown> | undefined,
): BrowserPick | null {
  const pick = args?.pick as Partial<BrowserPick> | undefined;
  if (typeof pick !== "object" || pick === null) return null;
  if (pick.kind !== "scenario" && pick.kind !== "map") return null;
  const entry = pick.entry;
  if (
    typeof entry?.id !== "string" ||
    typeof entry.name !== "string" ||
    typeof entry.description !== "string" ||
    typeof entry.version !== "number"
  ) {
    return null;
  }
  return { kind: pick.kind, entry };
}
