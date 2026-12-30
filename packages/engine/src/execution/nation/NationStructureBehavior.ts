import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  Difficulty,
  GameMode,
  Gold,
  MAX_UPGRADE_AMOUNT,
  PlayerType,
  Relation,
  Structures,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import {
  readVersioned,
  snapshotType,
  Versioned,
  zInt,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { assertNever } from "@openfront/engine-lib/Util";
import { z } from "zod";
import { Attack, Game, Player, Unit } from "../../game/Game";
import type {
  SnapshotReader,
  SnapshotWriter,
} from "../../snapshot/SnapshotContext";
import { ConstructionExecution } from "../ConstructionExecution";
import { UpgradeStructureExecution } from "../UpgradeStructureExecution";
import { isMirvWorthSavingFor } from "./NationMIRVBehavior";
import {
  affordableSamUpgrades,
  samInterceptsAfterUpgrade,
} from "./NationNukePlanning";
import { NationStructurePlacement } from "./NationStructurePlacement";
import {
  hasHighStartingGold,
  isSaveUpWithinReach,
  type NukeFund,
  randTerritoryTileArray,
  runawayLeaderToNuke,
  startsInTeamSpawnArea,
} from "./NationUtils";

/**
 * Configuration for how many structures of each type a nation should build
 * relative to the number of cities it owns.
 */
interface StructureRatioConfig {
  /** How many of this structure per city (e.g., 0.75 means 3 ports for every 4 cities) */
  ratioPerCity: number;
  /** Perceived cost increase percentage per owned structure (e.g., 0.1 = 10% more expensive per owned) */
  perceivedCostIncreasePerOwned: number;
}

/** SAM launcher ratio per city, keyed by difficulty */
const SAM_RATIO_BY_DIFFICULTY: Record<Difficulty, number> = {
  [Difficulty.Easy]: 0.15,
  [Difficulty.Medium]: 0.2,
  [Difficulty.Hard]: 0.25,
  [Difficulty.Impossible]: 0.3,
};

/** Port ratio per city in team games (not on Easy), where teammates are safe trade partners */
const TEAM_PORT_RATIO = 1;

/**
 * Returns structure ratios relative to city count, adjusted by difficulty and game mode.
 * Cities are always prioritized and built first.
 * When cities are disabled, we use TILES_PER_CITY_EQUIVALENT. That's not ideal, nations won't properly upgrade structures, but it's better than nothing. Probably 99.9% of players won't disable cities anyway.
 */
function getStructureRatios(
  difficulty: Difficulty,
  gameMode: GameMode,
): Partial<Record<UnitType, StructureRatioConfig>> {
  const teamPorts =
    gameMode === GameMode.Team && difficulty !== Difficulty.Easy;
  return {
    [UnitType.Port]: {
      ratioPerCity: teamPorts ? TEAM_PORT_RATIO : 0.75,
      perceivedCostIncreasePerOwned: 1,
    },
    [UnitType.Factory]: {
      ratioPerCity: 0.75,
      perceivedCostIncreasePerOwned: 1,
    },
    [UnitType.SAMLauncher]: {
      ratioPerCity: SAM_RATIO_BY_DIFFICULTY[difficulty],
      perceivedCostIncreasePerOwned: 0.3,
    },
    [UnitType.MissileSilo]: {
      ratioPerCity: 0.2,
      perceivedCostIncreasePerOwned: 1,
    },
  };
}

/** Perceived cost increase percentage per city owned */
const CITY_PERCEIVED_COST_INCREASE_PER_OWNED = 1;

/** Cities owned before saving up for nukes inflates structure costs, keyed by difficulty */
const CITIES_BEFORE_SAVING: Record<Difficulty, number> = {
  [Difficulty.Easy]: 0,
  [Difficulty.Medium]: 3,
  [Difficulty.Hard]: 4,
  [Difficulty.Impossible]: 5,
};

/** Share of income set aside for nukes at a runaway leader, up to a hydrogen bomb's price, keyed by difficulty */
const RUNAWAY_NUKE_FUND_SHARE: Record<Difficulty, number> = {
  [Difficulty.Easy]: 0,
  [Difficulty.Medium]: 0.1,
  [Difficulty.Hard]: 0.2,
  [Difficulty.Impossible]: 0.3,
};

/** Scales the perceived cost increase of cities, ports and factories while saving up, keyed by difficulty */
const INCOME_STRUCTURE_SAVING_WEIGHT: Record<Difficulty, number> = {
  [Difficulty.Easy]: 1,
  [Difficulty.Medium]: 0.8,
  [Difficulty.Hard]: 0.6,
  [Difficulty.Impossible]: 0.4,
};

/** Factory ratio multiplier when the nation has coastal tiles, keyed by difficulty */
const FACTORY_COASTAL_RATIO_MULTIPLIER: Record<Difficulty, number> = {
  [Difficulty.Easy]: 0.33,
  [Difficulty.Medium]: 0.45,
  [Difficulty.Hard]: 0.55,
  [Difficulty.Impossible]: 0.6,
};

/** Structures a nation wants under SAM cover */
const SAM_PROTECTED_TYPES: readonly UnitType[] = [
  UnitType.City,
  UnitType.Factory,
  UnitType.MissileSilo,
  UnitType.Port,
];

/** Percent chance to upgrade a SAM instead of building one when SAMs already cover every structure */
const SAM_UPGRADE_WHEN_COVERED_CHANCE: Record<Difficulty, number> = {
  [Difficulty.Easy]: 0,
  [Difficulty.Medium]: 50,
  [Difficulty.Hard]: 100,
  [Difficulty.Impossible]: 100,
};

/** Lowest SAM level whose range beats a hydrogen bomb's blast radius */
const SAM_HYDRO_PROOF_LEVEL = 5;

/** Spare gold beyond the save-up target from which Hard & Impossible also cover land without structures with SAMs */
const SAM_LAND_COVER_SPARE_GOLD = 30_000_000n;

/** Territory tiles checked for SAM cover */
const SAM_LAND_COVER_SAMPLES = 20;

/** Most levels a structure gets without a finished SAM over it once an enemy owns a missile silo, keyed by difficulty */
const UNCOVERED_MAX_LEVEL: Partial<Record<Difficulty, number>> = {
  [Difficulty.Hard]: 8,
  [Difficulty.Impossible]: 4,
};

/** Most missile silo levels a nation builds or upgrades to */
const MAX_MISSILE_SILOS = 3;

/** One more missile silo level per this much starting nuke reserve */
const NUKE_RESERVE_PER_EXTRA_SILO = 25_000_000n;

/** Percent of a high starting gold that structures leave for nukes, keyed by difficulty */
const NUKE_RESERVE_PERCENT: Record<Difficulty, bigint> = {
  [Difficulty.Easy]: 0n,
  [Difficulty.Medium]: 3n,
  [Difficulty.Hard]: 6n,
  [Difficulty.Impossible]: 10n,
};

const NUKE_TYPES = [
  UnitType.AtomBomb,
  UnitType.HydrogenBomb,
  UnitType.MIRV,
] as const;

/** Ratio per city used for the first missile silo so nations start nuking earlier */
const FIRST_MISSILE_SILO_RATIO = 0.4;

/** If we have more than this many structures per tiles, prefer upgrading over building */
const UPGRADE_DENSITY_THRESHOLD = 1 / 1500;

/** Most levels bought in one upgrade, as far as the gold beyond the save-up target pays for them, keyed by difficulty */
const MAX_UPGRADES_AT_ONCE: Record<Difficulty, number> = {
  [Difficulty.Easy]: 3,
  [Difficulty.Medium]: 10,
  [Difficulty.Hard]: MAX_UPGRADE_AMOUNT,
  [Difficulty.Impossible]: MAX_UPGRADE_AMOUNT,
};

/** Structures counted for that density; cheap defense posts would push nations into upgrading early */
const DENSITY_STRUCTURE_TYPES: readonly UnitType[] = Structures.types.filter(
  (t) => t !== UnitType.DefensePost,
);

/** Estimated number of tiles per city equivalent, used when cities are disabled */
const TILES_PER_CITY_EQUIVALENT = 2000;

/**
 * When map-wide nation density (nations per land tile) is above this threshold,
 * a nation's very first structure is a port (or factory if no water access)
 */
const HIGH_NATION_DENSITY_THRESHOLD = 1 / 7500;

/**
 * Starting gold below which high-starting-gold nations wait between their first structures, so they
 * don't cluster inside a single nuke blast radius; Hard & Impossible with more release the rest over a ramp.
 */
const PACED_STARTING_GOLD_LIMIT = 10_000_000n;

/** Seconds over which rich Hard & Impossible nations release their starting gold beyond the paced limit to structures */
const RICH_START_GOLD_RAMP_SECONDS = 240;

/** Rich Hard & Impossible nations first build one of each structure type in this order; a missile silo first nukes before enemy SAMs stand */
const RICH_START_FIRST_TYPES: readonly UnitType[] = [
  UnitType.MissileSilo,
  UnitType.SAMLauncher,
  UnitType.Port,
  UnitType.Factory,
  UnitType.City,
];

/** Tick gap a high-starting-gold nation must wait before placing its Nth structure */
const HIGH_GOLD_STRUCTURE_COOLDOWN_TICKS: readonly number[] = [
  0, // before #1 (SAM) — no pause
  0, // before #2 — no pause
  250, // before #3 — 25s
  150, // before #4 — 15s
  100, // before #5 — 10s
];

/** Length in ticks of each on/off phase after the team-mode save-up target is first reached */
const TEAM_POST_SAVE_UP_PHASE_TICKS = 150; // 15s

/**
 * Incoming attack troop count as a fraction of own troops below which
 * the nation does not build defensive structures.
 */
const UNDER_ATTACK_THREAT_RATIO = 0.35;

/**
 * Hard / Impossible: one additional defense post is allowed per this fraction
 * of the incoming-to-own-troop ratio (e.g. 0.4 → 1 post at 0–40%, 2 at
 * 40–80%, 3 at 80–120%, …).
 */
const DEFENSE_POST_RATIO_PER_POST = 0.4;

/** Closest a reactive defense post goes to the attack front, in post ranges; Hard/Impossible go further back per unit of incoming-to-own troop ratio */
const DEFENSE_POST_FRONT_MIN_DIST = 2 / 3;
const DEFENSE_POST_FRONT_DIST_PER_RATIO = 1 / 3;
const DEFENSE_POST_FRONT_RATIO_CAP = 2;
/** Depth of the band a reactive defense post may go in, in post ranges */
const DEFENSE_POST_FRONT_BAND = 1 / 2;

/** Distance band from a threatening neighbor's border for a defense post built before it attacks, in post ranges */
const PROACTIVE_DEFENSE_POST_MIN_DIST = 1 / 2;
const PROACTIVE_DEFENSE_POST_MAX_DIST = 1;
/** Cities owned before Hard/Impossible nations fortify borders that aren't under attack yet */
const PROACTIVE_DEFENSE_POST_MIN_CITIES = 2;
/** Defense posts owned per city above which nations stop fortifying borders that aren't under attack */
const PROACTIVE_DEFENSE_POSTS_PER_CITY = 0.5;
/** Share of our troops a hostile neighbor needs before we fortify against it, keyed by difficulty */
const PROACTIVE_DEFENSE_POST_HOSTILE_TROOP_RATIO: Partial<
  Record<Difficulty, number>
> = {
  [Difficulty.Hard]: 1,
  [Difficulty.Impossible]: 0.5,
};

/** Random tiles tried when looking for a defense post spot */
const DEFENSE_POST_SAMPLE_ATTEMPTS = 150;

// Reusable neighbor buffer for hot loops; the simulation is single-threaded.
const NEIGHBOR_SCRATCH: TileRef[] = [0, 0, 0, 0];

/**
 * A SAM's state when it couldn't shoot a bomb down as it was (`unaided`) or
 * with 1 to `levels` upgrades (0: not known).
 */
interface SamMiss {
  samLevel: number;
  loading: number;
  nextReload: number | undefined;
  unaided: boolean;
  levels: number;
}

export class NationStructureBehavior implements NukeFund {
  private placement: NationStructurePlacement;
  private lastStructureTick: number | null = null;
  private placementsCount = 0;
  private builtCrowdedMapFirstStructure = false;
  private _hasHighStartingGold: boolean | null = null;
  private _postSaveUpStartTick: number | null = null;
  private mirvWorthSavingMemo: { tick: number; worth: boolean } | null = null;
  // Per hydrogen bomb: SAMs that can't shoot it down with that many levels
  private samMisses = new WeakMap<Unit, Map<Unit, SamMiss>>();
  private _nukeFund: Gold = 0n;
  // Gold earned as of the last fund update
  private nukeFundEarned: Gold | null = null;

  constructor(
    private random: PseudoRandom,
    private game: Game,
    private player: Player,
  ) {
    this.placement = new NationStructurePlacement(random, game, player);
  }

  /**
   * The placement only caches what doHandleStructures reads in its own tick.
   * mirvWorthSavingMemo only holds for the tick it was computed in. samMisses
   * only skips checks whose answer can't have changed.
   */
  snapshot(w: SnapshotWriter): Versioned {
    return w.versioned(NationStructureBehaviorSnapshot, {
      lastStructureTick: this.lastStructureTick,
      placementsCount: this.placementsCount,
      builtCrowdedMapFirstStructure: this.builtCrowdedMapFirstStructure,
      hasHighStartingGold: this._hasHighStartingGold,
      postSaveUpStartTick: this._postSaveUpStartTick,
      nukeFund: this._nukeFund,
      nukeFundEarned: this.nukeFundEarned,
    });
  }

  /** Fills a prototype-only shell; only assigns (see README). */
  restoreSnapshot(
    raw: unknown,
    r: SnapshotReader,
    random: PseudoRandom,
    player: Player,
  ): void {
    const s = readVersioned(NationStructureBehaviorSnapshot, raw);
    this.random = random;
    this.game = r.game;
    this.player = player;
    this.placement = new NationStructurePlacement(random, r.game, player);
    this.mirvWorthSavingMemo = null;
    this.samMisses = new WeakMap();
    this.lastStructureTick = s.lastStructureTick;
    this.placementsCount = s.placementsCount;
    this.builtCrowdedMapFirstStructure = s.builtCrowdedMapFirstStructure;
    this._hasHighStartingGold = s.hasHighStartingGold;
    this._postSaveUpStartTick = s.postSaveUpStartTick;
    this._nukeFund = s.nukeFund;
    this.nukeFundEarned = s.nukeFundEarned;
  }

  /**
   * Impossible: as a hydrogen bomb flies at us, upgrades the SAM needing the
   * fewest levels to shoot it down, if the bigger range comes in time.
   */
  upgradeSamsAgainstHydros(): void {
    if (
      this.game.config().gameConfig().difficulty !== Difficulty.Impossible ||
      this.game.unitCount(UnitType.HydrogenBomb) === 0
    ) {
      return;
    }
    const samPrice = this.game.unitInfo(UnitType.SAMLauncher).cost;
    if (samPrice(this.game, this.player) > this.player.gold()) return;
    let affordable: number | undefined;
    const sams = this.player
      .units(UnitType.SAMLauncher)
      .filter((sam) => !sam.isUnderConstruction());
    if (sams.length === 0) return;
    // A SAM shoots a bomb only near where it was launched or where it lands
    const reachSquared =
      (this.game.config().maxSamRange() +
        this.game.config().defaultNukeTargetableRange()) **
      2;
    for (const bomb of this.game.units(UnitType.HydrogenBomb)) {
      const target = bomb.targetTile();
      const launch = bomb.trajectory()[0];
      if (
        target === undefined ||
        launch === undefined ||
        bomb.targetedBySAM() ||
        bomb.owner() === this.player ||
        this.player.isFriendly(bomb.owner())
      ) {
        continue;
      }
      const near = sams.filter(
        (sam) =>
          this.game.euclideanDistSquared(sam.tile(), target) <= reachSquared ||
          this.game.euclideanDistSquared(sam.tile(), launch) <= reachSquared,
      );
      if (
        near.length === 0 ||
        !this.hydroHits(target) ||
        near.some((sam) => this.samIntercepts(sam, bomb, 0))
      ) {
        continue;
      }
      affordable ??= affordableSamUpgrades(this.game, this.player);
      const upgrade = this.cheapestSamUpgradeToIntercept(
        near,
        bomb,
        affordable,
      );
      if (upgrade === null) continue;
      // All or nothing: what we queued last tick may still take its gold first
      this.game.addExecution(
        new UpgradeStructureExecution(
          this.player,
          upgrade.sam.id(),
          upgrade.levels,
          true,
        ),
      );
      // One upgrade a tick, so the next look sees the gold it cost
      return;
    }
  }

  /** Whether a hydrogen bomb landing on tile hits our land or structures. */
  private hydroHits(tile: TileRef): boolean {
    if (this.game.owner(tile) === this.player) return true;
    const outer = this.game
      .config()
      .nukeMagnitudes(UnitType.HydrogenBomb).outer;
    return this.game.anyUnitNearby(
      tile,
      outer,
      Structures.types,
      () => true,
      this.player.id(),
      true,
    );
  }

  /** The SAM among sams that shoots bomb down with the fewest of `affordable` levels, and how many. */
  private cheapestSamUpgradeToIntercept(
    sams: Unit[],
    bomb: Unit,
    affordable: number,
  ): { sam: Unit; levels: number } | null {
    let best: { sam: Unit; levels: number } | null = null;
    for (const sam of sams) {
      let most: number = best === null ? affordable : best.levels - 1;
      if (
        most < 1 ||
        !this.player.canUpgradeUnit(sam) ||
        !this.samIntercepts(sam, bomb, most)
      ) {
        continue;
      }
      // More levels never shrink the range, so search for the fewest
      let fewest = 1;
      while (fewest < most) {
        const mid = Math.floor((fewest + most) / 2);
        if (this.samIntercepts(sam, bomb, mid)) most = mid;
        else fewest = mid + 1;
      }
      best = { sam, levels: most };
    }
    return best;
  }

  /**
   * samInterceptsAfterUpgrade, remembering misses: a settled SAM that misses
   * keeps missing with as many levels until its level or missiles change.
   */
  private samIntercepts(sam: Unit, bomb: Unit, levels: number): boolean {
    const queue = sam.missileTimerQueue();
    let misses = this.samMisses.get(bomb);
    let known = misses?.get(sam);
    if (
      known !== undefined &&
      (known.samLevel !== sam.level() ||
        known.loading !== queue.length ||
        known.nextReload !== queue[0])
    ) {
      known = undefined;
    }
    // An upgrade delays the first shot a tick, so no upgrade is its own case
    if (levels === 0 ? known?.unaided : levels <= (known?.levels ?? 0)) {
      return false;
    }
    if (samInterceptsAfterUpgrade(this.game, sam, bomb, levels)) return true;
    // Mid-upgrade, a later upgrade starts from a bigger range
    const config = this.game.config();
    if (
      config.dynamicSamRange(sam, this.game.ticks()) !==
      config.samRange(sam.level())
    ) {
      return false;
    }
    if (misses === undefined) {
      misses = new Map();
      this.samMisses.set(bomb, misses);
    }
    misses.set(sam, {
      samLevel: sam.level(),
      loading: queue.length,
      nextReload: queue[0],
      unaided: levels === 0 || (known?.unaided ?? false),
      levels: Math.max(levels, known?.levels ?? 0),
    });
    return false;
  }

  handleStructures(): boolean {
    this.updateNukeFund();

    // Defense posts are handled outside the normal pacing/counter system:
    // they don't increment placementsCount or lastStructureTick, and they
    // are never built as the very first structure.
    if (
      this.placementsCount > 0 &&
      !this.game.config().isUnitDisabled(UnitType.DefensePost)
    ) {
      if (this.tryBuildDefensePost()) {
        return true;
      }
      // If the attack threshold is met, block other structures even when
      // placement failed (no tile found / can't afford).
      if (this.defensePostNeeded()) {
        return false;
      }
    }

    if (this.isOnStructureCooldown()) {
      return false;
    }
    if (this.isInPostSaveUpBlockedPhase()) {
      return false;
    }
    const built = this.doHandleStructures();
    if (built) {
      this.lastStructureTick = this.game.ticks();
      this.placementsCount++;
    }
    return built;
  }

  /**
   * Tries to place one defense post behind an active attack front, including
   * landed boat attacks, far enough back to be finished before the attack arrives.
   * Not called on Easy. Medium: 50% chance per call, 1 post total, fixed distance.
   * Hard/Impossible: ceil(ratio / 0.4) posts total, further back against stronger attacks.
   * Does not touch placementsCount or lastStructureTick.
   */
  private tryBuildDefensePost(): boolean {
    const { difficulty } = this.game.config().gameConfig();
    if (difficulty === Difficulty.Easy) return false;
    if (difficulty === Difficulty.Medium && !this.random.chance(2))
      return false;

    const player = this.player;
    const attacks = player.incomingAttacks();
    if (attacks.length === 0) return false;

    const ourTroops = player.troops();
    if (ourTroops <= 0) return false;

    const incomingTroops = attacks.reduce((sum, a) => sum + a.troops(), 0);
    const ratio = incomingTroops / ourTroops;
    if (ratio < UNDER_ATTACK_THREAT_RATIO) return false;

    let allowed: number;
    if (difficulty === Difficulty.Medium) {
      allowed = 1;
    } else {
      allowed = Math.ceil(ratio / DEFENSE_POST_RATIO_PER_POST);
    }

    const range = this.game.config().defensePostRange();
    const scaledRatio =
      difficulty === Difficulty.Medium
        ? 0
        : Math.min(ratio, DEFENSE_POST_FRONT_RATIO_CAP);
    const minDist =
      range *
      (DEFENSE_POST_FRONT_MIN_DIST +
        DEFENSE_POST_FRONT_DIST_PER_RATIO * scaledRatio);
    const maxDist = minDist + range * DEFENSE_POST_FRONT_BAND;

    const frontTiles = this.getAttackFrontTiles(attacks);
    if (
      this.countDefensePostsNearFront(frontTiles, maxDist, allowed) >= allowed
    )
      return false;

    return this.buildDefensePostBehind(frontTiles, minDist, maxDist);
  }

  /**
   * Hard/Impossible: covers the border with a hostile (recently attacking)
   * neighbor before it attacks again, as humans do. Hard only fears ones at
   * least as strong as itself, Impossible also weaker ones. One post per
   * threatening neighbor.
   */
  private maybeBuildProactiveDefensePost(): boolean {
    const config = this.game.config();
    const { difficulty } = config.gameConfig();
    const hostileTroopRatio =
      PROACTIVE_DEFENSE_POST_HOSTILE_TROOP_RATIO[difficulty];
    if (hostileTroopRatio === undefined) return false;
    if (config.isUnitDisabled(UnitType.DefensePost)) return false;
    const cityCount = this.cityCount();
    if (cityCount < PROACTIVE_DEFENSE_POST_MIN_CITIES) return false;

    const player = this.player;
    if (
      player.units(UnitType.DefensePost).length >=
      cityCount * PROACTIVE_DEFENSE_POSTS_PER_CITY
    )
      return false;
    if (player.gold() < this.cost(UnitType.DefensePost)) return false;

    const minTroops = player.troops() * hostileTroopRatio;
    const hostile = this.game
      .players()
      .filter(
        (p) =>
          p !== player &&
          p.type() !== PlayerType.Bot &&
          player.relation(p) === Relation.Hostile &&
          p.troops() >= minTroops &&
          !player.isFriendly(p),
      );
    // Finding our neighbors walks the whole border, so only with someone to fear
    if (hostile.length === 0) return false;
    const nearby = new Set(player.nearby());
    const threats = new Set(hostile.filter((p) => nearby.has(p)));
    if (threats.size === 0) return false;

    const range = config.defensePostRange();
    const frontTiles = this.borderTilesFacing(threats);
    if (
      this.countDefensePostsNearFront(frontTiles, range * 1.5, threats.size) >=
      threats.size
    )
      return false;

    return this.buildDefensePostBehind(
      frontTiles,
      range * PROACTIVE_DEFENSE_POST_MIN_DIST,
      range * PROACTIVE_DEFENSE_POST_MAX_DIST,
    );
  }

  private buildDefensePostBehind(
    frontTiles: TileRef[],
    minDist: number,
    maxDist: number,
  ): boolean {
    const player = this.player;
    if (player.gold() < this.cost(UnitType.DefensePost)) return false;
    const tile = this.findDefensePostTile(frontTiles, minDist, maxDist);
    if (tile === null) return false;
    this.game.addExecution(
      new ConstructionExecution(player, UnitType.DefensePost, tile),
    );
    return true;
  }

  private defensePostNeeded(): boolean {
    const { difficulty } = this.game.config().gameConfig();
    if (difficulty === Difficulty.Easy) return false;
    const attacks = this.player.incomingAttacks();
    if (attacks.length === 0) return false;
    const ourTroops = this.player.troops();
    if (ourTroops <= 0) return false;
    const incomingTroops = attacks.reduce((sum, a) => sum + a.troops(), 0);
    return incomingTroops / ourTroops >= UNDER_ATTACK_THREAT_RATIO;
  }

  /**
   * Returns our border tiles adjacent to a land attacker's territory, plus the
   * landing frontier of boat attacks from players not attacking by land.
   */
  private getAttackFrontTiles(attacks: Attack[]): TileRef[] {
    const game = this.game;
    const player = this.player;
    const landAttackers = new Set<Player>();
    for (const a of attacks) {
      if (a.sourceTile() === null) landAttackers.add(a.attacker());
    }

    const frontTiles = this.borderTilesFacing(landAttackers);

    // A land attacker's beachheads are already in its adjacency front above.
    for (const a of attacks) {
      if (a.sourceTile() === null || landAttackers.has(a.attacker())) continue;
      a.borderTiles().forEach((t) => {
        if (game.owner(t) === player) frontTiles.push(t);
      });
    }
    return frontTiles;
  }

  /** Our border tiles adjacent to land owned by any of `players`. */
  private borderTilesFacing(players: ReadonlySet<Player>): TileRef[] {
    const game = this.game;
    const frontTiles: TileRef[] = [];
    if (players.size === 0) return frontTiles;
    // Set.forEach + a reused neighbor buffer: border sets are huge, and
    // for..of over a Set allocates an iterator-result object per element.
    // "Any neighbor is one of them" is order-insensitive.
    const nbuf = NEIGHBOR_SCRATCH;
    this.player.borderTiles().forEach((borderTile) => {
      const n = game.neighbors4(borderTile, nbuf);
      for (let i = 0; i < n; i++) {
        const owner = game.owner(nbuf[i]);
        if (players.has(owner as Player)) {
          frontTiles.push(borderTile);
          return;
        }
      }
    });
    return frontTiles;
  }

  /**
   * Counts defense posts within `range` of any front tile.
   * `cap` short-circuits the scan once that many are found.
   */
  private countDefensePostsNearFront(
    frontTiles: TileRef[],
    range: number,
    cap?: number,
  ): number {
    if (frontTiles.length === 0) return 0;

    const game = this.game;
    const rangeSquared = range ** 2;

    let count = 0;
    for (const dp of this.player.units(UnitType.DefensePost)) {
      for (const frontTile of frontTiles) {
        if (game.euclideanDistSquared(dp.tile(), frontTile) <= rangeSquared) {
          count++;
          if (cap !== undefined && count >= cap) return count;
          break;
        }
      }
    }
    return count;
  }

  /**
   * Finds an own tile where a defense post can be built at a distance in
   * [minDist, maxDist] from the nearest front tile, sampled around the front.
   * Front tiles and candidates near existing defense posts are skipped, since
   * overlapping posts don't stack; a fully covered front yields null.
   */
  private findDefensePostTile(
    frontTiles: TileRef[],
    minDist: number,
    maxDist: number,
  ): TileRef | null {
    if (frontTiles.length === 0) return null;
    const game = this.game;
    const player = this.player;

    const spreadRangeSquared = (game.config().defensePostRange() * 1.5) ** 2;
    const existingDPTiles = player
      .units(UnitType.DefensePost)
      .map((u) => u.tile());
    const nearExistingPost = (t: TileRef) =>
      existingDPTiles.some(
        (dp) => game.euclideanDistSquared(t, dp) < spreadRangeSquared,
      );

    const anchors = frontTiles.filter((ft) => !nearExistingPost(ft));
    if (anchors.length === 0) return null;

    const minSquared = minDist ** 2;
    const maxSquared = maxDist ** 2;
    const searchRadius = Math.ceil(maxDist);
    for (let attempt = 0; attempt < DEFENSE_POST_SAMPLE_ATTEMPTS; attempt++) {
      const anchor = this.random.randElement(anchors);
      const ax = game.x(anchor);
      const ay = game.y(anchor);
      const x = this.random.nextInt(ax - searchRadius, ax + searchRadius + 1);
      const y = this.random.nextInt(ay - searchRadius, ay + searchRadius + 1);
      if (!game.isValidCoord(x, y)) continue;
      const t = game.ref(x, y);
      if (game.owner(t) !== player) continue;
      if (nearExistingPost(t)) continue;
      let nearestSquared = Infinity;
      for (const ft of frontTiles) {
        nearestSquared = Math.min(
          nearestSquared,
          game.euclideanDistSquared(t, ft),
        );
        if (nearestSquared < minSquared) break;
      }
      if (nearestSquared < minSquared || nearestSquared > maxSquared) continue;
      if (!player.canBuild(UnitType.DefensePost, t)) continue;
      return t;
    }
    return null;
  }

  private isOnStructureCooldown(): boolean {
    if (
      this.lastStructureTick === null ||
      !this.hasHighStartingGold() ||
      this.game.config().startingGold(this.player.info()) >=
        PACED_STARTING_GOLD_LIMIT
    ) {
      return false;
    }
    const requiredGap =
      HIGH_GOLD_STRUCTURE_COOLDOWN_TICKS[this.placementsCount] ?? 0;
    if (requiredGap === 0) {
      return false;
    }
    return this.game.ticks() - this.lastStructureTick < requiredGap;
  }

  // Spreads placements after the save-up target is first reached:
  // 15s ON / 15s OFF, alternating, to allow NationNukeBehavior to spend the gold.
  // Not while the gold covers the target twice, as bulk upgrades leave the target for nukes.
  private isInPostSaveUpBlockedPhase(): boolean {
    if (this.game.config().isUnitDisabled(UnitType.MissileSilo)) {
      return false;
    }
    const gold = this.spendableGold();
    if (this._postSaveUpStartTick === null) {
      if (this.withSaveUpTarget((target) => gold < target)) {
        return false;
      }
      this._postSaveUpStartTick = this.game.ticks();
    }
    const elapsed = this.game.ticks() - this._postSaveUpStartTick;
    return (
      elapsed % (TEAM_POST_SAVE_UP_PHASE_TICKS * 2) >=
        TEAM_POST_SAVE_UP_PHASE_TICKS &&
      this.withSaveUpTarget((target) => gold < target * 2n)
    );
  }

  private doHandleStructures(): boolean {
    this.placement.startRound();
    const config = this.game.config();
    const citiesDisabled = config.isUnitDisabled(UnitType.City);
    const cityCount = this.cityCount();
    const hasCoastalTiles = this.placement.hasCoastalTiles();

    const { difficulty } = config.gameConfig();
    const richStart = this.hasRichStart();
    if (richStart) {
      for (const type of RICH_START_FIRST_TYPES) {
        if (
          this.player.unitsOwned(type) === 0 &&
          this.usesStructure(type, hasCoastalTiles) &&
          this.maybeSpawnStructure(type)
        ) {
          return true;
        }
      }
    } else if (
      // Other high-starting-gold Hard/Impossible nations build a SAM first so their
      // next structures get SAM coverage and aren't clustered under the same nuke target.
      this.placementsCount === 0 &&
      this.isHardOrImpossible() &&
      !config.isUnitDisabled(UnitType.AtomBomb) &&
      !config.isUnitDisabled(UnitType.MissileSilo) &&
      !config.isUnitDisabled(UnitType.SAMLauncher) &&
      this.hasHighStartingGold() &&
      this.maybeSpawnStructure(UnitType.SAMLauncher)
    ) {
      return true;
    }

    // On crowded maps, and when teams start apart in their own spawn areas (not on Easy),
    // the first structure is a port (or factory if landlocked) instead of a city, so nations
    // can get income earlier. Crowded maps are mainly private 200+ nation HvN games.
    // Own one-shot flag, set only on success: unitsOwned(City) never clears
    // (starves cities forever) and placementsCount can get consumed by the
    // SAM-first branch above.
    if (
      !citiesDisabled &&
      !richStart &&
      !this.builtCrowdedMapFirstStructure &&
      (this.isHighNationDensity() ||
        (difficulty !== Difficulty.Easy &&
          startsInTeamSpawnArea(this.game, this.player)))
    ) {
      const preferredFirst =
        hasCoastalTiles && !config.isUnitDisabled(UnitType.Port)
          ? UnitType.Port
          : UnitType.Factory;
      if (config.isUnitDisabled(preferredFirst)) {
        this.builtCrowdedMapFirstStructure = true;
      } else if (this.maybeSpawnStructure(preferredFirst)) {
        this.builtCrowdedMapFirstStructure = true;
        return true;
      }
    }

    // Without a coast a factory is our only income structure, so it comes right after the first city (not on Easy)
    if (
      difficulty !== Difficulty.Easy &&
      !hasCoastalTiles &&
      this.usesStructure(UnitType.Factory, hasCoastalTiles) &&
      cityCount >= 1 &&
      this.player.unitsOwned(UnitType.Factory) === 0
    ) {
      if (this.spendableGold() < this.getPerceivedCost(UnitType.Factory)) {
        return false;
      }
      if (this.maybeSpawnStructure(UnitType.Factory)) return true;
    }

    if (this.maybeBuildProactiveDefensePost()) {
      return true;
    }

    // Build order for non-city structures (priority order)
    const buildOrder: UnitType[] = [
      UnitType.Port,
      UnitType.Factory,
      UnitType.SAMLauncher,
      UnitType.MissileSilo,
    ];

    for (const structureType of buildOrder) {
      if (!this.usesStructure(structureType, hasCoastalTiles)) {
        continue;
      }

      if (
        this.shouldBuildStructure(structureType, cityCount, hasCoastalTiles)
      ) {
        if (this.maybeSpawnStructure(structureType)) {
          return true;
        }
      }
    }

    if (!citiesDisabled && this.maybeSpawnStructure(UnitType.City)) {
      return true;
    }

    return false;
  }

  /** Whether the structure type is enabled and of use to us: ports need a coast, silos and SAMs need nukes. */
  private usesStructure(type: UnitType, hasCoastalTiles: boolean): boolean {
    const config = this.game.config();
    if (config.isUnitDisabled(type)) return false;
    const nukesEnabled = NUKE_TYPES.some((t) => !config.isUnitDisabled(t));
    switch (type) {
      case UnitType.Port:
        return hasCoastalTiles;
      case UnitType.MissileSilo:
        return nukesEnabled;
      case UnitType.SAMLauncher:
        return nukesEnabled && !config.isUnitDisabled(UnitType.MissileSilo);
      default:
        return true;
    }
  }

  // Cities owned, or a territory-based equivalent when cities are disabled
  private cityCount(): number {
    if (this.game.config().isUnitDisabled(UnitType.City)) {
      return Math.max(
        1,
        Math.floor(this.player.numTilesOwned() / TILES_PER_CITY_EQUIVALENT),
      );
    }
    return this.player.unitsOwned(UnitType.City);
  }

  private hasHighStartingGold(): boolean {
    this._hasHighStartingGold ??= hasHighStartingGold(this.game, this.player);
    return this._hasHighStartingGold;
  }

  private isHighNationDensity(): boolean {
    const landTiles = this.game.numLandTiles();
    if (landTiles <= 0) return false;
    return (
      this.game.nations().length / landTiles > HIGH_NATION_DENSITY_THRESHOLD
    );
  }

  private shouldBuildStructure(
    type: UnitType,
    cityCount: number,
    hasCoastalTiles: boolean,
  ): boolean {
    return this.levelsDue(type, cityCount, hasCoastalTiles) > 0;
  }

  /** Levels of this structure type the configured ratio to the city count still asks for. */
  private levelsDue(
    type: UnitType,
    cityCount: number,
    hasCoastalTiles: boolean,
  ): number {
    const gameConfig = this.game.config();
    const { difficulty, gameMode } = gameConfig.gameConfig();
    const ratios = getStructureRatios(difficulty, gameMode);
    const config = ratios[type];
    if (config === undefined) {
      return 0;
    }

    let ratio = config.ratioPerCity;

    // Reduce factory spawning if we have coastal tiles
    if (
      type === UnitType.Factory &&
      hasCoastalTiles &&
      !gameConfig.isUnitDisabled(UnitType.Port)
    ) {
      ratio *= FACTORY_COASTAL_RATIO_MULTIPLIER[difficulty];
    }

    const owned = this.player.unitsOwned(type);
    let targetCount: number;
    if (type === UnitType.MissileSilo) {
      // First missile silo uses a higher ratio so nations can start nuking earlier
      if (owned === 0) {
        ratio = FIRST_MISSILE_SILO_RATIO;
      }
      const cap =
        MAX_MISSILE_SILOS +
        Number(this.startingNukeReserve() / NUKE_RESERVE_PER_EXTRA_SILO);
      targetCount = Math.min(Math.floor(cityCount * ratio), cap);
    } else {
      targetCount = Math.floor(cityCount * ratio);
    }

    return targetCount - owned;
  }

  private cost(type: UnitType, extraUnits: number = 0): Gold {
    return this.game.unitInfo(type).cost(this.game, this.player, extraUnits);
  }

  private maybeSpawnStructure(type: UnitType): boolean {
    const game = this.game;
    const perceivedCost = this.getPerceivedCost(type);
    if (this.spendableGold() < perceivedCost) {
      return false;
    }

    // Another SAM would cover nothing new, but a higher level stops more of a salvo
    if (type === UnitType.SAMLauncher && this.shouldUpgradeSamInstead()) {
      return this.upgradeSam();
    }

    // Check if we should upgrade instead of building new; Hard & Impossible get here with a SAM only while SAM cover is missing
    const structures = this.player.units(type);
    const upgradable = game.config().unitInfo(type).upgradable === true;
    const samCoverMissing =
      type === UnitType.SAMLauncher && this.isHardOrImpossible();
    if (
      !samCoverMissing &&
      this.getTotalStructureDensity() > UPGRADE_DENSITY_THRESHOLD &&
      upgradable
    ) {
      if (this.maybeUpgradeStructure(type, structures)) {
        return true;
      }
      if (this.levelRooms(structures).includes(0)) {
        return this.buildCoveringSam();
      }
      // Density too high but couldn't upgrade (e.g. all under construction) — don't build new, wait for construction (most relevant for SAMs)
      if (structures.length > 0) {
        return false;
      }
      // No structures of this type exist yet — fall through to build the first one
      // (even if density is high - the nation is probably on a tiny island and we need to use all building spots we can find)
    }

    const tile = this.placement.spawnTile(
      type,
      type === UnitType.SAMLauncher && this.coversLandWithSams(),
    );
    if (tile === null) {
      // No room for a new one (e.g. a short coastline full of ports): upgrade one instead
      return (
        upgradable &&
        game.config().gameConfig().difficulty !== Difficulty.Easy &&
        this.maybeUpgradeStructure(type, structures)
      );
    }
    const canBuild = this.player.canBuild(type, tile);
    if (canBuild === false) {
      return false;
    }
    game.addExecution(new ConstructionExecution(this.player, type, tile));
    return true;
  }

  /**
   * Calculates the perceived cost for a structure type.
   * The perceived cost increases by a percentage for each structure of that type already owned.
   * This makes nations save up gold for nukes.
   * Once the nation can afford its target stockpile, stop inflating costs.
   */
  private getPerceivedCost(type: UnitType): Gold {
    const realCost = this.cost(type);

    // Like humans, nations don't save up before their first few cities stand
    const { difficulty, gameMode } = this.game.config().gameConfig();
    if (this.cityCount() < CITIES_BEFORE_SAVING[difficulty]) {
      return realCost;
    }

    const spendable = this.spendableGold();
    const reserve = this.nukeReserve();
    const saving = this.withSaveUpTarget(
      (target) =>
        target !== 0n &&
        spendable < target &&
        isSaveUpWithinReach(this.game, this.player, target + reserve),
    );
    if (!saving) return realCost;

    const owned = this.player.unitsOwned(type);

    let increasePerOwned: number;
    if (type === UnitType.City) {
      increasePerOwned = CITY_PERCEIVED_COST_INCREASE_PER_OWNED;
    } else {
      const ratios = getStructureRatios(difficulty, gameMode);
      const config = ratios[type];
      increasePerOwned = config?.perceivedCostIncreasePerOwned ?? 0.1;
    }
    // Income structures pay for themselves, so smarter nations keep building them while saving
    if (
      type === UnitType.City ||
      type === UnitType.Port ||
      type === UnitType.Factory
    ) {
      increasePerOwned *= INCOME_STRUCTURE_SAVING_WEIGHT[difficulty];
    }

    // Each owned structure makes the next one feel more expensive
    // Formula: realCost * (1 + increasePerOwned * owned)
    const multiplier = 1 + increasePerOwned * owned;
    return BigInt(Math.ceil(Number(realCost) * multiplier));
  }

  /**
   * decide(our save-up target). Whether a MIRV is worth saving for is costly to
   * find out, so only when decide depends on it.
   */
  private withSaveUpTarget<T extends boolean | number>(
    decide: (target: Gold) => T,
  ): T {
    const withoutMirv = decide(this.getSaveUpTarget(false));
    const withMirv = decide(this.getSaveUpTarget(true));
    return withMirv === withoutMirv || !this.isMirvWorthSavingFor()
      ? withoutMirv
      : withMirv;
  }

  /**
   * Determines the gold target we want to save up for based on which nukes are enabled.
   * Returns 0 if no saving is needed.
   */
  private getSaveUpTarget(
    mirvWorthSavingFor = this.isMirvWorthSavingFor(),
  ): Gold {
    const config = this.game.config();

    // Just save up for SAMs if missile silos are disabled
    if (config.isUnitDisabled(UnitType.MissileSilo)) {
      return this.cost(UnitType.SAMLauncher);
    }

    // Save up a limited amount in team games, synced with NationNukeBehavior
    // Saving up for a MIRV is not relevant
    if (this.game.config().gameConfig().gameMode === GameMode.Team) {
      return this.cost(UnitType.HydrogenBomb);
    }

    const mirvEnabled = !config.isUnitDisabled(UnitType.MIRV);
    const hydroEnabled = !config.isUnitDisabled(UnitType.HydrogenBomb);
    const atomEnabled = !config.isUnitDisabled(UnitType.AtomBomb);

    // Not for a MIRV that SAMs would shoot down
    if (mirvEnabled && mirvWorthSavingFor) {
      // Save up for MIRV + Hydrogen Bomb
      return this.cost(UnitType.MIRV) + this.cost(UnitType.HydrogenBomb);
    }
    if (hydroEnabled) {
      // Save up for 5 hydrogen bombs
      return this.cost(UnitType.HydrogenBomb) * 5n;
    }
    if (atomEnabled) {
      // Save up for 20 atom bombs
      return this.cost(UnitType.AtomBomb) * 20n;
    }
    // No nukes enabled, just save up for SAMs
    return this.cost(UnitType.SAMLauncher);
  }

  private startingNukeReserve(): Gold {
    const config = this.game.config();
    if (
      !this.hasHighStartingGold() ||
      config.isUnitDisabled(UnitType.MissileSilo) ||
      NUKE_TYPES.every((type) => config.isUnitDisabled(type))
    ) {
      return 0n;
    }
    const percent = NUKE_RESERVE_PERCENT[config.gameConfig().difficulty];
    return (config.startingGold(this.player.info()) * percent) / 100n;
  }

  /** The starting nuke reserve less what our nukes have cost so far, MIRVs at the lowest price they sell for. */
  private nukeReserve(): Gold {
    let reserve = this.startingNukeReserve();
    for (const type of NUKE_TYPES) {
      if (reserve <= 0n) return 0n;
      const price =
        type === UnitType.MIRV
          ? BigInt(this.game.config().unitDef(type).cost?.base ?? 0)
          : this.cost(type);
      reserve -= BigInt(this.player.unitsConstructed(type)) * price;
    }
    return reserve > 0n ? reserve : 0n;
  }

  /** Hard & Impossible with a starting gold too big to pace by pauses. */
  private hasRichStart(): boolean {
    return (
      this.isHardOrImpossible() &&
      this.game.config().startingGold(this.player.info()) >=
        PACED_STARTING_GOLD_LIMIT
    );
  }

  /** The starting gold beyond the paced limit that a rich start hasn't released to structures yet. */
  private unreleasedStartingGold(): Gold {
    if (!this.hasRichStart()) return 0n;
    const left =
      1 - this.game.elapsedGameSeconds() / RICH_START_GOLD_RAMP_SECONDS;
    if (left <= 0) return 0n;
    const excess =
      this.game.config().startingGold(this.player.info()) -
      PACED_STARTING_GOLD_LIMIT;
    return BigInt(Math.floor(Number(excess) * left));
  }

  /** Gold beyond the nuke reserves and the starting gold not released yet. */
  private spendableGold(): Gold {
    let kept = this.nukeReserve();
    const unreleased = this.unreleasedStartingGold();
    if (unreleased > kept) kept = unreleased;
    const fund = this.nukeFund();
    if (fund > kept) kept = fund;
    return this.player.gold() - kept;
  }

  /** Gold set aside for nukes at the runaway leader. */
  nukeFund(): Gold {
    const gold = this.player.gold();
    return this._nukeFund > gold ? gold : this._nukeFund;
  }

  spendNukeFund(cost: Gold): void {
    this._nukeFund = cost >= this._nukeFund ? 0n : this._nukeFund - cost;
  }

  /** While there's a runaway leader to nuke, sets a share of the income since the last call aside for it. */
  private updateNukeFund(): void {
    const earned = this.player.goldEarned();
    const income =
      this.nukeFundEarned === null ? 0n : earned - this.nukeFundEarned;
    this.nukeFundEarned = earned;
    const cap = this.nukeFundCap();
    if (cap === 0n) {
      this._nukeFund = 0n;
      return;
    }
    const share =
      RUNAWAY_NUKE_FUND_SHARE[this.game.config().gameConfig().difficulty];
    let fund = this._nukeFund + BigInt(Math.floor(Number(income) * share));
    if (fund > cap) fund = cap;
    const gold = this.player.gold();
    this._nukeFund = fund > gold ? gold : fund;
  }

  /** A hydrogen bomb's price once our first cities and a missile silo stand and a runaway leader is far enough ahead to nuke; else 0. */
  private nukeFundCap(): Gold {
    const config = this.game.config();
    const { difficulty } = config.gameConfig();
    if (
      RUNAWAY_NUKE_FUND_SHARE[difficulty] === 0 ||
      config.isUnitDisabled(UnitType.HydrogenBomb) ||
      this.player.unitCount(UnitType.MissileSilo) === 0 ||
      this.cityCount() < CITIES_BEFORE_SAVING[difficulty] ||
      runawayLeaderToNuke(this.game, this.player) === null
    ) {
      return 0n;
    }
    return this.cost(UnitType.HydrogenBomb);
  }

  private isMirvWorthSavingFor(): boolean {
    const tick = this.game.ticks();
    if (this.mirvWorthSavingMemo?.tick !== tick) {
      this.mirvWorthSavingMemo = {
        tick,
        worth: isMirvWorthSavingFor(this.game, this.player),
      };
    }
    return this.mirvWorthSavingMemo.worth;
  }

  /** Upgrades the best of the given structures; false if none can be upgraded. */
  private maybeUpgradeStructure(type: UnitType, structures: Unit[]): boolean {
    if (type === UnitType.SAMLauncher && this.isHardOrImpossible()) {
      return this.upgradeSam();
    }
    const rooms = this.levelRooms(structures);
    const open = structures.filter((_, i) => rooms[i] > 0);
    const best = this.findBestStructureToUpgrade(open);
    if (best === null) return false;
    return this.upgradeStructure(best, rooms[structures.indexOf(best)]);
  }

  /** Per structure, the levels it may still get: Hard & Impossible keep big investments under finished SAMs once an enemy owns a missile silo. */
  private levelRooms(structures: Unit[]): number[] {
    const maxLevel =
      UNCOVERED_MAX_LEVEL[this.game.config().gameConfig().difficulty];
    if (
      maxLevel === undefined ||
      !this.usesSams() ||
      !this.enemyOwnsMissileSilo()
    ) {
      return structures.map(() => Infinity);
    }
    const sams = this.player
      .units(UnitType.SAMLauncher)
      .filter((sam) => !sam.isUnderConstruction());
    return structures.map((s) =>
      !SAM_PROTECTED_TYPES.includes(s.type()) ||
      this.isCoveredBySam(s.tile(), sams)
        ? Infinity
        : Math.max(0, maxLevel - s.level()),
    );
  }

  private usesSams(): boolean {
    return this.usesStructure(
      UnitType.SAMLauncher,
      this.placement.hasCoastalTiles(),
    );
  }

  private enemyOwnsMissileSilo(): boolean {
    return this.game
      .players()
      .some(
        (p) =>
          p.type() !== PlayerType.Bot &&
          !this.player.isFriendly(p) &&
          p.unitCount(UnitType.MissileSilo) > 0,
      );
  }

  /** Builds a SAM over some of our structures that no SAM covers yet, not even one under construction. */
  private buildCoveringSam(): boolean {
    if (
      !this.usesSams() ||
      this.spendableGold() < this.getPerceivedCost(UnitType.SAMLauncher)
    ) {
      return false;
    }
    const sams = this.player.units(UnitType.SAMLauncher);
    const uncovered = this.player
      .units(SAM_PROTECTED_TYPES)
      .filter((u) => !this.isCoveredBySam(u.tile(), sams));
    if (uncovered.length === 0) return false;
    const tile = this.placement.samTileNear(
      uncovered.map((u) => u.tile()),
      this.game.config().samRange(1),
    );
    if (tile === null) return false;
    this.game.addExecution(
      new ConstructionExecution(this.player, UnitType.SAMLauncher, tile),
    );
    return true;
  }

  private upgradeStructure(
    structure: Unit | null,
    maxLevels = Infinity,
  ): boolean {
    if (structure === null) {
      return false;
    }
    // canUpgradeUnit was already checked by the caller and is checked again in UpgradeStructureExecution
    this.game.addExecution(
      new UpgradeStructureExecution(
        this.player,
        structure.id(),
        Math.min(this.upgradeAmount(structure.type()), maxLevels),
      ),
    );
    return true;
  }

  /** Hard & Impossible first bring the SAM guarding the most structure levels up to where a hydrogen bomb can't outrange it. */
  private upgradeSam(): boolean {
    if (this.isHardOrImpossible()) {
      const sam = this.samProtectingMost(SAM_HYDRO_PROOF_LEVEL);
      if (sam !== null) {
        return this.upgradeStructure(sam, SAM_HYDRO_PROOF_LEVEL - sam.level());
      }
    }
    return this.upgradeStructure(this.samProtectingMost());
  }

  private isHardOrImpossible(): boolean {
    const { difficulty } = this.game.config().gameConfig();
    return (
      difficulty === Difficulty.Hard || difficulty === Difficulty.Impossible
    );
  }

  /** Hard & Impossible with plenty of spare gold also put SAMs over land without structures, so no nuke lands unopposed. */
  private coversLandWithSams(): boolean {
    return (
      this.isHardOrImpossible() &&
      this.withSaveUpTarget(
        (target) => this.spendableGold() - target >= SAM_LAND_COVER_SPARE_GOLD,
      )
    );
  }

  /** One level, or as many as the gold beyond the save-up target pays for and the structure ratios ask for. */
  private upgradeAmount(type: UnitType): number {
    const { difficulty } = this.game.config().gameConfig();
    // Cities set the ratios, so only gold and the per-order cap limit them
    const due =
      type === UnitType.City
        ? Infinity
        : this.levelsDue(
            type,
            this.cityCount(),
            this.placement.hasCoastalTiles(),
          );
    const max = Math.min(MAX_UPGRADES_AT_ONCE[difficulty], due);
    const spendable = this.spendableGold();
    return this.withSaveUpTarget((target) => {
      let spare = spendable - target;
      let amount = 0;
      while (amount < max) {
        const cost = this.cost(type, amount);
        if (cost > spare) break;
        spare -= cost;
        amount++;
      }
      return Math.max(1, amount);
    });
  }

  /** Whether to upgrade a SAM instead of building one, because SAMs already cover every structure (and, when rich, our land). */
  private shouldUpgradeSamInstead(): boolean {
    const { difficulty } = this.game.config().gameConfig();
    const chance = SAM_UPGRADE_WHEN_COVERED_CHANCE[difficulty];
    const sams = this.player.units(UnitType.SAMLauncher);
    if (chance === 0 || sams.length === 0) {
      return false;
    }
    for (const unit of this.player.units(SAM_PROTECTED_TYPES)) {
      if (!this.isCoveredBySam(unit.tile(), sams)) {
        return false;
      }
    }
    if (
      this.coversLandWithSams() &&
      randTerritoryTileArray(
        this.random,
        this.game,
        this.player,
        SAM_LAND_COVER_SAMPLES,
      ).some((tile) => !this.isCoveredBySam(tile, sams))
    ) {
      return false;
    }
    return chance === 100 || this.random.nextInt(0, 100) < chance;
  }

  private isCoveredBySam(tile: TileRef, sams: Unit[]): boolean {
    const game = this.game;
    const config = game.config();
    return sams.some(
      (sam) =>
        game.euclideanDistSquared(tile, sam.tile()) <=
        config.samRange(sam.level()) ** 2,
    );
  }

  /** The upgradable SAM below `belowLevel` with the most structure levels in range, i.e. the likeliest nuke target. */
  private samProtectingMost(belowLevel = Infinity): Unit | null {
    const game = this.game;
    const config = game.config();
    const protectable = this.player.units(SAM_PROTECTED_TYPES);
    let best: Unit | null = null;
    // With a level cap, skip SAMs that guard nothing
    let bestLevels = belowLevel === Infinity ? -1 : 0;
    for (const sam of this.player.units(UnitType.SAMLauncher)) {
      if (sam.level() >= belowLevel) continue;
      if (!this.player.canUpgradeUnit(sam)) continue;
      const rangeSquared = config.samRange(sam.level()) ** 2;
      let levels = 0;
      for (const unit of protectable) {
        if (
          game.euclideanDistSquared(unit.tile(), sam.tile()) <= rangeSquared
        ) {
          levels += unit.level();
        }
      }
      if (levels > bestLevels) {
        best = sam;
        bestLevels = levels;
      }
    }
    return best;
  }

  /**
   * Calculates total structure density across player's territory.
   */
  private getTotalStructureDensity(): number {
    const tilesOwned = this.player.numTilesOwned();
    return tilesOwned > 0
      ? this.player.units(DENSITY_STRUCTURE_TYPES).length / tilesOwned
      : 0; //ignoring levels for structures
  }

  /**
   * Finds the best structure to upgrade, preferring structures protected by a SAM.
   * In 50% of cases, picks the second or third best to add variety.
   */
  private findBestStructureToUpgrade(structures: Unit[]): Unit | null {
    const game = this.game;
    if (structures.length === 0) {
      return null;
    }

    // Filter to only upgradable structures
    const upgradable = structures.filter((s) => this.player.canUpgradeUnit(s));
    if (upgradable.length === 0) {
      return null;
    }

    // Based on difficulty, chance to just pick a random structure
    const { difficulty } = game.config().gameConfig();
    let randomChance: number;
    switch (difficulty) {
      case Difficulty.Easy:
        randomChance = 70;
        break;
      case Difficulty.Medium:
        randomChance = 40;
        break;
      case Difficulty.Hard:
        randomChance = 25;
        break;
      case Difficulty.Impossible:
        randomChance = 10;
        break;
      default:
        assertNever(difficulty);
    }

    if (this.random.nextInt(0, 100) < randomChance) {
      return this.random.randElement(upgradable);
    }

    const samLaunchers = this.player.units(UnitType.SAMLauncher);

    // Score each structure based on SAM protection
    const scored: { structure: Unit; score: number }[] = [];

    for (const structure of upgradable) {
      let score = 0;

      // Check if protected by any SAM, using per-SAM level-based range
      for (const sam of samLaunchers) {
        const samRange = game.config().samRange(sam.level());
        const samRangeSquared = samRange * samRange;
        const distSquared = game.euclideanDistSquared(
          structure.tile(),
          sam.tile(),
        );
        if (distSquared <= samRangeSquared) {
          // Protected by this SAM, add score based on SAM level
          score += 10;
          if (sam.level() > 1) {
            score += (sam.level() - 1) * 7.5;
          }
        }
      }

      // Add small random factor to break ties
      score += this.random.nextInt(0, 5);

      scored.push({ structure, score });
    }

    if (scored.length === 0) {
      return null;
    }

    // Sort descending by score
    scored.sort((a, b) => b.score - a.score);

    // 50% of the time, pick the second or third best for variety
    if (scored.length >= 2 && this.random.chance(2)) {
      const pickIndex =
        scored.length >= 3
          ? this.random.nextInt(1, 3) // pick index 1 or 2
          : 1; // only index 1 available
      return scored[pickIndex].structure;
    }

    return scored[0].structure;
  }
}

export const NationStructureBehaviorSnapshot = snapshotType({
  name: "NationStructureBehavior",
  version: 2,
  schema: z.object({
    lastStructureTick: zInt().nullable(),
    placementsCount: zInt(),
    builtCrowdedMapFirstStructure: z.boolean(),
    hasHighStartingGold: z.boolean().nullable(),
    postSaveUpStartTick: zInt().nullable(),
    nukeFund: z.bigint(),
    nukeFundEarned: z.bigint().nullable(),
  }),
  migrations: {
    // v1 nations set nothing aside for a runaway leader
    1: (d) => ({ ...d, nukeFund: 0n, nukeFundEarned: null }),
  },
});
