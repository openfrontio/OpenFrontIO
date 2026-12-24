/**
 * Heightmap export (docs/ScenarioEditor.md, "Terrain"): the document's
 * terrain as a PNG that heightmap import reads back to the same terrain
 * (imageTerrain in engine-lib/mapgen).
 */

import { downloadBlob } from "../replay/ReplayExport";
import { IMPASSABLE, type ScenarioDocument, WATER } from "./ScenarioDocument";

/**
 * The RGBA of `doc`'s terrain, one pixel per tile: water transparent,
 * impassable black, land grey at 140 + 2 × its elevation, which
 * imageTerrain reads from the blue channel.
 */
export function heightmapImage(
  doc: ScenarioDocument,
): Uint8ClampedArray<ArrayBuffer> {
  const { terrain } = doc;
  const rgba = new Uint8ClampedArray(terrain.length * 4);
  for (let t = 0, p = 0; t < terrain.length; t++, p += 4) {
    const b = terrain[t];
    if (b === WATER) continue;
    rgba[p + 3] = 255;
    if (b === IMPASSABLE) continue;
    const v = 140 + 2 * (b & 0x1f);
    rgba[p] = v;
    rgba[p + 1] = v;
    rgba[p + 2] = v;
  }
  return rgba;
}

/** Downloads `doc`'s terrain as `<name>.png`. */
export async function downloadHeightmap(doc: ScenarioDocument): Promise<void> {
  const canvas = new OffscreenCanvas(doc.width, doc.height);
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("no 2d canvas");
  ctx.putImageData(
    new ImageData(heightmapImage(doc), doc.width, doc.height),
    0,
    0,
  );
  const blob = await canvas.convertToBlob({ type: "image/png" });
  downloadBlob(blob, `${doc.meta.name}.png`);
}
