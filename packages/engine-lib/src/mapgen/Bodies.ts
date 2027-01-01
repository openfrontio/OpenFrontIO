import { KIND, KIND_LAND, KIND_WATER } from "./TerrainBytes";
import { allLand, allWater, anyImpassable, wordsOf } from "./TerrainWords";

// Stretches of tiles, both ends included.
export interface Runs {
  first: number[];
  last: number[];
}

/**
 * The 4-connected bodies of one kind of terrain, as runs within a row: a map
 * has far fewer of those than tiles.
 */
export interface Bodies extends Runs {
  /** By run: the index of its body's first run, which is the body's id. */
  body: number[];
  size: number[]; // by body, in tiles
  /**
   * By body: its smallest x * h + y. The Go generator scanned by column, and
   * ties still go to the body it would have found first.
   */
  key: number[];
}

export function findBodies(
  terrain: Uint8Array,
  w: number,
  h: number,
  kind: typeof KIND_WATER | typeof KIND_LAND,
): Bodies {
  const words = wordsOf(terrain);
  const first: number[] = [];
  const last: number[] = [];
  const body: number[] = [];
  const size: number[] = [];
  const key: number[] = [];

  // Union-find, flattened at the end.
  const rootOf = (run: number) => {
    while (body[run] !== run) run = body[run] = body[body[run]];
    return run;
  };
  const join = (rootA: number, rootB: number) => {
    const root = Math.min(rootA, rootB);
    const child = Math.max(rootA, rootB);
    body[child] = root;
    size[root] += size[child];
    key[root] = Math.min(key[root], key[child]);
    return root;
  };

  let above = 0; // first run of the previous row that can still touch
  for (let y = 0; y < h; y++) {
    const rowStart = y * w;
    const rowEnd = rowStart + w;
    const firstRunOfRow = first.length;
    let start = skipOtherKinds(terrain, words, kind, rowStart, rowEnd);
    while (start < rowEnd) {
      const end = skipKind(terrain, words, kind, start, rowEnd);
      const run = first.length;
      first.push(start);
      last.push(end - 1);
      body.push(run);
      size.push(end - start);
      key.push((start - rowStart) * h + y);

      while (above < firstRunOfRow && last[above] < start - w) above++;
      let root = run;
      for (let i = above; i < firstRunOfRow && first[i] < end - w; i++) {
        const other = rootOf(i);
        if (other !== root) root = join(root, other);
      }
      start = skipOtherKinds(terrain, words, kind, end, rowEnd);
    }
    above = firstRunOfRow;
  }
  // Roots come first, so one pass is enough.
  for (let run = 0; run < body.length; run++) body[run] = body[body[run]];
  return { first, last, body, size, key };
}

function skipOtherKinds(
  terrain: Uint8Array,
  words: Int32Array,
  kind: number,
  tile: number,
  end: number,
): number {
  const noneOfKind = kind === KIND_WATER ? allLand : allWater;
  const wordsEnd = Math.min(end, words.length * 4);
  for (let t = tile; t < end; t++) {
    if (t % 4 === 0) {
      while (t + 4 <= wordsEnd && noneOfKind(words[t >> 2])) t += 4;
      if (t >= end) return end;
    }
    if (KIND[terrain[t]] === kind) return t;
  }
  return end;
}

function skipKind(
  terrain: Uint8Array,
  words: Int32Array,
  kind: number,
  tile: number,
  end: number,
): number {
  const allOfKind = kind === KIND_WATER ? allWater : allPassableLand;
  const wordsEnd = Math.min(end, words.length * 4);
  for (let t = tile; t < end; t++) {
    if (t % 4 === 0) {
      while (t + 4 <= wordsEnd && allOfKind(words[t >> 2])) t += 4;
      if (t >= end) return end;
    }
    if (KIND[terrain[t]] !== kind) return t;
  }
  return end;
}

function allPassableLand(word: number): boolean {
  return allLand(word) && !anyImpassable(word);
}

export function runsBetween({ first, last }: Runs, total: number): Runs {
  const between: Runs = { first: [], last: [] };
  let start = 0;
  const addUpTo = (end: number) => {
    if (start === end) return;
    between.first.push(start);
    between.last.push(end - 1);
  };
  for (let run = 0; run < first.length; run++) {
    addUpTo(first[run]);
    start = last[run] + 1;
  }
  addUpTo(total);
  return between;
}

/** -1 if there are none. For water this is the ocean. */
export function largestBody({ body, size, key }: Bodies): number {
  let largest = -1;
  for (let id = 0; id < body.length; id++) {
    if (body[id] !== id) continue;
    if (
      largest === -1 ||
      size[id] > size[largest] ||
      (size[id] === size[largest] && key[id] < key[largest])
    ) {
      largest = id;
    }
  }
  return largest;
}
