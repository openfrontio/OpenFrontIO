import {
  PlayerInfo,
  PlayerType,
  Relation,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  CrowdControlGameEffect,
  GameConfig,
} from "@openfront/engine-api/Schemas";
import { AttackExecution } from "@openfront/engine/execution/AttackExecution";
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

  function run(effect: CrowdControlGameEffect, durationSec?: number): void {
    game.addExecution(new CrowdControlExecution(player, effect, durationSec));
    executeTicks(game, 1);
  }

  // A player holding the unowned tiles along the streamer's border.
  function neighbour(type = PlayerType.Human, tiles = 20): Player {
    const rival = game.addPlayer(
      new PlayerInfo(`rival_${type}`, type, null, `rival_${type}`),
    );
    let claimed = 0;
    for (const border of player.borderTiles()) {
      game.forEachNeighbor(border, (n) => {
        if (claimed < tiles && !game.hasOwner(n) && game.isLand(n)) {
          rival.conquer(n);
          claimed++;
        }
      });
    }
    return rival;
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

  test("robin_hood takes a quarter of the richest rival's gold", () => {
    const rival = neighbour();
    rival.setGold(1_000_000n);
    player.setGold(0n);
    run("robin_hood");
    expect(rival.gold()).toBeLessThanOrEqual(750_000n + 10_000n);
    expect(player.gold()).toBeGreaterThanOrEqual(250_000n);
  });

  test("boomtown builds a city without spending gold", () => {
    run("boomtown");
    expect(player.units(UnitType.City)).toHaveLength(1);
    expect(player.gold()).toBeGreaterThanOrEqual(400_000n);
  });

  test("fortify builds defense posts on the border", () => {
    run("fortify");
    const posts = player.units(UnitType.DefensePost);
    expect(posts.length).toBeGreaterThan(0);
    expect(player.gold()).toBeGreaterThanOrEqual(400_000n);
  });

  test("renovation upgrades a building and earthquake knocks it back", () => {
    run("boomtown");
    executeTicks(game, 50);
    const city = player.units(UnitType.City)[0];
    run("renovation");
    expect(city.level()).toBe(2);
    run("earthquake");
    expect(city.level()).toBe(1);
    run("earthquake");
    expect(city.isActive()).toBe(false);
  });

  test("land_grab claims unowned land", () => {
    const before = player.numTilesOwned();
    run("land_grab");
    expect(player.numTilesOwned()).toBeGreaterThanOrEqual(before + 50);
  });

  test("border_dispute hands land to a neighbour, never the last tile", () => {
    const rival = neighbour();
    const before = player.numTilesOwned();
    const rivalBefore = rival.numTilesOwned();
    run("border_dispute");
    const lost = before - player.numTilesOwned();
    expect(lost).toBeGreaterThan(0);
    expect(rival.numTilesOwned()).toBe(rivalBefore + lost);
    expect(player.isAlive()).toBe(true);
  });

  test("backstab breaks every alliance", () => {
    const rival = neighbour();
    game.createAlliance(player, rival);
    expect(player.alliances()).toHaveLength(1);
    run("backstab");
    expect(player.alliances()).toHaveLength(0);
  });

  test("charm_offensive and diplomatic_incident swing nations' relations", () => {
    const nation = neighbour(PlayerType.Nation);
    run("charm_offensive");
    expect(nation.relation(player)).toBe(Relation.Friendly);
    run("diplomatic_incident");
    run("diplomatic_incident");
    expect(nation.relation(player)).toBe(Relation.Hostile);
  });

  test("berserk launches an attack with a fifth of the troops", () => {
    run("berserk");
    expect(player.outgoingAttacks()).toHaveLength(1);
    expect(player.troops()).toBeLessThan(10_000 * 0.85);
  });

  test("cold_feet calls off running attacks", () => {
    const rival = neighbour(PlayerType.Human, 200);
    game.addExecution(new AttackExecution(5_000, player, rival.id()));
    executeTicks(game, 1);
    expect(player.outgoingAttacks()).toHaveLength(1);
    run("cold_feet");
    executeTicks(game, 30);
    expect(player.outgoingAttacks()).toHaveLength(0);
  });

  test("nuke_strike drops a free atom bomb on the streamer", () => {
    run("land_grab");
    const before = player.numTilesOwned();
    const launches = vi.spyOn(game.stats(), "bombLaunch");
    run("nuke_strike");
    executeTicks(game, 1);
    expect(player.units(UnitType.AtomBomb)).toHaveLength(1);
    expect(player.gold()).toBeGreaterThanOrEqual(400_000n);
    executeTicks(game, 200);
    expect(player.units(UnitType.AtomBomb)).toHaveLength(0);
    expect(player.numTilesOwned()).toBeLessThan(before);
    expect(launches).not.toHaveBeenCalled();
  });

  test("airstrike drops a free atom bomb on a neighbour", () => {
    const rival = neighbour(PlayerType.Human, 400);
    const before = rival.numTilesOwned();
    run("airstrike");
    executeTicks(game, 200);
    expect(rival.numTilesOwned()).toBeLessThan(before);
  });

  test("a stop intent ends the player's running timed effect", () => {
    const exec = new CrowdControlExecution(player, "famine", 60);
    game.addExecution(exec);
    executeTicks(game, 1);
    expect(exec.isActive()).toBe(true);
    game.addExecution(
      new CrowdControlExecution(player, "famine", undefined, true),
    );
    executeTicks(game, 1);
    expect(exec.isActive()).toBe(false);
  });

  test("gold_rush doubles income for its duration, then stops", () => {
    const income = (ticks: number) => {
      const before = player.gold();
      executeTicks(game, ticks);
      return player.gold() - before;
    };
    const base = income(10);
    const exec = new CrowdControlExecution(player, "gold_rush", 1);
    game.addExecution(exec);
    executeTicks(game, 1);
    const boosted = income(10);
    expect(Number(boosted)).toBeGreaterThan(Number(base) * 1.6);
    expect(exec.isActive()).toBe(false);
    expect(Number(income(10))).toBeLessThan(Number(base) * 1.2);
  });

  test("famine stops troop growth", () => {
    player.setTroops(1_000);
    run("famine", 2);
    const before = player.troops();
    executeTicks(game, 10);
    expect(player.troops()).toBeLessThanOrEqual(before);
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

  test("a free-launched nuke survives a snapshot mid-flight", async () => {
    run("nuke_strike");
    executeTicks(game, 2);
    await expectSnapshotRoundTrip(game, "plains", 5);
  });

  test("survives a snapshot mid-way through a timed effect", async () => {
    game.addExecution(new CrowdControlExecution(player, "adrenaline", 5));
    executeTicks(game, 5);
    await expectSnapshotRoundTrip(game, "plains", 5);
  });
});
