import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { ConstructionExecution } from "@openfront/engine/execution/ConstructionExecution";
import { NationStructureBehavior } from "@openfront/engine/execution/nation/NationStructureBehavior";
import { NationWarshipBehavior } from "@openfront/engine/execution/nation/NationWarshipBehavior";
import { Game, Player, Unit } from "@openfront/engine/game/Game";
import { setup } from "../util/Setup";

// unitCount() leaves out structures under construction; unitsOwned() counts
// them from the moment they're placed.
describe("unitCount and structures under construction", () => {
  let game: Game;
  let player: Player;
  let other: Player;

  const builderInfo = new PlayerInfo(
    "builder",
    PlayerType.Human,
    null,
    "builder_id",
  );
  const otherInfo = new PlayerInfo("other", PlayerType.Human, null, "other_id");

  beforeEach(async () => {
    game = await setup(
      "plains",
      {
        infiniteGold: false,
        instantBuild: false,
        infiniteTroops: true,
        disabledUnits: [UnitType.AtomBomb],
      },
      [builderInfo, otherInfo],
    );
    player = game.player(builderInfo.id);
    other = game.player(otherInfo.id);
    player.conquer(game.ref(0, 10));
    other.conquer(game.ref(15, 15));
    player.addGold(100_000_000n);
    other.addGold(100_000_000n);
  });

  function placeSilo(): Unit {
    game.addExecution(
      new ConstructionExecution(player, UnitType.MissileSilo, game.ref(0, 10)),
    );
    game.executeNextTick(); // init
    game.executeNextTick(); // build unit + setUnderConstruction(true)
    const silo = player.units(UnitType.MissileSilo)[0];
    expect(silo?.isUnderConstruction()).toBe(true);
    return silo;
  }

  function finishBuilding(silo: Unit) {
    for (let i = 0; i < 1000 && silo.isUnderConstruction(); i++) {
      game.executeNextTick();
    }
    expect(silo.isUnderConstruction()).toBe(false);
  }

  test("a structure only counts in unitCount once it's built", () => {
    const silo = placeSilo();
    expect(player.unitCount(UnitType.MissileSilo)).toBe(0);
    expect(player.unitsOwned(UnitType.MissileSilo)).toBe(1);
    expect(game.unitCount(UnitType.MissileSilo)).toBe(0);

    finishBuilding(silo);
    // The memo from the read above must not survive the flip.
    expect(player.unitCount(UnitType.MissileSilo)).toBe(1);
    expect(player.unitsOwned(UnitType.MissileSilo)).toBe(1);
    expect(game.unitCount(UnitType.MissileSilo)).toBe(1);
  });

  test("nations see a silo from the moment it's placed", () => {
    const random = new PseudoRandom(0);
    const watcher = new NationStructureBehavior(random, game, other);
    const owner = new NationWarshipBehavior(random, game, player, null as any);
    const hydro = game.unitInfo(UnitType.HydrogenBomb).cost(game, player);

    expect((watcher as any).enemyOwnsMissileSilo()).toBe(false);
    expect((owner as any).spareGold()).toBe(player.gold());

    placeSilo();
    expect((watcher as any).enemyOwnsMissileSilo()).toBe(true);
    // With atom bombs disabled, a silo owner keeps a hydrogen bomb's price.
    expect((owner as any).spareGold()).toBe(player.gold() - hydro);
  });
});
