import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics, StarterPack } from "@openfront/shared/CosmeticSchemas";
import {
  ownedPackItems,
  resolveCosmetics,
  resolvePackItems,
  type ResolvedCosmetic,
} from "./Cosmetics";
import { paymentsProvider } from "./Payments";

export type StarterPackView = {
  pack: StarterPack;
  /** The pack as a store entry: "purchasable" only when it can be bought. */
  resolved: ResolvedCosmetic;
  items: ResolvedCosmetic[];
  /** The items the player already holds. */
  ownedItems: ResolvedCosmetic[];
  state: "buyable" | "blocked" | "owned";
};

/** Whether a store entry is a starter pack, not a plain currency pack. */
export function isStarterPack(resolved: ResolvedCosmetic): boolean {
  return (
    resolved.type === "pack" &&
    resolved.cosmetic !== null &&
    "items" in resolved.cosmetic
  );
}

const STATE_ORDER: StarterPackView["state"][] = ["buyable", "blocked", "owned"];

/**
 * The starter pack to show, or null to show none. Only the web and Steam
 * rails sell it, and affiliate mode hides it since pack revenue isn't
 * attributed to affiliates. A pack with an item the catalogue no longer has
 * is skipped rather than shown half empty, and one with no product is skipped
 * since nobody could buy it. If several packs are live, a
 * buyable one wins, then a blocked one, then an owned one.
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
  const views: StarterPackView[] = [];
  for (const [name, pack] of Object.entries(cosmetics.starterPacks ?? {})) {
    if (pack.product === null) continue;
    const items = resolvePackItems(pack.items, catalogue, cosmetics, flares);
    if (items.length !== pack.items.length) continue;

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
