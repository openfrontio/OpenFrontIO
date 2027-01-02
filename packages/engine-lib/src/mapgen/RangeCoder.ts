// Adaptive binary range coder, as in LZMA. Integers only: every client
// has to decode the same map.

/**
 * Encoder and decoder share this, so a format is one function that runs both
 * ways. The decoder ignores `bit` and returns the real one.
 */
export interface BitCoder {
  code(contexts: Contexts, context: number, bit: number): number;
}

// Out of 65536. Never 0 or 1, or the other bit couldn't be coded at all.
const MIN_PROBABILITY = 16;
const MAX_PROBABILITY = 65536 - MIN_PROBABILITY;

// Out of 32768, by how many bits the context has seen: learn fast, then settle.
const RATES = Int32Array.from({ length: 61 }, (_, n) =>
  Math.floor(32768 / (n + 1.6)),
);

export class Contexts {
  readonly probabilities: Uint16Array; // that the next bit is 1
  private readonly seen: Uint8Array;

  constructor(size: number) {
    this.probabilities = new Uint16Array(size).fill(32768);
    this.seen = new Uint8Array(size);
  }

  update(context: number, bit: number): void {
    const seen = this.seen[context];
    if (seen < RATES.length - 1) this.seen[context] = seen + 1;

    const probability = this.probabilities[context];
    const target = bit === 1 ? 65535 : 0;
    const step = ((target - probability) * RATES[seen]) >> 15;
    this.probabilities[context] = Math.min(
      Math.max(probability + step, MIN_PROBABILITY),
      MAX_PROBABILITY,
    );
  }
}

const MIN_RANGE = 1 << 24;

function split(range: number, probability: number): number {
  return (range >>> 15) * (probability >>> 1);
}

export class RangeEncoder implements BitCoder {
  private low = 0;
  private range = 0xffffffff;
  // The last byte and any 0xffs after it: a carry can still change them.
  private held = 0;
  private heldCount = 1;
  private readonly bytes: number[] = [];

  code(contexts: Contexts, context: number, bit: number): number {
    const bound = split(this.range, contexts.probabilities[context]);
    if (bit === 1) {
      this.range = bound;
    } else {
      this.low += bound;
      this.range -= bound;
    }
    contexts.update(context, bit);
    while (this.range < MIN_RANGE) {
      this.range *= 256;
      this.shift();
    }
    return bit;
  }

  finish(): Uint8Array {
    // The held byte and the four of `low`.
    for (let i = 0; i < 5; i++) this.shift();
    return Uint8Array.from(this.bytes);
  }

  private shift(): void {
    const carry = this.low > 0xffffffff ? 1 : 0;
    const canStillCarry = carry === 0 && this.low >= 0xff000000;
    if (!canStillCarry) {
      for (; this.heldCount > 0; this.heldCount--) {
        this.bytes.push((this.held + carry) & 0xff);
        this.held = 0xff;
      }
      this.held = (this.low >>> 24) & 0xff;
    }
    this.heldCount++;
    this.low = (this.low & 0xffffff) * 256;
  }
}

export class RangeDecoder implements BitCoder {
  private value = 0;
  private range = 0xffffffff;
  private position = 0;

  constructor(private readonly bytes: Uint8Array) {
    for (let i = 0; i < 5; i++) this.shift();
  }

  code(contexts: Contexts, context: number): number {
    const bound = split(this.range, contexts.probabilities[context]);
    let bit: number;
    if (this.value < bound) {
      this.range = bound;
      bit = 1;
    } else {
      this.value -= bound;
      this.range -= bound;
      bit = 0;
    }
    contexts.update(context, bit);
    while (this.range < MIN_RANGE) {
      this.range *= 256;
      this.shift();
    }
    return bit;
  }

  // A damaged file would otherwise load as a slightly different map.
  finish(): void {
    if (this.position !== this.bytes.length || this.value !== 0) {
      throw new Error("range-coded data is corrupt");
    }
  }

  private shift(): void {
    // Past the end the file is truncated, and finish() throws.
    const byte =
      this.position < this.bytes.length ? this.bytes[this.position] : 0;
    this.position++;
    this.value = ((this.value << 8) | byte) >>> 0;
  }
}
