import { GameMap } from "@openfront/engine-api/game/GameMap";
import { DebugSpan } from "../../utilities/DebugSpan";
import { PathFinder } from "../types";
import { AStar, AStarAdapter } from "./AStar";

export class AStarRail implements PathFinder<number> {
  private readonly aStar: AStar;
  private readonly components: RailComponents;

  constructor(gameMap: GameMap) {
    const adapter = new RailAdapter(gameMap);
    this.aStar = new AStar({ adapter });
    this.components = new RailComponents(gameMap);
  }

  findPath(from: number | number[], to: number): number[] | null {
    // A search with no path explores everything the start reaches before it
    // fails: a few milliseconds each on a large map, and a scenario's first
    // tick connects thousands of stations, many across straits.
    if (!this.components.mayConnect(from, to)) return null;
    return DebugSpan.wrap("AStar.Rail:findPath", () =>
      this.aStar.findPath(from, to),
    );
  }
}

const UNLABELED = -2;
const IMPASSABLE = -1;

/**
 * Labels the tiles RailAdapter's steps join, so a search that can't succeed
 * is answered without running it. Two passable tiles share a label when a
 * step joins them in either direction, so the tiles a search connects always
 * do. Impassable tiles get none: a search never steps out of one, so a start
 * there reaches nothing, though a goal there can still be stepped into.
 * Relabels after any terrain write.
 */
class RailComponents {
  private labels: Int32Array | null = null;
  private version = -1;

  constructor(private readonly gameMap: GameMap) {}

  /** False only when the search would find no path. */
  mayConnect(from: number | number[], to: number): boolean {
    const labels = this.current();
    const goal = labels[to];
    if (goal === IMPASSABLE) return true;
    if (Array.isArray(from)) return from.some((f) => labels[f] === goal);
    return labels[from] === goal;
  }

  private current(): Int32Array {
    const version = this.gameMap.terrainVersion();
    if (this.labels === null || this.version !== version) {
      this.labels = DebugSpan.wrap("AStar.Rail:components", () =>
        this.label(this.labels),
      );
      this.version = version;
    }
    return this.labels;
  }

  private label(reuse: Int32Array | null): Int32Array {
    const map = this.gameMap;
    const width = map.width();
    const numTiles = width * map.height();
    const labels = reuse ?? new Int32Array(numTiles);
    for (let t = 0; t < numTiles; t++) {
      labels[t] = map.isImpassable(t) ? IMPASSABLE : UNLABELED;
    }
    // A step between two passable tiles is allowed one way or the other
    // unless both are water and neither is shoreline.
    const open = (t: number) => !map.isWater(t) || map.isShoreline(t);
    const queue = new Int32Array(numTiles);
    let label = 0;
    let tail = 0;
    const visit = (tile: number, tileOpen: boolean) => {
      if (labels[tile] !== UNLABELED) return;
      if (!tileOpen && !open(tile)) return;
      labels[tile] = label;
      queue[tail++] = tile;
    };
    for (let seed = 0; seed < numTiles; seed++) {
      if (labels[seed] !== UNLABELED) continue;
      label++;
      labels[seed] = label;
      queue[0] = seed;
      let head = 0;
      tail = 1;
      while (head < tail) {
        const tile = queue[head++];
        const tileOpen = open(tile);
        const x = tile % width;
        if (tile >= width) visit(tile - width, tileOpen);
        if (tile < numTiles - width) visit(tile + width, tileOpen);
        if (x !== 0) visit(tile - 1, tileOpen);
        if (x !== width - 1) visit(tile + 1, tileOpen);
      }
    }
    return labels;
  }
}

// Exported for tests only
export class RailAdapter implements AStarAdapter {
  private readonly gameMap: GameMap;
  private readonly width: number;
  private readonly height: number;
  private readonly _numNodes: number;
  private readonly waterPenalty = 5;
  private readonly heuristicWeight = 2;
  private readonly directionChangePenalty = 3;

  constructor(gameMap: GameMap) {
    this.gameMap = gameMap;
    this.width = gameMap.width();
    this.height = gameMap.height();
    this._numNodes = this.width * this.height;
  }

  numNodes(): number {
    return this._numNodes;
  }

  maxNeighbors(): number {
    return 4;
  }

  maxPriority(): number {
    const maxCost = 1 + this.waterPenalty + this.directionChangePenalty;
    return this.heuristicWeight * (this.width + this.height) * maxCost;
  }

  neighbors(node: number, buffer: Int32Array): number {
    let count = 0;
    const x = node % this.width;
    const fromShoreline = this.gameMap.isShoreline(node);
    const isImpassable = this.gameMap.isImpassable(node);

    if (node >= this.width) {
      const n = node - this.width;
      if (this.isTraversable(n, fromShoreline, isImpassable))
        buffer[count++] = n;
    }
    if (node < this._numNodes - this.width) {
      const n = node + this.width;
      if (this.isTraversable(n, fromShoreline, isImpassable))
        buffer[count++] = n;
    }
    if (x !== 0) {
      const n = node - 1;
      if (this.isTraversable(n, fromShoreline, isImpassable))
        buffer[count++] = n;
    }
    if (x !== this.width - 1) {
      const n = node + 1;
      if (this.isTraversable(n, fromShoreline, isImpassable))
        buffer[count++] = n;
    }

    return count;
  }

  private isTraversable(
    to: number,
    fromShoreline: boolean,
    isImpassable: boolean,
  ): boolean {
    if (isImpassable) return false;
    const toWater = this.gameMap.isWater(to);
    if (!toWater) return true;
    return fromShoreline || this.gameMap.isShoreline(to);
  }

  cost(from: number, to: number, prev?: number): number {
    const penalized = this.gameMap.isWater(to) || this.gameMap.isShoreline(to);
    let c = penalized ? 1 + this.waterPenalty : 1;

    if (prev !== undefined) {
      const d1 = from - prev;
      const d2 = to - from;
      if (d1 !== d2) {
        c += this.directionChangePenalty;
      }
    }

    return c;
  }

  heuristic(node: number, goal: number): number {
    const nx = node % this.width;
    const ny = (node / this.width) | 0;
    const gx = goal % this.width;
    const gy = (goal / this.width) | 0;
    return this.heuristicWeight * (Math.abs(nx - gx) + Math.abs(ny - gy));
  }
}
