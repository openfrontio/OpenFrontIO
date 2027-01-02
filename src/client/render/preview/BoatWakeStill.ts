/**
 * The still picture of a boat wake for a Store or Inventory card: a boat on the
 * open sea. Its path and its wake are worked out as in a match, so the two can't differ.
 * Only lengths too long for the picture are shorter: see inView().
 *
 * Cards load this file on their own, once there is such a wake to show. So it imports
 * nothing that draws with the graphics card.
 */

import { isWakeStyle, WAKE_STYLES } from "@openfront/shared/EffectSettings";
import { PICTURE_SIDE } from "../../PictureShape";
import { type TrailPath, TrailPaths, WAKE_TILES } from "../frame/TrailPaths";
import { transitionWakeTurn } from "../gl/passes/fx-pass/BlastLimits";
import { WakeCells } from "../gl/passes/wake/WakeCells";
import { LINE_ALPHA, wakeLineColor } from "../gl/passes/wake/WakeLines";
import {
  COLOR_BITS,
  drawWake,
  isMovingWake,
  SOFT_BIT,
  WAKE_COLUMNS,
  WAKE_FRAMES_PER_SECOND,
  WAKE_ROWS,
  type WakeLook,
  wakeReach,
} from "../gl/passes/wake/WakePatterns";
import {
  EFFECT_ENTRY_FLOATS,
  FIRST_WAKE_STYLE_ID,
  packEffectEntry,
  type PaletteEffectAttributes,
} from "../gl/utils/EffectPalette";
import { type UnitState, UT_TRANSPORT } from "../types";

export interface BoatWakeStill {
  /** The picture's width and height, in tiles. */
  tiles: number;
  /** The tile that the middle of the boat is on. */
  boat: { x: number; y: number };
  /** What to paint, in order: an SVG path for each colour, in tiles. */
  layers: StillLayer[];
  /** The same beside the picture, where a wide card shows more. */
  sides: StillLayer[];
}

interface StillLayer {
  color: string;
  opacity: number;
  d: string;
  /**
   * For what changes colour as a whole: all the colours it goes through, from this one
   * on and then again, and how many changes a second.
   */
  fade?: { colors: string[]; frequency: number };
}

type Place = readonly [x: number, y: number];
type Rgb = readonly [r: number, g: number, b: number];

const TILES = 24;
/** How many more a wide card shows on each side. */
const BESIDE = Math.ceil(PICTURE_SIDE * TILES);
/**
 * Where the boat comes from and where it is, in tiles. Straight on, as a bend would
 * hide the shapes of some.
 */
const WAKE_ROUTE: readonly Place[] = [
  [-10, 12],
  [19, 12],
];
/** A line is thin, and its colours can be far apart: there the boat has turned back. */
const LINE_ROUTE: readonly Place[] = [
  [-BESIDE, 17],
  [19, 17],
  [19, 7],
  [5, 7],
];
/** The map it sails on has room for what reaches out of the picture. */
const MARGIN = 32;
const MAP_TILES = TILES + 2 * MARGIN;

/** The most tiles from the last colour of Gradient to its first: half a wave. */
const MOST_HALF_WAVE = 16;
/** The most tiles to the second colour of a fading line. It has 43 in the picture. */
const MOST_FADE = 36;

/** How many frames to choose from: the longest loop, six seconds. */
const FRAMES = 72;
/** From here back, in half tiles, a wake is too faint to tell its colours. */
const FAINT_COLUMN = 36;
const CELL = 0.5;

const entry = new Float32Array(EFFECT_ENTRY_FLOATS);

/** What the game is given of an item, or null if it is no wake or has no usable colour. */
function readLook(
  attributes: PaletteEffectAttributes,
): { look: WakeLook; colors: Rgb[] } | null {
  if (!isWakeStyle(attributes.type)) return null;
  packEffectEntry(attributes, entry, true);
  const alpha = (row: number) => entry[row * 4 + 3];
  const colorCount = alpha(0);
  if (colorCount < 1) return null;
  return {
    look: {
      style: WAKE_STYLES[alpha(1) - FIRST_WAKE_STYLE_ID],
      colorCount,
      settings: [alpha(2), alpha(3), alpha(4)],
    },
    colors: Array.from({ length: colorCount }, (_, i) => [
      entry[i * 4],
      entry[i * 4 + 1],
      entry[i * 4 + 2],
    ]),
  };
}

/** An item with its lengths squeezed, if it has colours that would be out of view. */
function inView(look: WakeLook): WakeLook {
  const { style, colorCount, settings } = look;
  const [length, ...others] = settings;
  let most = Infinity;
  if (style === "wakeFade") most = MOST_FADE;
  if (style === "wakeGradient")
    most = Math.floor((2 * MOST_HALF_WAVE) / colorCount);
  return length > most ? { ...look, settings: [most, ...others] } : look;
}

/** The tiles of a route, one after the other. */
function tilesOf(route: readonly Place[]): Place[] {
  let [x, y] = route[0];
  const tiles: Place[] = [[x, y]];
  for (const [toX, toY] of route.slice(1)) {
    while (x !== toX || y !== toY) {
      x += Math.sign(toX - x);
      y += Math.sign(toY - y);
      tiles.push([x, y]);
    }
  }
  return tiles;
}

/** The picture of an item, or null if it is no wake or has no usable colour. */
export function boatWakeStill(
  attributes: PaletteEffectAttributes,
): BoatWakeStill | null {
  const read = readLook(attributes);
  if (read === null) return null;
  const { colors } = read;
  const look = inView(read.look);
  const isMoving = isMovingWake(look.style);
  const route = tilesOf(isMoving ? WAKE_ROUTE : LINE_ROUTE);
  const parts = [
    new Layers(0, TILES),
    new Layers(-BESIDE, 0),
    new Layers(TILES, TILES + BESIDE),
  ];
  const add: AddBox = (...box) => {
    for (const part of parts) part.add(...box);
  };
  if (isMoving) addWake(add, route, look, colors);
  else addLine(add, route, look, colors);
  const [x, y] = route[route.length - 1];
  const [layers, ...sides] = parts.map((part) => part.list());
  return { tiles: TILES, boat: { x, y }, layers, sides: sides.flat() };
}

type AddBox = Layers["add"];

function addLine(
  add: AddBox,
  route: readonly Place[],
  look: WakeLook,
  colors: readonly Rgb[],
): void {
  route.forEach(([x, y], i) => {
    const [from, to, part] = wakeLineColor(look, route.length - 1 - i);
    const mix = (c: number) =>
      colors[from][c] + (colors[to][c] - colors[from][c]) * part;
    add(x, y, 1, 1, [mix(0), mix(1), mix(2)], LINE_ALPHA);
  });
}

function addWake(
  add: AddBox,
  route: readonly Place[],
  look: WakeLook,
  colors: readonly Rgb[],
): void {
  const cells = new WakeCells();
  // Without the room that WakePass leaves for a wake on a slant.
  cells.lay(sail(route), wakeReach(look), CELL, 0);
  const paint = (picture: Uint8Array) => {
    const painted = new Uint8Array(cells.count);
    cells.paint(picture, 0, painted, 0);
    return painted;
  };
  const change = changeOf(look);
  const shown = paint(change?.now ?? mostColorful(look));
  const later = change && paint(change.next);
  const isChanging = (i: number) => later !== null && later[i] !== shown[i];
  const fade = change?.turn.map((color) => toHex(colors[color]));
  const { places } = cells;
  // They are in rows from left to right, so neighbours that look alike are one piece.
  for (let i = 0, end = 0; i < cells.count; i = end) {
    const strength = strengthAt(places[i * 3 + 2], shown[i]);
    for (end = i + 1; end < cells.count; end++) {
      if (
        places[end * 3 + 1] !== places[i * 3 + 1] ||
        places[end * 3] !== places[i * 3] + (end - i) * CELL ||
        shown[end] !== shown[i] ||
        strengthAt(places[end * 3 + 2], shown[end]) !== strength ||
        isChanging(end) !== isChanging(i)
      )
        break;
    }
    if (shown[i] === 0 || strength === 0) continue;
    add(
      places[i * 3] - CELL / 2 - MARGIN,
      places[i * 3 + 1] - CELL / 2 - MARGIN,
      (end - i) * CELL,
      CELL,
      colors[(shown[i] & COLOR_BITS) - 1],
      strength,
      isChanging(i)
        ? { colors: fade!, frequency: look.settings[0] }
        : undefined,
    );
  }
}

/**
 * For a wake that changes colour as a whole: the moment with the most of its colours,
 * the next one, and the colours it goes through from there on. Null for any other, and
 * for one that stays as it is.
 *
 * With six colours or more a match draws the third faintly. The card only changes the
 * colour, so there it is as strong as the others.
 */
function changeOf(
  look: WakeLook,
): { now: Uint8Array; next: Uint8Array; turn: number[] } | null {
  const [frequency] = look.settings;
  if (look.style !== "wakeTransition" || look.colorCount < 2 || frequency === 0)
    return null;
  const turn = transitionWakeTurn(look.colorCount);
  const pictureAfter = (changes: number) => {
    const picture = new Uint8Array(WAKE_COLUMNS * WAKE_ROWS);
    drawWake(
      look,
      Math.ceil((changes * WAKE_FRAMES_PER_SECOND) / frequency),
      picture,
    );
    return picture;
  };
  const pictures = turn.map((_, i) => pictureAfter(i));
  const counts = pictures.map(
    (cells) => new Set(cells.map((cell) => cell & COLOR_BITS)).size,
  );
  const best = counts.indexOf(Math.max(...counts));
  return {
    now: pictures[best],
    next: pictures[(best + 1) % turn.length],
    turn: [...turn.slice(best), ...turn.slice(0, best)],
  };
}

/** How strong a cell is: wake.frag.glsl does the same sum. */
function strengthAt(made: number, cell: number): number {
  const faded = (41 - Math.floor(made * 2 + 0.5)) / 21;
  return Math.min(1, Math.max(0, faded)) * (cell >= SOFT_BIT ? 0.42 : 0.96);
}

/** The path of a boat along a route, as the game follows it from tick to tick. */
function sail(route: readonly Place[]): TrailPath<true> {
  const paths = new TrailPaths<true>(MAP_TILES, "boat", WAKE_TILES);
  paths.setLook(1, true);
  route.forEach(([x, y], tick) => {
    const pos = (y + MARGIN) * MAP_TILES + x + MARGIN;
    const unit = { id: 1, unitType: UT_TRANSPORT, ownerID: 1, pos };
    paths.update(new Map([[1, unit as UnitState]]), [1], tick);
  });
  return paths.get(1)!;
}

/** The first frame that shows as many of the item's colours clearly as any. */
function mostColorful(look: WakeLook): Uint8Array {
  let best = new Uint8Array(WAKE_COLUMNS * WAKE_ROWS);
  let most = 0;
  for (let frame = 0; frame < FRAMES && most < look.colorCount; frame++) {
    const picture = new Uint8Array(WAKE_COLUMNS * WAKE_ROWS);
    drawWake(look, frame, picture);
    const colors = new Set<number>();
    picture.forEach((cell, i) => {
      if (cell !== 0 && i % WAKE_COLUMNS < FAINT_COLUMN)
        colors.add(cell & COLOR_BITS);
    });
    if (colors.size <= most) continue;
    most = colors.size;
    best = picture;
  }
  return best;
}

const toHex = (color: Rgb): string =>
  `#${color
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;

/**
 * Flat boxes put together by colour: what is in the picture's height, and in its columns
 * from `from` up to `to`.
 */
class Layers {
  private readonly byLook = new Map<string, StillLayer>();

  constructor(
    private readonly from: number,
    private readonly to: number,
  ) {}

  add(
    left: number,
    top: number,
    width: number,
    height: number,
    rgb: Rgb,
    opacity: number,
    fade?: StillLayer["fade"],
  ): void {
    const x = Math.max(this.from, left);
    const y = Math.max(0, top);
    const right = Math.min(this.to, left + width);
    const bottom = Math.min(TILES, top + height);
    if (x >= right || y >= bottom) return;
    const color = toHex(rgb);
    const key = `${color} ${opacity.toFixed(3)} ${fade !== undefined}`;
    let layer = this.byLook.get(key);
    if (!layer) {
      layer = { color, opacity: Number(opacity.toFixed(3)), d: "" };
      if (fade) layer.fade = fade;
      this.byLook.set(key, layer);
    }
    layer.d += `M${x} ${y}h${right - x}v${bottom - y}h${x - right}z`;
  }

  list(): StillLayer[] {
    return [...this.byLook.values()];
  }
}
