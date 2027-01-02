import {
  type BitCoder,
  Contexts,
  RangeDecoder,
  RangeEncoder,
} from "./RangeCoder";
import {
  IMPASSABLE_MAGNITUDE,
  KIND,
  KIND_WATER,
  LAND_BIT,
  MAGNITUDE_MASK,
} from "./TerrainBytes";

// The smooth .omap payload: every tile's exact terrain type plus one mean
// elevation per 8x8 block, interpolated on load. Range-coded, because deflate
// alone makes the types 2-3x the size.

export const SMOOTH_BLOCK_SIZE = 8;
const BLOCK = SMOOTH_BLOCK_SIZE;
const HALF_BLOCK = BLOCK / 2;
const CENTRE_DISTANCE = 2 * BLOCK; // in half tiles, see fillQuarter

// Water, plains, highland, mountain, impassable. Same as GameMapImpl.terrainType.
const WATER = 0;
const IMPASSABLE = 4;
const MIN_ELEVATION = [0, 0, 10, 20, IMPASSABLE_MAGNITUDE];
const MAX_ELEVATION = [0, 9, 19, 30, IMPASSABLE_MAGNITUDE];
const TYPES = MIN_ELEVATION.length;
const MIXED = TYPES; // a block with more than one type
const BLOCK_TYPES = TYPES + 1;

const NO_MEAN = -1; // no passable land in the block

/** Has a border, so reading a neighbour needs no edge checks. */
class BorderedGrid {
  readonly stride: number;
  readonly cells: Int8Array;

  constructor(
    width: number,
    height: number,
    private readonly border: number,
    empty = 0,
  ) {
    this.stride = width + 2 * border;
    this.cells = new Int8Array(this.stride * (height + 2 * border)).fill(empty);
  }

  index(x: number, y: number): number {
    return (y + this.border) * this.stride + x + this.border;
  }
}

interface SmoothMap {
  width: number;
  height: number;
  types: BorderedGrid;
  blocksWide: number;
  blocksHigh: number;
  blockTypes: BorderedGrid;
  means: BorderedGrid;
}

function emptyMap(width: number, height: number): SmoothMap {
  const blocksWide = Math.ceil(width / BLOCK);
  const blocksHigh = Math.ceil(height / BLOCK);
  return {
    width,
    height,
    types: new BorderedGrid(width, height, 2), // codeRowOfTypes looks 2 away
    blocksWide,
    blocksHigh,
    blockTypes: new BorderedGrid(blocksWide, blocksHigh, 1),
    means: new BorderedGrid(blocksWide, blocksHigh, 1, NO_MEAN),
  };
}

export function packSmooth(
  terrain: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const map = emptyMap(width, height);
  for (let by = 0; by < map.blocksHigh; by++) {
    for (let bx = 0; bx < map.blocksWide; bx++) {
      summarizeBlock(map, terrain, bx, by);
    }
  }
  const encoder = new RangeEncoder();
  codeMap(encoder, map);
  return encoder.finish();
}

export function unpackSmooth(
  payload: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const map = emptyMap(width, height);
  const decoder = new RangeDecoder(payload);
  codeMap(decoder, map);
  decoder.finish();

  const terrain = new Uint8Array(width * height);
  for (let by = 0; by < map.blocksHigh; by++) {
    for (let bx = 0; bx < map.blocksWide; bx++) {
      const type = map.blockTypes.cells[map.blockTypes.index(bx, by)];
      if (type === WATER) continue;
      const x = bx * BLOCK;
      const y = by * BLOCK;
      fillQuarter(map, terrain, x, y);
      fillQuarter(map, terrain, x + HALF_BLOCK, y);
      fillQuarter(map, terrain, x, y + HALF_BLOCK);
      fillQuarter(map, terrain, x + HALF_BLOCK, y + HALF_BLOCK);
    }
  }
  return terrain;
}

function summarizeBlock(
  { width, height, types, blockTypes, means }: SmoothMap,
  terrain: Uint8Array,
  bx: number,
  by: number,
): void {
  const startX = bx * BLOCK;
  const startY = by * BLOCK;
  const endX = Math.min(startX + BLOCK, width);
  const endY = Math.min(startY + BLOCK, height);
  let blockType = typeOf(terrain[startY * width + startX]);
  let elevationSum = 0;
  let passable = 0;
  for (let y = startY; y < endY; y++) {
    for (let x = startX; x < endX; x++) {
      const b = terrain[y * width + x];
      const type = typeOf(b);
      types.cells[types.index(x, y)] = type;
      if (type !== blockType) blockType = MIXED;
      if (isPassableLand(type)) {
        elevationSum += b & MAGNITUDE_MASK;
        passable++;
      }
    }
  }
  blockTypes.cells[blockTypes.index(bx, by)] = blockType;
  if (passable > 0) {
    means.cells[means.index(bx, by)] = Math.round(elevationSum / passable);
  }
}

function typeOf(terrainByte: number): number {
  if (KIND[terrainByte] === KIND_WATER) return WATER;
  const elevation = terrainByte & MAGNITUDE_MASK;
  let type = IMPASSABLE;
  while (elevation < MIN_ELEVATION[type]) type--;
  return type;
}

function isPassableLand(type: number): boolean {
  return type !== WATER && type !== IMPASSABLE;
}

/**
 * Bilinear between block centres. Goes by quarters because all tiles of one
 * sit between the same four centres, and counts in half tiles to stay on
 * whole numbers.
 */
function fillQuarter(
  { width, height, types, means }: SmoothMap,
  terrain: Uint8Array,
  startX: number,
  startY: number,
): void {
  const own =
    means.cells[
      means.index(Math.floor(startX / BLOCK), Math.floor(startY / BLOCK))
    ];
  const topLeftBlock = means.index(
    Math.floor((startX - HALF_BLOCK) / BLOCK),
    Math.floor((startY - HALF_BLOCK) / BLOCK),
  );
  const topLeft = meanOr(means, topLeftBlock, own);
  const topRight = meanOr(means, topLeftBlock + 1, own);
  const bottomLeft = meanOr(means, topLeftBlock + means.stride, own);
  const bottomRight = meanOr(means, topLeftBlock + means.stride + 1, own);

  const firstFromLeft = startX % BLOCK === 0 ? BLOCK + 1 : 1;
  const firstFromTop = startY % BLOCK === 0 ? BLOCK + 1 : 1;
  const w = Math.min(HALF_BLOCK, width - startX);
  const h = Math.min(HALF_BLOCK, height - startY);
  for (let y = 0; y < h; y++) {
    const fromTop = firstFromTop + 2 * y;
    const left = topLeft * (CENTRE_DISTANCE - fromTop) + bottomLeft * fromTop;
    const right =
      topRight * (CENTRE_DISTANCE - fromTop) + bottomRight * fromTop;
    const row = (startY + y) * width + startX;
    const typeRow = types.index(startX, startY + y);
    for (let x = 0; x < w; x++) {
      const type = types.cells[typeRow + x];
      if (type === WATER) continue;
      const fromLeft = firstFromLeft + 2 * x;
      const weighted = left * (CENTRE_DISTANCE - fromLeft) + right * fromLeft;
      const elevation = Math.round(
        weighted / (CENTRE_DISTANCE * CENTRE_DISTANCE),
      );
      terrain[row + x] =
        LAND_BIT |
        Math.min(Math.max(elevation, MIN_ELEVATION[type]), MAX_ELEVATION[type]);
    }
  }
}

// Counting a block without a mean as 0 would pull every coast down.
function meanOr({ cells }: BorderedGrid, block: number, own: number): number {
  return cells[block] === NO_MEAN ? own : cells[block];
}

// Everything below runs both ways: encoding reads the map, decoding fills an
// empty one. A context can only use what was coded before it.

function codeMap(coder: BitCoder, map: SmoothMap): void {
  const blockContexts = new Contexts(BLOCK_CONTEXTS);
  const tileContexts = new Contexts(TILE_CONTEXTS);
  for (let by = 0; by < map.blocksHigh; by++) {
    codeBlockTypes(coder, blockContexts, map, by);
    codeMixedBlocks(coder, tileContexts, map, by);
  }
  codeMeans(coder, map);
}

const TYPE_BITS = TYPES - 1; // at most, in codeType

// Guesses west, then north, then the rest. West is nearly always right, and a
// predictable bit is almost free.
function codeType(
  coder: BitCoder,
  contexts: Contexts,
  context: number,
  type: number,
  west: number,
  north: number,
): number {
  let guess = west;
  let ruledOut = 0;
  for (let i = 0; i < TYPE_BITS; i++) {
    const isRight = coder.code(contexts, context + i, type === guess ? 1 : 0);
    if (isRight === 1) return guess;
    ruledOut |= 1 << guess;
    guess = north;
    for (let next = 0; (ruledOut & (1 << guess)) !== 0; next++) guess = next;
  }
  return guess; // the only one left
}

// The four neighbours, then one bit for MIXED and the ones of codeType.
const BLOCK_CONTEXTS =
  BLOCK_TYPES * BLOCK_TYPES * BLOCK_TYPES * BLOCK_TYPES * (1 + TYPE_BITS);

function codeBlockTypes(
  coder: BitCoder,
  contexts: Contexts,
  { width, height, types, blocksWide, blockTypes }: SmoothMap,
  by: number,
): void {
  const { cells: blocks, stride } = blockTypes;
  const startY = by * BLOCK;
  const h = Math.min(BLOCK, height - startY);
  for (let bx = 0; bx < blocksWide; bx++) {
    const block = blockTypes.index(bx, by);
    const west = blocks[block - 1];
    let around = west;
    around = around * BLOCK_TYPES + blocks[block - stride];
    around = around * BLOCK_TYPES + blocks[block - stride + 1];
    around = around * BLOCK_TYPES + blocks[block - stride - 1];
    const context = around * (1 + TYPE_BITS);

    const isMixed = blocks[block] === MIXED ? 1 : 0;
    if (coder.code(contexts, context, isMixed) === 1) {
      blocks[block] = MIXED;
      continue;
    }
    const startX = bx * BLOCK;
    const firstTile = types.index(startX, startY);
    const north = firstTile - types.stride;
    const type = codeType(
      coder,
      contexts,
      context + 1,
      blocks[block],
      // The tiles of a MIXED block aren't coded yet.
      west === MIXED ? types.cells[north - 1] : west,
      types.cells[north],
    );
    blocks[block] = type;
    if (type === WATER) continue; // already 0
    const w = Math.min(BLOCK, width - startX);
    for (let y = 0; y < h; y++) {
      const row = firstTile + y * types.stride;
      for (let t = row; t < row + w; t++) types.cells[t] = type;
    }
  }
}

// Tile row by tile row, not block by block, so the tiles to the west are known
// across block edges.
function codeMixedBlocks(
  coder: BitCoder,
  contexts: Contexts,
  { width, height, types, blocksWide, blockTypes }: SmoothMap,
  by: number,
): void {
  const endY = Math.min((by + 1) * BLOCK, height);
  for (let y = by * BLOCK; y < endY; y++) {
    for (let bx = 0; bx < blocksWide; bx++) {
      if (blockTypes.cells[blockTypes.index(bx, by)] !== MIXED) continue;
      const startX = bx * BLOCK;
      const start = types.index(startX, y);
      const end = start + Math.min(BLOCK, width - startX);
      codeRowOfTypes(coder, contexts, types, start, end);
    }
  }
}

// The context is eight tiles, as base-5 digits: two to the left, five above
// and one above those.
const TWO_TILES = TYPES * TYPES;
const FOUR_TILES = TWO_TILES * TWO_TILES;
const TILE_CONTEXTS = FOUR_TILES * FOUR_TILES * TYPE_BITS;

function codeRowOfTypes(
  coder: BitCoder,
  contexts: Contexts,
  { cells: types, stride }: BorderedGrid,
  start: number,
  end: number,
): void {
  let left = types[start - 2] * TYPES + types[start - 1];
  let above = 0;
  for (let t = start - stride - 2; t < start - stride + 2; t++) {
    above = above * TYPES + types[t];
  }
  for (let t = start; t < end; t++) {
    above = (above % FOUR_TILES) * TYPES + types[t - stride + 2];
    const around = (above * TWO_TILES + left) * TYPES + types[t - 2 * stride];
    const type = codeType(
      coder,
      contexts,
      around * TYPE_BITS,
      types[t],
      types[t - 1],
      types[t - stride],
    );
    types[t] = type;
    left = (left % TYPES) * TYPES + type;
  }
}

// Real files need 60 at most; this stops a corrupt one from running on.
const MAX_UNARY = 63;
const MAX_ACTIVITY = 7;

// Codes how far each mean is off its prediction. The context is how far off
// the neighbours were: rough terrain tends to stay rough.
function codeMeans(coder: BitCoder, map: SmoothMap): void {
  const { blocksWide, blocksHigh, means } = map;
  const contexts = new Contexts((MAX_ACTIVITY + 1) * (MAX_UNARY + 1));
  // The means, with the prediction filled in where there is none.
  const known = new BorderedGrid(blocksWide, blocksHigh, 1);
  const misses = new BorderedGrid(blocksWide, blocksHigh, 1);
  for (let by = 0; by < blocksHigh; by++) {
    for (let bx = 0; bx < blocksWide; bx++) {
      const block = means.index(bx, by);
      const predicted = predictMean(known, block);
      known.cells[block] = predicted;
      if (!hasPassableLand(map, bx, by)) continue;

      const activity =
        misses.cells[block - 1] + misses.cells[block - misses.stride];
      const difference = codeDifference(
        coder,
        contexts,
        Math.min(activity, MAX_ACTIVITY) * (MAX_UNARY + 1),
        means.cells[block] - predicted,
      );
      misses.cells[block] = Math.abs(difference);
      known.cells[block] = predicted + difference;
      means.cells[block] = predicted + difference;
    }
  }
}

function hasPassableLand(
  { width, height, types, blockTypes }: SmoothMap,
  bx: number,
  by: number,
): boolean {
  const blockType = blockTypes.cells[blockTypes.index(bx, by)];
  if (blockType !== MIXED) return isPassableLand(blockType);
  const endX = Math.min((bx + 1) * BLOCK, width);
  const endY = Math.min((by + 1) * BLOCK, height);
  for (let y = by * BLOCK; y < endY; y++) {
    for (let x = bx * BLOCK; x < endX; x++) {
      if (isPassableLand(types.cells[types.index(x, y)])) return true;
    }
  }
  return false;
}

// The median edge detector from lossless JPEG.
function predictMean({ cells, stride }: BorderedGrid, block: number): number {
  const west = cells[block - 1];
  const north = cells[block - stride];
  const northWest = cells[block - stride - 1];
  const min = Math.min(west, north);
  const max = Math.max(west, north);
  if (northWest >= max) return min;
  if (northWest <= min) return max;
  return west + north - northWest;
}

// Unary, zigzagged: 0, -1, 1, -2, 2...
function codeDifference(
  coder: BitCoder,
  contexts: Contexts,
  context: number,
  difference: number,
): number {
  const target = difference >= 0 ? 2 * difference : -2 * difference - 1;
  let zigzag = 0;
  while (
    zigzag < MAX_UNARY &&
    coder.code(contexts, context + zigzag, zigzag < target ? 1 : 0) === 1
  ) {
    zigzag++;
  }
  return zigzag % 2 === 0 ? zigzag / 2 : -(zigzag + 1) / 2;
}
