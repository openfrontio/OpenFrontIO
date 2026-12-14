import {
  Difficulty,
  GameType,
  Gold,
  PlayerInfo,
  PlayerType,
  TerrainType,
  TerraNullius,
  Tick,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { PlayerLike } from "@openfront/engine-api/game/ReadViews";
import { TeamCountConfig } from "@openfront/engine-api/Schemas";
import { NukeType } from "@openfront/engine-api/StatsSchemas";
import { Config } from "@openfront/engine-lib/configuration/Config";
import { exp, log, pow2 } from "@openfront/engine-lib/DetMath";
import {
  assertNever,
  sigmoid,
  toInt,
  within,
} from "@openfront/engine-lib/Util";
import type { EngineUnitInfo, Game, Player, Unit } from "../game/Game";

export interface AttackLogicInput {
  terrain: TerrainType;
  attackTroops: number;
  attacker: { type: PlayerType; numTiles: number };
  /** null when attacking terra nullius. */
  defender: {
    type: PlayerType;
    numTiles: number;
    troops: number;
    isTraitor: boolean;
    /** Defender is disconnected and on the attacker's team. */
    isDisconnectedTeammate: boolean;
  } | null;
  /** A defense post owned by the defender is in range of the tile. */
  defenderHasDefensePost: boolean;
  /** Fraction of land tiles with fallout, or null if the tile has no fallout. */
  falloutRatio: number | null;
  /** Tiles on the attack front this tick (plus jitter); fixed for the tick. */
  borderSize: number;
}

export interface AttackLogicResult {
  attackerTroopLoss: number;
  defenderTroopLoss: number;
  /**
   * Share of this tick's conquest budget the tile consumes. An attack keeps
   * conquering tiles until the fractions sum to 1, so a tile costing 0.1
   * means about ten such tiles per tick.
   */
  tickFraction: number;
}

// attackLogic tunables
/** The first MIRV's price; each MIRV launched raises it */
export const MIRV_BASE_COST = 25_000_000n;

// Trade tunables
/** Port levels at which a player keeps half of its won trade-ship rolls. */
export const PORT_CURVE_MIDPOINT = 200;
/** Factory levels at which the train curve halves the per-level odds. */
export const FACTORY_CURVE_MIDPOINT = 30;
/** Factories' smallEconomySpawnBoost strength; ports use the default 0.5. */
export const FACTORY_SMALL_ECONOMY_BOOST = 0.25;

const LARGE_TERRITORY_MIDPOINT = 300_000;
const LARGE_TERRITORY_STEEPNESS = 2.5;
// Floors: a huge attacker's bonus bottoms at 0.3x (losses; speed uses the
// deeper LARGE_ATTACKER_SPEED_DEPTH below), a huge defender's at 0.7x.
const LARGE_ATTACKER_DEPTH = 0.7;
const LARGE_DEFENDER_DEPTH = 0.3;
const BOT_DEFENDER_LOSS_MULT = 0.7;
const TERRA_NULLIUS_COST_SCALE = 2000;
const TERRA_NULLIUS_MIN_COST = 5;
const TERRA_NULLIUS_MAX_COST = 100;
// Attacker loss = mag * clampedRatio * (BASE * largeAttackerBonus + DENSITY * troopsPerTile).
// BASE is the old 0.48 ratio weight times the 0.965 large-defender sigmoid
// tail that every defender used to get. DENSITY sets which stack size pays
// the old 0.0052 density weight: at 0.0039 a stack of 3/4 the defender's
// army matches the old cost, bigger stacks pay less, smaller pay more.
const ATTACKER_LOSS_BASE = 0.463;
/** Defender troops per attacking troop at or below which the attacker's losses stop shrinking */
export const CHEAPEST_TROOP_RATIO = 0.6;
const ATTACKER_LOSS_PER_DENSITY = 0.0039;
// Speed divisor: 8.25 / 0.965, absorbing the same sigmoid tail. 8.25 is the
// old 7.5 raised ~10%: v34 pace feedback said attacks felt a bit too slow, so
// every player-vs-player attack lands ~10% faster across the board.
const SPEED_COST_DIVISOR = 8.55;
// Speed-only: the attacker's territory bonus runs a touch deeper for speed
// than the 0.7 loss depth above (floor 0.27x vs 0.3x). Paired with the 0.82
// sub-parity floor on the ratio curve, an overwhelming push lands ~18%
// faster for a small attacker, ~20% at the 300k midpoint, ~25% for giants.
const LARGE_ATTACKER_SPEED_DEPTH = 0.73;

/**
 * Logistic in log(tiles): ~1 for small territories, easing down to
 * 1 - depth for huge ones, halfway at LARGE_TERRITORY_MIDPOINT.
 */
function largeTerritoryBonus(numTiles: number, depth: number): number {
  return (
    1 -
    depth *
      sigmoid(
        log(numTiles),
        LARGE_TERRITORY_STEEPNESS,
        log(LARGE_TERRITORY_MIDPOINT),
      )
  );
}

function terrainAttackBase(terrain: TerrainType): {
  mag: number;
  tileCost: number;
} {
  switch (terrain) {
    case TerrainType.Plains:
      return { mag: 80, tileCost: 16.5 };
    case TerrainType.Highland:
      return { mag: 100, tileCost: 20 };
    case TerrainType.Mountain:
      return { mag: 120, tileCost: 25 };
    case TerrainType.Impassable:
      throw new Error(`impassable terrain cannot be attacked`);
    default:
      throw new Error(`terrain type ${terrain} not supported`);
  }
}

/**
 * The engine's rules: everything in Config plus the tunables only the
 * simulation reads (attack resolution, costs, warships, nukes, trade).
 */
/** Longest stretch of full allied trade before fatigue starts (5 min). */
export const ALLIANCE_FATIGUE_MAX_GRACE_TICKS = 5 * 60 * 10;
/** Decay from full allied trade to the floor, after the grace cycle. */
export const ALLIANCE_FATIGUE_DECAY_TICKS = 20 * 60 * 10;
export const ALLIANCE_FATIGUE_FLOOR = 0.65;
/** Former allies' trade ships restart at least here (train neutral/ally). */
export const ALLIANCE_UNALLIED_SHIP_MIN = 25_000 / 35_000;
/** Former allies' trade ships recover this many times faster than they decayed. */
export const ALLIANCE_UNALLIED_RECOVERY_RATE = 3;

export class EngineConfig extends Config {
  private engineUnitInfoCache = new Map<UnitType, EngineUnitInfo>();

  traitorSpeedDebuff(): number {
    return 0.8;
  }

  teamLandShareWinThresholdTenths(): number {
    return 7;
  }

  setDifficulty(difficulty: Difficulty): void {
    this._gameConfig = { ...this._gameConfig, difficulty };
  }

  setGameType(gameType: GameType): void {
    this._gameConfig = { ...this._gameConfig, gameType };
  }

  falloutDefenseModifier(falloutRatio: number): number {
    // falloutRatio is between 0 and 1
    // So defense modifier is between [5, 2.5]
    return 5 - falloutRatio * 2;
  }

  defensePostDefenseBonus(): number {
    return 5;
  }

  defensePostSpeedBonus(): number {
    return 3;
  }

  playerTeams(): TeamCountConfig {
    return this._gameConfig.playerTeams ?? 0;
  }

  spawnNations(): boolean {
    return this._gameConfig.nations !== "disabled";
  }

  bots(): number {
    return this._gameConfig.bots;
  }
  disableNavMesh(): boolean {
    return this._gameConfig.disableNavMesh ?? false;
  }
  waterNukes(): boolean {
    return this._gameConfig.waterNukes ?? false;
  }
  infiniteGold(): boolean {
    return this._gameConfig.infiniteGold;
  }
  donateGold(): boolean {
    return this._gameConfig.donateGold;
  }
  goldMultiplier(): number {
    return this._gameConfig.goldMultiplier ?? 1;
  }
  startingGold(playerInfo: PlayerInfo): Gold {
    if (playerInfo.playerType === PlayerType.Bot) {
      return 0n;
    }
    return this.startingGoldFor(playerInfo);
  }

  /**
   * Global spawn throttle for the train economy, counted in Train *units*
   * (~7 per train: engine, tail, 5 cars). A capacity sigmoid damps
   * spawning past the ~560-unit midpoint. The damping flattens onto a
   * ~0.25 plateau past ~810 units (~115 trains), so a big
   * enough rail economy still scales at a quarter of the un-damped rate,
   * until a global hard cap far beyond any normal game collapses the
   * plateau past ~900 units (~130 trains).
   *
   * The midpoint was 300 units in v34.0. Public-game telemetry put a real
   * lobby at ~4.2 train units per player, so a 50-player game sat at ~210
   * units and a 70-player game at ~300 — i.e. normal lobbies were landing
   * on and past the knee, costing factories 35-56% of their v33 income.
   * The 61-nation benchmark this curve was tuned against peaks at 91 units,
   * roughly a quarter of a full public lobby, so it never saw that region.
   * v34.5 moved it to 500 (measured +32% train gold in matched lobbies);
   * 560 softens the remaining early/mid-game gap vs v33 (~-8% at 50
   * players, ~-18% at 80) without re-opening v33's big-lobby train
   * dominance, and leaves the plateau and hard cap untouched.
   *
   * Small economies are sped up by smallEconomySpawnBoost (per player),
   * which replaced a fleet-size boost that kept small lobbies boosted all
   * game.
   */
  trainSaturation(numTrainUnits: number): number {
    const damping = 1 - sigmoid(numTrainUnits, Math.LN2 / 100, 560);
    const plateau = 0.25 * (1 - sigmoid(numTrainUnits, Math.LN2 / 150, 900));
    return Math.max(damping, plateau);
  }

  trainSpawnRate(
    numPlayerFactories: number,
    numTrainUnits: number,
    borderMultiplier = 1,
  ): number {
    // Hyperbolic decay with the midpoint at 30 levels, scaled so 1 level
    // keeps the old midpoint-10 rate (165). Was midpoint 20, which made
    // every factory past the first few lose too much per level.
    const rate =
      ((numPlayerFactories + FACTORY_CURVE_MIDPOINT) * 165) /
      (FACTORY_CURVE_MIDPOINT + 1);
    // A factory level already out-earns a port level early on, so factories
    // get half the ports' opening boost.
    const boost = this.smallEconomySpawnBoost(
      numPlayerFactories,
      FACTORY_SMALL_ECONOMY_BOOST,
    );
    return Math.max(
      1,
      Math.floor(
        rate / (this.trainSaturation(numTrainUnits) * boost * borderMultiplier),
      ),
    );
  }

  /**
   * Per-unit spawn multiplier for a player's first few ports or factories
   * (counted in levels), so a new or knocked-back economy gets going
   * faster: up to maxExtra of an extra unit's worth of spawns (by default
   * half: 1.5x at 1 level), fading out by 6 levels. Additive, so total spawns still rise with every level
   * built. Keyed on the player rather than game time or the world fleet, so
   * it works the same in every lobby size and doubles as a comeback boost.
   */
  smallEconomySpawnBoost(levels: number, maxExtra = 0.5): number {
    if (levels <= 0) return 1;
    return 1 + (maxExtra * within((6 - levels) / 5, 0, 1)) / levels;
  }

  /**
   * Scales a player's trade ship and train spawn rate by how many legitimate
   * neighbors they actively border relative to the major factions left (teams
   * in a team game, players otherwise; see BorderTracker).
   *
   * The first 2 combined economy levels (ports + factories) always run at 100%
   * to shield the opening and comebacks; levels beyond 2 scale linearly from
   * 0.5x (0 borders) to 1.0x (requiredBorders = clamp(majorFactions - 1, 1, 5)).
   * Additive in effective levels, so another port never lowers ship spawns
   * and another factory never lowers train spawns. Both count toward the
   * shared levels though, so each slightly lowers the other's.
   */
  borderSpawnMultiplier(
    activeBorders: number,
    majorFactions: number,
    economyLevels: number,
  ): number {
    if (economyLevels <= 2) return 1;
    const requiredBorders = within(majorFactions - 1, 1, 5);
    const borderRatio = within(activeBorders / requiredBorders, 0, 1);
    const rawMult = 0.5 + 0.5 * borderRatio;
    return (2 + (economyLevels - 2) * rawMult) / economyLevels;
  }

  /**
   * Long-term alliance trade fatigue. An alliance pays full trade for its
   * first cycle (the alliance duration, at most
   * ALLIANCE_FATIGUE_MAX_GRACE_TICKS so long custom alliances don't get the
   * mildest fatigue), then allied train and trade ship payouts drop
   * linearly over ALLIANCE_FATIGUE_DECAY_TICKS to ALLIANCE_FATIGUE_FLOOR.
   * Trains land a bit below neutral (35k -> 22.75k vs 25k). Trade ships
   * have no ally bonus, so their floor is a deliberate 35% cut: ships
   * out-earn trains and are rarely traded unallied (piracy, and allies
   * weigh each other's ports higher).
   */
  allianceFatigueGraceTicks(): Tick {
    return Math.min(this.allianceDuration(), ALLIANCE_FATIGUE_MAX_GRACE_TICKS);
  }

  /** Allied time at which fatigue hits its floor; history is capped here. */
  allianceFatigueMaxTicks(): Tick {
    return this.allianceFatigueGraceTicks() + ALLIANCE_FATIGUE_DECAY_TICKS;
  }

  /** Allied payout multiplier after `alliedTicks` of total allied time. */
  allianceTradeFatigueMultiplier(alliedTicks: number): number {
    const progress = within(
      (alliedTicks - this.allianceFatigueGraceTicks()) /
        ALLIANCE_FATIGUE_DECAY_TICKS,
      0,
      1,
    );
    return 1 - (1 - ALLIANCE_FATIGUE_FLOOR) * progress;
  }

  /**
   * Trade ship multiplier between former allies, `unalliedTicks` after
   * their alliance ended. Letting an alliance lapse gives trade back: it
   * starts at the higher of the allied multiplier at the end and
   * ALLIANCE_UNALLIED_SHIP_MIN, so it never drops below what the alliance
   * paid, and recovers to 1 at ALLIANCE_UNALLIED_RECOVERY_RATE times the
   * decay speed (at most ~6.7 min from the floor). Trains go straight back
   * to neutral instead, since they have a neutral rate below the ally one.
   */
  unalliedTradeShipMultiplier(
    accumulatedAlliedTicks: number,
    unalliedTicks: number,
  ): number {
    if (accumulatedAlliedTicks <= this.allianceFatigueGraceTicks()) return 1;
    const capped = Math.min(
      accumulatedAlliedTicks,
      this.allianceFatigueMaxTicks(),
    );
    return Math.max(
      ALLIANCE_UNALLIED_SHIP_MIN,
      this.allianceTradeFatigueMultiplier(
        capped - unalliedTicks * ALLIANCE_UNALLIED_RECOVERY_RATE,
      ),
    );
  }

  /**
   * @param allianceMultiplier scales the ally rate only, see
   *   allianceTradeFatigueMultiplier.
   */
  trainGold(
    rel: "self" | "team" | "ally" | "other",
    citiesVisited: number,
    player: PlayerLike,
    allianceMultiplier = 1,
  ): Gold {
    // No penalty for the first 10 cities.
    citiesVisited = Math.max(0, citiesVisited - 9);
    let baseGold: number;
    switch (rel) {
      case "ally":
        baseGold = 35_000 * allianceMultiplier;
        break;
      case "team":
      case "other":
        baseGold = 25_000;
        break;
      case "self":
        baseGold = 15_000;
        break;
    }
    const distPenalty = citiesVisited * 5_000;
    const gold = Math.max(5000, baseGold - distPenalty);
    return toInt(gold * this.goldMultiplierFor(player));
  }

  trainStationMinRange(): number {
    return 15;
  }
  railroadMaxSize(): number {
    return this.trainStationMaxRange() * 1.4142;
  }

  /**
   * @param allianceMultiplier long-term alliance fatigue, see
   *   allianceTradeFatigueMultiplier.
   */
  tradeShipGold(
    dist: number,
    player: PlayerLike,
    allianceMultiplier = 1,
  ): Gold {
    // Sigmoid: concave start, sharp S-curve middle, linear end - heavily punishes trades under range debuff.
    const debuff = this.tradeShipShortRangeDebuff();
    const baseGold =
      (75_000 / (1 + exp(-0.03 * (dist - debuff))) + 50 * dist) *
      allianceMultiplier;
    return BigInt(Math.floor(baseGold * this.goldMultiplierFor(player)));
  }

  /**
   * Global spawn throttle for the trade-ship economy. A capacity sigmoid
   * damps spawning past the ~330-ship midpoint. The damping flattens onto
   * a 0.25 plateau past ~415 ships (~half cadence per port after the pity
   * timer), so heavy port
   * investment keeps scaling income linearly, until a global hard cap far
   * beyond any normal game collapses the plateau past ~800 at sea.
   *
   * The midpoint was 230 in v34.0. v33's was 400, so fleets of 150-350 —
   * reached within the opening minutes of a 40+ player lobby — ran 30-64%
   * below v33's spawn odds, which is where the "no early gold for nukes"
   * deficit lived; the opening (<130 ships) was already above v33 via a
   * fleet-size boost. 330 restores that window to near-v33 while the
   * plateau keeps everything past ~450 ships (the late game) numerically
   * unchanged.
   *
   * Small economies are sped up by smallEconomySpawnBoost (per player),
   * which replaced that fleet-size boost: keyed on fleet size, it kept
   * small lobbies boosted all game, and the pity timer cancelled most of
   * it.
   */
  tradeShipSaturation(numTradeShips: number): number {
    const damping = 1 - sigmoid(numTradeShips, Math.LN2 / 50, 330);
    const plateau = 0.25 * (1 - sigmoid(numTradeShips, Math.LN2 / 100, 800));
    return Math.max(damping, plateau);
  }

  /**
   * Share of a player's won trade-ship rolls that it keeps, by its total port
   * levels: 1 at 1 level, 0.5 at PORT_CURVE_MIDPOINT. Factories have had a
   * per-player curve (see trainSpawnRate) but ports had none, so port income
   * grew almost linearly with levels and the few players with 100+ port
   * levels earned most of the port gold.
   */
  tradeShipPortCurve(portLevels: number): number {
    if (portLevels <= 1) return 1;
    return Math.min(
      1,
      (PORT_CURVE_MIDPOINT + 1) / (portLevels + PORT_CURVE_MIDPOINT),
    );
  }

  // Probability of trade ship spawn = 1 / tradeShipSpawnRate
  tradeShipSpawnRate(
    tradeShipSpawnRejections: number,
    numTradeShips: number,
    playerPortLevels: number,
  ): number {
    // Pity timer: increases spawn chance after consecutive rejections
    const rejectionModifier = 1 / (tradeShipSpawnRejections + 1);
    // The pity timer square-roots odds changes, so squaring the boost makes
    // it the realized ship multiplier (1 port level: one every ~8s, not ~12s).
    const boost = this.smallEconomySpawnBoost(playerPortLevels);
    const base = 100 / (boost * boost);

    return Math.max(
      1,
      Math.floor(
        (base * rejectionModifier) / this.tradeShipSaturation(numTradeShips),
      ),
    );
  }

  private hasInfiniteGoldFor(player: PlayerLike): boolean {
    if (this.infiniteGold()) return true;
    const hc = this._gameConfig.hostCheats;
    return (hc?.infiniteGold ?? false) && player.isLobbyCreator();
  }

  override unitInfo(type: UnitType): EngineUnitInfo {
    const cached = this.engineUnitInfoCache.get(type);
    if (cached !== undefined) {
      return cached;
    }
    const info = { ...super.unitInfo(type), cost: this.unitCost(type) };
    this.engineUnitInfoCache.set(type, info);
    return info;
  }

  private unitCost(type: UnitType): EngineUnitInfo["cost"] {
    switch (type) {
      case UnitType.Warship:
        return this.costWrapper(
          (numUnits: number) => Math.min(1_000_000, (numUnits + 1) * 250_000),
          UnitType.Warship,
        );
      case UnitType.Port:
        return this.costWrapper(
          (numUnits: number) => Math.min(1_000_000, pow2(numUnits) * 125_000),
          UnitType.Port,
          UnitType.Factory,
        );
      case UnitType.AtomBomb:
        return this.costWrapper(() => 750_000, UnitType.AtomBomb);
      case UnitType.HydrogenBomb:
        return this.costWrapper(() => 5_000_000, UnitType.HydrogenBomb);
      case UnitType.MIRV:
        return (game: Game, player: Player) => {
          if (
            player.type() === PlayerType.Human &&
            this.hasInfiniteGoldFor(player)
          ) {
            return 0n;
          }
          return MIRV_BASE_COST + BigInt(game.mirvsLaunched()) * 15_000_000n;
        };
      case UnitType.MissileSilo:
        return this.costWrapper(() => 1_000_000, UnitType.MissileSilo);
      case UnitType.DefensePost:
        return this.costWrapper(
          (numUnits: number) => Math.min(250_000, (numUnits + 1) * 50_000),
          UnitType.DefensePost,
        );
      case UnitType.SAMLauncher:
        return this.costWrapper(
          (numUnits: number) => Math.min(3_000_000, (numUnits + 1) * 1_500_000),
          UnitType.SAMLauncher,
        );
      case UnitType.City:
        return this.costWrapper(
          (numUnits: number) => Math.min(1_000_000, pow2(numUnits) * 125_000),
          UnitType.City,
        );
      case UnitType.Factory:
        return this.costWrapper(
          (numUnits: number) => Math.min(1_000_000, pow2(numUnits) * 125_000),
          UnitType.Factory,
          UnitType.Port,
        );
      case UnitType.TransportShip:
      case UnitType.Shell:
      case UnitType.SAMMissile:
      case UnitType.MIRVWarhead:
      case UnitType.TradeShip:
      case UnitType.Train:
        return () => 0n;
      default:
        assertNever(type);
    }
  }

  private hasInfiniteTroopsForInfo(playerInfo: PlayerInfo): boolean {
    if (this.infiniteTroops()) return true;
    return (
      (this._gameConfig.hostCheats?.infiniteTroops ?? false) &&
      playerInfo.isLobbyCreator
    );
  }

  private goldMultiplierFor(player: PlayerLike): number {
    const base = this.goldMultiplier();
    const hc = this._gameConfig.hostCheats;
    if (hc?.goldMultiplier && player.isLobbyCreator()) {
      return hc.goldMultiplier;
    }
    return base;
  }

  public conquerGoldAmount(captured: PlayerLike): Gold {
    if (
      captured.type() === PlayerType.Bot ||
      captured.type() === PlayerType.Nation
    ) {
      return captured.gold();
    } else {
      return captured.gold() / 2n;
    }
  }

  private startingGoldFor(playerInfo: PlayerInfo): Gold {
    const base = BigInt(this._gameConfig.startingGold ?? 0);
    const hc = this._gameConfig.hostCheats;
    if (hc?.startingGold && playerInfo.isLobbyCreator) {
      return base + BigInt(hc.startingGold);
    }
    return base;
  }

  private costWrapper(
    costFn: (units: number) => number,
    ...types: UnitType[]
  ): (g: Game, p: Player, extraUnits?: number) => bigint {
    return (game: Game, player: Player, extraUnits: number = 0) => {
      if (
        player.type() === PlayerType.Human &&
        this.hasInfiniteGoldFor(player)
      ) {
        return 0n;
      }
      const numUnits = types.reduce(
        (acc, type) =>
          acc +
          Math.min(player.unitsOwned(type), player.unitsConstructed(type)),
        0,
      );
      return BigInt(costFn(numUnits + extraUnits));
    };
  }

  defaultDonationAmount(sender: PlayerLike): number {
    return Math.floor(sender.troops() / 3);
  }
  donateCooldown(): Tick {
    return 10 * 10;
  }
  embargoAllCooldown(): Tick {
    return 10 * 10;
  }
  emojiMessageDuration(): Tick {
    return 5 * 10;
  }
  /** The window emojiMessageLimit counts over. */
  emojiMessageWindow(): Tick {
    return 5 * 10;
  }
  /**
   * How many emojis a human can send one recipient (or everyone) per
   * emojiMessageWindow, so a few can go out in a quick batch.
   */
  emojiMessageLimit(): number {
    return 5;
  }
  quickChatCooldown(): Tick {
    return 3 * 10;
  }
  targetDuration(): Tick {
    return 10 * 10;
  }
  targetCooldown(): Tick {
    return 15 * 10;
  }
  allianceRequestCooldown(): Tick {
    return 30 * 10;
  }
  temporaryEmbargoDuration(): Tick {
    return 300 * 10; // 5 minutes.
  }
  minDistanceBetweenPlayers(): number {
    return 30;
  }
  boatMaxNumber(): number {
    if (this.isUnitDisabled(UnitType.TransportShip)) {
      return 0;
    }
    return 3;
  }
  numBots(): number {
    return this.bots();
  }

  /**
   * Per-tile attack outcome. Pure: depends only on the given input and this
   * config's tunables, never on Game/Player objects. AttackExecution gathers
   * the input from the simulation.
   *
   * Two base values come from the terrain and are scaled by the situation:
   *  - `mag`: how bloody the tile is (drives attacker troop loss)
   *  - `tileCost`: how expensive the tile is to take (higher = slower)
   *
   * Speed: each tick the attack can take about `borderSize` tiles worth of
   * budget; each tile consumes `tileCost`, scaled by how outnumbered the
   * attack is. The result reports that as a fraction of the tick.
   */
  attackLogic(input: AttackLogicInput): AttackLogicResult {
    const { attackTroops, attacker, defender } = input;
    let { mag, tileCost } = terrainAttackBase(input.terrain);

    if (defender !== null && input.defenderHasDefensePost) {
      mag *= this.defensePostDefenseBonus();
      tileCost *= this.defensePostSpeedBonus();
    }
    if (input.falloutRatio !== null) {
      const fallout = this.falloutDefenseModifier(input.falloutRatio);
      mag *= fallout;
      tileCost *= fallout;
    }

    if (defender === null) {
      const tickBudget = input.borderSize * 2;
      return {
        attackerTroopLoss: mag / (attacker.type === PlayerType.Bot ? 10 : 5),
        defenderTroopLoss: 0,
        tickFraction:
          within(
            (TERRA_NULLIUS_COST_SCALE * tileCost) / attackTroops,
            TERRA_NULLIUS_MIN_COST,
            TERRA_NULLIUS_MAX_COST,
          ) / tickBudget,
      };
    }

    if (defender.isDisconnectedTeammate) {
      // No troop loss if defender is disconnected and on same team
      mag = 0;
    }
    if (
      (attacker.type === PlayerType.Human ||
        attacker.type === PlayerType.Nation) &&
      defender.type === PlayerType.Bot
    ) {
      mag *= BOT_DEFENDER_LOSS_MULT;
    }

    // Big territories are cheaper and faster to attack from and into, so
    // late games stay dynamic. The attacker's bonus is the stronger one.
    const largeAttackerBonus = largeTerritoryBonus(
      attacker.numTiles,
      LARGE_ATTACKER_DEPTH,
    );
    const largeDefenderBonus = largeTerritoryBonus(
      defender.numTiles,
      LARGE_DEFENDER_DEPTH,
    );

    const traitorLossMod = defender.isTraitor ? this.traitorDefenseDebuff() : 1;
    const traitorCostMod = defender.isTraitor ? this.traitorSpeedDebuff() : 1;

    // Defender loses its average troops-per-tile.
    const defenderTroopLoss = defender.troops / defender.numTiles;

    // Two ratios drive the attacker's loss: how outnumbered the attack is
    // (defender army / attack stack, clamped: bigger pushes pay less per
    // tile) scales a cost made of a base plus the defender's troop density
    // (packed land is expensive, spread-thin land is cheap).
    const troopRatio = defender.troops / attackTroops;
    const attackerTroopLoss =
      mag *
      traitorLossMod *
      within(troopRatio, CHEAPEST_TROOP_RATIO, 2) *
      (ATTACKER_LOSS_BASE * largeAttackerBonus * largeDefenderBonus +
        ATTACKER_LOSS_PER_DENSITY * defenderTroopLoss);

    // Speed: a tile's cost in tick-fractions grows with how outnumbered the
    // attack is. Floored at 0.82 below parity (overwhelming stacks land ~18%
    // faster), then rising linearly (saturating at 7.5x), with a second ramp
    // for hopeless attacks past 20x.
    const speedCost =
      (within(troopRatio, 0.82, 7.5) * within(troopRatio / 20, 1, 50)) /
      SPEED_COST_DIVISOR;
    const largeAttackerSpeedBonus = largeTerritoryBonus(
      attacker.numTiles,
      LARGE_ATTACKER_SPEED_DEPTH,
    );
    return {
      attackerTroopLoss,
      defenderTroopLoss,
      tickFraction:
        (speedCost *
          tileCost *
          largeAttackerSpeedBonus *
          largeDefenderBonus *
          traitorCostMod) /
        input.borderSize,
    };
  }

  boatAttackAmount(
    attacker: PlayerLike,
    defender: PlayerLike | TerraNullius,
  ): number {
    return Math.floor(attacker.troops() / 5);
  }

  warshipShellLifetime(): number {
    return 20; // in ticks (one tick is 100ms)
  }

  tradeShipShortRangeDebuff(): number {
    return 300;
  }

  proximityBonusPortsNb(totalPorts: number) {
    return within(totalPorts / 3, 4, totalPorts);
  }

  attackAmount(attacker: PlayerLike, defender: PlayerLike | TerraNullius) {
    if (attacker.type() === PlayerType.Bot) {
      return attacker.troops() / 20;
    } else {
      return attacker.troops() / 5;
    }
  }

  startManpower(playerInfo: PlayerInfo): number {
    if (playerInfo.playerType === PlayerType.Bot) {
      return 10_000;
    }
    if (playerInfo.playerType === PlayerType.Nation) {
      switch (this._gameConfig.difficulty) {
        case Difficulty.Easy:
          return 12_500;
        case Difficulty.Medium:
          return 18_750;
        case Difficulty.Hard:
          return 25_000; // Like humans
        case Difficulty.Impossible:
          return 31_250;
        default:
          assertNever(this._gameConfig.difficulty);
      }
    }
    // The onboarding tutorial's player starts about half full, where troops
    // grow fastest, so the first attacks take more land.
    if (this._gameConfig.tutorial) return 60_000;
    return this.hasInfiniteTroopsForInfo(playerInfo) ? 1_000_000 : 25_000;
  }

  goldAdditionRate(player: PlayerLike): Gold {
    const multiplier = this.goldMultiplierFor(player);
    let baseRate: bigint;
    if (player.type() === PlayerType.Bot) {
      baseRate = 50n;
    } else {
      baseRate = 100n;
    }
    return BigInt(Math.floor(Number(baseRate) * multiplier));
  }

  nukeSpeed(unitType: UnitType): number {
    switch (unitType) {
      case UnitType.AtomBomb:
      case UnitType.HydrogenBomb:
        return 10;
      case UnitType.MIRV:
        return 15;
      case UnitType.MIRVWarhead:
        return 22;
    }
    throw new Error(`Unknown nuke type: ${unitType}`);
  }

  mirvNormalizeTargetTicks(): number {
    return 14;
  }

  defaultNukeTargetableRange(): number {
    return 150;
  }

  defaultSamRange(): number {
    return 70;
  }

  samUpgradeDuration(): number {
    return Math.floor(this.SAMCooldown() / 2);
  }

  dynamicSamRange(sam: Unit, currentTick: number): number {
    const state = sam.samLauncherState();
    if (state === undefined || state.upgradeStartTick === undefined) {
      return this.samRange(sam.level());
    }
    const duration = state.duration ?? this.samUpgradeDuration();
    const elapsed = currentTick - state.upgradeStartTick;
    if (elapsed >= duration) {
      return this.samRange(state.targetLevel);
    }
    const targetRange = this.samRange(state.targetLevel);
    const diff = targetRange - state.startRange;
    return state.startRange + (diff * elapsed) / duration;
  }

  defaultSamMissileSpeed(): number {
    return 12;
  }

  // Humans can be soldiers, soldiers attacking, soldiers in boat etc.
  nukeDeathFactor(
    nukeType: NukeType,
    humans: number,
    tilesOwned: number,
    maxTroops: number,
  ): number {
    if (nukeType !== UnitType.MIRVWarhead) {
      return (5 * humans) / Math.max(1, tilesOwned);
    }
    const targetTroops = 0.03 * maxTroops;
    const excessTroops = Math.max(0, humans - targetTroops);
    const scalingFactor = 500;

    const steepness = 2;
    const normalizedExcess = excessTroops / maxTroops;
    return scalingFactor * (1 - exp(-steepness * normalizedExcess));
  }

  shellLifetime(): number {
    return 50;
  }

  warshipPatrolRange(): number {
    return 100;
  }

  warshipTargettingRange(): number {
    return 130;
  }

  warshipShellAttackRate(): number {
    return 20;
  }

  warshipDockingRange(): number {
    return 5;
  }

  warshipPortHealingBonusPerLevel(): number {
    return 5;
  }

  /** Health at or below which a warship retreats to repair, as a percent of its
   *  (veterancy-adjusted) max health, so the threshold scales with max health. */
  warshipRetreatHealthPercent(): number {
    return 75;
  }

  warshipPassiveHealing(): number {
    return 1;
  }

  warshipPassiveHealingRange(): number {
    return 150;
  }

  warshipPortSwitchThreshold(): number {
    return 0.75;
  }

  // --- Warship veterancy ---

  /** Maximum veterancy level a warship can reach. */
  warshipMaxVeterancy(): number {
    return 3;
  }

  /** Shell-damage boost per veterancy level, as an integer percent of the
   *  rolled damage. Integer-only to keep the engine deterministic. */
  warshipVeterancyShellDamageBonus(): number {
    return 20;
  }

  /** Transport ships a warship must destroy to gain one veterancy level. */
  warshipVeterancyTransportKills(): number {
    return 10;
  }

  /** Trade ships a warship must capture to gain one veterancy level. */
  warshipVeterancyTradeCaptures(): number {
    return 25;
  }

  defensePostShellAttackRate(): number {
    return 100;
  }

  safeFromPiratesCooldownMax(): number {
    return 20;
  }

  defensePostTargettingRange(): number {
    return 75;
  }
}
