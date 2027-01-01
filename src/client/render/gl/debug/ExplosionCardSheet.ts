/**
 * Draws resources/atlases/explosion-cards.png, the pictures on the Store's and
 * Inventory's explosion cards (ExplosionCard.ts): every new style for every
 * bomb it is offered for, drawn by FxBlastPass at one moment, in the four greys
 * that stand for the item's colours. The same code gives the same picture.
 */

import type {
  NukeExplosionAttributes,
  NukeExplosionType,
} from "@openfront/shared/CosmeticSchemas";
import {
  effectStyle,
  isPixelsStyle,
  type NewExplosionStyle,
  offersBomb,
} from "@openfront/shared/EffectSettings";
import {
  EXPLOSION_CARDS,
  EXPLOSION_CARD_STYLES,
  nearestGrey,
} from "../../../ExplosionCards";
import { attributesToExplosionParams } from "../../../WebGLFrameBuilder";
import { BLAST_STYLES } from "../passes/fx-pass/BlastStyles";
import { FxBlastPass } from "../passes/fx-pass/FxBlastPass";
import { calculateExplosionDurationMs } from "../passes/fx-pass/FxShockwavePass";
import { createRenderSettings } from "../RenderSettings";

const SIZE = EXPLOSION_CARDS.size;

/**
 * The moment (0 to 1) each style is shown at, chosen by eye. One that isn't
 * here is shown as for reduced motion (BlastStyle.stillAge).
 */
const BEST_AGE: Partial<Record<NewExplosionStyle, number>> = {
  shockwaveRing: 0.45, // the ring and its echo, apart
  pixelsSlam: 0.25, // before a warhead's breaks up
  pixelsSurge: 0.25, // later, a warhead has a ragged hole in the middle
  boil: 0.45,
  whorl: 0.55, // the ribbon has almost all come out
  shatter: 0.45, // the pieces are clearly apart, and all there
  fireworksWillow: 0.55, // its trails hang
};

// Every bomb is drawn the same size, at one of the styles' art pixels (2 tiles)
// to a pixel of the picture: the blocks stay sharp.
const ART_PIXEL = 2; // tiles
/** Or Pixels' blocks would be too small to tell from a dithered disc. */
const PIXELS_BLOCK = 2 * ART_PIXEL;
/** Tiles from the middle of a picture to its edge. */
const RADIUS = (SIZE / 2) * ART_PIXEL;
/** How far the solid part of Pixels reaches; its loose blocks fly past it. */
const PIXELS_SOLID_RADIUS = RADIUS * 0.6;

const GREY_HEX = EXPLOSION_CARDS.greys.map(
  (grey) => `#${grey.toString(16).padStart(2, "0").repeat(3)}`,
);

/** A square as WebGL reads it, turned upright and snapped to the greys. */
export function cardPixels(read: Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  const square = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    const from = (SIZE - 1 - y) * SIZE * 4;
    for (let x = 0; x < SIZE; x++) {
      const at = from + x * 4;
      if (read[at + 3] < 128) continue;
      const grey = EXPLOSION_CARDS.greys[nearestGrey(read[at])];
      square.set([grey, grey, grey, 255], (y * SIZE + x) * 4);
    }
  }
  return square;
}

/** What the game would push for an item with the default settings. */
function cardParams(type: NewExplosionStyle, bomb: NukeExplosionType) {
  const params = attributesToExplosionParams({
    type,
    nukeType: bomb,
    colors: GREY_HEX,
    transitionSpeed: 0, // or the greys would blend into each other
    hold: 0, // Impact would shift the moment
  } as unknown as NukeExplosionAttributes);
  return {
    ...params,
    maxRadius: RADIUS,
    ...(isPixelsStyle(type) ? { thickness: PIXELS_BLOCK } : {}),
    ...("pixelSize" in params ? { pixelSize: ART_PIXEL } : {}),
  };
}

const nextFrame = () => new Promise<void>((done) => setTimeout(done, 16));

/** Draws the sheet on a canvas, with a WebGL context of its own. */
export async function drawExplosionCardSheet(): Promise<HTMLCanvasElement> {
  const sheet = document.createElement("canvas");
  sheet.width = SIZE * EXPLOSION_CARD_STYLES.length;
  sheet.height = SIZE * EXPLOSION_CARDS.bombs.length;
  const square = document.createElement("canvas");
  square.width = square.height = SIZE;
  const gl = square.getContext("webgl2", { premultipliedAlpha: false });
  const context = sheet.getContext("2d");
  if (!gl || !context) throw new Error("Card pictures need WebGL2");

  const settings = createRenderSettings();
  settings.fx.redrawnExplosions = true;
  const pass = new FxBlastPass(gl, settings, () => false, false);
  // One world tile is half a pixel, with the blast's tile in the middle.
  const zoom = 1 / ART_PIXEL;
  const scale = (2 * zoom) / SIZE;
  const middle = RADIUS;
  const camera = new Float32Array([
    ...[scale, 0, 0],
    ...[0, -scale, 0],
    ...[-(middle + 0.5) * scale, (middle + 0.5) * scale, 1],
  ]);
  const read = new Uint8Array(SIZE * SIZE * 4);
  try {
    for (const [row, bomb] of EXPLOSION_CARDS.bombs.entries()) {
      for (const [column, type] of EXPLOSION_CARD_STYLES.entries()) {
        if (!offersBomb(effectStyle("nukeExplosion", type)!, bomb)) continue;
        pass.prepare(type, bomb);
        while (pass.isPending(type, bomb)) {
          await nextFrame();
          pass.tick();
        }
        pass.clear();
        const params = cardParams(type, bomb);
        const age = BEST_AGE[type] ?? BLAST_STYLES[type].stillAge;
        pass.setTimeFn(() => age * calculateExplosionDurationMs(params, 1000));
        const damageRadius = isPixelsStyle(type) ? PIXELS_SOLID_RADIUS : RADIUS;
        if (!pass.push(middle, middle, bomb, damageRadius, 0, params))
          throw new Error(`Couldn't draw ${type} for ${bomb}`);
        pass.tick();
        pass.drawSheet(camera, zoom);
        gl.viewport(0, 0, SIZE, SIZE);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        pass.draw(camera);
        gl.readPixels(0, 0, SIZE, SIZE, gl.RGBA, gl.UNSIGNED_BYTE, read);
        const pixels = cardPixels(read);
        context.putImageData(
          new ImageData(pixels, SIZE, SIZE),
          column * SIZE,
          row * SIZE,
        );
      }
    }
  } finally {
    pass.dispose();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return sheet;
}

/**
 * Draws the sheet and downloads it, with a file that says what is in each row and
 * column. Both go in resources/atlases/. ExplosionCards.test.ts reads the second, so
 * that a list changed without a new picture can't go unnoticed. The browser may ask
 * whether this page can save more than one file: without a yes only the picture comes.
 */
export async function saveExplosionCardSheet(): Promise<void> {
  const sheet = await drawExplosionCardSheet();
  const { bombs, styles } = EXPLOSION_CARDS;
  const order = `${JSON.stringify({ bombs, styles }, null, 2)}\n`;
  download("explosion-cards.png", sheet.toDataURL("image/png"));
  download(
    "explosion-cards-meta.json",
    `data:application/json,${encodeURIComponent(order)}`,
  );
}

function download(name: string, url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
}
