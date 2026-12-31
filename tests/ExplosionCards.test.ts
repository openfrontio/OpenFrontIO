/**
 * What a host of the preview package needs to draw the explosion styles' pictures
 * as the Store does: the sheet's layout, and the colours for its greys.
 */

import { NUKE_EXPLOSION_TYPES } from "@openfront/shared/CosmeticSchemas";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import drawnAs from "../resources/atlases/explosion-cards-meta.json";
import { PREVIEW_ASSET_PATHS } from "../src/client/cosmetic-preview/assets";
import {
  EXPLOSION_CARDS,
  explosionInkColors,
} from "../src/client/cosmetic-preview/checks";

describe("the layout of the explosion pictures", () => {
  // The file is saved with the picture. When this fails, don't edit it: press "Save
  // card pictures" in the Effect Editor and put both files in resources/atlases/.
  it("is the order the saved picture was drawn in", () => {
    expect(drawnAs).toEqual({
      bombs: EXPLOSION_CARDS.bombs,
      styles: EXPLOSION_CARDS.styles,
    });
  });

  it("has a row for every bomb", () => {
    expect(EXPLOSION_CARDS.bombs).toEqual(NUKE_EXPLOSION_TYPES);
  });

  it("names a picture the package ships, of that size", () => {
    expect(PREVIEW_ASSET_PATHS).toContain(EXPLOSION_CARDS.path);
    // A PNG's width and height follow its first 16 bytes.
    const png = readFileSync(resolve("resources", EXPLOSION_CARDS.path));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
      EXPLOSION_CARDS.size * EXPLOSION_CARDS.styles.length,
      EXPLOSION_CARDS.size * EXPLOSION_CARDS.bombs.length,
    ]);
  });
});

describe("explosionInkColors", () => {
  it("gives four colours as they are, one for each grey", () => {
    const four = ["#ff0000", "#00ff00", "#0000ff", "#ffff00"];
    expect(explosionInkColors(four)).toEqual(four);
    expect(EXPLOSION_CARDS.greys).toHaveLength(4);
  });

  it("fills in the rest, as the game does", () => {
    expect(explosionInkColors(["#ff0000"])).toEqual([
      "#ff9999",
      "#ff0000",
      "#a60000",
      "#590000",
    ]);
    expect(explosionInkColors(["#ff0000", "#00ff00"])).toEqual([
      "#ff0000",
      "#808000",
      "#00ff00",
      "#007300",
    ]);
    expect(explosionInkColors(["#ff0000", "#00ff00", "#0000ff"])[3]).toBe(
      "#000073",
    );
  });

  it("skips what is no colour, and uses the game's purple when none is left", () => {
    expect(
      explosionInkColors(["nope", "#ff0000", "", null as unknown as string]),
    ).toEqual(explosionInkColors(["#ff0000"]));
    expect(explosionInkColors(["nope"])[1]).toBe("#991aff");
    expect(explosionInkColors([])).toEqual(explosionInkColors(["nope"]));
  });

  it("ignores a fifth colour, and writes any notation as #rrggbb", () => {
    expect(
      explosionInkColors(["#F00", "rgb(0, 255, 0)", "#00f", "#000", "#fff"]),
    ).toEqual(["#ff0000", "#00ff00", "#0000ff", "#000000"]);
  });
});
