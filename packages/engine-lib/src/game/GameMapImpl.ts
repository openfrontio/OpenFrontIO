import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { Cell, TerrainType } from "@openfront/engine-api/game/GameTypes";
import { z } from "zod";
import {
  SnapshotError,
  snapshotType,
  zBytes,
  zInt,
  zTiles,
} from "../snapshot/SnapshotType";
import { TileSet } from "./TileSet";

export class GameMapImpl implements GameMap {
  private _numTilesWithFallout = 0;
  private bfsVisited: Uint16Array | null = null;
  private bfsQueue: TileRef[] = [];
  private bfsGen = 0;
  private inBfs = false;

  private readonly terrain: Uint8Array; // Immutable terrain data
  private readonly state: Uint16Array; // Mutable game state
  private readonly width_: number;
  private readonly height_: number;
  // Passable land in the map file, before any terrain edits.
  private readonly mapFileLandTiles_: number;

  // Row-start ref per y, so ref(x, y) avoids a multiply. x/y are derived from
  // a ref arithmetically (ref % width, ref / width) rather than via per-tile
  // lookup tables — two Uint16 tables cost 4 bytes per tile (~32 MB on the
  // largest maps) and their random-access reads miss cache more often than
  // the division costs.
  private readonly yToRef: Int32Array;

  // Terrain bits (Uint8Array)
  private static readonly IS_LAND_BIT = 7;
  private static readonly SHORELINE_BIT = 6;
  private static readonly OCEAN_BIT = 5;
  private static readonly MAGNITUDE_MASK = 0x1f; // 11111 in binary
  // Land tiles with magnitude == IMPASSABLE_MAGNITUDE are impassable terrain:
  // solid ground that cannot be owned, attacked, or nuked, and that nuke
  // trajectories cannot cross. Rendered as the map background colour so the
  // map appears non-rectangular.
  private static readonly IMPASSABLE_MAGNITUDE = 31;

  // State bits (Uint16Array)
  private static readonly PLAYER_ID_MASK = 0xfff;
  private static readonly FALLOUT_BIT = 13;
  private static readonly DEFENSE_BONUS_BIT = 14;
  // Bit 15 still reserved

  constructor(
    width: number,
    height: number,
    terrainData: Uint8Array,
    private numLandTiles_: number,
  ) {
    this.mapFileLandTiles_ = numLandTiles_;
    if (terrainData.length !== width * height) {
      throw new Error(
        `Terrain data length ${terrainData.length} doesn't match dimensions ${width}x${height}`,
      );
    }
    this.width_ = width;
    this.height_ = height;
    this.terrain = terrainData;
    this.state = new Uint16Array(width * height);
    this.yToRef = new Int32Array(height);
    for (let y = 0; y < height; y++) {
      this.yToRef[y] = y * width;
    }
  }
  numTilesWithFallout(): number {
    return this._numTilesWithFallout;
  }

  ref(x: number, y: number): TileRef {
    if (!this.isValidCoord(x, y)) {
      throw new Error(`Invalid coordinates: ${x},${y}`);
    }
    return this.yToRef[y] + x;
  }

  isValidRef(ref: TileRef): boolean {
    return (
      Number.isInteger(ref) && ref >= 0 && ref < this.width_ * this.height_
    );
  }

  x(ref: TileRef): number {
    return ref % this.width_;
  }

  y(ref: TileRef): number {
    return (ref / this.width_) | 0;
  }

  cell(ref: TileRef): Cell {
    return new Cell(this.x(ref), this.y(ref));
  }

  width(): number {
    return this.width_;
  }
  height(): number {
    return this.height_;
  }
  numLandTiles(): number {
    return this.numLandTiles_;
  }

  isValidCoord(x: number, y: number): boolean {
    return (
      Number.isInteger(x) &&
      Number.isInteger(y) &&
      x >= 0 &&
      x < this.width_ &&
      y >= 0 &&
      y < this.height_
    );
  }

  // Terrain getters (immutable)
  isLand(ref: TileRef): boolean {
    return Boolean(this.terrain[ref] & (1 << GameMapImpl.IS_LAND_BIT));
  }

  isImpassable(ref: TileRef): boolean {
    return (
      this.isLand(ref) &&
      (this.terrain[ref] & GameMapImpl.MAGNITUDE_MASK) ===
        GameMapImpl.IMPASSABLE_MAGNITUDE
    );
  }

  isOceanShore(ref: TileRef): boolean {
    if (!this.isLand(ref)) {
      return false;
    }
    const w = this.width_;
    const x = ref % w;
    if (x !== 0 && this.isOcean(ref - 1)) return true;
    if (x !== w - 1 && this.isOcean(ref + 1)) return true;
    if (ref >= w && this.isOcean(ref - w)) return true;
    if (ref < (this.height_ - 1) * w && this.isOcean(ref + w)) return true;
    return false;
  }

  isOcean(ref: TileRef): boolean {
    return Boolean(this.terrain[ref] & (1 << GameMapImpl.OCEAN_BIT));
  }

  isShoreline(ref: TileRef): boolean {
    return Boolean(this.terrain[ref] & (1 << GameMapImpl.SHORELINE_BIT));
  }

  magnitude(ref: TileRef): number {
    return this.terrain[ref] & GameMapImpl.MAGNITUDE_MASK;
  }

  terrainByte(ref: TileRef): number {
    return this.terrain[ref];
  }

  private waterVersion_ = 0;
  waterVersion(): number {
    return this.waterVersion_;
  }

  // Not snapshotted: it keys caches of this map object only.
  private terrainVersion_ = 0;
  terrainVersion(): number {
    return this.terrainVersion_;
  }

  // Original terrain byte of every tile whose terrain changed (water nukes),
  // in first-edit order. Lets a snapshot store terrain as a diff against the
  // map file and verify the file it will be restored onto is the same one.
  //
  // Kept in typed arrays rather than a Map: a Map holds at most 2^24 entries,
  // fewer than the largest maps have tiles, and a long water-nuke game there
  // edits more tiles than that.
  private editedMask: Uint8Array | null = null; // one bit per tile
  private editTiles: Uint32Array = new Uint32Array(0);
  private editOriginal: Uint8Array = new Uint8Array(0);
  private editCount = 0;

  /** Tiles whose terrain may differ from the map file's, in first-edit order. */
  editedTerrainTiles(): Uint32Array {
    return this.editTiles.slice(0, this.editCount);
  }

  /**
   * Passable land tiles in the map file, before any terrain edits. Unlike
   * numLandTiles(), water nukes don't lower it, and a restored map gives the
   * same count as the live one.
   */
  mapFileLandTiles(): number {
    return this.mapFileLandTiles_;
  }

  private static isPassableLand(b: number): boolean {
    return (
      (b & (1 << GameMapImpl.IS_LAND_BIT)) !== 0 &&
      (b & GameMapImpl.MAGNITUDE_MASK) !== GameMapImpl.IMPASSABLE_MAGNITUDE
    );
  }

  /** Whether the tile's terrain may differ from the map file's. */
  isTerrainEdited(ref: TileRef): boolean {
    const mask = this.editedMask;
    return mask !== null && (mask[ref >>> 3] & (1 << (ref & 7))) !== 0;
  }

  private noteTerrainEdit(ref: TileRef): void {
    this.terrainVersion_++;
    const mask = (this.editedMask ??= new Uint8Array(
      (this.terrain.length + 7) >>> 3,
    ));
    const bit = 1 << (ref & 7);
    if ((mask[ref >>> 3] & bit) !== 0) return;
    mask[ref >>> 3] |= bit;
    const n = this.editCount;
    if (n === this.editTiles.length) {
      const capacity = Math.min(Math.max(1024, n * 2), this.terrain.length);
      const tiles = new Uint32Array(capacity);
      tiles.set(this.editTiles);
      this.editTiles = tiles;
      const original = new Uint8Array(capacity);
      original.set(this.editOriginal);
      this.editOriginal = original;
    }
    this.editTiles[n] = ref;
    this.editOriginal[n] = this.terrain[ref];
    this.editCount = n + 1;
  }

  setWater(ref: TileRef): void {
    if (!this.isLand(ref) || this.isImpassable(ref)) return;
    this.noteTerrainEdit(ref);
    this.waterVersion_++;
    this.terrain[ref] = 0; // Lake water: no land, no ocean, no shoreline, magnitude 0
    this.numLandTiles_--;
  }

  setShorelineBit(ref: TileRef): void {
    this.noteTerrainEdit(ref);
    this.terrain[ref] |= 1 << GameMapImpl.SHORELINE_BIT;
  }

  clearShorelineBit(ref: TileRef): void {
    this.noteTerrainEdit(ref);
    this.terrain[ref] &= ~(1 << GameMapImpl.SHORELINE_BIT);
  }

  setOcean(ref: TileRef): void {
    this.noteTerrainEdit(ref);
    this.terrain[ref] |= 1 << GameMapImpl.OCEAN_BIT;
  }

  setMagnitude(ref: TileRef, value: number): void {
    this.noteTerrainEdit(ref);
    this.terrain[ref] =
      (this.terrain[ref] & ~GameMapImpl.MAGNITUDE_MASK) |
      (value & GameMapImpl.MAGNITUDE_MASK);
  }

  setTerrainByte(ref: TileRef, value: number): void {
    const old = this.terrain[ref];
    if (old === value) return;
    this.noteTerrainEdit(ref);
    this.terrain[ref] = value;
    const landBit = 1 << GameMapImpl.IS_LAND_BIT;
    if (((old ^ value) & landBit) !== 0) this.waterVersion_++;
    // The map files count passable land only.
    const passable = (b: number) =>
      (b & landBit) !== 0 &&
      (b & GameMapImpl.MAGNITUDE_MASK) !== GameMapImpl.IMPASSABLE_MAGNITUDE;
    this.numLandTiles_ += Number(passable(value)) - Number(passable(old));
  }

  // State getters and setters (mutable)
  ownerID(ref: TileRef): number {
    return this.state[ref] & GameMapImpl.PLAYER_ID_MASK;
  }

  hasOwner(ref: TileRef): boolean {
    return this.ownerID(ref) !== 0;
  }

  setOwnerID(ref: TileRef, playerId: number): void {
    if (playerId > GameMapImpl.PLAYER_ID_MASK) {
      throw new Error(
        `Player ID ${playerId} exceeds maximum value ${GameMapImpl.PLAYER_ID_MASK}`,
      );
    }
    this.state[ref] =
      (this.state[ref] & ~GameMapImpl.PLAYER_ID_MASK) | playerId;
  }

  hasFallout(ref: TileRef): boolean {
    return Boolean(this.state[ref] & (1 << GameMapImpl.FALLOUT_BIT));
  }

  setFallout(ref: TileRef, value: boolean): void {
    const existingFallout = this.hasFallout(ref);
    if (value) {
      if (!existingFallout) {
        this._numTilesWithFallout++;
        this.state[ref] |= 1 << GameMapImpl.FALLOUT_BIT;
      }
    } else {
      if (existingFallout) {
        this._numTilesWithFallout--;
        this.state[ref] &= ~(1 << GameMapImpl.FALLOUT_BIT);
      }
    }
  }

  // True when the tile touches the map boundary or an impassable tile.
  // Impassable terrain acts like the map edge for enclosure checks: a
  // cluster hugging it cannot be "surrounded" from that side.
  isOnEdgeOfMap(ref: TileRef): boolean {
    const w = this.width_;
    const x = ref % w;
    if (x === 0 || x === w - 1 || ref < w || ref >= (this.height_ - 1) * w) {
      return true;
    }
    return (
      this.isImpassable(ref - 1) ||
      this.isImpassable(ref + 1) ||
      this.isImpassable(ref - w) ||
      this.isImpassable(ref + w)
    );
  }

  isBorder(ref: TileRef): boolean {
    const w = this.width_;
    const x = ref % w;
    const owner = this.ownerID(ref);
    if (x !== 0 && this.ownerID(ref - 1) !== owner) return true;
    if (x !== w - 1 && this.ownerID(ref + 1) !== owner) return true;
    if (ref >= w && this.ownerID(ref - w) !== owner) return true;
    if (ref < (this.height_ - 1) * w && this.ownerID(ref + w) !== owner) {
      return true;
    }
    return false;
  }

  hasDefenseBonus(ref: TileRef): boolean {
    return Boolean(this.state[ref] & (1 << GameMapImpl.DEFENSE_BONUS_BIT));
  }

  setDefenseBonus(ref: TileRef, value: boolean): void {
    if (value) {
      this.state[ref] |= 1 << GameMapImpl.DEFENSE_BONUS_BIT;
    } else {
      this.state[ref] &= ~(1 << GameMapImpl.DEFENSE_BONUS_BIT);
    }
  }

  // Helper methods
  isWater(ref: TileRef): boolean {
    return !this.isLand(ref);
  }

  isShore(ref: TileRef): boolean {
    return this.isLand(ref) && this.isShoreline(ref);
  }

  cost(ref: TileRef): number {
    return this.magnitude(ref) < 10 ? 2 : 1;
  }

  // if updating these magnitude values, also update
  // `mapgen/Thumbnail.ts` `thumbnailPixels`
  terrainType(ref: TileRef): TerrainType {
    if (this.isLand(ref)) {
      const magnitude = this.magnitude(ref);
      if (magnitude >= GameMapImpl.IMPASSABLE_MAGNITUDE)
        return TerrainType.Impassable;
      if (magnitude < 10) return TerrainType.Plains;
      if (magnitude < 20) return TerrainType.Highland;
      return TerrainType.Mountain;
    }
    return TerrainType.Ocean;
  }

  neighbors(ref: TileRef): TileRef[] {
    const neighbors: TileRef[] = [];
    const w = this.width_;
    const x = ref % w;

    if (ref >= w) neighbors.push(ref - w);
    if (ref < (this.height_ - 1) * w) neighbors.push(ref + w);
    if (x !== 0) neighbors.push(ref - 1);
    if (x !== w - 1) neighbors.push(ref + 1);

    return neighbors;
  }

  forEachNeighbor(ref: TileRef, callback: (neighbor: TileRef) => void): void {
    const w = this.width_;
    const x = ref % w;

    if (ref >= w) callback(ref - w);
    if (ref < (this.height_ - 1) * w) callback(ref + w);
    if (x !== 0) callback(ref - 1);
    if (x !== w - 1) callback(ref + 1);
  }

  neighbors4(ref: TileRef, out: TileRef[]): number {
    const w = this.width_;
    const x = ref % w;
    let n = 0;

    if (ref >= w) out[n++] = ref - w;
    if (ref < (this.height_ - 1) * w) out[n++] = ref + w;
    if (x !== 0) out[n++] = ref - 1;
    if (x !== w - 1) out[n++] = ref + 1;
    return n;
  }

  neighbors8(ref: TileRef, out: TileRef[]): number {
    const w = this.width_;
    const x = ref % w;
    const hasN = ref >= w;
    const hasS = ref < (this.height_ - 1) * w;
    let n = 0;

    if (x !== 0) {
      if (hasN) out[n++] = ref - 1 - w;
      out[n++] = ref - 1;
      if (hasS) out[n++] = ref - 1 + w;
    }
    if (hasN) out[n++] = ref - w;
    if (hasS) out[n++] = ref + w;
    if (x !== w - 1) {
      if (hasN) out[n++] = ref + 1 - w;
      out[n++] = ref + 1;
      if (hasS) out[n++] = ref + 1 + w;
    }
    return n;
  }

  forEachNeighborWithDiag(
    ref: TileRef,
    callback: (neighbor: TileRef) => void,
  ): void {
    const w = this.width_;
    const x = ref % w;
    const hasN = ref >= w;
    const hasS = ref < (this.height_ - 1) * w;

    if (x !== 0) {
      if (hasN) callback(ref - 1 - w);
      callback(ref - 1);
      if (hasS) callback(ref - 1 + w);
    }
    if (hasN) callback(ref - w);
    if (hasS) callback(ref + w);
    if (x !== w - 1) {
      if (hasN) callback(ref + 1 - w);
      callback(ref + 1);
      if (hasS) callback(ref + 1 + w);
    }
  }

  forEachTile(fn: (tile: TileRef) => void): void {
    for (let ref: TileRef = 0; ref < this.width_ * this.height_; ref++) {
      fn(ref);
    }
  }

  manhattanDist(c1: TileRef, c2: TileRef): number {
    return (
      Math.abs(this.x(c1) - this.x(c2)) + Math.abs(this.y(c1) - this.y(c2))
    );
  }
  euclideanDistSquared(c1: TileRef, c2: TileRef): number {
    const x = this.x(c1) - this.x(c2);
    const y = this.y(c1) - this.y(c2);
    return x * x + y * y;
  }
  forEachTileInCircle(
    tile: TileRef,
    radius: number,
    fn: (tile: TileRef, d2: number) => boolean | void,
  ): void {
    const cx = this.x(tile);
    const cy = this.y(tile);
    const r2 = radius * radius;
    const minX = Math.max(0, cx - radius);
    const maxX = Math.min(this.width_ - 1, cx + radius);
    const minY = Math.max(0, cy - radius);
    const maxY = Math.min(this.height_ - 1, cy + radius);
    for (let x = minX; x <= maxX; ++x) {
      const dx = x - cx;
      const dx2 = dx * dx;
      for (let y = minY; y <= maxY; ++y) {
        const dy = y - cy;
        const d2 = dx2 + dy * dy;
        if (d2 > r2) continue;
        if (fn(this.yToRef[y] + x, d2) === false) return;
      }
    }
  }
  circleSearch(
    tile: TileRef,
    radius: number,
    filter?: (tile: TileRef, d2: number) => boolean,
  ): Set<TileRef> {
    const center = { x: this.x(tile), y: this.y(tile) };
    const tiles: Set<TileRef> = new Set<TileRef>();
    const minX = Math.max(0, center.x - radius);
    const maxX = Math.min(this.width_ - 1, center.x + radius);
    const minY = Math.max(0, center.y - radius);
    const maxY = Math.min(this.height_ - 1, center.y + radius);
    for (let i = minX; i <= maxX; ++i) {
      for (let j = minY; j <= maxY; j++) {
        const t = this.yToRef[j] + i;
        const d2 = this.euclideanDistSquared(tile, t);
        if (d2 > radius * radius) continue;
        if (!filter || filter(t, d2)) {
          tiles.add(t);
        }
      }
    }
    return tiles;
  }
  private bumpBfsGeneration(): number {
    const totalTiles = this.width_ * this.height_;
    if (!this.bfsVisited || this.bfsVisited.length < totalTiles) {
      this.bfsVisited = new Uint16Array(totalTiles);
      this.bfsGen = 0;
    }
    this.bfsGen++;
    if (this.bfsGen === 0xffff) {
      this.bfsVisited.fill(0);
      this.bfsGen = 1;
    }
    return this.bfsGen;
  }

  private tryPushNeighbor(
    n: TileRef,
    gen: number,
    filter: (gm: GameMap, tile: TileRef) => boolean,
  ): void {
    if (this.bfsVisited![n] !== gen && filter(this, n)) {
      this.bfsVisited![n] = gen;
      this.bfsQueue.push(n);
    }
  }

  private expandNeighbors(
    curr: TileRef,
    gen: number,
    filter: (gm: GameMap, tile: TileRef) => boolean,
  ): void {
    const w = this.width_;
    const x = curr % w;
    if (curr >= w) this.tryPushNeighbor(curr - w, gen, filter);
    if (curr < (this.height_ - 1) * w)
      this.tryPushNeighbor(curr + w, gen, filter);
    if (x !== 0) this.tryPushNeighbor(curr - 1, gen, filter);
    if (x !== w - 1) this.tryPushNeighbor(curr + 1, gen, filter);
  }

  bfsSearch(
    tile: TileRef,
    filter: (gm: GameMap, tile: TileRef) => boolean,
    onVisit?: (tile: TileRef) => boolean | void,
  ): boolean {
    if (this.inBfs) {
      throw new Error("Re-entrant bfsSearch is not supported");
    }
    this.inBfs = true;
    try {
      if (!filter(this, tile)) return true;
      const gen = this.bumpBfsGeneration();
      const q = this.bfsQueue;
      q.length = 0;
      this.bfsVisited![tile] = gen;
      q.push(tile);

      let head = 0;
      while (head < q.length) {
        const curr = q[head++];
        if (onVisit && onVisit(curr) === false) return false;
        this.expandNeighbors(curr, gen, filter);
      }
      return true;
    } finally {
      this.bfsQueue.length = 0;
      this.inBfs = false;
    }
  }

  bfs(tile: TileRef, filter: (gm: GameMap, tile: TileRef) => boolean): TileSet {
    const result = new TileSet();
    this.bfsSearch(tile, filter, (t) => {
      result.add(t);
    });
    return result;
  }

  tileState(tile: TileRef): number {
    return this.state[tile];
  }

  tileStateBuffer(): Uint16Array {
    return this.state;
  }

  /**
   * Update a tile from a packed uint32:
   *   bits  0-15: tile state (owner, fallout, etc.)
   *   bits 16-23: terrain byte (land, ocean, shoreline, magnitude)
   */
  updateTile(tile: TileRef, packed: number): boolean {
    const state = packed & 0xffff;
    const terrainByte = (packed >>> 16) & 0xff;

    const existingFallout = this.hasFallout(tile);
    this.state[tile] = state;
    const newFallout = this.hasFallout(tile);
    if (existingFallout && !newFallout) {
      this._numTilesWithFallout--;
    }
    if (!existingFallout && newFallout) {
      this._numTilesWithFallout++;
    }

    // Update terrain if the packed value includes a terrain byte that differs
    const terrainChanged = this.terrain[tile] !== terrainByte;
    // Bumps waterVersion() on a land/water flip, as setWater() does, and
    // keeps the land count the worker's: passable land only.
    if (terrainChanged) this.setTerrainByte(tile, terrainByte);
    return terrainChanged;
  }

  /**
   * Position-weighted sum of the map file's terrain bytes. Additive so the
   * edited tiles can be swapped back to their original bytes without a
   * second pass.
   */
  // The map file never changes, so its hash is computed once.
  private pristineHashCache: number | null = null;

  private pristineHash(): number {
    this.pristineHashCache ??= this.computePristineHash();
    return this.pristineHashCache;
  }

  private computePristineHash(): number {
    const mix = (i: number, b: number) =>
      Math.imul(b + 1, Math.imul(i + 1, 0x9e3779b1) ^ 0x85ebca6b);
    let h = 0;
    const terrain = this.terrain;
    for (let i = 0; i < terrain.length; i++) h = (h + mix(i, terrain[i])) | 0;
    for (let i = 0; i < this.editCount; i++) {
      const ref = this.editTiles[i];
      h = (h - mix(ref, terrain[ref]) + mix(ref, this.editOriginal[i])) | 0;
    }
    return h >>> 0;
  }

  /**
   * Terrain as a diff against the map file, plus fallout and defense bits.
   * Owner bits are not stored: every player's ordered tile list already says
   * who owns what, and restore writes them from there.
   */
  snapshot(): GameMapState {
    const editTiles = this.editedTerrainTiles();
    const editCurrent = new Uint8Array(editTiles.length);
    for (let i = 0; i < editTiles.length; i++) {
      editCurrent[i] = this.terrain[editTiles[i]];
    }
    const fallout: TileRef[] = [];
    const defense: TileRef[] = [];
    const falloutMask = 1 << GameMapImpl.FALLOUT_BIT;
    const defenseMask = 1 << GameMapImpl.DEFENSE_BONUS_BIT;
    const state = this.state;
    for (let i = 0; i < state.length; i++) {
      const v = state[i];
      if (v & falloutMask) fallout.push(i);
      if (v & defenseMask) defense.push(i);
    }
    return {
      width: this.width_,
      height: this.height_,
      pristineHash: this.pristineHash(),
      editTiles,
      editOriginal: this.editOriginal.slice(0, this.editCount),
      editCurrent,
      fallout: Uint32Array.from(fallout),
      defense: Uint32Array.from(defense),
      numLandTiles: this.numLandTiles_,
      waterVersion: this.waterVersion_,
      numTilesWithFallout: this._numTilesWithFallout,
    };
  }

  /** Applies a snapshot to a map freshly loaded from the same map file. */
  restoreSnapshot(s: GameMapState): void {
    if (s.width !== this.width_ || s.height !== this.height_) {
      throw new Error(
        `snapshot map is ${s.width}x${s.height}, loaded map is ${this.width_}x${this.height_}`,
      );
    }
    if (this.editedMask !== null || this.state.some((v) => v !== 0)) {
      throw new Error("snapshot must be restored onto a freshly loaded map");
    }
    if (this.pristineHash() !== s.pristineHash) {
      throw new Error(
        "map file differs from the one the snapshot was taken on",
      );
    }
    const n = this.terrain.length;
    if (
      s.editOriginal.length !== s.editTiles.length ||
      s.editCurrent.length !== s.editTiles.length
    ) {
      throw new SnapshotError("terrain edit lists differ in length");
    }
    for (const list of [s.editTiles, s.fallout, s.defense]) {
      if (list.some((ref) => ref >= n)) {
        throw new SnapshotError("snapshot tile is off the map");
      }
    }
    if (
      s.numTilesWithFallout !== s.fallout.length ||
      new Set(s.fallout).size !== s.fallout.length
    ) {
      throw new SnapshotError("fallout count differs from the fallout tiles");
    }
    // Every edit that changes passability moves the land count with it
    // (setWater, setTerrainByte), so the stored count is exact.
    const passable = GameMapImpl.isPassableLand;
    let numLandTiles = this.numLandTiles_;
    s.editTiles.forEach((ref, i) => {
      if (this.terrain[ref] !== s.editOriginal[i]) {
        throw new Error(`terrain of tile ${ref} differs from the snapshot`);
      }
      numLandTiles +=
        Number(passable(s.editCurrent[i])) -
        Number(passable(this.terrain[ref]));
      this.noteTerrainEdit(ref);
      this.terrain[ref] = s.editCurrent[i];
    });
    if (s.numLandTiles !== numLandTiles) {
      throw new SnapshotError("land tile count differs from the terrain");
    }
    for (const ref of s.fallout)
      this.state[ref] |= 1 << GameMapImpl.FALLOUT_BIT;
    for (const ref of s.defense) {
      this.state[ref] |= 1 << GameMapImpl.DEFENSE_BONUS_BIT;
    }
    this.numLandTiles_ = s.numLandTiles;
    this.waterVersion_ = s.waterVersion;
    this._numTilesWithFallout = s.numTilesWithFallout;
  }
}

export const GameMapSnapshot = snapshotType({
  name: "GameMap",
  version: 1,
  schema: z.object({
    width: zInt(),
    height: zInt(),
    pristineHash: zInt(),
    editTiles: zTiles(),
    editOriginal: zBytes(),
    editCurrent: zBytes(),
    fallout: zTiles(),
    defense: zTiles(),
    numLandTiles: zInt(),
    waterVersion: zInt(),
    numTilesWithFallout: zInt(),
  }),
});

export type GameMapState = z.infer<typeof GameMapSnapshot.schema>;

export function euclDistFN(
  root: TileRef,
  dist: number,
  center: boolean = false,
): (gm: GameMap, tile: TileRef) => boolean {
  const dist2 = dist * dist;
  if (!center) {
    return (gm: GameMap, n: TileRef) =>
      gm.euclideanDistSquared(root, n) <= dist2;
  } else {
    return (gm: GameMap, n: TileRef) => {
      // shifts the root tile’s coordinates by -0.5 so that its “center”
      // center becomes the corner of four pixels rather than the middle of one pixel.
      // just makes things based off even pixels instead of odd. Used to use 9x9 icons now 10x10 icons etc...
      const rootX = gm.x(root) - 0.5;
      const rootY = gm.y(root) - 0.5;
      const dx = gm.x(n) - rootX;
      const dy = gm.y(n) - rootY;
      return dx * dx + dy * dy <= dist2;
    };
  }
}

export function manhattanDistFN(
  root: TileRef,
  dist: number,
  center: boolean = false,
): (gm: GameMap, tile: TileRef) => boolean {
  if (!center) {
    return (gm: GameMap, n: TileRef) => gm.manhattanDist(root, n) <= dist;
  } else {
    return (gm: GameMap, n: TileRef) => {
      const rootX = gm.x(root) - 0.5;
      const rootY = gm.y(root) - 0.5;
      const dx = Math.abs(gm.x(n) - rootX);
      const dy = Math.abs(gm.y(n) - rootY);
      return dx + dy <= dist;
    };
  }
}

export function rectDistFN(
  root: TileRef,
  dist: number,
  center: boolean = false,
): (gm: GameMap, tile: TileRef) => boolean {
  if (!center) {
    return (gm: GameMap, n: TileRef) => {
      const dx = Math.abs(gm.x(n) - gm.x(root));
      const dy = Math.abs(gm.y(n) - gm.y(root));
      return dx <= dist && dy <= dist;
    };
  } else {
    return (gm: GameMap, n: TileRef) => {
      const rootX = gm.x(root) - 0.5;
      const rootY = gm.y(root) - 0.5;
      const dx = Math.abs(gm.x(n) - rootX);
      const dy = Math.abs(gm.y(n) - rootY);
      return dx <= dist && dy <= dist;
    };
  }
}

function isInIsometricTile(
  center: { x: number; y: number },
  tile: { x: number; y: number },
  yOffset: number,
  distance: number,
): boolean {
  const dx = Math.abs(tile.x - center.x);
  const dy = Math.abs(tile.y - (center.y + yOffset));
  return dx + dy * 2 <= distance + 1;
}

export function isometricDistFN(
  root: TileRef,
  dist: number,
  center: boolean = false,
): (gm: GameMap, tile: TileRef) => boolean {
  if (!center) {
    return (gm: GameMap, n: TileRef) => gm.manhattanDist(root, n) <= dist;
  } else {
    return (gm: GameMap, n: TileRef) => {
      const rootX = gm.x(root) - 0.5;
      const rootY = gm.y(root) - 0.5;

      return isInIsometricTile(
        { x: rootX, y: rootY },
        { x: gm.x(n), y: gm.y(n) },
        0,
        dist,
      );
    };
  }
}

export function hexDistFN(
  root: TileRef,
  dist: number,
  center: boolean = false,
): (gm: GameMap, tile: TileRef) => boolean {
  if (!center) {
    return (gm: GameMap, n: TileRef) => {
      const dx = Math.abs(gm.x(n) - gm.x(root));
      const dy = Math.abs(gm.y(n) - gm.y(root));
      return dx <= dist && dy <= dist && dx + dy <= dist * 1.5;
    };
  } else {
    return (gm: GameMap, n: TileRef) => {
      const rootX = gm.x(root) - 0.5;
      const rootY = gm.y(root) - 0.5;
      const dx = Math.abs(gm.x(n) - rootX);
      const dy = Math.abs(gm.y(n) - rootY);
      return dx <= dist && dy <= dist && dx + dy <= dist * 1.5;
    };
  }
}

export function andFN(
  x: (gm: GameMap, tile: TileRef) => boolean,
  y: (gm: GameMap, tile: TileRef) => boolean,
): (gm: GameMap, tile: TileRef) => boolean {
  return (gm: GameMap, tile: TileRef) => x(gm, tile) && y(gm, tile);
}
