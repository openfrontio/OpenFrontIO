import {
  Difficulty,
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { FighterJetExecution } from "@openfront/engine/execution/FighterJetExecution";
import { NationAllianceBehavior } from "@openfront/engine/execution/nation/NationAllianceBehavior";
import { NationAttackBehavior } from "@openfront/engine/execution/nation/NationAttackBehavior";
import { NationEmojiBehavior } from "@openfront/engine/execution/nation/NationEmojiBehavior";
import { NationWarshipBehavior } from "@openfront/engine/execution/nation/NationWarshipBehavior";
import { ParatrooperExecution } from "@openfront/engine/execution/ParatrooperExecution";
import { setup } from "./util/Setup";

// GrosFront: a nation with an airport flies fighters and drops paratroopers.
// The nation owns the west half of the all-land map at 20% of its max troops, below its 30%
// reserve ratio, and the human the east half
async function setupNeighbors(difficulty: Difficulty) {
  const game = await setup("big_plains", { difficulty, instantBuild: true }, [
    new PlayerInfo("nation", PlayerType.Nation, null, "nation_id"),
    new PlayerInfo("human", PlayerType.Human, null, "human_id"),
  ]);
  const nation = game.player("nation_id");
  const human = game.player("human_id");
  game.map().forEachTile((tile) => {
    (game.x(tile) < 100 ? nation : human).conquer(tile);
  });
  nation.setTroops(Math.floor(game.config().maxTroops(nation) * 0.8));
  nation.addGold(50_000_000n);
  nation.buildUnit(UnitType.Airport, game.ref(90, 60), {});
  const emojiBehavior = new NationEmojiBehavior(
    new PseudoRandom(42),
    game,
    nation,
  );
  const attackBehavior = new NationAttackBehavior(
    new PseudoRandom(42),
    game,
    nation,
    0.5,
    0.3,
    0.2,
    new NationAllianceBehavior(
      new PseudoRandom(42),
      game,
      nation,
      emojiBehavior,
    ),
    emojiBehavior,
    new NationWarshipBehavior(
      new PseudoRandom(42),
      game,
      nation,
      emojiBehavior,
    ),
  );
  return { game, nation, human, attackBehavior };
}

describe("Nations with an airport", () => {
  async function run(withAirport: boolean) {
    const { game, nation, human, attackBehavior } = await setupNeighbors(
      Difficulty.Medium,
    );
    if (!withAirport) nation.units(UnitType.Airport)[0].delete(false);
    human.setTroops(Math.floor(nation.troops() * 0.5));
    const spy = vi.spyOn(game, "addExecution");
    for (let i = 0; i < 400; i++) attackBehavior.maybeAttack();
    return spy.mock.calls.map((c) => c[0]);
  }

  it("fly a fighter and drop paratroopers", async () => {
    const sent = await run(true);
    expect(sent.some((e) => e instanceof FighterJetExecution)).toBe(true);
    expect(sent.some((e) => e instanceof ParatrooperExecution)).toBe(true);
  });

  it("do neither without an airport", async () => {
    const sent = await run(false);
    expect(sent.some((e) => e instanceof FighterJetExecution)).toBe(false);
    expect(sent.some((e) => e instanceof ParatrooperExecution)).toBe(false);
  });
});
