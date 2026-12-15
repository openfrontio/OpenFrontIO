import { GameMapImpl } from "@openfront/engine-lib/game/GameMapImpl";
import { AStar } from "@openfront/engine/pathfinding/algorithms/AStar";
import {
  AStarRail,
  RailAdapter,
} from "@openfront/engine/pathfinding/algorithms/AStar.Rail";
import { describe, expect, it } from "vitest";
import { createGameMap, L, W } from "./_fixtures";

const IMPASSABLE = 31;

// Island A (cols 0-2), a 4-wide channel rail can't cross, island B
// (cols 7-9), a 3-wide strait it can, island C (col 13).
function islands(): GameMapImpl {
  const row = [L, L, L, W, W, W, W, L, L, L, W, W, W, L];
  const map = createGameMap({
    width: row.length,
    height: 4,
    grid: [...row, ...row, ...row, ...row],
  });
  map.setMagnitude(map.ref(1, 1), IMPASSABLE);
  map.setMagnitude(map.ref(8, 2), IMPASSABLE);
  return map;
}

function unfiltered(map: GameMapImpl): AStar {
  return new AStar({ adapter: new RailAdapter(map) });
}

function expectSameAsUnfiltered(map: GameMapImpl): {
  found: number;
  none: number;
} {
  const rail = new AStarRail(map);
  const plain = unfiltered(map);
  const n = map.width() * map.height();
  let found = 0;
  let none = 0;
  for (let from = 0; from < n; from++) {
    for (let to = 0; to < n; to++) {
      const path = rail.findPath(from, to);
      expect(path).toEqual(plain.findPath(from, to));
      if (path === null) none++;
      else found++;
    }
  }
  return { found, none };
}

describe("AStarRail", () => {
  it("answers every query as the unfiltered search does", () => {
    const { found, none } = expectSameAsUnfiltered(islands());
    expect(found).toBeGreaterThan(0);
    expect(none).toBeGreaterThan(0);
  });

  it("finds no path across the wide channel, and one across the strait", () => {
    const map = islands();
    const rail = new AStarRail(map);
    expect(rail.findPath(map.ref(0, 0), map.ref(9, 0))).toBeNull();
    expect(rail.findPath(map.ref(9, 0), map.ref(13, 0))).not.toBeNull();
    // An impassable goal is stepped into; an impassable start goes nowhere.
    expect(rail.findPath(map.ref(9, 2), map.ref(8, 2))).not.toBeNull();
    expect(rail.findPath(map.ref(8, 2), map.ref(9, 2))).toBeNull();
  });

  it("searches from the sources on the goal's side", () => {
    const map = islands();
    const goal = map.ref(9, 3);
    const from = [map.ref(0, 0), map.ref(7, 0)];
    const path = new AStarRail(map).findPath(from, goal);
    expect(path).not.toBeNull();
    expect(path).toEqual(unfiltered(map).findPath(from, goal));
  });

  it("sees terrain written after its first search", () => {
    const map = islands();
    const rail = new AStarRail(map);
    const from = map.ref(0, 0);
    const to = map.ref(9, 0);
    expect(rail.findPath(from, to)).toBeNull();

    // Fill the channel's top row with land.
    for (let x = 3; x <= 6; x++) {
      map.setTerrainByte(map.ref(x, 0), map.terrainByte(map.ref(0, 0)));
    }
    expect(rail.findPath(from, to)).not.toBeNull();
    expectSameAsUnfiltered(map);

    // A shoreline bit alone joins the channel's water too.
    const split = islands();
    const splitRail = new AStarRail(split);
    expect(splitRail.findPath(from, to)).toBeNull();
    split.setShorelineBit(split.ref(4, 3));
    split.setShorelineBit(split.ref(5, 3));
    expect(splitRail.findPath(from, to)).not.toBeNull();
    expectSameAsUnfiltered(split);
  });
});
