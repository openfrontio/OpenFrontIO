/**
 * The scenario bundle (docs/ScenarioEditor.md, "3. Snapshot" and "Map
 * bundles"): what players download to play a scenario or a map. It holds a
 * header, the map files and, for a scenario, the playable snapshot, plus a
 * thumbnail.
 *
 * Before gzip, a bundle is frames, each a little-endian u32 length and that
 * many bytes: the header (JSON), then the content, which is the manifest
 * (JSON), map.bin, map4x.bin, map16x.bin, the snapshot (only when the
 * bundle plays as a scenario) and the thumbnail (webp). The header comes
 * first in every format, so any build can read its `format`. Its `hash` is
 * the SHA-256 of the content's frames.
 *
 * Format 1 plays only as a scenario. Format 2 adds the header's `kinds`, what
 * the bundle plays as. A bundle that plays only as a scenario is still
 * written as format 1, which every build reads.
 *
 * A bundle is another player's upload, so loading one caps its inflated
 * size, checks every section and verifies the hash ("Untrusted bundles").
 */

import {
  CustomGameMap,
  GameMapSize,
  PlayerType,
} from "@openfront/engine-api/game/GameTypes";
import type { MapFiles } from "@openfront/engine-api/game/MapFiles";
import {
  type MapManifest,
  MapManifestSchema,
} from "@openfront/engine-api/game/MapManifest";
import type {
  SnapshotHeader,
  SnapshotHeaderPlayer,
} from "@openfront/engine-api/game/SnapshotHeader";
import { ID, SCENARIO_TEAMS } from "@openfront/engine-api/Schemas";
import { z } from "zod";
import {
  gunzipInBrowser,
  gzipInBrowser,
  InflateLimitError,
} from "../replay/BrowserGzip";
import { terrainMapFileLoader } from "../TerrainMapFileLoader";
import {
  isScenarioSize,
  MAX_NATIONS,
  MAX_SIDE,
  ScenarioConfigSchema,
  ScenarioNationSchema,
} from "./ScenarioDocument";

/**
 * The newest version of the bundle layout, which this build reads along with
 * the older ones. A change to it gets a new one.
 */
export const SCENARIO_BUNDLE_FORMAT = 2;

/** What a bundle plays as, in the order a header lists them. */
export const BUNDLE_KINDS = ["scenario", "map"] as const;
export type BundleKind = (typeof BUNDLE_KINDS)[number];

const BundleKindsSchema = z
  .array(z.enum(BUNDLE_KINDS))
  .min(1)
  .refine(
    (kinds) => kinds.every((k, i) => i === 0 || order(kinds[i - 1]) < order(k)),
    { message: "kinds must not repeat, in the order scenario, map" },
  );

function order(kind: BundleKind): number {
  return BUNDLE_KINDS.indexOf(kind);
}

// The three map files take 21/16 bytes a tile. A snapshot's tile lists take
// a byte a tile owned in one block, two in a checkerboard of two nations,
// and four with every tile a random one of 400 nations' (measured on
// exported 1000x1000 maps). The cap allows five, plus room for the
// thumbnail: about 166 MB on the largest map, 25M tiles.
const MAX_TILES = MAX_SIDE * MAX_SIDE;
export const MAX_BUNDLE_BYTES = MAX_TILES * (21 / 16 + 5) + 8 * 1024 * 1024;

export const ScenarioBundleHeaderSchema = z
  .object({
    format: z.union([z.literal(1), z.literal(2)]),
    /**
     * What the bundle plays as: format 2's alone. Format 1 plays only as a
     * scenario, which the parsed header gives as its kinds.
     */
    kinds: BundleKindsSchema.optional(),
    /** Which scenario and which of its published versions this is. */
    scenario: z.object({ id: ID, version: z.int().nonnegative() }),
    /** The build that exported it (its snapshot's gitCommit). */
    engineCommit: z.string().max(64),
    /**
     * For a lobby to show before the bundle is played. The snapshot's own
     * nations are what play and what assignments are checked against;
     * checkSnapshotNations refuses a bundle whose snapshot has others.
     */
    nations: z
      .array(
        ScenarioNationSchema.pick({
          id: true,
          name: true,
          flag: true,
          playable: true,
          team: true,
        }),
      )
      .max(MAX_NATIONS),
    /**
     * A team scenario's team count, for a lobby to deal its seats by team.
     * Its nations are each on one of the first that many teams.
     */
    playerTeams: ScenarioConfigSchema.shape.playerTeams,
    /** SHA-256 of the content, in hex. */
    hash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .refine((h) => (h.format === 2) === (h.kinds !== undefined), {
    message: "format 2 lists its kinds, and format 1 doesn't",
  })
  .refine(
    (h) =>
      h.nations.every((n) =>
        n.team === null
          ? h.playerTeams === undefined
          : SCENARIO_TEAMS.indexOf(n.team) < (h.playerTeams ?? 0),
      ),
    { message: "each nation is on one of the scenario's teams, or none is" },
  )
  .transform((h) => {
    const kinds: BundleKind[] = h.kinds ?? ["scenario"];
    return { ...h, kinds };
  });
export type ScenarioBundleHeader = z.infer<typeof ScenarioBundleHeaderSchema>;

/** A bundle as a map is played: the map, and nations at their spawns. */
export interface MapBundle {
  header: ScenarioBundleHeader;
  /** A Custom map at normal size, with all three map files. */
  files: MapFiles;
  /** webp. */
  thumbnail: Uint8Array;
}

/** A bundle as a scenario is played. */
export interface ScenarioBundle extends MapBundle {
  /** Uncompressed, as GameRunner.snapshot() writes it. */
  snapshot: Uint8Array;
}

/**
 * Why a bundle can't be loaded: it inflates past what a client loads, is a
 * format this build doesn't read, doesn't match its hash (or the one asked
 * for), or fails a check.
 */
export type ScenarioBundleProblem =
  | "too_large"
  | "format"
  | "hash"
  | "malformed";

export class ScenarioBundleError extends Error {
  constructor(
    readonly problem: ScenarioBundleProblem,
    message: string,
  ) {
    super(message);
  }
}

const malformed = (message: string) =>
  new ScenarioBundleError("malformed", message);

/**
 * Throws a "malformed" ScenarioBundleError unless every name the snapshot can
 * play is one the header names. The API screens the header's names, not the
 * snapshot's, and the header has no clan tags, so:
 *
 * - its players, and its game's nations, are each exactly the header's
 *   nations, in order, by id and name, as nations with no clan tag;
 * - its game lists no humans;
 * - every player a Nation or Spawn execution would add (when missing) is one
 *   of those nations, so a restored game gains no other player.
 *
 * An exported snapshot passes: its players and nations are the document's
 * nations, added in its order with its names and no tags, it has no humans,
 * and its executions are those nations' own.
 */
export function checkSnapshotNations(
  header: ScenarioBundleHeader,
  snapshot: Pick<
    SnapshotHeader,
    "players" | "nations" | "humanIDs" | "executionPlayerIDs"
  >,
): void {
  const areHeaderNations = (players: SnapshotHeaderPlayer[]) =>
    players.length === header.nations.length &&
    players.every(
      (p, i) =>
        p.type === PlayerType.Nation &&
        p.clanTag === null &&
        p.id === header.nations[i].id &&
        p.name === header.nations[i].name,
    );
  if (!areHeaderNations(snapshot.players)) {
    throw malformed("the snapshot's players aren't the header's nations");
  }
  if (!areHeaderNations(snapshot.nations)) {
    throw malformed("the snapshot's nations aren't the header's nations");
  }
  if (snapshot.humanIDs.length > 0) {
    throw malformed("the snapshot has humans");
  }
  const ids = new Set(header.nations.map((n) => n.id));
  if (!snapshot.executionPlayerIDs.every((id) => ids.has(id))) {
    throw malformed("the snapshot's executions add a player it doesn't have");
  }
}

/**
 * Throws a "malformed" ScenarioBundleError unless the manifest's nations are
 * exactly the header's nations, in order, by name and flag, and it adds no
 * others. The API screens the header's names, not the manifest's, and a map
 * is played with the manifest's nations, as checkSnapshotNations does for a
 * scenario's snapshot. A bundle exported as a map passes: both lists are the
 * document's nations.
 */
export function checkMapNations(
  header: ScenarioBundleHeader,
  manifest: Pick<
    MapManifest,
    "nations" | "additionalNations" | "custom_tribes"
  >,
): void {
  const same =
    manifest.nations.length === header.nations.length &&
    manifest.nations.every(
      (n, i) =>
        n.name === header.nations[i].name &&
        (n.flag ?? null) === header.nations[i].flag,
    );
  if (!same) throw malformed("the manifest's nations aren't the header's");
  if (
    (manifest.additionalNations ?? []).length > 0 ||
    (manifest.custom_tribes ?? []).length > 0
  ) {
    throw malformed("the manifest adds nations the header doesn't name");
  }
}

/** Everything a bundle holds but what the header derives from it. */
export type ScenarioBundleContent = Omit<
  ScenarioBundle,
  "header" | "snapshot"
> & {
  header: Omit<ScenarioBundleHeader, "format" | "kinds" | "hash"> & {
    /** What it plays as; ["scenario"] if not given. */
    kinds?: BundleKind[];
  };
  /** There exactly when the kinds have "scenario". */
  snapshot: Uint8Array | null;
};

/**
 * The gzipped bundle: format 1 if it plays only as a scenario, as every
 * build reads, and format 2 if it plays as a map. Throws if it is more than
 * a client loads, or its snapshot doesn't go with its kinds.
 */
export async function encodeScenarioBundle(
  bundle: ScenarioBundleContent,
): Promise<Uint8Array> {
  const { files } = bundle;
  const kinds = BundleKindsSchema.parse(bundle.header.kinds ?? ["scenario"]);
  if ((bundle.snapshot !== null) !== kinds.includes("scenario")) {
    throw new Error("a bundle has a snapshot exactly when it is a scenario");
  }
  const content = frames([
    new TextEncoder().encode(JSON.stringify(files.manifest)),
    files.mapBin!,
    files.map4xBin!,
    files.map16xBin!,
    ...(bundle.snapshot !== null ? [bundle.snapshot] : []),
    bundle.thumbnail,
  ]);
  const format = kinds.includes("map") ? 2 : 1;
  const header: z.input<typeof ScenarioBundleHeaderSchema> = {
    format,
    scenario: bundle.header.scenario,
    engineCommit: bundle.header.engineCommit,
    nations: bundle.header.nations,
    playerTeams: bundle.header.playerTeams,
    ...(format === 2 ? { kinds } : {}),
    hash: await sha256(content),
  };
  const head = frames([new TextEncoder().encode(JSON.stringify(header))]);
  const raw = new Uint8Array(head.length + content.length);
  if (raw.length > MAX_BUNDLE_BYTES) {
    throw new Error(`the bundle is ${raw.length} bytes, over what loads`);
  }
  raw.set(head);
  raw.set(content, head.length);
  return gzipInBrowser(raw);
}

/**
 * Reads a gzipped bundle to play as a scenario. Throws a ScenarioBundleError
 * if it inflates past MAX_BUNDLE_BYTES, is a format this build doesn't read,
 * has a section that fails its check, doesn't match its hash, isn't the
 * `expectedHash` a listing names for it, or doesn't play as a scenario. The
 * snapshot is checked when it is restored.
 */
export async function loadScenarioBundle(
  gzipped: Uint8Array,
  expectedHash?: string,
): Promise<ScenarioBundle> {
  const { snapshot, ...bundle } = await readBundle(gzipped, expectedHash);
  if (snapshot === null)
    throw malformed("the bundle doesn't play as a scenario");
  return { ...bundle, snapshot };
}

/**
 * Reads a gzipped bundle to play as a map, as loadScenarioBundle does, and
 * checks its nations with checkMapNations. Throws a ScenarioBundleError as
 * that does, or if it doesn't play as a map.
 */
export async function loadMapBundle(
  gzipped: Uint8Array,
  expectedHash?: string,
): Promise<MapBundle> {
  const { header, files, thumbnail } = await readBundle(gzipped, expectedHash);
  if (!header.kinds.includes("map")) {
    throw malformed("the bundle doesn't play as a map");
  }
  checkMapNations(header, files.manifest);
  return { header, files, thumbnail };
}

async function readBundle(
  gzipped: Uint8Array,
  expectedHash: string | undefined,
): Promise<MapBundle & { snapshot: Uint8Array | null }> {
  const raw = await gunzipInBrowser(gzipped, MAX_BUNDLE_BYTES).catch(
    (e: unknown) => {
      throw new ScenarioBundleError(
        e instanceof InflateLimitError ? "too_large" : "malformed",
        `the bundle doesn't inflate: ${String(e)}`,
      );
    },
  );
  const reader = new FrameReader(raw);
  const header = readHeader(reader.next());
  if (expectedHash !== undefined && header.hash !== expectedHash) {
    throw new ScenarioBundleError(
      "hash",
      "the bundle is not the scenario version asked for",
    );
  }
  const content = raw.subarray(reader.offset);
  if ((await sha256(content)) !== header.hash) {
    throw new ScenarioBundleError("hash", "the bundle doesn't match its hash");
  }
  const hasSnapshot = header.kinds.includes("scenario");
  // The manifest, three map files, the snapshot if any and the thumbnail.
  const expected = hasSnapshot ? 6 : 5;
  // Counted as they are read: an empty section costs only 4 bytes, so a
  // bundle can hold millions of them.
  const sections: Uint8Array[] = [];
  while (reader.offset < raw.length) {
    if (sections.length === expected) {
      throw malformed(
        `the bundle has more than ${expected} sections, its kinds (${header.kinds.join(", ")}) need ${expected}`,
      );
    }
    sections.push(reader.next());
  }
  if (sections.length !== expected) {
    throw malformed(
      `the bundle has ${sections.length} sections, its kinds (${header.kinds.join(", ")}) need ${expected}`,
    );
  }
  // Copies, so each file has its own buffer to transfer to a worker.
  const [manifestBytes, mapBin, map4xBin, map16xBin, ...rest] = sections.map(
    (section) => section.slice(),
  );
  const snapshot = hasSnapshot ? rest[0] : null;
  const thumbnail = rest[rest.length - 1];

  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch {
    throw malformed("the bundle's manifest is not JSON");
  }
  const manifest = MapManifestSchema.safeParse(manifestJson);
  if (!manifest.success) {
    throw malformed(`the bundle's manifest: ${manifest.error.message}`);
  }
  const { map, map4x, map16x } = manifest.data;
  const { width: w, height: h } = map;
  if (!isScenarioSize(w, h)) {
    throw malformed(`a ${w}x${h} map can't be a scenario`);
  }
  const sizes: [Uint8Array, typeof map, number][] = [
    [mapBin, map, 1],
    [map4xBin, map4x, 2],
    [map16xBin, map16x, 4],
  ];
  for (const [bin, meta, scale] of sizes) {
    if (meta.width !== w / scale || meta.height !== h / scale) {
      throw malformed(`the manifest's maps don't scale from ${w}x${h}`);
    }
    if (bin.length !== meta.width * meta.height) {
      throw malformed(
        `a ${meta.width}x${meta.height} map file has ${bin.length} bytes`,
      );
    }
  }
  if (!isWebp(thumbnail)) throw malformed("the thumbnail is not webp");

  return {
    header,
    files: {
      map: CustomGameMap,
      mapSize: GameMapSize.Normal,
      manifest: manifest.data,
      mapBin,
      map4xBin,
      map16xBin,
    },
    snapshot,
    thumbnail,
  };
}

let thumbnailUrl: string | null = null;

/**
 * Makes the client's map loader answer for the Custom map from this
 * bundle, so a game on it loads as one on a stock map does.
 */
export function useScenarioMap(bundle: MapBundle): void {
  if (thumbnailUrl !== null) URL.revokeObjectURL(thumbnailUrl);
  thumbnailUrl = URL.createObjectURL(
    new Blob([bundle.thumbnail as BlobPart], { type: "image/webp" }),
  );
  terrainMapFileLoader.setCustomMap(bundle.files, thumbnailUrl);
}

function readHeader(frame: Uint8Array): ScenarioBundleHeader {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(frame));
  } catch {
    throw malformed("the bundle's header is not JSON");
  }
  const format = (json as { format?: unknown } | null)?.format;
  if (format !== 1 && format !== 2) {
    throw new ScenarioBundleError(
      "format",
      `bundle format ${String(format)}, this build reads 1 to ${SCENARIO_BUNDLE_FORMAT}`,
    );
  }
  const header = ScenarioBundleHeaderSchema.safeParse(json);
  if (!header.success) {
    throw malformed(`the bundle's header: ${header.error.message}`);
  }
  return header.data;
}

function frames(sections: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(
    sections.reduce((n, section) => n + 4 + section.length, 0),
  );
  const view = new DataView(out.buffer);
  let at = 0;
  for (const section of sections) {
    view.setUint32(at, section.length, true);
    out.set(section, at + 4);
    at += 4 + section.length;
  }
  return out;
}

class FrameReader {
  offset = 0;
  private readonly view: DataView;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  }

  next(): Uint8Array {
    if (this.offset + 4 > this.bytes.length) {
      throw malformed("the bundle is cut short");
    }
    const length = this.view.getUint32(this.offset, true);
    const start = this.offset + 4;
    if (length > this.bytes.length - start) {
      throw malformed("the bundle is cut short");
    }
    this.offset = start + length;
    return this.bytes.subarray(start, this.offset);
  }
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

// A RIFF file of type WEBP.
function isWebp(bytes: Uint8Array): boolean {
  const ascii = (from: number) =>
    String.fromCharCode(...bytes.subarray(from, from + 4));
  return bytes.length >= 12 && ascii(0) === "RIFF" && ascii(8) === "WEBP";
}
