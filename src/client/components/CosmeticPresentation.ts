import { CosmeticPack, Pack } from "@openfront/shared/CosmeticSchemas";
import { ResolvedCosmetic, translateCosmetic } from "../Cosmetics";
import { translateText } from "../Utils";
import { type CardItem, cardItemName, isCardItemType } from "./card/CardItems";

export function cosmeticDisplayName(resolved: ResolvedCosmetic): string {
  const cosmetic = resolved.cosmetic;
  if (cosmetic === null) {
    if (resolved.type === "crown" || resolved.type === "flag") {
      return translateText("common.none");
    }
    return translateText("territory_patterns.pattern.default");
  }
  if (resolved.type === "flag" && resolved.key === "country:xx") {
    return translateText("common.none");
  }
  if (resolved.type === "pattern" || resolved.type === "skin") {
    return translateCosmetic("territory_patterns.pattern", cosmetic.name);
  }
  if (resolved.type === "pack" || resolved.type === "cosmeticPack") {
    const name = (cosmetic as Pack | CosmeticPack).displayName ?? "";
    return name.replace(/(^|[\s-])\p{L}/gu, (match) =>
      match.toLocaleUpperCase(),
    );
  }
  if (resolved.type === "subscription") {
    return translateCosmetic("subscriptions", cosmetic.name);
  }
  if (resolved.type === "effect") {
    return translateCosmetic("effects", cosmetic.name);
  }
  if (resolved.type === "crown") {
    return translateCosmetic("crowns", cosmetic.name);
  }
  if (isCardItemType(resolved.type)) {
    return cardItemName(resolved.type, cosmetic as CardItem);
  }
  return translateCosmetic("flags", cosmetic.name);
}

/**
 * The item's name, qualified by its colour when it has one — a pattern is only
 * identifiable as "Ocean Stripes (Crimson)", since every palette of it shares
 * the one name.
 */
export function cosmeticSelectionLabel(resolved: ResolvedCosmetic): string {
  const name = cosmeticDisplayName(resolved);
  const palette = resolved.colorPalette;
  if (palette === null || resolved.cosmetic === null) return name;
  return translateText("inventory.selected_cosmetic_variant", {
    name,
    variant: translateCosmetic(
      "territory_patterns.color_palette",
      palette.name,
    ),
  });
}

/**
 * Granted to Steam owners rather than sold: the skin carries the flag, or a
 * pattern carries it on the palette this one is shown in.
 */
export function isSteamExclusive(resolved: ResolvedCosmetic): boolean {
  const cosmetic = resolved.cosmetic as {
    steamExclusive?: boolean;
    colorPalettes?: { name: string; steamExclusive?: boolean }[];
  } | null;
  if (cosmetic === null) return false;
  if (cosmetic.steamExclusive === true) return true;
  const palette = resolved.colorPalette?.name;
  if (palette === undefined) return false;
  return (
    cosmetic.colorPalettes?.some(
      (entry) => entry.name === palette && entry.steamExclusive === true,
    ) ?? false
  );
}

/**
 * What kind of cosmetic this is, as shown to players ("Skin", "Flag",
 * "Boat Trail Effect", …). Patterns are "Skins" throughout the store.
 */
export function cosmeticTypeLabel(resolved: ResolvedCosmetic): string {
  switch (resolved.type) {
    case "pattern":
    case "skin":
      return translateText("cosmetics.type_skin");
    case "flag":
      return translateText("cosmetics.type_flag");
    case "crown":
      return translateText("cosmetics.type_crown");
    case "effect":
      return translateText("cosmetics.type_effect", {
        type: translateText(`effects.type.${resolved.effectType}`),
      });
    default:
      return "";
  }
}

export function cosmeticRarity(resolved: ResolvedCosmetic): string {
  return resolved.cosmetic?.rarity ?? "common";
}

export function cosmeticRarityLabel(resolved: ResolvedCosmetic): string {
  switch (cosmeticRarity(resolved)) {
    case "uncommon":
      return translateText("cosmetics.uncommon");
    case "rare":
      return translateText("cosmetics.rare");
    case "epic":
      return translateText("cosmetics.epic");
    case "legendary":
      return translateText("cosmetics.legendary");
    // Card items only: the one tier above Legendary.
    case "oneofone":
      return translateText("cosmetics.oneofone");
    default:
      return translateText("cosmetics.common");
  }
}

const RARITY_BADGE_CLASSES: Record<string, string> = {
  common: "bg-white/10 text-white/80 border-white/20",
  uncommon: "bg-green-500/15 text-green-300 border-green-400/40",
  rare: "bg-blue-500/15 text-blue-300 border-blue-400/40",
  epic: "bg-purple-500/15 text-purple-300 border-purple-400/40",
  legendary: "bg-orange-500/15 text-orange-300 border-orange-400/40",
  // Yellow, like the 1 of 1 card's own border.
  oneofone: "bg-yellow-400/15 text-yellow-200 border-yellow-300/60",
};

/** Tailwind classes for a rarity pill, tinted by tier (matches CosmeticInfo's text colors). */
export function cosmeticRarityBadgeClass(resolved: ResolvedCosmetic): string {
  return (
    RARITY_BADGE_CLASSES[cosmeticRarity(resolved)] ??
    RARITY_BADGE_CLASSES.common
  );
}

/**
 * The translation key for a cosmetic's generative-AI line, or undefined when it shows none.
 *
 * A declaration the artist made always shows, yes or no. A cosmetic nobody was asked about says
 * so only where it credits an artist: the line describes the artist's work, and "unknown" under a
 * subscription, a pack or a built-in pattern would be noise.
 */
export function cosmeticAiLabelKey(
  aiDisclosed: boolean | undefined,
  artist: string | undefined,
): string | undefined {
  if (aiDisclosed === true) return "cosmetics.ai_label";
  if (aiDisclosed === false) return "cosmetics.ai_none_label";
  return artist ? "cosmetics.ai_unknown_label" : undefined;
}
