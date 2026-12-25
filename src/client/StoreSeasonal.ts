import type {
  Cosmetics,
  SeasonalBlock,
  SeasonalSeason,
} from "@openfront/shared/CosmeticSchemas";
import type { ResolvedCosmetic } from "./Cosmetics";
import { storeGroups } from "./FeaturedPicks";
import { storeItemKey } from "./tracking/StoreTracking";

// The calendar season's Featured row (cosmetics.json `seasonal`): Christmas,
// Halloween or Valentine's Day. Display only; the API picks the keys.

type Group = readonly ResolvedCosmetic[];

/** The seasonal block in hand while its season runs, or null. */
export function seasonalOf(
  cosmetics: Cosmetics | null | undefined,
  now: number,
): SeasonalBlock | null {
  const block = cosmetics?.seasonal;
  if (!block) return null;
  // The schema drops a block whose end it can't read; a hand-built one
  // with no readable end is treated as over.
  const until = Date.parse(block.until);
  return Number.isFinite(until) && until > now ? block : null;
}

/**
 * The row's cards among the purchasable `items`, in the block's key order.
 * A key with no purchasable item (unknown, owned, not sold here) is skipped;
 * a skin's palettes share its card, as on the swap's rows.
 */
export function seasonalGroups(
  items: readonly ResolvedCosmetic[],
  block: SeasonalBlock | null,
): Group[] {
  if (block === null || block.keys.length === 0) return [];
  const order = new Map(block.keys.map((key, index) => [key, index]));
  return storeGroups(items)
    .map((group) => ({
      group,
      index: Math.min(
        ...group.map((item) => order.get(storeItemKey(item.key)) ?? Infinity),
      ),
    }))
    .filter(({ index }) => index !== Infinity)
    .sort((a, b) => a.index - b.index)
    .map(({ group }) => group);
}

/** The row's heading for a season. Literal keys, for the en.json check. */
export function seasonalHeadingKey(season: SeasonalSeason): string {
  switch (season) {
    case "christmas":
      return "store.season_row_christmas";
    case "halloween":
      return "store.season_row_halloween";
    case "valentines":
      return "store.season_row_valentines";
  }
}
