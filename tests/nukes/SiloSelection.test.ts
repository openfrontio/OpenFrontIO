import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  planLaunches,
  siloLastDeparture,
} from "@openfront/engine-lib/game/SiloLaunch";
import { ConstructionExecution } from "@openfront/engine/execution/ConstructionExecution";
import { NukeExecution } from "@openfront/engine/execution/NukeExecution";
import { Game, Player, Unit } from "@openfront/engine/game/Game";
import { setup } from "../util/Setup";
import { executeTicks } from "../util/utils";

// TestConfig flies every nuke at 4 tiles a tick, so a silo 8 tiles farther
// from the target is 2 ticks of extra flight.
const TARGET = { x: 150, y: 100 };

let game: Game;
let attacker: Player;
let defender: Player;
let target: TileRef;

function silo(x: number, y: number, level: number): Unit {
  attacker.conquer(game.ref(x, y));
  const unit = attacker.buildUnit(UnitType.MissileSilo, game.ref(x, y), {});
  unit.placeAtLevel(level);
  return unit;
}

/** Orders `amount` atom bombs in one click and returns them once built. */
function orderAtomBombs(amount: number): Unit[] {
  game.addExecution(
    new ConstructionExecution(
      attacker,
      UnitType.AtomBomb,
      target,
      undefined,
      amount,
    ),
  );
  // Init the order; it adds the NukeExecutions; they build the bombs.
  executeTicks(game, 3);
  return attacker.units(UnitType.AtomBomb);
}

function launchedFrom(bombs: Unit[], from: Unit): number {
  // A bomb is built on its silo's tile and waits there until it leaves.
  return bombs.filter((bomb) => bomb.tile() === from.tile()).length;
}

describe("Missile silo selection", () => {
  beforeEach(async () => {
    game = await setup(
      "big_plains",
      { infiniteGold: true, instantBuild: true },
      [
        new PlayerInfo("attacker", PlayerType.Human, "client_a", "attacker"),
        new PlayerInfo("defender", PlayerType.Human, "client_d", "defender"),
      ],
    );
    attacker = game.player("attacker");
    defender = game.player("defender");
    target = game.ref(TARGET.x, TARGET.y);
    defender.conquer(target);
  });

  test("a single nuke launches from the nearest ready silo", () => {
    const near = silo(50, 100, 10); // 100 tiles from the target
    silo(50, 108, 10); // 108 tiles

    expect(attacker.canBuild(UnitType.AtomBomb, target)).toBe(near.tile());
  });

  test("a bulk order spreads across silos instead of queuing on the nearest", () => {
    // Either silo alone has the tubes for the whole order.
    const near = silo(50, 100, 10);
    const next = silo(50, 108, 10);

    const bombs = orderAtomBombs(10);

    expect(bombs).toHaveLength(10);
    // Each bomb goes where it lands soonest: the near silo until its queue
    // costs more than the next silo's extra 2 ticks of flight, then both.
    expect(launchedFrom(bombs, near)).toBe(6);
    expect(launchedFrom(bombs, next)).toBe(4);
    // The last bomb leaves 5 ticks after the order, not 9.
    const waits = bombs.map((bomb) => bomb.nukeState().waitTicks);
    expect(Math.max(...waits)).toBe(5);
  });

  test("a nuke skips a nearer silo whose launches are still queued", () => {
    const near = silo(50, 100, 1);
    const next = silo(50, 108, 1);
    // Upgrading adds a tube that counts as just fired, so the near silo's
    // next launch waits behind 8 reservations.
    for (let i = 0; i < 8; i++) near.increaseLevel();
    expect(near.isInCooldown()).toBe(false);

    const [bomb] = orderAtomBombs(1);

    expect(bomb.tile()).toBe(next.tile());
    expect(bomb.nukeState().waitTicks).toBe(0);
  });

  test("nukes stay on the nearest silo while its queue is shorter than the extra flight elsewhere", () => {
    const near = silo(50, 100, 10);
    silo(50, 160, 10); // 60 tiles (15 ticks) farther

    const bombs = orderAtomBombs(10);

    expect(launchedFrom(bombs, near)).toBe(10);
  });

  test("a MIRV launches from the nearest silo even with launches queued there", () => {
    const near = silo(50, 100, 1);
    const next = silo(50, 108, 1);
    for (let i = 0; i < 8; i++) near.increaseLevel();

    // A MIRV leaves at once; it does not queue behind the silo's bombs.
    expect(attacker.canBuild(UnitType.MIRV, target)).toBe(near.tile());
    expect(attacker.canBuild(UnitType.AtomBomb, target)).toBe(next.tile());
  });

  test("planLaunches predicts the silo each nuke of a salvo launches from", () => {
    // What the nation salvo planner relies on.
    const silos = [silo(50, 100, 4), silo(50, 104, 3), silo(46, 112, 2)];
    silos[1].launch(); // one tube already fired on the second silo
    const nukeSpeed = game.config().nukeSpeed(UnitType.AtomBomb);

    // NukeExecutions added now first run next tick.
    const planned = planLaunches(
      game,
      silos.map((unit) => ({
        unit,
        tile: unit.tile(),
        lastDeparture: siloLastDeparture(unit.missileTimerQueue()),
        tubes: unit.level() - unit.missileTimerQueue().length,
      })),
      target,
      game.ticks() + 1,
      nukeSpeed,
    );
    expect(planned).toHaveLength(8);
    for (let i = 0; i < planned.length; i++) {
      game.addExecution(new NukeExecution(UnitType.AtomBomb, attacker, target));
    }
    executeTicks(game, 2);

    const bombs = attacker.units(UnitType.AtomBomb);
    expect(bombs.map((bomb) => bomb.tile())).toEqual(
      planned.map((p) => p.tile),
    );
    // Not just the nearest silo's tubes first.
    expect(new Set(planned.slice(0, 4).map((p) => p.unit))).not.toEqual(
      new Set([silos[0]]),
    );
  });
});
