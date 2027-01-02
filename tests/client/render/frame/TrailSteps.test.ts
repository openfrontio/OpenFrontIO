/**
 * How far along its path each tile of a line is, a nuke's or a boat's. Bands, the fades
 * and how strong the line is all follow from it.
 */

import { describe, expect, it } from "vitest";
import { TrailManager } from "../../../../src/client/render/frame/TrailManager";
import {
  FIRST_BOAT_SLOT,
  MAX_NUKE_PATHS,
  NUKE_TRAIL_TILES,
  TrailPaths,
  WAKE_TILES,
} from "../../../../src/client/render/frame/TrailPaths";
import type { UnitState } from "../../../../src/client/render/types";
import {
  UT_ATOM_BOMB,
  UT_MIRV_WARHEAD,
  UT_TRANSPORT,
} from "../../../../src/client/render/types";

const W = 400;
const H = 200;
const OWNER = 7;
const PLAIN_OWNER = 8;
const LOOK = {
  style: "trailWrap",
  params: [16],
  colors: [[1, 0, 0]],
  lineColors: [[1, 0, 0]],
};

type Tile = readonly [x: number, y: number];
const ref = ([x, y]: Tile) => y * W + x;

function world() {
  const trails = new TrailManager(W, H);
  const paths = new TrailPaths(W, "nuke", NUKE_TRAIL_TILES);
  paths.setLook(OWNER, LOOK);
  const boats = new TrailPaths<true>(W, "boat", WAKE_TILES);
  const units = new Map<number, UnitState>();
  let now = 0;
  return {
    trails,
    paths,
    boats,
    /** A tick in which these units are at a tile. The others are gone. */
    tick(
      at: Record<number, Tile>,
      type: string = UT_ATOM_BOMB,
      ownerID = OWNER,
    ) {
      for (const id of units.keys()) if (!at[id]) units.delete(id);
      for (const [key, tile] of Object.entries(at)) {
        const id = Number(key);
        const lastPos = units.get(id)?.pos ?? ref(tile);
        const unit = { id, unitType: type, ownerID, pos: ref(tile), lastPos };
        units.set(id, unit as UnitState);
      }
      const ids = [...units.keys()];
      trails.clearDirtyRows();
      paths.update(units, ids, ++now);
      boats.update(units, ids, now);
      trails.update(units, ids, paths, boats);
    },
    /** [slot, distance] of a tile. */
    at(tile: Tile) {
      const steps = trails.getTrailSteps()!;
      return [steps.slotAt(ref(tile)), steps.distanceAt(ref(tile))];
    },
  };
}

describe("trail steps", () => {
  it("are only made for a nuke with a path", () => {
    const w = world();
    w.tick({ 1: [10, 10] }, UT_TRANSPORT);
    w.tick({ 1: [12, 10] }, UT_TRANSPORT);
    w.tick({ 2: [10, 20] }, UT_ATOM_BOMB, PLAIN_OWNER);
    w.tick({ 2: [20, 20] }, UT_ATOM_BOMB, PLAIN_OWNER);
    w.tick({ 3: [10, 30] }, UT_MIRV_WARHEAD);
    w.tick({ 3: [20, 30] }, UT_MIRV_WARHEAD);
    expect(w.trails.getTrailSteps()).toBeNull();
    w.tick({ 4: [10, 40] });
    expect(w.trails.getTrailSteps()).not.toBeNull();
  });

  it("count tiles sailed, up to where the boat is", () => {
    const w = world();
    w.boats.setLook(OWNER, true);
    const route: Tile[] = [
      [10, 10],
      [11, 10],
      [11, 11],
      [12, 12], // at an angle: 1.4 tiles
      [13, 12],
      [13, 13],
    ];
    for (const tile of route) w.tick({ 1: tile }, UT_TRANSPORT);
    expect(route.map((tile) => w.at(tile))).toEqual(
      [0, 1, 2, 3, 4, 5].map((distance) => [FIRST_BOAT_SLOT, distance]),
    );
    expect(w.boats.get(1)!.headDist).toBeCloseTo(4 + Math.SQRT2, 6);
  });

  it("keep two boats apart, the newer one on top, also once it has landed", () => {
    const w = world();
    w.boats.setLook(OWNER, true);
    for (let i = 0; i < 20; i++)
      w.tick({ 1: [30 + i, 50], 2: [40, 30 + i] }, UT_TRANSPORT);
    // The second gets to the first one's line later than the first did.
    for (let i = 20; i < 30; i++)
      w.tick({ 1: [30 + i, 50], 2: [40, 30 + i] }, UT_TRANSPORT);
    const [first, second] = [1, 2].map((id) => w.boats.get(id)!.slot);
    expect(second).not.toBe(first);
    expect(w.at([40, 50])).toEqual([second, 20]);
    expect(w.at([39, 50])).toEqual([first, 9]);
    w.tick({ 1: [60, 50] }, UT_TRANSPORT);
    expect(w.at([40, 49])).toEqual([0, 0]);
    // The first still claims it, but not with the slot that will go to another boat.
    expect(w.at([40, 50])).toEqual([0, 0]);
    expect(w.trails.getTrailState()[ref([40, 50])]).toBe(OWNER);
    expect(w.at([39, 50])).toEqual([first, 9]);
  });

  it("are those of the boat that came last, also of two in one tick", () => {
    const w = world();
    w.boats.setLook(OWNER, true);
    for (let i = 0; i <= 5; i++)
      w.tick({ 1: [30 + i, 50], 2: [40 - i, 50] }, UT_TRANSPORT);
    const second = w.boats.get(2)!.slot;
    expect(w.at([35, 50])).toEqual([second, 5]);
    const tile = ref([35, 50]);
    const { changed } = w.trails.getTrailSteps()!;
    expect(changed).toContain(tile);
    expect(w.trails.changedTiles).toContain(tile);
  });

  it("have no boat on tiles from before its player had a wake", () => {
    const w = world();
    for (let i = 0; i < 5; i++) w.tick({ 1: [30 + i, 50] }, UT_TRANSPORT);
    expect(w.trails.getTrailSteps()).toBeNull();
    w.boats.setLook(OWNER, true);
    for (let i = 5; i < 9; i++) w.tick({ 1: [30 + i, 50] }, UT_TRANSPORT);
    expect(w.at([33, 50])).toEqual([0, 0]);
    expect(w.at([38, 50])[0]).toBe(FIRST_BOAT_SLOT);
  });

  it("count tiles flown, also at an angle", () => {
    const w = world();
    const route: Tile[] = [
      [10, 10],
      [18, 16], // 10 tiles
      [26, 22],
      [46, 22], // 20 more
      [56, 22],
    ];
    for (const tile of route) w.tick({ 1: tile });
    expect(w.at([10, 10])).toEqual([1, 0]);
    expect(w.at([14, 13])).toEqual([1, 5]);
    expect(w.at([18, 16])).toEqual([1, 10]);
    expect(w.at([26, 22])).toEqual([1, 20]);
    expect(w.at([33, 22])).toEqual([1, 27]);
    // As far as the missile is drawn from.
    expect(w.at([46, 22])).toEqual([1, 40]);
    expect(w.at([47, 22])).toEqual([0, 0]);
    expect(w.paths.get(1)!.headDist).toBe(40);
  });

  it("keep two nukes of one player apart, the newer one on top", () => {
    const w = world();
    w.tick({ 1: [10, 50] });
    w.tick({ 1: [30, 50], 2: [50, 20] });
    w.tick({ 1: [90, 50], 2: [50, 40] });
    w.tick({ 1: [110, 50], 2: [50, 70] });
    w.tick({ 1: [120, 50], 2: [50, 80] });
    expect(w.at([40, 50])).toEqual([1, 30]);
    // Both passed here; the second one a tick later.
    expect(w.at([50, 50])).toEqual([2, 30]);
    // The change is sent on, though the owner of the tile is the same.
    expect(w.trails.changedTiles).toContain(ref([50, 50]));
    expect(w.at([60, 50])).toEqual([1, 50]);
  });

  it("leave nothing for the next path with the same slot", () => {
    const w = world();
    w.tick({ 1: [10, 50], 2: [50, 20] });
    w.tick({ 1: [90, 50], 2: [50, 40] });
    w.tick({ 1: [100, 50], 2: [50, 80] });
    w.tick({ 1: [110, 50], 2: [50, 90] });
    expect(w.at([50, 50])[0]).toBe(2);
    // The second is gone: at once from the map, and later its slot is free.
    w.tick({ 1: [120, 50] });
    expect(w.at([50, 30])).toEqual([0, 0]);
    expect(w.trails.getTrailState()[ref([50, 30])]).toBe(0);
    // The first still claims the tile where they crossed, but not with that slot.
    expect(w.at([50, 50])).toEqual([0, 0]);
    expect(w.trails.changedTiles).toContain(ref([50, 50]));
    expect(w.trails.getTrailState()[ref([50, 50])]).not.toBe(0);
    for (let x = 130; x < 390; x += 10) w.tick({ 1: [x, 50] });
    w.tick({ 1: [390, 50], 3: [10, 150] });
    expect(w.paths.get(3)!.slot).toBe(2);
    const steps = w.trails.getTrailSteps()!;
    const left = [...steps.refs()].filter((ref) => steps.slotAt(ref) === 2);
    expect(left.length).toBe(1); // its first tile
  });

  it("leave nothing of the path that a boat had before it jumped", () => {
    const w = world();
    w.boats.setLook(OWNER, true);
    // Three boats. The third goes, so a lower slot is free by the time of the jump.
    w.tick({ 3: [10, 150] }, UT_TRANSPORT);
    w.tick({ 3: [11, 150], 2: [40, 45], 1: [30, 50] }, UT_TRANSPORT);
    for (let i = 1; i <= 40; i++)
      w.tick({ 2: [40, 45 + Math.min(i, 30)], 1: [30 + i, 50] }, UT_TRANSPORT);
    const before = w.boats.get(1)!.slot;
    expect(w.at([40, 50])).toEqual([before, 10]);
    w.tick({ 2: [40, 75], 1: [90, 50] }, UT_TRANSPORT);
    expect(w.boats.get(1)!.slot).toBeLessThan(before);
    w.tick({ 2: [40, 75], 1: [91, 50] }, UT_TRANSPORT);
    expect(w.at([91, 50])).toEqual([w.boats.get(1)!.slot, 1]);

    // Another boat gets the old slot, and goes over the line from before the jump.
    w.tick({ 2: [40, 75], 1: [91, 50], 4: [45, 45] }, UT_TRANSPORT);
    expect(w.boats.get(4)!.slot).toBe(before);
    for (let i = 1; i <= 10; i++)
      w.tick({ 2: [40, 75], 1: [91, 50], 4: [45, 45 + i] }, UT_TRANSPORT);
    const steps = w.trails.getTrailSteps()!;
    const ofTheFourth = () =>
      [...steps.refs()].filter((ref) => steps.slotAt(ref) === before);
    const line = Array.from({ length: 11 }, (_, i) => ref([45, 45 + i]));
    expect(ofTheFourth().sort((a, b) => a - b)).toEqual(line);

    // The one that jumped lands: nothing of it is left, and nothing of others is gone.
    w.tick({ 2: [40, 75], 4: [45, 55] }, UT_TRANSPORT);
    expect(w.at([40, 50])).toEqual([0, 0]);
    expect(w.trails.getTrailState()[ref([40, 50])]).toBe(OWNER);
    expect(ofTheFourth().sort((a, b) => a - b)).toEqual(line);
  });

  it("start again at 0 after a jump, also in the same slot", () => {
    const w = world();
    w.boats.setLook(OWNER, true);
    for (let i = 0; i <= 20; i++) w.tick({ 1: [30 + i, 50] }, UT_TRANSPORT);
    w.tick({ 1: [90, 50] }, UT_TRANSPORT);
    w.tick({ 1: [91, 50] }, UT_TRANSPORT);
    expect(w.boats.get(1)!.slot).toBe(FIRST_BOAT_SLOT);
    expect(w.at([91, 50])).toEqual([FIRST_BOAT_SLOT, 1]);
    // No tile is further along the path than the boat is.
    expect(w.at([45, 50])).toEqual([0, 0]);
    expect(w.trails.getTrailState()[ref([45, 50])]).toBe(OWNER);
  });

  it("are cleared where another line goes over them", () => {
    const w = world();
    w.tick({ 1: [10, 50] });
    w.tick({ 1: [90, 50] });
    w.tick({ 1: [100, 50] });
    const boat = { id: 9, unitType: UT_TRANSPORT, ownerID: 3 };
    const units = new Map([
      [9, { ...boat, pos: ref([40, 50]), lastPos: ref([40, 50]) } as UnitState],
      [1, { id: 1, unitType: UT_ATOM_BOMB, ownerID: OWNER } as UnitState],
    ]);
    w.trails.update(units, [9], w.paths);
    expect(w.trails.getTrailState()[ref([40, 50])]).toBe(3);
    expect(w.at([40, 50])).toEqual([0, 0]);
  });

  it("start again after a reset", () => {
    const w = world();
    w.tick({ 1: [10, 50] });
    w.tick({ 1: [90, 50] });
    w.tick({ 1: [100, 50] });
    w.trails.reset();
    w.paths.reset();
    expect([...w.trails.getTrailSteps()!.refs()]).toEqual([]);
  });

  it("say which tiles changed, and only tiles with a path", () => {
    const w = world();
    const changed = () => [...w.trails.getTrailSteps()!.changed];
    w.tick({ 1: [10, 50] });
    w.tick({ 1: [13, 50] });
    w.tick({ 1: [16, 50] });
    expect(changed()).toEqual([11, 12, 13].map((x) => ref([x, 50])));
    w.tick({ 1: [16, 50] });
    w.tick({ 1: [16, 50] });
    expect(changed()).toEqual([]);
    // Gone: each tile once more, and nothing is kept.
    w.tick({});
    expect(changed().sort()).toEqual(
      [10, 11, 12, 13, 14, 15, 16].map((x) => ref([x, 50])),
    );
    expect([...w.trails.getTrailSteps()!.refs()]).toEqual([]);
    // The warheads of a MIRV have no path.
    w.tick({ 5: [10, 80] }, UT_MIRV_WARHEAD);
    w.tick({ 5: [60, 80] }, UT_MIRV_WARHEAD);
    w.tick({ 5: [90, 80] }, UT_MIRV_WARHEAD);
    expect(w.trails.changedTiles.length).toBeGreaterThan(40);
    expect(changed()).toEqual([]);
  });

  it("leave today's line when there are too many paths", () => {
    const w = world();
    const at = (x: number) =>
      Object.fromEntries(
        Array.from({ length: MAX_NUKE_PATHS + 5 }, (_, i) => [
          i + 1,
          [x, i % H] as Tile,
        ]),
      );
    w.tick(at(10));
    w.tick(at(20));
    expect(w.paths.getPaths().length).toBe(MAX_NUKE_PATHS);
    expect(Math.max(...w.paths.getPaths().map(({ slot }) => slot))).toBe(
      MAX_NUKE_PATHS,
    );
  });
});
