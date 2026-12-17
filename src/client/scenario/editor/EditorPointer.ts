/**
 * Pointer and wheel input over the editor's map, by the picked tool.
 */

import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { MouseMoveEvent } from "../../InputHandler";
import { type RenderSettings, renderDpr } from "../../render/gl";
import { IMPASSABLE, WATER, isOwnable, land } from "../ScenarioDocument";
import type { ScenarioEditor } from "../ScenarioEditor";
import { inShape } from "../SelectionCopy";
import {
  TerrainStroke,
  TerritoryStroke,
  terrainFill,
  territoryFill,
} from "../TerrainBrush";
import { type StructureType, unitClick, type UnitPick } from "../UnitTool";
import { TOUCH_SLOP } from "./EditorTools";
import { placedType } from "./panels/UnitsPanel";

export const WHEEL_ZOOM = 1.0015;

/** How far from a unit, in CSS px, a click still hits it, at the least. */
export const UNIT_REACH = 10;

/**
 * How far from a structure, in CSS px, its icon is drawn, as the structure
 * shader sizes it: a dot far out, growing to its full size and then with the
 * map, each type's shape at its own scale. `zoom` is CSS px per tile.
 */
export function structureReach(
  type: StructureType,
  zoom: number,
  dpr: number,
  settings: Pick<
    RenderSettings["structure"],
    | "iconSize"
    | "dotsZoomThreshold"
    | "dotScale"
    | "iconScaleFactorZoomedOut"
    | "iconGrowZoom"
    | "shapes"
  >,
): number {
  const z = zoom * dpr;
  const scale =
    z <= settings.dotsZoomThreshold
      ? settings.dotScale
      : z >= settings.iconGrowZoom
        ? z / settings.iconGrowZoom
        : Math.min(1, z / settings.iconScaleFactorZoomedOut);
  const shape = settings.shapes[type]?.scale ?? 1;
  return Math.max(UNIT_REACH, (settings.iconSize * scale * shape) / 2 / dpr);
}

// With a brush tool, the primary button or a single finger paints (on the
// Scenario tab, for the picked nation; Alt+click picks the one whose land it
// is, and while erasing Shift+click clears a whole area).
// The other buttons and two fingers move the camera. With the units
// tool, a click places or removes and a drag pans; with a brush set to
// fill, a click fills and a drag pans. With the spawn tool, a
// click picks the map nation whose marker it's on, or after Set spawn puts
// the picked one's spawn there, and a drag pans. With the select tool, a
// drag draws a box, a drag from inside the box moves what it holds, and a
// click clears it.
export function onPointerDown(ed: ScenarioEditor, e: PointerEvent): void {
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  const rect = el.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  const stroke = ed.stroke;
  if (stroke !== null) {
    // A second finger: the two pinch. A touch that hasn't painted yet
    // was the start of the pinch, so it paints nothing.
    if (stroke.confirmed) endStroke(ed);
    else ed.stroke = null;
    ed.gestures?.down(stroke.pointerId, stroke.x, stroke.y);
  } else if (ed.select.selectDrag !== null) {
    // A second finger: the two pinch, and the drag changes nothing.
    const drag = ed.select.selectDrag;
    ed.select.selectDrag = null;
    ed.gestures?.down(drag.pointerId, drag.x, drag.y);
  } else if (ed.select.turnDrag !== null) {
    // A second finger: the two pinch, and the turn so far stays.
    const drag = ed.select.turnDrag;
    ed.select.endTurn();
    ed.gestures?.down(drag.pointerId, drag.x, drag.y);
  } else if (ed.tool === "select") {
    if (
      e.button === 0 &&
      ed.gestures?.active === false &&
      (ed.select.startTurn(e.pointerId, x, y, rect) ||
        ed.select.startSelectDrag(e.pointerId, x, y, rect))
    ) {
      return;
    }
  } else if (
    ed.tool === "territory" &&
    e.button === 0 &&
    ed.gestures?.active === false &&
    (e.altKey || (e.shiftKey && ed.erase))
  ) {
    // Neither paints: Alt picks the nation there, Shift erases the area.
    if (e.altKey) pickNationAt(ed, x, y, rect);
    else eraseAreaAt(ed, x, y, rect);
    return;
  } else if (ed.tool === "units" || ed.tool === "spawn" || filling(ed)) {
    // A second finger makes the first one's press a pinch.
    ed.pendingClick =
      e.button === 0 && ed.gestures?.active === false
        ? { pointerId: e.pointerId, x, y }
        : null;
  } else if (
    e.button === 0 &&
    ed.gestures?.active === false &&
    startStroke(ed, e.pointerId, e.pointerType !== "touch", x, y, rect)
  ) {
    return;
  }
  ed.gestures?.down(e.pointerId, x, y);
}

export function startStroke(
  ed: ScenarioEditor,
  pointerId: number,
  confirmed: boolean,
  x: number,
  y: number,
  rect: DOMRect,
): boolean {
  const editor = ed.editor;
  // While a test play starts, the draft it plays is already saved, and a
  // stroke still open when the editor is removed would never be.
  if (editor === null || ed.status !== "ready" || ed.starting) {
    return false;
  }
  const nation = ed.erase ? null : (ed.selectedNation()?.id ?? null);
  // With nobody to paint for, the drag pans. Only Erase clears land.
  if (ed.tool === "territory" && nation === null && !ed.erase) return false;
  ed.beginEdit();
  const brush =
    ed.tool === "terrain"
      ? new TerrainStroke(editor, pickedTerrain(ed), ed.brushRadius)
      : new TerritoryStroke(editor, nation, ed.brushRadius);
  ed.stroke = {
    pointerId,
    brush,
    x,
    y,
    startX: x,
    startY: y,
    confirmed,
  };
  paint(ed, x, y, rect);
  return true;
}

/** The terrain byte the brush paints. */
export function pickedTerrain(ed: ScenarioEditor): number {
  if (ed.terrainKind === "water") return WATER;
  return ed.terrainKind === "land" ? land(ed.elevation) : IMPASSABLE;
}

/** Whether a click with the picked tool fills. */
export function filling(ed: ScenarioEditor): boolean {
  return (
    ed.fill && (ed.tool === "terrain" || (ed.tool === "territory" && !ed.erase))
  );
}

/** Picks the nation that owns the land under (x, y), if one does. */
function pickNationAt(
  ed: ScenarioEditor,
  x: number,
  y: number,
  rect: DOMRect,
): void {
  const doc = ed.doc;
  const tile = tileAt(ed, x, y, rect);
  if (doc === null || tile === null || doc.owners[tile] === 0) return;
  ed.pickNation(doc.nations[doc.owners[tile] - 1].id);
  void ed.showPickedNation();
}

/** Clears the land joined to (x, y) that has the same owner, in one step. */
function eraseAreaAt(
  ed: ScenarioEditor,
  x: number,
  y: number,
  rect: DOMRect,
): void {
  const doc = ed.doc;
  const tile = tileAt(ed, x, y, rect);
  if (doc === null || tile === null) return;
  const edit = territoryFill(doc, tile, null);
  if (edit !== null && ed.applyEdit(edit)) ed.noteTerrainRemoved();
}

/**
 * Fills the area under (x, y), with the brush's terrain or the territory
 * brush's nation, as one undo step.
 */
export function fillAt(
  ed: ScenarioEditor,
  x: number,
  y: number,
  rect: DOMRect,
): void {
  const doc = ed.doc;
  const tile = worldTile(ed, x, y, rect);
  if (
    doc === null ||
    tile === null ||
    tile.x < 0 ||
    tile.y < 0 ||
    tile.x >= doc.width ||
    tile.y >= doc.height
  ) {
    return;
  }
  const t = tile.y * doc.width + tile.x;
  if (ed.tool === "terrain") {
    const edits = terrainFill(doc, t, pickedTerrain(ed));
    if (edits.length > 0 && ed.applyEdit(edits)) ed.noteTerrainRemoved();
    return;
  }
  const nation = ed.selectedNation();
  if (nation === null) return;
  const edit = territoryFill(doc, t, nation.id);
  if (edit !== null && ed.applyEdit(edit)) ed.noteTerrainRemoved();
}

/** Moves the stroke's brush to the tile under (x, y). */
export function paint(
  ed: ScenarioEditor,
  x: number,
  y: number,
  rect: DOMRect,
): void {
  const stroke = ed.stroke;
  const camera = ed.camera;
  if (stroke === null || camera === null) return;
  stroke.x = x;
  stroke.y = y;
  const world = camera.worldAt(x, y, rect.width, rect.height);
  stroke.brush.moveTo(Math.floor(world.x), Math.floor(world.y));
}

/** Applies what the stroke has left, as one undo step, and saves. */
export function endStroke(ed: ScenarioEditor): void {
  const stroke = ed.stroke;
  if (stroke === null) return;
  ed.stroke = null;
  if (stroke.brush.end()) ed.saveDraft();
  ed.noteTerrainRemoved();
  ed.requestUpdate();
}

export function onPointerMove(ed: ScenarioEditor, e: PointerEvent): void {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  ed.hover = { x: e.clientX - rect.left, y: e.clientY - rect.top };
  const click = ed.pendingClick;
  if (
    click?.pointerId === e.pointerId &&
    Math.hypot(ed.hover.x - click.x, ed.hover.y - click.y) > TOUCH_SLOP
  ) {
    ed.pendingClick = null;
  }
  const stroke = ed.stroke;
  if (stroke?.pointerId === e.pointerId) {
    if ((e.buttons & 1) !== 0) {
      const { x, y } = ed.hover;
      if (Math.hypot(x - stroke.startX, y - stroke.startY) > TOUCH_SLOP) {
        stroke.confirmed = true;
      }
      paint(ed, x, y, rect);
      return;
    }
    // The primary button is up but another is held (pointerup waits for
    // the last): the stroke ends and that button moves the camera.
    endStroke(ed);
    ed.gestures?.down(e.pointerId, ed.hover.x, ed.hover.y);
  }
  const drag = ed.select.selectDrag;
  if (drag?.pointerId === e.pointerId) {
    if ((e.buttons & 1) !== 0) {
      ed.select.dragSelection(ed.hover.x, ed.hover.y, rect);
      return;
    }
    // As for a stroke: another button held moves the camera.
    ed.select.selectDrag = null;
    ed.gestures?.down(e.pointerId, ed.hover.x, ed.hover.y);
  }
  if (ed.select.turnDrag?.pointerId === e.pointerId) {
    if ((e.buttons & 1) !== 0) {
      ed.select.dragTurn(ed.hover.x, ed.hover.y, rect);
      return;
    }
    ed.select.endTurn();
    ed.gestures?.down(e.pointerId, ed.hover.x, ed.hover.y);
  }
  // Inside the selection, a drag moves it; on the handle, turns it.
  const tile = worldTile(ed, ed.hover.x, ed.hover.y, rect);
  (e.currentTarget as HTMLElement).style.cursor = ed.select.onHandle(
    ed.hover.x,
    ed.hover.y,
    rect,
  )
    ? "grab"
    : ed.tool === "select" &&
        ed.select.selection !== null &&
        tile !== null &&
        inShape(ed.select.selection, ed.select.selectShape, tile.x, tile.y)
      ? "move"
      : "";
  const g = ed.gestures;
  if (ed.status === "ready" && g?.active === false) {
    ed.hudBus.emit(new MouseMoveEvent(e.clientX, e.clientY));
  }
  g?.move(
    e.pointerId,
    e.clientX - rect.left,
    e.clientY - rect.top,
    rect.width,
    rect.height,
  );
}

export function onPointerCancel(ed: ScenarioEditor, e: PointerEvent): void {
  ed.pendingClick = null;
  if (ed.select.selectDrag?.pointerId === e.pointerId)
    ed.select.selectDrag = null;
  // A cancelled touch, as palm rejection sends, is not a lift: if it
  // hasn't painted yet, it paints nothing.
  if (ed.stroke?.pointerId === e.pointerId && !ed.stroke.confirmed) {
    ed.stroke = null;
  }
  onPointerUp(ed, e);
}

export function onPointerUp(ed: ScenarioEditor, e: PointerEvent): void {
  if (ed.stroke?.pointerId === e.pointerId) endStroke(ed);
  if (ed.select.selectDrag?.pointerId === e.pointerId)
    ed.select.endSelectDrag();
  if (ed.select.turnDrag?.pointerId === e.pointerId) ed.select.endTurn();
  const click = ed.pendingClick;
  if (click?.pointerId === e.pointerId) {
    ed.pendingClick = null;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    // A move under the slop still pans, which keeps the pressed point
    // under the pointer: the release point is the one clicked.
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (ed.tool === "units") clickUnit(ed, x, y, rect, e.shiftKey);
    else if (filling(ed)) fillAt(ed, x, y, rect);
    else if (ed.placingNation() !== null) {
      placeSpawn(ed, x, y, rect);
    } else {
      const marker = markerAt(ed, x, y, rect);
      if (marker !== null) {
        ed.pickMapNation(marker);
        void ed.showPickedNation();
      }
    }
  }
  ed.gestures?.up(e.pointerId);
  // A finger lifted leaves nothing to preview the brush under.
  if (e.pointerType !== "mouse") ed.hover = null;
}

/** The tile under (x, y), on the map or off it; null with no camera. */
export function worldTile(
  ed: ScenarioEditor,
  x: number,
  y: number,
  rect: DOMRect,
): { x: number; y: number } | null {
  const camera = ed.camera;
  if (camera === null) return null;
  const world = camera.worldAt(x, y, rect.width, rect.height);
  return { x: Math.floor(world.x), y: Math.floor(world.y) };
}

/**
 * The units tool's click at (x, y): places a unit, or removes the one whose
 * icon it's on. With `beside`, only one on the very tile clicked goes, so a
 * unit can stand closer to another than their icons allow.
 */
export function clickUnit(
  ed: ScenarioEditor,
  x: number,
  y: number,
  rect: DOMRect,
  beside = false,
): void {
  const doc = ed.doc;
  const camera = ed.camera;
  if (doc === null || camera === null) return;
  const world = camera.worldAt(x, y, rect.width, rect.height);
  const tx = Math.floor(world.x);
  const ty = Math.floor(world.y);
  if (tx < 0 || ty < 0 || tx >= doc.width || ty >= doc.height) return;
  const structure = ed.session?.structure ?? null;
  const reach = (type: UnitPick) =>
    type === UnitType.Warship || structure === null
      ? UNIT_REACH
      : structureReach(type, camera.zoom, renderDpr(), structure);
  const result = unitClick(
    doc,
    ty * doc.width + tx,
    placedType(ed, doc),
    ed.structureLevel,
    ed.selectedNation()?.id ?? null,
    (type) => (beside ? 0 : reach(type) / camera.zoom),
  );
  if (typeof result === "string") {
    ed.unitProblem = result;
    return;
  }
  ed.unitProblem = null;
  ed.applyEdit(result);
}

/** The tile under (x, y), or null off the map. */
export function tileAt(
  ed: ScenarioEditor,
  x: number,
  y: number,
  rect: DOMRect,
): number | null {
  const doc = ed.doc;
  const camera = ed.camera;
  if (doc === null || camera === null) return null;
  const world = camera.worldAt(x, y, rect.width, rect.height);
  const tx = Math.floor(world.x);
  const ty = Math.floor(world.y);
  if (tx < 0 || ty < 0 || tx >= doc.width || ty >= doc.height) return null;
  return ty * doc.width + tx;
}

/** The map nation whose marker is nearest (x, y), if one is in reach. */
export function markerAt(
  ed: ScenarioEditor,
  x: number,
  y: number,
  rect: DOMRect,
): string | null {
  const doc = ed.doc;
  const camera = ed.camera;
  if (doc === null || camera === null) return null;
  // A marker is at least 12px across, as placeSpawnMarkers draws it.
  const reach = Math.max(UNIT_REACH, Math.max(12, camera.zoom) / 2);
  let best: string | null = null;
  let bestDistance = reach;
  for (const n of doc.mapNations) {
    if (n.spawn === null) continue;
    const mx =
      ((n.spawn % doc.width) + 0.5 - camera.x) * camera.zoom + rect.width / 2;
    const my =
      (Math.floor(n.spawn / doc.width) + 0.5 - camera.y) * camera.zoom +
      rect.height / 2;
    const distance = Math.hypot(x - mx, y - my);
    // On a tie the later marker wins, as it's drawn on top, but the
    // picked one is drawn above them all.
    if (
      distance < bestDistance ||
      (distance === bestDistance && (best === null || best !== ed.mapNationId))
    ) {
      bestDistance = distance;
      best = n.id;
    }
  }
  return best;
}

/**
 * Set spawn's click at (x, y): on land, puts the picked map nation's spawn
 * there, which ends the Set spawn. Off the map or on water, it keeps
 * waiting.
 */
export function placeSpawn(
  ed: ScenarioEditor,
  x: number,
  y: number,
  rect: DOMRect,
): void {
  const doc = ed.doc;
  const nation = ed.placingNation();
  const tile = tileAt(ed, x, y, rect);
  if (doc === null || nation === null || tile === null) return;
  ed.spawnProblem = !isOwnable(doc.terrain[tile]);
  if (ed.spawnProblem) return;
  ed.placingSpawn = false;
  if (nation.spawn !== tile) {
    ed.applyEdit({ type: "set_map_nation", id: nation.id, spawn: tile });
  }
}

export function onWheel(ed: ScenarioEditor, e: WheelEvent): void {
  e.preventDefault();
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  ed.camera?.zoomAt(
    e.clientX - rect.left,
    e.clientY - rect.top,
    Math.pow(WHEEL_ZOOM, -e.deltaY),
    rect.width,
    rect.height,
  );
}
