import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  draftPixels,
  loadDraftThumbnails,
  saveDraftWithThumbnail,
} from "../../../src/client/scenario/DraftThumbnails";
import {
  IMPASSABLE,
  land,
  newScenarioDocument,
} from "../../../src/client/scenario/ScenarioDocument";

const api = vi.hoisted(() => ({
  account: "ACCOUNT1" as string | null,
  save: vi.fn(),
}));
vi.mock("../../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  currentPublicId: () => api.account,
}));
vi.mock(
  "../../../src/client/scenario/ScenariosApi",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    saveScenarioDocument: api.save,
  }),
);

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

/** A canvas whose image names the colour of the first tile drawn on it. */
function fakeCanvas() {
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(readonly data: Uint8ClampedArray) {}
    },
  );
  let first = "";
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    putImageData: (image: ImageData) => {
      first = [...image.data.slice(0, 3)].join();
    },
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(
    () => first,
  );
}
const WATER_RGB = "71,133,181";
const LAND_RGB = "190,220,138";

describe("the pictures kept", () => {
  let rows: Map<string, unknown>;
  beforeEach(() => {
    rows = new Map();
    vi.stubGlobal("indexedDB", fakeIndexedDB(rows));
    fakeCanvas();
    api.account = "ACCOUNT1";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Saves the draft, as the API has it made at `savedAt`. */
  async function save(id: string, savedAt: string, doc = map()) {
    api.save.mockResolvedValueOnce({ documentUpdatedAt: savedAt });
    const before = rows.get(`${api.account}:${id}`);
    await saveDraftWithThumbnail(id, doc);
    await vi.waitFor(() =>
      expect(rows.get(`${api.account}:${id}`)).not.toBe(before),
    );
  }
  const map = () => newScenarioDocument("M", 100, 100);

  it("are shown only while the draft is as it was saved here", async () => {
    await save("SAME0000", T1);
    await save("ELSEWHER", T1);
    // Saved here again while the drafts were being listed.
    await save("NEWER000", T2);
    const found = await loadDraftThumbnails("ACCOUNT1", [
      { id: "SAME0000", documentUpdatedAt: T1 },
      { id: "ELSEWHER", documentUpdatedAt: T2 },
      { id: "NEWER000", documentUpdatedAt: T1 },
      { id: "NONEHERE", documentUpdatedAt: T1 },
    ]);
    expect([...found.keys()]).toEqual(["SAME0000", "NEWER000"]);
  });

  it("show what was saved, not what was painted since", async () => {
    const doc = map();
    let land1: (saved: object) => void = () => {};
    api.save.mockReturnValueOnce(new Promise((r) => (land1 = r)));
    const saving = saveDraftWithThumbnail("DRAFT000", doc);
    doc.terrain.fill(land(0));
    land1({ documentUpdatedAt: T1 });
    await saving;
    const load = () =>
      loadDraftThumbnails("ACCOUNT1", [
        { id: "DRAFT000", documentUpdatedAt: T1 },
      ]);
    await vi.waitFor(async () =>
      expect((await load()).get("DRAFT000")).toBe(WATER_RGB),
    );
    await save("DRAFT000", T1, doc);
    expect((await load()).get("DRAFT000")).toBe(LAND_RGB);
  });

  it("stay as they were when a save fails", async () => {
    api.save.mockResolvedValueOnce("request_failed");
    expect(await saveDraftWithThumbnail("DRAFT000", map())).toBe(
      "request_failed",
    );
    expect(rows.size).toBe(0);
  });

  it("go once their draft is no longer listed, and only the account's own", async () => {
    await save("KEPT0000", T1);
    await save("DELETED0", T1);
    rows.set("ACCOUNT1:BROKEN00", 5);
    api.account = "ACCOUNT2";
    await save("OTHERS00", T1);
    const found = await loadDraftThumbnails("ACCOUNT1", [
      { id: "KEPT0000", documentUpdatedAt: T1 },
      { id: "BROKEN00", documentUpdatedAt: T1 },
    ]);
    expect([...found.keys()]).toEqual(["KEPT0000"]);
    expect([...rows.keys()]).toEqual([
      "ACCOUNT1:KEPT0000",
      "ACCOUNT2:OTHERS00",
    ]);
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
    api.save.mockResolvedValueOnce({ documentUpdatedAt: T1 });
    expect(
      await saveDraftWithThumbnail(
        "AAAAAAAA",
        newScenarioDocument("M", 100, 100),
      ),
    ).toEqual({ documentUpdatedAt: T1 });
    expect(
      await loadDraftThumbnails("ACCOUNT1", [
        { id: "AAAAAAAA", documentUpdatedAt: T1 },
      ]),
    ).toEqual(new Map());
    warn.mockRestore();
  });
});
