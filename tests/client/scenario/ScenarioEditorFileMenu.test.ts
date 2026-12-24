/**
 * The menu beside undo and redo: Export PNG downloads the terrain, and
 * Import PNG replaces it, in one undoable edit, after resizing the map
 * if the image is another size. jsdom decodes no images, so the test
 * hands the import the pixels heightmapImage gives for a document.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "../../../src/client/scenario/ScenariosApi",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    listMyScenarios: vi.fn(async () => []),
  }),
);

vi.mock("../../../src/client/scenario/ScenarioDrafts", () => ({
  scenarioDrafts: { list: vi.fn(async () => []) },
}));

vi.mock("../../../src/client/Utils", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homeHref: () => "/",
}));

vi.mock("../../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn(async () => {}),
  showInGameConfirm: vi.fn(async () => true),
}));

vi.mock(
  "../../../src/client/scenario/HeightmapExport",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    downloadHeightmap: vi.fn(async () => {}),
  }),
);

vi.mock(
  "../../../src/client/scenario/HeightmapImport",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    openHeightmap: vi.fn(),
    heightmapPixels: vi.fn(),
  }),
);

import {
  showInGameAlert,
  showInGameConfirm,
} from "../../../src/client/InGameModal";
import { DocumentEditor } from "../../../src/client/scenario/DocumentEditor";
import {
  downloadHeightmap,
  heightmapImage,
} from "../../../src/client/scenario/HeightmapExport";
import {
  heightmapPixels,
  openHeightmap,
} from "../../../src/client/scenario/HeightmapImport";
import {
  IMPASSABLE,
  land,
  newScenarioDocument,
  type ScenarioDocument,
  WATER,
} from "../../../src/client/scenario/ScenarioDocument";
import "../../../src/client/scenario/ScenarioEditor";

type Editor = HTMLElement & {
  updateComplete: Promise<unknown>;
  editor: DocumentEditor | null;
  doc: ScenarioDocument | null;
  status: string;
  fileMenu: boolean;
  playMenu: boolean;
  width: number;
  height: number;
  resize(): Promise<void>;
};

/** A 100 x 100 scenario: land in rows 0-49, all of it South's. */
function landDoc(width = 100, height = 100): ScenarioDocument {
  const doc = newScenarioDocument("File menu", width, height);
  for (let t = 0; t < 50 * width; t++) {
    doc.terrain[t] = land(0);
    doc.owners[t] = 1;
  }
  doc.nations.push({
    id: "SOUTH001",
    name: "South",
    flag: null,
    troops: 1000,
    gold: 0,
    playable: true,
    team: null,
  });
  return doc;
}

async function open(doc: ScenarioDocument): Promise<Editor> {
  const el = window.document.createElement("scenario-editor") as Editor;
  window.document.body.appendChild(el);
  await el.updateComplete;
  el.editor = new DocumentEditor(doc, () => {});
  el.doc = doc;
  el.status = "ready";
  await el.updateComplete;
  return el;
}

/** The image import would read: `terrain`, `width` x `height`. */
function image(
  width: number,
  height: number,
  terrain: (t: number) => number,
): void {
  const doc = newScenarioDocument("Image", width, height);
  for (let t = 0; t < width * height; t++) doc.terrain[t] = terrain(t);
  vi.mocked(openHeightmap).mockResolvedValue({
    width,
    height,
    close: () => {},
  } as ImageBitmap);
  vi.mocked(heightmapPixels).mockReturnValue(
    new Uint8Array(heightmapImage(doc).buffer),
  );
}

async function openMenu(el: Editor): Promise<void> {
  el.querySelector<HTMLElement>("[data-file-menu]")!.click();
  await el.updateComplete;
}

/** Picks a file in Import PNG and waits for the import to finish. */
async function importPng(el: Editor, settled: () => void): Promise<void> {
  await openMenu(el);
  const input = el.querySelector<HTMLInputElement>("[data-import-heightmap]")!;
  Object.defineProperty(input, "files", {
    value: [new File([], "map.png")],
    configurable: true,
  });
  input.dispatchEvent(new Event("change"));
  await vi.waitFor(settled);
  await el.updateComplete;
}

afterEach(() => {
  window.document.body.replaceChildren();
  vi.clearAllMocks();
});

describe("Scenario editor file menu", () => {
  it("opens beside undo and redo, closing the Play menu", async () => {
    const el = await open(landDoc());
    el.playMenu = true;
    await openMenu(el);
    expect(el.fileMenu).toBe(true);
    expect(el.playMenu).toBe(false);
    const menu = el.querySelector("[data-file-menu-popover]")!;
    expect(menu.textContent).toContain("scenario_editor.import_heightmap");
    expect(menu.textContent).toContain("scenario_editor.export_heightmap");
    await openMenu(el);
    expect(el.querySelector("[data-file-menu-popover]")).toBeNull();
  });

  it("exports the open document and closes", async () => {
    const doc = landDoc();
    const el = await open(doc);
    await openMenu(el);
    el.querySelector<HTMLElement>("[data-export-heightmap]")!.click();
    await el.updateComplete;
    expect(downloadHeightmap).toHaveBeenCalledWith(doc);
    expect(el.fileMenu).toBe(false);
  });

  it("replaces the terrain in one undoable edit", async () => {
    const doc = landDoc();
    const el = await open(doc);
    const before = doc.terrain.slice();
    // Rows 0-24 turn to water, 25-49 stay land, 50 turns impassable.
    const want = (t: number) =>
      t < 25 * 100
        ? WATER
        : t < 50 * 100
          ? land(0)
          : t < 51 * 100
            ? IMPASSABLE
            : WATER;
    image(100, 100, want);
    await importPng(el, () => expect(el.editor!.canUndo()).toBe(true));
    expect(showInGameConfirm).not.toHaveBeenCalled();
    expect(el.fileMenu).toBe(false);
    for (let t = 0; t < 100 * 100; t++) expect(doc.terrain[t]).toBe(want(t));
    // The water took South's land there; the rest is South's still.
    expect(doc.owners[0]).toBe(0);
    expect(doc.owners[30 * 100]).toBe(1);
    el.editor!.undo();
    expect(doc.terrain).toEqual(before);
    expect(doc.owners[0]).toBe(1);
  });

  it("resizes to an image of another size once confirmed", async () => {
    const el = await open(landDoc());
    // A resize starts a session, which jsdom can't: this does what it
    // leaves behind.
    el.resize = vi.fn(async () => {
      const resized = newScenarioDocument("File menu", el.width, el.height);
      el.editor = new DocumentEditor(resized, () => {});
      el.doc = resized;
    });
    image(120, 100, (t) => (t % 120 < 60 ? land(3) : WATER));
    await importPng(el, () => expect(el.editor!.canUndo()).toBe(true));
    expect(showInGameConfirm).toHaveBeenCalledOnce();
    expect(el.resize).toHaveBeenCalledOnce();
    const doc = el.doc!;
    expect([doc.width, doc.height]).toEqual([120, 100]);
    expect(doc.terrain[0]).toBe(land(3));
    expect(doc.terrain[60]).toBe(WATER);
  });

  it("leaves the scenario alone when the resize is cancelled", async () => {
    const doc = landDoc();
    const el = await open(doc);
    el.resize = vi.fn(async () => {});
    vi.mocked(showInGameConfirm).mockResolvedValueOnce(false);
    image(120, 100, () => WATER);
    await importPng(el, () => expect(showInGameConfirm).toHaveBeenCalled());
    expect(el.resize).not.toHaveBeenCalled();
    expect(el.doc).toBe(doc);
    expect(doc.terrain[0]).toBe(land(0));
    expect(el.editor!.canUndo()).toBe(false);
  });

  it("refuses an image under the minimum size", async () => {
    const el = await open(landDoc());
    vi.mocked(openHeightmap).mockResolvedValue({
      width: 50,
      height: 300,
      close: () => {},
    } as ImageBitmap);
    await importPng(el, () => expect(showInGameAlert).toHaveBeenCalled());
    expect(showInGameAlert).toHaveBeenCalledWith(
      "scenario_editor.import_heightmap_too_small",
    );
    expect(el.editor!.canUndo()).toBe(false);
  });
});
