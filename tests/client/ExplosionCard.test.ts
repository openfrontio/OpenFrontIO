/**
 * The pictures of the new explosion styles on Store and Inventory cards: the
 * saved sheet, and the card that cuts its square from it and colours it.
 * vitest-canvas-mock draws nothing, so the card's canvas is recorded instead;
 * the sheet itself is decoded from its file.
 */

import {
  NUKE_EXPLOSION_TYPES,
  type NukeExplosionAttributes,
} from "@openfront/shared/CosmeticSchemas";
import {
  EFFECT_SETTINGS,
  effectStyle,
  offersBomb,
} from "@openfront/shared/EffectSettings";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodePNG } from "../../scripts/gen-maps/png";
import "../../src/client/components/CosmeticPreview";
import type { CosmeticPreview } from "../../src/client/components/CosmeticPreview";
import type { ExplosionCard } from "../../src/client/components/ExplosionCard";
import type { ResolvedCosmetic } from "../../src/client/Cosmetics";
import { EXPLOSION_CARD_STYLES } from "../../src/client/ExplosionCards";

const flags = vi.hoisted(() => ({ isLive: true }));
vi.mock("@openfront/shared/EffectSettings", async (original) => ({
  ...(await original<object>()),
  get REDRAWN_EXPLOSIONS_LIVE() {
    return flags.isLive;
  },
}));

const SIZE = 64;
const SHEET = resolve("resources/atlases/explosion-cards.png");

describe("the sheet of card pictures", () => {
  it("has a column for each style an item can be made in, in order", () => {
    expect(EXPLOSION_CARD_STYLES).toEqual(
      EFFECT_SETTINGS.nukeExplosion.styles
        .filter((style) => !style.retired && style.type !== "classic")
        .map((style) => style.type),
    );
  });

  it("has a picture for every style and bomb offered, and no other", () => {
    const image = decodePNG(readFileSync(SHEET));
    expect([image.kind, image.width, image.height]).toEqual([
      "nrgba8",
      SIZE * EXPLOSION_CARD_STYLES.length,
      SIZE * NUKE_EXPLOSION_TYPES.length,
    ]);

    const empty: string[] = [];
    const offered: string[] = [];
    const colours = new Set<string>();
    NUKE_EXPLOSION_TYPES.forEach((bomb, row) => {
      EXPLOSION_CARD_STYLES.forEach((type, column) => {
        let painted = 0;
        for (let y = row * SIZE; y < (row + 1) * SIZE; y++) {
          for (let x = column * SIZE; x < (column + 1) * SIZE; x++) {
            const at = (y * image.width + x) * 4;
            if (image.pix[at + 3] === 0) continue;
            painted++;
            colours.add(image.pix.slice(at, at + 4).join());
          }
        }
        const name = `${type} ${bomb}`;
        if (offersBomb(effectStyle("nukeExplosion", type)!, bomb))
          offered.push(name);
        // A handful of specks would not be a picture.
        if (painted < 40) empty.push(name);
      });
    });
    const all = NUKE_EXPLOSION_TYPES.flatMap((bomb) =>
      EXPLOSION_CARD_STYLES.map((type) => `${type} ${bomb}`),
    );
    expect(empty).toEqual(all.filter((name) => !offered.includes(name)));
    // Only the greys that stand for colours 1 to 4, never half see-through.
    expect([...colours].sort()).toEqual(
      [255, 192, 128, 64].map((g) => `${g},${g},${g},255`).sort(),
    );
  });
});

const boom = (
  type: string,
  nukeType = "atom",
  colors = ["#ff0000", "#00ff00", "#0000ff", "#ffff00"],
) =>
  ({
    type,
    nukeType,
    colors,
    size: 210,
    speed: 140,
    thickness: 4,
    transitionSpeed: 0,
    density: 100,
  }) as unknown as NukeExplosionAttributes;

describe("an explosion's card", () => {
  /** The top left corner of each square cut from the sheet. */
  let cut: number[][];
  /** The pixels last put on a card. */
  let shown: Uint8ClampedArray;

  beforeEach(() => {
    flags.isLive = true;
    cut = [];
    Element.prototype.animate ??= (() => ({
      cancel: () => {},
    })) as unknown as typeof Element.prototype.animate;
    vi.stubGlobal(
      "Image",
      class {
        crossOrigin = "";
        src = "";
        decode = () => Promise.resolve();
      },
    );
    const context = {
      clearRect: () => {},
      drawImage: (_image: unknown, x: number, y: number) => cut.push([x, y]),
      // The four greys, then nothing.
      getImageData: () => {
        const data = new Uint8ClampedArray(SIZE * SIZE * 4);
        [255, 192, 128, 64].forEach((g, i) => data.set([g, g, g, 255], i * 4));
        return { data };
      },
      putImageData: (image: { data: Uint8ClampedArray }) => {
        shown = image.data;
      },
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
  });
  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function settle(element: ExplosionCard | CosmeticPreview) {
    for (let i = 0; i < 5; i++) {
      await new Promise((done) => setTimeout(done));
      await element.updateComplete;
    }
  }

  async function card(explosion: NukeExplosionAttributes) {
    const element = document.createElement("explosion-card") as ExplosionCard;
    element.explosion = explosion;
    document.body.appendChild(element);
    await settle(element);
    return element;
  }

  async function preview(explosion: NukeExplosionAttributes) {
    const element = document.createElement(
      "cosmetic-preview",
    ) as CosmeticPreview;
    element.resolved = {
      type: "effect",
      cosmetic: {
        name: "boom",
        effectType: "nukeExplosion",
        attributes: explosion,
      },
      colorPalette: null,
      relationship: "owned",
      key: "effect:nukeExplosion:boom",
    } as unknown as ResolvedCosmetic;
    element.size = "detail";
    document.body.appendChild(element);
    await settle(element);
    return element;
  }

  const pixel = (i: number) => [...shown.subarray(i * 4, i * 4 + 4)];
  const column = (type: string) =>
    SIZE * (EXPLOSION_CARD_STYLES as readonly string[]).indexOf(type);

  it("cuts the square of its style and bomb", async () => {
    const element = await card(boom("crust", "hydro"));
    expect(cut[cut.length - 1]).toEqual([column("crust"), SIZE]);
    const canvas = element.querySelector("canvas")!;
    expect([canvas.width, canvas.height]).toEqual([SIZE, SIZE]);
    expect(element.querySelector("shockwave-swatch")).toBeNull();
  });

  it("swaps each grey for one of the item's colours", async () => {
    await card(boom("boil"));
    expect(pixel(0)).toEqual([255, 0, 0, 255]);
    expect(pixel(1)).toEqual([0, 255, 0, 255]);
    expect(pixel(2)).toEqual([0, 0, 255, 255]);
    expect(pixel(3)).toEqual([255, 255, 0, 255]);
    expect(pixel(4)).toEqual([0, 0, 0, 0]);
  });

  it("makes four colours from one, as the game does", async () => {
    await card(boom("boil", "atom", ["#ff0000"]));
    expect([0, 1, 2, 3].map(pixel)).toEqual([
      [255, 153, 153, 255],
      [255, 0, 0, 255],
      [166, 0, 0, 255],
      [89, 0, 0, 255],
    ]);
  });

  it("draws again when the explosion changes", async () => {
    const element = await card(boom("boil"));
    element.explosion = boom("glitch", "mirvWarhead", ["#00ff00", "#000000"]);
    await settle(element);
    expect(cut[cut.length - 1]).toEqual([column("glitch"), 2 * SIZE]);
    expect(pixel(0)).toEqual([0, 255, 0, 255]);
  });

  it("keeps the old swatch for a bomb the style is not offered for", async () => {
    const element = await card(boom("sparklesStars", "mirvWarhead"));
    expect(element.querySelector("sparkles-swatch")).toBeTruthy();
    expect(element.querySelector("canvas")).toBeNull();
  });

  it.each(["pixelsSlam", "shockwaveRing", "sparklesStars", "boil"])(
    "is what a %s item shows",
    async (type) => {
      const element = await preview(boom(type));
      expect(element.querySelector("explosion-card canvas")).toBeTruthy();
      expect(element.querySelector("shockwave-swatch")).toBeNull();
      expect(element.querySelector("sparkles-swatch")).toBeNull();
    },
  );

  it.each([
    ["shockwave", "shockwave-swatch"],
    ["sparkles", "sparkles-swatch"],
    ["embers", "shockwave-swatch"],
  ])("is not what an old %s item shows", async (type, swatch) => {
    const element = await preview(boom(type));
    expect(element.querySelector(swatch)).toBeTruthy();
    expect(element.querySelector("explosion-card")).toBeNull();
  });

  it.each([
    ["pixelsSlam", "shockwave-swatch"],
    ["sparklesStars", "sparkles-swatch"],
  ])(
    "is not shown for %s while the new explosions are off",
    async (type, swatch) => {
      flags.isLive = false;
      const element = await preview(boom(type));
      expect(element.querySelector(swatch)).toBeTruthy();
      expect(element.querySelector("explosion-card")).toBeNull();
    },
  );

  it("takes nothing from the renderer, which the homepage must not load", () => {
    const source = readFileSync(
      resolve("src/client/components/ExplosionCard.ts"),
      "utf8",
    );
    const imports = [...source.matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)];
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter(([, path]) => path.includes("render/"))).toEqual([]);
  });
});
