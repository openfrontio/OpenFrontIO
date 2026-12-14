/**
 * How wide the leaderboard's name column is: wide enough for a share of the
 * names in the game, between a floor and a cap. Longer names are cut with an
 * ellipsis, and show whole on hover.
 *
 * Sized from what players call themselves: 6,365 names from 150 public games
 * (December 2026), drawn at 14px medium in Segoe UI, are 69px wide at the
 * median, 104px at the 90th percentile, 117px at the 95th and 139px at the
 * 99th. Nation names (all maps) are about as long; bot (tribe) names are
 * longer, 132px at the 90th percentile.
 */
export interface NameFitRule {
  /** The share of names that show whole. */
  readonly share: number;
  /** Widths in px, whatever the names: of a name with what follows it in
   * its cell (StatsTable counts room for a mark, or a team's alive count). */
  readonly min: number;
  readonly max: number;
}

/**
 * The width, in px, of the text that `share` of the names fit in, from their
 * widths in ascending order, kept between the rule's floor and cap. Null with
 * no names yet.
 */
export function fitNames(
  ascending: readonly number[],
  rule: NameFitRule,
): number | null {
  if (ascending.length === 0) return null;
  const index = Math.min(
    ascending.length - 1,
    Math.max(0, Math.ceil(rule.share * ascending.length) - 1),
  );
  return Math.max(rule.min, Math.min(rule.max, ascending[index]));
}

// Without a canvas (jsdom), a name is taken as half an em a character, about
// the average of the names measured.
const EM_PER_CHARACTER = 0.5;

let context: OffscreenCanvasRenderingContext2D | null | undefined;

/** How wide `text` is drawn in `font` (a CSS font shorthand), in px. */
export function textWidth(text: string, font: string, sizePx: number): number {
  if (context === undefined) {
    context =
      typeof OffscreenCanvas === "undefined"
        ? null
        : new OffscreenCanvas(1, 1).getContext("2d");
  }
  if (context === null) return [...text].length * EM_PER_CHARACTER * sizePx;
  context.font = font;
  return context.measureText(text).width;
}
