import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { UnitGrid } from "@openfront/engine-lib/game/UnitGrid";
import { TrainExecution } from "@openfront/engine/execution/TrainExecution";
import { Game, Unit } from "@openfront/engine/game/Game";
import { Railroad } from "@openfront/engine/game/Railroad";
import { TrainStation } from "@openfront/engine/game/TrainStation";
import { snapshotGame } from "@openfront/engine/snapshot/GameSnapshot";
import { setup } from "../../util/Setup";
import { restoreTestGame, roundTrip } from "../../util/Snapshot";
import { executeTicks } from "../../util/utils";

const MAP = "big_plains";
const CELL_EDGE_X = 100;

/**
 * A train run by the game on a long straight rail across the x=100 edge
 * between unit grid cells, with one carriage destroyed (as by a nuke) while
 * the engine runs on.
 */
async function damagedTrain() {
  const game = await setup(MAP, { instantBuild: true }, [
    new PlayerInfo("p1", PlayerType.Human, null, "p1"),
  ]);
  const player = game.player("p1");
  const railTiles: TileRef[] = [];
  for (let x = 60; x <= 190; x++) railTiles.push(game.ref(x, 50));
  railTiles.forEach((t) => player.conquer(t));
  const [a, b] = [railTiles[0], railTiles[railTiles.length - 1]].map(
    (t) => new TrainStation(game, player.buildUnit(UnitType.City, t, {})),
  );
  const net = game.railNetwork();
  net.stationManager().addStation(a);
  net.stationManager().addStation(b);
  const rail = new Railroad(a, b, railTiles, 1);
  a.addRailroad(rail);
  b.addRailroad(rail);

  const exec = new TrainExecution(net, player, a, b, 3);
  game.addExecution(exec);
  executeTicks(game, 1);
  const units = player.units(UnitType.Train);
  expect(units.length).toBeGreaterThan(2);

  const victim = units[units.length - 1];
  const victimTile = victim.tile();
  victim.delete(true);
  const survivors = player.units(UnitType.Train);
  return { game, exec, victim, victimTile, survivors };
}

/** Ticks until every surviving train unit has crossed into the next cell. */
function runPastCellEdge(game: Game, survivors: Unit[]) {
  for (let i = 0; i < 100; i++) {
    if (survivors.every((u) => game.x(u.tile()) >= CELL_EDGE_X)) return;
    executeTicks(game, 1);
  }
  throw new Error("train never crossed the cell edge");
}

function gridHolds(game: Game, unitId: number): boolean {
  const grid = (game as unknown as { unitGrid: UnitGrid<Unit> }).unitGrid;
  return grid
    .snapshot((u) => u.id())
    .some((cell) => cell.some(([, ids]) => ids.includes(unitId)));
}

function trainTiles(game: Game): Map<number, TileRef> {
  return new Map(game.units(UnitType.Train).map((u) => [u.id(), u.tile()]));
}

describe("deleted units and the unit grid", () => {
  test("a damaged train saved mid-trip loads and runs on without its dead car", async () => {
    const { game, exec, victim, victimTile, survivors } = await damagedTrain();
    runPastCellEdge(game, survivors);
    expect(exec.isActive()).toBe(true);
    expect(victim.tile()).toBe(victimTile);
    expect(gridHolds(game, victim.id())).toBe(false);

    const { restored } = await roundTrip(game, MAP);
    const before = trainTiles(restored);
    expect([...before.keys()].sort()).toEqual(
      survivors.map((u) => u.id()).sort(),
    );
    expect(gridHolds(restored, victim.id())).toBe(false);

    executeTicks(restored, 3);
    const after = trainTiles(restored);
    expect(after.size).toBe(before.size);
    for (const [id, tile] of before) expect(after.get(id)).not.toBe(tile);
    expect(gridHolds(restored, victim.id())).toBe(false);
  });

  test("a save that already holds a dead car in its grid still loads", async () => {
    const { game, victim, survivors } = await damagedTrain();
    runPastCellEdge(game, survivors);
    // What a save from before the fix holds: the dead car left in the grid.
    (game as unknown as { unitGrid: UnitGrid<Unit> }).unitGrid.addUnit(victim);
    expect(gridHolds(game, victim.id())).toBe(true);

    const restored = await restoreTestGame(snapshotGame(game), MAP);
    expect(gridHolds(restored, victim.id())).toBe(false);
    expect(restored.units(UnitType.Train).length).toBe(survivors.length);

    const before = trainTiles(restored);
    executeTicks(restored, 3);
    const after = trainTiles(restored);
    for (const [id, tile] of before) expect(after.get(id)).not.toBe(tile);
    expect(gridHolds(restored, victim.id())).toBe(false);
  });
});
