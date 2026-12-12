import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import {
  Cell,
  ColoredTeams,
  Difficulty,
  Duos,
  EmojiMessage,
  GameMode,
  GameType,
  GameUpdates,
  HumansVsNations,
  MessageType,
  Nation,
  PlayerID,
  PlayerInfo,
  PlayerType,
  Quads,
  SpawnArea,
  Team,
  TeamGameSpawnAreas,
  TerrainType,
  TerraNullius,
  Tick,
  Trios,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  GameUpdate,
  GameUpdateType,
} from "@openfront/engine-api/game/GameUpdates";
import {
  ReadonlyTileSet,
  UnitPredicate,
} from "@openfront/engine-api/game/ReadViews";
import {
  AllPlayersStats,
  ClientID,
  GameID,
  Winner,
} from "@openfront/engine-api/Schemas";
import { ATTACK_INDEX_SENT } from "@openfront/engine-api/StatsSchemas";
import { renderNumber } from "@openfront/engine-lib/Format";
import { GameMapImpl } from "@openfront/engine-lib/game/GameMapImpl";
import {
  MotionPlanRecord,
  packMotionPlans,
} from "@openfront/engine-lib/game/MotionPlans";
import {
  assignTeams,
  resolveTeamsList,
} from "@openfront/engine-lib/game/TeamAssignment";
import { TerraNulliusImpl } from "@openfront/engine-lib/game/TerraNulliusImpl";
import { UnitGrid } from "@openfront/engine-lib/game/UnitGrid";
import {
  readVersioned,
  SnapshotError,
  snapshotType,
  VersionedSchema,
  zInt,
  zPlayerRef,
  zRef,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { simpleHash } from "@openfront/engine-lib/Util";
import { z } from "zod";
import { EngineConfig } from "../configuration/EngineConfig";
import {
  SharedWaterCache,
  SharedWaterCacheSnapshot,
} from "../execution/nation/SharedWaterCache";
import { NationExecution } from "../execution/NationExecution";
import { SpawnTimerExecution } from "../execution/SpawnTimerExecution";
import { TribeExecution } from "../execution/TribeExecution";
import { AbstractGraph } from "../pathfinding/algorithms/AbstractGraph";
import { WaterPathFinder } from "../pathfinding/PathFinder";
import { PathFinder } from "../pathfinding/types";
import {
  nationData,
  NationSchema,
  playerInfoData,
  PlayerInfoSchema,
  UnitTypeSchema,
} from "../snapshot/CommonSchemas";
import type {
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";
import { AllianceImpl } from "./AllianceImpl";
import { AllianceRequestImpl } from "./AllianceRequestImpl";
import { BorderTracker } from "./BorderTracker";
import {
  Alliance,
  AllianceRequest,
  EngineUnitInfo,
  Execution,
  Game,
  MutableAlliance,
  Player,
  PlayerIdentity,
  Unit,
} from "./Game";
import { PlayerImpl } from "./PlayerImpl";
import { RailNetwork } from "./RailNetwork";
import {
  createRailNetwork,
  RailNetworkImpl,
  RailNetworkSnapshot,
} from "./RailNetworkImpl";
import { Railroad } from "./Railroad";
import { Stats } from "./Stats";
import { StatsImpl, StatsSnapshot } from "./StatsImpl";
import { WaterManager, WaterManagerSnapshot } from "./WaterManager";

export function createGame(
  humans: PlayerInfo[],
  nations: Nation[],
  gameMap: GameMap,
  miniGameMap: GameMap,
  config: EngineConfig,
  teamGameSpawnAreas?: TeamGameSpawnAreas,
): Game {
  const stats = new StatsImpl();
  return new GameImpl(
    humans,
    nations,
    gameMap,
    miniGameMap,
    config,
    stats,
    teamGameSpawnAreas,
  );
}

export type CellString = string;

export class GameImpl implements Game {
  private _ticks = 0;
  private startTick: number | null = null;

  private unInitExecs: Execution[] = [];

  _players: Map<PlayerID, PlayerImpl> = new Map<PlayerID, PlayerImpl>();
  _playersBySmallID: Player[] = [];

  private execs: Execution[] = [];
  private _width: number;
  private _height: number;
  _terraNullius: TerraNulliusImpl;

  allianceRequests: AllianceRequestImpl[] = [];

  private nextPlayerID = 1;
  private _nextUnitID = 1;

  private updates: GameUpdates = createGameUpdatesMap();
  private tileUpdatePairs: number[] = [];
  private viewResyncQueued = false;
  /** [smallID, tilesOwned, gold, troops] quads — see PlayerImpl.toUpdate. */
  private playerStatsQuads: number[] = [];
  /** [smallID, direction, index, troops] quads — see packAttackTroopDeltas. */
  private attackTroopsQuads: number[] = [];
  private motionPlanRecords: MotionPlanRecord[] = [];
  private planDrivenUnitIds = new Set<number>();
  private unitGrid: UnitGrid<Unit>;
  private _unitMap = new Map<number, Unit>();

  private playerTeams: Team[] = [];
  private botTeam: Team = ColoredTeams.Bot;
  private _railNetwork: RailNetwork = createRailNetwork(this);

  // Used to assign unique IDs to each new alliance
  private nextAllianceID: number = 0;

  private _mirvsLaunched = 0;
  /**
   * Long-term alliance fatigue: per player pair (allianceTradeKey), allied
   * time from alliances that have ended (capped at the fatigue maximum) and
   * the tick the last one ended. Never reset, so re-allying resumes the
   * fatigue where it left off.
   */
  private allianceTradeHistory = new Map<
    number,
    { alliedTicks: number; lastEndedTick: Tick }
  >();
  private shipStaggers = { tradeShip: 0, transportShip: 0 };
  private _nationMirvTargets = new Map<PlayerID, Tick>();

  private _isPaused: boolean = false;
  private _winner: Player | Team | null = null;
  private _waterManager: WaterManager;
  private _sharedWaterCache: SharedWaterCache;
  private _teamGameSpawnAreas: TeamGameSpawnAreas | undefined;
  /** Tiles from nuke blast radii this tick, drained by the renderer. */
  private _nukeImpactQueue: TileRef[] = [];
  private _borderTracker: BorderTracker;

  constructor(
    private _humans: PlayerInfo[],
    private _nations: Nation[],
    private _map: GameMap,
    private miniGameMap: GameMap,
    private _config: EngineConfig,
    private _stats: Stats,
    teamGameSpawnAreas?: TeamGameSpawnAreas,
    // Restoring a snapshot: skip team and player setup, the snapshot
    // supplies both (see restoreState).
    restoring: boolean = false,
  ) {
    const constructorStart = performance.now();

    this._teamGameSpawnAreas = teamGameSpawnAreas;
    this._terraNullius = new TerraNulliusImpl();
    this._width = _map.width();
    this._height = _map.height();
    this.unitGrid = new UnitGrid<Unit>(this._map);
    this._waterManager = new WaterManager(
      this._map,
      this.miniGameMap,
      _config.disableNavMesh(),
    );
    this._sharedWaterCache = new SharedWaterCache(this);
    const map = this._map;
    if (!(map instanceof GameMapImpl)) {
      // mapFileLandTiles() only exists on GameMapImpl.
      throw new Error("the border tracker needs a GameMapImpl");
    }
    this._borderTracker = new BorderTracker(
      map,
      () => this._playersBySmallID,
      map.mapFileLandTiles(),
    );

    if (!restoring) {
      if (_config.gameConfig().gameMode === GameMode.Team) {
        this.populateTeams();
      }
      this.addPlayers();
    }

    console.log(
      `[GameImpl] Constructor total: ${(performance.now() - constructorStart).toFixed(0)}ms`,
    );
  }

  private populateTeams() {
    const totalPlayers = this._humans.length + this._nations.length;
    this.playerTeams = resolveTeamsList(
      this._config.playerTeams(),
      totalPlayers,
    );
  }

  private addPlayers() {
    if (this.config().gameConfig().gameMode === GameMode.FFA) {
      this._humans.forEach((p) => this.addPlayer(p));
      this._nations.forEach((n) => this.addPlayer(n.playerInfo));
      return;
    }

    if (this._config.playerTeams() === HumansVsNations) {
      this._humans.forEach((p) => this.addPlayer(p, ColoredTeams.Humans));
      this._nations.forEach((n) =>
        this.addPlayer(n.playerInfo, ColoredTeams.Nations),
      );
      return;
    }

    // Team mode
    const allPlayers = [
      ...this._humans,
      ...this._nations.map((n) => n.playerInfo),
    ];
    const pt = this._config.playerTeams();
    const isDuosTriosQuads = pt === Duos || pt === Trios || pt === Quads;
    const playerToTeam = assignTeams(
      allPlayers,
      this.playerTeams,
      isDuosTriosQuads,
    );
    for (const [playerInfo, team] of playerToTeam.entries()) {
      if (team === "kicked") {
        console.warn(`Player ${playerInfo.name} was kicked from team`);
        continue;
      }
      this.addPlayer(playerInfo, team);
    }
  }

  isOnEdgeOfMap(ref: TileRef): boolean {
    return this._map.isOnEdgeOfMap(ref);
  }

  owner(ref: TileRef): Player | TerraNullius {
    return this.playerBySmallID(this.ownerID(ref));
  }

  playerBySmallID(id: number): Player | TerraNullius {
    if (id === 0) {
      return this.terraNullius();
    }
    return this._playersBySmallID[id - 1];
  }
  map(): GameMap {
    return this._map;
  }
  miniMap(): GameMap {
    return this.miniGameMap;
  }

  addUpdate(update: GameUpdate) {
    (this.updates[update.type] as GameUpdate[]).push(update);
  }

  nextUnitID(): number {
    const old = this._nextUnitID;
    this._nextUnitID++;
    return old;
  }

  setFallout(tile: TileRef, value: boolean) {
    if (value && this.hasOwner(tile)) {
      throw Error(`cannot set fallout, tile ${tile} has owner`);
    }
    if (this._map.hasFallout(tile)) {
      return;
    }
    this._territoryVersion++;
    this._map.setFallout(tile, value);
    this.recordTileUpdate(tile);
  }

  setWater(tile: TileRef): void {
    if (!this.isLand(tile)) return;
    if (this.hasOwner(tile)) {
      throw Error(`cannot set water, tile ${tile} has owner`);
    }
    // Clear fallout if present (water tiles shouldn't have fallout)
    if (this._map.hasFallout(tile)) {
      this._map.setFallout(tile, false);
    }
    this._territoryVersion++;
    // Rail paths route around water, so a rail plan must be redone too.
    this._structureVersion++;
    this._map.setWater(tile);
    this.recordTileUpdate(tile);
  }

  setTerrain(tiles: readonly TileRef[], terrain: readonly number[]): void {
    this.recordTerrainChanges(this._waterManager.editTerrain(tiles, terrain));
  }

  endTerrainEdit(): void {
    this.recordTerrainChanges(this._waterManager.endTerrainEdit());
  }

  downscaleMiniMap(): GameMap {
    return this._waterManager.downscaleMiniMap();
  }

  rebuildWaterGraph(): void {
    this._waterManager.rebuildWaterGraph();
  }

  private recordTerrainChanges(tiles: TileRef[]): void {
    for (const tile of tiles) this.recordTileUpdate(tile);
    if (tiles.length === 0) return;
    this._territoryVersion++;
    // Rail paths route around water, so a rail plan must be redone too.
    this._structureVersion++;
  }

  queueWaterConversion(tile: TileRef): void {
    if (!this.isLand(tile)) return;
    if (this.hasOwner(tile)) {
      throw Error(`cannot queue water conversion, tile ${tile} has owner`);
    }
    if (!this._config.waterNukes()) {
      this.setFallout(tile, true);
      return;
    }
    this._waterManager.queueTile(tile);
  }

  queueNukeImpact(tile: TileRef): void {
    this._nukeImpactQueue.push(tile);
  }

  drainNukeImpacts(): TileRef[] {
    const tiles = this._nukeImpactQueue;
    this._nukeImpactQueue = [];
    return tiles;
  }

  unit(id: number): Unit | undefined {
    return this._unitMap.get(id);
  }

  units(): Unit[];
  units(types: readonly UnitType[]): Unit[];
  units(type: UnitType, type2?: UnitType, type3?: UnitType): Unit[];
  units(
    first?: UnitType | readonly UnitType[],
    second?: UnitType,
    third?: UnitType,
  ): Unit[] {
    // Built as a single flat array per call; per-player intermediate arrays
    // would churn the heap (player.units() with no args is allocation-free).
    const out: Unit[] = [];
    if (Array.isArray(first) && (first as readonly UnitType[]).length > 0) {
      const ts = new Set(first as readonly UnitType[]);
      for (const p of this._players.values()) {
        for (const u of p.units()) {
          if (ts.has(u.type())) out.push(u);
        }
      }
      return out;
    }
    if (first === undefined || Array.isArray(first)) {
      for (const p of this._players.values()) {
        for (const u of p.units()) {
          out.push(u);
        }
      }
      return out;
    }
    if (second === undefined) {
      const type = first as UnitType;
      // Single-type query: every nation asks for e.g. all transport ships on
      // every tick, and walking every player's unit list each time was ~3 %
      // of a headless game. The memo is exact — it is invalidated by any
      // unit list change — and callers get their own copy.
      const memo = this.unitsByTypeMemo.get(type);
      if (memo !== undefined && memo.version === this._unitsVersion) {
        return memo.units.slice();
      }
      for (const p of this._players.values()) {
        for (const u of p.units()) {
          if (u.type() === type) out.push(u);
        }
      }
      this.unitsByTypeMemo.set(type, {
        version: this._unitsVersion,
        units: out,
      });
      return out.slice();
    }
    for (const p of this._players.values()) {
      for (const u of p.units()) {
        const t = u.type();
        if (t === first || t === second || t === third) {
          out.push(u);
        }
      }
    }
    return out;
  }

  // Level-weighted count of one unit type across every player. Every port asked
  // for the trade-ship count every tick, and the walk over every player's unit
  // list was ~3.5 % of a long headless game. Memoised on the units version, which
  // moves on any unit list change and on every level-up (UnitImpl.increaseLevel).
  private readonly unitCountMemo = new Map<
    UnitType,
    { version: number; count: number }
  >();
  unitCount(type: UnitType): number {
    const memo = this.unitCountMemo.get(type);
    if (memo !== undefined && memo.version === this._unitsVersion) {
      return memo.count;
    }
    let total = 0;
    for (const player of this._players.values()) {
      total += player.unitCount(type);
    }
    this.unitCountMemo.set(type, { version: this._unitsVersion, count: total });
    return total;
  }

  unitInfo(type: UnitType): EngineUnitInfo {
    return this.config().unitInfo(type);
  }

  nations(): Nation[] {
    return this._nations;
  }

  createAllianceRequest(
    requestor: Player,
    recipient: Player,
  ): AllianceRequest | null {
    if (requestor.isAlliedWith(recipient)) {
      console.log("cannot request alliance, already allied");
      return null;
    }
    if (
      recipient
        .incomingAllianceRequests()
        .find((ar) => ar.requestor() === requestor) !== undefined
    ) {
      console.log(`duplicate alliance request from ${requestor.name()}`);
      return null;
    }
    const correspondingReq = requestor
      .incomingAllianceRequests()
      .find((ar) => ar.requestor() === recipient);
    if (correspondingReq !== undefined) {
      console.log(`got corresponding alliance requests, accepting`);
      correspondingReq.accept();
      return null;
    }
    const ar = new AllianceRequestImpl(requestor, recipient, this._ticks, this);
    this.allianceRequests.push(ar);
    this.addUpdate(ar.toUpdate());
    return ar;
  }

  acceptAllianceRequest(request: AllianceRequestImpl) {
    this.allianceRequests = this.allianceRequests.filter(
      (ar) => ar !== request,
    );

    const requestor = request.requestor();
    const recipient = request.recipient();

    const existing = requestor.allianceWith(recipient);
    if (existing) {
      throw new Error(
        `cannot accept alliance request, already allied with ${recipient.name()}`,
      );
    }

    this.createAlliance(requestor, recipient);
    (request.requestor() as PlayerImpl).pastOutgoingAllianceRequests.push(
      request,
    );

    // Lift the embargoes attacks created; manual ones stay. Here rather than in
    // AllianceRequestExecution so alliances nations and tribes accept lift them too.
    if (requestor.hasEmbargoAgainst(recipient))
      requestor.endTemporaryEmbargo(recipient);
    if (recipient.hasEmbargoAgainst(requestor))
      recipient.endTemporaryEmbargo(requestor);

    this.addUpdate({
      type: GameUpdateType.AllianceRequestReply,
      request: request.toUpdate(),
      accepted: true,
    });
  }

  createAlliance(requestor: Player, recipient: Player): MutableAlliance {
    if (requestor === recipient || requestor.isAlliedWith(recipient)) {
      throw new Error(
        `cannot ally ${requestor.name()} with ${recipient.name()}`,
      );
    }
    const alliance = new AllianceImpl(
      this,
      requestor as PlayerImpl,
      recipient as PlayerImpl,
      this._ticks,
      this.nextAllianceID++,
    );
    (requestor as PlayerImpl)._alliances.push(alliance);
    (recipient as PlayerImpl)._alliances.push(alliance);
    this.stats().allianceFormed(requestor);
    this.stats().allianceFormed(recipient);
    return alliance;
  }

  /**
   * Scenario editor: takes back an alliance createAlliance made, with no
   * update or stat, as if it had never been made. Like removeNation, it
   * leaves no alliance trade history.
   */
  removeAlliance(alliance: Alliance): void {
    this.detachAlliance(alliance);
  }

  rejectAllianceRequest(request: AllianceRequestImpl) {
    this.allianceRequests = this.allianceRequests.filter(
      (ar) => ar !== request,
    );
    (request.requestor() as PlayerImpl).pastOutgoingAllianceRequests.push(
      request,
    );
    this.addUpdate({
      type: GameUpdateType.AllianceRequestReply,
      request: request.toUpdate(),
      accepted: false,
    });
  }

  hasPlayer(id: PlayerID): boolean {
    return this._players.has(id);
  }
  config(): EngineConfig {
    return this._config;
  }

  isPaused(): boolean {
    return this._isPaused;
  }

  setPaused(paused: boolean): void {
    this._isPaused = paused;
    this.addUpdate({ type: GameUpdateType.GamePaused, paused });
  }

  inSpawnPhase(): boolean {
    return this.startTick === null;
  }

  endSpawnPhase(): void {
    if (this.startTick !== null) {
      return;
    }
    this.startTick = this._ticks;
    this.addUpdate({
      type: GameUpdateType.SpawnPhaseEnd,
      startTick: this.startTick,
    });
  }

  /**
   * Queues, with the next tick's updates, what a view with no history needs
   * to show this game as it stands: a host showing a game restored from a
   * snapshot never saw the updates that built it. Players need nothing here,
   * since a restored player's first update is a full one.
   */
  queueViewResync(): void {
    this.viewResyncQueued = true;
  }

  private addViewResync(): void {
    const map = this._map as GameMapImpl;
    const numTiles = map.width() * map.height();
    for (let tile = 0; tile < numTiles; tile++) {
      if (map.tileState(tile) !== 0 || map.isTerrainEdited(tile)) {
        this.recordTileUpdate(tile);
      }
    }
    // The view never got the motion plans of moves already under way, so
    // those units report each step instead, as unplanned units do.
    this.planDrivenUnitIds.clear();
    for (const unit of this._unitMap.values()) {
      this.addUpdate(unit.toUpdate());
    }
    const railroads = new Set<Railroad>();
    for (const station of this._railNetwork.stationManager().getAll()) {
      for (const railroad of station.getRailroads()) railroads.add(railroad);
    }
    for (const railroad of railroads) {
      this.addUpdate({
        type: GameUpdateType.RailroadConstructionEvent,
        id: railroad.id,
        tiles: railroad.tiles,
      });
    }
    if (this.startTick !== null) {
      this.addUpdate({
        type: GameUpdateType.SpawnPhaseEnd,
        startTick: this.startTick,
      });
    }
  }

  ticks(): number {
    return this._ticks;
  }

  executeNextTick(): GameUpdates {
    this.updates = createGameUpdatesMap();
    this.tileUpdatePairs.length = 0;
    if (this.viewResyncQueued) {
      this.viewResyncQueued = false;
      this.addViewResync();
    }
    this.execs.forEach((e) => {
      if (
        (!this.inSpawnPhase() || e.activeDuringSpawnPhase()) &&
        e.isActive()
      ) {
        e.tick(this._ticks);
      }
    });
    if (this.unInitExecs.length > 0) {
      const inited: Execution[] = [];
      const unInited: Execution[] = [];
      for (const e of this.unInitExecs) {
        if (!this.inSpawnPhase() || e.activeDuringSpawnPhase()) {
          e.init(this, this._ticks);
          inited.push(e);
        } else {
          unInited.push(e);
        }
      }
      this.execs.push(...inited);
      this.unInitExecs = unInited;
    }

    this.removeInactiveExecutions();

    for (const player of this._playersBySmallID) {
      // Sampled before toUpdate so the reading is of the tick that just ran.
      // Dead and unspawned players are skipped: an eliminated player's fall
      // to zero tiles would otherwise register as a total collapse.
      if (player.isAlive() && player.hasSpawned()) {
        this.stats().recordTickSample(
          player,
          player.numTilesOwned(),
          player.troops(),
          player.alliances().length,
        );
      }
      const update = player.toUpdate(
        this.playerStatsQuads,
        this.attackTroopsQuads,
      );
      if (update !== null) this.addUpdate(update);
    }
    if (this.ticks() % 10 === 0) {
      this.addUpdate({
        type: GameUpdateType.Hash,
        tick: this.ticks(),
        hash: this.hash(),
      });
    }
    // Flush pending water conversions + throttled graph rebuild
    const waterChangedTiles = this._waterManager.tick(this._ticks);
    for (const tile of waterChangedTiles) {
      this.recordTileUpdate(tile);
    }
    // Queued conversions write the map directly, bypassing setWater.
    if (waterChangedTiles.length > 0) this._structureVersion++;
    this._ticks++;
    return this.updates;
  }

  /**
   * Hands over the updates made since the game started, without running a
   * tick: what the scenario editor's commands changed, in an engine that
   * never ticks. Players get their updates as at the end of a tick. (After a
   * tick, the updates still hold that tick's, already handed over.)
   */
  drainPendingUpdates(): GameUpdates {
    for (const player of this._playersBySmallID) {
      const update = player.toUpdate(
        this.playerStatsQuads,
        this.attackTroopsQuads,
      );
      if (update !== null) this.addUpdate(update);
    }
    const updates = this.updates;
    this.updates = createGameUpdatesMap();
    return updates;
  }

  private recordTileUpdate(tile: TileRef): void {
    // Low 16 bits: tile state, bits 16-23: terrain byte
    this.tileUpdatePairs.push(
      tile,
      (this._map.tileState(tile) & 0xffff) |
        (this._map.terrainByte(tile) << 16),
    );
  }

  drainPackedTileUpdates(): Uint32Array {
    const pairs = this.tileUpdatePairs;
    const packed = new Uint32Array(pairs.length);
    for (let i = 0; i < pairs.length; i++) {
      packed[i] = pairs[i];
    }
    pairs.length = 0;
    return packed;
  }

  drainPackedPlayerUpdates(): Float64Array | null {
    const quads = this.playerStatsQuads;
    if (quads.length === 0) return null;
    const packed = Float64Array.from(quads);
    quads.length = 0;
    return packed;
  }

  drainPackedAttackUpdates(): Float64Array | null {
    const quads = this.attackTroopsQuads;
    if (quads.length === 0) return null;
    const packed = Float64Array.from(quads);
    quads.length = 0;
    return packed;
  }

  recordMotionPlan(record: MotionPlanRecord): void {
    switch (record.kind) {
      case "grid":
        this.planDrivenUnitIds.add(record.unitId);
        break;
      case "train":
        this.planDrivenUnitIds.add(record.engineUnitId);
        for (const unitId of record.carUnitIds) {
          this.planDrivenUnitIds.add(unitId);
        }
        break;
    }
    this.motionPlanRecords.push(record);
  }

  private isUnitPlanDriven(unitId: number): boolean {
    return this.planDrivenUnitIds.has(unitId);
  }

  maybeAddUnitUpdate(unit: Unit): void {
    if (!this.isUnitPlanDriven(unit.id())) {
      this.addUpdate(unit.toUpdate());
    }
  }

  onUnitMoved(unit: Unit): void {
    this.updateUnitTile(unit);
    this.maybeAddUnitUpdate(unit);
  }

  drainPackedMotionPlans(): Uint32Array | null {
    const records = this.motionPlanRecords;
    if (records.length === 0) {
      return null;
    }
    const packed = packMotionPlans(records);
    records.length = 0;
    return packed;
  }

  private hash(): number {
    let hash = 1;
    this._players.forEach((p) => {
      hash += p.hash();
    });
    // Rails are not units, so without this a divergence in which rails got
    // built would only show up through the trains that later run on them.
    hash += this._railNetwork.hash();
    return hash;
  }

  terraNullius(): TerraNullius {
    return this._terraNullius;
  }

  removeInactiveExecutions(): void {
    // Compact in place to avoid reallocating the (large) executions array
    // every tick.
    const execs = this.execs;
    const inSpawnPhase = this.inSpawnPhase();
    let w = 0;
    for (let i = 0; i < execs.length; i++) {
      const exec = execs[i];
      const keep = inSpawnPhase
        ? !exec.activeDuringSpawnPhase() || exec.isActive()
        : exec.isActive();
      if (keep) {
        execs[w++] = exec;
      }
    }
    execs.length = w;
  }

  players(): Player[] {
    return this._playersBySmallID.filter((p) => p.isAlive());
  }

  majorFactionCount(): number {
    return this._borderTracker.majorFactionCount();
  }

  /** Not snapshotted: it rebuilds from the players' tiles when stale. */
  borderTracker(): BorderTracker {
    return this._borderTracker;
  }

  allPlayers(): Player[] {
    return this._playersBySmallID.slice();
  }

  executions(): Execution[] {
    return [...this.execs, ...this.unInitExecs];
  }

  addExecution(...exec: Execution[]) {
    this.unInitExecs.push(...exec);
  }

  removeExecution(exec: Execution) {
    this.execs = this.execs.filter((execution) => execution !== exec);
    this.unInitExecs = this.unInitExecs.filter(
      (execution) => execution !== exec,
    );
  }

  takeoverPlayer(
    player: Player | PlayerID,
    localClientID: ClientID,
    identity?: PlayerIdentity,
  ): void {
    const target = typeof player === "string" ? this.player(player) : player;

    const oldClientID = target.clientID();
    if (oldClientID !== null) {
      this._stats.migrateClientID(oldClientID, localClientID);
    }

    // Remove any NationExecution or TribeExecution controlling this player
    for (const exec of this.executions()) {
      if (
        (exec instanceof NationExecution || exec instanceof TribeExecution) &&
        exec.playerID() === target.id()
      ) {
        this.removeExecution(exec);
      }
    }

    // Update chosen player to be the local human. With an identity, others
    // see the human's name; the player keeps its id, team and flag.
    const chosenInfo = target.info();
    const who = identity ?? chosenInfo;
    const updatedChosenInfo = new PlayerInfo(
      who.name,
      PlayerType.Human,
      localClientID,
      chosenInfo.id,
      who.isLobbyCreator,
      who.clanTag,
      who.friends,
      chosenInfo.teamIndex,
      chosenInfo.nationFlag,
    );
    target.setPlayerInfo(updatedChosenInfo);
    target.markDisconnected(false);

    this._humans = this._humans.filter((h) => h.id !== target.id());
    this._humans.push(updatedChosenInfo);
    this._nations = this._nations.filter(
      (n) => n.playerInfo.id !== target.id(),
    );
  }

  clearHumanPlayer(player: Player | PlayerID): void {
    const target = typeof player === "string" ? this.player(player) : player;
    const pInfo = target.info();
    const updatedBotInfo = new PlayerInfo(
      pInfo.name,
      PlayerType.Nation,
      null,
      pInfo.id,
      false,
      pInfo.clanTag,
      pInfo.friends,
      pInfo.teamIndex,
      pInfo.nationFlag,
    );
    target.setPlayerInfo(updatedBotInfo);
    target.markDisconnected(false);

    this._humans = this._humans.filter((h) => h.id !== target.id());
  }

  clearOtherHumans(keptPlayer: Player | PlayerID): void {
    const target =
      typeof keptPlayer === "string" ? this.player(keptPlayer) : keptPlayer;
    this._humans = this._humans.filter((h) => h.id === target.id());
  }

  convertHumanToNation(player: Player | PlayerID, gameID: GameID): Execution {
    const target = typeof player === "string" ? this.player(player) : player;
    this.clearHumanPlayer(target);

    this._nations = this._nations.filter(
      (n) => n.playerInfo.id !== target.id(),
    );
    const spawnTile = target.spawnTile();
    const spawnCell =
      spawnTile !== undefined ? this.cell(spawnTile) : undefined;
    const nation = new Nation(spawnCell, target.info());
    this._nations.push(nation);

    const nationExec = new NationExecution(gameID, nation);
    this.addExecution(nationExec);
    return nationExec;
  }

  applySingleplayerConfig(difficulty?: Difficulty): void {
    this.config().setGameType(GameType.Singleplayer);
    if (difficulty !== undefined) {
      this.config().setDifficulty(difficulty);
    }
    for (const exec of this.executions()) {
      if (exec instanceof SpawnTimerExecution) {
        this.removeExecution(exec);
      } else if (
        difficulty !== undefined &&
        exec instanceof NationExecution &&
        exec.isActive() &&
        exec.isInitialized()
      ) {
        exec.refreshDifficulty();
      }
    }
  }

  playerView(id: PlayerID): Player {
    return this.player(id);
  }

  /**
   * A scenario bundle's players must all be ones the API screened, so an
   * execution that adds players is one a restored snapshot can bring a new
   * name in by: readSnapshotHeader lists their players (executionPlayerIDs)
   * for the client's checkSnapshotNations. tests/core/snapshot/PlayerAdders
   * fails when another execution starts calling this.
   */
  addPlayer(playerInfo: PlayerInfo, team: Team | null = null): Player {
    const player = new PlayerImpl(
      this,
      this.nextPlayerID,
      playerInfo,
      this.config().startManpower(playerInfo),
      team ?? this.maybeAssignTeam(playerInfo),
    );
    this._playersBySmallID.push(player);
    this._borderTracker.registerPlayer(player);
    this.nextPlayerID++;
    this._players.set(playerInfo.id, player);
    return player;
  }

  /**
   * A nation with no spawn cell, which gets its land some other way: the
   * scenario editor's set_owner, or Crowd Control's rebels.
   */
  addNation(info: PlayerInfo, team: Team | null = null): Player {
    const player = this.addPlayer(info, team);
    this._nations.push(new Nation(undefined, info));
    return player;
  }

  /**
   * Scenario editor: deletes the nation's structures, warships and
   * alliances, frees its land and forgets its id. Its small id stays
   * taken, so what is left is a dead player that no longer appears under
   * its id or among the nations.
   */
  removeNation(nation: Player): void {
    for (const alliance of nation.alliances()) this.detachAlliance(alliance);
    // restoreNation brings it back as a new nation, with no alliance past.
    const id = nation.smallID();
    for (const key of [...this.allianceTradeHistory.keys()]) {
      if (key >> 12 === id || (key & 0xfff) === id) {
        this.allianceTradeHistory.delete(key);
      }
    }
    for (const unit of [...nation.units()]) unit.delete(false);
    for (const tile of [...nation.tiles()]) this.relinquish(tile);
    this._players.delete(nation.id());
    this._nations = this._nations.filter(
      (n) => n.playerInfo.id !== nation.id(),
    );
  }

  /**
   * Scenario editor: brings back a nation removeNation removed, under its
   * id and small id, as a new nation would start.
   */
  restoreNation(info: PlayerInfo): void {
    const nation = this._playersBySmallID.find((p) => p.id() === info.id);
    if (!(nation instanceof PlayerImpl) || this._players.has(info.id)) {
      throw new Error(`no removed nation ${info.id}`);
    }
    nation.setPlayerInfo(info);
    nation.setTroops(this.config().startManpower(info));
    nation.setGold(this.config().startingGold(info));
    nation.setPlayable(false);
    this._players.set(info.id, nation);
    this._nations.push(new Nation(undefined, info));
  }

  /** Scenario editor: renames a nation or changes its flag. */
  setNationInfo(nation: Player, info: PlayerInfo): void {
    nation.setPlayerInfo(info);
    // The nation and its player share one PlayerInfo, as in a new game.
    this._nations = this._nations.map((n) =>
      n.playerInfo.id === info.id ? new Nation(n.spawnCell, info) : n,
    );
  }

  private maybeAssignTeam(player: PlayerInfo): Team | null {
    if (this._config.gameConfig().gameMode !== GameMode.Team) {
      return null;
    }
    if (player.playerType === PlayerType.Bot) {
      return this.botTeam;
    }
    const rand = simpleHash(player.id);
    return this.playerTeams[rand % this.playerTeams.length];
  }

  player(id: PlayerID): Player {
    const player = this._players.get(id);
    if (player === undefined) {
      throw new Error(`Player with id ${id} not found`);
    }
    return player;
  }

  playerByClientID(id: ClientID): Player | null {
    for (const [, player] of this._players) {
      if (player.clientID() === id) {
        return player;
      }
    }
    return null;
  }

  isOnMap(cell: Cell): boolean {
    return (
      cell.x >= 0 &&
      cell.x < this._width &&
      cell.y >= 0 &&
      cell.y < this._height
    );
  }

  neighborsWithDiag(tile: TileRef): TileRef[] {
    const x = this.x(tile);
    const y = this.y(tile);
    const ns: TileRef[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) continue; // Skip the center tile
        const newX = x + dx;
        const newY = y + dy;
        if (
          newX >= 0 &&
          newX < this._width &&
          newY >= 0 &&
          newY < this._height
        ) {
          ns.push(this._map.ref(newX, newY));
        }
      }
    }
    return ns;
  }

  // Zero-allocation neighbor iteration for performance-critical code
  forEachNeighborWithDiag(
    tile: TileRef,
    callback: (neighbor: TileRef) => void,
  ): void {
    this._map.forEachNeighborWithDiag(tile, callback);
  }

  conquer(owner: PlayerImpl, tile: TileRef): void {
    if (!this.isLand(tile)) {
      throw Error(`cannot conquer water`);
    }
    if (this.isImpassable(tile)) {
      throw Error(`cannot conquer impassable terrain`);
    }
    const previousOwner = this.owner(tile) as TerraNullius | PlayerImpl;
    if (previousOwner.isPlayer()) {
      previousOwner._lastTileChange = this._ticks;
      previousOwner._tileChangeVersion++;
      previousOwner._tiles.delete(tile);
      previousOwner._borderTiles.delete(tile);
    }
    this._territoryVersion++;
    this._map.setOwnerID(tile, owner.smallID());
    this._borderTracker.onOwnerChange(
      tile,
      previousOwner.isPlayer() ? previousOwner.smallID() : 0,
      owner.smallID(),
    );
    owner._tiles.add(tile);
    owner._lastTileChange = this._ticks;
    owner._tileChangeVersion++;
    this.updateBorders(tile);
    this._map.setFallout(tile, false);
    this.recordTileUpdate(tile);
  }

  relinquish(tile: TileRef) {
    if (!this.hasOwner(tile)) {
      throw new Error(`Cannot relinquish tile because it is unowned`);
    }
    if (this.isWater(tile)) {
      throw new Error("Cannot relinquish water");
    }

    const previousOwner = this.owner(tile) as PlayerImpl;
    previousOwner._lastTileChange = this._ticks;
    previousOwner._tileChangeVersion++;
    previousOwner._tiles.delete(tile);
    previousOwner._borderTiles.delete(tile);

    this._territoryVersion++;
    this._map.setOwnerID(tile, 0);
    this._borderTracker.onOwnerChange(tile, previousOwner.smallID(), 0);
    this.updateBorders(tile);
    this.recordTileUpdate(tile);
  }

  // Reusable neighbor buffer to avoid closures/allocation in updateBorders.
  private borderNbuf: TileRef[] = [0, 0, 0, 0];

  private updateBorders(tile: TileRef) {
    this.updateBorderStatus(tile);
    const numNeighbors = this._map.neighbors4(tile, this.borderNbuf);
    for (let i = 0; i < numNeighbors; i++) {
      this.updateBorderStatus(this.borderNbuf[i]);
    }
  }

  private updateBorderStatus(t: TileRef): void {
    if (!this._map.hasOwner(t)) {
      return;
    }
    const owner = this.owner(t) as PlayerImpl;
    if (this._map.isBorder(t)) {
      owner._borderTiles.add(t);
    } else {
      owner._borderTiles.delete(t);
    }
  }

  target(targeter: Player, target: Player) {
    this.addUpdate({
      type: GameUpdateType.TargetPlayer,
      playerID: targeter.smallID(),
      targetID: target.smallID(),
    });
  }

  public breakAlliance(breaker: Player, alliance: MutableAlliance) {
    let other: Player;
    if (alliance.requestor() === breaker) {
      other = alliance.recipient();
    } else {
      other = alliance.requestor();
    }
    if (!breaker.isAlliedWith(other)) {
      throw new Error(
        `${breaker} not allied with ${other}, cannot break alliance`,
      );
    }
    const duration = this._ticks - alliance.createdAt();
    if (!other.isTraitor() && !other.isDisconnected()) {
      breaker.markTraitor();
      // Only a real betrayal counts as being betrayed. Gated on the same
      // condition as markTraitor so that a teammate dropping their connection
      // is not recorded as having stabbed anyone in the back.
      this.stats().allianceEnded(other, duration, "brokenByOther");
    } else {
      this.stats().allianceEnded(other, duration, null);
    }
    // The breaker's side is already counted by betray(); this call is only
    // here so their longest-held maximum still sees this alliance.
    this.stats().allianceEnded(breaker, duration, null);

    this.recordAllianceEnd(alliance);
    this.detachAlliance(alliance);

    this.addUpdate({
      type: GameUpdateType.BrokeAlliance,
      traitorID: breaker.smallID(),
      betrayedID: other.smallID(),
      allianceID: alliance.id(),
    });
  }

  public expireAlliance(alliance: Alliance) {
    const p1Set = new Set(alliance.recipient().alliances());
    const alliances = alliance
      .requestor()
      .alliances()
      .filter((a) => p1Set.has(a));
    if (alliances.length !== 1) {
      throw new Error(
        `cannot expire alliance: must have exactly one alliance, have ${alliances.length}`,
      );
    }
    const expiring = alliances[0];
    const duration = this._ticks - expiring.createdAt();
    this.stats().allianceEnded(expiring.requestor(), duration, "expired");
    this.stats().allianceEnded(expiring.recipient(), duration, "expired");
    this.recordAllianceEnd(expiring);
    this.detachAlliance(expiring);
    this.addUpdate({
      type: GameUpdateType.AllianceExpired,
      player1ID: alliance.requestor().smallID(),
      player2ID: alliance.recipient().smallID(),
    });
  }

  public removeAlliancesByPlayerSilently(player: Player): void {
    // Snapshot — detachAlliance reassigns the player's _alliances as it goes.
    const removed = [...(player as PlayerImpl)._alliances];
    for (const alliance of removed) {
      // Elimination is the fourth way an alliance ends, and in practice the
      // commonest. Nobody betrayed and nothing expired, so no counter moves;
      // the null counter is here purely so both sides' longest-held maximum
      // still sees the alliance. Without this the survivor's longest held
      // would silently read 0 from an alliance that ran the whole game, and
      // recordAlliancesAtEnd cannot pick it up either — by then it is
      // already detached.
      const duration = this._ticks - alliance.createdAt();
      this.stats().allianceEnded(alliance.requestor(), duration, null);
      this.stats().allianceEnded(alliance.recipient(), duration, null);
      this.recordAllianceEnd(alliance);
      this.detachAlliance(alliance);
    }
  }

  allianceTradeMultiplier(
    a: Player,
    b: Player,
    kind: "train" | "ship",
  ): number {
    if (a === b || a.isOnSameTeam(b)) return 1;
    const history = this.allianceTradeHistory.get(
      allianceTradeKey(a.smallID(), b.smallID()),
    );
    const alliance = a.allianceWith(b);
    if (alliance !== null) {
      return this._config.allianceTradeFatigueMultiplier(
        (history?.alliedTicks ?? 0) +
          Math.max(0, this._ticks - alliance.createdAt()),
      );
    }
    // Unallied trains pay the neutral rate, which is already below the ally one.
    if (kind === "train" || history === undefined) return 1;
    return this._config.unalliedTradeShipMultiplier(
      history.alliedTicks,
      Math.max(0, this._ticks - history.lastEndedTick),
    );
  }

  /** Adds an ending alliance's time to its pair's trade history. */
  private recordAllianceEnd(alliance: Alliance): void {
    const key = allianceTradeKey(
      alliance.requestor().smallID(),
      alliance.recipient().smallID(),
    );
    const prev = this.allianceTradeHistory.get(key)?.alliedTicks ?? 0;
    this.allianceTradeHistory.set(key, {
      alliedTicks: Math.min(
        prev + Math.max(0, this._ticks - alliance.createdAt()),
        this._config.allianceFatigueMaxTicks(),
      ),
      lastEndedTick: this._ticks,
    });
  }

  /** Remove an alliance from both participants' per-player alliance lists. */
  private detachAlliance(alliance: Alliance): void {
    const requestor = alliance.requestor() as PlayerImpl;
    const recipient = alliance.recipient() as PlayerImpl;
    requestor._alliances = requestor._alliances.filter((a) => a !== alliance);
    recipient._alliances = recipient._alliances.filter((a) => a !== alliance);
  }

  public isSpawnImmunityActive(): boolean {
    return (
      this.inSpawnPhase() ||
      this.ticksSinceStart() < this.config().spawnImmunityDuration()
    );
  }

  public elapsedGameSeconds(): number {
    return this.ticksSinceStart() / 10;
  }

  public isNationSpawnImmunityActive(): boolean {
    return (
      this.inSpawnPhase() ||
      this.ticksSinceStart() < this.config().nationSpawnImmunityDuration()
    );
  }

  private ticksSinceStart(): number {
    if (this.inSpawnPhase()) {
      return 0;
    }

    return Math.max(0, this.ticks() - this.startTick!);
  }

  sendEmojiUpdate(msg: EmojiMessage): void {
    this.addUpdate({
      type: GameUpdateType.Emoji,
      emoji: msg,
    });
  }

  setWinner(
    winner: Player | Team | null,
    allPlayersStats: AllPlayersStats,
  ): void {
    this._winner = winner;
    // OFM: snapshot final tiles for standings (bots skipped in recordFinalTiles).
    for (const player of this.players()) {
      this.stats().recordFinalTiles(player, player.numTilesOwned());
      const standing = player.alliances();
      let longest = 0;
      for (const a of standing) {
        const held = this._ticks - a.createdAt();
        if (held > longest) longest = held;
      }
      this.stats().recordAlliancesAtEnd(player, standing.length, longest);
    }
    this.addUpdate({
      type: GameUpdateType.Win,
      winner: winner === null ? undefined : this.makeWinner(winner),
      allPlayersStats,
    });
  }

  getWinner(): Player | Team | null {
    return this._winner;
  }

  private isEligibleForTeamWin(
    p: Player,
    team: string,
    threshold: number,
  ): boolean {
    if (p.team() !== team || p.clientID() === null || !p.hasSpawned()) {
      return false;
    }
    if (!p.isDisconnected()) return true;
    const snap = p.disconnectSnapshot();
    if (!snap || !snap.wasAlive) return true;
    return (
      snap.totalLand > 0 && 10 * snap.teamTiles >= threshold * snap.totalLand
    );
  }

  makeWinner(winner: string | Player): Winner | undefined {
    if (typeof winner === "string") {
      const threshold = this._config.teamLandShareWinThresholdTenths();
      return [
        "team",
        winner,
        ...this.allPlayers()
          .filter((p) => this.isEligibleForTeamWin(p, winner, threshold))
          .map((p) => p.clientID()!),
      ];
    }
    const clientId = winner.clientID();
    return clientId === null ? ["nation", winner.name()] : ["player", clientId];
  }

  teams(): Team[] {
    if (this._config.gameConfig().gameMode !== GameMode.Team) {
      return [];
    }
    return [this.botTeam, ...this.playerTeams];
  }

  teamTilesOwned(team: Team): number {
    let teamTiles = 0;
    for (const p of this.allPlayers()) {
      if (p.team() === team) teamTiles += p.numTilesOwned();
    }
    return teamTiles;
  }

  totalLandTiles(): number {
    return Math.max(0, this.numLandTiles() - this.numTilesWithFallout());
  }

  teamSpawnArea(team: Team): SpawnArea | undefined {
    if (!this._teamGameSpawnAreas) {
      return undefined;
    }
    const numTeams = this.playerTeams.length;
    const areas = this._teamGameSpawnAreas[String(numTeams)];
    if (!areas) {
      return undefined;
    }
    const teamIndex = this.playerTeams.indexOf(team);
    if (teamIndex < 0 || teamIndex >= areas.length) {
      return undefined;
    }
    return areas[teamIndex];
  }

  displayMessage(
    message: string,
    type: MessageType,
    playerID: PlayerID | null,
    goldAmount?: bigint,
    params?: Record<string, string | number>,
    unitID?: number,
    focusPlayerID?: PlayerID,
  ): void {
    let id: number | null = null;
    if (playerID !== null) {
      id = this.player(playerID).smallID();
    }
    const focusID =
      focusPlayerID !== undefined
        ? this.player(focusPlayerID).smallID()
        : undefined;
    this.addUpdate({
      type: GameUpdateType.DisplayEvent,
      messageType: type,
      message: message,
      playerID: id,
      goldAmount: goldAmount,
      params: params,
      unitID: unitID,
      focusPlayerID: focusID,
    });
  }

  displayChat(
    message: string,
    category: string,
    target: PlayerID | undefined,
    playerID: PlayerID | null,
    isFrom: boolean,
    recipient: string,
  ): void {
    let id: number | null = null;
    if (playerID !== null) {
      id = this.player(playerID).smallID();
    }
    this.addUpdate({
      type: GameUpdateType.DisplayChatEvent,
      key: message,
      category: category,
      target: target,
      playerID: id,
      isFrom,
      recipient: recipient,
    });
  }

  displayIncomingUnit(
    unitID: number,
    message: string,
    type: MessageType,
    playerID: PlayerID | null,
  ): void {
    if (playerID === null) return;
    const id = this.player(playerID).smallID();

    this.addUpdate({
      type: GameUpdateType.UnitIncoming,
      unitID: unitID,
      message: message,
      messageType: type,
      playerID: id,
    });
  }

  // Bumped whenever any player's unit list changes (build, delete, capture);
  // keys the units(type) memo below.
  private _unitsVersion = 0;
  private readonly unitsByTypeMemo = new Map<
    UnitType,
    { version: number; units: Unit[] }
  >();
  bumpUnitsVersion(): void {
    this._unitsVersion++;
  }

  // Bumped when a City, Port or Factory is added or removed (the structures
  // the rail network connects) and when land turns to water (rail paths route
  // around it), so rail previews can be memoised while the trains, shells and
  // boats that churn _unitsVersion come and go.
  private _structureVersion = 0;
  structureVersion(): number {
    return this._structureVersion;
  }
  /** Call when a unit the rail network cares about appears, vanishes or changes visibility. */
  noteStructureChange(u: Unit): void {
    const type = u.type();
    if (
      type === UnitType.City ||
      type === UnitType.Port ||
      type === UnitType.Factory
    ) {
      this._structureVersion++;
    }
  }

  // Bumped on every change of tile ownership, fallout or land/water — i.e.
  // anything Player.nearby() can observe — so per-player answers can be memoised
  // for as long as nothing on the map moved.
  private _territoryVersion = 0;
  territoryVersion(): number {
    return this._territoryVersion;
  }

  addUnit(u: Unit) {
    this._unitsVersion++;
    this.noteStructureChange(u);
    this.unitGrid.addUnit(u);
    this._unitMap.set(u.id(), u);
  }
  removeUnit(u: Unit) {
    this._unitsVersion++;
    this.noteStructureChange(u);
    this.unitGrid.removeUnit(u);
    this._unitMap.delete(u.id());
    this.planDrivenUnitIds.delete(u.id());
    if (u.hasTrainStation()) {
      this._railNetwork.removeStation(u);
    }
  }
  updateUnitTile(u: Unit) {
    // A deleted unit has left the grid; moving it must not put it back.
    if (!u.isActive()) return;
    this.unitGrid.updateUnitCell(u);
  }

  hasUnitNearby(
    tile: TileRef,
    searchRange: number,
    type: UnitType,
    playerId?: PlayerID,
    includeUnderConstruction?: boolean,
  ) {
    return this.unitGrid.hasUnitNearby(
      tile,
      searchRange,
      type,
      playerId,
      includeUnderConstruction,
    );
  }

  anyUnitNearby(
    tile: TileRef,
    searchRange: number,
    types: readonly UnitType[],
    predicate: (unit: Unit) => boolean,
    playerId?: PlayerID,
    includeUnderConstruction?: boolean,
  ): boolean {
    return this.unitGrid.anyUnitNearby(
      tile,
      searchRange,
      types,
      predicate,
      playerId,
      includeUnderConstruction,
    );
  }

  nearbyUnits(
    tile: TileRef,
    searchRange: number,
    types: UnitType | readonly UnitType[],
    predicate?: UnitPredicate,
    includeUnderConstruction?: boolean,
  ): Array<{ unit: Unit; distSquared: number }> {
    return this.unitGrid.nearbyUnits(
      tile,
      searchRange,
      types,
      predicate,
      includeUnderConstruction,
    ) as Array<{
      unit: Unit;
      distSquared: number;
    }>;
  }

  ref(x: number, y: number): TileRef {
    return this._map.ref(x, y);
  }
  isValidRef(ref: TileRef): boolean {
    return this._map.isValidRef(ref);
  }
  x(ref: TileRef): number {
    return this._map.x(ref);
  }
  y(ref: TileRef): number {
    return this._map.y(ref);
  }
  cell(ref: TileRef): Cell {
    return this._map.cell(ref);
  }
  width(): number {
    return this._map.width();
  }
  height(): number {
    return this._map.height();
  }
  numLandTiles(): number {
    return this._map.numLandTiles();
  }
  waterVersion(): number {
    return this._map.waterVersion();
  }
  terrainVersion(): number {
    return this._map.terrainVersion();
  }
  isValidCoord(x: number, y: number): boolean {
    return this._map.isValidCoord(x, y);
  }
  isLand(ref: TileRef): boolean {
    return this._map.isLand(ref);
  }
  isImpassable(ref: TileRef): boolean {
    return this._map.isImpassable(ref);
  }
  isOceanShore(ref: TileRef): boolean {
    return this._map.isOceanShore(ref);
  }
  isOcean(ref: TileRef): boolean {
    return this._map.isOcean(ref);
  }
  isShoreline(ref: TileRef): boolean {
    return this._map.isShoreline(ref);
  }
  magnitude(ref: TileRef): number {
    return this._map.magnitude(ref);
  }
  terrainByte(ref: TileRef): number {
    return this._map.terrainByte(ref);
  }
  setShorelineBit(ref: TileRef): void {
    this._map.setShorelineBit(ref);
  }
  clearShorelineBit(ref: TileRef): void {
    this._map.clearShorelineBit(ref);
  }
  setOcean(ref: TileRef): void {
    this._map.setOcean(ref);
  }
  setMagnitude(ref: TileRef, value: number): void {
    this._map.setMagnitude(ref, value);
  }
  setTerrainByte(ref: TileRef, value: number): void {
    this._map.setTerrainByte(ref, value);
  }
  ownerID(ref: TileRef): number {
    return this._map.ownerID(ref);
  }
  hasOwner(ref: TileRef): boolean {
    return this._map.hasOwner(ref);
  }
  setOwnerID(ref: TileRef, playerId: number): void {
    this._territoryVersion++;
    // A raw write moves no tile between the players' tile sets, which the
    // rebuild reads: it is only right if the caller keeps them in step.
    this._borderTracker.invalidate();
    return this._map.setOwnerID(ref, playerId);
  }
  hasFallout(ref: TileRef): boolean {
    return this._map.hasFallout(ref);
  }
  isBorder(ref: TileRef): boolean {
    return this._map.isBorder(ref);
  }
  neighbors(ref: TileRef): TileRef[] {
    return this._map.neighbors(ref);
  }
  // Zero-allocation neighbor iteration (cardinal only)
  forEachNeighbor(tile: TileRef, callback: (neighbor: TileRef) => void): void {
    this._map.forEachNeighbor(tile, callback);
  }
  neighbors4(ref: TileRef, out: TileRef[]): number {
    return this._map.neighbors4(ref, out);
  }
  neighbors8(ref: TileRef, out: TileRef[]): number {
    return this._map.neighbors8(ref, out);
  }
  isWater(ref: TileRef): boolean {
    return this._map.isWater(ref);
  }
  isShore(ref: TileRef): boolean {
    return this._map.isShore(ref);
  }
  cost(ref: TileRef): number {
    return this._map.cost(ref);
  }
  terrainType(ref: TileRef): TerrainType {
    return this._map.terrainType(ref);
  }
  forEachTile(fn: (tile: TileRef) => void): void {
    return this._map.forEachTile(fn);
  }
  manhattanDist(c1: TileRef, c2: TileRef): number {
    return this._map.manhattanDist(c1, c2);
  }
  euclideanDistSquared(c1: TileRef, c2: TileRef): number {
    return this._map.euclideanDistSquared(c1, c2);
  }
  forEachTileInCircle(
    tile: TileRef,
    radius: number,
    fn: (tile: TileRef, d2: number) => boolean | void,
  ): void {
    this._map.forEachTileInCircle(tile, radius, fn);
  }
  circleSearch(
    tile: TileRef,
    radius: number,
    filter?: (tile: TileRef, d2: number) => boolean,
  ): Set<TileRef> {
    return this._map.circleSearch(tile, radius, filter);
  }
  bfsSearch(
    tile: TileRef,
    filter: (gm: GameMap, tile: TileRef) => boolean,
    onVisit?: (tile: TileRef) => boolean | void,
  ): boolean {
    return this._map.bfsSearch(tile, filter, onVisit);
  }
  bfs(
    tile: TileRef,
    filter: (gm: GameMap, tile: TileRef) => boolean,
  ): ReadonlyTileSet {
    return this._map.bfs(tile, filter);
  }
  tileState(tile: TileRef): number {
    return this._map.tileState(tile);
  }
  tileStateBuffer(): Uint16Array {
    return this._map.tileStateBuffer();
  }
  updateTile(tile: TileRef, state: number): boolean {
    return this._map.updateTile(tile, state);
  }
  numTilesWithFallout(): number {
    return this._map.numTilesWithFallout();
  }
  stats(): Stats {
    return this._stats;
  }
  railNetwork(): RailNetwork {
    return this._railNetwork;
  }
  mirvsLaunched(): number {
    return this._mirvsLaunched;
  }
  recordMirvLaunch(): void {
    this._mirvsLaunched++;
  }
  nextShipStagger(kind: "tradeShip" | "transportShip"): number {
    return this.shipStaggers[kind]++ % WaterPathFinder.STAGGER_SPREAD;
  }
  nationMirvTargets(): Map<PlayerID, Tick> {
    return this._nationMirvTargets;
  }
  /** The PlayerInfo object this game holds for a player id, if any. */
  findPlayerInfo(id: PlayerID): PlayerInfo | undefined {
    return (
      this._players.get(id)?.info() ??
      this._humans.find((h) => h.id === id) ??
      this._nations.find((n) => n.playerInfo.id === id)?.playerInfo
    );
  }
  miniWaterHPA(): PathFinder<number> | null {
    return this._waterManager.miniWaterHPA();
  }
  miniWaterGraph(): AbstractGraph | null {
    return this._waterManager.miniWaterGraph();
  }
  waterGraphVersion(): number {
    return this._waterManager.waterGraphVersion();
  }
  getWaterComponent(tile: TileRef): number | null {
    return this._waterManager.getWaterComponent(tile);
  }
  hasWaterComponent(tile: TileRef, component: number): boolean {
    return this._waterManager.hasWaterComponent(tile, component);
  }
  getWaterComponentSize(tile: TileRef): number | null {
    return this._waterManager.getWaterComponentSize(tile);
  }
  sharedWaterComponents(player: Player): Set<number> | null {
    return this._sharedWaterCache.get(player);
  }
  /**
   * Game-level state for a snapshot. Taken at a tick boundary, so the
   * per-tick update buffers (updates, tile pairs, player and attack quads,
   * motion plans, nuke impacts) are always drained and are not stored.
   */
  snapshotState(w: SnapshotWriter): GameState {
    // Exec list order is state: register both lists first so their table
    // rows come out in tick order.
    const execs = this.execs.map((e) => w.exec(e));
    const unInitExecs = this.unInitExecs.map((e) => w.exec(e));
    return {
      ticks: this._ticks,
      startTick: this.startTick,
      humans: this._humans.map(playerInfoData),
      nations: this._nations.map(nationData),
      players: [...this._players.values()].map((p) => w.player(p)),
      execs,
      unInitExecs,
      allianceRequests: this.allianceRequests.map((r) => w.allianceRequest(r)),
      nextPlayerID: this.nextPlayerID,
      nextUnitID: this._nextUnitID,
      nextAllianceID: this.nextAllianceID,
      units: [...this._unitMap.values()].map((u) => w.unit(u)),
      planDrivenUnitIds: [...this.planDrivenUnitIds],
      unitGrid: this.unitGrid.snapshot((u) => w.unit(u)),
      playerTeams: [...this.playerTeams],
      botTeam: this.botTeam,
      isPaused: this._isPaused,
      winner:
        this._winner === null
          ? null
          : typeof this._winner === "string"
            ? { team: this._winner }
            : { player: w.player(this._winner) },
      unitsVersion: this._unitsVersion,
      territoryVersion: this._territoryVersion,
      shipStaggers: { ...this.shipStaggers },
      nationMirvTargets: [...this._nationMirvTargets],
      mirvsLaunched: this._mirvsLaunched,
      allianceTradeHistory: [...this.allianceTradeHistory]
        .sort(([x], [y]) => x - y)
        .map(([key, h]) => [key, h.alliedTicks, h.lastEndedTick]),
      rail: w.versioned(
        RailNetworkSnapshot,
        (this._railNetwork as RailNetworkImpl).snapshot(w),
      ),
      water: w.versioned(WaterManagerSnapshot, this._waterManager.snapshot()),
      sharedWaterCache: w.versioned(
        SharedWaterCacheSnapshot,
        this._sharedWaterCache.snapshot(w),
      ),
      stats: w.versioned(StatsSnapshot, (this._stats as StatsImpl).snapshot()),
    };
  }

  /** Registers a restored player shell before any state is filled in. */
  addRestoredPlayer(player: PlayerImpl, id: PlayerID, smallID: number): void {
    // Snapshots store players in small id order, as allPlayers() lists them,
    // and a tile holds its owner's small id in 12 bits.
    if (smallID !== this._playersBySmallID.length + 1 || smallID > 0xfff) {
      throw new SnapshotError(`player ${id} has small id ${smallID}`);
    }
    if (this._players.has(id)) {
      throw new SnapshotError(`player ${id} is stored twice`);
    }
    this._players.set(id, player);
    this._playersBySmallID[smallID - 1] = player;
  }

  /**
   * Applies game-level state to a game constructed with `restoring`, once
   * every player, unit and execution has been restored.
   */
  restoreState(s: GameState, r: SnapshotReader): void {
    this._ticks = s.ticks;
    this.startTick = s.startTick;
    this.execs = s.execs.map((i) => r.exec(i));
    this.unInitExecs = s.unInitExecs.map((i) => r.exec(i));
    this.allianceRequests = s.allianceRequests.map((i) =>
      r.allianceRequest<AllianceRequestImpl>(i),
    );
    this.nextPlayerID = s.nextPlayerID;
    this._nextUnitID = s.nextUnitID;
    this.nextAllianceID = s.nextAllianceID;
    this._unitMap = new Map(
      s.units.map((i) => {
        const u = r.unit(i);
        return [u.id(), u];
      }),
    );
    this.planDrivenUnitIds = new Set(s.planDrivenUnitIds);
    let gridUnits = 0;
    this.unitGrid.restoreSnapshot(s.unitGrid, (i) => {
      const u = r.unit(i);
      // Saves from before the fix can hold deleted units the grid failed to
      // drop (a moved train car after a nuke). Every grid query skips
      // inactive units, so dropping them changes nothing.
      if (!u.isActive() && !this._unitMap.has(u.id())) return null;
      if (this._unitMap.get(u.id()) !== u) {
        throw new SnapshotError(
          `unit grid holds a unit ${u.id()} the game does not`,
        );
      }
      gridUnits++;
      return u;
    });
    if (gridUnits !== this._unitMap.size) {
      throw new SnapshotError("unit grid differs from the game's units");
    }
    this.playerTeams = [...s.playerTeams];
    this.botTeam = s.botTeam;
    this._isPaused = s.isPaused;
    this._winner =
      s.winner === null
        ? null
        : "team" in s.winner
          ? s.winner.team
          : r.player(s.winner.player);
    this._unitsVersion = s.unitsVersion;
    this._territoryVersion = s.territoryVersion;
    // Tile owners are written after this (GameSnapshot), straight to the map.
    this._borderTracker.invalidate();
    // Not snapshotted: it only keys memos, which must not outlive the restore.
    this._structureVersion++;
    this.shipStaggers = { ...s.shipStaggers };
    this._nationMirvTargets = new Map(s.nationMirvTargets);
    this._mirvsLaunched = s.mirvsLaunched;
    this.allianceTradeHistory = new Map(
      s.allianceTradeHistory.map(([key, alliedTicks, lastEndedTick]) => [
        key,
        { alliedTicks, lastEndedTick },
      ]),
    );
    (this._railNetwork as RailNetworkImpl).restoreSnapshot(
      readVersioned(RailNetworkSnapshot, s.rail),
      r,
    );
    this._waterManager.restoreSnapshot(
      readVersioned(WaterManagerSnapshot, s.water),
    );
    this._sharedWaterCache.restoreSnapshot(
      readVersioned(SharedWaterCacheSnapshot, s.sharedWaterCache),
      r,
    );
    (this._stats as StatsImpl).restoreSnapshot(
      readVersioned(StatsSnapshot, s.stats),
    );
    this.checkRestoredState(s);
  }

  /**
   * Snapshots are untrusted (shared scenarios). Rejects one whose records
   * each parse but disagree with each other in ways play never produces and
   * the next ticks would crash or loop on.
   */
  private checkRestoredState(s: GameState): void {
    const players = this._playersBySmallID;
    if (this.nextPlayerID !== players.length + 1) {
      throw new SnapshotError(
        `next player id is ${this.nextPlayerID} with ${players.length} players`,
      );
    }
    const execs = new Set([...this.execs, ...this.unInitExecs]);
    if (execs.size !== this.execs.length + this.unInitExecs.length) {
      throw new SnapshotError("an execution is listed twice");
    }

    // Each live unit is listed once, by its owner, and the game lists it.
    if (this._unitMap.size !== s.units.length) {
      throw new SnapshotError("two units share an id");
    }
    // Far more ids than a game hands out, and far from where incrementing
    // stops changing the counter (2^53).
    if (this._nextUnitID < 1 || this._nextUnitID > 0x80000000) {
      throw new SnapshotError(`next unit id is ${this._nextUnitID}`);
    }
    for (const id of this._unitMap.keys()) {
      if (id >= this._nextUnitID) {
        throw new SnapshotError(`unit ${id} is past next unit id`);
      }
    }
    const listed = new Set<Unit>();
    for (const p of players) {
      for (const u of p.units()) {
        if (u.owner() !== p || !u.isActive()) {
          throw new SnapshotError(`${p.id()} lists unit ${u.id()}`);
        }
        if (this._unitMap.get(u.id()) !== u) {
          throw new SnapshotError(`unit ${u.id()} is missing from the game`);
        }
        if (listed.has(u)) {
          throw new SnapshotError(`unit ${u.id()} is listed twice`);
        }
        listed.add(u);
      }
    }
    if (listed.size !== this._unitMap.size) {
      throw new SnapshotError("the game's units differ from the players'");
    }

    // An alliance is between two players, and both list it once.
    const listings = new Map<Alliance, number>();
    for (const p of players) {
      const allies = new Set<Player>();
      for (const a of p.alliances()) {
        const other = a.requestor() === p ? a.recipient() : a.requestor();
        if (other === p || (a.recipient() !== p && a.requestor() !== p)) {
          throw new SnapshotError(`${p.id()} lists an alliance not its own`);
        }
        if (allies.has(other)) {
          throw new SnapshotError(`${p.id()} is allied twice to ${other.id()}`);
        }
        allies.add(other);
        listings.set(a, (listings.get(a) ?? 0) + 1);
      }
    }
    for (const count of listings.values()) {
      if (count !== 2) {
        throw new SnapshotError("an alliance is listed by only one player");
      }
    }

    // As recordAllianceEnd leaves it: one entry per pair of players, keyed
    // smaller small id first, written in key order, never ended in the future.
    // No upper bound on allied time: a later build may cap it differently,
    // and every use clamps it.
    let prevKey = -1;
    for (const [key, alliedTicks, lastEndedTick] of s.allianceTradeHistory) {
      const lo = key >> 12;
      const hi = key & 0xfff;
      if (
        key <= prevKey ||
        lo < 1 ||
        lo >= hi ||
        hi > players.length ||
        alliedTicks < 0 ||
        lastEndedTick < 0 ||
        lastEndedTick > this._ticks
      ) {
        throw new SnapshotError(`invalid alliance trade history ${key}`);
      }
      prevKey = key;
    }

    // As createAllianceRequest leaves them: one per pair, between players
    // who aren't allies.
    const pairs = new Set<string>();
    for (const ar of this.allianceRequests) {
      const [a, b] = [ar.requestor(), ar.recipient()];
      const pair = [a.smallID(), b.smallID()].sort((x, y) => x - y).join();
      if (a === b || a.isAlliedWith(b) || pairs.has(pair)) {
        throw new SnapshotError(
          `invalid alliance request from ${a.id()} to ${b.id()}`,
        );
      }
      pairs.add(pair);
    }
  }

  conquerPlayer(conqueror: Player, conquered: Player) {
    if (conquered.isDisconnected() && conqueror.isOnSameTeam(conquered)) {
      const ships = conquered
        .units()
        .filter(
          (u) =>
            u.type() === UnitType.Warship ||
            u.type() === UnitType.TransportShip,
        );

      for (const ship of ships) {
        conqueror.captureUnit(ship);
      }
    }

    // Don't transfer gold when the conquered player didn't play (never attacked anyone)
    // This is especially important when starting gold is enabled
    const stats = this._stats.getPlayerStats(conquered);
    const attacksSent = stats?.attacks?.[ATTACK_INDEX_SENT] ?? 0n;
    const skipGoldTransfer =
      attacksSent === 0n && conquered.type() === PlayerType.Human;
    const gold = skipGoldTransfer ? 0n : conquered.gold();
    const goldCaptured = skipGoldTransfer
      ? 0n
      : this._config.conquerGoldAmount(conquered);

    if (skipGoldTransfer) {
      this.displayMessage(
        "events_display.conquered_no_gold",
        MessageType.CONQUERED_PLAYER,
        conqueror.id(),
        undefined,
        {
          name: conquered.displayName(),
        },
        undefined,
        conquered.id(),
      );
    } else {
      this.displayMessage(
        "events_display.received_gold_from_conquest",
        MessageType.CONQUERED_PLAYER,
        conqueror.id(),
        gold,
        {
          gold: renderNumber(goldCaptured),
          name: conquered.displayName(),
        },
        undefined,
        conquered.id(),
      );
      conqueror.addGold(goldCaptured);
      conquered.removeGold(gold);

      // Record stats
      this.stats().goldWar(conqueror, conquered, goldCaptured);
    }

    // OFM: per-kill log for standings (humans-only filtered in recordKill).
    this.stats().recordKill(conqueror, conquered, this.ticks());
    // OFM live standings: attribute the elimination so the live snapshot can
    // credit the kill (null when the conqueror has no client, e.g. a bot/nation),
    // and stamp the finishing place NOW rather than deferring to PlayerExecution:
    // if the game ends this tick (winner declared) the conquered player's
    // execution may never run again. Exclude the conquered player from the alive
    // count. PlayerExecution keeps the same stamp as a fallback for non-conquest
    // deaths; recordDeathPosition is first-write-wins, so this value sticks.
    this.stats().recordKilledBy(conquered, conqueror.clientID());
    this.stats().recordDeathPosition(
      conquered,
      this.players().filter(
        (p) => p !== conquered && p.type() !== PlayerType.Bot,
      ).length + 1,
    );

    this.addUpdate({
      type: GameUpdateType.ConquestEvent,
      conquerorId: conqueror.id(),
      conqueredId: conquered.id(),
      gold: goldCaptured,
    });
  }
}

/** One map key per unordered player pair; small ids fit in 12 bits. */
function allianceTradeKey(a: number, b: number): number {
  return a < b ? (a << 12) | b : (b << 12) | a;
}

export const GameSnapshot = snapshotType({
  name: "Game",
  version: 2,
  migrations: {
    // v1 games kept no alliance trade history.
    1: (d) => ({ ...d, allianceTradeHistory: [] }),
  },
  schema: z.object({
    ticks: zInt(),
    startTick: zInt().nullable(),
    humans: z.array(PlayerInfoSchema),
    nations: z.array(NationSchema),
    players: z.array(zPlayerRef()),
    execs: z.array(zRef()),
    unInitExecs: z.array(zRef()),
    allianceRequests: z.array(zRef()),
    nextPlayerID: zInt(),
    nextUnitID: zInt(),
    nextAllianceID: zInt(),
    units: z.array(zRef()),
    planDrivenUnitIds: z.array(zInt()),
    unitGrid: z.array(z.array(z.tuple([UnitTypeSchema, z.array(zRef())]))),
    playerTeams: z.array(z.string()),
    botTeam: z.string(),
    isPaused: z.boolean(),
    winner: z
      .union([
        z.object({ player: zPlayerRef() }),
        z.object({ team: z.string() }),
      ])
      .nullable(),
    unitsVersion: zInt(),
    territoryVersion: zInt(),
    shipStaggers: z.object({ tradeShip: zInt(), transportShip: zInt() }),
    nationMirvTargets: z.array(z.tuple([z.string(), zInt()])),
    mirvsLaunched: zInt(),
    /** [allianceTradeKey, alliedTicks, lastEndedTick], sorted by key. */
    allianceTradeHistory: z.array(z.tuple([zInt(), zInt(), zInt()])),
    rail: VersionedSchema,
    water: VersionedSchema,
    sharedWaterCache: VersionedSchema,
    stats: VersionedSchema,
  }),
});
export type GameState = z.infer<typeof GameSnapshot.schema>;

const ALL_GAME_UPDATE_TYPES: readonly GameUpdateType[] = Object.values(
  GameUpdateType,
).filter((key): key is GameUpdateType => typeof key === "number");

const createGameUpdatesMap = (): GameUpdates => {
  const map = {} as GameUpdates;
  for (let i = 0; i < ALL_GAME_UPDATE_TYPES.length; i++) {
    map[ALL_GAME_UPDATE_TYPES[i]] = [];
  }
  return map;
};
