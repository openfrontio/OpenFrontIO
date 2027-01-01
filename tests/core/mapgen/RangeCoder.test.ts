import {
  BitCoder,
  Contexts,
  RangeDecoder,
  RangeEncoder,
} from "@openfront/engine-lib/mapgen/RangeCoder";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { describe, expect, test } from "vitest";

const CONTEXTS = 4;

/** Each context's bits are 1 less often than the one's before it. */
function randomBits(count: number): number[] {
  const random = new PseudoRandom(7);
  return Array.from({ length: count }, (_, i) =>
    random.nextInt(0, 100) < [97, 50, 10, 0][i % CONTEXTS] ? 1 : 0,
  );
}

function codeAll(coder: BitCoder, bits: number[]): number[] {
  const contexts = new Contexts(CONTEXTS);
  return bits.map((bit, i) => coder.code(contexts, i % CONTEXTS, bit));
}

function encode(bits: number[]): Uint8Array {
  const encoder = new RangeEncoder();
  codeAll(encoder, bits);
  return encoder.finish();
}

describe("RangeCoder", () => {
  test.each([0, 1, 1000, 200_000])("gives back %i bits", (count) => {
    const bits = randomBits(count);
    const decoder = new RangeDecoder(encode(bits));
    expect(codeAll(decoder, new Array(count).fill(0))).toEqual(bits);
    expect(() => decoder.finish()).not.toThrow();
  });

  test("predictable bits take less space", () => {
    // Their entropy is 0.41 bits each on average.
    expect(encode(randomBits(200_000)).length).toBeLessThan(
      (200_000 / 8) * 0.43,
    );
  });

  test("notices missing and extra bytes", () => {
    const bits = randomBits(1000);
    const bytes = encode(bits);
    for (const wrong of [bytes.subarray(0, -1), Uint8Array.of(...bytes, 0)]) {
      const decoder = new RangeDecoder(wrong);
      codeAll(decoder, bits);
      expect(() => decoder.finish()).toThrow(/corrupt/);
    }
  });
});
