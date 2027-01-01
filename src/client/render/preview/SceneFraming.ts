/**
 * Where the cosmetic-preview package's distances put the camera for the scenes that
 * have something to follow or to fit: ships, trains, rails and buildings. Each is
 * fitted to the picture's own size, so that a small one shows as much as a large one.
 */

import renderSettings from "../gl/render-settings.json";
import { UT_TRANSPORT } from "../types/UnitType";
import type { CosmeticPreviewMode } from "./PreviewAnimationTicker";
import {
  PREVIEW_CROSSING,
  PREVIEW_RAIL_STATIONS,
  PREVIEW_SCENE,
} from "./PreviewMap";

export interface PreviewView {
  x: number;
  y: number;
  /** Device pixels to a tile. */
  zoom: number;
}

interface Framing {
  /** The most it may zoom in, for a large picture. */
  most: number;
  /** The tiles to have in view: width and height round (x, y). */
  x: number;
  y: number;
  width: number;
  height: number;
}

type Framings = Readonly<Record<"close" | "normal" | "far", Framing>>;

const { bay, coast, land } = PREVIEW_SCENE;

/** The box from (left, top) to (right, bottom). */
const box = (
  most: number,
  left: number,
  right: number,
  top: number,
  bottom: number,
): Framing => ({
  most,
  x: (left + right) / 2,
  y: (top + bottom) / 2,
  width: right - left,
  height: bottom - top,
});
const round = (
  at: { x: number; y: number },
  most: number,
  width: number,
  height = width,
): Framing => ({ most, ...at, width, height });

// A ship's hull is 13 tiles across, and its patrol 48.
const SHIP: Framings = {
  close: round(bay, 17.6, 16),
  normal: round(bay, 4.4, 64),
  // With the coast to the north, where both teams have land.
  far: box(2.2, bay.x - 32, bay.x + 32, bay.y - 58, bay.y + 32),
};
/** Close up, a wake needs more room than its ship: see followPoint. */
const WAKE: Framings = { ...SHIP, close: round(bay, 17.6, 27) };

// The port is drawn round the middle of its tile. Close up it is this many tiles wide.
const { iconSize, iconGrowZoom, shapes } = renderSettings.structure;
const PORT_WIDTH = (iconSize * shapes.Port.scale) / iconGrowZoom;
const { from, to } = PREVIEW_CROSSING;
/** A boat that lands, with its whole way in view and the land of both teams. */
const CROSSING: Framings = {
  close: WAKE.close,
  normal: box(8, from.x - 12, to.x + 12, to.y - 10, from.y + 10),
  far: box(3, from.x - 28, to.x + 28, to.y - 30, from.y + 24),
};

const BUILDINGS: Framings = {
  close: round(coast, 9.6, PORT_WIDTH + 1),
  // All but the silo, which stands far to the north of the others.
  normal: box(2.4, coast.x - 68, coast.x + 72, coast.y - 65, coast.y + 13),
  // The silo too, and some of the neighbour's land in the east.
  far: box(1.6, coast.x - 74, coast.x + 90, coast.y - 110, coast.y + 13),
};
/** All of the buildings: for "normal", where the picture has room for them. */
const EVERY_BUILDING = box(
  2.4,
  coast.x - 68,
  coast.x + 72,
  coast.y - 109,
  coast.y + 12,
);

const { city, factory } = PREVIEW_RAIL_STATIONS;
const LOOP = { left: city.x - 11, right: factory.x + 11, half: 22 };
const TRAIN: Framings = {
  // The train is 17 tiles long.
  close: round(land, 20, 27),
  normal: box(
    6.5,
    LOOP.left,
    LOOP.right,
    land.y - LOOP.half,
    land.y + LOOP.half,
  ),
  // Beyond the factory, the neighbour's land.
  far: box(
    3.25,
    LOOP.left,
    LOOP.right + 13,
    land.y - LOOP.half,
    land.y + LOOP.half,
  ),
};
/** The rails stand still: their south-western corner, with a straight on each side. */
const RAILROAD: Framings = {
  ...TRAIN,
  close: round({ x: city.x + 7, y: city.y + 12 }, 20, 18, 12),
};

function framingsOf(
  mode: CosmeticPreviewMode,
  unitType: string | undefined,
  crosses = false,
): Framings | null {
  switch (mode) {
    case "WARSHIP_BOAT_TRAIL":
      if (crosses) return CROSSING;
      return unitType === UT_TRANSPORT ? WAKE : SHIP;
    case "BUILDING":
      return BUILDINGS;
    case "TRAIN":
      return TRAIN;
    case "RAILROAD":
      return RAILROAD;
    default:
      return null;
  }
}

/** The scenes that a distance fits to the picture. The others keep a fixed zoom. */
export function isFittedMode(mode: CosmeticPreviewMode): boolean {
  return framingsOf(mode, undefined) !== null;
}

/** Whether the camera moves along with the ship or the train. */
export function followsSubject(
  mode: CosmeticPreviewMode,
  level: keyof Framings,
): boolean {
  return (
    level === "close" && (mode === "WARSHIP_BOAT_TRAIL" || mode === "TRAIN")
  );
}

const fit = (f: Framing, width: number, height: number) =>
  Math.min(width / f.width, height / f.height);

/** The camera for a picture of width x height device pixels. */
export function frameScene(
  mode: CosmeticPreviewMode,
  unitType: string | undefined,
  level: keyof Framings,
  width: number,
  height: number,
  /** Whether the ship lands, instead of its patrol. */
  crosses = false,
): PreviewView | null {
  const framing = framingsOf(mode, unitType, crosses)?.[level];
  if (!framing) return null;
  const zoom = Math.min(framing.most, fit(framing, width, height));
  const hasRoomForAll =
    framing === BUILDINGS.normal && fit(EVERY_BUILDING, width, height) >= zoom;
  const { x, y } = hasRoomForAll ? EVERY_BUILDING : framing;
  return { x, y, zoom };
}
