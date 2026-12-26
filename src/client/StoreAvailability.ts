import type {
  ItemAvailability,
  SeasonBlock,
} from "@openfront/shared/CosmeticSchemas";

// When store items leave, from the catalog's availability fields
// (cosmetics.json v8): the "Leaving" foot, the Season and Last chance tabs,
// and the rule that drops an item once its window closes. Pure, and judged
// against a `now` the caller passes (serverNow()). Homepage-safe: no imports
// beyond types.

/** An ISO instant in ms, or null when absent or unreadable. */
function ms(iso: string | undefined): number | null {
  if (iso === undefined) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
}

function fields(cosmetic: unknown): ItemAvailability {
  return (cosmetic ?? {}) as ItemAvailability;
}

/** Whether an item can still be bought: its availableUntil hasn't passed. */
export function availableAt(cosmetic: unknown, now: number): boolean {
  const until = ms(fields(cosmetic).availableUntil);
  return until === null || until > now;
}

/** A season item of the season the catalog is running now. */
export function isSeasonItem(
  cosmetic: unknown,
  season: SeasonBlock | null | undefined,
): boolean {
  const item = fields(cosmetic);
  if (!season || item.availability !== "season") return false;
  const until = ms(item.availableUntil);
  return until !== null && until === ms(season.endsAt);
}

/** Whether `now` is in [from, until). */
function within(from: number | null, until: number | null, now: number) {
  return from !== null && until !== null && from <= now && now < until;
}

/**
 * When the "Leaving" foot counts down to, or null for no foot (UX§6): an
 * announced swap leaver (a `rotation` item with availableUntil), a season
 * item from the season's leavingSoonFrom, or a limited item from its own.
 */
export function leavingFootUntil(
  cosmetic: unknown,
  season: SeasonBlock | null | undefined,
  now: number,
): string | null {
  const item = fields(cosmetic);
  const until = ms(item.availableUntil);
  switch (item.availability) {
    case "rotation":
      return until !== null && until > now ? item.availableUntil! : null;
    case "season":
      return isSeasonItem(cosmetic, season) &&
        within(ms(season!.leavingSoonFrom), until, now)
        ? item.availableUntil!
        : null;
    case "limited":
      return within(ms(item.leavingSoonFrom), until, now)
        ? item.availableUntil!
        : null;
    default:
      return null;
  }
}

/**
 * When an item in its last-chance window leaves, or null when it isn't in
 * one: a season item from the season's lastChanceFrom, a limited item from
 * its own.
 */
export function lastChanceUntil(
  cosmetic: unknown,
  season: SeasonBlock | null | undefined,
  now: number,
): string | null {
  const item = fields(cosmetic);
  const until = ms(item.availableUntil);
  if (item.availability === "season") {
    return isSeasonItem(cosmetic, season) &&
      within(ms(season!.lastChanceFrom), until, now)
      ? item.availableUntil!
      : null;
  }
  if (item.availability === "limited") {
    return within(ms(item.lastChanceFrom), until, now)
      ? item.availableUntil!
      : null;
  }
  return null;
}

/** Whether the season shows its own tab at `now`: started, not yet in its last chance. */
export function seasonRunning(
  season: SeasonBlock | null | undefined,
  now: number,
): boolean {
  return (
    !!season && within(ms(season.startsAt), ms(season.lastChanceFrom), now)
  );
}

/** Whether the catalog in hand still holds a season whose end has passed. */
export function seasonEnded(
  season: SeasonBlock | null | undefined,
  now: number,
): boolean {
  const end = ms(season?.endsAt);
  return end !== null && end <= now;
}

/** The key of a season's period, for its refetch state (UX§5.1). */
export function seasonPeriodKey(season: SeasonBlock): string {
  return `season:${season.slug}:${season.endsAt}`;
}

/**
 * The instants after `now` at which an open store must redraw (`redraw`) or
 * refetch the catalog (`refetch`), from the season, the items' windows and
 * nextChangeAt. Season and item thresholds that only change what is shown
 * (leavingSoonFrom, lastChanceFrom) need only the redraw.
 */
export function catalogInstants(
  season: SeasonBlock | null | undefined,
  items: readonly unknown[],
  nextChangeAt: string | undefined,
): { redraw: number[]; refetch: number[] } {
  const redraw: (number | null)[] = [
    ms(season?.leavingSoonFrom),
    ms(season?.lastChanceFrom),
  ];
  const refetch: (number | null)[] = [ms(season?.endsAt), ms(nextChangeAt)];
  for (const cosmetic of items) {
    const item = fields(cosmetic);
    refetch.push(ms(item.availableUntil));
    redraw.push(ms(item.leavingSoonFrom), ms(item.lastChanceFrom));
  }
  const known = (list: (number | null)[]) =>
    list.filter((at): at is number => at !== null);
  return { redraw: known(redraw), refetch: known(refetch) };
}
