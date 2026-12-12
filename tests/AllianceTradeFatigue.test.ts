import {
  GameMode,
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { readVersioned } from "@openfront/engine-lib/snapshot/SnapshotType";
import {
  ALLIANCE_FATIGUE_DECAY_TICKS,
  ALLIANCE_FATIGUE_FLOOR,
  ALLIANCE_UNALLIED_SHIP_MIN,
} from "@openfront/engine/configuration/EngineConfig";
import { TradeShipExecution } from "@openfront/engine/execution/TradeShipExecution";
import { TrainExecution } from "@openfront/engine/execution/TrainExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { GameImpl, GameSnapshot } from "@openfront/engine/game/GameImpl";
import { TrainStation } from "@openfront/engine/game/TrainStation";
import { snapshotGame } from "@openfront/engine/snapshot/GameSnapshot";
import { SnapshotWriter } from "@openfront/engine/snapshot/SnapshotContext";
import { setup } from "./util/Setup";
import { diffSnapshots, roundTrip } from "./util/Snapshot";

const MIN = 60 * 10;
const GRACE = 5 * MIN; // default alliance duration
const FLOOR_AT = GRACE + ALLIANCE_FATIGUE_DECAY_TICKS;

async function twoPlayers(config: Partial<GameConfig> = {}) {
  const game = (await setup("plains", {
    instantBuild: true,
    ...config,
  })) as GameImpl;
  const a = game.addPlayer(
    new PlayerInfo("alice", PlayerType.Human, "client_a", "alice"),
  );
  const b = game.addPlayer(
    new PlayerInfo("bob", PlayerType.Human, "client_b", "bob"),
  );
  return { game, a, b };
}

/** Jumps the clock without running executions, so alliances end only when told to. */
function advance(game: Game, ticks: number): void {
  (game as unknown as { _ticks: number })._ticks += ticks;
}

function ally(game: Game, a: Player, b: Player) {
  return game.createAlliance(a, b);
}

function ship(game: Game, a: Player, b: Player): number {
  return game.allianceTradeMultiplier(a, b, "ship");
}

function train(game: Game, a: Player, b: Player): number {
  return game.allianceTradeMultiplier(a, b, "train");
}

describe("alliance trade fatigue: formulas", () => {
  test("full payout through the first alliance cycle, then linear to the floor", async () => {
    const { game } = await twoPlayers();
    const c = game.config();
    expect(c.allianceTradeFatigueMultiplier(0)).toBe(1);
    expect(c.allianceTradeFatigueMultiplier(GRACE)).toBe(1);
    expect(
      c.allianceTradeFatigueMultiplier(
        GRACE + ALLIANCE_FATIGUE_DECAY_TICKS / 2,
      ),
    ).toBeCloseTo((1 + ALLIANCE_FATIGUE_FLOOR) / 2, 10);
    expect(c.allianceTradeFatigueMultiplier(FLOOR_AT)).toBe(
      ALLIANCE_FATIGUE_FLOOR,
    );
    expect(c.allianceTradeFatigueMultiplier(FLOOR_AT * 3)).toBe(
      ALLIANCE_FATIGUE_FLOOR,
    );
  });

  test("grace follows a custom alliance duration, capped at 5 min", async () => {
    for (const [minutes, graceMinutes] of [
      [2, 2],
      [5, 5],
      [10, 5],
      [15, 5],
    ]) {
      const { game } = await twoPlayers({ customAllianceDuration: minutes });
      const c = game.config();
      expect(c.allianceFatigueGraceTicks()).toBe(graceMinutes * MIN);
      expect(c.allianceTradeFatigueMultiplier(graceMinutes * MIN)).toBe(1);
      expect(
        c.allianceTradeFatigueMultiplier(
          graceMinutes * MIN + ALLIANCE_FATIGUE_DECAY_TICKS,
        ),
      ).toBe(ALLIANCE_FATIGUE_FLOOR);
    }
  });

  test("a long custom alliance already decays during its first cycle", async () => {
    const { game, a, b } = await twoPlayers({ customAllianceDuration: 15 });
    ally(game, a, b);
    advance(game, 15 * MIN);
    // 10 min into the decay when the first 15 min cycle is up for renewal.
    expect(a.allianceWith(b)).not.toBeNull();
    expect(train(game, a, b)).toBeCloseTo(0.825, 10);
  });

  test("allied trains drop from 35k to 22.75k at the floor", async () => {
    const { game, a } = await twoPlayers();
    const c = game.config();
    expect(c.trainGold("ally", 0, a, 1)).toBe(35_000n);
    expect(c.trainGold("ally", 0, a, ALLIANCE_FATIGUE_FLOOR)).toBe(22_750n);
    expect(c.trainGold("ally", 0, a)).toBe(35_000n);
    expect(c.trainGold("other", 0, a)).toBe(25_000n);
  });

  test("unallied ships never start below what the alliance paid, and recover within ~6.7 min", async () => {
    const { game } = await twoPlayers();
    const c = game.config();
    for (const allied of [GRACE + MIN, GRACE + 10 * MIN, FLOOR_AT, 60 * MIN]) {
      const atEnd = c.allianceTradeFatigueMultiplier(allied);
      const start = c.unalliedTradeShipMultiplier(
        Math.min(allied, c.allianceFatigueMaxTicks()),
        0,
      );
      expect(start).toBeGreaterThanOrEqual(atEnd);
      expect(start).toBeGreaterThanOrEqual(ALLIANCE_UNALLIED_SHIP_MIN);
      let prev = start;
      for (let t = 0; t <= 7 * MIN; t += 10) {
        const m = c.unalliedTradeShipMultiplier(allied, t);
        expect(m).toBeGreaterThanOrEqual(prev);
        prev = m;
      }
      expect(
        c.unalliedTradeShipMultiplier(allied, ALLIANCE_FATIGUE_DECAY_TICKS / 3),
      ).toBe(1);
    }
    expect(c.unalliedTradeShipMultiplier(GRACE, 0)).toBe(1);
  });
});

describe("alliance trade fatigue: pair history", () => {
  test("fresh alliance pays full, decays to the floor while allied", async () => {
    const { game, a, b } = await twoPlayers();
    ally(game, a, b);
    expect(ship(game, a, b)).toBe(1);
    advance(game, GRACE);
    expect(train(game, a, b)).toBe(1);
    advance(game, ALLIANCE_FATIGUE_DECAY_TICKS / 2);
    expect(ship(game, b, a)).toBeCloseTo((1 + ALLIANCE_FATIGUE_FLOOR) / 2, 10);
    advance(game, ALLIANCE_FATIGUE_DECAY_TICKS);
    expect(ship(game, a, b)).toBe(ALLIANCE_FATIGUE_FLOOR);
    expect(train(game, a, b)).toBe(ALLIANCE_FATIGUE_FLOOR);
  });

  test("players who never allied, or the same player, are unaffected", async () => {
    const { game, a, b } = await twoPlayers();
    expect(ship(game, a, b)).toBe(1);
    expect(train(game, a, b)).toBe(1);
    expect(ship(game, a, a)).toBe(1);
  });

  test("lapsing: trains go straight back to neutral, ships step up and recover", async () => {
    const { game, a, b } = await twoPlayers();
    const alliance = ally(game, a, b);
    advance(game, FLOOR_AT);
    game.expireAlliance(alliance);
    expect(train(game, a, b)).toBe(1);
    expect(ship(game, a, b)).toBeCloseTo(ALLIANCE_UNALLIED_SHIP_MIN, 10);
    advance(game, ALLIANCE_FATIGUE_DECAY_TICKS / 3);
    expect(ship(game, a, b)).toBe(1);
  });

  test("a 60 min alliance still recovers within ~6.7 min", async () => {
    const { game, a, b } = await twoPlayers();
    const alliance = ally(game, a, b);
    advance(game, 60 * MIN);
    game.expireAlliance(alliance);
    advance(game, ALLIANCE_FATIGUE_DECAY_TICKS / 3);
    expect(ship(game, a, b)).toBe(1);
  });

  test("re-allying resumes the fatigue instead of resetting it", async () => {
    const { game, a, b } = await twoPlayers();
    let alliance = ally(game, a, b);
    advance(game, 15 * MIN);
    game.expireAlliance(alliance);
    advance(game, 5 * MIN);
    expect(ship(game, a, b)).toBeGreaterThan(
      game.config().allianceTradeFatigueMultiplier(15 * MIN),
    );
    alliance = ally(game, b, a);
    expect(ship(game, a, b)).toBe(
      game.config().allianceTradeFatigueMultiplier(15 * MIN),
    );
    advance(game, MIN);
    expect(train(game, a, b)).toBe(
      game.config().allianceTradeFatigueMultiplier(16 * MIN),
    );
  });

  test("a betrayal never lowers either side's ship payout", async () => {
    for (const allied of [
      GRACE / 2,
      GRACE + 3 * MIN,
      GRACE + 10 * MIN,
      FLOOR_AT,
    ]) {
      const { game, a, b } = await twoPlayers();
      const alliance = ally(game, a, b);
      advance(game, allied);
      const before = ship(game, a, b);
      game.breakAlliance(a, alliance);
      expect(ship(game, a, b)).toBeGreaterThanOrEqual(before);
      expect(ship(game, b, a)).toBeGreaterThanOrEqual(before);
    }
  });

  test("an eliminated player's alliances count as ended", async () => {
    const { game, a, b } = await twoPlayers();
    ally(game, a, b);
    advance(game, FLOOR_AT);
    game.removeAlliancesByPlayerSilently(b);
    expect(a.isAlliedWith(b)).toBe(false);
    expect(ship(game, a, b)).toBeCloseTo(ALLIANCE_UNALLIED_SHIP_MIN, 10);
  });

  test("the scenario editor taking an alliance back leaves no history", async () => {
    const { game, a, b } = await twoPlayers();
    const alliance = ally(game, a, b);
    advance(game, FLOOR_AT);
    game.removeAlliance(alliance);
    expect(ship(game, a, b)).toBe(1);
  });

  test("a nation the scenario editor removes comes back with no alliance past", async () => {
    const game = (await setup("plains", { instantBuild: true }, [
      new PlayerInfo("alice", PlayerType.Human, "client_a", "alice"),
    ])) as GameImpl;
    const a = game.player("alice");
    const info = new PlayerInfo("nation", PlayerType.Nation, null, "nation");
    const n = game.addNation(info);
    const c = game.addPlayer(
      new PlayerInfo("carol", PlayerType.Human, "client_c", "carol"),
    );
    for (const other of [a, c]) {
      const alliance = ally(game, n, other);
      advance(game, FLOOR_AT);
      game.expireAlliance(alliance);
    }
    const ac = ally(game, a, c);
    advance(game, FLOOR_AT);
    game.expireAlliance(ac);
    game.removeNation(n);
    game.restoreNation(info);
    expect(ship(game, n, a)).toBe(1);
    expect(ship(game, n, c)).toBe(1);
    expect(ship(game, a, c)).toBeCloseTo(ALLIANCE_UNALLIED_SHIP_MIN, 10);
  });

  test("teammates are never fatigued", async () => {
    const game = (await setup("plains", {
      gameMode: GameMode.Team,
      playerTeams: 2,
    })) as GameImpl;
    const a = game.addPlayer(
      new PlayerInfo("alice", PlayerType.Human, "client_a", "alice"),
    );
    const b = game.addPlayer(
      new PlayerInfo("bob", PlayerType.Human, "client_b", "bob"),
      a.team(),
    );
    expect(a.isOnSameTeam(b)).toBe(true);
    advance(game, FLOOR_AT);
    expect(ship(game, a, b)).toBe(1);
    expect(train(game, a, b)).toBe(1);
  });
});

describe("alliance trade fatigue: payouts", () => {
  test("allied train stops pay the fatigued rate to both sides", async () => {
    const { game, a, b } = await twoPlayers({ instantBuild: true });
    b.conquer(game.ref(10, 10));
    const city = b.buildUnit(UnitType.City, game.ref(10, 10), {});
    const station = new TrainStation(game, city);
    const trainExecution = {
      owner: () => a,
      tradeStopsVisited: () => 0,
    } as unknown as TrainExecution;

    ally(game, a, b);
    advance(game, FLOOR_AT);
    const aBefore = a.gold();
    const bBefore = b.gold();
    station.onTrainStop(trainExecution);
    expect(a.gold() - aBefore).toBe(22_750n);
    expect(b.gold() - bBefore).toBe(22_750n);
  });

  async function shipRoute() {
    const game = await setup("half_land_half_ocean", { instantBuild: true }, [
      new PlayerInfo("origin", PlayerType.Human, null, "origin"),
      new PlayerInfo("partner", PlayerType.Human, null, "partner"),
      new PlayerInfo("pirate", PlayerType.Human, null, "pirate"),
    ]);
    const origin = game.player("origin");
    const partner = game.player("partner");
    const pirate = game.player("pirate");
    for (let i = 0; i < 50; i++) game.executeNextTick();
    const port = (owner: Player, y: number) => {
      owner.conquer(game.ref(7, y));
      return owner.buildUnit(UnitType.Port, game.ref(7, y), {});
    };
    const srcPort = port(origin, 1);
    const dstPort = port(partner, 14);
    port(pirate, 8);
    return { game, origin, partner, pirate, srcPort, dstPort };
  }

  function sail(game: Game, execution: TradeShipExecution) {
    for (let i = 0; i < 200 && execution.isActive(); i++) {
      game.executeNextTick();
    }
    expect(execution.isActive()).toBe(false);
  }

  test("long-term allies' trade ships pay the fatigued rate", async () => {
    const { game, origin, partner, srcPort, dstPort } = await shipRoute();
    const alliance = ally(game, origin, partner);
    advance(game, FLOOR_AT);
    // Keep the alliance alive across the real ticks the ship sails.
    alliance.extend();
    const execution = new TradeShipExecution(origin, srcPort, dstPort);
    game.addExecution(execution);
    const before = partner.tradeGold();
    sail(game, execution);
    const tiles = (execution as unknown as { tilesTraveled: number })
      .tilesTraveled;
    const full = game.config().tradeShipGold(tiles, origin);
    const gained = partner.tradeGold() - before;
    expect(gained).toBe(
      game.config().tradeShipGold(tiles, origin, ship(game, origin, partner)),
    );
    expect(Number(gained)).toBeCloseTo(
      Number(full) * ALLIANCE_FATIGUE_FLOOR,
      -2,
    );
  });

  test("pirated ships pay full no matter how long the traders were allied", async () => {
    const { game, origin, partner, pirate, srcPort, dstPort } =
      await shipRoute();
    const alliance = ally(game, origin, partner);
    advance(game, FLOOR_AT);
    alliance.extend();
    const execution = new TradeShipExecution(origin, srcPort, dstPort);
    game.addExecution(execution);
    game.executeNextTick();
    game.executeNextTick();
    const [tradeShip] = origin.units(UnitType.TradeShip);
    pirate.captureUnit(tradeShip);
    sail(game, execution);
    const tiles = (execution as unknown as { tilesTraveled: number })
      .tilesTraveled;
    expect(pirate.piracyGold()).toBe(
      game.config().tradeShipGold(tiles, pirate),
    );
  });
});

describe("alliance trade fatigue: snapshots", () => {
  async function historyGame() {
    const { game, a, b } = await twoPlayers();
    const c = game.addPlayer(
      new PlayerInfo("carol", PlayerType.Human, "client_c", "carol"),
    );
    const ab = ally(game, a, b);
    ally(game, a, c);
    advance(game, GRACE + 4 * MIN);
    game.expireAlliance(ab);
    advance(game, MIN);
    return { game, a, b, c };
  }

  test("history survives a round trip, both allied and recovering", async () => {
    const { game, a, b, c } = await historyGame();
    const { bytes, again, restored } = await roundTrip(game, "plains");
    expect(diffSnapshots(bytes, again)).toEqual([]);
    const ra = restored.player(a.id());
    const rb = restored.player(b.id());
    const rc = restored.player(c.id());
    expect(ship(restored, ra, rb)).toBe(ship(game, a, b));
    expect(ship(restored, ra, rc)).toBe(ship(game, a, c));
    expect(ship(game, a, b)).toBeLessThan(1);
    expect(ship(game, a, c)).toBeLessThan(1);

    for (let i = 0; i < 20; i++) {
      game.executeNextTick();
      restored.executeNextTick();
    }
    expect(diffSnapshots(snapshotGame(game), snapshotGame(restored))).toEqual(
      [],
    );
  });

  test("v1 game records migrate to an empty history", async () => {
    const { game } = await twoPlayers();
    const g = game as GameImpl;
    const v1: Partial<ReturnType<GameImpl["snapshotState"]>> = g.snapshotState(
      new SnapshotWriter(g),
    );
    delete v1.allianceTradeHistory;
    const migrated = readVersioned(GameSnapshot, { v: 1, d: v1 });
    expect(migrated.allianceTradeHistory).toEqual([]);
  });
});
