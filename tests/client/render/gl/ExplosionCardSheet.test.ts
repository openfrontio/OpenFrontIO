/**
 * Drawing the sheet of card pictures, on a recording WebGL context. What the
 * saved file holds is checked in ExplosionCard.test.ts.
 */

import {
  NUKE_EXPLOSION_TYPES,
  type NukeExplosionType,
} from "@openfront/shared/CosmeticSchemas";
import { effectStyle, offersBomb } from "@openfront/shared/EffectSettings";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EXPLOSION_CARDS,
  EXPLOSION_CARD_STYLES,
} from "../../../../src/client/ExplosionCards";
import {
  cardPixels,
  drawExplosionCardSheet,
  saveExplosionCardSheet,
} from "../../../../src/client/render/gl/debug/ExplosionCardSheet";
import { BLAST_STYLES } from "../../../../src/client/render/gl/passes/fx-pass/BlastStyles";
import { fakeBlastGl, readBlast } from "./BlastFixtures";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("cardPixels", () => {
  const SIZE = EXPLOSION_CARDS.size;
  /** A square as WebGL reads it, bottom row first, with one pixel painted. */
  function read(rgba: number[]) {
    const square = new Uint8Array(SIZE * SIZE * 4);
    square.set(rgba);
    return square;
  }
  const bottomLeft = (square: Uint8ClampedArray) => [
    ...square.subarray((SIZE - 1) * SIZE * 4, (SIZE - 1) * SIZE * 4 + 4),
  ];

  it("turns the square the right way up", () => {
    const square = cardPixels(read([255, 255, 255, 255]));
    expect(bottomLeft(square)).toEqual([255, 255, 255, 255]);
    expect([...square.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
  });

  it.each([
    [254, 255],
    [190, 192],
    [129, 128],
    [66, 64],
  ])("takes a level of %i for the grey %i", (level, grey) => {
    const square = cardPixels(read([level, level, level, 255]));
    expect(bottomLeft(square)).toEqual([grey, grey, grey, 255]);
  });

  it("leaves no pixel half see-through", () => {
    expect(bottomLeft(cardPixels(read([64, 64, 64, 127])))).toEqual([
      0, 0, 0, 0,
    ]);
    expect(bottomLeft(cardPixels(read([64, 64, 64, 128])))).toEqual([
      64, 64, 64, 255,
    ]);
  });
});

describe("drawing the sheet", () => {
  /** Lets `make` draw on a recording context. */
  async function record<T>(make: () => Promise<T>) {
    const { gl, state } = fakeBlastGl();
    /** For each square read, the blasts drawn for it. */
    const squares: ReturnType<typeof readBlast>[][] = [];
    let drawsBefore = 0;
    Object.assign(gl, {
      // What was drawn before is wiped, such as a new program's first draw.
      clear: () => (drawsBefore = state.details.length),
      readPixels: () => {
        const drawn = state.details
          .slice(drawsBefore)
          .filter((d) => d.target === null);
        expect(drawn.length).toBeGreaterThan(0);
        const upload = state.uploads[state.uploads.length - 1];
        squares.push(
          drawn.flatMap((d) =>
            Array.from({ length: d.count }, (_, i) =>
              readBlast(upload, d.first + i),
            ),
          ),
        );
      },
    });
    const placed: number[][] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((
      kind: string,
    ) =>
      kind === "webgl2"
        ? gl
        : {
            putImageData: (_image: unknown, x: number, y: number) =>
              placed.push([x, y]),
          }) as unknown as typeof HTMLCanvasElement.prototype.getContext);
    vi.stubGlobal(
      "Image",
      class {
        crossOrigin = "";
        src = "";
        decode = () => Promise.resolve();
      },
    );
    const made = await make();
    return { made, squares, placed };
  }

  const offered = NUKE_EXPLOSION_TYPES.flatMap((bomb) =>
    EXPLOSION_CARD_STYLES.filter((type) =>
      offersBomb(effectStyle("nukeExplosion", type)!, bomb),
    ).map((type): [string, NukeExplosionType] => [type, bomb]),
  );

  it("draws each style for each bomb offered, the same every time", async () => {
    const first = await record(drawExplosionCardSheet);
    expect([first.made.width, first.made.height]).toEqual([
      EXPLOSION_CARDS.size * EXPLOSION_CARD_STYLES.length,
      EXPLOSION_CARDS.size * NUKE_EXPLOSION_TYPES.length,
    ]);
    expect(first.placed).toEqual(
      offered.map(([type, bomb]) => [
        EXPLOSION_CARDS.size *
          (EXPLOSION_CARD_STYLES as readonly string[]).indexOf(type),
        EXPLOSION_CARDS.size * NUKE_EXPLOSION_TYPES.indexOf(bomb),
      ]),
    );
    offered.forEach(([type, bomb], i) => {
      const style = BLAST_STYLES[type as keyof typeof BLAST_STYLES];
      const own = first.squares[i].filter((b) => b.kind === style.kind);
      expect(own, `${type} ${bomb}`).toHaveLength(1);
      expect(own[0].inks.map((ink) => Math.round(ink[0] * 255))).toEqual([
        255, 192, 128, 64,
      ]);
    });

    const second = await record(drawExplosionCardSheet);
    expect(second.squares).toEqual(first.squares);
  }, 30_000);

  it("saves what is in each row and column with it", async () => {
    const saved: Record<string, string> = {};
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved[this.download] = this.href;
    });
    await record(saveExplosionCardSheet);
    expect(Object.keys(saved)).toEqual([
      "explosion-cards.png",
      "explosion-cards-meta.json",
    ]);
    const url = saved["explosion-cards-meta.json"];
    const text = decodeURIComponent(url.slice(url.indexOf(",") + 1));
    expect(JSON.parse(text)).toEqual({
      bombs: EXPLOSION_CARDS.bombs,
      styles: EXPLOSION_CARD_STYLES,
    });
  }, 30_000);
});
