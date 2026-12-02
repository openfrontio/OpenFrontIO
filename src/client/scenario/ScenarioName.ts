/**
 * A published scenario's name and thumbnail, for the lobby cards and lists.
 * Kept apart from ScenariosApi so the homepage's Special card can name a
 * scenario lobby without loading the scenario API.
 */

import { getApiBase } from "../Api";

const scenarioUrl = (id: string) =>
  `${getApiBase()}/scenarios/${encodeURIComponent(id)}`;

// Names for the lobby lists, which re-render on every update: one request
// per scenario. Null while it's fetched, and for a while after it fails.
const scenarioNames = new Map<string, string | null>();
const SCENARIO_NAME_RETRY_MS = 30_000;

async function fetchScenarioName(id: string): Promise<string | null> {
  try {
    const res = await fetch(scenarioUrl(id));
    if (!res.ok) return null;
    const body = (await res.json()) as { name?: unknown } | null;
    return typeof body?.name === "string" ? body.name : null;
  } catch (err) {
    console.warn("publishedScenarioName: request failed", err);
    return null;
  }
}

/**
 * A published scenario's name, or undefined until it has been fetched:
 * `onLoaded` runs once it has, so the caller can re-render. Safe to call
 * every render.
 */
export function publishedScenarioName(
  id: string,
  onLoaded: () => void,
): string | undefined {
  if (scenarioNames.has(id)) return scenarioNames.get(id) ?? undefined;
  scenarioNames.set(id, null);
  void fetchScenarioName(id).then((name) => {
    if (name === null) {
      setTimeout(() => scenarioNames.delete(id), SCENARIO_NAME_RETRY_MS);
      return;
    }
    scenarioNames.set(id, name);
    onLoaded();
  });
  return undefined;
}

/** A published version's thumbnail (webp), for an `<img>`; it may 404. */
export function scenarioThumbnailUrl(id: string, version: number): string {
  return `${scenarioUrl(id)}/versions/${version}/thumbnail`;
}
