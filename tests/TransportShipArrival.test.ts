import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { BoatRetreatExecution } from "@openfront/engine/execution/BoatRetreatExecution";
import { TransportShipExecution } from "@openfront/engine/execution/TransportShipExecution";
import { Game, Player, Unit } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";

let game: Game;
let player: Player;
let boat: Unit;

/** Sends 1000 troops by boat from one shore to a far one. */
beforeEach(async () => {
  game = await setup("ocean_and_land", { instantBuild: true }, [
    new PlayerInfo("player", PlayerType.Human, "player", "player"),
  ]);
  player = game.player("player");
  const shores: number[] = [];
  game.forEachTile((t) => {
    if (game.isLand(t) && game.isShore(t)) shores.push(t);
  });
  player.conquer(shores[0]);
  player.addTroops(5000);
  const target = shores
    .reverse()
    .find((t) => player.canBuild(UnitType.TransportShip, t) !== false)!;
  game.addExecution(new TransportShipExecution(player, target, 1000));
  game.executeNextTick();
  game.executeNextTick();
  [boat] = player.units(UnitType.TransportShip);
});

/** Runs until the boat is gone and returns the troops it gave back. */
function troopsReturned(): number {
  const before = player.troops();
  for (let i = 0; i < 500 && boat.isActive(); i++) game.executeNextTick();
  expect(boat.isActive()).toBe(false);
  return player.troops() - before;
}

test("a boat landing on a tile already taken keeps all its troops", () => {
  player.conquer(boat.targetTile()!);
  expect(troopsReturned()).toBe(1000);
});

test("a retreating boat still loses a quarter of its troops", () => {
  game.addExecution(new BoatRetreatExecution(player, boat.id()));
  expect(troopsReturned()).toBe(750);
});
