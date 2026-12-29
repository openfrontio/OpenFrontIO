/**
 * How much of the map each of the scenario's nations holds, and where on it
 * to write its name. The game works both out as it ticks, and the editor
 * never does, so it counts the document instead.
 */

import { IMPASSABLE, type ScenarioDocument, WATER } from "../ScenarioDocument";

export interface NationLand {
  tiles: number;
  /** Of the land a nation could own, from 0 to 1. */
  share: number;
  /**
   * The middle of the widest part of its land, in tiles, and about how far
   * its land reaches from there; null for a nation with none.
   */
  centre: { x: number; y: number; reach: number } | null;
}

/** How many samples the search for each centre takes of the map, about. */
const SAMPLES = 250_000;

/** Each nation's land, in the document's order. */
export function nationLand(
  doc: Pick<
    ScenarioDocument,
    "width" | "height" | "terrain" | "owners" | "nations"
  >,
  samples = SAMPLES,
): NationLand[] {
  const { width, height, terrain, owners } = doc;
  const n = doc.nations.length;
  // Every edit counts again, over up to 25M tiles: these loops stay bare.
  const tiles = new Uint32Array(n + 1);
  const first = new Uint32Array(n + 1);
  for (let t = 0; t < owners.length; t++) {
    const o = owners[t];
    if (tiles[o]++ === 0) first[o] = t;
  }
  let land = 0;
  for (let t = 0; t < terrain.length; t++) {
    const b = terrain[t];
    if (b !== WATER && b !== IMPASSABLE) land++;
  }

  // On a grid coarse enough for any map: how far each sample is from one
  // with another owner, or the map's edge. The furthest is the middle of the
  // nation's widest part, which the average of its tiles may not even be on.
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / samples)));
  const w = Math.max(1, Math.floor(width / step));
  const h = Math.max(1, Math.floor(height / step));
  const half = step >> 1;
  const tileAt = (cx: number, cy: number) =>
    (cy * step + half) * width + cx * step + half;
  const owner = new Uint16Array(w * h);
  const sampled = new Uint32Array(n + 1);
  const sumX = new Float64Array(n + 1);
  const sumY = new Float64Array(n + 1);
  for (let cy = 0, c = 0; cy < h; cy++) {
    for (let cx = 0; cx < w; cx++, c++) {
      const o = owners[tileAt(cx, cy)];
      owner[c] = o;
      sampled[o]++;
      sumX[o] += cx;
      sumY[o] += cy;
    }
  }
  const distance = new Uint16Array(w * h);
  const from = (c: number, other: number) =>
    owner[other] === owner[c] ? distance[other] : 0;
  for (let cy = 0, c = 0; cy < h; cy++) {
    for (let cx = 0; cx < w; cx++, c++) {
      if (owner[c] === 0) continue;
      const edge = cy === 0 || cx === 0 || cx === w - 1;
      distance[c] = edge
        ? 1
        : 1 +
          Math.min(
            from(c, c - 1),
            from(c, c - w - 1),
            from(c, c - w),
            from(c, c - w + 1),
          );
    }
  }
  const best = new Int32Array(n + 1).fill(-1);
  const bestOff = new Float64Array(n + 1);
  for (let cy = h - 1, c = w * h - 1; cy >= 0; cy--) {
    for (let cx = w - 1; cx >= 0; cx--, c--) {
      const o = owner[c];
      if (o === 0) continue;
      const edge = cy === h - 1 || cx === 0 || cx === w - 1;
      const back = edge
        ? 1
        : 1 +
          Math.min(
            from(c, c + 1),
            from(c, c + w + 1),
            from(c, c + w),
            from(c, c + w - 1),
          );
      if (back < distance[c]) distance[c] = back;
      // On a tie, the one nearest the average of them all.
      const dx = cx - sumX[o] / sampled[o];
      const dy = cy - sumY[o] / sampled[o];
      const off = dx * dx + dy * dy;
      const d = distance[c];
      const was = best[o] === -1 ? 0 : distance[best[o]];
      if (d > was || (d === was && off < bestOff[o])) {
        best[o] = c;
        bestOff[o] = off;
      }
    }
  }

  return doc.nations.map((_, i) => {
    const o = i + 1;
    const share = land === 0 ? 0 : tiles[o] / land;
    if (tiles[o] === 0) return { tiles: 0, share, centre: null };
    const c = best[o];
    // So little land that no sample landed on it.
    const t = c === -1 ? first[o] : tileAt(c % w, Math.floor(c / w));
    return {
      tiles: tiles[o],
      share,
      centre: {
        x: t % width,
        y: Math.floor(t / width),
        reach: c === -1 ? 0.5 : distance[c] * step,
      },
    };
  });
}
