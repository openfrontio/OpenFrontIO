/** Share of the remaining turn made each tick. Positions are whole tiles, so
 *  the raw direction wobbles by a few degrees; this evens it out. */
const TURN_PER_TICK = 0.5;

interface Heading {
  /** Turns clockwise from straight up (1 = full circle), not wrapped. */
  from: number;
  to: number;
  tick: number;
}

/** Tracks which way units are flying, for sprites with a front and a back. */
export class UnitHeadings {
  private headings = new Map<number, Heading>();

  /** Record a unit's move this tick. Safe to call again for the same tick. */
  update(id: number, dx: number, dy: number, tick: number): void {
    const moved = dx !== 0 || dy !== 0;
    // Map y grows downwards.
    const target = Math.atan2(dx, -dy) / (2 * Math.PI);
    const heading = this.headings.get(id);
    if (heading === undefined) {
      if (moved) this.headings.set(id, { from: target, to: target, tick });
      return;
    }
    if (heading.tick === tick) return;
    heading.tick = tick;
    heading.from = heading.to;
    if (moved) {
      const turn = target - heading.to;
      heading.to += (turn - Math.round(turn)) * TURN_PER_TICK; // short way round
    }
  }

  /** Forget units that weren't updated in `tick`. */
  prune(tick: number): void {
    for (const [id, heading] of this.headings) {
      if (heading.tick !== tick) this.headings.delete(id);
    }
  }

  /** Heading as a byte (256 = full circle), `alpha` of the way through the tick. */
  byte(id: number, alpha: number): number {
    const heading = this.headings.get(id);
    if (heading === undefined) return 0;
    const turns = heading.from + (heading.to - heading.from) * alpha;
    return Math.round(turns * 256) & 255;
  }
}
