// The least change, in percent of the bar, that glides. The game moves the
// troop bars a little on every tick: a smaller step, a pixel or two, jumps.
export const GLIDE_MIN_PERCENT = 1;

/**
 * Whether a bar's fills glide to their new lengths (a CSS transition) or
 * jump there. Retargeted on every tick, ten times a second, a transition
 * never ends, and while one runs the browser restyles the page on every
 * frame. So only a change of at least GLIDE_MIN_PERCENT glides, such as
 * troops sent out or lost.
 *
 * While a glide runs the bar keeps its target, and the host calls settle()
 * when it ends (transitionend or transitioncancel); the bar then takes what
 * changed meanwhile. A bar that stops being drawn (hidden) is forgotten: it
 * would never end its glide, and shown again it starts where it is.
 */
export class BarGlide {
  // The lengths drawn last, in percent; null before the first.
  private shown: readonly number[] | null = null;
  private gliding = false;

  /** The lengths to draw, in percent, and whether they glide there. */
  next(lengths: readonly number[]): {
    lengths: readonly number[];
    glide: boolean;
  } {
    const shown = this.shown;
    if (shown !== null && this.gliding) return { lengths: shown, glide: true };
    const glide =
      shown !== null &&
      lengths.some(
        (length, i) => Math.abs(length - shown[i]) >= GLIDE_MIN_PERCENT,
      );
    this.shown = lengths;
    this.gliding = glide;
    return { lengths, glide };
  }

  /** The glide ended. True if the bar has to draw again to catch up. */
  settle(): boolean {
    const was = this.gliding;
    this.gliding = false;
    return was;
  }

  /** The bar is no longer drawn. */
  forget() {
    this.shown = null;
    this.gliding = false;
  }
}
