import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  Difficulty,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { assertNever } from "@openfront/engine-lib/Util";
import { Game, Player, Unit } from "../../game/Game";
import { Cluster } from "../../game/TrainStation";
import { nearestTileDist, nearestTileDistCapped } from "../Util";
import { randTerritoryTileArray } from "./NationUtils";

/**
 * Minimum number of full-map water tiles a water body must have for the AI to
 * consider placing a port on it.  Prevents the AI from wasting ports on tiny
 * decorative ponds scattered across the map.
 */
const MIN_PORT_WATER_COMPONENT_SIZE = 3000;

const SAM_NEAR_SAMPLE_ATTEMPTS = 100;

interface ReachableStation {
  tile: TileRef;
  cluster: Cluster | null;
  weight: number;
}

/** Where a nation builds a structure: sampled tiles of its land, scored per structure type. */
export class NationStructurePlacement {
  // Both are reset by startRound and only read until the next one
  private reachableStationsCache: ReachableStation[] | null = null;
  private _sharedWaterComponents: Set<number> | null = null;

  constructor(
    private random: PseudoRandom,
    private game: Game,
    private player: Player,
  ) {}

  /** Call before placing structures in a tick. */
  startRound(): void {
    this.reachableStationsCache = null;
    this._sharedWaterComponents = this.game.sharedWaterComponents(this.player);
  }

  /** Whether we border water another player can reach (=> trading possible), as of startRound. */
  hasCoastalTiles(): boolean {
    return this._sharedWaterComponents !== null;
  }

  /** `coverLand`: a SAM also values land no SAM covers yet, not just structures. */
  spawnTile(type: UnitType, coverLand = false): TileRef | null {
    const tiles =
      type === UnitType.Port
        ? this.randCoastalTileArray(25)
        : randTerritoryTileArray(this.random, this.game, this.player, 25);
    if (tiles.length === 0) return null;
    const valueFunction = this.structureSpawnTileValue(type, coverLand);
    if (valueFunction === null) return null;
    return this.bestTile(type, tiles, valueFunction);
  }

  /** The best SAM spot among tiles we own within `radius` of one of `anchors`. */
  samTileNear(anchors: TileRef[], radius: number): TileRef | null {
    const game = this.game;
    const r = Math.floor(radius);
    const tiles: TileRef[] = [];
    for (
      let attempt = 0;
      attempt < SAM_NEAR_SAMPLE_ATTEMPTS && tiles.length < 25;
      attempt++
    ) {
      const anchor = this.random.randElement(anchors);
      const x = game.x(anchor) + this.random.nextInt(-r, r + 1);
      const y = game.y(anchor) + this.random.nextInt(-r, r + 1);
      if (!game.isValidCoord(x, y)) continue;
      const t = game.ref(x, y);
      if (
        game.owner(t) === this.player &&
        game.euclideanDistSquared(t, anchor) <= r * r
      ) {
        tiles.push(t);
      }
    }
    if (tiles.length === 0) return null;
    return this.bestTile(
      UnitType.SAMLauncher,
      tiles,
      this.samLauncherValue(false),
    );
  }

  private bestTile(
    type: UnitType,
    tiles: TileRef[],
    valueFunction: (tile: TileRef) => number,
  ): TileRef | null {
    let bestTile: TileRef | null = null;
    let bestValue = 0;
    for (const t of tiles) {
      const v = valueFunction(t);
      if (v <= bestValue && bestTile !== null) continue;
      if (!this.player.canBuild(type, t)) continue;
      // Found a better tile
      bestTile = t;
      bestValue = v;
    }
    return bestTile;
  }

  /** Samples shore tiles adjacent to water reachable by another player (=> trading possible) */
  private randCoastalTileArray(numTiles: number): TileRef[] {
    const shared = this._sharedWaterComponents;
    const tiles = Array.from(this.player.borderTiles()).filter((t) => {
      if (!this.game.isShore(t)) return false;
      if (shared === null) return false;
      for (const neighbor of this.game.neighbors(t)) {
        if (!this.game.isWater(neighbor)) continue;
        // Ocean is always considered shared, so any ocean neighbor makes the
        // tile a valid port site — skip the component lookup.
        if (this.game.isOcean(neighbor)) return true;
        const comp = this.game.getWaterComponent(neighbor);
        if (comp === null || !shared.has(comp)) continue;
        // Skip tiny lakes that are too small for meaningful port use (not on Easy).
        const { difficulty } = this.game.config().gameConfig();
        if (difficulty !== Difficulty.Easy) {
          const size = this.game.getWaterComponentSize(neighbor);
          if (size !== null && size < MIN_PORT_WATER_COMPONENT_SIZE) continue;
        }
        return true;
      }
      return false;
    });
    return Array.from(this.arraySampler(tiles, numTiles));
  }

  private *arraySampler<T>(a: T[], sampleSize: number): Generator<T> {
    if (a.length <= sampleSize) {
      // Return all elements
      yield* a;
    } else {
      // Sample `sampleSize` elements
      const remaining = new Set<T>(a);
      while (sampleSize--) {
        const t = this.random.randFromSet(remaining);
        remaining.delete(t);
        yield t;
      }
    }
  }

  private structureSpawnTileValue(
    type: UnitType,
    coverLand: boolean,
  ): ((tile: TileRef) => number) | null {
    switch (type) {
      case UnitType.City:
        return this.cityValue();
      case UnitType.MissileSilo:
      // GrosFront: an airport is placed like a silo, deep inside the land.
      case UnitType.Airport:
        return this.missileSiloValue();
      case UnitType.Factory:
        return this.factoryValue();
      case UnitType.Port:
        return this.portValue();
      case UnitType.SAMLauncher:
        return this.samLauncherValue(coverLand);
      default:
        throw new Error(`Value function not implemented for ${type}`);
    }
  }

  /**
   * Value function for MissileSilo.
   * Prefers high elevation, distance from border, and spacing from same-type structures.
   */
  private missileSiloValue(): (tile: TileRef) => number {
    const game = this.game;
    const borderTiles = this.player.borderTiles();
    const otherUnits = this.player.units(UnitType.MissileSilo);
    const { borderSpacing, structureSpacing } = this.spacingConstants();

    return (tile) => {
      let w = 0;

      // Prefer higher elevations
      w += game.magnitude(tile);

      // Prefer to be away from the border
      // Clamped at borderSpacing, so the ring search may stop there.
      const closestBorderDist = nearestTileDistCapped(
        game,
        borderTiles,
        tile,
        borderSpacing,
      );
      w += Math.min(closestBorderDist, borderSpacing);

      // Prefer to be away from other structures of the same type
      const otherTiles: Set<TileRef> = new Set(otherUnits.map((u) => u.tile()));
      otherTiles.delete(tile);
      const d = nearestTileDist(game, otherTiles, tile);
      if (d !== Infinity) w += Math.min(d, structureSpacing);

      return w;
    };
  }

  /**
   * Value function for ports.
   * Prefers spacing from other ports.
   */
  private portValue(): (tile: TileRef) => number {
    const game = this.game;
    const otherUnits = this.player.units(UnitType.Port);

    return (tile) => {
      let w = 0;

      // Prefer to be as far as possible from other ports
      const otherTiles: Set<TileRef> = new Set(otherUnits.map((u) => u.tile()));
      otherTiles.delete(tile);
      const closestOtherDist = nearestTileDist(game, otherTiles, tile);
      w += closestOtherDist;

      return w;
    };
  }

  /**
   * Value function for factories.
   * Prefers high elevation, spacing from other factories, and distance from border.
   * Based on difficulty, scores connectivity by the number of distinct rail
   * clusters within train-station range, weighted by trade gold:
   * ally (1.0) > team/neutral (~0.71) > self (~0.29).
   * Embargoed and bot neighbors are excluded. Per cluster, the best reachable
   * trade relationship determines the weight.
   */
  private factoryValue(): (tile: TileRef) => number {
    const game = this.game;
    const player = this.player;
    const borderTiles = this.player.borderTiles();
    const otherUnits = player.units(UnitType.Factory);
    const { borderSpacing, structureSpacing } = this.spacingConstants();
    const stationRange = game.config().trainStationMaxRange();
    const stationRangeSquared = stationRange * stationRange;
    const { difficulty } = game.config().gameConfig();
    const useConnectionScore = this.shouldUseConnectivityScore(difficulty);

    const reachableStations = useConnectionScore
      ? this.getOrBuildReachableStations()
      : [];
    const minRangeSquared = game.config().trainStationMinRange() ** 2;

    // Cross-type spacing: prefer to be away from cities.
    const cityTiles: Set<TileRef> = new Set(
      player.units(UnitType.City).map((u) => u.tile()),
    );

    return (tile) => {
      let w = 0;

      // Prefer higher elevations
      w += game.magnitude(tile);

      // Prefer to be away from the border
      // Clamped at borderSpacing, so the ring search may stop there.
      const closestBorderDist = nearestTileDistCapped(
        game,
        borderTiles,
        tile,
        borderSpacing,
      );
      w += Math.min(closestBorderDist, borderSpacing);

      // Prefer to be away from other factories
      const otherTiles: Set<TileRef> = new Set(otherUnits.map((u) => u.tile()));
      otherTiles.delete(tile);
      const d = nearestTileDist(game, otherTiles, tile);
      if (d !== Infinity) w += Math.min(d, stationRange);

      // Prefer to be away from cities (cross-type spacing)
      const d2 = nearestTileDist(game, cityTiles, tile);
      if (d2 !== Infinity) w += Math.min(d2, structureSpacing);

      if (!useConnectionScore) {
        return w;
      }

      w +=
        this.computeConnectivityScore(
          tile,
          reachableStations,
          minRangeSquared,
          stationRangeSquared,
        ) * structureSpacing;

      return w;
    };
  }

  /**
   * Given the game difficulty, decide if we should use connectivity scoring
   * to determine the best placement for factories and cities.
   */
  private shouldUseConnectivityScore(difficulty: Difficulty): boolean {
    let randomChance: number;
    switch (difficulty) {
      case Difficulty.Easy:
        randomChance = 0;
        break;
      case Difficulty.Medium:
        randomChance = 60;
        break;
      case Difficulty.Hard:
        randomChance = 75;
        break;
      case Difficulty.Impossible:
        randomChance = 100;
        break;
      default:
        assertNever(difficulty);
    }

    return this.random.nextInt(0, 100) < randomChance;
  }

  private getOrBuildReachableStations(): ReachableStation[] {
    this.reachableStationsCache ??= this.buildReachableStations();
    return this.reachableStationsCache;
  }

  /**
   * Precomputes trade-weighted station entries for connectivity scoring.
   * Iterates all stations once (O(total_stations)) to build a unit→cluster map,
   * then collects own and non-embargoed non-bot neighbor structures with a
   * normalized weight derived from config.trainGold().
   */
  private buildReachableStations(): ReachableStation[] {
    const game = this.game;
    const player = this.player;

    // Build unit → cluster lookup in one O(total_stations) pass.
    const stationManager = game.railNetwork().stationManager();
    const unitToCluster = new Map<Unit, Cluster | null>();
    for (const station of stationManager.getAll()) {
      unitToCluster.set(station.unit, station.getCluster());
    }

    const maxTradeGold = Math.max(
      Number(game.config().trainGold("ally", 0, player)),
      1,
    );
    const result: ReachableStation[] = [];

    // Own structures — weighted by "self" trade gold.
    const selfWeight =
      Number(game.config().trainGold("self", 0, player)) / maxTradeGold;
    for (const unit of player.units(
      UnitType.City,
      UnitType.Port,
      UnitType.Factory,
    )) {
      if (unitToCluster.has(unit)) {
        result.push({
          tile: unit.tile(),
          cluster: unitToCluster.get(unit)!,
          weight: selfWeight,
        });
      }
    }

    // Neighbor structures — all non-embargoed non-bot neighbors.
    for (const neighbor of player.nearby()) {
      if (!neighbor.isPlayer()) continue;
      if (neighbor.type() === PlayerType.Bot) continue;
      if (!player.canTrade(neighbor)) continue;
      const relType = player.isOnSameTeam(neighbor)
        ? "team"
        : player.isAlliedWith(neighbor)
          ? "ally"
          : "other";
      const weight =
        Number(game.config().trainGold(relType, 0, player)) / maxTradeGold;
      for (const unit of neighbor.units(
        UnitType.City,
        UnitType.Port,
        UnitType.Factory,
      )) {
        if (unitToCluster.has(unit)) {
          result.push({
            tile: unit.tile(),
            cluster: unitToCluster.get(unit)!,
            weight,
          });
        }
      }
    }

    return result;
  }

  /**
   * Returns the summed cluster-deduplicated connectivity weight for a candidate
   * tile. Stations outside [minRangeSquared, stationRangeSquared] are ignored.
   * Per cluster the max weight of any station in range is taken; isolated
   * stations (no cluster) contribute their individual weights.
   */
  private computeConnectivityScore(
    tile: TileRef,
    reachableStations: ReachableStation[],
    minRangeSquared: number,
    stationRangeSquared: number,
  ): number {
    const clustersInRange = new Map<Cluster, number>();
    let isolatedWeight = 0;
    for (const { tile: stationTile, cluster, weight } of reachableStations) {
      const dist = this.game.euclideanDistSquared(tile, stationTile);
      if (dist < minRangeSquared || dist > stationRangeSquared) continue;
      if (cluster !== null) {
        clustersInRange.set(
          cluster,
          Math.max(clustersInRange.get(cluster) ?? 0, weight),
        );
      } else {
        isolatedWeight += weight;
      }
    }
    let score = isolatedWeight;
    for (const cw of clustersInRange.values()) score += cw;
    return score;
  }

  /**
   * Value function for cities.
   * Inherits interior placement criteria (elevation, border distance, spacing)
   * and adds cluster-connectivity scoring so cities prefer positions that extend
   * or bridge the existing rail network. Connectivity is difficulty-gated.
   */
  private cityValue(): (tile: TileRef) => number {
    const game = this.game;
    const player = this.player;
    const borderTiles = player.borderTiles();
    const otherUnits = player.units(UnitType.City);
    const { borderSpacing, structureSpacing } = this.spacingConstants();
    const stationRange = game.config().trainStationMaxRange();
    const stationRangeSquared = stationRange * stationRange;
    const { difficulty } = game.config().gameConfig();
    const useConnectionScore = this.shouldUseConnectivityScore(difficulty);

    const reachableStations = useConnectionScore
      ? this.getOrBuildReachableStations()
      : [];
    const minRangeSquared = game.config().trainStationMinRange() ** 2;

    // Cross-type spacing: prefer to be away from factories.
    const factoryTiles: Set<TileRef> = new Set(
      player.units(UnitType.Factory).map((u) => u.tile()),
    );

    return (tile) => {
      let w = 0;

      w += game.magnitude(tile);

      // Clamped at borderSpacing, so the ring search may stop there.
      const closestBorderDist = nearestTileDistCapped(
        game,
        borderTiles,
        tile,
        borderSpacing,
      );
      w += Math.min(closestBorderDist, borderSpacing);

      const otherTiles: Set<TileRef> = new Set(otherUnits.map((u) => u.tile()));
      otherTiles.delete(tile);
      const d = nearestTileDist(game, otherTiles, tile);
      if (d !== Infinity) w += Math.min(d, structureSpacing);

      // Prefer to be away from factories (cross-type spacing)
      const d2 = nearestTileDist(game, factoryTiles, tile);
      if (d2 !== Infinity) w += Math.min(d2, structureSpacing);

      if (!useConnectionScore) {
        return w;
      }

      w +=
        this.computeConnectivityScore(
          tile,
          reachableStations,
          minRangeSquared,
          stationRangeSquared,
        ) * structureSpacing;

      return w;
    };
  }

  /**
   * Value function for SAM launchers.
   * Prefers elevation, distance from border, spacing, and proximity to protectable structures.
   * On harder difficulties, weights by structure level and considers existing SAM coverage;
   * Hard & Impossible only count structures no SAM covers yet.
   */
  private samLauncherValue(coverLand: boolean): (tile: TileRef) => number {
    const game = this.game;
    const player = this.player;
    const borderTiles = player.borderTiles();
    const otherUnits = player.units(UnitType.SAMLauncher);
    const { borderSpacing, structureSpacing } = this.spacingConstants();

    const { difficulty } = game.config().gameConfig();
    const weightByLevel =
      difficulty === Difficulty.Hard || difficulty === Difficulty.Impossible;
    const coveredBySam = (tile: TileRef) =>
      otherUnits.some(
        (sam) =>
          game.euclideanDistSquared(tile, sam.tile()) <=
          game.config().samRange(sam.level()) ** 2,
      );

    const protectEntries: { tile: TileRef; weight: number }[] = [];
    for (const unit of player.units()) {
      switch (unit.type()) {
        case UnitType.City:
        case UnitType.Factory:
        case UnitType.MissileSilo:
        case UnitType.Port:
          if (weightByLevel && coveredBySam(unit.tile())) break;
          protectEntries.push({
            tile: unit.tile(),
            weight: weightByLevel ? unit.level() : 1,
          });
      }
    }
    const range = game.config().defaultSamRange();
    const rangeSquared = range * range;

    const useCoverageWeighting =
      difficulty !== Difficulty.Easy && this.random.nextInt(0, 100) < 25;

    // Pre-compute existing SAM coverage for each protectable structure
    let structureCoverage: Map<TileRef, number> | null = null;
    if (useCoverageWeighting) {
      structureCoverage = new Map<TileRef, number>();
      const existingSams = player.units(UnitType.SAMLauncher);
      for (const entry of protectEntries) {
        let coverageScore = 0;
        for (const sam of existingSams) {
          const samRange = game.config().samRange(sam.level());
          const dist = game.euclideanDistSquared(entry.tile, sam.tile());
          if (dist <= samRange * samRange) {
            coverageScore += sam.level();
          }
        }
        structureCoverage.set(entry.tile, coverageScore);
      }
    }

    return (tile) => {
      let w = 0;

      // Prefer higher elevations
      w += game.magnitude(tile);

      // Prefer to be away from the border
      const closestBorderDist = nearestTileDistCapped(
        game,
        borderTiles,
        tile,
        borderSpacing,
      );
      // Infinity here also means "farther than borderSpacing", which still
      // earns the clamped term; only an empty border set contributes nothing.
      if (borderTiles.size > 0) {
        w += Math.min(closestBorderDist, borderSpacing);
      }

      // Prefer to be away from other structures of the same type
      const otherTiles: Set<TileRef> = new Set(otherUnits.map((u) => u.tile()));
      otherTiles.delete(tile);
      const d = nearestTileDist(game, otherTiles, tile);
      if (d !== Infinity) w += Math.min(d, structureSpacing);

      if (coverLand && !coveredBySam(tile)) w += structureSpacing;

      // Prefer to be in range of other structures (skip on easy difficulty)
      if (difficulty !== Difficulty.Easy) {
        for (const entry of protectEntries) {
          const distanceSquared = game.euclideanDistSquared(tile, entry.tile);
          if (distanceSquared > rangeSquared) continue;
          if (useCoverageWeighting && structureCoverage !== null) {
            const coverage = structureCoverage.get(entry.tile) ?? 0;
            const coverageWeight = 1 / (1 + coverage);
            w += structureSpacing * entry.weight * coverageWeight;
          } else {
            w += structureSpacing * entry.weight;
          }
        }
      }

      return w;
    };
  }

  /** Shared spacing constants derived from atom bomb range. */
  private spacingConstants(): {
    borderSpacing: number;
    structureSpacing: number;
  } {
    const borderSpacing = this.game
      .config()
      .nukeMagnitudes(UnitType.AtomBomb).outer;
    return { borderSpacing, structureSpacing: borderSpacing * 2 };
  }
}
