/**
 * The Terrain tab's select tool: draws a rectangle, oval or circle, moves or
 * copies the terrain in it, and turns a circle's.
 */

import type { ScenarioDocument } from "../ScenarioDocument";
import type { ScenarioEditor } from "../ScenarioEditor";
import {
  type SelectionShape,
  type TerrainSnapshot,
  type TileRect,
  circleAround,
  clipRect,
  copySelection,
  inShape,
  readTerrain,
  rectBetween,
  snapTurn,
  turnCircle,
} from "../SelectionCopy";
import { endStroke, worldTile } from "./EditorPointer";
import { TOUCH_SLOP } from "./EditorTools";

/** How far, in CSS px, the circle's turn handle sits outside it. */
const HANDLE_GAP = 16;
/** How near, in CSS px, a press grabs the turn handle. */
const HANDLE_REACH = 14;

export class SelectTool {
  /**
   * The select tool's box, which may reach past the map's edge after a
   * copy; null when nothing is selected.
   */
  selection: TileRect | null = null;
  /**
   * The select tool's drag: drawing a box, or dragging the selection to copy
   * its terrain (`move`). Nothing changes until it lifts; a press that
   * doesn't move past the slop is a click, which clears the selection.
   */
  selectDrag: {
    pointerId: number;
    move: boolean;
    /** Where it is, in CSS px, and where it started. */
    x: number;
    y: number;
    startX: number;
    startY: number;
    /** The tiles under where it started and where it is. */
    from: { x: number; y: number };
    to: { x: number; y: number };
    confirmed: boolean;
  } | null = null;
  /**
   * The circle's turn since it was drawn or moved: the terrain it held
   * then, how far it has turned, how far of that is applied, and the
   * editor's revision after its last turn. Each turn starts again from
   * `base`, so turning twice is as sharp as turning once. Stale once the
   * selection changes or anything else edits.
   */
  turn: {
    box: TileRect;
    base: TerrainSnapshot;
    angle: number;
    applied: number;
    revision: number;
  } | null = null;
  /**
   * Dragging the circle's handle: where it is, in CSS px, the handle's
   * bearing from the centre when pressed, and the turn then. The frame
   * loop applies the turn as it goes; the release ends the undo step.
   */
  turnDrag: {
    pointerId: number;
    x: number;
    y: number;
    from: number;
    angle: number;
  } | null = null;
  private shape: SelectionShape = "rectangle";
  private move = false;

  constructor(private readonly ed: ScenarioEditor) {}

  /** The shape a drag draws. */
  get selectShape(): SelectionShape {
    return this.shape;
  }

  set selectShape(shape: SelectionShape) {
    this.shape = shape;
    this.ed.requestUpdate();
  }

  /** Whether dragging the selection moves its terrain, or copies it. */
  get selectMove(): boolean {
    return this.move;
  }

  set selectMove(move: boolean) {
    this.move = move;
    this.ed.requestUpdate();
  }

  /** The select tool's press: starts drawing a box, or moving the one there. */
  startSelectDrag(
    pointerId: number,
    x: number,
    y: number,
    rect: DOMRect,
  ): boolean {
    const tile = worldTile(this.ed, x, y, rect);
    if (
      this.ed.editor === null ||
      this.ed.status !== "ready" ||
      tile === null
    ) {
      return false;
    }
    const selection = this.selection;
    this.selectDrag = {
      pointerId,
      move:
        selection !== null &&
        inShape(selection, this.selectShape, tile.x, tile.y),
      x,
      y,
      startX: x,
      startY: y,
      from: tile,
      to: tile,
      confirmed: false,
    };
    return true;
  }

  dragSelection(x: number, y: number, rect: DOMRect): void {
    const drag = this.selectDrag;
    const tile = worldTile(this.ed, x, y, rect);
    if (drag === null || tile === null) return;
    drag.x = x;
    drag.y = y;
    drag.to = tile;
    if (Math.hypot(x - drag.startX, y - drag.startY) > TOUCH_SLOP) {
      drag.confirmed = true;
    }
  }

  /**
   * The select tool's release: a drawn box becomes the selection, a dragged
   * one copies its terrain there as one undo step, and a click clears it.
   */
  endSelectDrag(): void {
    const drag = this.selectDrag;
    const doc = this.ed.doc;
    this.selectDrag = null;
    if (drag === null || doc === null) return;
    const { from, to } = drag;
    if (!drag.confirmed) {
      this.clearSelection();
    } else if (!drag.move) {
      this.selection = this.drawnBox(from, to, doc);
    } else if (this.selection !== null) {
      this.copySelected(to.x - from.x, to.y - from.y);
    }
    this.ed.requestUpdate();
  }

  /**
   * Copies or moves the selection's terrain, and moves the selection onto
   * the copy, part of it past the map's edge if the copy is.
   */
  copySelected(dx: number, dy: number): void {
    const editor = this.ed.editor;
    const selection = this.selection;
    // As applyEdit: no edit while a test play starts.
    if (
      editor === null ||
      selection === null ||
      this.ed.status !== "ready" ||
      this.ed.starting
    ) {
      return;
    }
    endStroke(this.ed);
    this.ed.beginEdit();
    const options = { shape: this.selectShape, move: this.selectMove };
    if (copySelection(editor, selection, dx, dy, options)) this.ed.saveDraft();
    this.ed.noteTerrainRemoved();
    // Unclipped, so an oval past the map's edge keeps its shape; dropped
    // once none of it is on the map.
    const moved = { ...selection, x: selection.x + dx, y: selection.y + dy };
    this.selection =
      clipRect(moved, editor.doc.width, editor.doc.height) === null
        ? null
        : moved;
  }

  /**
   * The box a drag from tile `from` to `to` draws: a box with those
   * corners, clipped to the map, or for a circle the one centred on `from`
   * reaching `to`, unclipped so it keeps its shape. Null if none is on the
   * map.
   */
  drawnBox(
    from: { x: number; y: number },
    to: { x: number; y: number },
    doc: ScenarioDocument,
  ): TileRect | null {
    if (this.selectShape !== "circle") {
      return rectBetween(from.x, from.y, to.x, to.y, doc.width, doc.height);
    }
    const radius = Math.round(Math.hypot(to.x - from.x, to.y - from.y));
    const box = circleAround(from.x, from.y, radius);
    return clipRect(box, doc.width, doc.height) === null ? null : box;
  }

  /** A box isn't a circle, so picking Circle clears it. */
  pickCircle(): void {
    if (this.selectShape !== "circle") this.clearSelection();
    this.selectShape = "circle";
  }

  clearSelection(): void {
    this.endTurn();
    this.selection = null;
    this.selectDrag = null;
    this.turn = null;
    this.ed.requestUpdate();
  }

  /** How far the circle has turned since it was drawn or moved. */
  turnAngle(): number {
    const turn = this.turn;
    const current =
      turn !== null &&
      turn.box === this.selection &&
      (this.turnDrag !== null || turn.revision === this.ed.editor?.revision);
    return current ? turn.angle : 0;
  }

  /**
   * The circle's turn handle and centre, in CSS px over a `w` x `h`
   * canvas; null unless the select tool has a circle.
   */
  turnHandle(
    w: number,
    h: number,
  ): { x: number; y: number; cx: number; cy: number } | null {
    const box = this.selection;
    const camera = this.ed.camera;
    if (
      box === null ||
      camera === null ||
      this.ed.tool !== "select" ||
      this.selectShape !== "circle"
    ) {
      return null;
    }
    const cx = (box.x + box.width / 2 - camera.x) * camera.zoom + w / 2;
    const cy = (box.y + box.height / 2 - camera.y) * camera.zoom + h / 2;
    const reach = (box.width / 2) * camera.zoom + HANDLE_GAP;
    const a = (this.turnAngle() * Math.PI) / 180;
    return { x: cx + reach * Math.sin(a), y: cy - reach * Math.cos(a), cx, cy };
  }

  onHandle(x: number, y: number, rect: DOMRect): boolean {
    const handle = this.turnHandle(rect.width, rect.height);
    return (
      handle !== null && Math.hypot(x - handle.x, y - handle.y) <= HANDLE_REACH
    );
  }

  /** A press on the circle's handle: starts turning it. */
  startTurn(pointerId: number, x: number, y: number, rect: DOMRect): boolean {
    const editor = this.ed.editor;
    const box = this.selection;
    const handle = this.turnHandle(rect.width, rect.height);
    // As applyEdit: no edit while a test play starts.
    if (
      editor === null ||
      box === null ||
      handle === null ||
      this.ed.status !== "ready" ||
      this.ed.starting ||
      !this.onHandle(x, y, rect)
    ) {
      return false;
    }
    const angle = this.turnAngle();
    if (angle === 0) {
      this.turn = {
        box,
        base: readTerrain(editor, box),
        angle: 0,
        applied: 0,
        revision: editor.revision,
      };
    }
    this.ed.beginEdit();
    this.turnDrag = {
      pointerId,
      x,
      y,
      from: bearing(x - handle.cx, y - handle.cy),
      angle,
    };
    return true;
  }

  dragTurn(x: number, y: number, rect: DOMRect): void {
    const drag = this.turnDrag;
    const turn = this.turn;
    const handle = this.turnHandle(rect.width, rect.height);
    if (drag === null || turn === null || handle === null) return;
    drag.x = x;
    drag.y = y;
    const now = bearing(x - handle.cx, y - handle.cy);
    turn.angle = snapTurn(drag.angle + now - drag.from);
  }

  /** Turns the circle's terrain as far as the handle has gone. */
  applyTurn(): void {
    const editor = this.ed.editor;
    const turn = this.turn;
    if (editor === null || turn === null || turn.applied === turn.angle) {
      return;
    }
    // From where the drag started, so a tile the last frame turned to water
    // gets back its owner, structures and spawn.
    editor.revertOpen();
    turnCircle(editor, turn.box, turn.base, turn.angle);
    turn.applied = turn.angle;
  }

  /** The handle's release: the whole turn is one undo step. */
  endTurn(): void {
    const drag = this.turnDrag;
    const editor = this.ed.editor;
    const turn = this.turn;
    this.turnDrag = null;
    if (drag === null || editor === null || turn === null) return;
    this.applyTurn();
    editor.commit();
    const changed = editor.revision !== turn.revision;
    turn.revision = editor.revision;
    if (changed) this.ed.saveDraft();
    this.ed.noteTerrainRemoved();
    this.ed.requestUpdate();
  }
}

/** The bearing of (dx, dy) in degrees, clockwise from up. */
function bearing(dx: number, dy: number): number {
  return (Math.atan2(dx, -dy) * 180) / Math.PI;
}
