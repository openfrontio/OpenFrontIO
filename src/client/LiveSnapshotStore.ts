import { GameID } from "@openfront/engine-api/Schemas";

const DB_NAME = "openfront-live-snapshots";
const DB_VERSION = 2;
const SNAPSHOTS_STORE = "snapshots";
const META_STORE = "meta";
const OPEN_TIMEOUT_MS = 3_000;

/** Keep at most this many live games' snapshots in IndexedDB. */
export const MAX_LIVE_SNAPSHOTS = 3;
/** Discard snapshots older than 4 hours (no live game lasts longer). */
export const LIVE_SNAPSHOT_TTL_MS = 4 * 60 * 60 * 1000;

export interface StoredLiveSnapshot {
  gameID: GameID;
  tick: number;
  gitCommit: string;
  savedAt: number;
  compressed: boolean;
  bytes: Uint8Array;
}

interface StoredLiveSnapshotMeta {
  gameID: GameID;
  tick: number;
  gitCommit: string;
  savedAt: number;
}

interface StoredLiveSnapshotBlob {
  compressed: boolean;
  bytes: Uint8Array;
}

export interface LoadedLiveSnapshot {
  gameID: GameID;
  tick: number;
  bytes: Uint8Array;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"));
  });
}

function openDatabase(
  idb: IDBFactory,
  timeoutMs = OPEN_TIMEOUT_MS,
): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      console.warn("live snapshot store: database did not open in time");
      resolve(null);
    }, timeoutMs);
    const open = idb.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      for (const name of [...db.objectStoreNames]) {
        db.deleteObjectStore(name);
      }
      db.createObjectStore(SNAPSHOTS_STORE);
      db.createObjectStore(META_STORE, { keyPath: "gameID" });
    };
    open.onsuccess = () => {
      const db = open.result;
      if (settled) {
        db.close();
        return;
      }
      settled = true;
      clearTimeout(timer);
      db.onversionchange = () => db.close();
      resolve(db);
    };
    open.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(open.error);
    };
  });
}

export async function gunzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("DecompressionStream unavailable");
  }
  const stream = new DecompressionStream("gzip");
  const writer = stream.writable.getWriter();
  const writeDone = writer
    .write(bytes as Uint8Array<ArrayBuffer>)
    .then(() => writer.close());
  const chunks: Uint8Array[] = [];
  let totalLength = 0;
  const reader = stream.readable.getReader();
  while (true) {
    const { value, done: readerDone } = await reader.read();
    if (readerDone) break;
    chunks.push(value);
    totalLength += value.byteLength;
  }
  await writeDone;
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export class LiveSnapshotStore {
  private dbPromise: Promise<IDBDatabase | null> | null = null;

  constructor(
    private readonly idb: IDBFactory | undefined = globalThis.indexedDB,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private getDb(): Promise<IDBDatabase | null> {
    if (this.idb === undefined) return Promise.resolve(null);
    this.dbPromise ??= openDatabase(this.idb)
      .then((db) => {
        if (db === null) {
          this.dbPromise = null;
        }
        return db;
      })
      .catch((err) => {
        console.warn("live snapshot store: failed to open IndexedDB", err);
        this.dbPromise = null;
        return null;
      });
    return this.dbPromise;
  }

  /**
   * Saves (or replaces) the live snapshot for `record.gameID` and evicts
   * expired or excess snapshots using metadata-only reads so unrelated
   * snapshot payloads are never deserialized during eviction.
   */
  async save(record: StoredLiveSnapshot): Promise<void> {
    const db = await this.getDb();
    if (db === null) return;
    try {
      const tx = db.transaction([SNAPSHOTS_STORE, META_STORE], "readwrite");
      const txDone = done(tx);
      const snapshots = tx.objectStore(SNAPSHOTS_STORE);
      const metaStore = tx.objectStore(META_STORE);

      const meta: StoredLiveSnapshotMeta = {
        gameID: record.gameID,
        tick: record.tick,
        gitCommit: record.gitCommit,
        savedAt: record.savedAt,
      };
      const blob: StoredLiveSnapshotBlob = {
        compressed: record.compressed,
        bytes: record.bytes,
      };
      snapshots.put(blob, record.gameID);
      metaStore.put(meta);

      const allMeta = (await request(
        metaStore.getAll(),
      )) as StoredLiveSnapshotMeta[];
      const cutoff = this.now() - LIVE_SNAPSHOT_TTL_MS;
      const keep: StoredLiveSnapshotMeta[] = [];
      for (const entry of allMeta) {
        if (entry.savedAt < cutoff && entry.gameID !== record.gameID) {
          metaStore.delete(entry.gameID);
          snapshots.delete(entry.gameID);
        } else {
          keep.push(entry);
        }
      }
      if (keep.length > MAX_LIVE_SNAPSHOTS) {
        keep.sort((a, b) => b.savedAt - a.savedAt);
        for (const extra of keep.slice(MAX_LIVE_SNAPSHOTS)) {
          metaStore.delete(extra.gameID);
          snapshots.delete(extra.gameID);
        }
      }
      await txDone;
    } catch (err) {
      console.warn("live snapshot store: save failed", err);
    }
  }

  /**
   * Loads the live snapshot for `gameID` if it exists, is not expired, and was
   * written by `expectedGitCommit`. Any stale, mismatched, or corrupt entry is
   * deleted and `null` is returned so the caller falls back to full replay.
   */
  async load(
    gameID: GameID,
    expectedGitCommit: string,
  ): Promise<LoadedLiveSnapshot | null> {
    if (!expectedGitCommit) return null;
    const db = await this.getDb();
    if (db === null) return null;
    try {
      const metaTx = db.transaction(META_STORE, "readonly");
      const meta = (await request(
        metaTx.objectStore(META_STORE).get(gameID),
      )) as StoredLiveSnapshotMeta | undefined;
      if (meta === undefined) return null;

      const expired = this.now() - meta.savedAt > LIVE_SNAPSHOT_TTL_MS;
      const commitMismatch = meta.gitCommit !== expectedGitCommit;
      if (expired || commitMismatch || meta.tick <= 0) {
        await this.delete(gameID);
        return null;
      }

      const blobTx = db.transaction(SNAPSHOTS_STORE, "readonly");
      const blob = (await request(
        blobTx.objectStore(SNAPSHOTS_STORE).get(gameID),
      )) as StoredLiveSnapshotBlob | undefined;
      if (blob === undefined) {
        await this.delete(gameID);
        return null;
      }

      const rawBytes = blob.compressed
        ? await gunzipBytes(blob.bytes)
        : blob.bytes;
      return {
        gameID: meta.gameID,
        tick: meta.tick,
        bytes: rawBytes,
      };
    } catch (err) {
      console.warn("live snapshot store: load failed, discarding entry", err);
      await this.delete(gameID);
      return null;
    }
  }

  async delete(gameID: GameID): Promise<void> {
    const db = await this.getDb();
    if (db === null) return;
    try {
      const tx = db.transaction([SNAPSHOTS_STORE, META_STORE], "readwrite");
      const txDone = done(tx);
      tx.objectStore(SNAPSHOTS_STORE).delete(gameID);
      tx.objectStore(META_STORE).delete(gameID);
      await txDone;
    } catch (err) {
      console.warn("live snapshot store: delete failed", err);
    }
  }
}

export const liveSnapshotStore = new LiveSnapshotStore();
