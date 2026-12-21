import countries from "resources/countries.json";

import { isTemporaryUsername } from "@openfront/shared/ApiSchemas";
import {
  Cosmetics,
  findEffectForSlot,
  cardTrackerNamedByStat,
  effectiveCardBackground,
  ownsPlayerCard,
} from "@openfront/shared/CosmeticSchemas";
import { decodePatternData } from "@openfront/shared/PatternDecoder";
import {
  isFreeTrackerStat,
  MAX_CARD_TRACKERS,
  PlayerCard,
  PlayerCardRefs,
} from "@openfront/shared/PlayerCardSchemas";
import type { StaffRole } from "@openfront/shared/StaffTag";
import {
  PlayerColor,
  PlayerCosmeticRefs,
  PlayerCosmetics,
  PlayerCrown,
  PlayerEffect,
  PlayerPattern,
  PlayerSkin,
} from "@openfront/shared/WireSchemas";

const countryCodes = countries.filter((c) => !c.restricted).map((c) => c.code);

export type ClanTagResolution = {
  tag: string | null;
  dropped: boolean;
};

/**
 * The clan-tag ownership rule:
 *   - member of the clan             -> keep the tag
 *   - not a member, tag not reserved -> fictional tag, keep it
 *   - otherwise                      -> drop it (impersonation)
 * `reservedTags` is every registered tag (uppercase).
 */
function decideClanTag(
  censoredTag: string | null,
  ownedClanTags: string[],
  reservedTags: Set<string>,
): ClanTagResolution {
  if (censoredTag === null) return { tag: null, dropped: false };
  const tag = censoredTag.toUpperCase();
  const isMember = ownedClanTags.some((t) => t.toUpperCase() === tag);
  if (isMember || !reservedTags.has(tag)) {
    return { tag: censoredTag, dropped: false };
  }
  return { tag: null, dropped: true };
}

type CosmeticResult =
  | { type: "allowed"; cosmetics: PlayerCosmetics }
  | { type: "forbidden"; reason: string };

export interface PrivilegeChecker {
  /**
   * Resolve the join message's cosmetic refs against the player's flares.
   * `staffRole` comes from the game server's own account lookup, never from
   * the refs; it becomes `cosmetics.staff` (the staff tag).
   */
  isAllowed(
    flares: string[],
    refs: PlayerCosmeticRefs,
    staffRole?: StaffRole | null,
  ): CosmeticResult;
  /**
   * The player's card as other players get it, or undefined when they don't
   * own the card or have none equipped (no background: see
   * effectiveCardBackground). Each other item must be owned and still in the
   * catalogue; one that isn't is dropped on its own, never the whole card.
   */
  resolveCard(
    flares: string[],
    refs: PlayerCardRefs | null | undefined,
    publicId: string | undefined,
  ): PlayerCard | undefined;
  /**
   * Decide whether a player may wear the given clan tag. Members keep their
   * tag; impersonated or unverifiable tags are dropped. `ownedClanTags` are
   * the tags the player belongs to.
   */
  resolveClanTag(
    clanTag: string | null,
    ownedClanTags: string[],
  ): ClanTagResolution;
}

export class PrivilegeCheckerImpl implements PrivilegeChecker {
  constructor(
    private cosmetics: Cosmetics,
    private b64urlDecode: (base64: string) => Uint8Array,
    // Every registered clan tag (uppercase). Polled by PrivilegeRefresher so
    // ownership is resolved in memory — no per-join existence probe.
    private reservedClanTags: Set<string> = new Set(),
  ) {}

  resolveClanTag(
    censoredTag: string | null,
    ownedClanTags: string[],
  ): ClanTagResolution {
    return decideClanTag(censoredTag, ownedClanTags, this.reservedClanTags);
  }

  isAllowed(
    flares: string[],
    refs: PlayerCosmeticRefs,
    staffRole?: StaffRole | null,
  ): CosmeticResult {
    const cosmetics: PlayerCosmetics = {};
    if (refs.patternName) {
      try {
        cosmetics.pattern = this.isPatternAllowed(
          flares,
          refs.patternName,
          refs.patternColorPaletteName ?? null,
        );
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { type: "forbidden", reason: "invalid pattern: " + message };
      }
    }
    if (refs.color) {
      try {
        cosmetics.color = this.isColorAllowed(flares, refs.color);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { type: "forbidden", reason: "invalid color: " + message };
      }
    }
    if (refs.flag) {
      try {
        cosmetics.flag = this.isFlagAllowed(flares, refs.flag);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { type: "forbidden", reason: "invalid flag: " + message };
      }
    }
    if (refs.skinName) {
      try {
        cosmetics.skin = this.isSkinAllowed(flares, refs.skinName);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { type: "forbidden", reason: "invalid skin: " + message };
      }
    }
    if (refs.crownName) {
      try {
        cosmetics.crown = this.isCrownAllowed(flares, refs.crownName);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { type: "forbidden", reason: "invalid crown: " + message };
      }
    }
    if (refs.effects) {
      for (const [slot, name] of Object.entries(refs.effects)) {
        try {
          cosmetics.effects ??= {};
          cosmetics.effects[slot] = this.isEffectAllowed(flares, slot, name);
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          return { type: "forbidden", reason: "invalid effect: " + message };
        }
      }
    }
    // Entitlement-blind pass-through: isAllowed has no user identity. The
    // account decides the check at join in Worker.ts using the /users/@me
    // response (resolveVerifiedJoin below).
    if (refs.verified === true) {
      cosmetics.verified = true;
    }
    // From the account lookup only; refs never carry it.
    if (staffRole) {
      cosmetics.staff = staffRole;
    }

    return { type: "allowed", cosmetics };
  }

  resolveCard(
    flares: string[],
    refs: PlayerCardRefs | null | undefined,
    publicId: string | undefined,
  ): PlayerCard | undefined {
    if (!ownsPlayerCard(flares)) return undefined;
    const owned = (flare: string) => flares.includes(flare);
    const inBackgrounds = (name: string) =>
      this.cosmetics.cardBackgrounds?.[name] !== undefined;
    const background = effectiveCardBackground(
      refs?.background,
      flares,
      inBackgrounds,
    );
    if (background === undefined) return undefined;
    const card: PlayerCard = { background, trackers: [] };
    const title = refs?.title;
    if (
      title !== undefined &&
      this.cosmetics.cardTitles?.[title] !== undefined &&
      owned(`cardTitle:${title}`)
    ) {
      card.title = title;
    }
    const taunt = refs?.taunt;
    if (
      taunt !== undefined &&
      this.cosmetics.taunts?.[taunt] !== undefined &&
      owned(`taunt:${taunt}`)
    ) {
      card.taunt = taunt;
    }
    // Like every other slot: owned AND still in the catalogue, under the one
    // tracker rule (named by its stat, so the flare cardTracker:<name> is
    // cardTracker:<stat>).
    const inCatalogue = (stat: string) => {
      const entry = this.cosmetics.cardTrackers?.[stat];
      return entry !== undefined && cardTrackerNamedByStat(entry);
    };
    // Free trackers need neither.
    card.trackers = (refs?.trackers ?? [])
      .filter(
        (t) =>
          isFreeTrackerStat(t.stat) ||
          (inCatalogue(t.stat) && owned(`cardTracker:${t.stat}`)),
      )
      .slice(0, MAX_CARD_TRACKERS);
    if (publicId !== undefined) card.publicId = publicId;
    return card;
  }

  // slot = effectType (trails) or nukeType (nuke explosions); see effectTypeForSlot.
  isEffectAllowed(flares: string[], slot: string, name: string): PlayerEffect {
    const found = findEffectForSlot(this.cosmetics, slot, name);
    if (!found) {
      throw new Error(`Effect ${name} not found for slot ${slot}`);
    }
    if (
      flares.includes("effect:*") ||
      flares.includes(`effect:${found.name}`)
    ) {
      return {
        name: found.name,
        effectType: found.effectType,
      };
    }
    throw new Error(`No flares for effect ${name}`);
  }

  isSkinAllowed(flares: string[], name: string): PlayerSkin {
    const found = this.cosmetics.skins?.[name];
    if (!found) throw new Error(`Skin ${name} not found`);
    if (flares.includes("skin:*") || flares.includes(`skin:${found.name}`)) {
      return { name: found.name, url: found.url };
    }
    throw new Error(`No flares for skin ${name}`);
  }

  isCrownAllowed(flares: string[], name: string): PlayerCrown {
    const found = this.cosmetics.crowns?.[name];
    if (!found) throw new Error(`Crown ${name} not found`);
    if (flares.includes("crown:*") || flares.includes(`crown:${found.name}`)) {
      return { name: found.name, url: found.url };
    }
    throw new Error(`No flares for crown ${name}`);
  }

  isPatternAllowed(
    flares: readonly string[],
    name: string,
    colorPaletteName: string | null,
  ): PlayerPattern {
    // Look for the pattern in the cosmetics.json config
    const found = this.cosmetics.patterns[name];
    if (!found) throw new Error(`Pattern ${name} not found`);

    try {
      decodePatternData(found.pattern, this.b64urlDecode);
    } catch (e) {
      // can be enabled once we can use {cause: error} in Error constructor starting with ES2022
      // eslint-disable-next-line preserve-caught-error
      throw new Error(`Invalid pattern ${name}`);
    }

    const colorPalette = this.cosmetics.colorPalettes?.[colorPaletteName ?? ""];

    if (flares.includes("pattern:*")) {
      return {
        name: found.name,
        patternData: found.pattern,
        colorPalette,
      } satisfies PlayerPattern;
    }

    const flareName =
      `pattern:${found.name}` +
      (colorPaletteName ? `:${colorPaletteName}` : "");

    if (flares.includes(flareName)) {
      // Player has a flare for this pattern
      return {
        name: found.name,
        patternData: found.pattern,
        colorPalette,
      } satisfies PlayerPattern;
    } else {
      throw new Error(`No flares for pattern ${name}`);
    }
  }

  isFlagAllowed(flares: string[], flagRef: string): string {
    if (flagRef.startsWith("flag:")) {
      const key = flagRef.slice("flag:".length);
      const found = this.cosmetics.flags[key];
      if (!found) throw new Error(`Flag ${key} not found`);

      if (flares.includes("flag:*") || flares.includes(`flag:${found.name}`)) {
        return found.url;
      }

      throw new Error(`No flares for flag ${key}`);
    } else if (flagRef.startsWith("country:")) {
      const code = flagRef.slice("country:".length);
      if (!countryCodes.includes(code)) {
        throw new Error(`invalid country code`);
      }
      return `/flags/${code}.svg`;
    } else {
      throw new Error(`invalid flag prefix`);
    }
  }

  isColorAllowed(flares: string[], color: string): PlayerColor {
    const allowedColors = flares
      .filter((flare) => flare.startsWith("color:"))
      .map((flare) => flare.split(":")[1]);
    if (!allowedColors.includes(color)) {
      throw new Error(`Color ${color} not allowed`);
    }
    return { color };
  }
}

export class FailOpenPrivilegeChecker implements PrivilegeChecker {
  // Without the catalogue no equipped item can be checked, so an owner's card
  // shows bare (name and badge) rather than unverified items. With no card
  // equipped there is still none to show.
  resolveCard(
    flares: string[],
    refs: PlayerCardRefs | null | undefined,
    publicId: string | undefined,
  ): PlayerCard | undefined {
    if (!ownsPlayerCard(flares)) return undefined;
    if (
      effectiveCardBackground(refs?.background, flares, () => true) ===
      undefined
    ) {
      return undefined;
    }
    return publicId === undefined
      ? { trackers: [] }
      : { trackers: [], publicId };
  }

  isAllowed(
    flares: string[],
    refs: PlayerCosmeticRefs,
    staffRole?: StaffRole | null,
  ): CosmeticResult {
    // Catalog cosmetics can't be resolved without the cosmetics data, but the
    // verified intent isn't a catalog item — pass it through; the Worker's
    // resolveVerifiedJoin decides it against the account at join. The staff
    // role isn't one either: it comes from the account lookup, so it stays.
    const cosmetics: PlayerCosmetics = {};
    if (refs.verified === true) cosmetics.verified = true;
    if (staffRole) cosmetics.staff = staffRole;
    return { type: "allowed", cosmetics };
  }

  // No reserved-tag list while cosmetics infra is unavailable (e.g. during
  // development), so ownership can't be verified. Fail open and keep the tag
  // rather than blocking everyone whenever the API service is down.
  resolveClanTag(
    censoredTag: string | null,
    ownedClanTags: string[],
  ): ClanTagResolution {
    return { tag: censoredTag, dropped: false };
  }
}

/**
 * Decide whether a join keeps the verified check.
 *
 * `cosmetics.verified` on the join message is INTENT ("play under my account
 * name"), never a claim the server takes on trust. The check is kept only
 * when the account vouches for the name the player is actually joining under
 * (spec, 10 Sept 2026):
 *
 *   - the account is entitled (premium or indefinite);
 *   - it renders bare: display name equals base, which is what holding the
 *     bare claim looks like from /users/@me, and the base is not a
 *     TEMPORARY#### placeholder, which is minted with its claim but is not a
 *     name the player chose (the client refuses to offer it for the same
 *     reason, see accountVerifiedName);
 *   - the join name is exactly that bare name.
 *
 * The join name is never replaced. It has already been through censorPlayer
 * and join_verify, and that pipeline is the only thing standing between an
 * account name that was blocklisted after it was set and the lobby; a name
 * substituted here would skip it. So a subscriber whose bare name someone
 * else holds, a hand-crafted join under some other name, and a join whose
 * name the screening rewrote all land the same way: the screened name stands
 * and the check is removed.
 *
 * `account` null is an anonymous persistent-ID join, which only exists in
 * Dev; intent is kept there so the badge stays locally testable.
 */
export function resolveVerifiedJoin(
  cosmetics: PlayerCosmetics,
  joinUsername: string,
  account: {
    username?: string | null;
    usernameBase?: string | null;
    usernameStatus?: string;
  } | null,
): "verified" | "custom" | "dev" {
  if (cosmetics.verified !== true) return "custom";
  if (account === null) return "dev";
  const entitled =
    account.usernameStatus === "premium" ||
    account.usernameStatus === "indefinite";
  const bare =
    typeof account.username === "string" &&
    account.username.length > 0 &&
    account.username === account.usernameBase &&
    !isTemporaryUsername(account.usernameBase);
  if (entitled && bare && joinUsername === account.username) {
    return "verified";
  }
  delete cosmetics.verified;
  return "custom";
}

/**
 * The staff role a join wears as its staff tag: the account's role from the
 * game server's /users/@me lookup, unless the player turned the tag off
 * (showStaffTag false). Never read from the join message.
 */
export function staffRoleForJoin(
  player: {
    staffRole?: StaffRole | null;
    showStaffTag?: boolean | null;
  } | null,
): StaffRole | null {
  if (player === null || player.showStaffTag === false) return null;
  return player.staffRole ?? null;
}
