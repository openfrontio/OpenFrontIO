import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics, StarterPack } from "@openfront/shared/CosmeticSchemas";
import {
  ownedPackItems,
  resolveCosmetics,
  resolvePackItems,
  type ResolvedCosmetic,
} from "./Cosmetics";
import { paymentsProvider, starterPackRefusedAsUsed } from "./Payments";
import { serverNow } from "./ServerClock";
import { availableAt } from "./StoreAvailability";

export type StarterPackView = {
  pack: StarterPack;
  /** The pack as a store entry: "purchasable" only when it can be bought. */
  resolved: ResolvedCosmetic;
  items: ResolvedCosmetic[];
  /** The items the player already holds. */
  ownedItems: ResolvedCosmetic[];
  state: "buyable" | "blocked" | "owned";
};

const STATE_ORDER: StarterPackView["state"][] = ["buyable", "blocked", "owned"];

/**
 * The starter pack to show, or null to show none. Only the web and Steam
 * rails sell it, and affiliate mode hides it since pack revenue isn't
 * attributed to affiliates. A pack with an item, or a pattern's colours, that
 * the catalogue no longer has is skipped rather than shown half empty. So is
 * one nobody could buy: it has no product, its window has closed, or checkout
 * has said this player used it. If several packs are left, a buyable one wins,
 * then a blocked one, then an owned one.
 */
export function starterPackView(
  cosmetics: Cosmetics | null,
  userMe: UserMeResponse | false,
  affiliateCode: string | null,
): StarterPackView | null {
  if (cosmetics === null || affiliateCode !== null) return null;
  const rail = paymentsProvider();
  if (rail !== "stripe" && rail !== "steam") return null;

  const catalogue = resolveCosmetics(cosmetics, userMe, affiliateCode);
  const flares = userMe === false ? [] : (userMe.player.flares ?? []);
  const now = serverNow();
  const views: StarterPackView[] = [];
  for (const [name, pack] of Object.entries(cosmetics.starterPacks ?? {})) {
    if (pack.product === null || !availableAt(pack, now)) continue;
    if (starterPackRefusedAsUsed(pack.name, userMe)) continue;
    const items = resolvePackItems(pack.items, catalogue, cosmetics, flares);
    if (items.length !== pack.items.length) continue;
    // A pattern whose colours are gone still resolves, in default colours.
    const colourMissing = pack.items.some(
      (item, i) =>
        item.type === "pattern" &&
        Boolean(item.colorPalette) &&
        items[i].colorPalette === null,
    );
    if (colourMissing) continue;

    // Any owned item blocks the purchase: there is no partial grant.
    const owned = new Set(ownedPackItems(pack, userMe));
    const ownedItems = items.filter((_, i) => owned.has(pack.items[i]));
    const state: StarterPackView["state"] =
      owned.size === 0
        ? "buyable"
        : owned.size === pack.items.length
          ? "owned"
          : "blocked";
    views.push({
      pack,
      resolved: {
        type: "pack",
        cosmetic: pack,
        colorPalette: null,
        relationship:
          state === "buyable"
            ? "purchasable"
            : state === "owned"
              ? "owned"
              : "blocked",
        key: `pack:${name}`,
      },
      items,
      ownedItems,
      state,
    });
  }
  views.sort(
    (a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state),
  );
  return views[0] ?? null;
}
