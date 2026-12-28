import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Utils")>()),
  translateText: (key: string) => key,
}));

import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { isPreviewableCosmetic } from "../../src/client/components/CosmeticPreviewBubble";
import "../../src/client/components/CosmeticPreview";
import "../../src/client/components/PackContentsDialog";
import {
  type ResolvedCosmetic,
  resolveCosmetics,
} from "../../src/client/Cosmetics";

// The Player bundle: a cosmetic pack of paid trackers, sold through the
// existing pack system (name == stat for each).
const STATS = [
  "nukes_launched",
  "conquests",
  "best_elo",
  "ffa_peak_rating",
  "peak_elo_1v1",
  "peak_elo_2v2",
  "betrayals",
  "cities_built",
  "gold_earned",
  "trade_ships_captured",
  "warships_sunk",
  "nukes_shot_down",
  "maps_won",
];
const tracker = (stat: string) => ({
  name: stat,
  stat,
  rarity: "rare",
  product: null,
  priceSoft: 400,
});
const COSMETICS = {
  patterns: {},
  flags: {},
  cardTrackers: Object.fromEntries(STATS.map((s) => [s, tracker(s)])),
  cardBackgrounds: {
    bg_pacific: {
      name: "bg_pacific",
      rarity: "common",
      product: null,
      url: "/bg/pacific.webp",
      priceSoft: 900,
    },
  },
  packs: {
    player_bundle: {
      name: "player_bundle",
      displayName: "Player bundle",
      description: "More stats for your card",
      priceHard: 500,
      rarity: "epic",
      items: STATS.map((name) => ({ type: "cardTracker", name })),
    },
  },
} as unknown as Cosmetics;

function me(flares: string[]): UserMeResponse {
  return {
    user: {},
    player: { publicId: "p1", flares },
  } as unknown as UserMeResponse;
}

const bundle = (flares: string[] = []) =>
  resolveCosmetics(COSMETICS, me(flares), null).find(
    (r) => r.type === "cosmeticPack",
  )!;

describe("a pack of card trackers (the Player bundle)", () => {
  it("resolves its trackers as its items, in pack order", () => {
    const pack = bundle();
    expect(pack.relationship).toBe("purchasable");
    expect(pack.packItems?.map((i) => i.key)).toEqual(
      STATS.map((s) => `cardTracker:${s}`),
    );
    expect(pack.packItems?.every((i) => i.relationship === "purchasable")).toBe(
      true,
    );
  });

  it("is owned once every tracker is, and partly owned items show as owned", () => {
    expect(bundle(STATS.map((s) => `cardTracker:${s}`)).relationship).toBe(
      "owned",
    );
    const partly = bundle(["cardTracker:best_elo"]);
    expect(
      partly.packItems?.find((i) => i.key === "cardTracker:best_elo")
        ?.relationship,
    ).toBe("owned");
  });

  it("card items stay out of the flat list: only the pack holds them", () => {
    const all = resolveCosmetics(COSMETICS, me([]), null);
    expect(all.some((r) => r.type === "cardTracker")).toBe(false);
    expect(all.some((r) => r.type === "cardBackground")).toBe(false);
  });

  it("its Store tile previews four trackers by name and counts the rest", async () => {
    const preview = document.createElement(
      "cosmetic-preview",
    ) as HTMLElement & {
      resolved: ResolvedCosmetic;
      updateComplete: Promise<unknown>;
    };
    preview.resolved = bundle();
    document.body.appendChild(preview);
    await preview.updateComplete;
    const cells = [...preview.querySelectorAll("[data-cosmetic-pack-item]")];
    expect(cells).toHaveLength(4);
    expect(preview.textContent).toContain("cosmetics.pack_more_items");
    for (const [i, stat] of STATS.slice(0, 4).entries()) {
      const inner = cells[i].querySelector(
        "cosmetic-preview",
      ) as HTMLElement & {
        updateComplete: Promise<unknown>;
      };
      await inner.updateComplete;
      expect(inner.textContent).toContain(`player_card.tracker_${stat}`);
    }
    preview.remove();
  });

  it("its trackers have no in-game preview (they are not drawn on the map)", () => {
    for (const item of bundle().packItems ?? []) {
      expect(isPreviewableCosmetic(item)).toBe(false);
    }
  });

  it("its contents dialog lists the six trackers, not 'no items'", async () => {
    const dialog = document.createElement(
      "pack-contents-dialog",
    ) as HTMLElement & {
      pack: ResolvedCosmetic;
      updateComplete: Promise<unknown>;
    };
    dialog.pack = bundle();
    document.body.appendChild(dialog);
    await dialog.updateComplete;
    // Rendered into a body portal, like confirm-dialog.
    const box = document.querySelector("[data-pack-contents]")!;
    expect(box.textContent).not.toContain("store.pack_no_items");
    expect(
      [...box.querySelectorAll("[data-pack-contents-item]")].map((e) =>
        e.getAttribute("data-pack-contents-item"),
      ),
    ).toEqual(STATS.map((s) => `cardTracker:${s}`));
    dialog.remove();
  });

  it("leaves out a free tracker and a tracker not named by its stat", () => {
    const cosmetics = {
      ...COSMETICS,
      cardTrackers: {
        ...COSMETICS.cardTrackers,
        wins: tracker("wins"),
        renamed: { ...tracker("conquests"), name: "renamed" },
      },
      packs: {
        player_bundle: {
          ...COSMETICS.packs!.player_bundle,
          items: [
            { type: "cardTracker", name: "wins" },
            { type: "cardTracker", name: "renamed" },
            { type: "cardTracker", name: "best_elo" },
          ],
        },
      },
    } as unknown as Cosmetics;
    const pack = resolveCosmetics(cosmetics, me([]), null).find(
      (r) => r.type === "cosmeticPack",
    )!;
    expect(pack.packItems?.map((i) => i.key)).toEqual(["cardTracker:best_elo"]);
  });
});
