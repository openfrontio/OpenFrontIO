/**
 * The "whole look" scene: every cosmetic a player wears, on one map, as it
 * would look in a match. The inventory's map view shows it, and each part of
 * it (territory, buildings, train, rails, ships, nuke) is a place the player
 * clicks to change that cosmetic.
 *
 * It reuses the single-cosmetic preview scenes (PreviewAnimationTicker), run
 * side by side: the buildings and the rail loop stand in the player's own
 * territory, the transport and the warship patrol the bay to the south (with
 * the boat wakes on, the transport lands there instead), and a nuke flies from
 * the player's land into a neighbour's.
 *
 * For the wakes it goes by BOAT_WAKES_LIVE. A renderer that turns them on for itself
 * (newBoatWakes) must not show a look: the boat would keep its patrol.
 */

import { BOAT_WAKES_LIVE } from "@openfront/shared/EffectSettings";
import { SAMPLE_FLOATS, type SpiralParams } from "../frame/SpiralTrails";
import { calculateExplosionDurationMs } from "../gl/passes/fx-pass";
import renderSettings from "../gl/render-settings.json";
import type { PaletteEffectAttributes } from "../gl/utils/EffectPalette";
import type { NukeExplosionRenderParams, UnitState } from "../types/Renderer";
import {
  UT_ATOM_BOMB,
  UT_HYDROGEN_BOMB,
  UT_MIRV,
  UT_TRANSPORT,
  UT_WARSHIP,
} from "../types/UnitType";
import {
  type PreviewAnimationSnapshot,
  PreviewAnimationTicker,
} from "./PreviewAnimationTicker";
import {
  PREVIEW_CROSSING,
  PREVIEW_MAP_H,
  PREVIEW_MAP_W,
  PREVIEW_RAIL_STATIONS,
  PREVIEW_SCENE,
} from "./PreviewMap";

/** Owner id of the neighbour the nuke lands on. */
export const LOOK_ENEMY_OWNER_ID = 2;

/** What the scene shows: the player's equipped cosmetics, already resolved. */
export interface LookConfig {
  skinUrl?: string;
  patternData?: string;
  /** Territory [fill, border] colours (a pattern's palette). */
  territoryColors?: readonly string[];
  /** Effect-palette block → the equipped effect's catalogue attributes. */
  effects: ReadonlyMap<number, PaletteEffectAttributes>;
  /** Which bomb flies: the atom bomb unless the player is editing another. */
  nukeUnitType: string;
  explosionParams?: NukeExplosionRenderParams;
  spiralParams?: SpiralParams | null;
}

// The player's territory: an ellipse of land around the buildings and the
// rail loop. The neighbour: a disc of land to the north-east.
const HOME = { x: 440, y: 420, rx: 160, ry: 100 };
const ENEMY = { x: 690, y: 330, r: 78 };

// The single-cosmetic scenes are laid out around PREVIEW_SCENE; these offsets
// move each one to its place in the look scene.
const NUKE_OFFSET = { dx: 166, dy: -10 }; // lands on the neighbour, below its name
const WARSHIP_OFFSET = { dx: 100, dy: 0 }; // beside the transport, at sea

/**
 * Where each clickable part of the scene sits, in map tiles. The inventory
 * puts its hotspots here.
 */
export const LOOK_ANCHORS = {
  // Clear of the name plate, which sits in the middle of the land.
  skin: { x: 330, y: 470 },
  flag: { x: 418, y: 352 },
  crown: { x: 494, y: 324 },
  structures: { x: PREVIEW_SCENE.coast.x, y: PREVIEW_SCENE.coast.y - 60 },
  train: {
    x: PREVIEW_RAIL_STATIONS.city.x + 30,
    y: PREVIEW_RAIL_STATIONS.city.y - 15,
  },
  railroad: {
    x: PREVIEW_RAIL_STATIONS.factory.x,
    y: PREVIEW_RAIL_STATIONS.factory.y + 15,
  },
  transportShipTrail: BOAT_WAKES_LIVE
    ? { x: PREVIEW_CROSSING.from.x + 18, y: PREVIEW_CROSSING.from.y }
    : { x: PREVIEW_SCENE.ocean.x, y: PREVIEW_SCENE.ocean.y + 24 },
  warship: {
    x: PREVIEW_SCENE.ocean.x + WARSHIP_OFFSET.dx,
    y: PREVIEW_SCENE.ocean.y - 24,
  },
  nukeTrail: { x: 610, y: 340 },
  atom: { x: ENEMY.x, y: ENEMY.y + 24 },
} as const;

export type LookAnchor = keyof typeof LOOK_ANCHORS;

export interface LookBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The tiles the camera fits on screen: both territories, the bay and the ships. */
export const LOOK_BOUNDS: LookBounds = {
  minX: 270,
  minY: 245,
  maxX: 775,
  maxY: 640,
};

/**
 * What the camera frames while the player changes one part, so the cosmetic
 * they're picking is big on screen. Keyed like LOOK_ANCHORS; a part not
 * listed frames the whole scene.
 */
export const LOOK_FOCUS: Readonly<Record<string, LookBounds>> = {
  skin: { minX: 270, minY: 300, maxX: 615, maxY: 530 },
  flag: { minX: 350, minY: 300, maxX: 550, maxY: 400 },
  crown: { minX: 350, minY: 300, maxX: 550, maxY: 400 },
  structures: { minX: 325, minY: 375, maxX: 475, maxY: 495 },
  train: { minX: 470, minY: 352, maxX: 572, maxY: 408 },
  railroad: { minX: 470, minY: 352, maxX: 572, maxY: 408 },
  // The transport and the warship each patrol a 48-tile square of the bay.
  transportShipTrail: BOAT_WAKES_LIVE
    ? { minX: 414, minY: 470, maxX: 462, maxY: 516 }
    : { minX: 368, minY: 568, maxX: 432, maxY: 632 },
  warship: { minX: 468, minY: 568, maxX: 532, maxY: 632 },
  nukeTrail: { minX: 505, minY: 270, maxX: 780, maxY: 495 },
  atom: { minX: 590, minY: 270, maxX: 790, maxY: 430 },
};

/** Owner per tile: the player's territory, the neighbour's, and no one's. */
export function buildLookTileState(terrainBytes: Uint8Array): Uint16Array {
  const tiles = new Uint16Array(PREVIEW_MAP_W * PREVIEW_MAP_H);
  for (let y = 0; y < PREVIEW_MAP_H; y++) {
    for (let x = 0; x < PREVIEW_MAP_W; x++) {
      const ref = y * PREVIEW_MAP_W + x;
      if ((terrainBytes[ref] & 0x80) === 0) continue;
      // Ragged edges, like land taken tile by tile, not a compass circle.
      const wobble =
        1 +
        0.14 * Math.sin(x * 0.045 + 1.3) * Math.cos(y * 0.05) +
        0.08 * Math.sin(x * 0.13 + y * 0.07) +
        0.05 * Math.sin(x * 0.31) * Math.sin(y * 0.29);
      const hx = (x - HOME.x) / HOME.rx;
      const hy = (y - HOME.y) / HOME.ry;
      if (hx * hx + hy * hy <= wobble) {
        tiles[ref] = 1;
        continue;
      }
      // The neighbour gets its own, lumpier edge, so the two don't read as
      // the same shape twice.
      const enemyWobble =
        1 +
        0.22 * Math.sin(x * 0.07 + 2.1) * Math.cos(y * 0.06 + 0.4) +
        0.1 * Math.sin(x * 0.17 - y * 0.11) +
        0.05 * Math.cos(x * 0.33) * Math.sin(y * 0.27);
      const ex = (x - ENEMY.x) / ENEMY.r;
      const ey = (y - ENEMY.y) / (ENEMY.r * 0.85);
      if (ex * ex + ey * ey <= enemyWobble) tiles[ref] = LOOK_ENEMY_OWNER_ID;
    }
  }
  return tiles;
}

/**
 * The camera's box of the transport reaches up into that of the buildings. All of it that
 * is sea is for a click on the transport. On the land above, the SAM's icon goes a few
 * tiles into the box, and no boat gets further than the first tile of it.
 */
const TRANSPORT_CLICKS: LookBounds = BOAT_WAKES_LIVE
  ? { ...LOOK_FOCUS.transportShipTrail, minY: PREVIEW_CROSSING.to.y + 1 }
  : LOOK_FOCUS.transportShipTrail;

const inside = (b: LookBounds, x: number, y: number) =>
  x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;

/**
 * The part of the scene at a map tile, for a click on the map itself: the
 * buildings, the train, a ship, the neighbour (the nuke), or the player's
 * own land (the skin). Null for open sea and no-one's land.
 */
export function lookPartAt(x: number, y: number, owner: number): string | null {
  // The small things first: they sit on top of the land.
  if (inside(TRANSPORT_CLICKS, x, y)) return "transportShipTrail";
  for (const part of ["structures", "train", "warship"] as const) {
    if (inside(LOOK_FOCUS[part], x, y)) return part;
  }
  if (owner === LOOK_ENEMY_OWNER_ID) return "atom";
  if (owner === 1) return "skin";
  return null;
}

interface Part {
  ticker: PreviewAnimationTicker;
  dx: number;
  dy: number;
  /** Added to unit ids so parts never collide in the unit maps. */
  idBase: number;
}

/** Runs every part of the look scene and merges their frames into one. */
export class LookAnimationTicker {
  private readonly parts: Part[];

  constructor(look: LookConfig, startTime = performance.now()) {
    const isMirv = look.nukeUnitType === UT_MIRV;
    // As the single-cosmetic preview: a long blast keeps its full lifetime.
    const explosionDurationSec = look.explosionParams
      ? calculateExplosionDurationMs(look.explosionParams, 1500) / 1000
      : undefined;
    const nukeType =
      look.nukeUnitType === UT_HYDROGEN_BOMB ? UT_HYDROGEN_BOMB : UT_ATOM_BOMB;
    this.parts = [
      {
        ticker: new PreviewAnimationTicker(
          { mode: "BUILDING", structureLevel: 2 },
          startTime,
        ),
        dx: 0,
        dy: 0,
        idBase: 0,
      },
      {
        ticker: new PreviewAnimationTicker({ mode: "TRAIN" }, startTime),
        dx: 0,
        dy: 0,
        idBase: 1000,
      },
      {
        ticker: new PreviewAnimationTicker(
          {
            mode: "WARSHIP_BOAT_TRAIL",
            cosmeticUnitType: UT_TRANSPORT,
            crosses: BOAT_WAKES_LIVE,
          },
          startTime,
        ),
        dx: 0,
        dy: 0,
        idBase: 2000,
      },
      {
        // Half a lap behind the transport, so the two never overlap.
        ticker: new PreviewAnimationTicker(
          { mode: "WARSHIP_BOAT_TRAIL", cosmeticUnitType: UT_WARSHIP },
          startTime - 9600,
        ),
        ...WARSHIP_OFFSET,
        idBase: 3000,
      },
      {
        ticker: new PreviewAnimationTicker(
          // A MIRV splits over the neighbour into warheads; a bomb lands whole.
          isMirv
            ? {
                mode: "MIRV_CLUSTER",
                cosmeticUnitType: UT_MIRV,
                spiralParams: look.spiralParams ?? null,
                explosionDurationSec,
              }
            : {
                mode: "NUKE_EXPLOSION",
                cosmeticUnitType: nukeType,
                spiralParams: look.spiralParams ?? null,
                explosionDurationSec,
              },
          startTime,
        ),
        ...NUKE_OFFSET,
        idBase: 4000,
      },
    ];
  }

  sample(now: number): PreviewAnimationSnapshot {
    const merged: PreviewAnimationSnapshot = {
      units: [],
      structures: [],
      spiralRibbons: [],
      trailPoints: [],
      detonationEvents: [],
      isNewCycle: false,
    };
    for (const part of this.parts) {
      const snap = part.ticker.sample(now);
      const shift = part.dy * PREVIEW_MAP_W + part.dx;
      const move = (u: UnitState): UnitState => ({
        ...u,
        id: u.id + part.idBase,
        pos: u.pos + shift,
        lastPos: u.lastPos + shift,
      });
      merged.units.push(...snap.units.map(move));
      merged.structures!.push(...(snap.structures ?? []).map(move));
      for (const pt of snap.trailPoints) {
        merged.trailPoints.push({
          ...pt,
          x: pt.x + part.dx,
          y: pt.y + part.dy,
        });
      }
      for (const evt of snap.detonationEvents) {
        merged.detonationEvents.push({
          ...evt,
          x: evt.x + part.dx,
          y: evt.y + part.dy,
        });
      }
      for (const ribbon of snap.spiralRibbons) {
        // samples are [cx, cy, px, py, d] per point: shift the centre line.
        const samples = ribbon.samples.slice();
        for (let i = 0; i < ribbon.sampleCount; i++) {
          samples[i * SAMPLE_FLOATS] += part.dx;
          samples[i * SAMPLE_FLOATS + 1] += part.dy;
        }
        merged.spiralRibbons.push({
          ...ribbon,
          id: ribbon.id + part.idBase,
          samples,
        });
      }
      // Only the nuke's cycle restarts the explosion FX.
      if (part.idBase === 4000 && snap.isNewCycle) merged.isNewCycle = true;
    }
    return merged;
  }
}

// ---- Name plates, placed and sized as in a match ------------------------
//
// The engine places a name with placeName (engine/game/NameBoxCalculator.ts):
// the centre of the largest rectangle inside the player's land (counting
// shore and shallow water), raised by a third of the font size, which comes
// from the rectangle and the name's length. The name pass then turns that
// size into world units (name.vert.glsl). The client can't import the
// engine, so the same steps are written out here.

/** The name pass's scale tuning, read from render-settings.json. */
export const NAME_SCALE_FACTOR = renderSettings.name.nameScaleFactor;
export const NAME_SCALE_CAP = renderSettings.name.nameScaleCap;
/** The name atlas (msdf-atlas.json): glyph size and baseline, in its units. */
export const NAME_ATLAS_SIZE = 48;
export const NAME_ATLAS_BASE = 36;

export interface LookNamePlacement {
  /** Where the name line's middle sits, in map tiles. */
  x: number;
  y: number;
  /** The engine's font size for the name. */
  size: number;
  /** The name's line height in map tiles, as the name pass draws it. */
  lineHeight: number;
}

/** The name pass's line height (map tiles) for an engine font size. */
export function nameLineHeight(size: number): number {
  const baseSize = Math.max(1, Math.floor(size));
  const nameSize = Math.max(4, Math.floor(baseSize * NAME_SCALE_FACTOR));
  const nameScale = Math.min(baseSize * 0.25, NAME_SCALE_CAP);
  return NAME_ATLAS_BASE * ((nameSize * nameScale) / NAME_ATLAS_SIZE);
}

/** Like getScalingFactor: coarser grids for bigger territories. */
function nameGridStep(width: number, height: number): number {
  const size = Math.min(width, height);
  if (size < 25) return 1;
  if (size < 50) return 2;
  if (size < 100) return 4;
  if (size < 250) return 8;
  if (size < 500) return 16;
  return 32;
}

/** Largest all-ones rectangle in a cols×rows grid (row-by-row histograms). */
function largestRectangle(
  grid: Uint8Array,
  cols: number,
  rows: number,
): { x: number; y: number; width: number; height: number } {
  const heights = new Int32Array(cols);
  const stack = new Int32Array(cols + 1);
  let best = { x: 0, y: 0, width: 0, height: 0 };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      heights[c] = grid[r * cols + c] ? heights[c] + 1 : 0;
    }
    let top = 0;
    for (let i = 0; i <= cols; i++) {
      const h = i === cols ? 0 : heights[i];
      while (top > 0 && h < heights[stack[top - 1]]) {
        const height = heights[stack[--top]];
        const left = top === 0 ? 0 : stack[top - 1] + 1;
        const width = i - left;
        if (width * height > best.width * best.height) {
          best = { x: left, y: r - height + 1, width, height };
        }
      }
      stack[top++] = i;
    }
  }
  return best;
}

/** Where a player's name goes on the look scene, and how big it is. */
export function placeLookName(
  tiles: Uint16Array,
  terrainBytes: Uint8Array,
  owner: number,
  name: string,
): LookNamePlacement {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let ref = 0; ref < tiles.length; ref++) {
    if (tiles[ref] !== owner) continue;
    const x = ref % PREVIEW_MAP_W;
    const y = (ref - x) / PREVIEW_MAP_W;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  if (minX === Infinity) return { x: 0, y: 0, size: 0, lineHeight: 0 };

  const step = nameGridStep(maxX - minX, maxY - minY);
  const gx0 = Math.floor(minX / step);
  const gy0 = Math.floor(minY / step);
  const cols = Math.floor(maxX / step) - gx0 + 1;
  const rows = Math.floor(maxY / step) - gy0 + 1;
  const grid = new Uint8Array(cols * rows);
  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const x = (gx0 + gx) * step;
      const y = (gy0 + gy) * step;
      if (x >= PREVIEW_MAP_W || y >= PREVIEW_MAP_H) continue;
      const ref = y * PREVIEW_MAP_W + x;
      const t = terrainBytes[ref];
      // isNameBoxTile: the player's land, shore, or shallow open water.
      const shore = (t & 0x40) !== 0;
      const shallowOcean = (t & 0x20) !== 0 && (t & 0x1f) < 10;
      if (tiles[ref] === owner || shore || shallowOcean) {
        grid[gy * cols + gx] = 1;
      }
    }
  }
  const rect = largestRectangle(grid, cols, rows);
  const width = rect.width * step;
  const height = rect.height * step;
  // calculateFontSize
  const size = Math.min((width / name.length) * 2, height / 3);
  const cx = Math.floor(rect.x * step + width / 2 + minX);
  const cy = Math.floor(rect.y * step + height / 2 + minY) - size / 3;
  return {
    x: Math.ceil(cx),
    y: Math.ceil(cy),
    size,
    lineHeight: nameLineHeight(size),
  };
}
