// GrosFront: airports, cargo planes, paratroopers and fighter jets.
import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { AirportExecution } from "@openfront/engine/execution/AirportExecution";
import { CargoPlaneExecution } from "@openfront/engine/execution/CargoPlaneExecution";
import { FighterJetExecution } from "@openfront/engine/execution/FighterJetExecution";
import { ParatrooperExecution } from "@openfront/engine/execution/ParatrooperExecution";
import { PlayerExecution } from "@openfront/engine/execution/PlayerExecution";
import { Game, Player, Unit } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";
import { expectSnapshotRoundTrip } from "./util/Snapshot";
import { executeTicks } from "./util/utils";

let game: Game;
let p1: Player;
let p2: Player;

/** Give `player` a filled square of land centred on (cx, cy). */
function claim(player: Player, cx: number, cy: number, r: number): void {
  for (let x = cx - r; x <= cx + r; x++) {
    for (let y = cy - r; y <= cy + r; y++) {
      player.conquer(game.ref(x, y));
    }
  }
}

function airport(player: Player, x: number, y: number): Unit {
  const a = player.buildUnit(UnitType.Airport, game.ref(x, y), {});
  game.addExecution(new AirportExecution(a));
  return a;
}

describe("Airport", () => {
  beforeEach(async () => {
    game = await setup("big_plains", { instantBuild: true }, [
      new PlayerInfo("one", PlayerType.Human, null, "p1"),
      new PlayerInfo("two", PlayerType.Human, null, "p2"),
    ]);
    p1 = game.player("p1");
    p2 = game.player("p2");
    claim(p1, 30, 30, 10);
    claim(p2, 110, 30, 10);
  });

  test("each airport costs more, up to a cap", () => {
    const cost = () => game.unitInfo(UnitType.Airport).cost(game, p1);
    expect(cost()).toBe(750_000n);
    p1.addGold(100_000_000n);
    p1.buildUnit(UnitType.Airport, game.ref(30, 30), {});
    expect(cost()).toBe(1_500_000n);
    for (let i = 0; i < 6; i++) {
      p1.buildUnit(UnitType.Airport, game.ref(25 + i, 25), {});
    }
    expect(cost()).toBe(3_000_000n);
  });

  test("range grows with level", () => {
    const config = game.config();
    expect(config.airportRange(2)).toBeGreaterThan(config.airportRange(1));
    expect(config.airportRange(3)).toBeGreaterThan(config.airportRange(2));
  });

  test("builds only on its owner's land", () => {
    p1.addGold(10_000_000n);
    expect(p1.canBuild(UnitType.Airport, game.ref(30, 30))).not.toBe(false);
    expect(p1.canBuild(UnitType.Airport, game.ref(110, 30))).toBe(false);
  });

  test("a cargo plane pays both airports' owners", () => {
    game.config().cargoPlaneSpawnRate = () => 1;
    airport(p1, 30, 30);
    airport(p2, 110, 30);
    executeTicks(game, 120);
    expect(p1.gold()).toBeGreaterThan(0n);
    expect(p2.gold()).toBeGreaterThan(0n);
  });

  test("no cargo plane leaves for an airport out of range", () => {
    game.config().cargoPlaneSpawnRate = () => 1;
    game.config().airportRange = () => 30;
    airport(p1, 30, 30);
    airport(p2, 110, 30);
    executeTicks(game, 60);
    expect(game.unitCount(UnitType.CargoPlane)).toBe(0);
    expect(p1.gold()).toBe(0n);
  });

  test("no cargo plane leaves under embargo", () => {
    game.config().cargoPlaneSpawnRate = () => 1;
    airport(p1, 30, 30);
    airport(p2, 110, 30);
    p1.addEmbargo(p2, false);
    p2.addEmbargo(p1, false);
    executeTicks(game, 60);
    expect(game.unitCount(UnitType.CargoPlane)).toBe(0);
  });

  test("paratroopers land in range and take the tile", () => {
    airport(p1, 30, 30);
    p1.addTroops(50_000);
    const dst = game.ref(110, 30);
    game.addExecution(new ParatrooperExecution(p1, dst, 10_000));
    executeTicks(game, 2);
    expect(game.unitCount(UnitType.ParatrooperPlane)).toBe(1);
    executeTicks(game, 60);
    expect(game.unitCount(UnitType.ParatrooperPlane)).toBe(0);
    expect(game.owner(dst)).toBe(p1);
  });

  test("paratroopers cannot be sent out of range", () => {
    game.config().airportRange = () => 30;
    airport(p1, 30, 30);
    p1.addTroops(50_000);
    game.addExecution(new ParatrooperExecution(p1, game.ref(110, 30), 10_000));
    executeTicks(game, 2);
    expect(game.unitCount(UnitType.ParatrooperPlane)).toBe(0);
  });

  test("only a few paratrooper planes fly at once", () => {
    airport(p1, 30, 30);
    p1.addTroops(100_000);
    const max = game.config().paratrooperMaxPlanes();
    for (let i = 0; i < max + 2; i++) {
      game.addExecution(
        new ParatrooperExecution(p1, game.ref(110, 25 + i), 1_000),
      );
    }
    executeTicks(game, 2);
    expect(p1.unitCount(UnitType.ParatrooperPlane)).toBe(max);
  });

  test("a fighter shoots down enemy paratroopers", () => {
    airport(p1, 30, 30);
    airport(p2, 110, 30);
    p1.addTroops(50_000);
    p2.addGold(10_000_000n);
    // Fighter patrols on the paratroopers' path.
    game.addExecution(new FighterJetExecution(p2, game.ref(90, 30)));
    executeTicks(game, 2);
    expect(p2.unitCount(UnitType.FighterJet)).toBe(1);

    const dst = game.ref(110, 30);
    game.addExecution(new ParatrooperExecution(p1, dst, 10_000));
    executeTicks(game, 80);
    expect(game.unitCount(UnitType.ParatrooperPlane)).toBe(0);
    expect(game.owner(dst)).toBe(p2);
  });

  test("a fighter hijacks an enemy cargo plane and cashes it in", () => {
    const a1 = airport(p1, 30, 30);
    const a2 = airport(p2, 110, 30);
    p2.addGold(10_000_000n);
    game.addExecution(new FighterJetExecution(p2, game.ref(60, 30)));
    executeTicks(game, 2);
    const before1 = p1.gold();
    const before2 = p2.gold();
    game.addExecution(new CargoPlaneExecution(p1, a1, a2));
    executeTicks(game, 150);
    expect(game.unitCount(UnitType.CargoPlane)).toBe(0);
    // Only the hijacker is paid.
    expect(p1.gold()).toBe(before1);
    expect(p2.gold()).toBeGreaterThan(before2);
  });

  test("a fighter leaves friendly planes alone", () => {
    airport(p1, 30, 30);
    p1.addTroops(50_000);
    p1.addGold(10_000_000n);
    game.addExecution(new FighterJetExecution(p1, game.ref(60, 30)));
    executeTicks(game, 2);
    expect(p1.unitCount(UnitType.FighterJet)).toBe(1);
    const dst = game.ref(110, 30);
    game.addExecution(new ParatrooperExecution(p1, dst, 10_000));
    executeTicks(game, 80);
    expect(game.owner(dst)).toBe(p1);
  });

  test("a fighter crashes when its last airport is gone", () => {
    const a = airport(p2, 110, 30);
    p2.addGold(10_000_000n);
    game.addExecution(new FighterJetExecution(p2, game.ref(100, 30)));
    executeTicks(game, 2);
    expect(p2.unitCount(UnitType.FighterJet)).toBe(1);
    a.delete();
    executeTicks(game, 2);
    expect(p2.unitCount(UnitType.FighterJet)).toBe(0);
  });

  test("snapshot round-trips with planes in the air", async () => {
    // No config overrides here: the restored game gets a fresh config.
    const a1 = airport(p1, 30, 30);
    const a2 = airport(p2, 110, 30);
    game.addExecution(new CargoPlaneExecution(p1, a1, a2));
    p1.addTroops(50_000);
    p2.addGold(10_000_000n);
    game.addExecution(new FighterJetExecution(p2, game.ref(90, 30)));
    game.addExecution(new ParatrooperExecution(p1, game.ref(110, 30), 10_000));
    executeTicks(game, 12);
    expect(game.unitCount(UnitType.ParatrooperPlane)).toBe(1);
    expect(game.unitCount(UnitType.CargoPlane)).toBeGreaterThan(0);
    await expectSnapshotRoundTrip(game, "big_plains", 30);
  });
});

// The enclosure rule hands a pocket with no coast and no free land around it to
// the one player surrounding it, whatever the troops inside. A drop deep in
// enemy land is exactly that, so the landing zone is shielded for a while.
describe("Paratrooper beachhead", () => {
  const DROP = [100, 60] as const;

  beforeEach(async () => {
    game = await setup("big_plains", { instantBuild: true }, [
      new PlayerInfo("one", PlayerType.Human, null, "p1"),
      new PlayerInfo("two", PlayerType.Human, null, "p2"),
    ]);
    p1 = game.player("p1");
    p2 = game.player("p2");
    claim(p1, 30, 30, 10);
    // 40 tiles of enemy land on every side of the drop, and a defender with
    // enough troops that the landing force cannot fight its way out.
    claim(p2, DROP[0], DROP[1], 40);
    p2.addTroops(50_000_000);
    airport(p1, 30, 30);
    p1.addTroops(50_000);
    // The real game runs this for every player from spawn.
    game.addExecution(new PlayerExecution(p1));
  });

  /** Fly the drop and run `ticks` more, long enough for several cluster passes. */
  function dropAndWait(ticks: number): number {
    const drop = game.ref(DROP[0], DROP[1]);
    game.addExecution(new ParatrooperExecution(p1, drop, 10_000));
    executeTicks(game, ticks);
    return drop;
  }

  test("the landing zone is not taken back at once", () => {
    const drop = dropAndWait(200);
    expect(game.owner(drop)).toBe(p1);
  });

  test("it is taken back once the shield has run out", () => {
    game.config().paratrooperBeachheadTicks = () => 100;
    const drop = dropAndWait(100);
    expect(game.owner(drop)).toBe(p1);
    executeTicks(game, 200);
    expect(game.owner(drop)).toBe(p2);
  });

  test("the shield covers the drop's pocket, not any other of the player's", () => {
    // A second pocket of p1 deep in p2's land, nowhere near the drop.
    const elsewhere = game.ref(70, 40);
    claim(p1, 70, 40, 1);
    dropAndWait(200);
    expect(game.owner(game.ref(DROP[0], DROP[1]))).toBe(p1);
    expect(game.owner(elsewhere)).toBe(p2);
  });

  test("it survives a snapshot taken while it is shielded", async () => {
    dropAndWait(60);
    expect(game.owner(game.ref(DROP[0], DROP[1]))).toBe(p1);
    await expectSnapshotRoundTrip(game, "big_plains", 30);
  });
});
