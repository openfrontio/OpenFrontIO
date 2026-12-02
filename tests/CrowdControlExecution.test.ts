import { PlayerInfo, PlayerType } from "@openfront/engine-api/game/GameTypes";
import {
  CrowdControlGameEffect,
  GameConfig,
} from "@openfront/engine-api/Schemas";
import {
  CROWD_CONTROL_GIFT_GOLD_MIN,
  CrowdControlExecution,
} from "@openfront/engine/execution/CrowdControlExecution";
import { SpawnExecution } from "@openfront/engine/execution/SpawnExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";
import { expectSnapshotRoundTrip } from "./util/Snapshot";
import { executeTicks } from "./util/utils";

async function spawnedGame(
  config: Partial<GameConfig>,
): Promise<{ game: Game; player: Player }> {
  const game = await setup("plains", config);
  const info = new PlayerInfo("streamer", PlayerType.Human, null, "streamer");
  game.addPlayer(info);
  game.addExecution(new SpawnExecution("game_id", info, game.ref(10, 10)));
  executeTicks(game, 2);
  return { game, player: game.player(info.id) };
}

describe("CrowdControlExecution", () => {
  let game: Game;
  let player: Player;

  beforeEach(async () => {
    ({ game, player } = await spawnedGame({ crowdControl: true }));
    player.setGold(400_000n);
    player.setTroops(10_000);
  });

  function run(effect: CrowdControlGameEffect): void {
    game.addExecution(new CrowdControlExecution(player, effect));
    executeTicks(game, 1);
  }

  test("gift_gold adds a quarter of the player's gold", () => {
    const before = player.gold();
    run("gift_gold");
    // The tick's income lands before the effect, so a little over a quarter.
    expect(player.gold() - before).toBeGreaterThanOrEqual(100_000n);
    expect(player.gold() - before).toBeLessThan(110_000n);
  });

  test("gift_gold gives at least the minimum to a poor player", () => {
    player.setGold(0n);
    run("gift_gold");
    expect(player.gold()).toBeGreaterThanOrEqual(CROWD_CONTROL_GIFT_GOLD_MIN);
  });

  test("tax_gold removes a quarter of the player's gold", () => {
    run("tax_gold");
    expect(player.gold()).toBeGreaterThanOrEqual(300_000n);
    expect(player.gold()).toBeLessThan(310_000n);
  });

  test("plague removes a quarter of the player's troops", () => {
    const before = player.troops();
    run("plague");
    expect(player.troops()).toBeGreaterThanOrEqual(before * 0.75);
    expect(player.troops()).toBeLessThan(before * 0.8);
  });

  test("reinforcements never push troops past the cap", () => {
    const max = game.config().maxTroops(player);
    player.setTroops(max - 10);
    run("reinforcements");
    expect(player.troops()).toBeLessThanOrEqual(max);
  });

  test("does nothing in a game without crowdControl", async () => {
    ({ game, player } = await spawnedGame({}));
    player.setGold(400_000n);
    run("gift_gold");
    expect(player.gold()).toBeLessThan(400_000n + CROWD_CONTROL_GIFT_GOLD_MIN);
  });

  test("survives a snapshot while waiting out the spawn phase", async () => {
    const info = new PlayerInfo("streamer", PlayerType.Human, null, "streamer");
    game = await setup(
      "plains",
      { crowdControl: true },
      [info],
      undefined,
      undefined,
      false,
    );
    game.addExecution(new SpawnExecution("game_id", info, game.ref(10, 10)));
    executeTicks(game, 2);
    game.addExecution(
      new CrowdControlExecution(game.player(info.id), "gift_gold"),
    );
    const restored = await expectSnapshotRoundTrip(
      game,
      "plains",
      3,
      (g, i) => {
        if (i === 1) g.endSpawnPhase();
      },
    );
    expect(restored.player(info.id).gold()).toBeGreaterThanOrEqual(
      CROWD_CONTROL_GIFT_GOLD_MIN,
    );
  });
});
