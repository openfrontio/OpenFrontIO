/**
 * Which colours of an item a one-tile line is drawn in, when it has to be followed a
 * long way over the map.
 */

import type { Rgb } from "@openfront/shared/ExplosionInks";

/** The most colours in such a line. */
export const MAX_LINE_COLORS = 3;

/**
 * The numbers of the colours that stand out most from all of `grounds`, up to `most`, in
 * the order they came. Those are luminances of what the line goes over.
 */
export function clearest(
  colors: readonly Rgb[],
  grounds: readonly number[],
  most = MAX_LINE_COLORS,
): number[] {
  const contrast = colors.map((color) => {
    const own = luminance(color);
    return Math.min(...grounds.map((ground) => contrastOf(own, ground)));
  });
  return colors
    .map((_, i) => i)
    .sort((a, b) => contrast[b] - contrast[a] || a - b)
    .slice(0, most)
    .sort((a, b) => a - b);
}

/** From 1, the same, to 21, black on white (WCAG 2). */
function contrastOf(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function luminance(color: Rgb): number {
  const [r, g, b] = color.map((v) =>
    v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
