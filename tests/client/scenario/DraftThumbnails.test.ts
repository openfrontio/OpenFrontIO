import { afterEach, describe, expect, it, vi } from "vitest";
import {
  draftPixels,
  keepDraftThumbnail,
  loadDraftThumbnails,
  saveDraftThumbnail,
} from "../../../src/client/scenario/DraftThumbnails";
import {
  IMPASSABLE,
  land,
  newScenarioDocument,
} from "../../../src/client/scenario/ScenarioDocument";

const T1 = "2026-12-17T10:00:00.000Z";
const T2 = "2026-12-17T10:00:05.000Z";

/** As much of IndexedDB as the pictures use, over one Map. */
function fakeIndexedDB(rows: Map<string, unknown>) {
  const later = (f: () => void) => setTimeout(f, 0);
  const store = {
    put: (value: unknown, key: string) => void rows.set(key, value),
    delete: (key: string) => void rows.delete(key),
    openCursor: () => {
      const request: { result: unknown; onsuccess?: () => void } = {
        result: null,
      };
      const keys = [...rows.keys()];
      const step = () => {
        const key = keys.shift();
        request.result =
          key === undefined
            ? null
            : {
                key,
                value: rows.get(key),
                delete: () => void rows.delete(key),
                continue: step,
              };
        request.onsuccess!();
      };
      queueMicrotask(step);
      return request;
    },
  };
  const db = {
    close: () => {},
    transaction: () => {
      const tx: { objectStore: () => typeof store; oncomplete?: () => void } = {
        objectStore: () => store,
      };
      later(() => tx.oncomplete!());
      return tx;
    },
  };
  return {
    open: () => {
      const request: { result: typeof db; onsuccess?: () => void } = {
        result: db,
      };
      queueMicrotask(() => request.onsuccess!());
      return request;
    },
  };
}

describe("the pictures kept", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("are shown only while the draft is as it was saved here", async () => {
    vi.stubGlobal("indexedDB", fakeIndexedDB(new Map()));
    await keepDraftThumbnail("SAME0000", "same", T1);
    await keepDraftThumbnail("ELSEWHER", "old", T1);
    // Saved here again while the drafts were being listed.
    await keepDraftThumbnail("NEWER000", "newer", T2);
    expect(
      await loadDraftThumbnails([
        { id: "SAME0000", documentUpdatedAt: T1 },
        { id: "ELSEWHER", documentUpdatedAt: T2 },
        { id: "NEWER000", documentUpdatedAt: T1 },
        { id: "NONEHERE", documentUpdatedAt: T1 },
      ]),
    ).toEqual(
      new Map([
        ["SAME0000", "same"],
        ["NEWER000", "newer"],
      ]),
    );
  });

  it("go once their draft is no longer listed", async () => {
    const rows = new Map<string, unknown>([["BROKEN00", 5]]);
    vi.stubGlobal("indexedDB", fakeIndexedDB(rows));
    await keepDraftThumbnail("KEPT0000", "kept", T1);
    await keepDraftThumbnail("DELETED0", "gone", T1);
    const found = await loadDraftThumbnails([
      { id: "KEPT0000", documentUpdatedAt: T1 },
      { id: "BROKEN00", documentUpdatedAt: T1 },
    ]);
    expect([...found.keys()]).toEqual(["KEPT0000"]);
    expect([...rows.keys()]).toEqual(["KEPT0000"]);
  });
});

describe("a draft's picture", () => {
  it("shrinks the map to fit, keeping its shape", () => {
    const { width, height, rgba } = draftPixels(
      newScenarioDocument("Wide", 2000, 1000),
    );
    expect([width, height]).toEqual([400, 200]);
    expect(rgba).toHaveLength(400 * 200 * 4);
  });

  it("doesn't enlarge a small map", () => {
    const { width, height } = draftPixels(
      newScenarioDocument("Small", 100, 200),
    );
    expect([width, height]).toEqual([100, 200]);
  });

  it("draws land, water and impassable terrain where they are", () => {
    const doc = newScenarioDocument("Map", 100, 100);
    doc.terrain[10 * 100 + 5] = land(0);
    doc.terrain[10 * 100 + 6] = IMPASSABLE;
    const { rgba } = draftPixels(doc);
    const pixel = (x: number, y: number) =>
      [...rgba.slice((y * 100 + x) * 4, (y * 100 + x) * 4 + 4)].join();
    expect(pixel(5, 10)).toBe("190,220,138,255");
    expect(pixel(6, 10)).toBe("0,0,0,0");
    expect(pixel(7, 10)).toBe("71,133,181,255");
  });

  it("does without where the browser can't keep or draw them", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // jsdom has neither IndexedDB nor a canvas.
    await saveDraftThumbnail(
      "AAAAAAAA",
      newScenarioDocument("M", 100, 100),
      T1,
    );
    expect(
      await loadDraftThumbnails([{ id: "AAAAAAAA", documentUpdatedAt: T1 }]),
    ).toEqual(new Map());
    warn.mockRestore();
  });
});
