/**
 * What the editor draws over the map: the brush's outline, the selection's
 * box and turn handle, and the map nations' spawn markers.
 */

import { html } from "lit";
import { translateText } from "../../Utils";
import { DocumentEditor } from "../DocumentEditor";
import type { ScenarioDocument } from "../ScenarioDocument";
import type { ScenarioEditor } from "../ScenarioEditor";
import type { TileRect } from "../SelectionCopy";
import { filling } from "./EditorPointer";

/** A map nation's marker on the Terrain tab, at its spawn. */
export interface SpawnMarker {
  id: string;
  name: string;
  /** Null until Set spawn places it: then it shows only while placing. */
  tile: number | null;
}

/** The markers of the map's nations. */
export function spawnMarkers(doc: ScenarioDocument): SpawnMarker[] {
  return doc.mapNations.map(({ id, name, spawn }) => ({
    id,
    name,
    tile: spawn,
  }));
}

/** The Terrain tab's markers, listed again only when the document changed. */
export function currentSpawnMarkers(
  ed: ScenarioEditor,
  editor: DocumentEditor,
): SpawnMarker[] {
  const list = ed.spawnList;
  if (list?.editor === editor && list.revision === editor.revision) {
    return list.markers;
  }
  const markers = spawnMarkers(editor.doc);
  ed.spawnList = { editor, revision: editor.revision, markers };
  return markers;
}

/** Outlines the tiles the brush would paint under the pointer. */
export function placeBrushPreview(
  ed: ScenarioEditor,
  canvas: HTMLCanvasElement,
): void {
  const el = ed.brushPreview;
  const camera = ed.camera;
  const hover = ed.hover;
  if (el === null) return;
  if (hover === null || camera === null) {
    el.style.display = "none";
    return;
  }
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const world = camera.worldAt(hover.x, hover.y, w, h);
  // The centre tile's centre, on screen; the disc reaches radius + 0.5.
  const cx = (Math.floor(world.x) + 0.5 - camera.x) * camera.zoom + w / 2;
  const cy = (Math.floor(world.y) + 0.5 - camera.y) * camera.zoom + h / 2;
  // A stroke keeps the radius it started with. A unit, a spawn or a fill
  // takes a tile.
  const radius =
    ed.stroke?.brush.radius ??
    (ed.tool === "units" ||
    ed.tool === "spawn" ||
    ed.tool === "select" ||
    filling(ed)
      ? 0
      : ed.brushRadius);
  const size = (2 * radius + 1) * camera.zoom;
  el.style.display = "block";
  el.style.left = `${cx - size / 2}px`;
  el.style.top = `${cy - size / 2}px`;
  el.style.width = `${size}px`;
  el.style.height = `${size}px`;
}

/**
 * Outlines the selection, or the box being drawn, or where the selection
 * is being dragged to.
 */
export function placeSelection(
  ed: ScenarioEditor,
  canvas: HTMLCanvasElement,
): void {
  const el = ed.selectionBox;
  const camera = ed.camera;
  const doc = ed.doc;
  if (el === null) return;
  const drag = ed.select.selectDrag?.confirmed ? ed.select.selectDrag : null;
  let box: TileRect | null = ed.select.selection;
  if (drag !== null && doc !== null) {
    const { from, to } = drag;
    box = drag.move
      ? box && { ...box, x: box.x + to.x - from.x, y: box.y + to.y - from.y }
      : ed.select.drawnBox(from, to, doc);
  }
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  // The circle's handle, unless it's being moved or a new one drawn.
  const knob = ed.turnHandleEl;
  const handle = drag === null ? ed.select.turnHandle(w, h) : null;
  if (knob !== null) {
    knob.style.display = handle === null ? "none" : "block";
    if (handle !== null) {
      knob.style.left = `${handle.x}px`;
      knob.style.top = `${handle.y}px`;
      const label = `${ed.select.turnAngle()}°`;
      if (knob.textContent !== label) knob.textContent = label;
    }
  }
  if (box === null || camera === null || ed.tool !== "select") {
    el.style.display = "none";
    return;
  }
  el.style.display = "block";
  el.style.left = `${(box.x - camera.x) * camera.zoom + w / 2}px`;
  el.style.top = `${(box.y - camera.y) * camera.zoom + h / 2}px`;
  el.style.width = `${box.width * camera.zoom}px`;
  el.style.height = `${box.height * camera.zoom}px`;
  el.dataset.size = translateText("scenario_editor.stock_size", {
    width: box.width,
    height: box.height,
  });
  el.style.borderRadius = ed.select.selectShape === "rectangle" ? "" : "50%";
}

/**
 * Puts each spawn marker on its tile, when the camera has moved, the
 * document has changed or the markers have rendered since they were last
 * placed.
 */
export function placeSpawnMarkers(
  ed: ScenarioEditor,
  canvas: HTMLCanvasElement,
): void {
  const layer = ed.spawnLayer;
  const camera = ed.camera;
  const doc = ed.doc;
  if (layer === null || camera === null || doc === null) return;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const revision = ed.editor?.revision;
  // After Set spawn, the picked one's marker follows the pointer while
  // it's over the map.
  const placing = ed.placingNation();
  const follow =
    placing !== null && ed.hover !== null
      ? { id: placing.id, ...ed.hover }
      : null;
  const followAt =
    follow === null ? "" : `${follow.id} ${follow.x} ${follow.y}`;
  const at = `${revision} ${camera.x} ${camera.y} ${camera.zoom} ${w} ${h} ${followAt}`;
  if (at === ed.spawnsPlacedAt) return;
  ed.spawnsPlacedAt = at;
  // A stroke can take a map nation's land before the markers render again.
  const spawns = new Map(doc.mapNations.map((n) => [n.id, n.spawn]));
  // At least a few pixels across, however far out the camera is.
  layer.style.setProperty("--spawn-size", `${Math.max(12, camera.zoom)}px`);
  for (const el of layer.children as HTMLCollectionOf<HTMLElement>) {
    const id = el.dataset.spawnMarker!;
    if (follow?.id === id) {
      el.hidden = !spawns.has(id);
      el.style.transform = `translate(${follow.x}px, ${follow.y}px)`;
      continue;
    }
    const tile = el.dataset.tile === "" ? null : Number(el.dataset.tile);
    el.hidden = tile === null || spawns.get(id) !== tile;
    if (tile === null) continue;
    const x = (tile % doc.width) + 0.5;
    const y = Math.floor(tile / doc.width) + 0.5;
    el.style.transform = `translate(${(x - camera.x) * camera.zoom + w / 2}px, ${(y - camera.y) * camera.zoom + h / 2}px)`;
  }
}

/**
 * A marker at each map nation's spawn, named, the picked one highlighted.
 * The frame loop places them (placeSpawnMarkers).
 */
export function renderSpawnMarkers(ed: ScenarioEditor) {
  const selected = ed.selectedMapNation()?.id;
  return html`
    <div
      id="scenario-editor-spawns"
      class="pointer-events-none absolute inset-0 overflow-hidden"
    >
      ${currentSpawnMarkers(ed, ed.editor!).map((m) => {
        const picked = m.id === selected;
        const ring = picked ? "border-yellow-300" : "border-white";
        const fill = picked ? "bg-yellow-300/50" : "bg-white/40";
        return html`<div
          class="absolute top-0 left-0 ${picked ? "z-10" : ""}"
          data-spawn-marker=${m.id}
          data-tile=${m.tile ?? ""}
        >
          <div
            class="absolute size-[var(--spawn-size)] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-[0_0_0_1px_rgba(0,0,0,0.6)] ${ring} ${fill}"
          ></div>
          <span
            class="absolute top-[calc(var(--spawn-size)/2_+_2px)] -translate-x-1/2 whitespace-nowrap text-xs [text-shadow:0_0_3px_black] ${picked ? "font-semibold text-yellow-300" : "text-white"}"
            >${m.name}</span
          >
        </div>`;
      })}
    </div>
  `;
}
