import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import {
  ColoredTeams,
  PlayerType,
  Team,
} from "@openfront/engine-api/game/GameTypes";
import { ReadonlyTileSet } from "@openfront/engine-api/game/ReadViews";

/** Tiles each side must touch the other with for a border to count as active. */
export const MIN_ACTIVE_BORDER_TILES = 20;
/** Fewest tiles a faction must own to count as major, on any map. */
export const MIN_MAJOR_FACTION_TILES = 50;
/** On bigger maps a faction needs 1 tile per this many land tiles: 0.1%. */
const LAND_TILES_PER_MAJOR_TILE = 1000;

/**
 * Tiles a faction must own to count as major on a map with `landTiles` of
 * land: 50 is a dying speck on a map of millions of tiles.
 */
export function majorFactionTiles(landTiles: number): number {
  return Math.max(
    MIN_MAJOR_FACTION_TILES,
    Math.floor(landTiles / LAND_TILES_PER_MAJOR_TILE),
  );
}
/** Widest stretch of water, in tiles, that still counts as a shared border. */
export const MAX_RIVER_WIDTH = 4;

/** Small IDs are 12 bits (GameMapImpl.PLAYER_ID_MASK). */
const MAX_SMALL_IDS = 0x1000;
/** neighborInDirection() result when there is no neighbor that way. */
const NONE = -1;
// onOwnerChange() bits: which of prev and next a tile (still) touches.
const PREV = 1;
const NEXT = 2;

export interface BorderTrackedPlayer {
  smallID(): number;
  type(): PlayerType;
  team(): Team | null;
  numTilesOwned(): number;
  borderTiles(): ReadonlyTileSet;
  isDisconnected(): boolean;
}

/**
 * Counts the major rivals each player actively borders, for the trade ship
 * and train spawn scaling (EngineConfig.borderSpawnMultiplier).
 *
 * Borders are counted between factions: in a team game a whole team is one
 * faction, otherwise each player is. Bots, the Bot team and disconnected
 * players are faction 0 and never count: their land borders no one and adds
 * to no faction's size, so a fully AFK team is not major.
 *
 * A tile t touches the owners of its neighbors N(t): in each of the four
 * directions, the next tile if it is passable land, or across 1 to
 * MAX_RIVER_WIDTH water tiles the first non-water tile if it is passable
 * land. N is symmetric (u in N(t) iff t in N(u)), which the incremental
 * update relies on.
 *
 * touches[A].get(B) is the number of A's tiles with a neighbor owned by B.
 * A and B actively border when each touches the other with at least
 * MIN_ACTIVE_BORDER_TILES tiles and B is major: owns majorFactionTiles() of
 * the map file's land, fixed for the game so that water nukes don't move it.
 *
 * Updated on every ownership change while fresh; anything else that can make
 * it wrong (terrain edits, snapshot restores, raw owner writes, a player
 * becoming or ceasing to be a Bot, disconnecting or reconnecting) leaves it
 * stale, and the next query rebuilds it from the players' border tiles.
 * Nothing here is snapshotted.
 */
export class BorderTracker {
  /** map.terrainVersion() the counts were built against; -1 when stale. */
  private builtVersion = -1;
  private smallIDToFaction = new Uint16Array(MAX_SMALL_IDS);
  private teamToFaction = new Map<Team, number>();
  private nextFaction = 1;
  /** Tiles owned per faction. Index 0 (Bots, disconnected players) is unused. */
  private factionTiles: number[] = [0];
  private touches: Map<number, number>[] = [new Map()];
  private majorCount = 0;

  private readonly width: number;
  private readonly height: number;
  private readonly minMajorTiles: number;
  private readonly nbuf: TileRef[] = [0, 0, 0, 0];
  private readonly factionsSeen: number[] = [0, 0, 0, 0];

  constructor(
    private readonly map: GameMap,
    private readonly players: () => readonly BorderTrackedPlayer[],
    /** GameMapImpl.mapFileLandTiles(): unlike the live count, nukes don't move it. */
    mapFileLandTiles: number,
  ) {
    this.width = map.width();
    this.height = map.height();
    this.minMajorTiles = majorFactionTiles(mapFileLandTiles);
  }

  invalidate(): void {
    this.builtVersion = -1;
  }

  /** Gives a player added mid-game its faction; a stale tracker waits for rebuild(). */
  registerPlayer(p: BorderTrackedPlayer): void {
    if (this.isFresh()) this.assignFaction(p);
  }

  activeBorderCount(p: BorderTrackedPlayer): number {
    this.ensureFresh();
    const self = this.smallIDToFaction[p.smallID()];
    if (self === 0) return 0;
    let count = 0;
    for (const [other, n] of this.touches[self]) {
      if (
        n >= MIN_ACTIVE_BORDER_TILES &&
        this.factionTiles[other] >= this.minMajorTiles &&
        (this.touches[other].get(self) ?? 0) >= MIN_ACTIVE_BORDER_TILES
      ) {
        count++;
      }
    }
    return count;
  }

  /** Tiles a faction must own to count as major on this map. */
  majorTiles(): number {
    return this.minMajorTiles;
  }

  /**
   * Major factions (majorTiles() or more), leaving out Bots and disconnected
   * players: teams in a team game, players otherwise.
   */
  majorFactionCount(): number {
    this.ensureFresh();
    return this.majorCount;
  }

  /** Called after `tile` changed owner from small ID `prevID` to `nextID`. */
  onOwnerChange(tile: TileRef, prevID: number, nextID: number): void {
    if (!this.isFresh()) return;
    const prev = prevID === 0 ? 0 : this.smallIDToFaction[prevID];
    const next = nextID === 0 ? 0 : this.smallIDToFaction[nextID];
    if (prev === next) return;
    if (prev !== 0) this.addTiles(prev, -1);
    if (next !== 0) this.addTiles(next, 1);
    const n = this.neighbors(tile, this.nbuf);
    this.moveOwnTouches(n, prev, next);
    for (let i = 0; i < n; i++) {
      this.updateNeighborTouches(this.nbuf[i], tile, prev, next);
    }
  }

  /** The changed tile's touches (its neighbors in nbuf) move from prev to next. */
  private moveOwnTouches(n: number, prev: number, next: number): void {
    const seen = this.factionsSeen;
    let seenLen = 0;
    for (let i = 0; i < n; i++) {
      const f = this.factionOf(this.nbuf[i]);
      if (f === 0 || hasFaction(seen, seenLen, f)) continue;
      seen[seenLen++] = f;
      if (prev !== 0 && f !== prev) this.addTouch(prev, f, -1);
      if (next !== 0 && f !== next) this.addTouch(next, f, 1);
    }
  }

  /**
   * Neighbor t of the changed tile may stop touching prev and start touching
   * next, unless another of its neighbors already keeps it touching them.
   */
  private updateNeighborTouches(
    t: TileRef,
    changed: TileRef,
    prev: number,
    next: number,
  ): void {
    const c = this.factionOf(t);
    if (c === 0) return;
    const want =
      (prev !== 0 && prev !== c ? PREV : 0) |
      (next !== 0 && next !== c ? NEXT : 0);
    if (want === 0) return;
    const found = this.otherTouches(t, changed, prev, next, want);
    if ((want & PREV) !== 0 && (found & PREV) === 0) this.addTouch(c, prev, -1);
    if ((want & NEXT) !== 0 && (found & NEXT) === 0) this.addTouch(c, next, 1);
  }

  /**
   * Which of prev and next (the `want` bits) t touches through a neighbor
   * other than `skip`. Walks the directions lazily and stops once every
   * wanted answer is yes: a later neighbor cannot turn a yes into a no.
   */
  private otherTouches(
    t: TileRef,
    skip: TileRef,
    prev: number,
    next: number,
    want: number,
  ): number {
    const x = t % this.width;
    const y = (t - x) / this.width;
    let found = 0;
    for (let d = 0; d < 4 && (found & want) !== want; d++) {
      const u = this.neighborInDirection(t, x, y, d);
      if (u === NONE || u === skip) continue;
      const f = this.factionOf(u);
      if (f === prev) found |= PREV;
      else if (f === next) found |= NEXT;
    }
    return found;
  }

  private isFresh(): boolean {
    return this.builtVersion === this.map.terrainVersion();
  }

  private ensureFresh(): void {
    if (!this.isFresh()) this.rebuild();
  }

  private rebuild(): void {
    const players = this.players();
    this.resetFactions(players);
    for (const p of players) {
      const f = this.smallIDToFaction[p.smallID()];
      if (f === 0) continue;
      this.addTiles(f, p.numTilesOwned());
      this.countTouches(p, f);
    }
    this.builtVersion = this.map.terrainVersion();
  }

  /** Clears every count and gives each player its faction again. */
  private resetFactions(players: readonly BorderTrackedPlayer[]): void {
    this.smallIDToFaction.fill(0);
    this.teamToFaction.clear();
    this.nextFaction = 1;
    this.factionTiles = [0];
    this.touches = [new Map()];
    this.majorCount = 0;
    for (const p of players) this.assignFaction(p);
  }

  /**
   * Adds the touches of p's tiles, faction `self`. Only border tiles can
   * have an owned neighbor in N(t): a first step onto another owner's land
   * or onto water (owner 0) makes a tile a border tile.
   */
  private countTouches(p: BorderTrackedPlayer, self: number): void {
    const seen = this.factionsSeen;
    p.borderTiles().forEach((t) => {
      if (this.map.isImpassable(t)) return;
      const n = this.neighbors(t, this.nbuf);
      let seenLen = 0;
      for (let i = 0; i < n; i++) {
        const f = this.factionOf(this.nbuf[i]);
        if (f === 0 || f === self || hasFaction(seen, seenLen, f)) continue;
        seen[seenLen++] = f;
        this.addTouch(self, f, 1);
      }
    });
  }

  private assignFaction(p: BorderTrackedPlayer): void {
    this.smallIDToFaction[p.smallID()] = this.factionFor(p);
  }

  private factionFor(p: BorderTrackedPlayer): number {
    if (p.type() === PlayerType.Bot || p.isDisconnected()) return 0;
    const team = p.team();
    if (team === ColoredTeams.Bot) return 0;
    if (team === null) return this.newFaction();
    let f = this.teamToFaction.get(team);
    if (f === undefined) {
      f = this.newFaction();
      this.teamToFaction.set(team, f);
    }
    return f;
  }

  private newFaction(): number {
    const f = this.nextFaction++;
    this.factionTiles[f] = 0;
    this.touches[f] = new Map();
    return f;
  }

  private factionOf(tile: TileRef): number {
    const id = this.map.ownerID(tile);
    return id === 0 ? 0 : this.smallIDToFaction[id];
  }

  private addTiles(f: number, delta: number): void {
    const before = this.factionTiles[f];
    const after = before + delta;
    this.factionTiles[f] = after;
    const wasMajor = before >= this.minMajorTiles;
    const isMajor = after >= this.minMajorTiles;
    if (isMajor !== wasMajor) this.majorCount += isMajor ? 1 : -1;
  }

  private addTouch(a: number, b: number, delta: number): void {
    const m = this.touches[a];
    const v = (m.get(b) ?? 0) + delta;
    if (v === 0) m.delete(b);
    else m.set(b, v);
  }

  /** Writes N(tile) to `out` and returns how many there are (at most 4). */
  private neighbors(tile: TileRef, out: TileRef[]): number {
    const x = tile % this.width;
    const y = (tile - x) / this.width;
    let n = 0;
    for (let d = 0; d < 4; d++) {
      const u = this.neighborInDirection(tile, x, y, d);
      if (u !== NONE) out[n++] = u;
    }
    return n;
  }

  /**
   * The neighbor of `tile` (at x, y) in direction d (N, S, W, E): the next
   * tile if it is land, else the first land across at most MAX_RIVER_WIDTH
   * water tiles; NONE if that is impassable, too far or off the map.
   */
  private neighborInDirection(
    tile: TileRef,
    x: number,
    y: number,
    d: number,
  ): TileRef {
    const w = this.width;
    const step = d === 0 ? -w : d === 1 ? w : d === 2 ? -1 : 1;
    const room =
      d === 0 ? y : d === 1 ? this.height - 1 - y : d === 2 ? x : w - 1 - x;
    if (room === 0) return NONE;
    const map = this.map;
    let t = tile + step;
    if (!map.isLand(t)) {
      // Water: walk on to the far bank, if it is close enough.
      const maxSteps = room < MAX_RIVER_WIDTH + 1 ? room : MAX_RIVER_WIDTH + 1;
      let k = 1;
      do {
        if (++k > maxSteps) return NONE;
        t += step;
      } while (!map.isLand(t));
    }
    return map.isImpassable(t) ? NONE : t;
  }
}

function hasFaction(seen: number[], len: number, f: number): boolean {
  for (let i = 0; i < len; i++) if (seen[i] === f) return true;
  return false;
}
