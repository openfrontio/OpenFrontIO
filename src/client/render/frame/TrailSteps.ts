/**
 * TrailSteps: for each tile with the line of a new nuke trail or of a boat with a wake,
 * which path the line belongs to and how far along it the tile is. Bands and the fades
 * follow from that.
 *
 * Only such tiles are kept, and they are sent to the graphics chip one by one, also the
 * thousands of a MIRV (TrailStepPages): a picture of the whole map would be far bigger than
 * the lines on it.
 */

const MAX_DISTANCE = 0xffff;

export class TrailSteps {
  /** The slot in the upper sixteen bits and the distance in the lower ones. */
  private readonly tiles = new Map<number, number>();
  private readonly changedRefs: number[] = [];

  /** The tiles that changed in this tick. One may be there twice. */
  get changed(): readonly number[] {
    return this.changedRefs;
  }

  /** The tiles that have such a line. */
  refs(): Iterable<number> {
    return this.tiles.keys();
  }

  /** The slot of the path (see TrailPath) that the line on a tile belongs to, or 0. */
  slotAt(ref: number): number {
    return (this.tiles.get(ref) ?? 0) >>> 16;
  }

  /** How far a tile is from where its path starts, in tiles. */
  distanceAt(ref: number): number {
    return (this.tiles.get(ref) ?? 0) & MAX_DISTANCE;
  }

  /** Set a tile, or clear it with slot 0. Returns whether that changed anything. */
  set(ref: number, slot: number, distance: number): boolean {
    const value =
      slot === 0 ? 0 : (slot << 16) | Math.min(MAX_DISTANCE, distance);
    if ((this.tiles.get(ref) ?? 0) === value) return false;
    if (value === 0) this.tiles.delete(ref);
    else this.tiles.set(ref, value);
    this.changedRefs.push(ref);
    return true;
  }

  /** The changes were sent on. */
  clearChanged(): void {
    this.changedRefs.length = 0;
  }

  clear(): void {
    this.tiles.clear();
    this.changedRefs.length = 0;
  }
}
