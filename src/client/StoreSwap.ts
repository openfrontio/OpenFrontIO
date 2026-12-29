import type {
  CatalogBlock,
  Cosmetics,
} from "@openfront/shared/CosmeticSchemas";
import { isNew, type ResolvedCosmetic } from "./Cosmetics";
import { type Group, newestFirst, storeGroups } from "./FeaturedPicks";
import { storeItemKey } from "./tracking/StoreTracking";

// The weekly swap as the store shows it (cosmetics.json v8 `catalog`, UX§3,
// §5, §7): which cards are in the merged New view, which band each wears,
// which are announced leavers, and when the swap surfaces have ended. Pure:
// every judgement takes the `now` the caller passes (serverNow()).
//
// Catalog keys are store analytics keys: a skin's palette variants fold into
// `pattern:<name>` (storeItemKey), so a group matches when any variant does.
// A key that doesn't match a buyable card here is skipped.

export type SwapBand = "back" | "classic";

const LEAVING_WHY: ReadonlySet<string> = new Set(["rotating", "retired"]);
const ARRIVED_WHY: ReadonlySet<string> = new Set(["new", "back", "classic"]);
const known = new WeakMap<CatalogBlock, CatalogBlock>();

/**
 * The swap block of a catalog, or null before the seed or with it off.
 * Entries with a `why` this client doesn't know are left out.
 */
export function swapOf(cosmetics: Cosmetics | null): CatalogBlock | null {
  const swap = cosmetics?.catalog;
  if (!swap) return null;
  let kept = known.get(swap);
  if (kept === undefined) {
    kept = {
      ...swap,
      leaving: swap.leaving.filter((entry) => LEAVING_WHY.has(entry.why)),
      arrived: swap.arrived.filter((entry) => ARRIVED_WHY.has(entry.why)),
    };
    known.set(swap, kept);
  }
  return kept;
}

/** The key of the swap's period, for its refetch state (UX§5.1). */
export function swapPeriodKey(swap: CatalogBlock): string {
  return `swap:${swap.weekKey}`;
}

/** Whether the swap in hand has passed: its nextSwapAt is at or before `now`. */
export function swapEnded(swap: CatalogBlock | null, now: number): boolean {
  if (swap === null) return false;
  const at = Date.parse(swap.nextSwapAt);
  return Number.isFinite(at) && at <= now;
}

/** The first entry of `list` naming a variant of `group`, and where it is. */
function entryFor<T extends { key: string }>(
  list: readonly T[],
  group: Group,
): { entry: T; index: number } | null {
  const keys = new Set(group.map((item) => storeItemKey(item.key)));
  const index = list.findIndex((entry) => keys.has(entry.key));
  return index === -1 ? null : { entry: list[index], index };
}

/** This week's arrival entry for a card, if it is one. */
function arrivalOf(swap: CatalogBlock | null, group: Group) {
  return swap === null ? null : entryFor(swap.arrived, group);
}

/** The announced leaver entry for a card, if it is one. */
function leaverOf(swap: CatalogBlock | null, group: Group) {
  return swap === null ? null : entryFor(swap.leaving, group);
}

/** Whether a card is announced as leaving at the next swap. */
export function isAnnouncedLeaver(
  swap: CatalogBlock | null,
  group: Group,
): boolean {
  return leaverOf(swap, group) !== null;
}

/** Whether an item is a Classic item: an old item that joined the swap. */
export function isClassic(cosmetic: unknown): boolean {
  return (cosmetic as { classic?: true } | null)?.classic === true;
}

/**
 * The swap band this week's arrival entry gives a card: Classic for a
 * Classic arrival, Back for a returning one, none otherwise. The card shows
 * Classic for any `classic: true` item itself (CosmeticCard).
 */
export function swapBand(
  swap: CatalogBlock | null,
  group: Group,
): SwapBand | null {
  const why = arrivalOf(swap, group)?.entry.why;
  if (why === "classic") return "classic";
  if (why === "back") return "back";
  return null;
}

/** Whether a card shows Classic (and so never New or Back). */
function groupIsClassic(swap: CatalogBlock | null, group: Group): boolean {
  return (
    swapBand(swap, group) === "classic" ||
    group.some((resolved) => isClassic(resolved.cosmetic))
  );
}

/**
 * The merged New view's membership test (UX§3), used everywhere the view is
 * judged: new (a running newUntil), or back or Classic this week, and never
 * an announced leaver ("leaving wins").
 */
export function inNewView(
  swap: CatalogBlock | null,
  group: Group,
  now: number,
): boolean {
  if (isAnnouncedLeaver(swap, group)) return false;
  return groupNewAt(group, now) || swapBand(swap, group) !== null;
}

/** Whether any variant in a card's group is new at `now`. */
function groupNewAt(group: Group, now: number): boolean {
  return group.some((resolved) => isNew(resolved.cosmetic, now));
}

/**
 * Whether a card is genuinely new (a running newUntil, not a Classic item):
 * what "Just added" may lead with, never a Back or Classic arrival.
 */
export function isFreshNew(
  swap: CatalogBlock | null,
  group: Group,
  now: number,
): boolean {
  return groupNewAt(group, now) && !groupIsClassic(swap, group);
}

/**
 * Cosmetics → New and Today's New this week: new items first (newest
 * first), then this week's Back and Classic arrivals in `arrived` order.
 * With no swap block, exactly the plain New list.
 */
export function newViewGroups(
  items: readonly ResolvedCosmetic[],
  swap: CatalogBlock | null,
  now: number,
): Group[] {
  const shown = storeGroups(items).filter((group) =>
    inNewView(swap, group, now),
  );
  // No swap (none running, or a block this client couldn't read): the plain
  // New list, newest first, whatever an item's own classic flag says.
  if (swap === null) return newestFirst(shown);
  const fresh = newestFirst(
    shown.filter(
      (group) => groupNewAt(group, now) && !groupIsClassic(swap, group),
    ),
  );
  const returning = shown
    .filter((group) => !fresh.includes(group))
    .map((group) => ({
      group,
      index: arrivalOf(swap, group)?.index ?? Number.MAX_SAFE_INTEGER,
    }))
    .sort((a, b) => a.index - b.index)
    .map(({ group }) => group);
  return [...fresh, ...returning];
}

/** The buyable announced leavers, in `leaving` order (UX§7). */
export function leavingGroups(
  items: readonly ResolvedCosmetic[],
  swap: CatalogBlock | null,
): Group[] {
  if (swap === null || swap.leaving.length === 0) return [];
  return storeGroups(items)
    .map((group) => ({ group, index: leaverOf(swap, group)?.index ?? -1 }))
    .filter(({ index }) => index !== -1)
    .sort((a, b) => a.index - b.index)
    .map(({ group }) => group);
}

/**
 * Whether every listed leaver is rotating, so the Leaving soon view may say
 * they may come back. A retired one drops the line: it would not be true
 * of that item, and nothing ever says one leaves for good.
 */
export function leaversMayReturn(
  swap: CatalogBlock | null,
  groups: readonly Group[],
): boolean {
  return (
    groups.length > 0 &&
    groups.every((group) => leaverOf(swap, group)?.entry.why === "rotating")
  );
}

/** What the refetch compares to tell a still-cached catalog (UX§5.1). */
export function swapSignature(cosmetics: Cosmetics | null): string | null {
  const swap = swapOf(cosmetics);
  if (swap === null) return null;
  return `${swap.weekKey}|${cosmetics?.nextChangeAt ?? ""}`;
}
