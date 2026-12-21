import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  GameUpdateType,
  UnitUpdate,
} from "@openfront/engine-api/game/GameUpdates";
import { MissileSiloExecution } from "@openfront/engine/execution/MissileSiloExecution";
import { NukeExecution } from "@openfront/engine/execution/NukeExecution";
import { Game, Player, Unit } from "@openfront/engine/game/Game";
import { snapshotGame } from "@openfront/engine/snapshot/GameSnapshot";
import {
  decodeSnapshotValue,
  encodeSnapshotValue,
} from "@openfront/engine/snapshot/SnapshotCodec";
import { setup } from "../util/Setup";
import { restoreTestGame, roundTrip } from "../util/Snapshot";

// Far enough that no bomb lands while the silo's launches are being checked.
const SILO = { x: 50, y: 100 };
const TARGET = { x: 150, y: 100 };
const MAP = "big_plains";

let game: Game;
let attacker: Player;
let target: TileRef;
let silo: Unit;
/** Per bomb id: the tick it was built (reserved) and the tick it first moved. */
let reserved: Map<number, number>;
let departed: Map<number, number>;

function buildSilo(level: number): Unit {
  const tile = game.ref(SILO.x, SILO.y);
  attacker.conquer(tile);
  const unit = attacker.buildUnit(UnitType.MissileSilo, tile, {});
  unit.placeAtLevel(level);
  game.addExecution(new MissileSiloExecution(unit));
  return unit;
}

/** Runs tick `game.ticks()` and records the bombs built or moving in it. */
function step(): void {
  const tick = game.ticks();
  game.executeNextTick();
  for (const bomb of attacker.units(UnitType.AtomBomb)) {
    if (!reserved.has(bomb.id())) reserved.set(bomb.id(), tick);
    if (!departed.has(bomb.id()) && bomb.tile() !== silo.tile()) {
      departed.set(bomb.id(), tick);
    }
  }
}

function stepUntil(tick: number): void {
  while (game.ticks() < tick) step();
}

/** Orders `count` atom bombs that reserve the silo on tick `tick`. */
function reserveBombs(tick: number, count = 1): void {
  // An execution added now inits on this tick and acts on the next.
  stepUntil(tick - 1);
  for (let i = 0; i < count; i++) {
    game.addExecution(new NukeExecution(UnitType.AtomBomb, attacker, target));
  }
  step();
  step();
}

function bombsReservedAt(tick: number): number[] {
  return [...reserved].filter(([, t]) => t === tick).map(([id]) => id);
}

function departureOf(id: number): number {
  const tick = departed.get(id);
  if (tick === undefined) throw new Error(`bomb ${id} never left`);
  return tick;
}

describe("Missile silo departures", () => {
  beforeEach(async () => {
    game = await setup(MAP, { infiniteGold: true, instantBuild: true }, [
      new PlayerInfo("attacker", PlayerType.Human, "client_a", "attacker"),
      new PlayerInfo("defender", PlayerType.Human, "client_d", "defender"),
    ]);
    attacker = game.player("attacker");
    target = game.ref(TARGET.x, TARGET.y);
    game.player("defender").conquer(target);
    reserved = new Map();
    departed = new Map();
  });

  test("a bomb fired as a tube reloads leaves after the salvo still waiting", () => {
    // 91 tubes: the salvo's last bomb leaves 91 ticks after it is reserved,
    // one tick after the first tube reloads.
    silo = buildSilo(91);
    const start = game.ticks() + 1;
    reserveBombs(start, 91);
    const salvo = bombsReservedAt(start);
    expect(salvo).toHaveLength(91);

    const reload = start + game.config().SiloCooldown();
    reserveBombs(reload);
    const [late] = bombsReservedAt(reload);
    expect(late).toBeDefined();
    stepUntil(reload + 5);

    const salvoDepartures = salvo.map(departureOf);
    expect(Math.max(...salvoDepartures)).toBe(start + 91);
    expect(departureOf(late)).toBe(start + 92);
    expect(new Set([...salvoDepartures, departureOf(late)]).size).toBe(92);
  });

  test("bombs reserved 81 ticks apart after upgrades leave on different ticks", () => {
    silo = buildSilo(1);
    const start = game.ticks();
    for (let i = 0; i < 50; i++) silo.increaseLevel();
    stepUntil(start + 8);
    for (let i = 0; i < 49; i++) silo.increaseLevel();

    reserveBombs(start + 18);
    const [first] = bombsReservedAt(start + 18);
    reserveBombs(start + 99);
    const [second] = bombsReservedAt(start + 99);
    stepUntil(start + 105);

    // The upgrades book 99 departures, so the first bomb leaves at +100.
    expect(departureOf(first)).toBe(start + 100);
    expect(departureOf(second)).toBe(start + 101);
  });

  test("an upgrade still delays launches from tubes that were loaded", () => {
    silo = buildSilo(1);
    const start = game.ticks();
    for (let i = 0; i < 50; i++) silo.increaseLevel();
    expect(silo.isInCooldown()).toBe(false);

    reserveBombs(start + 1);
    const [bomb] = bombsReservedAt(start + 1);
    stepUntil(start + 55);

    expect(departureOf(bomb)).toBe(start + 51);
  });

  test("losing a level keeps the departures already booked", () => {
    silo = buildSilo(3);
    const start = game.ticks() + 1;
    reserveBombs(start, 3);
    silo.decreaseLevel();

    expect(silo.lastDeparture()).toBe(start + 3);
  });

  test("the client is sent the schedule, for its aiming preview", () => {
    silo = buildSilo(3);
    const start = game.ticks() + 1;
    stepUntil(start - 1);
    for (let i = 0; i < 3; i++) {
      game.addExecution(new NukeExecution(UnitType.AtomBomb, attacker, target));
    }
    game.executeNextTick();
    const updates = game.executeNextTick()[GameUpdateType.Unit] as UnitUpdate[];

    const siloUpdates = updates.filter((u) => u.id === silo.id());
    expect(siloUpdates[siloUpdates.length - 1].lastDeparture).toBe(start + 3);
    expect(silo.lastDeparture()).toBe(start + 3);
    const bomb = updates.find((u) => u.unitType === UnitType.AtomBomb);
    expect(bomb?.lastDeparture).toBeUndefined();
  });

  test("the schedule survives a snapshot", async () => {
    silo = buildSilo(5);
    reserveBombs(game.ticks() + 1, 5);

    const { restored } = await roundTrip(game, MAP);
    const restoredSilo = restored
      .player("attacker")
      .units(UnitType.MissileSilo)[0];

    expect(restoredSilo.lastDeparture()).toBe(silo.lastDeparture());
  });

  test("a snapshot from before the stored schedule rebuilds it from the queue", async () => {
    silo = buildSilo(5);
    const start = game.ticks() + 1;
    reserveBombs(start, 3);

    // Rewrite the silo's record as the previous Unit layout (v1).
    const root = decodeSnapshotValue(snapshotGame(game)) as {
      units: { v: number; d: Record<string, unknown> }[];
    };
    const record = root.units.find((u) => u.d.type === UnitType.MissileSilo)!;
    expect(record.v).toBe(2);
    record.v = 1;
    delete record.d.lastDeparture;

    game = await restoreTestGame(encodeSnapshotValue(root), MAP);
    attacker = game.player("attacker");
    silo = attacker.units(UnitType.MissileSilo)[0];
    expect(silo.lastDeparture()).toBe(start + 3);

    // A bomb reserved after the restore still waits behind those on the pad.
    reserveBombs(start + 2);
    const [late] = bombsReservedAt(start + 2);
    stepUntil(start + 8);

    const waiting = bombsReservedAt(start).map(departureOf);
    expect(waiting.sort((a, b) => a - b)).toEqual([
      start + 1,
      start + 2,
      start + 3,
    ]);
    expect(departureOf(late)).toBe(start + 4);
  });
});
