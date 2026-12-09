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

const MAP = "big_plains";

/**
 * A train on a straight rail across the x=100 edge between unit grid cells,
 * so its cars change cell on the way.
 */
async function trainAcrossCells() {
  const game = await setup(MAP, { instantBuild: true }, [
    new PlayerInfo("p1", PlayerType.Human, null, "p1"),
  ]);
  const player = game.player("p1");
  const railTiles: TileRef[] = [];
  for (let x = 80; x <= 130; x++) railTiles.push(game.ref(x, 50));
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
  exec.init(game, 0);
  const cars = player.units(UnitType.Train);
  expect(cars.length).toBeGreaterThan(2);
  return { game, exec, cars };
}

function gridHolds(game: Game, unit: Unit): boolean {
  const grid = (game as unknown as { unitGrid: UnitGrid<Unit> }).unitGrid;
  return grid
    .snapshot((u) => u.id())
    .some((cell) => cell.some(([, ids]) => ids.includes(unit.id())));
}

describe("deleted units and the unit grid", () => {
  test("a train car destroyed mid-trip stays out of the grid and the save loads", async () => {
    const { game, exec, cars } = await trainAcrossCells();
    // A nuke takes out the last car while the engine runs on.
    const victim = cars[cars.length - 1];
    const tile = victim.tile();
    victim.delete(true);

    for (let t = 1; t < 40 && exec.isActive(); t++) exec.tick(t);

    expect(victim.tile()).toBe(tile);
    expect(gridHolds(game, victim)).toBe(false);
    const { restored } = await roundTrip(game, MAP);
    expect(restored.units(UnitType.Train).length).toBe(
      game.units(UnitType.Train).length,
    );
  });

  test("a save that already holds a deleted unit in its grid still loads", async () => {
    const { game, cars } = await trainAcrossCells();
    // What a save from before the fix holds: a deleted car left in the grid.
    const victim = cars[cars.length - 1];
    victim.delete(true);
    (game as unknown as { unitGrid: UnitGrid<Unit> }).unitGrid.addUnit(victim);
    expect(gridHolds(game, victim)).toBe(true);

    const restored = await restoreTestGame(snapshotGame(game), MAP);
    expect(gridHolds(restored, victim)).toBe(false);
    expect(restored.units(UnitType.Train).length).toBe(cars.length - 1);
  });
});
