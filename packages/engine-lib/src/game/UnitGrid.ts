import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { PlayerID, UnitType } from "@openfront/engine-api/game/GameTypes";
import { UnitLike, UnitPredicate } from "@openfront/engine-api/game/ReadViews";
import { SnapshotError } from "../snapshot/SnapshotType";

export class UnitGrid<U extends UnitLike = UnitLike> {
  private grid: Map<UnitType, Set<U>>[][];
  private readonly cellSize = 100;

  constructor(private gm: GameMap) {
    this.grid = Array(Math.ceil(gm.height() / this.cellSize))
      .fill(null)
      .map(() =>
        Array(Math.ceil(gm.width() / this.cellSize))
          .fill(null)
          .map(() => new Map<UnitType, Set<U>>()),
      );
  }

  /**
   * Per cell (row-major), each type's units in set order. Entry order decides
   * query result order, and it is not derivable from the units themselves.
   */
  snapshot(unitRef: (u: U) => number): [UnitType, number[]][][] {
    const out: [UnitType, number[]][][] = [];
    for (const row of this.grid) {
      for (const cell of row) {
        const entries: [UnitType, number[]][] = [];
        for (const [type, units] of cell) {
          entries.push([type, [...units].map((u) => unitRef(u))]);
        }
        out.push(entries);
      }
    }
    return out;
  }

  restoreSnapshot(
    cells: [UnitType, number[]][][],
    /** Null drops the entry. */
    unit: (ref: number) => U | null,
  ): void {
    const width = this.grid[0]?.length ?? 0;
    if (cells.length !== this.grid.length * width) {
      throw new SnapshotError(`unit grid has ${cells.length} cells`);
    }
    cells.forEach((entries, i) => {
      const [x, y] = [i % width, Math.floor(i / width)];
      const cell = this.grid[y][x];
      for (const [type, refs] of entries) {
        const kept = refs.map(unit).filter((u): u is U => u !== null);
        const units = new Set(kept);
        // Each unit sits under its own type, in the cell of its tile.
        for (const u of units) {
          const tile = u.tile();
          const [gridX, gridY] = this.getGridCoords(
            this.gm.x(tile),
            this.gm.y(tile),
          );
          if (u.type() !== type || gridX !== x || gridY !== y) {
            throw new SnapshotError(`unit grid misplaces a ${u.type()}`);
          }
        }
        if (cell.has(type) || units.size !== kept.length) {
          throw new SnapshotError("unit grid lists a unit twice");
        }
        cell.set(type, units);
      }
    });
  }

  // Get grid coordinates from pixel coordinates
  private getGridCoords(x: number, y: number): [number, number] {
    return [Math.floor(x / this.cellSize), Math.floor(y / this.cellSize)];
  }

  // Add a unit to the grid
  addUnit(unit: U) {
    const tile = unit.tile();
    const [gridX, gridY] = this.getGridCoords(this.gm.x(tile), this.gm.y(tile));

    if (this.isValidCell(gridX, gridY)) {
      const unitSet = this.grid[gridY][gridX].get(unit.type());
      if (unitSet !== undefined) {
        unitSet.add(unit);
      } else {
        this.grid[gridY][gridX].set(unit.type(), new Set<U>([unit]));
      }
    }
  }

  // Remove a unit from the grid
  removeUnit(unit: U) {
    const tile = unit.tile();
    this.removeUnitByTile(unit, tile);
  }

  removeUnitByTile(unit: U, tile: TileRef) {
    const [gridX, gridY] = this.getGridCoords(this.gm.x(tile), this.gm.y(tile));

    if (this.isValidCell(gridX, gridY)) {
      const unitSet = this.grid[gridY][gridX].get(unit.type());
      if (unitSet !== undefined) {
        unitSet.delete(unit);
      }
    }
  }

  /**
   * Move an unit to its new cell if it changed
   */
  updateUnitCell(unit: U) {
    const newTile = unit.tile();
    const oldTile = unit.lastTile();
    if (newTile === oldTile) return;
    // Runs on every unit move (hundreds of ships a tick): compare cells without
    // allocating the coordinate tuples.
    const cs = this.cellSize;
    const gridX = Math.floor(this.gm.x(oldTile) / cs);
    const gridY = Math.floor(this.gm.y(oldTile) / cs);
    const newGridX = Math.floor(this.gm.x(newTile) / cs);
    const newGridY = Math.floor(this.gm.y(newTile) / cs);
    if (gridX !== newGridX || gridY !== newGridY) {
      this.removeUnitByTile(unit, oldTile);
      this.addUnit(unit);
    }
  }

  private isValidCell(gridX: number, gridY: number): boolean {
    return (
      gridX >= 0 &&
      gridX < this.grid[0].length &&
      gridY >= 0 &&
      gridY < this.grid.length
    );
  }

  // Compute the exact cells in range of tile
  private getCellsInRange(tile: TileRef, range: number) {
    const x = this.gm.x(tile);
    const y = this.gm.y(tile);
    const cellSize = this.cellSize;
    const [gridX, gridY] = this.getGridCoords(x, y);
    const startGridX = Math.max(
      0,
      gridX - Math.ceil((range - (x % cellSize)) / cellSize),
    );
    const endGridX = Math.min(
      this.grid[0].length - 1,
      gridX + Math.ceil((range - (cellSize - (x % cellSize))) / cellSize),
    );
    const startGridY = Math.max(
      0,
      gridY - Math.ceil((range - (y % cellSize)) / cellSize),
    );
    const endGridY = Math.min(
      this.grid.length - 1,
      gridY + Math.ceil((range - (cellSize - (y % cellSize))) / cellSize),
    );

    return { startGridX, endGridX, startGridY, endGridY };
  }

  private squaredDistanceFromTile(unit: U, tile: TileRef): number {
    const x = this.gm.x(tile);
    const y = this.gm.y(tile);
    const tileX = this.gm.x(unit.tile());
    const tileY = this.gm.y(unit.tile());
    const dx = tileX - x;
    const dy = tileY - y;
    const distSquared = dx * dx + dy * dy;
    return distSquared;
  }

  // Get all units within range of a point
  // Returns [unit, distanceSquared] pairs for efficient filtering
  nearbyUnits(
    tile: TileRef,
    searchRange: number,
    types: readonly UnitType[] | UnitType,
    predicate?: UnitPredicate,
    includeUnderConstruction: boolean = false,
  ): Array<{ unit: U; distSquared: number }> {
    const nearby: Array<{ unit: U; distSquared: number }> = [];
    const gm = this.gm;
    const x = gm.x(tile);
    const y = gm.y(tile);
    const { startGridX, endGridX, startGridY, endGridY } = this.getCellsInRange(
      tile,
      searchRange,
    );
    const rangeSquared = searchRange * searchRange;

    if (Array.isArray(types)) {
      for (let cy = startGridY; cy <= endGridY; cy++) {
        for (let cx = startGridX; cx <= endGridX; cx++) {
          const cell = this.grid[cy][cx];
          for (const type of types) {
            const unitSet = cell.get(type);
            if (unitSet === undefined) continue;
            for (const unit of unitSet) {
              if (!unit.isActive()) continue;
              // Exclude units under construction by default (e.g., defense posts being built)
              // But include them for spacing checks
              if (!includeUnderConstruction && unit.isUnderConstruction())
                continue;
              const unitTile = unit.tile();
              const dx = gm.x(unitTile) - x;
              const dy = gm.y(unitTile) - y;
              const distSquared = dx * dx + dy * dy;
              if (distSquared > rangeSquared) continue;
              const value = { unit, distSquared };
              if (predicate !== undefined && !predicate(value)) continue;
              nearby.push(value);
            }
          }
        }
      }
      return nearby;
    }

    const type = types;
    for (let cy = startGridY; cy <= endGridY; cy++) {
      for (let cx = startGridX; cx <= endGridX; cx++) {
        const unitSet = this.grid[cy][cx].get(type as UnitType);
        if (unitSet === undefined) continue;
        for (const unit of unitSet) {
          if (!unit.isActive()) continue;
          // Exclude units under construction by default (e.g., defense posts being built)
          // But include them for spacing checks
          if (!includeUnderConstruction && unit.isUnderConstruction()) continue;
          const unitTile = unit.tile();
          const dx = gm.x(unitTile) - x;
          const dy = gm.y(unitTile) - y;
          const distSquared = dx * dx + dy * dy;
          if (distSquared > rangeSquared) continue;
          const value = { unit, distSquared };
          if (predicate !== undefined && !predicate(value)) continue;
          nearby.push(value);
        }
      }
    }
    return nearby;
  }

  private unitIsInRange(
    unit: U,
    tile: TileRef,
    rangeSquared: number,
    playerId?: PlayerID,
    includeUnderConstruction: boolean = false,
  ): boolean {
    if (!unit.isActive()) {
      return false;
    }
    // Exclude units under construction by default (e.g., defense posts being built)
    // But include them for spacing checks
    if (!includeUnderConstruction && unit.isUnderConstruction()) {
      return false;
    }
    if (playerId !== undefined && unit.owner().id() !== playerId) {
      return false;
    }
    const distSquared = this.squaredDistanceFromTile(unit, tile);
    return distSquared <= rangeSquared;
  }

  // Return true if it finds an owned specific unit in range
  hasUnitNearby(
    tile: TileRef,
    searchRange: number,
    type: UnitType,
    playerId?: PlayerID,
    includeUnderConstruction: boolean = false,
  ): boolean {
    const { startGridX, endGridX, startGridY, endGridY } = this.getCellsInRange(
      tile,
      searchRange,
    );
    const rangeSquared = searchRange * searchRange;
    for (let cy = startGridY; cy <= endGridY; cy++) {
      for (let cx = startGridX; cx <= endGridX; cx++) {
        const unitSet = this.grid[cy][cx].get(type);
        if (unitSet === undefined) continue;
        for (const unit of unitSet) {
          if (
            this.unitIsInRange(
              unit,
              tile,
              rangeSquared,
              playerId,
              includeUnderConstruction,
            )
          ) {
            return true;
          }
        }
      }
    }
    return false;
  }

  // Return true if any unit of the given types matches the predicate
  anyUnitNearby(
    tile: TileRef,
    searchRange: number,
    types: readonly UnitType[],
    predicate: (unit: U) => boolean,
    playerId?: PlayerID,
    includeUnderConstruction: boolean = false,
  ): boolean {
    const { startGridX, endGridX, startGridY, endGridY } = this.getCellsInRange(
      tile,
      searchRange,
    );
    const rangeSquared = searchRange * searchRange;
    for (let cy = startGridY; cy <= endGridY; cy++) {
      for (let cx = startGridX; cx <= endGridX; cx++) {
        for (const type of types) {
          const unitSet = this.grid[cy][cx].get(type);
          if (unitSet === undefined) continue;
          for (const unit of unitSet) {
            if (
              !this.unitIsInRange(
                unit,
                tile,
                rangeSquared,
                playerId,
                includeUnderConstruction,
              )
            ) {
              continue;
            }
            if (predicate(unit)) {
              return true;
            }
          }
        }
      }
    }
    return false;
  }
}
