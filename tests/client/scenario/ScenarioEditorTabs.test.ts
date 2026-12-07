/**
 * The scenario editor's Terrain and Scenario tabs: which tools and nation
 * fields each shows, the tool a switch keeps, and the Terrain tab's spawn
 * markers. The editor engine and renderer don't run in jsdom, so the test
 * opens the editor on a document by setting the state a session would.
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
}));

import { DocumentEditor } from "../../../src/client/scenario/DocumentEditor";
import {
  land,
  newScenarioDocument,
  type ScenarioDocument,
} from "../../../src/client/scenario/ScenarioDocument";
import {
  spawnMarkers,
  toolOnTab,
} from "../../../src/client/scenario/ScenarioEditor";

const W = 100;
const H = 100;

type Editor = HTMLElement & { updateComplete: Promise<unknown> };

/** The state startSession leaves once the engine is up. */
type Session = {
  editor: DocumentEditor | null;
  doc: ScenarioDocument | null;
  status: string;
};

/**
 * A document with land in rows 0-49, and three nations: North with a spawn,
 * South owning rows 10-19 without one, and Nowhere with neither.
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
  });
  editor.apply({ type: "add_nation", nation: nation("NORTH001", "North") });
  editor.apply({ type: "add_nation", nation: nation("SOUTH001", "South") });
  editor.apply({ type: "add_nation", nation: nation("NOWHERE1", "Nowhere") });
  editor.apply({ type: "set_spawn", id: "NORTH001", tile: 5 * W + 5 });
  editor.apply({
    type: "set_owner",
    tiles: tiles.filter((t) => t >= 10 * W && t < 20 * W),
    owner: "SOUTH001",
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
      "scenario_editor.tool_pan",
      "scenario_editor.tool_terrain",
      "scenario_editor.tool_spawn",
    ]);
    expect(button(el, "scenario_editor.resize")).toBeDefined();
    expect(button(el, "scenario_editor.settings")).toBeUndefined();
    // The territory brush's eraser is a scenario thing.
    expect(button(el, "scenario_editor.nobody")).toBeUndefined();
  });

  it("shows the Scenario tab's tools and settings, and no map size", async () => {
    const el = await open();
    await tab(el, "scenario");
    expect(tools(el)).toEqual([
      "scenario_editor.tool_pan",
      "scenario_editor.tool_territory",
      "scenario_editor.tool_units",
    ]);
    expect(button(el, "scenario_editor.resize")).toBeUndefined();
    expect(button(el, "scenario_editor.settings")).toBeDefined();
    expect(button(el, "scenario_editor.nobody")).toBeDefined();
    // Play and Publish are on both.
    expect(button(el, "scenario_editor.play")).toBeDefined();
    expect(button(el, "scenario_editor.publish")).toBeDefined();
  });

  it("edits a nation's spawn on Terrain and its troops, gold, playable and allies on Scenario", async () => {
    const el = await open();
    await click(el, button(el, "North"));
    // Name and flag on both tabs.
    expect(text(el)).toContain("scenario_editor.name");
    expect(text(el)).toContain("scenario_editor.flag");
    expect(text(el)).toContain("scenario_editor.spawn");
    expect(button(el, "scenario_editor.spawn_clear")).toBeDefined();
    for (const field of ["troops", "gold", "playable", "allies"]) {
      expect(text(el)).not.toContain(`scenario_editor.${field}`);
    }

    await tab(el, "scenario");
    expect(text(el)).toContain("scenario_editor.name");
    expect(text(el)).toContain("scenario_editor.flag");
    for (const field of ["troops", "gold", "playable", "allies"]) {
      expect(text(el)).toContain(`scenario_editor.${field}`);
    }
    expect(text(el)).not.toContain("scenario_editor.spawn");
  });

  it("clears a spawn from the nation's panel", async () => {
    const el = await open();
    await click(el, button(el, "North"));
    await click(el, button(el, "scenario_editor.spawn_clear"));
    expect(button(el, "scenario_editor.spawn_clear")).toBeUndefined();
    expect(text(el)).toContain("scenario_editor.spawn_none");
  });

  it("drops a tool the new tab doesn't have to Move, and keeps Move", async () => {
    const el = await open();
    await click(el, button(el, "scenario_editor.tool_terrain"));
    expect(pressed(el)).toBe("scenario_editor.tool_terrain");
    await tab(el, "scenario");
    expect(pressed(el)).toBe("scenario_editor.tool_pan");

    await click(el, button(el, "scenario_editor.tool_units"));
    await tab(el, "terrain");
    expect(pressed(el)).toBe("scenario_editor.tool_pan");

    expect(toolOnTab("spawn", "terrain")).toBe("spawn");
    expect(toolOnTab("spawn", "scenario")).toBe("pan");
    expect(toolOnTab("territory", "scenario")).toBe("territory");
    expect(toolOnTab("territory", "terrain")).toBe("pan");
  });

  it("asks for a nation when the spawn tool has none, and names the one it has", async () => {
    const el = await open();
    await click(el, button(el, "scenario_editor.tool_spawn"));
    expect(text(el)).toContain("scenario_editor.spawn_no_nation");
    await click(el, button(el, "South"));
    expect(text(el)).not.toContain("scenario_editor.spawn_no_nation");
    expect(text(el)).toContain("scenario_editor.spawn_tool_hint");
  });

  it("marks every nation's spawn on the Terrain tab only, placed or not", async () => {
    const el = await open();
    const markers = () =>
      [...el.querySelectorAll<HTMLElement>("[data-spawn-marker]")].map((m) => ({
        id: m.dataset.spawnMarker,
        tile: Number(m.dataset.tile),
        placed: m.dataset.placed,
        name: m.textContent!.trim(),
      }));
    // Nowhere has no land, so no marker. South's is the middle of its land.
    expect(markers()).toEqual([
      { id: "NORTH001", tile: 5 * W + 5, placed: "true", name: "North" },
      { id: "SOUTH001", tile: 14 * W + 49, placed: "false", name: "South" },
    ]);

    await tab(el, "scenario");
    expect(markers()).toEqual([]);
  });

  it("lists the markers again when the document changes", async () => {
    const el = await open();
    const session = el as unknown as Session;
    session.editor!.apply({
      type: "set_spawn",
      id: "SOUTH001",
      tile: 30 * W + 30,
    });
    session.editor!.commit();
    // Any render reads the document again.
    await click(el, button(el, "South"));
    const south = el.querySelector<HTMLElement>(
      '[data-spawn-marker="SOUTH001"]',
    )!;
    expect(south.dataset.tile).toBe(String(30 * W + 30));
    expect(south.dataset.placed).toBe("true");
  });

  it("hides a spawn a stroke takes away before the markers render again", async () => {
    const el = await open();
    const editor = el as unknown as Session & {
      camera: { x: number; y: number; zoom: number };
      placeSpawnMarkers(canvas: {
        clientWidth: number;
        clientHeight: number;
      }): void;
    };
    editor.camera = { x: 50, y: 50, zoom: 1 };
    const canvas = { clientWidth: 100, clientHeight: 100 };
    const north = () =>
      el.querySelector<HTMLElement>('[data-spawn-marker="NORTH001"]')!;
    editor.placeSpawnMarkers(canvas);
    expect(north().hidden).toBe(false);

    // Mid-stroke: the document changes, and nothing renders until it ends.
    editor.editor!.apply({ type: "set_spawn", id: "NORTH001", tile: null });
    editor.placeSpawnMarkers(canvas);
    expect(north().hidden).toBe(true);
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
});

describe("spawnMarkers", () => {
  it("is each nation's map tile: its spawn, else the middle of its land", () => {
    const { doc } = document3();
    expect(spawnMarkers(doc)).toEqual([
      { id: "NORTH001", name: "North", tile: 5 * W + 5, placed: true },
      { id: "SOUTH001", name: "South", tile: 14 * W + 49, placed: false },
    ]);
  });
});
