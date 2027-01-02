import { deriveTerrain } from "./DeriveTerrain";
import { deriveSmallerSizes } from "./GenerateMap";
import { packSmooth, SMOOTH_BLOCK_SIZE, unpackSmooth } from "./SmoothTerrain";
import { KIND, KIND_WATER, LAND_BIT, MAGNITUDE_MASK } from "./TerrainBytes";

/**
 * An .omap file holds only the authored terrain; shoreline, ocean, depth and
 * the smaller sizes are derived on load.
 *
 * - "smooth" is what games play on: exact terrain types, smoothed elevation.
 * - "lossless" keeps the elevation too. Only games saved before maps were
 *   smooth load it.
 *
 * A shipped file has to decode to the same bytes forever, because a save only
 * loads on the terrain it was made on. To change the result, bump VERSION and
 * keep reading the old one.
 *
 * The payload is deflated by the host (shared/OmapFile): the engine packages
 * have no compression API.
 */
export type OmapMode = "smooth" | "lossless";

// Magic u32, version u8, block size u8, 2 unused, width u32, height u32.
export const OMAP_HEADER_SIZE = 16;
const MAGIC = 0x50414d4f; // "OMAP"
const VERSION = 1;
const LOSSLESS = 0; // as the block size

/** The terrain bytes of a map at full, 1/4 and 1/16 size. */
export interface OmapLevels {
  map: Uint8Array;
  map4x: Uint8Array;
  map16x: Uint8Array;
}

/** The payload is not compressed yet. */
export function packOmap(
  terrain: Uint8Array,
  width: number,
  height: number,
  mode: OmapMode,
): { header: Uint8Array; payload: Uint8Array } {
  if (terrain.length !== width * height) {
    throw new Error(
      `${terrain.length} tiles of terrain for a ${width}x${height} map`,
    );
  }
  return mode === "smooth"
    ? {
        header: writeHeader(width, height, SMOOTH_BLOCK_SIZE),
        payload: packSmooth(terrain, width, height),
      }
    : {
        header: writeHeader(width, height, LOSSLESS),
        payload: packLossless(terrain),
      };
}

/** `payload` is the inflated rest of the file. */
export function unpackOmap(file: Uint8Array, payload: Uint8Array): OmapLevels {
  const { width, height, blockSize } = readHeader(file);
  const map =
    blockSize === LOSSLESS
      ? unpackLossless(payload, width, height)
      : unpackSmooth(payload, width, height);
  deriveTerrain(map, width, height);
  const { terrain4x, terrain16x } = deriveSmallerSizes(map, width, height, {
    removeSmall: true,
  });
  return { map, map4x: terrain4x, map16x: terrain16x };
}

function writeHeader(
  width: number,
  height: number,
  blockSize: number,
): Uint8Array {
  const view = new DataView(new ArrayBuffer(OMAP_HEADER_SIZE));
  view.setUint32(0, MAGIC, true);
  view.setUint8(4, VERSION);
  view.setUint8(5, blockSize);
  view.setUint32(8, width, true);
  view.setUint32(12, height, true);
  return new Uint8Array(view.buffer);
}

function readHeader(file: Uint8Array): {
  width: number;
  height: number;
  blockSize: number;
} {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.length < OMAP_HEADER_SIZE || view.getUint32(0, true) !== MAGIC) {
    throw new Error("not an .omap file");
  }
  const version = view.getUint8(4);
  if (version !== VERSION) {
    throw new Error(`unsupported .omap version ${version}`);
  }
  const blockSize = view.getUint8(5);
  if (blockSize !== LOSSLESS && blockSize !== SMOOTH_BLOCK_SIZE) {
    throw new Error(`unsupported .omap block size ${blockSize}`);
  }
  return {
    width: view.getUint32(8, true),
    height: view.getUint32(12, true),
    blockSize,
  };
}

// 0 is water, land is its magnitude + 1.
function packLossless(terrain: Uint8Array): Uint8Array {
  return terrain.map((b) =>
    KIND[b] === KIND_WATER ? 0 : (b & MAGNITUDE_MASK) + 1,
  );
}

function unpackLossless(
  payload: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  if (payload.length !== width * height) {
    throw new Error(
      `.omap payload is ${payload.length} bytes, expected ${width * height}`,
    );
  }
  return payload.map((v) => (v === 0 ? 0 : LAND_BIT | (v - 1)));
}
