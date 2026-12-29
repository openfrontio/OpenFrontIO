/**
 * The API's scenario endpoints (docs/ScenarioEditor.md, "Storage and API"):
 * drafts are created, saved and loaded there, and published as bundles.
 * Creating and publishing need the scenario editor entitlement, which the
 * API checks.
 */

import { ID } from "@openfront/engine-api/Schemas";
import { z } from "zod";
import { getApiBase } from "../Api";
import { getAuthHeader } from "../Auth";
import {
  gunzipInBrowser,
  gzipInBrowser,
  InflateLimitError,
} from "../replay/BrowserGzip";
import {
  newScenarioDocument,
  type ScenarioDocument,
  ScenarioDocumentSchema,
  serializeScenarioDocument,
} from "./ScenarioDocument";
import { type ScenarioDrafts, scenarioDrafts } from "./ScenarioDrafts";
import {
  DEFAULT_SIDE,
  handOffNewDraft,
  peekNewDraft,
} from "./ScenarioEditorStart";

export type ScenarioApiError =
  // No session, or the API refused it.
  | "unauthorized"
  // The account lacks the scenario editor entitlement.
  | "entitlement"
  // The account already has as many scenarios as the API keeps.
  | "limit"
  // Another version was published while this one uploaded.
  | "conflict"
  // The API refused the request as sent: a name, a document or a bundle.
  | "rejected"
  // The text screen refused one of the texts other players see.
  | "name_not_allowed"
  | "description_not_allowed"
  | "nation_not_allowed"
  | "map_name_not_allowed"
  // A moderator took the scenario down; it can't be published again.
  | "unpublished"
  // A version was published, so the scenario can't be renamed or deleted.
  | "published"
  | "not_found"
  // Too many requests in a short time.
  | "rate_limited"
  // The API answered, but failed (5xx).
  | "server_error"
  // No answer, or one this build doesn't know.
  | "request_failed";

/** A scenario as its owner sees it. */
export const OwnScenarioSchema = z.object({
  id: ID,
  name: z.string(),
  description: z.string(),
  createdAt: z.string(),
  documentSizeBytes: z.number().nullable(),
  documentUpdatedAt: z.string().nullable(),
  /** Players' votes; absent from older APIs. */
  upvotes: z.int().optional(),
  downvotes: z.int().optional(),
});
export type OwnScenario = z.infer<typeof OwnScenarioSchema>;

const MyScenarioSchema = OwnScenarioSchema.extend({
  /** Null until the first publish. */
  latestVersion: z.int().positive().nullable(),
});
export type MyScenario = z.infer<typeof MyScenarioSchema>;

const MyScenariosResponseSchema = z.object({
  scenarios: z.array(MyScenarioSchema),
});

export const ScenarioVersionSchema = z.object({
  version: z.int().positive(),
  hash: z.string(),
  engineCommit: z.string(),
  sizeBytes: z.number(),
  createdAt: z.string(),
  /** What the version plays as ("scenario", "map"); absent from older APIs. */
  kinds: z.array(z.string()).optional(),
  /** Whether its document is stored, so it can be remixed. */
  hasDocument: z.boolean().optional(),
});
export type ScenarioVersion = z.infer<typeof ScenarioVersionSchema>;

/**
 * A published scenario, as anyone sees it in the list. The fields after
 * publishedAt are absent from older APIs; the map's size and nations are
 * null on a version published before the API recorded them.
 */
const PublishedScenarioSchema = z.object({
  id: ID,
  name: z.string(),
  description: z.string(),
  createdAt: z.string(),
  latestVersion: z.int().positive(),
  publishedAt: z.string().nullable(),
  /** The author's display username; null for one who never set one. */
  author: z.string().nullable().optional(),
  /** What the latest version plays as ("scenario", "map"). */
  kinds: z.array(z.string()).optional(),
  mapWidth: z.int().nullable().optional(),
  mapHeight: z.int().nullable().optional(),
  nations: z.int().nullable().optional(),
  playableNations: z.int().nullable().optional(),
  /** Signed-in players who have played it. */
  players: z.int().optional(),
  /** Players' votes. */
  upvotes: z.int().optional(),
  downvotes: z.int().optional(),
});
export type PublishedScenario = z.infer<typeof PublishedScenarioSchema>;

const PublishedScenariosResponseSchema = z.object({
  scenarios: z.array(PublishedScenarioSchema),
});

/** A published scenario and its versions, the oldest first. */
const ScenarioDetailSchema = z.object({
  id: ID,
  name: z.string(),
  description: z.string(),
  createdAt: z.string(),
  /** The author's name; absent from older APIs, and null when unknown. */
  author: z.string().nullable().optional(),
  versions: z.array(ScenarioVersionSchema).min(1),
  /** Players' votes; absent from older APIs. */
  upvotes: z.int().optional(),
  downvotes: z.int().optional(),
  /** The version it was remixed from, while that one is public. */
  remixedFrom: z
    .object({ id: ID, version: z.int().positive(), name: z.string() })
    .nullable()
    .optional(),
  /** Its Steam Workshop item; null for none, absent from older APIs. */
  workshopItemId: z.string().nullable().optional(),
});
export type ScenarioDetail = z.infer<typeof ScenarioDetailSchema>;

/** A player's vote on a scenario; null when they haven't voted. */
export type ScenarioVote = "up" | "down" | null;
const VoteSchema = z.enum(["up", "down"]).nullable();
const MyVoteResponseSchema = z.object({ vote: VoteSchema });
const VoteResultSchema = z.object({
  vote: VoteSchema,
  upvotes: z.int(),
  downvotes: z.int(),
});
export type ScenarioVoteResult = z.infer<typeof VoteResultSchema>;

/** How many votes a scenario needs before its rating shows. */
export const MIN_RATING_VOTES = 5;

/**
 * The share of votes that are upvotes, as a whole percent; null below
 * MIN_RATING_VOTES, when a few votes would say little.
 */
export function ratingPercent(
  upvotes: number,
  downvotes: number,
): number | null {
  const votes = upvotes + downvotes;
  if (votes < MIN_RATING_VOTES) return null;
  return Math.round((100 * upvotes) / votes);
}

/**
 * The largest gzipped bundle a client downloads: what the API takes on
 * publish (SCENARIO_BUNDLE_MAX_BYTES there).
 */
export const MAX_BUNDLE_DOWNLOAD_BYTES = 90 * 1024 * 1024;

/**
 * The largest gzipped document a client downloads to remix: what the API
 * takes (SCENARIO_DOCUMENT_MAX_BYTES there).
 */
const MAX_DOCUMENT_DOWNLOAD_BYTES = 64 * 1024 * 1024;
/**
 * How far another player's document may inflate. A gzip bomb stops here;
 * a document the editor writes is far smaller.
 */
const MAX_DOCUMENT_BYTES = 256 * 1024 * 1024;

async function authedFetch(path: string, init?: RequestInit) {
  return fetch(`${getApiBase()}${path}`, {
    ...init,
    headers: {
      ...init?.headers,
      Authorization: await getAuthHeader(),
    },
  });
}

// The text the API's last SCENARIO_TEXT_NOT_ALLOWED refused, when it said:
// of a scenario's many nation names, the one to change.
let refused: string | null = null;

/** What the text refusal just returned refused, if the API said. */
export function refusedText(): string | null {
  return refused;
}

/** A 409 means the scenario cap on create, a publish race on publish. */
async function errorFor(
  res: Response,
  conflict: "limit" | "conflict" = "conflict",
): Promise<ScenarioApiError> {
  const body = (await res.json().catch(() => null)) as {
    reason?: unknown;
    code?: unknown;
    field?: unknown;
    text?: unknown;
  } | null;
  console.warn(`scenarios API: ${res.status}`, body?.reason);
  if (res.status === 401) return "unauthorized";
  if (res.status === 403 && body?.reason === "scenario_editor_required") {
    return "entitlement";
  }
  if (res.status === 403 && body?.reason === "scenario_unpublished") {
    return "unpublished";
  }
  if (res.status === 403 && body?.reason === "scenario_published") {
    return "published";
  }
  if (res.status === 409) return conflict;
  if (res.status === 400 && body?.code === "SCENARIO_TEXT_NOT_ALLOWED") {
    refused = typeof body.text === "string" ? body.text : null;
    switch (body.field) {
      case "name":
        return "name_not_allowed";
      case "description":
        return "description_not_allowed";
      case "nation":
        return "nation_not_allowed";
      case "map_name":
        return "map_name_not_allowed";
    }
  }
  if (res.status === 400) return "rejected";
  if (res.status === 404) return "not_found";
  if (res.status === 429) return "rate_limited";
  if (res.status >= 500) return "server_error";
  return "request_failed";
}

async function parse<T>(
  res: Response,
  schema: z.ZodType<T>,
  conflict?: "limit" | "conflict",
): Promise<T | ScenarioApiError> {
  if (!res.ok) return errorFor(res, conflict);
  const parsed = schema.safeParse(await res.json());
  if (!parsed.success) {
    console.warn("scenarios API: zod failed", parsed.error);
    return "request_failed";
  }
  return parsed.data;
}

const path = (id: string) => `/scenarios/${encodeURIComponent(id)}`;

/** The caller's scenarios, published or not, the newest first. */
export async function listMyScenarios(): Promise<
  MyScenario[] | ScenarioApiError
> {
  try {
    const res = await authedFetch("/users/@me/scenarios");
    const list = await parse(res, MyScenariosResponseSchema);
    return typeof list === "string" ? list : list.scenarios;
  } catch (err) {
    console.warn("listMyScenarios: request failed", err);
    return "request_failed";
  }
}

/** What GET /scenarios narrows and orders the list by. */
export interface ScenarioListQuery {
  /** "map": the ones that play as a map. Default: as a scenario. */
  kind?: "map";
  /** Part of the name, case-insensitive; 1-64 characters once trimmed. */
  search?: string;
  /**
   * "played": the most played first. "rated": the best rated first, with
   * few votes counting for less. Default: the newest first.
   */
  sort?: "played" | "rated";
  /** The latest version's nations. */
  minNations?: number;
  maxNations?: number;
  /** The latest version's map area, in tiles. */
  minTiles?: number;
  maxTiles?: number;
}

/**
 * Published scenarios, anyone's, the most recently published first. `page`
 * counts from 1, and the API takes a `limit` of at most 50; a page shorter
 * than `limit` is the last. `query` narrows and orders the list; a version
 * published before the API recorded its map size and nations matches no
 * size or nation filter.
 */
export async function listPublishedScenarios(
  page: number,
  limit: number,
  query: ScenarioListQuery = {},
): Promise<PublishedScenario[] | ScenarioApiError> {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(limit),
  });
  const search = query.search?.trim().slice(0, 64);
  if (search) params.set("search", search);
  for (const key of [
    "kind",
    "sort",
    "minNations",
    "maxNations",
    "minTiles",
    "maxTiles",
  ] as const) {
    const value = query[key];
    if (value !== undefined) params.set(key, String(value));
  }
  try {
    const res = await fetch(`${getApiBase()}/scenarios?${params}`);
    const list = await parse(res, PublishedScenariosResponseSchema);
    return typeof list === "string" ? list : list.scenarios;
  } catch (err) {
    console.warn("listPublishedScenarios: request failed", err);
    return "request_failed";
  }
}

/** A published scenario's versions. A draft is not_found, as is a deleted one. */
export async function getPublishedScenario(
  id: string,
): Promise<ScenarioDetail | ScenarioApiError> {
  try {
    return await parse(
      await fetch(`${getApiBase()}${path(id)}`),
      ScenarioDetailSchema,
    );
  } catch (err) {
    console.warn("getPublishedScenario: request failed", err);
    return "request_failed";
  }
}

/**
 * A published version's bundle, gzipped as it was uploaded: what
 * loadScenarioBundle reads. One over MAX_BUNDLE_DOWNLOAD_BYTES is not
 * downloaded in full.
 */
export async function downloadScenarioBundle(
  id: string,
  version: number,
): Promise<Uint8Array | ScenarioApiError | "too_large"> {
  try {
    const res = await fetch(
      `${getApiBase()}${path(id)}/versions/${version}/bundle`,
    );
    if (!res.ok) return await errorFor(res);
    return await readCapped(res, MAX_BUNDLE_DOWNLOAD_BYTES);
  } catch (err) {
    console.warn("downloadScenarioBundle: request failed", err);
    return "request_failed";
  }
}

/** The response's body, or too_large past `max` bytes. */
async function readCapped(
  res: Response,
  max: number,
): Promise<Uint8Array | "too_large"> {
  const length = Number(res.headers.get("Content-Length"));
  if (length > max) {
    void res.body?.cancel().catch(() => {});
    return "too_large";
  }
  if (res.body === null) return new Uint8Array(0);
  // Content-Length can be missing or wrong, so the cap holds while it
  // streams rather than after the whole body is in memory.
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      void reader.cancel().catch(() => {});
      return "too_large";
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/**
 * The document a published version was exported from, to remix it: null if
 * it has none (published before documents were stored), too_large past the
 * caps, and request_failed if it isn't a document this build reads.
 */
export async function downloadVersionDocument(
  id: string,
  version: number,
): Promise<ScenarioDocument | ScenarioApiError | "too_large" | null> {
  let gzipped: Uint8Array | "too_large";
  try {
    const res = await fetch(
      `${getApiBase()}${path(id)}/versions/${version}/document`,
    );
    if (res.status === 404) return null;
    if (!res.ok) return await errorFor(res);
    gzipped = await readCapped(res, MAX_DOCUMENT_DOWNLOAD_BYTES);
  } catch (err) {
    console.warn("downloadVersionDocument: request failed", err);
    return "request_failed";
  }
  if (gzipped === "too_large") return gzipped;
  try {
    // Another player's upload, which the API doesn't check: capped, and
    // parsed as the editor's own documents are.
    const raw = await gunzipInBrowser(gzipped, MAX_DOCUMENT_BYTES);
    return ScenarioDocumentSchema.parse(
      JSON.parse(new TextDecoder().decode(raw)),
    );
  } catch (err) {
    if (err instanceof InflateLimitError) return "too_large";
    console.warn("downloadVersionDocument: not a document", err);
    return "request_failed";
  }
}

/**
 * Creates an empty draft named as the document is; one that remixes a
 * published version names it, and its page credits that version.
 */
export async function createScenario(
  meta: ScenarioDocument["meta"],
  remixedFrom?: { scenarioId: string; version: number },
): Promise<OwnScenario | ScenarioApiError> {
  try {
    const res = await authedFetch("/scenarios", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: meta.name,
        description: meta.description,
        remixedFrom,
      }),
    });
    return await parse(res, OwnScenarioSchema, "limit");
  } catch (err) {
    console.warn("createScenario: request failed", err);
    return "request_failed";
  }
}

/**
 * The document gzipped as the API stores it, serialised on the call (not
 * after an await), so later edits don't go into it.
 */
function gzippedDocument(doc: ScenarioDocument): Promise<Uint8Array> {
  const json = JSON.stringify(serializeScenarioDocument(doc));
  return gzipInBrowser(new TextEncoder().encode(json));
}

/**
 * Saves the document as the draft's, replacing the last one. It is
 * serialised before the first await, so later edits don't go into it.
 */
export async function saveScenarioDocument(
  id: string,
  doc: ScenarioDocument,
): Promise<OwnScenario | ScenarioApiError> {
  const body = gzippedDocument(doc);
  const params = new URLSearchParams({
    name: doc.meta.name,
    description: doc.meta.description,
  });
  try {
    const res = await authedFetch(`${path(id)}/document?${params}`, {
      method: "PUT",
      headers: { "Content-Type": "application/gzip" },
      // A Uint8Array body, so fetch sends the Content-Length the API needs.
      body: (await body) as BodyInit,
    });
    return await parse(res, OwnScenarioSchema);
  } catch (err) {
    console.warn("saveScenarioDocument: request failed", err);
    return "request_failed";
  }
}

/**
 * The draft's document, or null if it has none yet: its first save never
 * landed. A document that fails its schema throws.
 */
export async function loadScenarioDocument(
  id: string,
): Promise<ScenarioDocument | ScenarioApiError | null> {
  let raw: Uint8Array;
  try {
    const res = await authedFetch(`${path(id)}/document`);
    if (res.status === 404) {
      const body = (await res
        .clone()
        .json()
        .catch(() => null)) as { reason?: unknown } | null;
      if (body?.reason === "No document saved") return null;
    }
    if (!res.ok) return await errorFor(res);
    // The owner's own upload, so it is not capped as a shared one is.
    raw = await gunzipInBrowser(new Uint8Array(await res.arrayBuffer()));
  } catch (err) {
    console.warn("loadScenarioDocument: request failed", err);
    return "request_failed";
  }
  return ScenarioDocumentSchema.parse(
    JSON.parse(new TextDecoder().decode(raw)),
  );
}

/**
 * Creates a draft holding the document. If the document doesn't save, the
 * empty draft is deleted again so it doesn't count against the cap. That
 * can fail too; such a draft opens as a blank document.
 */
export async function createScenarioDraft(
  doc: ScenarioDocument,
): Promise<OwnScenario | ScenarioApiError> {
  const created = await createScenario(doc.meta);
  if (typeof created === "string") return created;
  const saved = await saveScenarioDocument(created.id, doc);
  if (typeof saved === "string") {
    try {
      const res = await authedFetch(path(created.id), { method: "DELETE" });
      if (!res.ok) await errorFor(res);
    } catch (err) {
      console.warn("deleting the empty draft failed", err);
    }
  }
  return saved;
}

/**
 * Renames a draft: its document, which the listed name follows. A draft
 * whose first save never landed saves the document the editor is to open
 * it with (handOffNewDraft), else a blank one, under the new name. A
 * published scenario keeps its name ("published"). A stored document that
 * fails its schema throws.
 */
export async function renameScenarioDraft(
  scenario: MyScenario,
  name: string,
  save: typeof saveScenarioDocument = saveScenarioDocument,
): Promise<OwnScenario | ScenarioApiError> {
  const loaded = await loadScenarioDocument(scenario.id);
  if (typeof loaded === "string") return loaded;
  if (loaded === null) {
    const handed = peekNewDraft(scenario.id);
    const blank = newScenarioDocument(name, DEFAULT_SIDE, DEFAULT_SIDE);
    const base = handed?.doc ?? {
      ...blank,
      meta: { ...blank.meta, description: scenario.description },
    };
    const doc = { ...base, meta: { ...base.meta, name } };
    const saved = await save(scenario.id, doc);
    // The editor opens it with that document, unless it took it meanwhile:
    // under the new name too.
    if (
      typeof saved !== "string" &&
      handed !== null &&
      peekNewDraft(scenario.id) === handed
    ) {
      handOffNewDraft({ ...handed, doc });
    }
    return saved;
  }
  return save(scenario.id, {
    ...loaded,
    meta: { ...loaded.meta, name },
  });
}

/** Deletes a draft. A published scenario can't be ("published"). */
export async function deleteScenario(
  id: string,
): Promise<true | ScenarioApiError> {
  try {
    const res = await authedFetch(path(id), { method: "DELETE" });
    return res.ok ? true : await errorFor(res);
  } catch (err) {
    console.warn("deleteScenario: request failed", err);
    return "request_failed";
  }
}

/**
 * Publishes a gzipped bundle (exportScenario) as the scenario's next
 * version, which the bundle's header must name: the latest plus one.
 */
export async function publishScenarioVersion(
  id: string,
  bundle: Uint8Array,
): Promise<ScenarioVersion | ScenarioApiError> {
  try {
    const res = await authedFetch(`${path(id)}/versions`, {
      method: "POST",
      headers: { "Content-Type": "application/gzip" },
      body: bundle as BodyInit,
    });
    return await parse(res, ScenarioVersionSchema);
  } catch (err) {
    console.warn("publishScenarioVersion: request failed", err);
    return "request_failed";
  }
}

/**
 * Stores the document a version was published from, so other players can
 * remix it: the copy exportScenario made the bundle from. Once per version.
 */
export async function uploadVersionDocument(
  id: string,
  version: number,
  doc: ScenarioDocument,
): Promise<ScenarioVersion | ScenarioApiError> {
  const body = gzippedDocument(doc);
  try {
    const res = await authedFetch(`${path(id)}/versions/${version}/document`, {
      method: "PUT",
      headers: { "Content-Type": "application/gzip" },
      body: (await body) as BodyInit,
    });
    return await parse(res, ScenarioVersionSchema);
  } catch (err) {
    console.warn("uploadVersionDocument: request failed", err);
    return "request_failed";
  }
}

/** Why a player reports a scenario: the reasons the API takes. */
export const SCENARIO_REPORT_REASONS = [
  "inappropriate_name",
  "inappropriate_content",
  "spam",
  "copyright",
] as const;
export type ScenarioReportReason = (typeof SCENARIO_REPORT_REASONS)[number];

/**
 * Reports a published scenario to the moderators. A repeat of an open report
 * is accepted and changes nothing. One's own can't be reported
 * ("own_scenario").
 */
export async function reportScenario(
  id: string,
  reason: ScenarioReportReason,
  version?: number,
): Promise<true | "own_scenario" | ScenarioApiError> {
  try {
    const res = await authedFetch(`${path(id)}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason, version }),
    });
    if (res.ok) return true;
    if (res.status === 403) {
      const body = (await res.json().catch(() => null)) as {
        reason?: unknown;
      } | null;
      if (body?.reason === "own_scenario") return "own_scenario";
      return "request_failed";
    }
    return await errorFor(res);
  } catch (err) {
    console.warn("reportScenario: request failed", err);
    return "request_failed";
  }
}

/** The caller's vote on a published scenario. */
export async function getMyScenarioVote(
  id: string,
): Promise<ScenarioVote | ScenarioApiError> {
  try {
    const res = await authedFetch(`${path(id)}/vote`);
    const body = await parse(res, MyVoteResponseSchema);
    return typeof body === "string" ? body : body.vote;
  } catch (err) {
    console.warn("getMyScenarioVote: request failed", err);
    return "request_failed";
  }
}

/**
 * Sets the caller's vote on a published scenario, or takes it back with
 * null. Answers with the scenario's counts after it.
 */
export async function voteOnScenario(
  id: string,
  vote: ScenarioVote,
): Promise<ScenarioVoteResult | "own_scenario" | ScenarioApiError> {
  try {
    const res = await authedFetch(`${path(id)}/vote`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vote }),
    });
    if (res.status === 403) {
      const body = (await res.json().catch(() => null)) as {
        reason?: unknown;
      } | null;
      if (body?.reason === "own_scenario") return "own_scenario";
      return "request_failed";
    }
    return await parse(res, VoteResultSchema);
  } catch (err) {
    console.warn("voteOnScenario: request failed", err);
    return "request_failed";
  }
}

/**
 * Moves a draft kept in this browser to the account. The local copy is
 * removed only once the account has it.
 */
export async function moveDraftToAccount(
  id: string,
  drafts: ScenarioDrafts = scenarioDrafts,
): Promise<OwnScenario | ScenarioApiError> {
  const doc = await drafts.load(id);
  if (doc === undefined) return "not_found";
  const moved = await createScenarioDraft(doc);
  if (typeof moved !== "string") await drafts.remove(id);
  return moved;
}

/** How long after an edit the draft is saved: at most one save this often. */
const SAVE_DELAY_MS = 3000;

/**
 * Saves the open draft to the API a few seconds after it changes, one
 * request at a time; edits made during a save go into the next. A save that
 * fails leaves the draft unsaved, for the next edit or flush to retry.
 */
export class ScenarioSaver {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<ScenarioApiError | null> | null = null;
  private dirty = false;
  /** Why the last save failed, until another starts. */
  error: ScenarioApiError | null = null;

  constructor(
    private readonly id: string,
    /** The document to save; null while there is none to. */
    private readonly doc: () => ScenarioDocument | null,
    private readonly onChange: () => void,
    private readonly save: typeof saveScenarioDocument = saveScenarioDocument,
    private readonly delayMs = SAVE_DELAY_MS,
  ) {}

  /** Changes not yet saved, or a save still running. */
  pending(): boolean {
    return this.dirty || this.running !== null;
  }

  /** The document changed: it is saved soon. */
  changed(): void {
    this.dirty = true;
    this.timer ??= setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.delayMs);
    this.onChange();
  }

  /** Saves what isn't yet. Resolves with null once it is, else the error. */
  async flush(): Promise<ScenarioApiError | null> {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    // A save already running may have an older document.
    while (this.running !== null) await this.running;
    if (!this.dirty) return this.error;
    const doc = this.doc();
    if (doc === null) return null;
    this.dirty = false;
    this.error = null;
    const run = this.save(this.id, doc).then(
      (r) => (typeof r === "string" ? r : null),
      (err: unknown): ScenarioApiError => {
        console.error("scenario editor: saving the draft failed:", err);
        return "request_failed";
      },
    );
    this.running = run;
    this.onChange();
    const error = await run;
    this.running = null;
    this.error = error;
    if (error !== null) this.dirty = true;
    this.onChange();
    return error;
  }
}
