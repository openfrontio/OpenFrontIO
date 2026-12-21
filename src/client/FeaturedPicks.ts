import {
  activeSale,
  groupCosmeticVariants,
  isNew,
  newUntilMs,
  type ResolvedCosmetic,
} from "./Cosmetics";

// What the store's Featured tab picks, as pure functions of the purchasable
// items, so another spot (the join lobby's store row) shows the same picks.

export type Group = readonly ResolvedCosmetic[];

/** What the Featured tab shows, each item in only the first section it fits. */
export interface FeaturedSections {
  /** The running flash sale's item, while the player can buy it. */
  deal: Group | undefined;
  /**
   * New items, newest first, without the deal item or anything the
   * seasonal row shows.
   */
  new: Group[];
  /**
   * The calendar season's row (Christmas, say), shown after New: first
   * what New would show (a swap's Back and Classic arrivals included), in
   * New's order, then the rest in the API's order. It keeps an item that
   * is both new and seasonal: New skips every seasonal item.
   */
  seasonal: Group[];
  /** The swap's announced leavers (the store's Today tab only). */
  leaving: Group[];
  /** Items in their last chance (the store's Today tab only). */
  lastChance: Group[];
  /** The rest on sale, without anything in an earlier section. */
  sale: Group[];
}

/**
 * The store's own lists for Today's sections, in place of the plain New
 * list: the merged New view (UX§3), the announced leavers and the items in
 * their last chance, each in its own order.
 */
export interface TodayLists {
  new: Group[];
  leaving: Group[];
  lastChance: Group[];
}

/** The running flash sale's item group, if one is among `groups`. */
export function flashGroup<T extends readonly ResolvedCosmetic[]>(
  groups: readonly T[],
): T | undefined {
  return groups.find((group) =>
    group.some((resolved) => activeSale(resolved.cosmetic)?.kind === "flash"),
  );
}

/** Whether a running sale discounts any variant in a card's group. */
export function groupOnSale(group: readonly ResolvedCosmetic[]): boolean {
  return group.some((resolved) => activeSale(resolved.cosmetic) !== null);
}

/** Whether any variant in a card's group is new to the store. */
export function groupIsNew(group: readonly ResolvedCosmetic[]): boolean {
  return group.some((resolved) => isNew(resolved.cosmetic));
}

/** When a card's group stops being new: its latest variant's newUntil. */
function groupNewUntil(group: readonly ResolvedCosmetic[]): number {
  return Math.max(
    ...group.map((resolved) => newUntilMs(resolved.cosmetic) ?? 0),
  );
}

/** The most recently added first: the one that stays new longest. */
export function newestFirst<T extends readonly ResolvedCosmetic[]>(
  groups: readonly T[],
): T[] {
  return groups
    .map((group) => ({ group, until: groupNewUntil(group) }))
    .sort((a, b) => b.until - a.until)
    .map(({ group }) => group);
}

/** The flash item, then the rest on sale, then everything else. */
export function saleFirst<T extends readonly ResolvedCosmetic[]>(
  groups: readonly T[],
): T[] {
  const flash = flashGroup(groups);
  const rest = groups.filter((group) => group !== flash);
  return [
    ...(flash ? [flash] : []),
    ...rest.filter(groupOnSale),
    ...rest.filter((group) => !groupOnSale(group)),
  ];
}

/**
 * The store's New or On sale list: every new (or discounted) skin, flag,
 * crown, effect and bundle among `items`, skins grouped with their palettes.
 */
export function newOrSaleGroups(
  items: readonly ResolvedCosmetic[],
  tab: "new" | "sale",
): Group[] {
  const all = storeGroups(items);
  return tab === "sale"
    ? saleFirst(all.filter(groupOnSale))
    : newestFirst(all.filter((group) => groupIsNew(group)));
}

/**
 * Every skin, flag, crown, effect and bundle among `items` as the store's
 * cross-type lists show them: skins grouped with their palettes.
 */
export function storeGroups(items: readonly ResolvedCosmetic[]): Group[] {
  const skins = groupCosmeticVariants(
    items.filter(
      (resolved) => resolved.type === "pattern" || resolved.type === "skin",
    ),
  );
  const flags = items
    .filter((resolved) => resolved.type === "flag")
    .map((r) => [r]);
  const crowns = items
    .filter((resolved) => resolved.type === "crown")
    .map((r) => [r]);
  // A sale (a flash sale's pick included) or a new item can be an effect or
  // a bundle too, and those live on other tabs; list them here as well so On
  // sale and New each lead to every such item (the banner's "On sale" link
  // included).
  const others = items
    .filter(
      (resolved) =>
        resolved.type === "effect" || resolved.type === "cosmeticPack",
    )
    .map((r) => [r]);
  return [...skins, ...flags, ...crowns, ...others];
}

/**
 * The Featured sections from the purchasable items, `rowLength` a row. The
 * store's Today tab passes its own lists (`today`) and the calendar season's
 * cards (`seasonal`). Each item shows once, in the first section it fits:
 * deal, seasonal, new, leaving, last chance, sale. Seasonal is shown after
 * New but picked before it, and New skips every seasonal item, so the
 * season's row keeps an item that is both.
 */
export function featuredSections(
  items: readonly ResolvedCosmetic[],
  rowLength: number,
  today?: TodayLists,
  seasonal: readonly Group[] = [],
): FeaturedSections {
  const onSale = newOrSaleGroups(items, "sale");
  const deal = flashGroup(onSale);
  const taken = new Set(deal ? deal.map((item) => item.key) : []);
  // One row of a list, without anything an earlier section shows. Only what
  // the row shows at this width is taken: a new item on sale that doesn't
  // fit the New row still shows under On sale.
  const row = (groups: readonly Group[]): Group[] => {
    const shown = groups
      .filter(
        (group) => group !== deal && !group.some((item) => taken.has(item.key)),
      )
      .slice(0, rowLength);
    for (const group of shown) for (const item of group) taken.add(item.key);
    return shown;
  };
  // What New would show: the merged New view while a swap runs (new items
  // plus the week's Back and Classic arrivals), else the new items. Read
  // once, so the row and New agree and no group is split twice.
  const newList = today?.new ?? newOrSaleGroups(items, "new");
  // The season's row leads with what New would show, in New's order, then
  // the rest in the API's order. New skips every seasonal item, shown in
  // the row or not: the season's row keeps them, and leads with them, so a
  // seasonal item New would have shown still shows.
  const newRank = new Map<string, number>();
  newList.forEach((group, index) => {
    for (const item of group)
      if (!newRank.has(item.key)) newRank.set(item.key, index);
  });
  const ranked = seasonal.map((group) => ({
    group,
    rank: Math.min(...group.map((item) => newRank.get(item.key) ?? Infinity)),
  }));
  const season = row([
    ...ranked
      .filter(({ rank }) => rank !== Infinity)
      .sort((a, b) => a.rank - b.rank)
      .map(({ group }) => group),
    ...ranked.filter(({ rank }) => rank === Infinity).map(({ group }) => group),
  ]);
  const seasonalKeys = new Set(
    seasonal.flatMap((group) => group.map((item) => item.key)),
  );
  const fresh = row(
    newList.filter(
      (group) => !group.some((item) => seasonalKeys.has(item.key)),
    ),
  );
  const leaving = row(today?.leaving ?? []);
  const lastChance = row(today?.lastChance ?? []);
  return {
    deal,
    new: fresh,
    seasonal: season,
    leaving,
    lastChance,
    sale: row(onSale),
  };
}
