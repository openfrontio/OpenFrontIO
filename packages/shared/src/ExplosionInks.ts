// The four colours ("inks") a new explosion style is drawn with, made from the
// one to four a cosmetic lists. Not under render/: Store cards use it too.

export type Rgb = readonly [number, number, number];

/** Default nuke-explosion color (purple) when a cosmetic has no usable color. */
export const DEFAULT_NUKE_EXPLOSION_COLOR: Rgb = [0.6, 0.1, 1];

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

/** `color` at `level` of its brightness. */
function dim(color: Rgb, level: number): Rgb {
  return [color[0] * level, color[1] * level, color[2] * level];
}

export function explosionInks(colors: readonly Rgb[]): [Rgb, Rgb, Rgb, Rgb] {
  const [a = DEFAULT_NUKE_EXPLOSION_COLOR, b, c, d] = colors;
  if (b === undefined) {
    return [mix(a, [1, 1, 1], 0.6), a, dim(a, 0.65), dim(a, 0.35)];
  }
  if (c === undefined) return [a, mix(a, b, 0.5), b, dim(b, 0.45)];
  return [a, b, c, d ?? dim(c, 0.45)];
}

/**
 * The inks `seconds` into a blast, written to `out` from `offset` as three
 * numbers each. Every ink moves `transitionSpeed` places a second along the
 * palette (backwards when negative), blending between neighbours.
 */
export function cycleInks(
  inks: readonly Rgb[],
  transitionSpeed: number,
  seconds: number,
  out: Float32Array,
  offset: number,
): void {
  const n = inks.length;
  const shift = seconds * transitionSpeed;
  for (let i = 0; i < n; i++) {
    const at = (((i + shift) % n) + n) % n;
    const from = Math.floor(at);
    const a = inks[from % n];
    const b = inks[(from + 1) % n];
    const t = at - from;
    for (let c = 0; c < 3; c++) {
      out[offset + i * 3 + c] = a[c] + (b[c] - a[c]) * t;
    }
  }
}
