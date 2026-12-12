import {
  Difficulty,
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { NukeMagnitude } from "@openfront/engine-lib/configuration/Config";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { EngineConfig } from "@openfront/engine/configuration/EngineConfig";
import { NationStructureBehavior } from "@openfront/engine/execution/nation/NationStructureBehavior";
import { NukeExecution } from "@openfront/engine/execution/NukeExecution";
import { SAMLauncherExecution } from "@openfront/engine/execution/SAMLauncherExecution";
import { UpgradeStructureExecution } from "@openfront/engine/execution/UpgradeStructureExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";
import { TestConfig } from "./util/TestConfig";

class RealNukesAndSamsConfig extends TestConfig {
  nukeMagnitudes(unitType: UnitType): NukeMagnitude {
    return EngineConfig.prototype.nukeMagnitudes.call(this, unitType);
  }
  nukeSpeed(unitType: UnitType): number {
    return EngineConfig.prototype.nukeSpeed.call(this, unitType);
  }
  samRange(level: number): number {
    return EngineConfig.prototype.samRange.call(this, level);
  }
  defaultNukeTargetableRange(): number {
    return EngineConfig.prototype.defaultNukeTargetableRange.call(this);
  }
}

function conquerRect(
  game: Game,
  player: Player,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  for (let x = x0; x < x1; x++) {
    for (let y = y0; y < y1; y++) {
      player.conquer(game.ref(x, y));
    }
  }
}

interface HydroSetup {
  difficulty: Difficulty;
  millions: number;
  /** The SAM has just fired its missile */
  reloading?: boolean;
  /** Where the bomb lands; the city's tile by default */
  target?: [number, number];
  city?: [number, number];
  samLevel?: number;
  /** Gold the nation gets that many ticks after the launch */
  laterGold?: { tick: number; millions: number };
}

/**
 * A nation holds the bottom-right of the 200x200 all-land map, with a city at
 * (130,130) and a level-1 SAM 85 tiles away at (190,190), out of its range of
 * 70. An attacker's silo in the top-left corner launches a hydrogen bomb at the
 * city, and the nation looks every tick until the bomb is gone.
 */
async function setupHydroAtCity({
  difficulty,
  millions,
  reloading = false,
  target,
  city: cityAt = [130, 130],
  samLevel = 1,
  laterGold,
}: HydroSetup) {
  const silo: [number, number] = [5, 5];
  const game = await setup(
    "big_plains",
    { difficulty },
    [
      new PlayerInfo("nation", PlayerType.Nation, null, "nation"),
      new PlayerInfo("attacker", PlayerType.Human, null, "attacker"),
    ],
    undefined,
    RealNukesAndSamsConfig,
  );
  while (game.inSpawnPhase()) game.executeNextTick();
  const nation = game.player("nation");
  const attacker = game.player("attacker");
  conquerRect(game, nation, 110, 110, 200, 200);
  conquerRect(game, attacker, 0, 0, 10, 10);
  nation.addGold(BigInt(millions) * 1_000_000n);
  attacker.addGold(100_000_000n);
  const city = nation.buildUnit(UnitType.City, game.ref(...cityAt), {});
  const sam = nation.buildUnit(UnitType.SAMLauncher, game.ref(190, 190), {});
  if (samLevel > 1) sam.placeAtLevel(samLevel);
  if (reloading) sam.launch();
  game.addExecution(new SAMLauncherExecution(nation, null, sam));
  attacker.buildUnit(UnitType.MissileSilo, game.ref(...silo), {});
  game.addExecution(
    new NukeExecution(
      UnitType.HydrogenBomb,
      attacker,
      target === undefined ? city.tile() : game.ref(...target),
      null,
    ),
  );
  const structures = new NationStructureBehavior(
    new PseudoRandom(1),
    game,
    nation,
  );
  const upgrades = vi.spyOn(game, "addExecution");

  for (let t = 0; t < 200; t++) {
    if (t === laterGold?.tick) {
      nation.addGold(BigInt(laterGold.millions) * 1_000_000n);
    }
    structures.upgradeSamsAgainstHydros();
    game.executeNextTick();
    if (t > 5 && game.unitCount(UnitType.HydrogenBomb) === 0) break;
  }
  const levels = upgrades.mock.calls
    .map((c) => c[0])
    .filter((e) => e instanceof UpgradeStructureExecution)
    .map((e) => e["amount"] as number);
  return { city, sam, levels };
}

// Each level costs 3M, and a SAM takes 45 ticks to grow into a new level's range
describe("Impossible nations upgrading a SAM under a hydrogen bomb", () => {
  it("buys the fewest levels that shoot the bomb down", async () => {
    const { city, sam, levels } = await setupHydroAtCity({
      difficulty: Difficulty.Impossible,
      millions: 50,
    });

    // Not all 16 its gold buys
    expect(levels).toEqual([5]);
    expect(sam.level()).toBe(6);
    expect(city.isActive()).toBe(true);
  });

  it("doesn't pay for levels whose range grows too slowly to reach the bomb", async () => {
    // Four levels' range of 102 would reach the city, but only after the bomb
    const { city, levels } = await setupHydroAtCity({
      difficulty: Difficulty.Impossible,
      millions: 12,
    });

    expect(levels).toEqual([]);
    expect(city.isActive()).toBe(false);
  });

  it("buys more levels when gold arrives after it found too few could help", async () => {
    const { city, levels } = await setupHydroAtCity({
      difficulty: Difficulty.Impossible,
      millions: 12,
      laterGold: { tick: 3, millions: 50 },
    });

    // One more than at launch: the range has less time to grow
    expect(levels).toEqual([6]);
    expect(city.isActive()).toBe(true);
  });

  it("doesn't pay for levels while the SAM reloads past the bomb's landing", async () => {
    // Its missile is back 90 ticks after firing; new levels bring none loaded
    const { city, levels } = await setupHydroAtCity({
      difficulty: Difficulty.Impossible,
      millions: 50,
      reloading: true,
    });

    expect(levels).toEqual([]);
    expect(city.isActive()).toBe(false);
  });

  it("defends a city near a blast off its land, but not when nothing of its own is hit", async () => {
    // Unowned, 105 tiles from a level-5 SAM of range 102, past the bomb's outer
    // radius of 100; the city is 75 tiles from it, or 132 at (190,110)
    const target: [number, number] = [85, 190];
    const near = await setupHydroAtCity({
      difficulty: Difficulty.Impossible,
      millions: 50,
      target,
      samLevel: 5,
    });
    const far = await setupHydroAtCity({
      difficulty: Difficulty.Impossible,
      millions: 50,
      target,
      samLevel: 5,
      city: [190, 110],
    });

    expect(near.levels).toEqual([2]);
    expect(near.city.isActive()).toBe(true);
    expect(far.levels).toEqual([]);
  });

  it("Hard leaves the SAM as it is", async () => {
    const { city, levels } = await setupHydroAtCity({
      difficulty: Difficulty.Hard,
      millions: 50,
    });

    expect(levels).toEqual([]);
    expect(city.isActive()).toBe(false);
  });
});
