import { describe, expect, it } from "vitest";
import {
  LIVE_SNAPSHOT_TTL_MS,
  LiveSnapshotStore,
  MAX_LIVE_SNAPSHOTS,
  type StoredLiveSnapshot,
} from "../../src/client/LiveSnapshotStore";

/** Minimal in-memory IDBFactory sufficient for LiveSnapshotStore tests. */
function makeMemoryIdb(): IDBFactory {
  const stores = new Map<string, Map<string, StoredLiveSnapshot>>();

  const makeReq = <T>(getVal: () => T): IDBRequest<T> => {
    const req = {} as IDBRequest<T>;
    queueMicrotask(() => {
      try {
        (req as { result: T }).result = getVal();
        req.onsuccess?.(new Event("success"));
      } catch (err) {
        (req as { error: DOMException }).error = err as DOMException;
        req.onerror?.(new Event("error"));
      }
    });
    return req;
  };

  const db: Partial<IDBDatabase> = {
    get objectStoreNames() {
      return [...stores.keys()] as unknown as DOMStringList;
    },
    createObjectStore(name: string) {
      stores.set(name, new Map());
      return {} as IDBObjectStore;
    },
    deleteObjectStore(name: string) {
      stores.delete(name);
    },
    close() {},
    transaction(name: string) {
      const map = stores.get(name)!;
      const tx = {} as IDBTransaction;
      let pending = 0;
      let completeScheduled = false;
      const scheduleComplete = () => {
        pending++;
        queueMicrotask(() => {
          pending--;
          if (pending === 0 && !completeScheduled) {
            completeScheduled = true;
            setTimeout(() => {
              completeScheduled = false;
              if (pending === 0) {
                tx.oncomplete?.(new Event("complete"));
              }
            }, 0);
          }
        });
      };
      const store: Partial<IDBObjectStore> = {
        put(value: StoredLiveSnapshot) {
          scheduleComplete();
          return makeReq<IDBValidKey>(() => {
            map.set(value.gameID, value);
            return value.gameID;
          });
        },
        get(key: string) {
          scheduleComplete();
          return makeReq(() => map.get(key));
        },
        getAll() {
          scheduleComplete();
          return makeReq(() => [...map.values()]);
        },
        delete(key: string) {
          scheduleComplete();
          return makeReq(() => {
            map.delete(key);
            return undefined;
          });
        },
      };
      tx.objectStore = () => store as IDBObjectStore;
      return tx;
    },
  };

  return {
    open() {
      const req = { result: db as IDBDatabase } as IDBOpenDBRequest;
      queueMicrotask(() => {
        if (stores.size === 0) {
          req.onupgradeneeded?.({} as IDBVersionChangeEvent);
        }
        req.onsuccess?.(new Event("success"));
      });
      return req;
    },
  } as unknown as IDBFactory;
}

describe("LiveSnapshotStore", () => {
  it("saves and loads an uncompressed live snapshot", async () => {
    let now = 1_000_000;
    const store = new LiveSnapshotStore(makeMemoryIdb(), () => now);
    const payload = new Uint8Array([1, 2, 3, 4, 5]);

    await store.save({
      gameID: "game_1",
      tick: 450,
      gitCommit: "commit_a",
      savedAt: now,
      compressed: false,
      bytes: payload,
    });

    const loaded = await store.load("game_1", "commit_a");
    expect(loaded).not.toBeNull();
    expect(loaded!.tick).toBe(450);
    expect(loaded!.bytes).toEqual(payload);
  });

  it("rejects and deletes snapshots from a different gitCommit", async () => {
    const now = 1_000_000;
    const store = new LiveSnapshotStore(makeMemoryIdb(), () => now);

    await store.save({
      gameID: "game_2",
      tick: 300,
      gitCommit: "commit_old",
      savedAt: now,
      compressed: false,
      bytes: new Uint8Array([9, 8]),
    });

    expect(await store.load("game_2", "commit_new")).toBeNull();
    // Deleted on mismatch so even old commit won't see it now.
    expect(await store.load("game_2", "commit_old")).toBeNull();
  });

  it("rejects and deletes expired snapshots", async () => {
    let now = 1_000_000;
    const store = new LiveSnapshotStore(makeMemoryIdb(), () => now);

    await store.save({
      gameID: "game_3",
      tick: 300,
      gitCommit: "commit_a",
      savedAt: now,
      compressed: false,
      bytes: new Uint8Array([7]),
    });

    now += LIVE_SNAPSHOT_TTL_MS + 1;
    expect(await store.load("game_3", "commit_a")).toBeNull();
  });

  it("evicts oldest snapshots beyond MAX_LIVE_SNAPSHOTS", async () => {
    let now = 1_000_000;
    const store = new LiveSnapshotStore(makeMemoryIdb(), () => now);

    for (let i = 1; i <= MAX_LIVE_SNAPSHOTS + 2; i++) {
      now += 1000;
      await store.save({
        gameID: `game_${i}`,
        tick: 200 + i,
        gitCommit: "commit_a",
        savedAt: now,
        compressed: false,
        bytes: new Uint8Array([i]),
      });
    }

    // Oldest two should be evicted; newest MAX_LIVE_SNAPSHOTS retained.
    expect(await store.load("game_1", "commit_a")).toBeNull();
    expect(await store.load("game_2", "commit_a")).toBeNull();
    for (let i = 3; i <= MAX_LIVE_SNAPSHOTS + 2; i++) {
      const loaded = await store.load(`game_${i}`, "commit_a");
      expect(loaded?.tick).toBe(200 + i);
    }
  });
});
