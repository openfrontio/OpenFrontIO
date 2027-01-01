// Terrain four tiles at a time. World 10000 is 50M tiles and most of it is
// open water, too much to go through one at a time while a player waits.

export function fourOf(byte: number): number {
  return Math.imul(byte, 0x01010101);
}

// LAND_BIT and MAGNITUDE_MASK, but TerrainBytes imports this file.
const LAND_BITS = fourOf(0x80);
const MAGNITUDES = fourOf(0x1f);

// Empty if the bytes aren't aligned (a pooled Buffer), so check the length.
export function wordsOf(bytes: Uint8Array): Int32Array {
  return bytes.byteOffset % 4 === 0
    ? new Int32Array(bytes.buffer, bytes.byteOffset, bytes.length >> 2)
    : new Int32Array(0);
}

export function allWater(word: number): boolean {
  return (word & LAND_BITS) === 0;
}

export function allLand(word: number): boolean {
  return (word & LAND_BITS) === LAND_BITS;
}

// 31 is the only magnitude that adding 1 carries out of its 5 bits.
export function anyImpassable(word: number): boolean {
  return (((word & MAGNITUDES) + fourOf(1)) & fourOf(0x20)) !== 0;
}
