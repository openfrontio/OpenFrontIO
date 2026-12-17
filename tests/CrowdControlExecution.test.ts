import {
  PlayerInfo,
  PlayerType,
  Relation,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  CrowdControlGameEffect,
  GameConfig,
  IntentSchema,
} from "@openfront/engine-api/Schemas";
import { AttackExecution } from "@openfront/engine/execution/AttackExecution";
import { structureExecution } from "@openfront/engine/execution/ConstructionExecution";
import {
  CROWD_CONTROL_GIFT_GOLD_MIN,
  CROWD_CONTROL_PLAYER_ID,
  CrowdControlExecution,
} from "@openfront/engine/execution/CrowdControlExecution";
import { NukeExecution } from "@openfront/engine/execution/NukeExecution";
import { SpawnExecution } from "@openfront/engine/execution/SpawnExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";
import { expectSnapshotRoundTrip } from "./util/Snapshot";
import { TestConfig } from "./util/TestConfig";
import { executeTicks } from "./util/utils";

async function spawnedGame(
  config: Partial<GameConfig>,
  map = "plains",
  spawn: [number, number] = [10, 10],
): Promise<{ game: Game; player: Player }> {
  const game = await setup(map, config);
  const info = new PlayerInfo("streamer", PlayerType.Human, null, "streamer");
  game.addPlayer(info);
  game.addExecution(new SpawnExecution("game_id", info, game.ref(...spawn)));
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

  let seed = 0;
  function run(effect: CrowdControlGameEffect, durationSec?: number): void {
    game.addExecution(
      new CrowdControlExecution("game_id", player, effect, ++seed, durationSec),
    );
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

  test("building effects pay out the cost when there's no room", () => {
    for (const tile of player.tiles()) {
      if (player.canBuild(UnitType.City, tile, null, true) === false) continue;
      player.buildUnit(UnitType.City, tile, {}, true);
    }
    const cities = player.units(UnitType.City).length;
    const before = player.gold();
    const cost = game.unitInfo(UnitType.City).cost(game, player);
    run("boomtown");
    expect(player.units(UnitType.City)).toHaveLength(cities);
    expect(player.gold() - before).toBeGreaterThanOrEqual(cost);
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

  test("land_grab skips impassable terrain", () => {
    const edge = Math.max(...[...player.tiles()].map((t) => game.x(t)));
    const wall = (t: number) => game.x(t) === edge + 1;
    const isImpassable = game.isImpassable.bind(game);
    vi.spyOn(game, "isImpassable").mockImplementation(
      (t) => wall(t) || isImpassable(t),
    );
    const before = player.numTilesOwned();
    run("land_grab");
    expect(player.numTilesOwned()).toBeGreaterThanOrEqual(before + 50);
    expect([...player.tiles()].some(wall)).toBe(false);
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

  test("berserk leaves a spawn-immune neighbour alone", () => {
    (game.config() as TestConfig).setSpawnImmunityDuration(600);
    // Enough to take every open tile along the streamer's border.
    neighbour(PlayerType.Human, 10_000);
    run("berserk");
    expect(player.outgoingAttacks()).toHaveLength(0);
    expect(player.troops()).toBeGreaterThanOrEqual(10_000);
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
    const crowdControl = game.player(CROWD_CONTROL_PLAYER_ID);
    expect(crowdControl.units(UnitType.AtomBomb)).toHaveLength(1);
    expect(crowdControl.isAlive()).toBe(false);
    expect(player.isFriendly(crowdControl)).toBe(false);
    expect(player.gold()).toBeGreaterThanOrEqual(400_000n);
    executeTicks(game, 200);
    expect(crowdControl.units(UnitType.AtomBomb)).toHaveLength(0);
    expect(player.numTilesOwned()).toBeLessThan(before);
    expect(launches).not.toHaveBeenCalled();
  });

  test("the streamer's own SAMs shoot down a nuke_strike", () => {
    run("land_grab");
    const before = player.numTilesOwned();
    const sam = player.buildUnit(UnitType.SAMLauncher, game.ref(10, 10), {});
    game.addExecution(structureExecution(sam));
    executeTicks(game, 1);
    run("nuke_strike");
    executeTicks(game, 200);
    expect(player.numTilesOwned()).toBe(before);
  });

  test("every strike shares one Crowd Control player", () => {
    run("nuke_strike");
    run("nuke_strike");
    executeTicks(game, 1);
    const crowdControl = game.player(CROWD_CONTROL_PLAYER_ID);
    expect(crowdControl.units(UnitType.AtomBomb)).toHaveLength(2);
  });

  function realNukes(outer = 30): void {
    vi.spyOn(game.config(), "nukeMagnitudes").mockReturnValue({
      inner: Math.min(12, outer),
      outer,
    });
  }

  function bombTargets(): (number | undefined)[] {
    return game
      .player(CROWD_CONTROL_PLAYER_ID)
      .units(UnitType.AtomBomb)
      .map((b) => b.targetTile());
  }

  test("nuke_strike spares a streamer too small to survive one", () => {
    realNukes();
    run("nuke_strike");
    expect(game.hasPlayer(CROWD_CONTROL_PLAYER_ID)).toBe(false);
  });

  test("strikes hold off while spawn immunity lasts", () => {
    (game.config() as TestConfig).setSpawnImmunityDuration(600);
    neighbour(PlayerType.Human, 20);
    run("nuke_strike");
    run("airstrike");
    expect(game.hasPlayer(CROWD_CONTROL_PLAYER_ID)).toBe(false);
  });

  test("strikes landing in the same tick aim at different tiles", () => {
    run("land_grab");
    for (const seed of [1, 2, 3]) {
      game.addExecution(
        new CrowdControlExecution("game_id", player, "nuke_strike", seed),
      );
    }
    executeTicks(game, 2);
    expect(new Set(bombTargets()).size).toBe(3);
  });

  test("airstrike aims out of blast range of the streamer", () => {
    realNukes(5);
    // Mostly along the streamer's border, with a few tiles far away.
    const rival = neighbour(PlayerType.Human, 20);
    for (let x = 60; x < 65; x++) rival.conquer(game.ref(x, 60));
    run("airstrike");
    executeTicks(game, 1);
    const [target] = bombTargets();
    for (const own of player.tiles()) {
      expect(game.euclideanDistSquared(target!, own)).toBeGreaterThan(25);
    }
  });

  test("berserk ignores a neighbour only reachable across water", async () => {
    const { game, player } = await spawnedGame(
      { crowdControl: true },
      "half_land_half_ocean",
      [6, 10],
    );
    const islander = game.addPlayer(
      new PlayerInfo("islander", PlayerType.Human, null, "islander"),
    );
    // Claim the land around the streamer, so only the islander is nearby.
    for (const border of player.borderTiles()) {
      game.forEachNeighbor(border, (n) => {
        if (game.isLand(n) && !game.hasOwner(n)) player.conquer(n);
      });
    }
    vi.spyOn(player, "nearby").mockReturnValue([islander]);
    const attacks = vi.spyOn(game, "addExecution");
    game.addExecution(
      new CrowdControlExecution("game_id", player, "berserk", 1),
    );
    executeTicks(game, 1);
    expect(attacks.mock.calls.some(([e]) => e instanceof AttackExecution)).toBe(
      false,
    );
  });

  test("airstrike drops a free atom bomb on a neighbour", () => {
    const rival = neighbour(PlayerType.Human, 400);
    const before = rival.numTilesOwned();
    run("airstrike");
    executeTicks(game, 200);
    expect(rival.numTilesOwned()).toBeLessThan(before);
  });

  test("rebel_nation breaks a share of the streamer away as a hostile nation", () => {
    run("land_grab");
    run("land_grab");
    const before = player.numTilesOwned();
    const troops = player.troops();
    run("rebel_nation");
    const rebels = game
      .players()
      .find((p) => p.type() === PlayerType.Nation && p.name() === "Rebels")!;
    expect(rebels.numTilesOwned()).toBeGreaterThanOrEqual(50);
    expect(player.numTilesOwned()).toBe(before - rebels.numTilesOwned());
    expect(player.troops()).toBeLessThan(troops);
    expect(rebels.troops()).toBeGreaterThan(0);
    expect(rebels.relation(player)).toBe(Relation.Hostile);
    expect(game.nations().some((n) => n.playerInfo.id === rebels.id())).toBe(
      true,
    );
    executeTicks(game, 100);
    expect(rebels.isAlive()).toBe(true);
  });

  test("rebel_nation doesn't break away from a one-tile outpost", async () => {
    for (let seed = 1; seed <= 12; seed++) {
      const { game, player } = await spawnedGame({ crowdControl: true });
      for (const s of [100, 101]) {
        game.addExecution(
          new CrowdControlExecution("game_id", player, "land_grab", s),
        );
        executeTicks(game, 1);
      }
      // As many outposts as the main territory has border tiles.
      for (let x = 50; x < 98; x += 8) {
        for (let y = 50; y < 98; y += 8) player.conquer(game.ref(x, y));
      }
      executeTicks(game, seed);
      game.addExecution(
        new CrowdControlExecution("game_id", player, "rebel_nation", seed),
      );
      executeTicks(game, 1);
      const rebels = game.players().find((p) => p.name() === "Rebels");
      expect(rebels?.numTilesOwned()).toBeGreaterThanOrEqual(50);
    }
  });

  test("rebel_nation finds the main territory among thousands of outposts", async () => {
    for (let seed = 1; seed <= 4; seed++) {
      const { game, player } = await spawnedGame({ crowdControl: true });
      for (const s of [100, 101]) {
        game.addExecution(
          new CrowdControlExecution("game_id", player, "land_grab", s),
        );
        executeTicks(game, 1);
      }
      for (let x = 50; x < game.width(); x += 2) {
        for (let y = 50; y < game.height(); y += 2) {
          player.conquer(game.ref(x, y));
        }
      }
      game.addExecution(
        new CrowdControlExecution("game_id", player, "rebel_nation", seed),
      );
      executeTicks(game, 1);
      const rebels = game.players().find((p) => p.name() === "Rebels");
      expect(rebels?.numTilesOwned()).toBeGreaterThanOrEqual(50);
    }
  });

  test("rebel_nation gathers land from pieces too small on their own", async () => {
    const { game, player } = await spawnedGame({ crowdControl: true });
    for (const tile of [...player.tiles()]) player.relinquish(tile);
    // Four 5x5 islands of land, 100 tiles, none of them 50 on its own.
    for (const [x0, y0] of [
      [20, 20],
      [40, 20],
      [20, 40],
      [40, 40],
    ]) {
      for (let x = x0; x < x0 + 5; x++) {
        for (let y = y0; y < y0 + 5; y++) player.conquer(game.ref(x, y));
      }
    }
    game.addExecution(
      new CrowdControlExecution("game_id", player, "rebel_nation", 1),
    );
    executeTicks(game, 1);
    const rebels = game.players().find((p) => p.name() === "Rebels");
    expect(rebels?.numTilesOwned()).toBe(50);
    expect(player.numTilesOwned()).toBe(50);
  });

  test("players can send intents at the rebels and the Crowd Control bot", () => {
    run("land_grab");
    run("land_grab");
    run("rebel_nation");
    run("nuke_strike");
    const rebels = game.players().find((p) => p.name() === "Rebels")!;
    for (const id of [rebels.id(), CROWD_CONTROL_PLAYER_ID]) {
      const attack = { type: "attack", targetID: id, troops: 10 };
      expect(IntentSchema.safeParse(attack).success, id).toBe(true);
    }
  });

  test("rebel_nation leaves a small streamer alone", () => {
    for (const tile of [...player.tiles()].slice(40)) player.relinquish(tile);
    const before = player.numTilesOwned();
    run("rebel_nation");
    expect(player.numTilesOwned()).toBe(before);
    expect(game.players().some((p) => p.name() === "Rebels")).toBe(false);
  });

  test("rebels survive a snapshot", async () => {
    run("land_grab");
    run("land_grab");
    run("rebel_nation");
    executeTicks(game, 20);
    await expectSnapshotRoundTrip(game, "plains", 5);
  });

  test("a stop intent ends the player's running timed effect", () => {
    const exec = new CrowdControlExecution("game_id", player, "famine", 1, 60);
    game.addExecution(exec);
    executeTicks(game, 1);
    expect(exec.isActive()).toBe(true);
    game.addExecution(
      new CrowdControlExecution(
        "game_id",
        player,
        "famine",
        1,
        undefined,
        true,
      ),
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
    const exec = new CrowdControlExecution(
      "game_id",
      player,
      "gold_rush",
      1,
      1,
    );
    game.addExecution(exec);
    executeTicks(game, 1);
    const boosted = income(10);
    expect(Number(boosted)).toBeGreaterThan(Number(base) * 1.6);
    expect(exec.isActive()).toBe(false);
    expect(Number(income(10))).toBeLessThan(Number(base) * 1.2);
  });

  test("a second timed effect extends the first instead of stacking", () => {
    run("gold_rush", 10);
    run("gold_rush", 20);
    const running = game
      .executions()
      .filter((e) => e instanceof CrowdControlExecution && e.isActive());
    expect(running).toHaveLength(1);
    executeTicks(game, 150);
    expect(running[0].isActive()).toBe(true);
    executeTicks(game, 60);
    expect(running[0].isActive()).toBe(false);
  });

  test("famine stops troop growth without draining troops", () => {
    run("famine", 60);
    for (const troops of [1_000, 5_000, 50_000]) {
      player.setTroops(troops);
      executeTicks(game, 1);
      const before = player.troops();
      executeTicks(game, 100);
      // Troop counts round down each tick, so allow a troop or two.
      expect(
        Math.abs(player.troops() - before),
        `${troops}`,
      ).toBeLessThanOrEqual(2);
    }
  });

  test("a free-launched nuke leaves a silo at its launch tile alone", () => {
    const top = game.ref(10, 0);
    player.conquer(top);
    const silo = player.buildUnit(UnitType.MissileSilo, top, {});
    game.addExecution(
      new NukeExecution(
        UnitType.AtomBomb,
        player,
        game.ref(50, 50),
        top,
        -1,
        0,
        true,
        true,
      ),
    );
    executeTicks(game, 2);
    expect(silo.missileTimerQueue()).toHaveLength(0);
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
      new CrowdControlExecution(
        "game_id",
        game.player(info.id),
        "gift_gold",
        1,
      ),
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
    game.addExecution(
      new CrowdControlExecution("game_id", player, "adrenaline", 1, 5),
    );
    executeTicks(game, 5);
    await expectSnapshotRoundTrip(game, "plains", 5);
  });
});

describe("CrowdControlExecution pirate_warship", () => {
  test("launches a Crowd Control warship off the streamer's coast", async () => {
    const { game, player } = await spawnedGame(
      { crowdControl: true },
      "half_land_half_ocean",
      [6, 10],
    );
    game.addExecution(
      new CrowdControlExecution("game_id", player, "pirate_warship", 1),
    );
    executeTicks(game, 1);
    const [warship] = game
      .player(CROWD_CONTROL_PLAYER_ID)
      .units(UnitType.Warship);
    expect(warship).toBeDefined();
    expect(game.isOcean(warship.tile())).toBe(true);
    expect(player.isFriendly(warship.owner())).toBe(false);
    executeTicks(game, 20);
    expect(warship.isActive()).toBe(true);
    await expectSnapshotRoundTrip(game, "half_land_half_ocean", 5);
  });

  test("does nothing for a landlocked streamer", async () => {
    const { game, player } = await spawnedGame({ crowdControl: true });
    game.addExecution(
      new CrowdControlExecution("game_id", player, "pirate_warship", 1),
    );
    executeTicks(game, 1);
    expect(game.units(UnitType.Warship)).toHaveLength(0);
  });
});
