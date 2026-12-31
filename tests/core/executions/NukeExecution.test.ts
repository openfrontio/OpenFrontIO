import {
  GameMode,
  MessageType,
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import {
  BOMB_INDEX_LAND,
  BOMB_INDEX_LAUNCH,
  OTHER_INDEX_DESTROY,
} from "@openfront/engine-api/StatsSchemas";
import { ConstructionExecution } from "@openfront/engine/execution/ConstructionExecution";
import { Executor } from "@openfront/engine/execution/ExecutionManager";
import { MirvExecution } from "@openfront/engine/execution/MIRVExecution";
import { MissileSiloExecution } from "@openfront/engine/execution/MissileSiloExecution";
import { NukeExecution } from "@openfront/engine/execution/NukeExecution";
import { TransportShipExecution } from "@openfront/engine/execution/TransportShipExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { snapshotGame } from "@openfront/engine/snapshot/GameSnapshot";
import {
  decodeSnapshotValue,
  encodeSnapshotValue,
} from "@openfront/engine/snapshot/SnapshotCodec";
import { setup } from "../../util/Setup";
import { restoreTestGame } from "../../util/Snapshot";
import { TestConfig } from "../../util/TestConfig";
import { executeTicks } from "../../util/utils";

let game: Game;
let player: Player;
let otherPlayer: Player;

describe("NukeExecution", () => {
  beforeEach(async () => {
    game = await setup(
      "big_plains",
      { infiniteGold: true, instantBuild: true },
      [
        new PlayerInfo("player", PlayerType.Human, "client_id1", "player_id"),
        new PlayerInfo("other", PlayerType.Human, "client_id2", "other_id"),
      ],
    );

    (game.config() as TestConfig).nukeMagnitudes = vi.fn(() => ({
      inner: 10,
      outer: 10,
    }));
    (game.config() as TestConfig).nukeAllianceBreakThreshold = vi.fn(() => 5);

    player = game.player("player_id");
    otherPlayer = game.player("other_id");

    player.conquer(game.ref(1, 1));
  });

  test("nuke should destroy buildings and redraw out of range buildings", async () => {
    // Build a city at (1,1)
    player.buildUnit(UnitType.City, game.ref(1, 1), {});
    // Build a missile silo in range
    player.buildUnit(UnitType.MissileSilo, game.ref(1, 10), {});
    // Build a SAM out of range
    const sam = player.buildUnit(UnitType.SAMLauncher, game.ref(1, 11), {});
    sam.touch = vi.fn();
    // Build a Defense post out of range AND out of redraw range
    const defensePost = player.buildUnit(
      UnitType.DefensePost,
      game.ref(1, 27),
      {},
    );
    defensePost.touch = vi.fn();
    // Add a nuke execution targeting the city
    const nukeExec = new NukeExecution(
      UnitType.AtomBomb,
      player,
      game.ref(1, 1),
      game.ref(1, 2),
    );
    game.addExecution(nukeExec);
    // Run enough ticks for the nuke to detonate
    executeTicks(game, 10);
    // The city and silo should be destroyed
    expect(player.units(UnitType.City)).toHaveLength(0);
    expect(player.units(UnitType.MissileSilo)).toHaveLength(0);
    expect(player.units(UnitType.SAMLauncher)).toHaveLength(1);
    expect(sam.touch).toHaveBeenCalled();
    expect(defensePost.touch).not.toHaveBeenCalled();
  });

  test("nuke should only be targetable near src and dst", async () => {
    player.buildUnit(UnitType.MissileSilo, game.ref(1, 1), {});
    const nukeExec = new NukeExecution(
      UnitType.AtomBomb,
      player,
      game.ref(199, 199),
      game.ref(1, 1),
    );
    game.addExecution(nukeExec);
    // targetable distance is 400

    //near launch should be targetable (distance src < 400)
    executeTicks(game, 2);
    expect(nukeExec.getNuke()!.isTargetable()).toBeTruthy();

    //mid air should not be targetable (distance src > 400, distance target > 400)
    executeTicks(game, 38);
    expect(nukeExec.getNuke()!.isTargetable()).toBeFalsy();

    //near target should be targetable (distance target < 400)
    executeTicks(game, 35);
    expect(nukeExec.getNuke()!.isTargetable()).toBeTruthy();
  });

  test("incoming atom bomb warning uses a translation key", () => {
    player.buildUnit(UnitType.MissileSilo, game.ref(1, 1), {});
    const target = game.ref(50, 50);
    otherPlayer.conquer(target);
    const displayIncomingSpy = vi.spyOn(game, "displayIncomingUnit");

    game.addExecution(
      new NukeExecution(UnitType.AtomBomb, player, game.ref(1, 1), target),
    );
    executeTicks(game, 2);

    expect(displayIncomingSpy).toHaveBeenCalledWith(
      expect.any(Number),
      "events_display.atom_bomb_inbound",
      MessageType.NUKE_INBOUND,
      expect.any(String),
    );
  });

  test("incoming hydrogen bomb warning uses a translation key", () => {
    player.buildUnit(UnitType.MissileSilo, game.ref(1, 1), {});
    const target = game.ref(50, 50);
    otherPlayer.conquer(target);
    const displayIncomingSpy = vi.spyOn(game, "displayIncomingUnit");

    game.addExecution(
      new NukeExecution(UnitType.HydrogenBomb, player, game.ref(1, 1), target),
    );
    executeTicks(game, 2);

    expect(displayIncomingSpy).toHaveBeenCalledWith(
      expect.any(Number),
      "events_display.hydrogen_bomb_inbound",
      MessageType.HYDROGEN_BOMB_INBOUND,
      expect.any(String),
    );
  });

  test("nuke should break alliances on launch", async () => {
    const req = player.createAllianceRequest(otherPlayer);
    req!.accept();

    player.conquer(game.ref(1, 1));
    player.buildUnit(UnitType.MissileSilo, game.ref(1, 1), {});

    for (let x = 90; x < 99; x++) {
      for (let y = 90; y < 99; y++) {
        otherPlayer.conquer(game.ref(x, y));
      }
    }

    // Add a nuke targeting just outside the other player's territory.
    game.addExecution(
      new NukeExecution(UnitType.AtomBomb, player, game.ref(85, 85), null),
    );

    game.executeNextTick(); // init
    game.executeNextTick(); // exec

    expect(player.isTraitor()).toBe(true);
    expect(player.isAlliedWith(otherPlayer)).toBe(false);
  });

  test("AtomBomb detonation emits NUKE_DETONATED to each impacted player", () => {
    player.buildUnit(UnitType.MissileSilo, game.ref(1, 1), {});
    // Give otherPlayer a cluster around (50,50) so the blast intersects them.
    for (let x = 48; x < 53; x++) {
      for (let y = 48; y < 53; y++) {
        otherPlayer.conquer(game.ref(x, y));
      }
    }

    const displayMessageSpy = vi.spyOn(game, "displayMessage");

    game.addExecution(
      new NukeExecution(
        UnitType.AtomBomb,
        player,
        game.ref(50, 50),
        game.ref(1, 1),
      ),
    );
    executeTicks(game, 200);

    const detonatedCalls = displayMessageSpy.mock.calls.filter(
      (call) => call[1] === MessageType.NUKE_DETONATED,
    );
    expect(detonatedCalls.length).toBeGreaterThan(0);
    const otherCall = detonatedCalls.find(
      (call) => call[2] === otherPlayer.id(),
    );
    expect(otherCall).toBeDefined();
    expect(otherCall![0]).toBe("events_display.atom_bomb_detonated");
    // focusPlayerID (7th positional) is the launcher
    expect(otherCall![6]).toBe(player.id());

    displayMessageSpy.mockRestore();
  });

  test("HydrogenBomb detonation emits NUKE_DETONATED with hydrogen_bomb key", () => {
    player.buildUnit(UnitType.MissileSilo, game.ref(1, 1), {});
    for (let x = 48; x < 53; x++) {
      for (let y = 48; y < 53; y++) {
        otherPlayer.conquer(game.ref(x, y));
      }
    }

    const displayMessageSpy = vi.spyOn(game, "displayMessage");

    game.addExecution(
      new NukeExecution(
        UnitType.HydrogenBomb,
        player,
        game.ref(50, 50),
        game.ref(1, 1),
      ),
    );
    executeTicks(game, 300);

    const detonatedCalls = displayMessageSpy.mock.calls.filter(
      (call) => call[1] === MessageType.NUKE_DETONATED,
    );
    expect(detonatedCalls.length).toBeGreaterThan(0);
    expect(detonatedCalls[0][0]).toBe("events_display.hydrogen_bomb_detonated");

    displayMessageSpy.mockRestore();
  });

  test("MIRVWarhead detonation does NOT emit NUKE_DETONATED", () => {
    player.buildUnit(UnitType.MissileSilo, game.ref(1, 1), {});
    for (let x = 48; x < 53; x++) {
      for (let y = 48; y < 53; y++) {
        otherPlayer.conquer(game.ref(x, y));
      }
    }

    const displayMessageSpy = vi.spyOn(game, "displayMessage");

    game.addExecution(
      new NukeExecution(
        UnitType.MIRVWarhead,
        player,
        game.ref(50, 50),
        game.ref(1, 1),
      ),
    );
    executeTicks(game, 200);

    const detonatedCalls = displayMessageSpy.mock.calls.filter(
      (call) => call[1] === MessageType.NUKE_DETONATED,
    );
    expect(detonatedCalls).toHaveLength(0);

    displayMessageSpy.mockRestore();
  });

  test("nuke should break alliance when destroying ally's building even with few tiles", async () => {
    const req = player.createAllianceRequest(otherPlayer);
    req!.accept();

    expect(player.isAlliedWith(otherPlayer)).toBe(true);

    player.conquer(game.ref(1, 1));
    player.buildUnit(UnitType.MissileSilo, game.ref(1, 1), {});

    // Give the other player just a few tiles (below the threshold of 5)
    // and build a port on one of them
    otherPlayer.conquer(game.ref(50, 50));
    otherPlayer.conquer(game.ref(51, 50));
    otherPlayer.conquer(game.ref(50, 51));
    otherPlayer.buildUnit(UnitType.Port, game.ref(50, 50), {});

    expect(otherPlayer.units(UnitType.Port)).toHaveLength(1);

    // Nuke targeting the ally's port - this should break alliance
    // even though the tile count is below threshold
    game.addExecution(
      new NukeExecution(UnitType.AtomBomb, player, game.ref(50, 50), null),
    );

    game.executeNextTick(); // init
    game.executeNextTick(); // exec

    // Alliance should be broken because we're destroying ally's building
    expect(player.isTraitor()).toBe(true);
    expect(player.isAlliedWith(otherPlayer)).toBe(false);
  });

  test("drainNukeImpacts returns all queued tiles after detonation and empty on subsequent drain", () => {
    player.buildUnit(UnitType.MissileSilo, game.ref(1, 1), {});

    // No nukes yet — drain should be empty.
    expect(game.drainNukeImpacts()).toHaveLength(0);

    game.addExecution(
      new NukeExecution(
        UnitType.AtomBomb,
        player,
        game.ref(50, 50),
        game.ref(1, 1),
      ),
    );
    executeTicks(game, 200);

    // After detonation, drainNukeImpacts should return all blast-radius tiles.
    const impacts = game.drainNukeImpacts();
    expect(impacts.length).toBeGreaterThan(0);

    // The target tile (50,50) must be among the impacted tiles.
    const targetRef = game.ref(50, 50);
    expect(impacts).toContain(targetRef);

    // With inner=outer=10 the blast is a filled circle of radius 10.
    // pi*10^2 ~= 314 tiles; require at least 200 (conservative lower bound
    // accounting for impassable terrain and map edges).
    expect(impacts.length).toBeGreaterThanOrEqual(200);

    // Every returned tile ref should be a valid number.
    for (const ref of impacts) {
      expect(typeof ref).toBe("number");
      expect(ref).toBeGreaterThanOrEqual(0);
    }

    // A second drain should be empty (queue was consumed).
    expect(game.drainNukeImpacts()).toHaveLength(0);
  });

  test("drainNukeImpacts returns queued tiles for HydrogenBomb detonation", () => {
    player.buildUnit(UnitType.MissileSilo, game.ref(1, 1), {});

    expect(game.drainNukeImpacts()).toHaveLength(0);

    game.addExecution(
      new NukeExecution(
        UnitType.HydrogenBomb,
        player,
        game.ref(50, 50),
        game.ref(1, 1),
      ),
    );
    executeTicks(game, 300);

    const impacts = game.drainNukeImpacts();
    expect(impacts.length).toBeGreaterThan(0);

    // Target tile must be present.
    expect(impacts).toContain(game.ref(50, 50));

    // HydrogenBomb has a larger blast radius than AtomBomb.
    expect(impacts.length).toBeGreaterThanOrEqual(200);

    for (const ref of impacts) {
      expect(typeof ref).toBe("number");
      expect(ref).toBeGreaterThanOrEqual(0);
    }

    expect(game.drainNukeImpacts()).toHaveLength(0);
  });

  test("drainNukeImpacts returns queued tiles for water nukes", async () => {
    const waterGame = await setup(
      "big_plains",
      { infiniteGold: true, instantBuild: true, waterNukes: true },
      [new PlayerInfo("player", PlayerType.Human, "client_id1", "player_id")],
    );
    (waterGame.config() as TestConfig).nukeMagnitudes = vi.fn(() => ({
      inner: 10,
      outer: 10,
    }));

    const waterPlayer = waterGame.player("player_id");
    waterPlayer.conquer(waterGame.ref(1, 1));
    waterPlayer.buildUnit(UnitType.MissileSilo, waterGame.ref(1, 1), {});

    expect(waterGame.drainNukeImpacts()).toHaveLength(0);

    waterGame.addExecution(
      new NukeExecution(
        UnitType.AtomBomb,
        waterPlayer,
        waterGame.ref(50, 50),
        waterGame.ref(1, 1),
      ),
    );
    executeTicks(waterGame, 200);

    const impacts = waterGame.drainNukeImpacts();
    expect(impacts.length).toBeGreaterThan(0);

    // Target tile must be present.
    expect(impacts).toContain(waterGame.ref(50, 50));

    // A tile on the blast boundary (distance exactly 10 from center).
    expect(impacts).toContain(waterGame.ref(40, 50));

    // With inner=outer=10 the blast is a filled circle of radius 10.
    // pi*10^2 ~= 314 tiles; require at least 200 (conservative lower bound
    // accounting for impassable terrain and map edges).
    expect(impacts.length).toBeGreaterThanOrEqual(200);

    for (const ref of impacts) {
      expect(typeof ref).toBe("number");
      expect(ref).toBeGreaterThanOrEqual(0);
    }

    expect(waterGame.drainNukeImpacts()).toHaveLength(0);
  });

  test("stacked atom bombs launch staggered and fly on distinct tiles", () => {
    const silo = player.buildUnit(UnitType.MissileSilo, game.ref(1, 1), {});
    // A silo holds `level` concurrent missiles; raise to 3 so the whole stack launches.
    silo.increaseLevel();
    silo.increaseLevel();
    // Each added level starts on reload cooldown — clear both so all tubes are ready.
    silo.reloadMissile();
    silo.reloadMissile();

    game.addExecution(
      new ConstructionExecution(
        player,
        UnitType.AtomBomb,
        game.ref(150, 150),
        undefined,
        3,
      ),
    );

    // Construction completes and all three NukeExecutions build their nukes.
    executeTicks(game, 3);
    expect(player.units(UnitType.AtomBomb)).toHaveLength(3);

    // Each bomb waits one tick longer than the previous, so once all are
    // moving they trail each other along the same path on distinct tiles.
    executeTicks(game, 4);
    const tiles = player.units(UnitType.AtomBomb).map((n) => n.tile());
    expect(tiles).toHaveLength(3);
    expect(new Set(tiles).size).toBe(3);
  });

  test("stacked atom bombs across silos fire simultaneously, staggered within each silo", () => {
    // At default speed the parabola's early points cluster on the launch
    // tile, so a departed bomb is indistinguishable from a waiting one for
    // several ticks. A high speed makes the first move leave the silo tile.
    (game.config() as TestConfig).setDefaultNukeSpeed(20);

    // Away from the map corner — a parabola launched from the corner has a
    // degenerate first segment that stays on the launch tile.
    const siloA = player.buildUnit(UnitType.MissileSilo, game.ref(50, 50), {});
    const siloB = player.buildUnit(UnitType.MissileSilo, game.ref(50, 54), {});
    for (const silo of [siloA, siloB]) {
      silo.increaseLevel();
      silo.reloadMissile();
    }

    game.addExecution(
      new ConstructionExecution(
        player,
        UnitType.AtomBomb,
        game.ref(150, 150),
        undefined,
        4,
      ),
    );

    // Construction completes and each silo claims two of the four nukes.
    executeTicks(game, 3);
    const atSilo = () =>
      player
        .units(UnitType.AtomBomb)
        .map((n) => n.tile())
        .filter((t) => t === siloA.tile() || t === siloB.tile());
    expect(player.units(UnitType.AtomBomb)).toHaveLength(4);
    expect(atSilo()).toEqual(
      expect.arrayContaining([siloA.tile(), siloB.tile()]),
    );
    expect(atSilo()).toHaveLength(4);

    // One tick later the lead bomb of EACH silo has departed — silos fire
    // simultaneously rather than the second silo waiting on the first.
    executeTicks(game, 1);
    const waiting = atSilo();
    expect(waiting).toHaveLength(2);
    expect(waiting).toContain(siloA.tile());
    expect(waiting).toContain(siloB.tile());

    // Next tick the followers depart too.
    executeTicks(game, 1);
    expect(atSilo()).toHaveLength(0);
  });

  test("stacked bombs beyond loaded silo tubes are dropped, not queued", () => {
    const silo = player.buildUnit(UnitType.MissileSilo, game.ref(50, 50), {});
    // Reloading is driven by the silo's execution (normally added when the
    // silo is built through ConstructionExecution).
    game.addExecution(new MissileSiloExecution(silo));

    game.addExecution(
      new ConstructionExecution(
        player,
        UnitType.AtomBomb,
        game.ref(150, 150),
        undefined,
        3,
      ),
    );

    // Track every distinct bomb ever launched (bombs disappear on detonation).
    const seen = new Set<number>();
    const collect = () => {
      for (const n of player.units(UnitType.AtomBomb)) seen.add(n.id());
    };

    // One loaded tube: exactly one bomb launches, the excess is dropped.
    executeTicks(game, 3);
    collect();
    expect(seen.size).toBe(1);

    // Even after the tube reloads, no further bombs appear.
    executeTicks(game, game.config().SiloCooldown() + 5);
    collect();
    expect(seen.size).toBe(1);
  });

  test("stacked atom bombs launched across successive ticks stagger continuously without overlapping", () => {
    (game.config() as TestConfig).setDefaultNukeSpeed(20);

    const silo = player.buildUnit(UnitType.MissileSilo, game.ref(50, 50), {});
    // Loaded: an upgrade would book departures that delay these launches.
    silo.placeAtLevel(10);

    // Click 1: launch 3 nukes at current tick
    game.addExecution(
      new ConstructionExecution(
        player,
        UnitType.AtomBomb,
        game.ref(150, 150),
        undefined,
        3,
      ),
    );

    // Advance 1 tick, then Click 2: launch 3 more nukes at next tick
    executeTicks(game, 1);
    game.addExecution(
      new ConstructionExecution(
        player,
        UnitType.AtomBomb,
        game.ref(150, 150),
        undefined,
        3,
      ),
    );

    // Give all 6 nukes time to depart the silo
    executeTicks(game, 7);

    // Every launched nuke should occupy a distinct tile (no 2 nukes overlapping on same tile)
    const nukes = player.units(UnitType.AtomBomb);
    expect(nukes).toHaveLength(6);
    const tiles = nukes.map((n) => n.tile());
    expect(new Set(tiles).size).toBe(6);
  });

  test("records bombLaunch and bombLand stats when targeting an unowned tile", () => {
    player.buildUnit(UnitType.MissileSilo, game.ref(1, 1), {});
    const unownedTarget = game.ref(50, 50);
    expect(game.hasOwner(unownedTarget)).toBe(false);

    game.addExecution(
      new NukeExecution(UnitType.HydrogenBomb, player, unownedTarget),
    );
    executeTicks(game, 200);

    const hbomb = game.stats().getPlayerStats(player)?.bombs?.hbomb;
    expect(hbomb?.[BOMB_INDEX_LAUNCH]).toBe(1n);
    expect(hbomb?.[BOMB_INDEX_LAND]).toBe(1n);
  });
});

test("nuke hits a boat's troops whatever tick they land in", async () => {
  const info = new PlayerInfo("p", PlayerType.Human, "p", "p");
  for (let delay = 0; delay < 20; delay++) {
    const game = await setup("half_land_half_ocean", {}, [info]);
    const p = game.player("p");
    for (let y = 0; y < 4; y++) p.conquer(game.ref(7, y));
    p.setTroops(1000);
    const nuke = [UnitType.HydrogenBomb, p, game.ref(7, 0)] as const;
    game.addExecution(
      new TransportShipExecution(p, game.ref(7, 15), 900),
      new NukeExecution(...nuke, game.ref(7, 0), -1, delay, true, true),
    );
    executeTicks(game, delay + 3);
    const away = [...p.outgoingAttacks(), ...p.units(UnitType.TransportShip)];
    const total = away.reduce((sum, a) => sum + a.troops(), p.troops());
    expect(total, `delay ${delay}`).toBeLessThan(500);
  }
});

describe("NukeExecution kill credit", () => {
  const warshipsDestroyed = (g: Game, p: Player) =>
    g.stats().getPlayerStats(p)?.units?.wshp?.[OTHER_INDEX_DESTROY] ?? 0n;

  async function nukeGame(gameMode: GameMode, infos: PlayerInfo[]) {
    const g = await setup(
      "big_plains",
      { infiniteGold: true, instantBuild: true, gameMode, playerTeams: 2 },
      infos,
    );
    (g.config() as TestConfig).nukeMagnitudes = vi.fn(() => ({
      inner: 10,
      outer: 10,
    }));
    const launcher = g.player("launcher_id");
    launcher.conquer(g.ref(1, 1));
    launcher.buildUnit(UnitType.MissileSilo, g.ref(1, 1), {});
    return { g, launcher };
  }

  test("credits only the enemy's units, not the launcher's own or an ally's", async () => {
    const { g, launcher } = await nukeGame(GameMode.FFA, [
      new PlayerInfo("launcher", PlayerType.Human, "c1", "launcher_id"),
      new PlayerInfo("ally", PlayerType.Human, "c2", "ally_id"),
      new PlayerInfo("enemy", PlayerType.Human, "c3", "enemy_id"),
    ]);
    const ally = g.player("ally_id");
    const enemy = g.player("enemy_id");
    launcher.createAllianceRequest(ally)!.accept();

    launcher.buildUnit(UnitType.Warship, g.ref(50, 52), {
      patrolTile: g.ref(50, 52),
    });
    ally.buildUnit(UnitType.Warship, g.ref(52, 50), {
      patrolTile: g.ref(52, 50),
    });
    enemy.buildUnit(UnitType.Warship, g.ref(48, 50), {
      patrolTile: g.ref(48, 50),
    });

    g.addExecution(
      new NukeExecution(UnitType.AtomBomb, launcher, g.ref(50, 50), null),
    );
    executeTicks(g, 200);

    expect(launcher.units(UnitType.Warship)).toHaveLength(0);
    expect(ally.units(UnitType.Warship)).toHaveLength(0);
    expect(enemy.units(UnitType.Warship)).toHaveLength(0);
    expect(launcher.isAlliedWith(ally)).toBe(true);
    expect(warshipsDestroyed(g, launcher)).toBe(1n);
  });

  test("does not credit teammates' units, even a disconnected teammate's", async () => {
    const { g, launcher } = await nukeGame(GameMode.Team, [
      new PlayerInfo(
        "launcher",
        PlayerType.Human,
        "c1",
        "launcher_id",
        false,
        "ALPHA",
      ),
      new PlayerInfo("mate", PlayerType.Human, "c2", "mate_id", false, "ALPHA"),
      new PlayerInfo("afk", PlayerType.Human, "c3", "afk_id", false, "ALPHA"),
      new PlayerInfo(
        "enemy",
        PlayerType.Human,
        "c4",
        "enemy_id",
        false,
        "BETA",
      ),
      new PlayerInfo("e2", PlayerType.Human, "c5", "e2_id", false, "BETA"),
      new PlayerInfo("e3", PlayerType.Human, "c6", "e3_id", false, "BETA"),
    ]);
    const mate = g.player("mate_id");
    const afk = g.player("afk_id");
    const enemy = g.player("enemy_id");
    expect(launcher.isOnSameTeam(afk)).toBe(true);
    expect(launcher.isOnSameTeam(enemy)).toBe(false);
    afk.markDisconnected(true);

    mate.buildUnit(UnitType.Warship, g.ref(52, 50), {
      patrolTile: g.ref(52, 50),
    });
    afk.buildUnit(UnitType.Warship, g.ref(50, 52), {
      patrolTile: g.ref(50, 52),
    });
    enemy.buildUnit(UnitType.Warship, g.ref(48, 50), {
      patrolTile: g.ref(48, 50),
    });

    g.addExecution(
      new NukeExecution(UnitType.AtomBomb, launcher, g.ref(50, 50), null),
    );
    executeTicks(g, 200);

    expect(mate.units(UnitType.Warship)).toHaveLength(0);
    expect(afk.units(UnitType.Warship)).toHaveLength(0);
    expect(enemy.units(UnitType.Warship)).toHaveLength(0);
    expect(warshipsDestroyed(g, launcher)).toBe(1n);
  });
});

describe("NukeExecution alliance break threshold", () => {
  // Uses the real nukeAllianceBreakThreshold. Inner and outer radii are equal,
  // so every tile in the blast weighs 1.
  async function allianceWithTiles(
    nukeType: UnitType.AtomBomb | UnitType.HydrogenBomb,
    tileCount: number,
  ) {
    const g = await setup("big_plains", { infiniteGold: true }, [
      new PlayerInfo("launcher", PlayerType.Human, "c1", "launcher_id"),
      new PlayerInfo("ally", PlayerType.Human, "c2", "ally_id"),
    ]);
    (g.config() as TestConfig).nukeMagnitudes = vi.fn(() => ({
      inner: 50,
      outer: 50,
    }));
    const launcher = g.player("launcher_id");
    const ally = g.player("ally_id");
    launcher.conquer(g.ref(1, 1));
    launcher.buildUnit(UnitType.MissileSilo, g.ref(1, 1), {});
    launcher.createAllianceRequest(ally)!.accept();

    // A 20-wide strip around the target, all within the blast radius.
    for (let i = 0; i < tileCount; i++) {
      ally.conquer(g.ref(90 + (i % 20), 90 + Math.floor(i / 20)));
    }

    g.addExecution(
      new NukeExecution(nukeType, launcher, g.ref(100, 100), null),
    );
    g.executeNextTick(); // init
    g.executeNextTick(); // launch
    return { launcher, ally };
  }

  test.each([
    [UnitType.AtomBomb, 150],
    [UnitType.HydrogenBomb, 1000],
  ] as const)("%s keeps the alliance at %i allied tiles", async (type, n) => {
    const { launcher, ally } = await allianceWithTiles(type, n);
    expect(launcher.isAlliedWith(ally)).toBe(true);
    expect(launcher.isTraitor()).toBe(false);
  });

  test.each([
    [UnitType.AtomBomb, 151],
    [UnitType.HydrogenBomb, 1001],
  ] as const)("%s breaks the alliance at %i allied tiles", async (type, n) => {
    const { launcher, ally } = await allianceWithTiles(type, n);
    expect(launcher.isAlliedWith(ally)).toBe(false);
    expect(launcher.isTraitor()).toBe(true);
  });
});

describe("NukeExecution and MirvExecution allowBetrayal guard", () => {
  async function setupBetrayalGame(infiniteGold = false) {
    const g = await setup("big_plains", { infiniteGold }, [
      new PlayerInfo("launcher", PlayerType.Human, "c1", "launcher_id"),
      new PlayerInfo("ally", PlayerType.Human, "c2", "ally_id"),
    ]);
    (g.config() as TestConfig).nukeMagnitudes = vi.fn(() => ({
      inner: 10,
      outer: 10,
    }));
    (g.config() as TestConfig).nukeAllianceBreakThreshold = vi.fn(() => 5);

    const launcher = g.player("launcher_id");
    const ally = g.player("ally_id");

    launcher.conquer(g.ref(1, 1));
    const silo = launcher.buildUnit(UnitType.MissileSilo, g.ref(1, 1), {});
    launcher.addGold(100_000_000n);
    launcher.createAllianceRequest(ally)!.accept();

    for (let x = 90; x < 99; x++) {
      for (let y = 90; y < 99; y++) {
        ally.conquer(g.ref(x, y));
      }
    }

    return { g, launcher, ally, silo };
  }

  test("NukeExecution with allowBetrayal=false blocks launch before spending gold or silo cooldown", async () => {
    const { g, launcher, ally, silo } = await setupBetrayalGame(false);
    const goldBefore = launcher.gold();
    const target = g.ref(94, 94);

    g.addExecution(
      new NukeExecution(
        UnitType.AtomBomb,
        launcher,
        target,
        null,
        -1,
        0,
        true,
        false,
        false,
      ),
    );

    g.executeNextTick(); // init
    const updates = g.executeNextTick(); // tick

    expect(updates[GameUpdateType.NukeLaunchBlocked]).toEqual([
      {
        type: GameUpdateType.NukeLaunchBlocked,
        playerID: launcher.smallID(),
        tile: target,
      },
    ]);
    expect(launcher.units(UnitType.AtomBomb)).toHaveLength(0);
    expect(launcher.gold()).toBe(goldBefore);
    expect(silo.isInCooldown()).toBe(false);
    expect(launcher.isAlliedWith(ally)).toBe(true);
    expect(launcher.isTraitor()).toBe(false);
  });

  test.each([true, undefined] as const)(
    "NukeExecution with allowBetrayal=%s launches and breaks alliance",
    async (allowBetrayal) => {
      const { g, launcher, ally, silo } = await setupBetrayalGame(false);
      const goldBefore = launcher.gold();
      const target = g.ref(94, 94);

      g.addExecution(
        new NukeExecution(
          UnitType.AtomBomb,
          launcher,
          target,
          null,
          -1,
          0,
          true,
          false,
          allowBetrayal,
        ),
      );

      g.executeNextTick(); // init
      const updates = g.executeNextTick(); // tick

      expect(updates[GameUpdateType.NukeLaunchBlocked]).toHaveLength(0);
      expect(launcher.units(UnitType.AtomBomb)).toHaveLength(1);
      expect(launcher.gold()).toBeLessThan(goldBefore);
      expect(silo.isInCooldown()).toBe(true);
      expect(launcher.isAlliedWith(ally)).toBe(false);
      expect(launcher.isTraitor()).toBe(true);
    },
  );

  test.each(["traitor", "disconnected"] as const)(
    "NukeExecution with allowBetrayal=false allows launch when affected ally is %s",
    async (state) => {
      const { g, launcher, ally } = await setupBetrayalGame(true);
      if (state === "traitor") {
        ally.markTraitor();
      } else {
        ally.markDisconnected(true);
      }

      const target = g.ref(94, 94);
      g.addExecution(
        new NukeExecution(
          UnitType.AtomBomb,
          launcher,
          target,
          null,
          -1,
          0,
          true,
          false,
          false,
        ),
      );

      g.executeNextTick(); // init
      const updates = g.executeNextTick(); // tick

      expect(updates[GameUpdateType.NukeLaunchBlocked]).toHaveLength(0);
      expect(launcher.units(UnitType.AtomBomb)).toHaveLength(1);
      expect(launcher.isAlliedWith(ally)).toBe(false);
      expect(launcher.isTraitor()).toBe(false);
    },
  );

  test("MIRVExecution with allowBetrayal=false blocks launch against non-traitor, connected ally", async () => {
    const { g, launcher, ally, silo } = await setupBetrayalGame(false);
    const goldBefore = launcher.gold();
    const target = g.ref(94, 94);

    g.addExecution(new MirvExecution(launcher, target, false));

    g.executeNextTick(); // init
    const updates = g.executeNextTick(); // tick

    expect(updates[GameUpdateType.NukeLaunchBlocked]).toEqual([
      {
        type: GameUpdateType.NukeLaunchBlocked,
        playerID: launcher.smallID(),
        tile: target,
      },
    ]);
    expect(launcher.units(UnitType.MIRV)).toHaveLength(0);
    expect(launcher.gold()).toBe(goldBefore);
    expect(silo.isInCooldown()).toBe(false);
    expect(launcher.isAlliedWith(ally)).toBe(true);
    expect(launcher.isTraitor()).toBe(false);
  });

  test("MIRVExecution with allowBetrayal=true launches against ally and breaks alliance", async () => {
    const { g, launcher, ally } = await setupBetrayalGame(false);
    const goldBefore = launcher.gold();
    const target = g.ref(94, 94);

    g.addExecution(new MirvExecution(launcher, target, true));

    g.executeNextTick(); // init
    const updates = g.executeNextTick(); // tick

    expect(updates[GameUpdateType.NukeLaunchBlocked]).toHaveLength(0);
    expect(launcher.units(UnitType.MIRV)).toHaveLength(1);
    expect(launcher.gold()).toBeLessThan(goldBefore);
    expect(launcher.isAlliedWith(ally)).toBe(false);
    expect(launcher.isTraitor()).toBe(true);
  });

  test.each(["traitor", "disconnected"] as const)(
    "MIRVExecution with allowBetrayal=false allows launch when target ally is %s",
    async (state) => {
      const { g, launcher, ally } = await setupBetrayalGame(true);
      if (state === "traitor") {
        ally.markTraitor();
      } else {
        ally.markDisconnected(true);
      }

      const target = g.ref(94, 94);
      g.addExecution(new MirvExecution(launcher, target, false));

      g.executeNextTick(); // init
      const updates = g.executeNextTick(); // tick

      expect(updates[GameUpdateType.NukeLaunchBlocked]).toHaveLength(0);
      expect(launcher.units(UnitType.MIRV)).toHaveLength(1);
      expect(launcher.isAlliedWith(ally)).toBe(false);
      expect(launcher.isTraitor()).toBe(false);
    },
  );

  test("snapshot/restore preserves allowBetrayal=false for ConstructionExecution, NukeExecution, and MIRVExecution", async () => {
    const { g, launcher } = await setupBetrayalGame(true);
    const target = g.ref(94, 94);

    g.addExecution(
      new ConstructionExecution(
        launcher,
        UnitType.AtomBomb,
        target,
        undefined,
        1,
        false,
      ),
    );
    g.addExecution(
      new NukeExecution(
        UnitType.AtomBomb,
        launcher,
        target,
        null,
        -1,
        0,
        true,
        false,
        false,
      ),
    );
    g.addExecution(new MirvExecution(launcher, target, false));

    // Snapshot immediately before their first tick runs (all 3 executions queued)
    const bytes = snapshotGame(g);
    const restored = await restoreTestGame(bytes, "big_plains");
    (restored.config() as TestConfig).nukeMagnitudes = vi.fn(() => ({
      inner: 10,
      outer: 10,
    }));
    (restored.config() as TestConfig).nukeAllianceBreakThreshold = vi.fn(
      () => 5,
    );

    const restoredLauncher = restored.player("launcher_id");
    const restoredAlly = restored.player("ally_id");

    // Tick 1: init queued executions, Tick 2: run NukeExecution/MirvExecution + ConstructionExecution spawns NukeExecution, Tick 3: spawned NukeExecution ticks
    let blockedCount = 0;
    for (let i = 0; i < 3; i++) {
      const updates = restored.executeNextTick();
      blockedCount += updates[GameUpdateType.NukeLaunchBlocked].length;
    }

    expect(blockedCount).toBe(3);
    expect(restoredLauncher.units(UnitType.AtomBomb)).toHaveLength(0);
    expect(restoredLauncher.units(UnitType.MIRV)).toHaveLength(0);
    expect(restoredLauncher.isAlliedWith(restoredAlly)).toBe(true);
    expect(restoredLauncher.isTraitor()).toBe(false);
  });

  test("snapshot/restore defaults omitted allowBetrayal to true for ConstructionExecution, NukeExecution, and MIRVExecution", async () => {
    for (const kind of ["Construction", "Nuke", "MIRV"] as const) {
      const { g, launcher } = await setupBetrayalGame(true);
      const target = g.ref(94, 94);

      if (kind === "Construction") {
        g.addExecution(
          new ConstructionExecution(
            launcher,
            UnitType.AtomBomb,
            target,
            undefined,
            1,
            false,
          ),
        );
      } else if (kind === "Nuke") {
        g.addExecution(
          new NukeExecution(
            UnitType.AtomBomb,
            launcher,
            target,
            null,
            -1,
            0,
            true,
            false,
            false,
          ),
        );
      } else {
        g.addExecution(new MirvExecution(launcher, target, false));
      }

      const bytes = snapshotGame(g);
      const root = decodeSnapshotValue(bytes) as {
        execs: Array<{ t: string; d: Record<string, unknown> }>;
      };
      const rec = root.execs.find((e) => e.t === kind);
      expect(rec).toBeDefined();
      delete rec!.d.allowBetrayal;

      const restored = await restoreTestGame(
        encodeSnapshotValue(root),
        "big_plains",
      );
      (restored.config() as TestConfig).nukeMagnitudes = vi.fn(() => ({
        inner: 10,
        outer: 10,
      }));
      (restored.config() as TestConfig).nukeAllianceBreakThreshold = vi.fn(
        () => 5,
      );

      executeTicks(restored, 3);
      const restoredLauncher = restored.player("launcher_id");
      const restoredAlly = restored.player("ally_id");
      expect(restoredLauncher.isAlliedWith(restoredAlly)).toBe(false);
      expect(restoredLauncher.isTraitor()).toBe(true);
    }
  });

  test("unbuildable NukeExecution and MIRVExecution with allowBetrayal=false skip scan and emit no NukeLaunchBlocked", async () => {
    const cases = ["noGold", "noSilo", "cooldown", "dead"] as const;
    for (const reason of cases) {
      const { g, launcher, silo } = await setupBetrayalGame(false);
      if (reason === "noGold") {
        launcher.removeGold(launcher.gold());
      } else if (reason === "noSilo") {
        silo.delete(false);
      } else if (reason === "cooldown") {
        silo.launch();
      } else {
        for (const t of Array.from(launcher.tiles())) {
          launcher.relinquish(t);
        }
      }

      const scanSpy = vi.spyOn(g, "forEachTileInCircle");
      const target = g.ref(94, 94);
      g.addExecution(
        new NukeExecution(
          UnitType.AtomBomb,
          launcher,
          target,
          null,
          -1,
          0,
          true,
          false,
          false,
        ),
      );
      g.addExecution(new MirvExecution(launcher, target, false));

      g.executeNextTick(); // init
      const updates = g.executeNextTick(); // tick

      expect(updates[GameUpdateType.NukeLaunchBlocked]).toHaveLength(0);
      expect(scanSpy).not.toHaveBeenCalled();
      expect(launcher.units(UnitType.AtomBomb)).toHaveLength(0);
      expect(launcher.units(UnitType.MIRV)).toHaveLength(0);
    }
  });

  test("bulk ConstructionExecution with allowBetrayal=false deduplicates blocked ally to 1 update", async () => {
    const { g, launcher, ally } = await setupBetrayalGame(true);
    const target = g.ref(94, 94);

    g.addExecution(
      new ConstructionExecution(
        launcher,
        UnitType.AtomBomb,
        target,
        undefined,
        5,
        false,
      ),
    );

    let blockedCount = 0;
    for (let i = 0; i < 3; i++) {
      const updates = g.executeNextTick();
      blockedCount += updates[GameUpdateType.NukeLaunchBlocked].length;
    }

    expect(blockedCount).toBe(1);
    expect(launcher.units(UnitType.AtomBomb)).toHaveLength(0);
    expect(launcher.isAlliedWith(ally)).toBe(true);
  });

  test("bulk ConstructionExecution with allowBetrayal=false on enemy launches 1 per ready silo without spurious blocks", async () => {
    const { g, launcher } = await setupBetrayalGame(true);
    // A second ready silo: the batch must keep launching past the first bomb.
    launcher.conquer(g.ref(1, 3));
    launcher.buildUnit(UnitType.MissileSilo, g.ref(1, 3), {});
    const enemyTarget = g.ref(150, 150);

    g.addExecution(
      new ConstructionExecution(
        launcher,
        UnitType.AtomBomb,
        enemyTarget,
        undefined,
        5,
        false,
      ),
    );

    let blockedCount = 0;
    for (let i = 0; i < 3; i++) {
      const updates = g.executeNextTick();
      blockedCount += updates[GameUpdateType.NukeLaunchBlocked].length;
    }

    expect(blockedCount).toBe(0);
    expect(launcher.units(UnitType.AtomBomb)).toHaveLength(2);
  });

  test("HydrogenBomb respects allowBetrayal=false and allowBetrayal=true", async () => {
    const { g, launcher, ally } = await setupBetrayalGame(true);
    const target = g.ref(94, 94);

    g.addExecution(
      new NukeExecution(
        UnitType.HydrogenBomb,
        launcher,
        target,
        null,
        -1,
        0,
        true,
        false,
        false,
      ),
    );
    g.executeNextTick();
    const blockedUpdates = g.executeNextTick();
    expect(blockedUpdates[GameUpdateType.NukeLaunchBlocked]).toHaveLength(1);
    expect(launcher.units(UnitType.HydrogenBomb)).toHaveLength(0);
    expect(launcher.isAlliedWith(ally)).toBe(true);

    g.addExecution(
      new NukeExecution(
        UnitType.HydrogenBomb,
        launcher,
        target,
        null,
        -1,
        0,
        true,
        false,
        true,
      ),
    );
    g.executeNextTick();
    const allowedUpdates = g.executeNextTick();
    expect(allowedUpdates[GameUpdateType.NukeLaunchBlocked]).toHaveLength(0);
    expect(launcher.units(UnitType.HydrogenBomb)).toHaveLength(1);
    expect(launcher.isAlliedWith(ally)).toBe(false);
    expect(launcher.isTraitor()).toBe(true);
  });

  test("structure-only betrayal is blocked when allowBetrayal=false", async () => {
    const g = await setup(
      "big_plains",
      { infiniteGold: true, instantBuild: true },
      [
        new PlayerInfo("launcher", PlayerType.Human, "c1", "launcher_id"),
        new PlayerInfo("ally", PlayerType.Human, "c2", "ally_id"),
      ],
    );
    (g.config() as TestConfig).nukeMagnitudes = vi.fn(() => ({
      inner: 10,
      outer: 10,
    }));
    (g.config() as TestConfig).nukeAllianceBreakThreshold = vi.fn(() => 5);
    const launcher = g.player("launcher_id");
    const ally = g.player("ally_id");
    launcher.conquer(g.ref(10, 10));
    launcher.buildUnit(UnitType.MissileSilo, g.ref(10, 10), {});
    // Only 1 ally tile (below threshold 5) + 1 allied structure.
    ally.conquer(g.ref(90, 90));
    ally.buildUnit(UnitType.Port, g.ref(90, 90), {});
    launcher.createAllianceRequest(ally)!.accept();

    g.addExecution(
      new NukeExecution(
        UnitType.AtomBomb,
        launcher,
        g.ref(90, 90),
        null,
        -1,
        0,
        true,
        false,
        false,
      ),
    );
    g.executeNextTick();
    const updates = g.executeNextTick();
    expect(updates[GameUpdateType.NukeLaunchBlocked]).toHaveLength(1);
    expect(launcher.units(UnitType.AtomBomb)).toHaveLength(0);
    expect(launcher.isAlliedWith(ally)).toBe(true);
  });

  test("mixed traitor + loyal allies in blast radius still blocks when allowBetrayal=false", async () => {
    const g = await setup(
      "big_plains",
      { infiniteGold: true, instantBuild: true },
      [
        new PlayerInfo("launcher", PlayerType.Human, "c1", "launcher_id"),
        new PlayerInfo("loyal", PlayerType.Human, "c2", "loyal_id"),
        new PlayerInfo("traitor", PlayerType.Human, "c3", "traitor_id"),
      ],
    );
    (g.config() as TestConfig).nukeMagnitudes = vi.fn(() => ({
      inner: 10,
      outer: 10,
    }));
    (g.config() as TestConfig).nukeAllianceBreakThreshold = vi.fn(() => 5);
    const launcher = g.player("launcher_id");
    const loyal = g.player("loyal_id");
    const traitor = g.player("traitor_id");
    launcher.conquer(g.ref(10, 10));
    launcher.buildUnit(UnitType.MissileSilo, g.ref(10, 10), {});
    for (let x = 90; x < 94; x++) {
      for (let y = 90; y < 94; y++) {
        loyal.conquer(g.ref(x, y));
        traitor.conquer(g.ref(x + 4, y));
      }
    }
    launcher.createAllianceRequest(loyal)!.accept();
    launcher.createAllianceRequest(traitor)!.accept();
    traitor.markTraitor();

    g.addExecution(
      new NukeExecution(
        UnitType.AtomBomb,
        launcher,
        g.ref(94, 92),
        null,
        -1,
        0,
        true,
        false,
        false,
      ),
    );
    g.executeNextTick();
    const updates = g.executeNextTick();
    expect(updates[GameUpdateType.NukeLaunchBlocked]).toHaveLength(1);
    expect(launcher.units(UnitType.AtomBomb)).toHaveLength(0);
    expect(launcher.isAlliedWith(loyal)).toBe(true);
  });

  test("freeLaunch=true and MIRVWarhead bypass allowBetrayal=false", async () => {
    const { g, launcher, ally } = await setupBetrayalGame(true);
    const target = g.ref(94, 94);

    g.addExecution(
      new NukeExecution(
        UnitType.AtomBomb,
        launcher,
        target,
        g.ref(10, 10),
        -1,
        0,
        true,
        true,
        false,
      ),
    );
    g.addExecution(
      new NukeExecution(
        UnitType.MIRVWarhead,
        launcher,
        target,
        g.ref(10, 10),
        -1,
        0,
        true,
        false,
        false,
      ),
    );

    g.executeNextTick();
    const updates = g.executeNextTick();
    expect(updates[GameUpdateType.NukeLaunchBlocked]).toHaveLength(0);
    expect(launcher.units(UnitType.AtomBomb)).toHaveLength(1);
    expect(launcher.units(UnitType.MIRVWarhead)).toHaveLength(1);
    expect(launcher.isAlliedWith(ally)).toBe(true);
  });

  test("Executor end-to-end forwards build_unit allowBetrayal=false and blocks launch", async () => {
    const { g, launcher, ally } = await setupBetrayalGame(true);
    const target = g.ref(94, 94);
    const executor = new Executor(g, "game-1", "c1");

    const execs = executor.createExecs({
      turnNumber: 1,
      intents: [
        {
          type: "build_unit",
          clientID: "c1",
          unit: UnitType.AtomBomb,
          tile: target,
          allowBetrayal: false,
        },
      ],
    });
    g.addExecution(...execs);

    let blocked = 0;
    for (let i = 0; i < 3; i++) {
      blocked += g.executeNextTick()[GameUpdateType.NukeLaunchBlocked].length;
    }
    expect(blocked).toBe(1);
    expect(launcher.units(UnitType.AtomBomb)).toHaveLength(0);
    expect(launcher.isAlliedWith(ally)).toBe(true);
  });

  test("post-init / pre-tick snapshot round-trip preserves allowBetrayal=false", async () => {
    const { g, launcher } = await setupBetrayalGame(true);
    const target = g.ref(94, 94);

    g.addExecution(
      new NukeExecution(
        UnitType.AtomBomb,
        launcher,
        target,
        null,
        -1,
        0,
        true,
        false,
        false,
      ),
    );
    g.addExecution(new MirvExecution(launcher, target, false));

    // Tick 1 runs init() without running tick() on the newly added executions.
    g.executeNextTick();

    const restored = await restoreTestGame(snapshotGame(g), "big_plains");
    (restored.config() as TestConfig).nukeMagnitudes = vi.fn(() => ({
      inner: 10,
      outer: 10,
    }));
    (restored.config() as TestConfig).nukeAllianceBreakThreshold = vi.fn(
      () => 5,
    );

    const updates = restored.executeNextTick();
    expect(updates[GameUpdateType.NukeLaunchBlocked]).toHaveLength(2);
    expect(
      restored.player("launcher_id").units(UnitType.AtomBomb),
    ).toHaveLength(0);
    expect(restored.player("launcher_id").units(UnitType.MIRV)).toHaveLength(0);
  });
});
