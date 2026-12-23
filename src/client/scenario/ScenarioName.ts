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
// Authors, from the same response, when the API sends one (the list does; the
// detail may not yet). Absent means show no author.
const scenarioAuthors = new Map<string, string>();
const SCENARIO_NAME_RETRY_MS = 30_000;
// Everyone waiting on a fetch in flight, not just the first caller.
const waiting = new Map<string, Set<() => void>>();

async function fetchScenarioName(id: string): Promise<string | null> {
  try {
    const res = await fetch(scenarioUrl(id));
    if (!res.ok) return null;
    const body = (await res.json()) as {
      name?: unknown;
      author?: unknown;
    } | null;
    if (typeof body?.name !== "string") return null;
    if (typeof body.author === "string" && body.author !== "") {
      scenarioAuthors.set(id, body.author);
    }
    return body.name;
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
  if (scenarioNames.has(id)) {
    const name = scenarioNames.get(id) ?? undefined;
    if (name === undefined) {
      // Still being fetched (or failed lately): tell this caller too.
      const callbacks = waiting.get(id);
      if (callbacks !== undefined) callbacks.add(onLoaded);
    }
    return name;
  }
  scenarioNames.set(id, null);
  waiting.set(id, new Set([onLoaded]));
  void fetchScenarioName(id).then((name) => {
    const callbacks = waiting.get(id) ?? new Set<() => void>();
    waiting.delete(id);
    if (name === null) {
      setTimeout(() => scenarioNames.delete(id), SCENARIO_NAME_RETRY_MS);
      return;
    }
    scenarioNames.set(id, name);
    for (const callback of callbacks) callback();
  });
  return undefined;
}

/**
 * A published scenario's author, once publishedScenarioName has fetched it and
 * the API named one; undefined otherwise.
 */
export function publishedScenarioAuthor(id: string): string | undefined {
  return scenarioAuthors.get(id);
}

/** A published version's thumbnail (webp), for an `<img>`; it may 404. */
export function scenarioThumbnailUrl(id: string, version: number): string {
  return `${scenarioUrl(id)}/versions/${version}/thumbnail`;
}
