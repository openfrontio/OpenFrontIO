/**
 * A new explosion style's still picture on a Store or Inventory card. The
 * pictures are one sheet of squares, a column to a style and a row to a bomb,
 * drawn in four greys that stand for the item's colours. The Effect Editor's
 * "Save card pictures" draws it (render/gl/debug/ExplosionCardSheet.ts).
 */

import { assetUrl } from "@openfront/shared/AssetUrls";
import type {
  NukeExplosionAttributes,
  NukeExplosionType,
} from "@openfront/shared/CosmeticSchemas";
import {
  effectStyle,
  isNewExplosionStyle,
  isSparklesStyle,
  offersBomb,
  REDRAWN_EXPLOSIONS_LIVE,
} from "@openfront/shared/EffectSettings";
import { colord } from "colord";
import { html, LitElement, TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { EXPLOSION_CARDS, nearestGrey } from "../ExplosionCards";
import { explosionInkColors } from "../ExplosionColors";
import "./EffectPreview";

/** What an explosion item shows on a card or a tile. */
export function explosionPicture(
  explosion: NukeExplosionAttributes,
): TemplateResult {
  return REDRAWN_EXPLOSIONS_LIVE && isNewExplosionStyle(explosion)
    ? html`<explosion-card
        class="block w-full h-full"
        .explosion=${explosion}
      ></explosion-card>`
    : explosionSwatch(explosion);
}

/** The animated shapes that items show without a picture of their own. */
function explosionSwatch(explosion: NukeExplosionAttributes): TemplateResult {
  return isSparklesStyle(explosion.type)
    ? html`<sparkles-swatch
        class="block w-full h-full"
        .explosion=${explosion}
      ></sparkles-swatch>`
    : html`<shockwave-swatch
        class="block w-full h-full"
        .explosion=${explosion}
      ></shockwave-swatch>`;
}

/** Where a style and bomb are in the sheet, if they have a picture. */
function squareOf(
  type: string,
  bomb: NukeExplosionType,
): { x: number; y: number } | undefined {
  const column = EXPLOSION_CARDS.styles.indexOf(type);
  const style = effectStyle("nukeExplosion", type);
  if (column < 0 || !style || !offersBomb(style, bomb)) return undefined;
  return {
    x: column * EXPLOSION_CARDS.size,
    y: EXPLOSION_CARDS.bombs.indexOf(bomb) * EXPLOSION_CARDS.size,
  };
}

let sheet: Promise<HTMLImageElement> | undefined;

/** The sheet, loaded once for all cards. A failed load is tried again. */
function loadSheet(): Promise<HTMLImageElement> {
  sheet ??= (async () => {
    const image = new Image();
    // Or the canvas can't be read back when the picture comes from a CDN.
    image.crossOrigin = "anonymous";
    image.src = assetUrl(EXPLOSION_CARDS.path);
    await image.decode();
    return image;
  })().catch((error) => {
    sheet = undefined;
    throw error;
  });
  return sheet;
}

/** The item's four colours, 0 to 255, chosen as in game. */
function cardInks(colors: readonly string[]): number[][] {
  return explosionInkColors(colors).map((ink) => {
    const { r, g, b } = colord(ink).toRgb();
    return [r, g, b];
  });
}

/** Swaps the sheet's greys for the item's colours, in place. */
function colourIn(data: Uint8ClampedArray, inks: number[][]): void {
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    data.set(inks[nearestGrey(data[i])], i);
  }
}

/** Shows the old swatch until the picture is there, or if there is none. */
@customElement("explosion-card")
export class ExplosionCard extends LitElement {
  @property({ attribute: false })
  explosion: NukeExplosionAttributes | null = null;

  @state() private image: HTMLImageElement | null = null;

  // Light DOM so the shared Tailwind classes apply.
  createRenderRoot(): HTMLElement {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    loadSheet().then(
      (image) => (this.image = image),
      (error) => console.warn("Failed to load the explosion cards:", error),
    );
  }

  render(): TemplateResult {
    const explosion = this.explosion;
    if (explosion === null) return html``;
    if (!this.image || !squareOf(explosion.type, explosion.nukeType)) {
      return explosionSwatch(explosion);
    }
    return html`<canvas
      width=${EXPLOSION_CARDS.size}
      height=${EXPLOSION_CARDS.size}
      class="block w-full h-full object-contain pointer-events-none"
      style="image-rendering:pixelated"
    ></canvas>`;
  }

  updated(): void {
    const canvas = this.querySelector(":scope > canvas");
    if (!(canvas instanceof HTMLCanvasElement)) return;
    const { type, nukeType, colors } = this.explosion!;
    const { x, y } = squareOf(type, nukeType)!;
    const size = EXPLOSION_CARDS.size;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    context.clearRect(0, 0, size, size);
    context.drawImage(this.image!, x, y, size, size, 0, 0, size, size);
    const pixels = context.getImageData(0, 0, size, size);
    colourIn(pixels.data, cardInks(colors));
    context.putImageData(pixels, 0, 0);
  }
}
