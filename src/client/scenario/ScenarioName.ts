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
// A name and author this old are asked for again (the cached ones show
// meanwhile), so a scenario taken down stops being named and credited
// without a reload.
export const SCENARIO_NAME_STALE_MS = 10 * 60_000;
const fetchedAt = new Map<string, number>();
// Everyone waiting on a fetch in flight, not just the first caller.
const waiting = new Map<string, Set<() => void>>();

// "gone": the API answered that there is no such published scenario.
// "failed": no answer to go by (offline, the API down, an odd body).
type Fetched = { name: string; author: string | undefined } | "gone" | "failed";

async function fetchScenarioName(id: string): Promise<Fetched> {
  try {
    const res = await fetch(scenarioUrl(id));
    if (res.status === 404 || res.status === 410) return "gone";
    if (!res.ok) return "failed";
    const body = (await res.json()) as {
      name?: unknown;
      author?: unknown;
    } | null;
    if (typeof body?.name !== "string") return "failed";
    const author =
      typeof body.author === "string" && body.author !== ""
        ? body.author
        : undefined;
    return { name: body.name, author };
  } catch (err) {
    console.warn("publishedScenarioName: request failed", err);
    return "failed";
  }
}

function remember(id: string, fetched: { name: string; author?: string }) {
  scenarioNames.set(id, fetched.name);
  if (fetched.author === undefined) scenarioAuthors.delete(id);
  else scenarioAuthors.set(id, fetched.author);
  fetchedAt.set(id, Date.now());
}

// Unknown for a while: asked for again once that passes.
function forget(id: string) {
  scenarioAuthors.delete(id);
  fetchedAt.delete(id);
  scenarioNames.set(id, null);
  setTimeout(() => {
    if (scenarioNames.get(id) === null && !waiting.has(id)) {
      scenarioNames.delete(id);
    }
  }, SCENARIO_NAME_RETRY_MS);
}

function load(id: string, onLoaded: () => void, cached: boolean) {
  waiting.set(id, new Set([onLoaded]));
  void fetchScenarioName(id).then((fetched) => {
    const callbacks = waiting.get(id) ?? new Set<() => void>();
    waiting.delete(id);
    if (fetched === "failed" && cached) {
      // Keeps what it had, and asks again after another while.
      fetchedAt.set(id, Date.now());
      return;
    }
    if (typeof fetched === "string") forget(id);
    else remember(id, fetched);
    // A first fetch that failed has nothing new to show.
    if (fetched !== "failed") for (const callback of callbacks) callback();
  });
}

/**
 * A published scenario's name, or undefined until it has been fetched:
 * `onLoaded` runs once it has (or once a later check changes it), so the
 * caller can re-render. Safe to call every render.
 */
export function publishedScenarioName(
  id: string,
  onLoaded: () => void,
): string | undefined {
  if (!scenarioNames.has(id)) {
    scenarioNames.set(id, null);
    load(id, onLoaded, false);
    return undefined;
  }
  const name = scenarioNames.get(id) ?? undefined;
  const callbacks = waiting.get(id);
  // Being fetched (or failed lately): tell this caller too.
  if (callbacks !== undefined) callbacks.add(onLoaded);
  else if (
    name !== undefined &&
    Date.now() - (fetchedAt.get(id) ?? 0) >= SCENARIO_NAME_STALE_MS
  ) {
    load(id, onLoaded, true);
  }
  return name;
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
