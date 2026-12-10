// The store's refetch once part of its catalog ends while it is open (UX§5.1):
// a season ending, an item's window closing, or the catalog's nextChangeAt.
// The API serves cosmetics.json from a one-minute cache, so the first answer
// may still be the old catalog; while it is, the loop tries again, a few
// times, then stops.
//
// Its state is kept per ended period (a season's slug and end, or the swap's
// weekKey), so a surface can tell "still refetching" (the placeholder) from
// "gave up" (the section error) for its own period, and a loop that finished
// for another reason never stands in for its own. Attempts are counted per
// period too: a period that joins a running loop gets its own tries, not
// what is left of the loop's.

/** A random 0–30 s before the first attempt, so open stores don't all ask at once. */
export const CATALOG_END_JITTER_MS = 30_000;
/** Between attempts while the API still serves the old catalog. */
export const CATALOG_END_RETRY_MS = 15_000;
/**
 * Between attempts when one brings back the same swap week and the same
 * nextChangeAt as before it: the API's cache still has the old catalog, so
 * asking again sooner can't help (UX§5.1, the same-period pause).
 */
export const CATALOG_END_SAME_PERIOD_MS = 60_000;
/**
 * Attempts after the first. A count, not a time: 8 x 15 s = 2 minutes past
 * the API's one-minute cache, or up to 8 minutes while the same-period pause
 * applies.
 */
export const CATALOG_END_RETRIES = 8;

/**
 * The wait before the next attempt, spread a little so open stores that
 * started together drift apart: 15 s ±20%, or the same-period pause plus up
 * to 20% (never under its 60 s).
 */
function retryDelay(samePeriod: boolean): number {
  const spread = Math.random();
  return samePeriod
    ? Math.round(CATALOG_END_SAME_PERIOD_MS * (1 + 0.2 * spread))
    : Math.round(CATALOG_END_RETRY_MS * (0.8 + 0.4 * spread));
}

export type PeriodRefetch = "none" | "running" | "finished";

export interface CatalogEndRefetchHost {
  /** Refetches the catalog (the Store's own loader). */
  load(): Promise<unknown>;
  /** Whether the catalog in hand has nothing left that has ended. */
  done(): boolean;
  /** The refetch changed what the store shows. */
  redraw(): void;
  /**
   * The swap week and nextChangeAt of the catalog in hand, or null without a
   * swap block (the 15 s retry applies then).
   */
  signature?(): string | null;
}

interface PeriodState {
  state: "running" | "finished";
  /** Attempts started since this period (re)joined. */
  attempts: number;
}

export class CatalogEndRefetch {
  private readonly periods = new Map<string, PeriodState>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  // Bumped by reset(), so an attempt in flight then is dropped.
  private generation = 0;

  constructor(private readonly host: CatalogEndRefetchHost) {}

  /** Where the refetch for this ended period stands. */
  state(period: string): PeriodRefetch {
    return this.periods.get(period)?.state ?? "none";
  }

  /** A loop is waiting or fetching. */
  get busy(): boolean {
    return this.running;
  }

  /**
   * Starts the loop for these ended periods (none for a change that ends no
   * surface). `jitter` waits 0–30 s first, for an end the store saw coming;
   * an overdue end (seen only after it passed) fetches at once. A loop
   * already running takes the periods on instead, each with its own tries.
   * A period already running keeps its count; one that finished stays
   * finished (only its Retry runs it again), though the loop still starts
   * for whatever else ended.
   */
  start(periods: readonly string[], jitter: boolean): void {
    for (const period of periods) {
      if (!this.periods.has(period)) {
        this.periods.set(period, { state: "running", attempts: 0 });
      }
    }
    if (this.running) return;
    this.running = true;
    const generation = this.generation;
    if (!jitter) {
      void this.attempt(generation, 0);
      return;
    }
    this.timer = setTimeout(
      () => {
        this.timer = null;
        void this.attempt(generation, 0);
      },
      // At least 1 ms: never a zero-delay timer.
      1 + Math.floor(Math.random() * (CATALOG_END_JITTER_MS - 1)),
    );
  }

  /** The section error's Retry: this period's loop runs again, at once. */
  retry(period: string): void {
    this.periods.delete(period);
    this.start([period], false);
  }

  /** The store closed: stop, and forget every period. */
  reset(): void {
    this.generation++;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.running = false;
    this.periods.clear();
  }

  private async attempt(generation: number, attempt: number): Promise<void> {
    // Already up to date (another load landed during the jitter): no fetch.
    if (this.host.done()) {
      this.finish();
      return;
    }
    for (const period of this.periods.values()) {
      if (period.state === "running") period.attempts++;
    }
    const before = this.host.signature?.() ?? null;
    try {
      await this.host.load();
    } catch {
      // A failed fetch counts as an attempt; the catalog in hand stays.
    }
    if (generation !== this.generation) return;
    if (this.host.done()) {
      this.finish();
      return;
    }
    // Out of tries: periods that have had all theirs give up now; one that
    // joined later keeps the loop going for the rest of its own.
    let periodsLeft = false;
    for (const period of this.periods.values()) {
      if (period.state !== "running") continue;
      if (period.attempts > CATALOG_END_RETRIES) period.state = "finished";
      else periodsLeft = true;
    }
    if (attempt < CATALOG_END_RETRIES || periodsLeft) {
      this.host.redraw();
      const unchanged =
        before !== null && before === (this.host.signature?.() ?? null);
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.attempt(generation, attempt + 1);
      }, retryDelay(unchanged));
      return;
    }
    this.finish();
  }

  /**
   * Done, or out of tries: every period this loop ran for is finished. A
   * period gone from the catalog shows its new content; one still there
   * shows the section error.
   */
  private finish(): void {
    this.running = false;
    for (const period of this.periods.values()) {
      if (period.state === "running") period.state = "finished";
    }
    this.host.redraw();
  }
}
