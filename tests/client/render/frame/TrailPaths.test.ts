import { PathFinding } from "@openfront/engine/pathfinding/PathFinder";
import { describe, expect, it, vi } from "vitest";
import { SAMPLE_FLOATS } from "../../../../src/client/render/frame/SpiralTrails";
import {
  type BoatPathUse,
  boatPaths,
  MAX_NUKE_PATHS,
  NUKE_TRAIL_TILES,
  pathBetweenTicks,
  type TrailPath,
  TrailPaths,
  WAKE_TILES,
} from "../../../../src/client/render/frame/TrailPaths";
import type { UnitState } from "../../../../src/client/render/types";
import {
  UT_ATOM_BOMB,
  UT_MIRV,
  UT_MIRV_WARHEAD,
  UT_TRADE_SHIP,
  UT_TRANSPORT,
} from "../../../../src/client/render/types";
import { createGame, L, W as WATER } from "../../../core/pathfinding/_fixtures";

const W = 1000;
const OWNER = 7;

type Tile = readonly [x: number, y: number];

const LOOK = {
  style: "trailWrap",
  params: [16],
  colors: [[1, 0, 0]],
  lineColors: [[1, 0, 0]],
};

const ref = ([x, y]: Tile) => y * W + x;

/** The parts of a unit that TrailPaths reads. */
function unit(id: number, unitType: string, at: Tile, from = at): UnitState {
  return {
    id,
    unitType,
    ownerID: OWNER,
    pos: ref(at),
    lastPos: ref(from),
  } as UnitState;
}

/** A game with one kind of path, a tick at a time. */
function world(kind: "boat" | "nuke", keep: number) {
  const paths = new TrailPaths(W, kind, keep);
  paths.setLook(OWNER, LOOK);
  let tick = 100;
  return {
    paths,
    tick(...units: UnitState[]) {
      paths.update(
        new Map(units.map((u) => [u.id, u])),
        units.map((u) => u.id),
        ++tick,
      );
      return paths.getPaths();
    },
  };
}

/** Move a unit from tile to tile, one a tick. Returns its path. */
function travel(
  w: ReturnType<typeof world>,
  type: string,
  route: readonly Tile[],
  id = 1,
): TrailPath {
  route.forEach((at, i) => w.tick(unit(id, type, at, route[i - 1])));
  return w.paths.getPaths().find((path) => path.id === id)!;
}

function points(path: TrailPath<unknown>) {
  return Array.from({ length: path.sampleCount }, (_, i) => {
    const [x, y, px, py, d] = path.samples.subarray(i * SAMPLE_FLOATS);
    return { x, y, px, py, d };
  });
}

/** Ten tiles a tick to the right, `steps` times. */
const flight = (steps: number, y = 40): Tile[] =>
  Array.from({ length: steps + 1 }, (_, i) => [20 + 10 * i, y]);

const last = <T>(list: readonly T[]): T => list[list.length - 1];

describe("paths of nukes", () => {
  const nukes = () => world("nuke", NUKE_TRAIL_TILES);

  it("end where the missile is drawn from, one step behind it", () => {
    const path = travel(nukes(), UT_ATOM_BOMB, flight(5));
    expect(path.travelled).toBeCloseTo(40);
    expect(path.headDist).toBe(path.travelled);
    expect(path.gone).toBe(false);
    const all = points(path);
    expect(all).toHaveLength(81);
    // In the middle of the tiles.
    expect(all[0]).toMatchObject({ x: 20.5, y: 40.5, d: 0 });
    expect(all[all.length - 1]).toMatchObject({ x: 60.5, y: 40.5, d: 40 });
    for (const p of all) {
      expect(p.px).toBeCloseTo(0);
      expect(p.py).toBeCloseTo(1);
    }
  });

  it("have no kink where two steps meet", () => {
    const path = travel(nukes(), UT_ATOM_BOMB, [
      [20, 40],
      [30, 40],
      [38, 46],
      [44, 54],
      [44, 54],
    ]);
    const all = points(path);
    for (let i = 1; i < all.length; i++) {
      const dot = all[i].px * all[i - 1].px + all[i].py * all[i - 1].py;
      expect(Math.hypot(all[i].px, all[i].py)).toBeCloseTo(1);
      expect(Math.acos(Math.min(1, dot))).toBeLessThan(0.06);
    }
  });

  it("keep only the last 168 tiles", () => {
    const path = travel(nukes(), UT_ATOM_BOMB, flight(60));
    const all = points(path);
    expect(path.travelled).toBeCloseTo(590);
    expect(all[0].d).toBeLessThanOrEqual(590 - NUKE_TRAIL_TILES);
    expect(all[0].d).toBeGreaterThan(590 - NUKE_TRAIL_TILES - 1);
    expect(all[0].x).toBeCloseTo(20.5 + all[0].d);
    expect(all[all.length - 1].d).toBeCloseTo(590);
  });

  it("outlive their nuke by 168 tiles of travel, then go", () => {
    const w = nukes();
    const path = travel(w, UT_ATOM_BOMB, flight(20));
    expect(path.travelled).toBeCloseTo(190);
    // Its last step, which the missile was still being shown making.
    w.tick();
    expect(path).toMatchObject({ gone: true, travelled: 200, headDist: 200 });
    expect(last(points(path)).x).toBeCloseTo(220.5);
    for (let i = 1; i < 17; i++) {
      expect(w.tick()).toEqual([path]);
      expect(path.headDist).toBeCloseTo(200 + 10 * i);
      expect(path.travelled).toBeCloseTo(200);
    }
    expect(w.tick()).toHaveLength(0);
  });

  it("go at once for a nuke that never left", () => {
    const w = nukes();
    travel(w, UT_ATOM_BOMB, [[20, 40]]);
    expect(w.tick()).toHaveLength(0);
  });

  it("age by the time that passed", () => {
    const paths = new TrailPaths(W, "nuke", NUKE_TRAIL_TILES);
    paths.setLook(OWNER, LOOK);
    flight(5).forEach((at, i, all) => {
      const u = unit(1, UT_ATOM_BOMB, at, all[i - 1]);
      paths.update(new Map([[1, u]]), [1], 10 + i);
    });
    paths.update(new Map(), [], 16);
    paths.update(new Map(), [], 19);
    expect(paths.getPaths()[0].headDist).toBeCloseTo(50 + 3 * 10);
  });

  it("follow a MIRV but none of its warheads", () => {
    const w = nukes();
    expect(travel(w, UT_MIRV, flight(3), 1)).toBeDefined();
    expect(travel(w, UT_MIRV_WARHEAD, flight(3), 2)).toBeUndefined();
    expect(travel(w, UT_TRANSPORT, flight(3), 3)).toBeUndefined();
  });

  it("keep the look that the owner had at launch", () => {
    const w = nukes();
    const all = flight(4);
    const path = travel(w, UT_ATOM_BOMB, flight(3));
    const other = { ...LOOK, style: "trailLine" };
    w.paths.setLook(OWNER, other);
    w.tick(unit(1, UT_ATOM_BOMB, all[4], all[3]));
    expect(path.look).toBe(LOOK);
    expect(w.paths.get(1)).toBe(path);
    expect(travel(w, UT_ATOM_BOMB, flight(3), 2).look).toBe(other);
    expect(w.paths.get(3)).toBeUndefined();
  });

  it.each([
    ["nuke", UT_ATOM_BOMB, MAX_NUKE_PATHS],
    ["boat", UT_TRANSPORT, 300],
  ] as const)("%s: how many there can be", (kind, type, most) => {
    const w = world(kind, 20);
    const all = Array.from({ length: 300 }, (_, i) =>
      unit(i + 1, type, [50, 50], [50, 50]),
    );
    const paths = w.tick(...all);
    expect(paths.length).toBe(most);
    expect(new Set(paths.map(({ slot }) => slot)).size).toBe(most);
    // A boat never has the slot of a nuke.
    const slots = paths.map(({ slot }) => slot);
    expect(Math.min(...slots)).toBe(kind === "nuke" ? 1 : MAX_NUKE_PATHS + 1);
    expect(Math.max(...slots)).toBe(Math.min(...slots) + most - 1);
  });

  it("start in mid-flight when the look comes late", () => {
    const w = nukes();
    w.paths.setLook(OWNER, null);
    const all = flight(8);
    for (let i = 0; i < 4; i++) {
      expect(w.tick(unit(1, UT_ATOM_BOMB, all[i], all[i - 1]))).toHaveLength(0);
    }
    w.paths.setLook(OWNER, LOOK);
    const [path] = w.tick(unit(1, UT_ATOM_BOMB, all[4], all[3]));
    expect(path).toMatchObject({ headDist: 0, travelled: 0 });
    w.tick(unit(1, UT_ATOM_BOMB, all[5], all[4]));
    expect(points(path)[0]).toMatchObject({
      x: all[3][0] + 0.5,
      y: all[3][1] + 0.5,
      d: 0,
    });
    expect(path.travelled).toBeCloseTo(10);
  });

  it("run out in the usual time after a short last step", () => {
    // A nuke that is shot down right at its target was last seen making a step of
    // whatever was left. Its trail must not age by that.
    const ticksLeft = (last: number) => {
      const w = nukes();
      const all = flight(20);
      const [x, y] = all[20];
      const path = travel(w, UT_ATOM_BOMB, [...all, [x + last, y]]);
      let ticks = 0;
      while (w.tick().length > 0 && ticks < 500) {
        ticks++;
        expect(path.speed).toBeCloseTo(10);
      }
      expect(path.travelled).toBeCloseTo(200 + last);
      return ticks;
    };
    const usual = ticksLeft(10);
    expect(usual).toBeLessThan(18);
    for (const last of [1, 3, 7]) expect(ticksLeft(last)).toBe(usual);
  });

  it("say how far they go on in a tick, also with a short last step", () => {
    const w = nukes();
    const xs = [20, 30, 40, 50, 53];
    let next: number | null = null;
    xs.forEach((x, i) => {
      const from: Tile = [xs[Math.max(0, i - 1)], 40];
      const [path] = w.tick(unit(1, UT_ATOM_BOMB, [x, 40], from));
      if (next !== null) expect(path.headDist).toBeCloseTo(next);
      expect(path.speed).toBeCloseTo(x - from[0]);
      next = path.headDist + path.speed;
    });
    // Gone: it goes on by its longest step from where it hit.
    for (let i = 0; i < 4; i++) {
      const [path] = w.tick();
      expect(path.headDist).toBeCloseTo(next!);
      expect(path.speed).toBeCloseTo(10);
      next = path.headDist + path.speed;
    }
  });

  it("have the points of the step that is being made, as they will be", () => {
    const w = world("nuke", 60);
    // It turns a little each tick.
    const route = Array.from({ length: 30 }, (_, i): Tile => [
      40 + 9 * i,
      40 + Math.round(0.4 * i * i),
    ]);
    let ahead: number[][] = [];
    route.forEach((at, i) => {
      const [path] = w.tick(unit(1, UT_ATOM_BOMB, at, route[i - 1]));
      const { sampleCount, aheadCount, samples } = path;
      const flat = (from: number, to: number) =>
        [...samples.subarray(from * SAMPLE_FLOATS, to * SAMPLE_FLOATS)].map(
          (v) => Math.round(v * 1000) / 1000,
        );
      // The last step's points are now the path's own last ones.
      const [was] = ahead;
      if (was && i > 1) {
        const count = was.length / SAMPLE_FLOATS;
        expect(flat(sampleCount - count, sampleCount)).toEqual(was);
      }
      ahead = [flat(sampleCount, sampleCount + aheadCount)];
      if (i > 0) expect(aheadCount).toBeGreaterThan(17);
    });
    w.tick(); // it arrives
    const [path] = w.paths.getPaths();
    expect(path.aheadCount).toBe(0);
    expect(path.gone).toBe(true);
  });

  it("have a clock that stops with the game and runs on after the nuke", () => {
    const w = world("nuke", 60);
    const step = (x: number) => unit(1, UT_ATOM_BOMB, [x + 10, 40], [x, 40]);
    const seen = [40, 50, 60].map((x) => w.tick(step(x))[0].ticks);
    seen.push(w.tick()[0].ticks, w.tick()[0].ticks);
    expect(seen).toEqual([0, 1, 2, 3, 4]);
    // The same tick again: a paused game.
    const u = step(60);
    const paths = new TrailPaths(W, "nuke", 60);
    paths.setLook(OWNER, LOOK);
    for (const tick of [7, 8, 8, 8]) paths.update(new Map([[1, u]]), [1], tick);
    expect(paths.get(1)!.ticks).toBe(1);
  });

  it("go over from tick to tick without a jump", () => {
    const w = world("nuke", 60);
    const at = (path: TrailPath, progress: number) => {
      const { headDist, travelled, ticks } = pathBetweenTicks(
        ...([path, progress, null] as const),
      );
      return { headDist, travelled, ticks };
    };
    let last: ReturnType<typeof at> | null = null;
    for (let i = 0; i < 9; i++) {
      // It arrives with a short step, and is gone from the seventh tick on.
      const from = 40 + 10 * i;
      const to = i === 5 ? from + 4 : from + 10;
      const [path] =
        i < 6 ? w.tick(unit(1, UT_ATOM_BOMB, [to, 40], [from, 40])) : w.tick();
      if (last !== null) expect(at(path, 0)).toEqual(last);
      last = at(path, 1);
      expect(at(path, 0.5).headDist).toBe(
        (at(path, 0).headDist + last.headDist) / 2,
      );
    }
    expect(last).toEqual({ headDist: 84, travelled: 54, ticks: 9 });
  });

  it("don't go on while a nuke waits or jumps", () => {
    const w = nukes();
    const path = travel(w, UT_ATOM_BOMB, flight(4));
    w.tick(unit(1, UT_ATOM_BOMB, [60, 40], [60, 40]));
    expect(path.speed).toBe(0);
    w.tick(unit(1, UT_ATOM_BOMB, [560, 40], [60, 40]));
    expect(path.speed).toBe(0);
  });

  it("know where a nuke is going, also after a short step", () => {
    const w = nukes();
    const path = travel(w, UT_ATOM_BOMB, [
      ...[20, 26, 32, 38].map((x, i): Tile => [x, 40 + 8 * i]),
      ...([
        [39, 64],
        [39, 64],
      ] as const),
    ]);
    // A single tile to the side would be 53 degrees off.
    expect(path.headingX).toBeCloseTo(0.6, 1);
    expect(path.headingY).toBeCloseTo(0.8, 1);
  });

  it("are only for owners who are on", () => {
    const w = nukes();
    w.paths.setLook(OWNER, null);
    expect(travel(w, UT_ATOM_BOMB, flight(3))).toBeUndefined();
    w.paths.setLook(OWNER, LOOK);
    const path = travel(w, UT_ATOM_BOMB, flight(3), 2);
    w.paths.setLook(OWNER, null);
    const all = flight(5);
    expect(w.tick(unit(2, UT_ATOM_BOMB, all[5], all[4]))).toEqual([path]);
    expect(path.travelled).toBeCloseTo(40);
  });

  it("start again after a jump, and empty on reset", () => {
    const w = nukes();
    travel(w, UT_ATOM_BOMB, flight(5));
    const [before] = w.paths.getPaths();
    w.tick(unit(1, UT_ATOM_BOMB, [510, 40], [500, 40]));
    // Another path of the same unit.
    const [after] = w.paths.getPaths();
    expect(after).not.toBe(before);
    expect(after.id).toBe(before.id);
    expect(after.serial).not.toBe(before.serial);
    const [path, ...rest] = w.paths.getPaths();
    expect(rest).toHaveLength(0);
    expect(path).toMatchObject({ headDist: 0, travelled: 0, sampleCount: 0 });
    w.paths.reset();
    expect(w.paths.getPaths()).toHaveLength(0);
  });

  it("have slots from 1 that are used again once a path is gone", () => {
    const w = nukes();
    const all = flight(40);
    const at = (id: number, i: number) =>
      unit(id, UT_ATOM_BOMB, all[i], all[Math.max(0, i - 1)]);
    w.tick(at(1, 0), at(2, 0));
    w.tick(at(1, 1), at(2, 1));
    expect(w.paths.getPaths().map((p) => p.slot)).toEqual([1, 2]);
    // The first one is gone, but its trail is still there.
    w.tick(at(2, 2), at(3, 0));
    expect(w.paths.getPaths().map((p) => [p.id, p.slot])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    for (let i = 3; i < 22; i++) w.tick(at(2, i), at(3, i));
    w.tick(at(2, 22), at(3, 22), at(4, 0));
    expect(w.paths.getPaths().map((p) => [p.id, p.slot])).toEqual([
      [2, 2],
      [3, 3],
      [4, 1],
    ]);
  });

  // In an update with hundreds of new paths, looking through all slots for each of them
  // takes longer than all the rest. This counts the looks, which no slow computer changes.
  it("look at a slot or two for each new path, also with hundreds at once", () => {
    const w = world("boat", WAKE_TILES);
    let looks = 0;
    const counted = new Proxy([] as boolean[], {
      get(slots, key) {
        if (typeof key === "string" && /^\d+$/.test(key)) looks++;
        return Reflect.get(slots, key);
      },
    });
    Object.assign(w.paths, { slotsTaken: counted });
    const BOATS = 600;
    /** The looks of an update with all boats at `x`, and the slots they have then. */
    const at = (x: number) => {
      looks = 0;
      const boats = Array.from({ length: BOATS }, (_, i) =>
        unit(i + 1, UT_TRANSPORT, [x, i]),
      );
      const slots = w.tick(...boats).map(({ slot }) => slot);
      expect([...slots].sort((a, b) => a - b)).toEqual(
        boats.map((_, i) => MAX_NUKE_PATHS + 1 + i),
      );
      return looks;
    };
    expect(at(10)).toBeGreaterThanOrEqual(BOATS);
    expect(at(11)).toBe(0);
    // All jump: each lets go of its slot, and the next path gets that.
    const again = at(200);
    expect(again).toBeGreaterThanOrEqual(BOATS);
    expect(again).toBeLessThanOrEqual(2 * BOATS);
    w.paths.reset();
    expect(at(10)).toBeLessThanOrEqual(2 * BOATS);
  });

  it("always take the lowest slot that is free, whatever comes and goes", () => {
    const w = world("boat", WAKE_TILES);
    let seed = 3;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const boats = new Map<number, number>();
    let before = new Map<number, number>();
    let most = 0;
    for (let tick = 0, id = 0; tick < 300; tick++) {
      for (const boat of [...boats.keys()])
        if (random() < 0.05) boats.delete(boat);
      for (let n = 0; n < random() * 6; n++) boats.set(++id, tick);
      const paths = w.tick(
        ...[...boats].map(([boat, since]) => {
          // Now and then one jumps, and starts again.
          const jump = boat % 9 === 0 && tick - since > 10 ? 50 : 0;
          const at = (t: number): Tile => [10 + jump + t, boat % 900];
          return unit(boat, UT_TRANSPORT, at(tick - since));
        }),
      );
      const slots = paths.map(({ slot }) => slot);
      expect(new Set(slots).size).toBe(slots.length);
      const now = new Map(paths.map(({ serial, slot }) => [serial, slot]));
      // A new path has no free slot below its own, but for one that became free since.
      const held = new Set([...before.values(), ...slots]);
      for (const [serial, slot] of now) {
        if (before.has(serial)) expect(before.get(serial)).toBe(slot);
        else
          for (let lower = MAX_NUKE_PATHS + 1; lower < slot; lower++)
            expect(held.has(lower)).toBe(true);
      }
      before = now;
      most = Math.max(most, slots.length);
    }
    expect(most).toBeGreaterThan(60);
    w.paths.reset();
    expect(w.tick(unit(1, UT_TRANSPORT, [5, 5]))[0].slot).toBe(
      MAX_NUKE_PATHS + 1,
    );
  });
});

describe("paths of boats", () => {
  const boats = () => world("boat", WAKE_TILES);

  it("keep their owner and look when a boat changes hands", () => {
    const w = boats();
    const NEW_OWNER = 8;
    const other = { ...LOOK, style: "trailLine" };
    const boat = (x: number, ownerID: number): UnitState => ({
      ...unit(1, UT_TRANSPORT, [x, 40]),
      ownerID,
    });
    w.paths.setLook(NEW_OWNER, other);
    const [path] = w.tick(boat(20, OWNER));
    w.tick(boat(21, OWNER));
    expect(w.tick(boat(22, NEW_OWNER))).toEqual([path]);
    expect(w.paths.get(1)).toBe(path);
    expect(path.ownerID).toBe(OWNER);
    expect(path.look).toBe(LOOK);
    expect(path.travelled).toBeCloseTo(2);
    expect(path.speed).toBeCloseTo(1);
  });

  it("can start for a boat's new owner", () => {
    const w = boats();
    const NEW_OWNER = 8;
    w.paths.setLook(OWNER, null);
    w.paths.setLook(NEW_OWNER, LOOK);
    const boat = unit(1, UT_TRANSPORT, [20, 40]);
    expect(w.tick(boat)).toHaveLength(0);
    const [path] = w.tick({ ...boat, ownerID: NEW_OWNER });
    expect(path).toMatchObject({ ownerID: NEW_OWNER, look: LOOK });
  });

  /** A route of steps, repeated for `tiles` tiles. */
  function steps(pattern: readonly Tile[], tiles: number): Tile[] {
    const route: Tile[] = [[300, 300]];
    for (let i = 0; i < tiles; i++) {
      const [x, y] = route[i];
      const [dx, dy] = pattern[i % pattern.length];
      route.push([x + dx, y + dy]);
    }
    return route;
  }
  const E: Tile = [1, 0];
  const S: Tile = [0, 1];
  const SE: Tile = [1, 1];

  function largestTurn(path: TrailPath): number {
    const all = points(path);
    let most = 0;
    for (let i = 1; i < all.length; i++) {
      const dot = all[i].px * all[i - 1].px + all[i].py * all[i - 1].py;
      most = Math.max(most, Math.acos(Math.min(1, dot)));
    }
    return (most * 180) / Math.PI;
  }

  it.each([
    ["one and one", [E, S]],
    ["two and one", [E, E, S]],
    ["three and one", [E, E, E, S]],
    ["five and one", [E, E, E, E, E, S]],
    ["two and two", [E, E, S, S]],
    ["with diagonals", [E, E, SE]],
  ])("are smooth along stairs of %s", (_, pattern) => {
    const w = boats();
    const route = steps(pattern, 60);
    route.forEach((at, i) => {
      const [path] = w.tick(unit(1, UT_TRANSPORT, at, route[i - 1]));
      if (path.sampleCount > 1) expect(largestTurn(path)).toBeLessThan(25);
    });
  });

  /**
   * How far a boat's heading, and the end of its path, turn one way and then back again,
   * in degrees. Around a corner both turn a lot, but only one way.
   */
  function wagging(route: readonly Tile[]) {
    const w = boats();
    const most = { heading: 0, end: 0 };
    const before = { heading: NaN, end: NaN };
    const turned = { heading: 0, end: 0 };
    route.forEach((at, i) => {
      const [path] = w.tick(unit(1, UT_TRANSPORT, at, route[i - 1]));
      // Until ten tiles are behind it, there is less to go by.
      if (path.travelled < 12) return;
      expect(Math.hypot(path.headingX, path.headingY)).toBeCloseTo(1);
      const all = points(path);
      const { px, py } = all[all.length - 1];
      const now = {
        heading: Math.atan2(path.headingY, path.headingX),
        end: Math.atan2(-px, py),
      };
      for (const key of ["heading", "end"] as const) {
        const by = Math.sin(now[key] - before[key]);
        const turn = (Math.asin(by) * 180) / Math.PI;
        before[key] = now[key];
        if (Number.isNaN(turn) || Math.abs(turn) < 0.01) continue;
        if (turn * turned[key] < 0) {
          const back = Math.min(Math.abs(turn), Math.abs(turned[key]));
          most[key] = Math.max(most[key], back);
        }
        turned[key] = turn;
      }
    });
    return most;
  }

  it("have a steady heading on a route that the game finds", () => {
    // Water with two islands, and a boat that goes around both.
    const width = 120;
    const height = 80;
    const isLand = (x: number, y: number) =>
      (x >= 30 && x < 50 && y < 45) || (x >= 70 && x < 85 && y >= 30);
    const grid = Array.from({ length: width * height }, (_, i) =>
      isLand(i % width, Math.floor(i / width)) ? L : WATER,
    );
    const game = createGame({ width, height, grid });
    const found = PathFinding.Water(game).findPath(
      game.ref(5, 8),
      game.ref(112, 71),
    )!;
    const route = found.map((tile): Tile => [game.x(tile), game.y(tile)]);
    expect(route.length).toBeGreaterThan(100);
    const { heading, end } = wagging(route);
    expect(end).toBeGreaterThan(20);
    expect(heading).toBeLessThan(5);
  });

  it.each([
    ["one and one", [E, S]],
    ["two and one", [E, E, S]],
    ["three and one", [E, E, E, S]],
    ["with diagonals", [E, E, SE]],
  ])("have a steady heading along stairs of %s", (_, pattern) => {
    expect(wagging(steps(pattern, 60)).heading).toBeLessThan(5);
  });

  it("have turned their heading ten tiles after a sharp turn", () => {
    const w = boats();
    const there = steps([E], 20);
    const [x, y] = there[20];
    const down = Array.from({ length: 10 }, (_, i): Tile => [x, y + i + 1]);
    const path = travel(w, UT_TRANSPORT, [...there, ...down]);
    expect(path.headingX).toBeCloseTo(0, 1);
    expect(path.headingY).toBeCloseTo(1, 1);
  });

  it("start and end where the boat did", () => {
    const w = boats();
    const route = steps([E, E, S], 12);
    const path = travel(w, UT_TRANSPORT, route);
    const all = points(path);
    expect(all[0]).toMatchObject({ x: 300.5, y: 300.5, d: 0 });
    const [x, y] = route[route.length - 1];
    expect(all[all.length - 1]).toMatchObject({
      x: x + 0.5,
      y: y + 0.5,
      d: 12,
    });
    expect(path.travelled).toBeCloseTo(12);
  });

  it("have a direction everywhere when the boat turns back", () => {
    const w = boats();
    const there = steps([E, E, S], 15);
    const path = travel(w, UT_TRANSPORT, [
      ...there,
      ...[...there].reverse().slice(1),
    ]);
    for (const p of points(path)) {
      expect(Math.hypot(p.px, p.py)).toBeCloseTo(1);
    }
  });

  it("keep only the last 22 tiles, as they were on a longer path", () => {
    const route = steps([E, E, S, E], 90);
    const kept = points(travel(boats(), UT_TRANSPORT, route));
    const whole = points(travel(world("boat", 500), UT_TRANSPORT, route));
    expect(kept[0].d).toBeLessThanOrEqual(90 - WAKE_TILES);
    expect(kept[0].d).toBeGreaterThan(90 - WAKE_TILES - 1);
    expect(kept).toEqual(whole.slice(-kept.length));
  });

  it("outlive their boat by 22 ticks, then go", () => {
    const w = boats();
    const path = travel(w, UT_TRANSPORT, steps([E, S], 40));
    for (let i = 1; i < WAKE_TILES; i++) {
      expect(w.tick()).toEqual([path]);
      expect(path).toMatchObject({ gone: true, travelled: 40 });
      expect(path.headDist).toBeCloseTo(40 + i);
    }
    expect(w.tick()).toHaveLength(0);
  });

  it("start again after a jump of more than three tiles", () => {
    const w = boats();
    const path = travel(w, UT_TRANSPORT, steps([E], 10));
    w.tick(unit(1, UT_TRANSPORT, [313, 300]));
    expect(w.paths.getPaths()).toEqual([path]);
    expect(path.travelled).toBeCloseTo(13);
    w.tick(unit(1, UT_TRANSPORT, [317, 300]));
    expect(w.paths.getPaths()[0]).toMatchObject({ travelled: 0 });
  });

  it("are only for owners who are on", () => {
    const w = boats();
    w.paths.setLook(OWNER, null);
    expect(travel(w, UT_TRANSPORT, steps([E], 5))).toBeUndefined();
  });

  describe("when no owner is on", () => {
    it("look at no boat", () => {
      const paths = new TrailPaths(W, "boat", WAKE_TILES);
      const units = new Map([[1, unit(1, UT_TRANSPORT, [300, 300])]]);
      const get = vi.spyOn(units, "get");
      for (let tick = 1; tick <= 5; tick++) paths.update(units, [1], tick);
      expect(get).not.toHaveBeenCalled();
      expect(paths.getPaths()).toHaveLength(0);
      paths.setLook(OWNER, LOOK);
      paths.update(units, [1], 6);
      expect(get).toHaveBeenCalledOnce();
    });

    it("go on, and age out, if they were there already", () => {
      const w = boats();
      const path = travel(w, UT_TRANSPORT, steps([E], 10));
      w.paths.setLook(OWNER, null);
      w.tick(unit(1, UT_TRANSPORT, [311, 300], [310, 300]));
      expect(path.travelled).toBeCloseTo(11);
      for (let i = 1; i < WAKE_TILES; i++) expect(w.tick()).toEqual([path]);
      expect(w.tick()).toHaveLength(0);
    });

    it("start with a right clock once a look arrives", () => {
      const late = boats();
      late.paths.setLook(OWNER, null);
      const boat = unit(1, UT_TRANSPORT, [300, 300]);
      for (let i = 0; i < 50; i++) late.tick(boat);
      late.paths.setLook(OWNER, LOOK);
      const ticks = [late.tick(boat)[0].ticks, late.tick(boat)[0].ticks];
      const first = boats();
      expect(ticks).toEqual([
        first.tick(boat)[0].ticks,
        first.tick(boat)[0].ticks,
      ]);
    });
  });

  it("are empty after a reset, and start again where the boat is", () => {
    const w = boats();
    travel(w, UT_TRANSPORT, steps([E], 10));
    w.paths.reset();
    expect(w.paths.getPaths()).toHaveLength(0);
    const [path] = w.tick(unit(1, UT_TRANSPORT, [311, 300], [310, 300]));
    expect(path).toMatchObject({ travelled: 0, sampleCount: 0 });
  });

  describe("for a line only", () => {
    const route = steps([E, E, S], 30);
    const sail = (paths: TrailPaths<BoatPathUse>, from: number, to: number) => {
      for (let i = from; i <= to; i++)
        paths.update(
          new Map([[1, unit(1, UT_TRANSPORT, route[i], route[i - 1])]]),
          [1],
          i + 1,
        );
      return paths.get(1)!;
    };

    it("have the distance but no points", () => {
      const [line, wake] = (["line", "wake"] as const).map((use) => {
        const paths = boatPaths(W);
        paths.setLook(OWNER, use);
        return sail(paths, 0, 30);
      });
      expect(line).toMatchObject({ sampleCount: 0, travelled: 30 });
      expect(line.headDist).toBe(wake.headDist);
      expect(line.slot).toBe(wake.slot);
      expect(wake.sampleCount).toBeGreaterThan(40);
    });

    it("get points from where the boat is, once its owner has a wake", () => {
      const paths = boatPaths(W);
      paths.setLook(OWNER, "line");
      sail(paths, 0, 10);
      paths.setLook(OWNER, "wake");
      const path = sail(paths, 11, 15);
      expect(path.travelled).toBe(15);
      const made = points(path);
      expect(made).toHaveLength(11);
      expect(made[0].d).toBe(10);
      expect([made[0].x, made[0].y]).toEqual(route[10].map((v) => v + 0.5));
      expect(last(made).d).toBe(15);
      // And back again, with none left over.
      paths.setLook(OWNER, "line");
      expect(sail(paths, 16, 20).sampleCount).toBe(0);
      paths.setLook(OWNER, "wake");
      expect(points(sail(paths, 21, 22))[0].d).toBe(20);
      // Without a look a boat on its way keeps what it has.
      paths.setLook(OWNER, null);
      expect(last(points(sail(paths, 23, 24))).d).toBe(24);
    });
  });

  it("are for transport boats only", () => {
    const w = boats();
    expect(travel(w, UT_TRADE_SHIP, steps([E], 5), 1)).toBeUndefined();
    expect(travel(w, UT_ATOM_BOMB, steps([E], 5), 2)).toBeUndefined();
  });
});
