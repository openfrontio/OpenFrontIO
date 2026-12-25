import type { GameMap } from "@openfront/engine-api/game/GameMap";

const INTERVAL_MS = 5000;
/** Tries per effect, so a map that is mostly water just gets fewer of them. */
const MAX_TRIES = 10;

/** Picks the random land tiles where a seasonal look's ambient effects play. */
export class AmbientFx {
  private nextMs: number | null = null;

  constructor(
    private readonly map: Pick<GameMap, "width" | "height" | "ref" | "isLand">,
    private readonly spawn: (tile: number) => void,
  ) {}

  /** Call regularly; spawns one effect whenever the interval has passed. */
  update(nowMs: number): void {
    if (this.nextMs !== null && nowMs < this.nextMs) return;
    const due = this.nextMs !== null;
    // Counted from now, so a gap in calls isn't made up for.
    this.nextMs = nowMs + INTERVAL_MS;
    if (!due) return;
    for (let i = 0; i < MAX_TRIES; i++) {
      const x = Math.floor(Math.random() * this.map.width());
      const y = Math.floor(Math.random() * this.map.height());
      const tile = this.map.ref(x, y);
      if (!this.map.isLand(tile)) continue;
      this.spawn(tile);
      return;
    }
  }
}
