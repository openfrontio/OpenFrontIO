/**
 * The scenario editor's Terrain and Scenario tabs: which tools and nations
 * each shows in the one panel, the tool a switch keeps, the Terrain tab's
 * map nations and their markers, and what Play starts on each. The editor engine and
 * renderer don't run in jsdom, so the test opens the editor on a document by
 * setting the state a session would.
 */

import { Structures, UnitType } from "@openfront/engine-api/game/GameTypes";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "../../../src/client/scenario/ScenariosApi",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    listMyScenarios: vi.fn(async () => []),
    // Publishing goes no further than the request.
    publishScenarioVersion: vi.fn(async () => "request_failed"),
    uploadVersionDocument: vi.fn(async () => ({ version: 1 })),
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
}));

vi.mock("../../../src/client/ClientEnv", async (importOriginal) => {
  const env =
    await importOriginal<typeof import("../../../src/client/ClientEnv")>();
  return { ...env, ClientEnv: { ...env.ClientEnv, gitCommit: () => "COMMIT" } };
});

// A test play's export and start; ScenarioStart.test.ts runs the real ones.
vi.mock(
  "../../../src/client/scenario/ScenarioExport",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    exportScenario: vi.fn(async () => new Uint8Array([1, 2, 3])),
  }),
);

vi.mock("../../../src/client/scenario/ScenarioStart", () => ({
  mapGameStart: vi.fn(async () => ({ gameID: "MAPGAME1" })),
  scenarioGameStart: vi.fn(async () => ({ gameID: "SCENGAME" })),
}));

import { showInGameAlert } from "../../../src/client/InGameModal";
import { DocumentEditor } from "../../../src/client/scenario/DocumentEditor";
import {
  land,
  newScenarioDocument,
  type ScenarioDocument,
  WATER,
} from "../../../src/client/scenario/ScenarioDocument";
import {
  spawnMarkers,
  toolOnTab,
} from "../../../src/client/scenario/ScenarioEditor";
import { exportScenario } from "../../../src/client/scenario/ScenarioExport";
import {
  listMyScenarios,
  publishScenarioVersion,
  uploadVersionDocument,
} from "../../../src/client/scenario/ScenariosApi";
import {
  mapGameStart,
  scenarioGameStart,
} from "../../../src/client/scenario/ScenarioStart";

const W = 100;
const H = 100;
const tile = (x: number, y: number) => y * W + x;

type Editor = HTMLElement & { updateComplete: Promise<unknown> };

/** The state startSession leaves once the engine is up. */
type Session = {
  editor: DocumentEditor | null;
  doc: ScenarioDocument | null;
  status: string;
};

/**
 * A document with land in rows 0-49, three nations (North, South owning
 * rows 10-19, and Nowhere), and two map nations: Alpha at (5, 5) and Beta
 * at (30, 30).
 */
function document3(): { doc: ScenarioDocument; editor: DocumentEditor } {
  const doc = newScenarioDocument("Tabs", W, H);
  const editor = new DocumentEditor(doc, () => {});
  const tiles = Array.from({ length: 50 * W }, (_, t) => t);
  editor.apply({
    type: "set_terrain",
    tiles,
    terrain: tiles.map(() => land(0)),
  });
  const nation = (id: string, name: string) => ({
    id,
    name,
    flag: null,
    troops: 1000,
    gold: 0,
    playable: true,
    team: null,
  });
  editor.apply({ type: "add_nation", nation: nation("NORTH001", "North") });
  editor.apply({ type: "add_nation", nation: nation("SOUTH001", "South") });
  editor.apply({ type: "add_nation", nation: nation("NOWHERE1", "Nowhere") });
  editor.apply({
    type: "set_owner",
    tiles: tiles.filter((t) => t >= 10 * W && t < 20 * W),
    owner: "SOUTH001",
  });
  editor.apply({
    type: "add_map_nation",
    nation: { id: "ALPHA001", name: "Alpha", flag: null, spawn: 5 * W + 5 },
  });
  editor.apply({
    type: "add_map_nation",
    nation: { id: "BETA0001", name: "Beta", flag: "fr", spawn: 30 * W + 30 },
  });
  editor.commit();
  return { doc, editor };
}

async function open(): Promise<Editor> {
  const el = window.document.createElement("scenario-editor") as Editor;
  window.document.body.appendChild(el);
  await el.updateComplete;
  const { doc, editor } = document3();
  const session = el as unknown as Session;
  session.editor = editor;
  session.doc = doc;
  session.status = "ready";
  await el.updateComplete;
  return el;
}

function button(el: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...el.querySelectorAll("button")].find(
    (b) => b.textContent!.trim() === label,
  );
}

function tools(el: HTMLElement): string[] {
  return [...el.querySelectorAll("button")]
    .map((b) => b.textContent!.trim())
    .filter((t) => t.startsWith("scenario_editor.tool_"));
}

function pressed(el: HTMLElement): string | undefined {
  return [...el.querySelectorAll('button[aria-pressed="true"]')]
    .map((b) => b.textContent!.trim())
    .find((t) => t.startsWith("scenario_editor.tool_"));
}

async function click(el: Editor, b: HTMLElement | null | undefined) {
  b!.click();
  await el.updateComplete;
}

async function tab(el: Editor, t: "terrain" | "scenario") {
  await click(el, el.querySelector<HTMLElement>(`[data-tab="${t}"]`));
}

function text(el: HTMLElement): string {
  return el.textContent!;
}

/** The editor's private parts the tests drive. */
type Internals = Session & {
  camera: unknown;
  gestures: unknown;
  draftId: string | null;
  session: unknown;
  saver: unknown;
  onPointerDown(e: unknown): void;
  onPointerMove(e: unknown): void;
  onPointerUp(e: unknown): void;
  placeSpawnMarkers(canvas: {
    clientWidth: number;
    clientHeight: number;
  }): void;
  placeSelection(canvas: { clientWidth: number; clientHeight: number }): void;
};

// A 100px canvas looking at the whole map at 1px a tile, so a tile's
// screen point is its map point.
const RECT = { left: 0, top: 0, width: 100, height: 100 } as DOMRect;

function lookAtMap(el: Editor): Internals {
  const editor = el as unknown as Internals;
  editor.camera = {
    x: 50,
    y: 50,
    zoom: 1,
    worldAt: (x: number, y: number, w: number, h: number) => ({
      x: x - w / 2 + 50,
      y: y - h / 2 + 50,
    }),
  };
  editor.gestures = { active: false, down() {}, move() {}, up() {} };
  return editor;
}

function pointer(x: number, y: number, button = 0) {
  return {
    currentTarget: {
      setPointerCapture() {},
      getBoundingClientRect: () => RECT,
      style: {},
    },
    pointerId: 1,
    pointerType: "mouse",
    button,
    buttons: button === 2 ? 2 : 1,
    clientX: x,
    clientY: y,
  };
}

describe("the scenario editor's tabs", () => {
  afterEach(() => {
    window.document.body.innerHTML = "";
  });

  it("opens on the Terrain tab, with the map's tools and size", async () => {
    const el = await open();
    expect(
      el.querySelector('[data-tab="terrain"]')!.getAttribute("aria-selected"),
    ).toBe("true");
    expect(tools(el)).toEqual([
      "scenario_editor.tool_paint",
      "scenario_editor.tool_select",
      "scenario_editor.tool_nations",
    ]);
    expect(pressed(el)).toBe("scenario_editor.tool_paint");
    // The picked one's highlight, and the key it shows.
    const paint = button(el, "scenario_editor.tool_paint")!;
    expect(paint.className).toContain("aria-pressed:bg-malibu-blue");
    expect(paint.dataset.key).toBe("B");
    expect(button(el, "scenario_editor.settings")).toBeUndefined();
    // Erasing territory is a scenario thing.
    expect(button(el, "scenario_editor.paint_erase")).toBeUndefined();
    // The map's size is the Terrain tab's settings.
    expect(button(el, "scenario_editor.resize")).toBeUndefined();
    expect(text(el)).toContain("scenario_editor.map_size");
    await click(el, button(el, "scenario_editor.change_size"));
    expect(button(el, "scenario_editor.resize")).toBeDefined();
    await tab(el, "scenario");
    expect(button(el, "scenario_editor.resize")).toBeUndefined();
  });

  it("picks a tool by its key, and hides its options when picked again", async () => {
    const el = await open();
    const key = async (k: string) => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: k }));
      await el.updateComplete;
    };
    expect(button(el, "scenario_editor.water")).toBeDefined();
    await key("m");
    expect(pressed(el)).toBe("scenario_editor.tool_select");
    expect(text(el)).toContain("scenario_editor.hint_select");
    await key("N");
    expect(pressed(el)).toBe("scenario_editor.tool_nations");
    // Units is the Scenario tab's.
    await key("u");
    expect(pressed(el)).toBe("scenario_editor.tool_nations");
    await key("b");
    expect(pressed(el)).toBe("scenario_editor.tool_paint");

    await click(el, button(el, "scenario_editor.tool_paint"));
    expect(pressed(el)).toBe("scenario_editor.tool_paint");
    expect(button(el, "scenario_editor.water")).toBeUndefined();
    await key("b");
    expect(button(el, "scenario_editor.water")).toBeDefined();

    await tab(el, "scenario");
    await key("u");
    expect(pressed(el)).toBe("scenario_editor.tool_units");
    expect(button(el, "unit_type.city")!.ariaPressed).toBe("true");
  });

  it("shows the Scenario tab's tools and settings, and no map size", async () => {
    const el = await open();
    await tab(el, "scenario");
    expect(tools(el)).toEqual([
      "scenario_editor.tool_nations",
      "scenario_editor.tool_units",
    ]);
    expect(text(el)).not.toContain("scenario_editor.map_size");
    expect(button(el, "scenario_editor.settings")).toBeDefined();
    expect(button(el, "scenario_editor.paint_erase")).toBeDefined();
    // Play and Publish are on both.
    expect(button(el, "scenario_editor.test_play")).toBeDefined();
    expect(button(el, "scenario_editor.publish")).toBeDefined();
  });

  it("shows the size inputs at the foot of the panel until cancelled", async () => {
    const el = await open();
    const panel = el.querySelector<HTMLElement>("#scenario-editor-panel")!;
    const inputs = () => panel.querySelectorAll('input[type="number"]').length;
    expect(inputs()).toBe(0);
    await click(el, button(el, "scenario_editor.change_size"));
    expect(inputs()).toBe(2);
    const width = () =>
      panel.querySelector<HTMLInputElement>('input[type="number"]')!;
    width().value = "400";
    width().dispatchEvent(new Event("input"));
    await click(el, button(el, "common.cancel"));
    expect(inputs()).toBe(0);
    // What was typed goes too.
    await click(el, button(el, "scenario_editor.change_size"));
    expect(width().value).toBe("100");
  });

  it("undoes and redoes from the top bar", async () => {
    const el = await open();
    const { doc } = el as unknown as Session;
    const undo = () => button(el, "scenario_editor.undo")!;
    const redo = () => button(el, "scenario_editor.redo")!;
    expect(el.querySelector("#scenario-editor-panel")!.contains(undo())).toBe(
      false,
    );
    expect(redo().disabled).toBe(true);
    await click(el, undo());
    expect(doc!.nations).toHaveLength(0);
    expect(undo().disabled).toBe(true);
    await click(el, redo());
    expect(doc!.nations).toHaveLength(3);
  });

  it("shows elevation for land only, and the brush's size unless filling", async () => {
    const el = await open();
    const sliders = () => el.querySelectorAll('input[type="range"]').length;
    expect(sliders()).toBe(2);
    await click(el, button(el, "scenario_editor.water"));
    expect(button(el, "scenario_editor.water")!.ariaPressed).toBe("true");
    expect(sliders()).toBe(1);
    await click(el, button(el, "scenario_editor.paint_fill"));
    expect(sliders()).toBe(0);
  });

  it("says what a click or drag does with the picked tool", async () => {
    const el = await open();
    const hint = () =>
      el.querySelector("#scenario-editor-hint")!.textContent!.trim();
    expect(hint()).toBe("scenario_editor.hint_brush_terrain");
    await click(el, button(el, "scenario_editor.paint_fill"));
    expect(hint()).toBe("scenario_editor.hint_fill_terrain");
    await click(el, button(el, "scenario_editor.tool_nations"));
    expect(hint()).toBe("scenario_editor.hint_spawns");
    await click(el, button(el, "Alpha"));
    await click(el, button(el, "scenario_editor.spawn_set"));
    expect(hint()).toBe("scenario_editor.spawn_set_hint");
    await tab(el, "scenario");
    expect(hint()).toBe("scenario_editor.hint_pick_nation");
    await click(el, button(el, "North"));
    expect(hint()).toBe("scenario_editor.hint_fill_nation");
    await click(el, button(el, "scenario_editor.paint_erase"));
    expect(hint()).toBe("scenario_editor.hint_erase");
    await click(el, button(el, "scenario_editor.paint_brush"));
    expect(hint()).toBe("scenario_editor.hint_paint_nation");
    await click(el, button(el, "scenario_editor.tool_units"));
    expect(hint()).toBe("scenario_editor.hint_structure");
    const { editor, doc } = el as unknown as Session;
    editor!.apply({
      type: "set_config",
      config: {
        ...doc!.config,
        disabledUnits: [...Structures.types, UnitType.Warship],
      },
    });
    await click(el, button(el, "scenario_editor.tool_units"));
    expect(hint()).toBe("scenario_editor.units_all_disabled");
  });

  it("closes the settings with their close button", async () => {
    const el = await open();
    await tab(el, "scenario");
    await click(el, button(el, "scenario_editor.settings"));
    const close = el.querySelector<HTMLButtonElement>(
      'button[aria-label="common.close"]',
    );
    expect(close).not.toBeNull();
    await click(el, close!);
    expect(el.querySelector('button[aria-label="common.close"]')).toBeNull();
    expect(text(el)).not.toContain("difficulty.difficulty");
  });

  it("lists the map's nations on Terrain and the scenario's on Scenario", async () => {
    const el = await open();
    // In the one panel, under Nations.
    expect(button(el, "Alpha")).toBeUndefined();
    await click(el, button(el, "scenario_editor.tool_nations"));
    expect(button(el, "North")).toBeUndefined();
    await click(el, button(el, "Alpha"));
    expect(text(el)).toContain("scenario_editor.name");
    expect(text(el)).toContain("scenario_editor.flag");
    expect(text(el)).toContain("scenario_editor.spawn_at");
    for (const field of ["troops", "gold", "playable", "allies"]) {
      expect(text(el)).not.toContain(`scenario_editor.${field}`);
    }

    // Nations stays picked.
    await tab(el, "scenario");
    expect(pressed(el)).toBe("scenario_editor.tool_nations");
    expect(button(el, "Alpha")).toBeUndefined();
    await click(el, button(el, "North"));
    expect(text(el)).toContain("scenario_editor.name");
    expect(text(el)).toContain("scenario_editor.flag");
    for (const field of ["troops", "gold", "playable", "allies"]) {
      expect(text(el)).toContain(`scenario_editor.${field}`);
    }
    expect(text(el)).not.toContain("scenario_editor.spawn_at");
  });

  it("removes a map nation from its panel, and leaves the scenario's", async () => {
    const el = await open();
    const session = el as unknown as Session;
    const nations = structuredClone(session.doc!.nations);
    await click(el, button(el, "scenario_editor.tool_nations"));
    await click(el, button(el, "Alpha"));
    await click(el, button(el, "scenario_editor.remove_nation"));
    expect(session.doc!.mapNations.map((n) => n.id)).toEqual(["BETA0001"]);
    expect(session.doc!.nations).toEqual(nations);
    expect(button(el, "Alpha")).toBeUndefined();
    session.editor!.undo();
    expect(session.doc!.mapNations.map((n) => n.id)).toEqual([
      "ALPHA001",
      "BETA0001",
    ]);
  });

  it("adds a map nation with no spawn from Add nation, and picks it", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    const canvas = { clientWidth: 100, clientHeight: 100 };
    await click(el, button(el, "scenario_editor.tool_nations"));
    expect(text(el)).not.toContain("scenario_editor.no_spawn");
    expect(text(el)).not.toContain("scenario_editor.spawns_missing");

    await click(el, button(el, "scenario_editor.add_nation"));
    const added = editor.doc!.mapNations[2];
    expect(added).toMatchObject({ flag: null, spawn: null });
    // Picked: its row is open, and says it has no spawn, as the list does.
    expect(text(el)).toContain("scenario_editor.spawn_none");
    expect(text(el)).toContain("scenario_editor.no_spawn");
    expect(text(el)).toContain("scenario_editor.spawns_missing");
    // The next click on land places it; no marker until the pointer moves.
    expect(
      button(el, "scenario_editor.spawn_set")!.getAttribute("aria-pressed"),
    ).toBe("true");
    const marker = el.querySelector<HTMLElement>(
      `[data-spawn-marker="${added.id}"]`,
    )!;
    editor.placeSpawnMarkers(canvas);
    expect(marker.hidden).toBe(true);
    // One undo step.
    editor.editor!.undo();
    expect(editor.doc!.mapNations).toHaveLength(2);
  });

  it("picks a map nation by its marker, and a click, right click or drag moves or adds none", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    const spawns = () => editor.doc!.mapNations.map((n) => n.spawn);
    await click(el, button(el, "scenario_editor.tool_nations"));

    // A click on a marker picks it and moves nothing.
    editor.onPointerDown(pointer(30.5, 30.5));
    editor.onPointerUp(pointer(30.5, 30.5));
    await el.updateComplete;
    expect(button(el, "Beta")!.getAttribute("aria-pressed")).toBe("true");

    // On land away from a marker: no nation added.
    editor.onPointerDown(pointer(60.5, 40.5));
    editor.onPointerUp(pointer(60.5, 40.5));
    // A right click with Beta picked: Beta stays.
    editor.onPointerDown(pointer(60.5, 40.5, 2));
    editor.onPointerUp(pointer(60.5, 40.5, 2));
    // A drag from Alpha's marker pans.
    editor.onPointerDown(pointer(5.5, 5.5));
    editor.onPointerMove(pointer(25.5, 15.5));
    editor.onPointerUp(pointer(25.5, 15.5));
    await el.updateComplete;
    expect(spawns()).toEqual([5 * W + 5, 30 * W + 30]);
    expect(button(el, "Beta")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("sets the picked map nation's spawn where a click lands after Set spawn", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    const canvas = { clientWidth: 100, clientHeight: 100 };
    const leftClick = async (x: number, y: number) => {
      editor.onPointerDown(pointer(x, y));
      editor.onPointerUp(pointer(x, y));
      await el.updateComplete;
    };
    const setSpawn = () => button(el, "scenario_editor.spawn_set")!;
    const beta = () =>
      el.querySelector<HTMLElement>('[data-spawn-marker="BETA0001"]')!;
    await click(el, button(el, "scenario_editor.tool_nations"));
    await click(el, button(el, "Beta"));
    await click(el, setSpawn());
    expect(setSpawn().getAttribute("aria-pressed")).toBe("true");
    expect(text(el)).toContain("scenario_editor.spawn_set_hint");

    // The marker follows the pointer.
    editor.onPointerMove(pointer(70, 20));
    editor.placeSpawnMarkers(canvas);
    expect(beta().style.transform).toBe("translate(70px, 20px)");

    // Water, or off the map: nothing moves, and it keeps waiting for land.
    await leftClick(60.5, 80.5);
    expect(editor.doc!.mapNations[1].spawn).toBe(30 * W + 30);
    expect(text(el)).toContain("scenario_editor.spawn_land");
    expect(setSpawn().getAttribute("aria-pressed")).toBe("true");
    await click(el, setSpawn());
    await click(el, setSpawn());
    await leftClick(-5, 40.5);
    expect(editor.doc!.mapNations[1].spawn).toBe(30 * W + 30);
    expect(setSpawn().getAttribute("aria-pressed")).toBe("true");

    // On Alpha's marker: Beta's spawn goes there, rather than Alpha picked,
    // and that ends it.
    await leftClick(5.5, 5.5);
    expect(editor.doc!.mapNations[1].spawn).toBe(5 * W + 5);
    expect(editor.doc!.mapNations).toHaveLength(2);
    expect(button(el, "Beta")!.getAttribute("aria-pressed")).toBe("true");
    expect(setSpawn().getAttribute("aria-pressed")).toBe("false");
    editor.placeSpawnMarkers(canvas);
    expect(beta().style.transform).toBe("translate(5.5px, 5.5px)");

    // A click now places nothing.
    await leftClick(60.5, 40.5);
    expect(editor.doc!.mapNations.map((n) => n.spawn)).toEqual([
      5 * W + 5,
      5 * W + 5,
    ]);

    // Escape, or picking another nation, cancels.
    await click(el, button(el, "Beta"));
    await click(el, setSpawn());
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await el.updateComplete;
    expect(setSpawn().getAttribute("aria-pressed")).toBe("false");
    await click(el, setSpawn());
    await click(el, button(el, "Alpha"));
    expect(setSpawn().getAttribute("aria-pressed")).toBe("false");

    // The nation placed removed: a click places nothing, and picks Alpha's
    // marker as a click does.
    await click(el, setSpawn());
    editor.editor!.apply({ type: "remove_map_nation", id: "ALPHA001" });
    await el.updateComplete;
    await leftClick(90.5, 45.5);
    expect(editor.doc!.mapNations.map((n) => n.spawn)).toEqual([5 * W + 5]);

    // A nation just added: its marker shows once it follows the pointer.
    await click(el, button(el, "scenario_editor.add_nation"));
    const added = editor.doc!.mapNations[1];
    const marker = () =>
      el.querySelector<HTMLElement>(`[data-spawn-marker="${added.id}"]`)!;
    editor.onPointerMove(pointer(40, 20));
    editor.placeSpawnMarkers(canvas);
    expect(marker().hidden).toBe(false);
    expect(marker().style.transform).toBe("translate(40px, 20px)");
    await leftClick(40.5, 20.5);
    expect(added.spawn).toBe(20 * W + 40);
    expect(text(el)).toContain("scenario_editor.spawn_at");
    // Undo takes the spawn away again.
    editor.editor!.undo();
    expect(editor.doc!.mapNations[1].spawn).toBeNull();

    // A move under the slop pans the map with the pointer, so the release
    // point is the one clicked.
    await click(el, setSpawn());
    editor.onPointerDown(pointer(40.5, 20.5));
    editor.onPointerMove(pointer(43.5, 20.5));
    editor.onPointerUp(pointer(43.5, 20.5));
    expect(editor.doc!.mapNations[1].spawn).toBe(20 * W + 43);
  });

  it("picks the highlighted marker of two on one tile", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    editor.editor!.apply({
      type: "set_map_nation",
      id: "BETA0001",
      spawn: 5 * W + 5,
    });
    editor.editor!.commit();
    await click(el, button(el, "scenario_editor.tool_nations"));
    for (const name of ["Alpha", "Beta"]) {
      await click(el, button(el, name));
      editor.onPointerDown(pointer(5.5, 5.5));
      editor.onPointerUp(pointer(5.5, 5.5));
      await el.updateComplete;
      expect(button(el, name)!.getAttribute("aria-pressed")).toBe("true");
    }
  });

  it("selects a box by dragging, and moves what it holds by dragging it", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    const doc = editor.doc!;
    const canvas = { clientWidth: 100, clientHeight: 100 };
    const box = () =>
      el.querySelector<HTMLElement>("#scenario-editor-selection")!.style;
    const drag = (x0: number, y0: number, x1: number, y1: number) => {
      editor.onPointerDown(pointer(x0, y0));
      editor.onPointerMove(pointer(x1, y1));
      editor.onPointerUp(pointer(x1, y1));
      editor.placeSelection(canvas);
      // Its size, in the player's language.
      expect(
        el.querySelector<HTMLElement>("#scenario-editor-selection")!.dataset
          .size,
      ).toBe("scenario_editor.stock_size");
    };
    await click(el, button(el, "scenario_editor.tool_select"));
    expect(text(el)).toContain("scenario_editor.hint_select");

    // South's land at (60..69, 10..19).
    drag(69.5, 19.5, 60.5, 10.5);
    expect(box()).toMatchObject({
      display: "block",
      left: "60px",
      top: "10px",
      width: "10px",
      height: "10px",
    });
    const south = doc.owners[tile(60, 10)];
    expect(south).not.toBe(0);

    // Dragged from inside, its terrain is copied 55 rows down, onto the
    // water, and the box follows the copy. The territory isn't copied.
    drag(65.5, 15.5, 65.5, 70.5);
    expect(box()).toMatchObject({ left: "60px", top: "65px" });
    expect(doc.terrain[tile(60, 65)]).toBe(land(0));
    expect(doc.terrain[tile(69, 74)]).toBe(land(0));
    expect(doc.owners[tile(69, 74)]).toBe(0);
    // The original stays.
    expect(doc.terrain[tile(60, 10)]).toBe(land(0));
    expect(doc.owners[tile(60, 10)]).toBe(south);

    // One undo step, which clears the selection: its box no longer holds
    // what it copied.
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", ctrlKey: true }),
    );
    expect(doc.terrain[tile(60, 65)]).toBe(WATER);
    editor.placeSelection(canvas);
    expect(box().display).toBe("none");

    // A click clears it, and so does Esc.
    drag(10.5, 10.5, 20.5, 20.5);
    expect(box().display).toBe("block");
    drag(15.5, 15.5, 15.5, 15.5);
    expect(box().display).toBe("none");
    drag(10.5, 10.5, 20.5, 20.5);
    expect(box().display).toBe("block");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    editor.placeSelection(canvas);
    expect(box().display).toBe("none");

    // Esc mid-drag cancels the box being drawn.
    editor.onPointerDown(pointer(10.5, 10.5));
    editor.onPointerMove(pointer(20.5, 20.5));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    editor.onPointerUp(pointer(20.5, 20.5));
    editor.placeSelection(canvas);
    expect(box().display).toBe("none");
  });

  it("moves an oval selection, leaving water, with the tool's options", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    const doc = editor.doc!;
    const canvas = { clientWidth: 100, clientHeight: 100 };
    const box = () =>
      el.querySelector<HTMLElement>("#scenario-editor-selection")!.style;
    const drag = (x0: number, y0: number, x1: number, y1: number) => {
      editor.onPointerDown(pointer(x0, y0));
      editor.onPointerMove(pointer(x1, y1));
      editor.onPointerUp(pointer(x1, y1));
      editor.placeSelection(canvas);
    };
    const on = (label: string) =>
      button(el, label)!.getAttribute("aria-pressed") === "true";
    await click(el, button(el, "scenario_editor.tool_select"));
    expect(on("scenario_editor.select_rectangle")).toBe(true);
    expect(on("scenario_editor.select_copy")).toBe(true);
    await click(el, button(el, "scenario_editor.select_oval"));
    await click(el, button(el, "scenario_editor.select_move"));
    expect(on("scenario_editor.select_oval")).toBe(true);
    expect(on("scenario_editor.select_rectangle")).toBe(false);
    expect(on("scenario_editor.select_move")).toBe(true);
    expect(text(el)).toContain("scenario_editor.select_note_move");

    // South's land at (60..69, 10..19), outlined as an oval.
    drag(60.5, 10.5, 69.5, 19.5);
    expect(box()).toMatchObject({ display: "block", borderRadius: "50%" });

    // Its centre moves 55 rows down, and water stays where it was. The
    // corners are outside the oval, so they stay.
    drag(65.5, 15.5, 65.5, 70.5);
    expect(doc.terrain[tile(65, 70)]).toBe(land(0));
    expect(doc.terrain[tile(60, 65)]).toBe(WATER);
    expect(doc.terrain[tile(65, 15)]).toBe(WATER);
    expect(doc.terrain[tile(60, 10)]).toBe(land(0));

    // Moved past the map's edge, it keeps its size, so the oval keeps its
    // shape.
    drag(65.5, 70.5, 100.5, 70.5);
    expect(box()).toMatchObject({ left: "95px", width: "10px" });
    expect(doc.terrain[tile(95, 70)]).toBe(land(0));
    // Back from its part on the map: the part that went off is lost.
    drag(97.5, 70.5, 62.5, 70.5);
    expect(box()).toMatchObject({ left: "60px", width: "10px" });
    expect(doc.terrain[tile(64, 70)]).toBe(land(0));
    expect(doc.terrain[tile(65, 70)]).toBe(WATER);

    // A press on a corner is outside the oval, so it draws a new box.
    drag(60.5, 65.5, 70.5, 75.5);
    expect(box()).toMatchObject({ left: "60px", top: "65px", width: "11px" });
    expect(doc.terrain[tile(60, 65)]).toBe(WATER);
  });

  it("turns a circle's terrain by its handle, one undo step a turn", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    const doc = editor.doc!;
    const canvas = { clientWidth: 100, clientHeight: 100 };
    const box = () =>
      el.querySelector<HTMLElement>("#scenario-editor-selection")!.style;
    const handle = () =>
      el.querySelector<HTMLElement>("#scenario-editor-turn")!;
    const drag = (x0: number, y0: number, x1: number, y1: number) => {
      editor.onPointerDown(pointer(x0, y0));
      editor.onPointerMove(pointer(x1, y1));
      editor.onPointerUp(pointer(x1, y1));
      editor.placeSelection(canvas);
    };
    const undo = () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", ctrlKey: true }),
      );
    await click(el, button(el, "scenario_editor.tool_select"));
    // A box, then Circle: a box isn't a circle, so it's cleared.
    drag(60.5, 40.5, 70.5, 45.5);
    expect(box().display).toBe("block");
    await click(el, button(el, "scenario_editor.select_circle"));
    editor.placeSelection(canvas);
    expect(box().display).toBe("none");
    expect(text(el)).toContain("scenario_editor.select_note_turn");

    // From its centre (65, 47) to 9 tiles away. Land is rows 0..49, so its
    // top is land and its bottom water.
    drag(65.5, 47.5, 74.5, 47.5);
    expect(box()).toMatchObject({
      display: "block",
      left: "56px",
      top: "38px",
      width: "19px",
      borderRadius: "50%",
    });
    // The handle is 16px above its edge.
    expect(handle().style).toMatchObject({
      display: "block",
      left: "65.5px",
      top: "22px",
    });
    expect(handle().textContent).toBe("0°");
    expect(doc.terrain[tile(56, 47)]).toBe(land(0));
    expect(doc.terrain[tile(65, 56)]).toBe(WATER);

    // A quarter turn clockwise: the land on top goes right, the water
    // below goes left. 2.5° off snaps to it.
    drag(65.5, 22, 91, 46.4);
    expect(handle().textContent).toBe("90°");
    expect(handle().style).toMatchObject({ left: "91px", top: "47.5px" });
    expect(doc.terrain[tile(56, 47)]).toBe(WATER);
    expect(doc.terrain[tile(74, 47)]).toBe(land(0));
    expect(doc.terrain[tile(65, 56)]).toBe(land(0));
    expect(doc.terrain[tile(65, 38)]).toBe(land(0));

    // Another, from where it is: upside down.
    drag(91, 47.5, 65.5, 73);
    expect(handle().textContent).toBe("180°");
    expect(doc.terrain[tile(65, 38)]).toBe(WATER);
    expect(doc.terrain[tile(65, 56)]).toBe(land(0));
    expect(doc.terrain[tile(56, 47)]).toBe(land(0));

    // Each turn is one undo step, which clears the selection.
    undo();
    editor.placeSelection(canvas);
    expect(box().display).toBe("none");
    expect(doc.terrain[tile(56, 47)]).toBe(WATER);
    expect(doc.terrain[tile(65, 38)]).toBe(land(0));
    undo();
    expect(doc.terrain[tile(56, 47)]).toBe(land(0));
    expect(doc.terrain[tile(65, 56)]).toBe(WATER);
  });

  it("keeps what's on a tile a turn crosses water on, and lands back on", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    const doc = editor.doc!;
    const docEditor = editor.editor!;
    const internals = el as unknown as { applyTurn(): void };
    const canvas = { clientWidth: 100, clientHeight: 100 };
    // South owns (65, 40), on land at the top of a circle whose bottom is
    // water.
    docEditor.apply({
      type: "set_owner",
      tiles: [tile(65, 40)],
      owner: "SOUTH001",
    });
    docEditor.commit();
    const south = doc.owners[tile(65, 40)];
    expect(south).not.toBe(0);
    await click(el, button(el, "scenario_editor.tool_select"));
    await click(el, button(el, "scenario_editor.select_circle"));
    editor.onPointerDown(pointer(65.5, 47.5));
    editor.onPointerMove(pointer(74.5, 47.5));
    editor.onPointerUp(pointer(74.5, 47.5));
    editor.placeSelection(canvas);

    // Upside down for a frame, the tile is water; then back up.
    editor.onPointerDown(pointer(65.5, 22));
    editor.onPointerMove(pointer(65.5, 73));
    internals.applyTurn();
    expect(doc.terrain[tile(65, 40)]).toBe(WATER);
    expect(doc.owners[tile(65, 40)]).toBe(0);
    editor.onPointerMove(pointer(65.5, 22));
    internals.applyTurn();
    editor.onPointerUp(pointer(65.5, 22));
    expect(doc.terrain[tile(65, 40)]).toBe(land(0));
    expect(doc.owners[tile(65, 40)]).toBe(south);
  });

  it("ends a turn before another edit, each its own undo step", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    const doc = editor.doc!;
    const docEditor = editor.editor!;
    const internals = el as unknown as {
      applyTurn(): void;
      applyEdit(edit: unknown): void;
    };
    const canvas = { clientWidth: 100, clientHeight: 100 };
    const undo = () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", ctrlKey: true }),
      );
    docEditor.apply({
      type: "set_owner",
      tiles: [tile(65, 40)],
      owner: "SOUTH001",
    });
    docEditor.commit();
    const south = doc.owners[tile(65, 40)];
    await click(el, button(el, "scenario_editor.tool_select"));
    await click(el, button(el, "scenario_editor.select_circle"));
    editor.onPointerDown(pointer(65.5, 47.5));
    editor.onPointerMove(pointer(74.5, 47.5));
    editor.onPointerUp(pointer(74.5, 47.5));
    editor.placeSelection(canvas);

    // Upside down, then another input claims (5, 5) mid-drag.
    editor.onPointerDown(pointer(65.5, 22));
    editor.onPointerMove(pointer(65.5, 73));
    internals.applyTurn();
    internals.applyEdit({
      type: "set_owner",
      tiles: [tile(5, 5)],
      owner: "SOUTH001",
    });
    // The turn has ended: the handle no longer turns anything.
    editor.onPointerMove(pointer(65.5, 22));
    internals.applyTurn();
    expect(doc.terrain[tile(65, 40)]).toBe(WATER);
    expect(doc.owners[tile(5, 5)]).toBe(south);

    undo();
    expect(doc.owners[tile(5, 5)]).toBe(0);
    expect(doc.terrain[tile(65, 40)]).toBe(WATER);
    undo();
    expect(doc.terrain[tile(65, 40)]).toBe(land(0));
    expect(doc.owners[tile(65, 40)]).toBe(south);
  });

  it("fills the area a click lands on, and a drag pans", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    const doc = editor.doc!;
    const before = doc.terrain.slice();
    const press = (x0: number, y0: number, x1 = x0, y1 = y0) => {
      editor.onPointerDown(pointer(x0, y0));
      editor.onPointerMove(pointer(x1, y1));
      editor.onPointerUp(pointer(x1, y1));
    };
    await click(el, button(el, "scenario_editor.paint_fill"));
    await click(el, button(el, "scenario_editor.water"));
    expect(text(el)).toContain("scenario_editor.fill_hint_terrain");
    expect(text(el)).not.toContain("scenario_editor.brush_size");

    // A drag pans and fills nothing.
    press(50.5, 30.5, 70.5, 30.5);
    expect(doc.terrain).toEqual(before);
    // A click turns the land, all of it joined, to water.
    press(50.5, 30.5);
    expect(doc.terrain.every((b) => b === WATER)).toBe(true);
    expect(doc.owners.every((o) => o === 0)).toBe(true);
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", ctrlKey: true }),
    );
    expect(doc.terrain).toEqual(before);

    // On the Scenario tab, Nations (its first tool) fills North into the
    // unowned land the click is on, up to South's border.
    await tab(el, "scenario");
    expect(pressed(el)).toBe("scenario_editor.tool_nations");
    expect(text(el)).toContain("scenario_editor.fill_hint_nation");
    await click(el, button(el, "North"));
    press(50.5, 5.5);
    const owner = (y: number) => doc.owners[tile(50, y)];
    expect([owner(0), owner(9), owner(10), owner(19), owner(20)]).toEqual([
      1, 1, 2, 2, 0,
    ]);

    // The brush paints again once picked.
    await click(el, button(el, "scenario_editor.paint_brush"));
    expect(text(el)).toContain("scenario_editor.brush_size");
    press(50.5, 25.5);
    expect(owner(25)).toBe(1);
    expect(owner(40)).toBe(0);
  });

  it("drops a tool the new tab doesn't have to its first, and keeps Nations", async () => {
    const el = await open();
    expect(pressed(el)).toBe("scenario_editor.tool_paint");
    await tab(el, "scenario");
    expect(pressed(el)).toBe("scenario_editor.tool_nations");

    await click(el, button(el, "scenario_editor.tool_units"));
    await tab(el, "terrain");
    expect(pressed(el)).toBe("scenario_editor.tool_paint");

    expect(toolOnTab("spawn", "terrain")).toBe("spawn");
    expect(toolOnTab("spawn", "scenario")).toBe("territory");
    expect(toolOnTab("territory", "scenario")).toBe("territory");
    expect(toolOnTab("territory", "terrain")).toBe("spawn");
    expect(toolOnTab("units", "terrain")).toBe("terrain");
    expect(toolOnTab("terrain", "scenario")).toBe("territory");
  });

  it("picks the warship's nation in the units tool", async () => {
    const el = await open();
    await tab(el, "scenario");
    await click(el, button(el, "scenario_editor.tool_units"));
    await click(el, button(el, "unit_type.warship"));
    const owner = el.querySelector<HTMLSelectElement>("select")!;
    expect([...owner.options].map((o) => o.textContent!.trim())).toEqual([
      "scenario_editor.no_nation",
      "North",
      "South",
      "Nowhere",
    ]);
    owner.value = "SOUTH001";
    owner.dispatchEvent(new Event("change"));
    await el.updateComplete;
    // The same pick as Nations'.
    await click(el, button(el, "scenario_editor.tool_nations"));
    expect(button(el, "South")!.getAttribute("aria-pressed")).toBe("true");
  });

  const press = (
    editor: Internals,
    x: number,
    y: number,
    keys: object = {},
  ) => {
    editor.onPointerDown({ ...pointer(x, y), ...keys });
    editor.onPointerUp({ ...pointer(x, y), ...keys });
  };

  it("paints for nobody until a nation is picked, and clears only in Erase", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    const doc = editor.doc!;
    await tab(el, "scenario");
    const before = doc.owners.slice();
    press(editor, 50.5, 15.5);
    expect(doc.owners).toEqual(before);

    await click(el, button(el, "scenario_editor.paint_erase"));
    press(editor, 50.5, 15.5);
    expect(doc.owners[tile(50, 15)]).toBe(0);
    expect(doc.owners[tile(80, 15)]).toBe(2);
    // Shift+click clears the rest of the area, as one undo step.
    press(editor, 80.5, 15.5, { shiftKey: true });
    expect(doc.owners.every((o) => o === 0)).toBe(true);
    editor.editor!.undo();
    expect(doc.owners[tile(80, 15)]).toBe(2);
    expect(doc.owners[tile(50, 15)]).toBe(0);

    // Picking a nation paints again.
    await click(el, button(el, "North"));
    expect(button(el, "scenario_editor.paint_brush")!.ariaPressed).toBe("true");
    press(editor, 50.5, 15.5);
    expect(doc.owners[tile(50, 15)]).toBe(1);
  });

  it("keeps the Terrain tab's Fill through an Erase", async () => {
    const el = await open();
    await click(el, button(el, "scenario_editor.paint_fill"));
    await tab(el, "scenario");
    await click(el, button(el, "scenario_editor.paint_erase"));
    expect(button(el, "scenario_editor.paint_erase")!.ariaPressed).toBe("true");
    await tab(el, "terrain");
    await click(el, button(el, "scenario_editor.tool_paint"));
    expect(button(el, "scenario_editor.paint_fill")!.ariaPressed).toBe("true");
  });

  it("picks the nation whose land Alt+click is on, and paints nothing", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    const doc = editor.doc!;
    await tab(el, "scenario");
    await click(el, button(el, "North"));
    const before = doc.owners.slice();
    press(editor, 50.5, 15.5, { altKey: true });
    await el.updateComplete;
    expect(button(el, "South")!.ariaPressed).toBe("true");
    expect(button(el, "North")!.ariaPressed).toBe("false");
    // Nobody's land keeps the pick.
    press(editor, 50.5, 45.5, { altKey: true });
    await el.updateComplete;
    expect(button(el, "South")!.ariaPressed).toBe("true");
    expect(doc.owners).toEqual(before);
  });

  it("shows each nation's share of the land, and names them on the map", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    await tab(el, "scenario");
    const row = (name: string) => button(el, name)!.closest("li")!;
    // 10 of the 50 rows of land.
    expect(row("South").textContent).toContain("20.0%");
    expect(row("North").textContent).toContain("scenario_editor.no_land");

    const names = () => [
      ...el.querySelectorAll<HTMLElement>("[data-nation-name]"),
    ];
    expect(names().map((n) => n.textContent!.trim())).toEqual(["South"]);
    const placing = el as unknown as { namesPlacedAt: string | null };
    const { placeNationNames } =
      await import("../../../src/client/scenario/editor/MapOverlays");
    const place = () =>
      placeNationNames(
        el as never,
        { clientWidth: 100, clientHeight: 100 } as never,
      );
    place();
    // Its land is 10 tiles deep: too small at 1px a tile, unless picked.
    expect(names()[0].hidden).toBe(true);
    await click(el, button(el, "South"));
    place();
    expect(names()[0].hidden).toBe(false);
    const [, x, y] = /translate\((.*)px, (.*)px\)/.exec(
      names()[0].style.transform,
    )!;
    expect(Number(y)).toBeGreaterThan(12);
    expect(Number(y)).toBeLessThan(18);
    expect(Number(x)).toBeGreaterThan(5);
    expect(placing.namesPlacedAt).not.toBeNull();

    // They're the Scenario tab's.
    await tab(el, "terrain");
    expect(names()).toEqual([]);
    expect(editor.doc!.nations).toHaveLength(3);
  });

  it("says what a terrain edit took with it, until the next edit or undo", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    editor.editor!.apply({
      type: "place_structure",
      structure: {
        type: UnitType.City,
        tile: tile(50, 15),
        nation: "SOUTH001",
        level: 1,
      },
    });
    editor.editor!.commit();
    const said = () => text(el).includes("scenario_editor.terrain_removed");
    await click(el, button(el, "scenario_editor.water"));
    // Away from everything: nothing to say.
    press(editor, 80.5, 40.5);
    await el.updateComplete;
    expect(said()).toBe(false);
    // Over the city.
    press(editor, 50.5, 15.5);
    await el.updateComplete;
    expect(editor.doc!.structures).toHaveLength(0);
    expect(said()).toBe(true);
    await click(el, button(el, "scenario_editor.undo"));
    expect(editor.doc!.structures).toHaveLength(1);
    expect(said()).toBe(false);

    // A fill, over the city and both spawns.
    await click(el, button(el, "scenario_editor.paint_fill"));
    press(editor, 50.5, 15.5);
    await el.updateComplete;
    expect(
      (el as unknown as { terrainRemoved: unknown }).terrainRemoved,
    ).toEqual({ structures: 1, warships: 0, spawns: 2 });
    expect(said()).toBe(true);
    press(editor, 50.5, 80.5);
    await click(el, button(el, "scenario_editor.land"));
    press(editor, 50.5, 80.5);
    await el.updateComplete;
    expect(said()).toBe(false);
  });

  it("lists what to fix before publishing, and goes to where it's fixed", async () => {
    const el = await open();
    const editor = el as unknown as Internals & {
      publishMap: boolean;
      placingSpawn: boolean;
    };
    editor.editor!.apply({
      type: "set_map_nation",
      id: "BETA0001",
      spawn: null,
    });
    for (const id of ["NORTH001", "SOUTH001", "NOWHERE1"]) {
      editor.editor!.apply({ type: "set_nation", id, playable: false });
    }
    editor.editor!.commit();
    const openDialog = () =>
      click(el, el.querySelector<HTMLElement>('[aria-haspopup="dialog"]'));
    const dialog = () => el.querySelector<HTMLElement>('[role="dialog"]')!;
    const checks = () =>
      [...el.querySelectorAll<HTMLElement>("[data-check]")].map(
        (c) => c.dataset.check,
      );
    const go = () => button(dialog(), "scenario_editor.publish")!;
    const fix = (check: string) =>
      el.querySelector<HTMLElement>(`[data-check="${check}"] [data-fix]`);

    await openDialog();
    expect(checks()).toEqual(["no_playable", "no_land", "no_description"]);
    expect(go().disabled).toBe(true);
    expect(text(dialog())).toContain("scenario_editor.publish_final");
    // Fixed right there, so nowhere to go.
    expect(fix("no_description")).toBeNull();

    await click(el, fix("no_land"));
    expect(dialog()).toBeNull();
    expect(pressed(el)).toBe("scenario_editor.tool_nations");
    expect(button(el, "North")!.ariaPressed).toBe("true");

    editor.publishMap = true;
    await openDialog();
    expect(checks()).toEqual([
      "no_playable",
      "no_spawn",
      "nations_differ",
      "no_land",
      "no_description",
    ]);
    await click(el, fix("no_spawn"));
    expect(button(el, "Beta")!.ariaPressed).toBe("true");
    expect(editor.placingSpawn).toBe(true);

    // With what blocks it fixed, the rest are only warnings.
    editor.publishMap = false;
    editor.editor!.apply({
      type: "set_nation",
      id: "SOUTH001",
      playable: true,
    });
    await openDialog();
    expect(checks()).toEqual(["no_land", "no_description"]);
    expect(go().disabled).toBe(false);
  });

  it("edits the description in the publish dialog, as one undo step", async () => {
    const el = await open();
    const { doc } = el as unknown as Session;
    await click(el, el.querySelector<HTMLElement>('[aria-haspopup="dialog"]'));
    const field = () =>
      el.querySelector<HTMLTextAreaElement>("[data-description]")!;
    field().value = "Bring it back";
    field().dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;
    // The warning goes at once, so Publish doesn't move as the field is left.
    expect(el.querySelector('[data-check="no_description"]')).toBeNull();
    // A save mid-typing renders again, and keeps what's typed.
    (el as unknown as { requestUpdate(): void }).requestUpdate();
    await el.updateComplete;
    expect(field().value).toBe("Bring it back");
    expect(doc!.meta.description).toBe("");
    // Keys typed in it are its own, not the tools'.
    const before = pressed(el);
    field().dispatchEvent(
      new KeyboardEvent("keydown", { key: "n", bubbles: true }),
    );
    await el.updateComplete;
    expect(pressed(el)).toBe(before);

    field().dispatchEvent(new Event("change"));
    await el.updateComplete;
    expect(doc!.meta.description).toBe("Bring it back");
    expect(el.querySelector('[data-check="no_description"]')).toBeNull();
    await click(el, button(el, "scenario_editor.undo"));
    expect(doc!.meta.description).toBe("");
    expect(field().value).toBe("");

    // Escape closes the dialog and keeps what was typed.
    field().value = "Kept";
    field().dispatchEvent(new Event("input", { bubbles: true }));
    field().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await el.updateComplete;
    expect(field()).toBeNull();
    expect(doc!.meta.description).toBe("Kept");
  });

  it("closes the publish dialog on a click beside it, not a drag out of it", async () => {
    const el = await open();
    await click(el, el.querySelector<HTMLElement>('[aria-haspopup="dialog"]'));
    const dialog = () => el.querySelector<HTMLElement>('[role="dialog"]');
    const beside = dialog()!.parentElement!;
    const press = (on: HTMLElement) =>
      on.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    press(el.querySelector<HTMLElement>("[data-description]")!);
    await click(el, beside);
    expect(dialog()).not.toBeNull();
    press(beside);
    await click(el, beside);
    expect(dialog()).toBeNull();
  });

  it("places a unit close to another with Shift+click", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    await tab(el, "scenario");
    await click(el, button(el, "scenario_editor.tool_units"));
    const tiles = () => editor.doc!.structures.map((s) => s.tile);
    press(editor, 50.5, 15.5);
    expect(tiles()).toEqual([tile(50, 15)]);
    press(editor, 53.5, 15.5, { shiftKey: true });
    expect(tiles()).toEqual([tile(50, 15), tile(53, 15)]);
    // Without it, a click that near is on the icon.
    press(editor, 47.5, 15.5);
    expect(tiles()).toEqual([tile(53, 15)]);
  });

  it("counts the land again only for edits that change it", async () => {
    const el = await open();
    const { editor } = el as unknown as Session;
    const counting = el as unknown as { nationLand(): unknown[] };
    const before = counting.nationLand();
    editor!.apply({ type: "set_nation", id: "SOUTH001", gold: 5 });
    expect(counting.nationLand()).toBe(before);
    editor!.apply({
      type: "set_owner",
      tiles: [tile(1, 1)],
      owner: "NORTH001",
    });
    expect(counting.nationLand()).not.toBe(before);
    expect(counting.nationLand()).toMatchObject([
      { tiles: 1 },
      { tiles: 1000 },
      { tiles: 0 },
    ]);
  });

  it("warns before a test play as a nation with no land", async () => {
    const el = await open();
    const { editor } = el as unknown as Session;
    for (const id of ["SOUTH001", "NOWHERE1"]) {
      editor!.apply({ type: "set_nation", id, playable: false });
    }
    await tab(el, "scenario");
    const exports = vi.mocked(exportScenario).mock.calls.length;
    // Only North is playable, which would start at once if it had land.
    await click(el, button(el, "scenario_editor.test_play"));
    expect(text(el)).toContain("scenario_editor.play_as");
    expect(text(el)).toContain("scenario_editor.play_no_land");
    expect(exportScenario).toHaveBeenCalledTimes(exports);
  });

  it("marks each map nation's spawn on the Terrain tab only", async () => {
    const el = await open();
    const markers = () =>
      [...el.querySelectorAll<HTMLElement>("[data-spawn-marker]")].map((m) => ({
        id: m.dataset.spawnMarker,
        tile: Number(m.dataset.tile),
        name: m.textContent!.trim(),
      }));
    // Only the map's nations, not the scenario's.
    expect(markers()).toEqual([
      { id: "ALPHA001", tile: 5 * W + 5, name: "Alpha" },
      { id: "BETA0001", tile: 30 * W + 30, name: "Beta" },
    ]);

    await tab(el, "scenario");
    expect(markers()).toEqual([]);
  });

  it("lists the markers again when the document changes", async () => {
    const el = await open();
    const session = el as unknown as Session;
    session.editor!.apply({
      type: "set_map_nation",
      id: "BETA0001",
      spawn: 40 * W + 40,
    });
    session.editor!.commit();
    // Any render reads the document again.
    await click(el, button(el, "scenario_editor.tool_nations"));
    const beta = el.querySelector<HTMLElement>(
      '[data-spawn-marker="BETA0001"]',
    )!;
    expect(beta.dataset.tile).toBe(String(40 * W + 40));
  });

  it("hides a spawn a stroke takes away before the markers render again", async () => {
    const el = await open();
    const editor = lookAtMap(el);
    const canvas = { clientWidth: 100, clientHeight: 100 };
    const alpha = () =>
      el.querySelector<HTMLElement>('[data-spawn-marker="ALPHA001"]')!;
    editor.placeSpawnMarkers(canvas);
    expect(alpha().hidden).toBe(false);

    // Mid-stroke: the document changes, and nothing renders until it ends.
    editor.editor!.apply({
      type: "set_terrain",
      tiles: [5 * W + 5],
      terrain: [WATER],
    });
    editor.placeSpawnMarkers(canvas);
    expect(alpha().hidden).toBe(true);
  });

  it("plays the map on Terrain, and the scenario on Scenario", async () => {
    const el = await open();
    const editor = el as unknown as Internals;
    editor.session = {
      abort: new AbortController(),
      worker: { editorCommand: vi.fn(), cleanup() {} },
      view: null,
      canvas: null,
      rafId: null,
      passes: null,
    };
    editor.draftId = "DRAFT001";
    editor.saver = { flush: async () => null };
    const joined = vi.fn((e: Event) => e.preventDefault());
    el.addEventListener("join-lobby", joined);

    await click(el, button(el, "scenario_editor.test_play"));
    await vi.waitFor(() => expect(joined).toHaveBeenCalledOnce());
    expect(vi.mocked(exportScenario).mock.calls[0][0]).toBe(editor.doc);
    expect(vi.mocked(exportScenario).mock.calls[0][2]).toMatchObject({
      scenario: { id: "DRAFT001", version: 0 },
      kinds: ["map"],
    });
    expect(vi.mocked(mapGameStart).mock.calls[0].slice(0, 2)).toEqual([
      new Uint8Array([1, 2, 3]),
      "DRAFT001",
    ]);
    expect((joined.mock.calls[0][0] as CustomEvent).detail).toEqual({
      gameID: "MAPGAME1",
    });
    expect(scenarioGameStart).not.toHaveBeenCalled();

    // A map needs a name a map can have.
    editor.doc!.meta.name = "No/slashes";
    await click(el, button(el, "scenario_editor.test_play"));
    expect(showInGameAlert).toHaveBeenCalledWith(
      "scenario_editor.play_map_name_invalid",
    );
    expect(exportScenario).toHaveBeenCalledOnce();

    // And some land to spawn on.
    editor.doc!.meta.name = "Tabs";
    const terrain = editor.doc!.terrain.slice();
    editor.doc!.terrain.fill(WATER);
    await click(el, button(el, "scenario_editor.test_play"));
    expect(showInGameAlert).toHaveBeenCalledWith(
      "scenario_editor.play_map_no_land",
    );
    expect(exportScenario).toHaveBeenCalledOnce();
    editor.doc!.terrain.set(terrain);
    // Including the land a stroke still open paints away.
    const stroking = el as unknown as {
      stroke: { brush: { end(): boolean } } | null;
    };
    stroking.stroke = {
      brush: {
        end: () => {
          editor.doc!.terrain.fill(WATER);
          return false;
        },
      },
    };
    await click(el, button(el, "scenario_editor.test_play"));
    expect(showInGameAlert).toHaveBeenLastCalledWith(
      "scenario_editor.play_map_no_land",
    );
    expect(exportScenario).toHaveBeenCalledOnce();
    editor.doc!.terrain.set(terrain);

    // The Scenario tab's Play is as before: a nation to play first.
    await tab(el, "scenario");
    await click(el, button(el, "scenario_editor.test_play"));
    await click(el, button(el, "South"));
    await vi.waitFor(() => expect(joined).toHaveBeenCalledTimes(2));
    expect(vi.mocked(exportScenario).mock.calls[1][2]).toMatchObject({
      kinds: ["scenario"],
    });
    expect(vi.mocked(scenarioGameStart).mock.calls[0][1]).toBe("SOUTH001");
    expect(mapGameStart).toHaveBeenCalledOnce();
  });

  it("publishes no map while a map nation has no spawn", async () => {
    const el = await open();
    const editor = el as unknown as Internals & {
      publishScenario: boolean;
      publishMap: boolean;
      publish(): Promise<void>;
    };
    editor.session = {
      abort: new AbortController(),
      worker: { editorCommand: vi.fn(), cleanup() {} },
      view: null,
      canvas: null,
      rafId: null,
      passes: null,
    };
    editor.draftId = "DRAFT001";
    editor.saver = { flush: async () => null };
    editor.editor!.apply({
      type: "add_map_nation",
      nation: { id: "GAMMA001", name: "Gamma", flag: null, spawn: null },
    });
    editor.publishScenario = false;
    editor.publishMap = true;
    const exports = vi.mocked(exportScenario).mock.calls.length;
    await editor.publish();
    expect(exportScenario).toHaveBeenCalledTimes(exports);

    // Placed, it goes on to the export.
    vi.mocked(listMyScenarios).mockResolvedValueOnce([
      { id: "DRAFT001", latestVersion: null },
    ] as never);
    editor.editor!.apply({
      type: "set_map_nation",
      id: "GAMMA001",
      spawn: 20 * W + 20,
    });
    await editor.publish();
    expect(exportScenario).toHaveBeenCalledTimes(exports + 1);
  });

  it("publishes no scenario without a playable nation, and a map alone", async () => {
    const el = await open();
    const editor = el as unknown as Internals & {
      publishScenario: boolean;
      publishMap: boolean;
      publish(): Promise<void>;
    };
    editor.session = {
      abort: new AbortController(),
      worker: { editorCommand: vi.fn(), cleanup() {} },
      view: null,
      canvas: null,
      rafId: null,
      passes: null,
    };
    editor.draftId = "DRAFT001";
    editor.saver = { flush: async () => null };
    for (const id of ["NORTH001", "SOUTH001", "NOWHERE1"]) {
      editor.editor!.apply({ type: "set_nation", id, playable: false });
    }
    const exports = vi.mocked(exportScenario).mock.calls.length;

    editor.publishScenario = true;
    editor.publishMap = false;
    await editor.publish();
    expect(exportScenario).toHaveBeenCalledTimes(exports);

    // A map alone has no nations to play: it goes on to the export.
    vi.mocked(listMyScenarios).mockResolvedValueOnce([
      { id: "DRAFT001", latestVersion: null },
    ] as never);
    editor.publishScenario = false;
    editor.publishMap = true;
    await editor.publish();
    expect(exportScenario).toHaveBeenCalledTimes(exports + 1);

    // Both, with the two lists alike (none), is still a scenario.
    for (const id of ["NORTH001", "SOUTH001", "NOWHERE1"]) {
      editor.editor!.apply({ type: "remove_nation", id });
    }
    for (const id of ["ALPHA001", "BETA0001"]) {
      editor.editor!.apply({ type: "remove_map_nation", id });
    }
    editor.publishScenario = true;
    editor.publishMap = true;
    await editor.publish();
    expect(exportScenario).toHaveBeenCalledTimes(exports + 1);

    // One playable nation lets the scenario through.
    editor.editor!.apply({
      type: "add_nation",
      nation: {
        id: "NORTH001",
        name: "North",
        flag: null,
        troops: 1000,
        gold: 0,
        playable: true,
        team: null,
      },
    });
    vi.mocked(listMyScenarios).mockResolvedValueOnce([
      { id: "DRAFT001", latestVersion: null },
    ] as never);
    editor.publishScenario = true;
    editor.publishMap = false;
    await editor.publish();
    expect(exportScenario).toHaveBeenCalledTimes(exports + 2);
  });

  it("stores the published version's document, as exported, for remixing", async () => {
    const el = await open();
    const editor = el as unknown as Internals & { publish(): Promise<void> };
    editor.session = {
      abort: new AbortController(),
      worker: { editorCommand: vi.fn(), cleanup() {} },
      view: null,
      canvas: null,
      rafId: null,
      passes: null,
    };
    editor.draftId = "DRAFT001";
    editor.saver = { flush: async () => null };
    vi.mocked(listMyScenarios).mockResolvedValueOnce([
      { id: "DRAFT001", latestVersion: 2 },
    ] as never);
    vi.mocked(publishScenarioVersion).mockResolvedValueOnce({
      version: 3,
    } as never);
    editor.editor!.apply({ type: "set_name", name: "Renamed" });
    editor.editor!.commit();
    const before = vi.mocked(exportScenario).mock.calls.length;
    await editor.publish();

    const exported = vi.mocked(exportScenario).mock.calls[before][0];
    expect(exported).not.toBe(editor.doc);
    expect(exported.meta).toEqual(editor.doc!.meta);
    expect(uploadVersionDocument).toHaveBeenCalledWith("DRAFT001", 3, exported);
    // Published, it keeps its name, undo or not.
    await el.updateComplete;
    expect(el.querySelector("[data-rename]")).toBeNull();
    while (editor.editor!.canUndo()) editor.editor!.undo();
    expect(editor.doc!.meta.name).toBe("Renamed");
    expect(editor.doc!.nations).toEqual([]);
  });

  it("ends a stroke and forgets a press when the tab changes", async () => {
    const el = await open();
    const editor = el as unknown as {
      stroke: { brush: { end(): boolean } } | null;
      pendingClick: { pointerId: number; x: number; y: number } | null;
    };
    const end = vi.fn(() => false);
    editor.stroke = { brush: { end } };
    editor.pendingClick = { pointerId: 1, x: 10, y: 10 };
    await tab(el, "scenario");
    expect(end).toHaveBeenCalledOnce();
    expect(editor.stroke).toBeNull();
    expect(editor.pendingClick).toBeNull();
  });

  it("ends a stroke and forgets a press when a key picks another tool", async () => {
    const el = await open();
    const editor = el as unknown as {
      stroke: { brush: { end(): boolean } } | null;
      pendingClick: { pointerId: number; x: number; y: number } | null;
    };
    const end = vi.fn(() => false);
    editor.stroke = { brush: { end } };
    editor.pendingClick = { pointerId: 1, x: 10, y: 10 };
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "m" }));
    await el.updateComplete;
    expect(pressed(el)).toBe("scenario_editor.tool_select");
    expect(end).toHaveBeenCalledOnce();
    expect(editor.stroke).toBeNull();
    expect(editor.pendingClick).toBeNull();
  });

  it("toggles the options once while a tool's key is held", async () => {
    const el = await open();
    const key = async (repeat: boolean) => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", repeat }));
      await el.updateComplete;
    };
    await key(false);
    await key(true);
    expect(button(el, "scenario_editor.water")).toBeUndefined();
  });
});

describe("renaming the scenario", () => {
  afterEach(() => {
    window.document.body.innerHTML = "";
  });

  function nameField(el: HTMLElement): HTMLInputElement | null {
    return el.querySelector<HTMLInputElement>("[data-rename-input]");
  }

  async function type(el: Editor, value: string, key?: string) {
    const input = nameField(el)!;
    input.value = value;
    input.dispatchEvent(new Event("input"));
    await el.updateComplete;
    if (key !== undefined) {
      input.dispatchEvent(new KeyboardEvent("keydown", { key }));
      await el.updateComplete;
    }
  }

  it("renames from the pencil as one undo step, and saves", async () => {
    const el = await open();
    const editor = el as unknown as Internals;
    const changed = vi.fn();
    editor.saver = { changed, flush: async () => null };
    await click(el, el.querySelector<HTMLElement>("[data-rename]"));
    const input = nameField(el)!;
    expect(input.value).toBe("Tabs");
    expect(window.document.activeElement).toBe(input);

    await type(el, "  Aegean (1914)  ", "Enter");
    expect(nameField(el)).toBeNull();
    expect(editor.doc!.meta.name).toBe("Aegean (1914)");
    expect(text(el)).toContain("Aegean (1914)");
    expect(changed).toHaveBeenCalledOnce();

    editor.editor!.undo();
    expect(editor.doc!.meta.name).toBe("Tabs");
    editor.editor!.redo();
    expect(editor.doc!.meta.name).toBe("Aegean (1914)");
  });

  it("keeps the field open on a name a map can't have, and Escape keeps the old one", async () => {
    const el = await open();
    const editor = el as unknown as Internals;
    await click(el, el.querySelector<HTMLElement>("[data-rename]"));
    await type(el, "No/slashes", "Enter");
    expect(nameField(el)).not.toBeNull();
    const error = el.querySelector("[data-name-invalid]")!;
    expect(nameField(el)!.getAttribute("aria-describedby")).toBe(error.id);
    expect(editor.doc!.meta.name).toBe("Tabs");

    // Blank isn't one either.
    await type(el, "   ", "Enter");
    expect(nameField(el)).not.toBeNull();

    await type(el, "Renamed", "Escape");
    expect(nameField(el)).toBeNull();
    expect(editor.doc!.meta.name).toBe("Tabs");
    expect(editor.editor!.canUndo()).toBe(true);
  });

  it("renames on leaving the field, and drops a name a map can't have", async () => {
    const el = await open();
    const editor = el as unknown as Internals;
    await click(el, el.querySelector<HTMLElement>("[data-rename]"));
    await type(el, "Blurred");
    nameField(el)!.dispatchEvent(new Event("blur"));
    await el.updateComplete;
    expect(editor.doc!.meta.name).toBe("Blurred");

    await click(el, el.querySelector<HTMLElement>("[data-rename]"));
    await type(el, "No/slashes");
    nameField(el)!.dispatchEvent(new Event("blur"));
    await el.updateComplete;
    expect(nameField(el)).toBeNull();
    expect(editor.doc!.meta.name).toBe("Blurred");
  });

  it("drops the pencil once a save finds the scenario published", async () => {
    const el = await open();
    const editor = el as unknown as {
      setDraft(id: string): void;
      saver: { error: string | null; onChange(): void };
    };
    editor.setDraft("DRAFT001");
    expect(el.querySelector("[data-rename]")).not.toBeNull();
    editor.saver.error = "published";
    editor.saver.onChange();
    await el.updateComplete;
    expect(el.querySelector("[data-rename]")).toBeNull();
  });

  it("takes back the published name when a save is refused, and keeps the other edits", async () => {
    const el = await open();
    const editor = el as unknown as Internals & {
      setDraft(id: string): void;
      saver: { error: string | null; changed(): void; onChange(): void };
    };
    editor.setDraft("DRAFT001");
    const changed = vi
      .spyOn(editor.saver, "changed")
      .mockImplementation(() => {});
    // Renamed while the lookup failed, then edited on.
    editor.editor!.apply({ type: "set_name", name: "Renamed" });
    editor.editor!.commit();
    editor.editor!.apply({ type: "remove_nation", id: "NOWHERE1" });
    editor.editor!.commit();
    vi.mocked(listMyScenarios).mockResolvedValueOnce([
      { id: "DRAFT001", name: "Tabs", latestVersion: 1 },
    ] as never);

    editor.saver.error = "published";
    editor.saver.onChange();
    await vi.waitFor(() => expect(editor.doc!.meta.name).toBe("Tabs"));
    expect(changed).toHaveBeenCalledOnce();
    expect(editor.doc!.nations.map((n) => n.id)).toEqual([
      "NORTH001",
      "SOUTH001",
    ]);
    // Undo takes back the edit, and no longer the name.
    editor.editor!.undo();
    expect(editor.doc!.nations).toHaveLength(3);
    expect(editor.doc!.meta.name).toBe("Tabs");
    await el.updateComplete;
    expect(el.querySelector("[data-rename]")).toBeNull();
  });
});

describe("spawnMarkers", () => {
  it("is each map nation's spawn, and none of the scenario's nations", () => {
    const { doc } = document3();
    expect(spawnMarkers(doc)).toEqual([
      { id: "ALPHA001", name: "Alpha", tile: 5 * W + 5, flag: null },
      { id: "BETA0001", name: "Beta", tile: 30 * W + 30, flag: "fr" },
    ]);
  });
});
