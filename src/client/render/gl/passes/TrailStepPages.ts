/**
 * TrailStepPages: TrailSteps on the graphics chip, for trail.frag.glsl.
 *
 * A picture with these numbers for every tile would take 200 MB on the largest map, and a
 * line is only on few of them. So the map is divided into squares, and only those with such
 * a line on them have a page: a square in a picture that starts small and grows as it fills
 * up. A small table says which page each square of the map has.
 *
 * When there is no page left, the tiles that came too late have a line as today until
 * there is one again.
 */

import type { TrailSteps } from "../../frame/TrailSteps";
import { createTexture2D } from "../utils/GlUtils";
import { TileScatterPass } from "./TileScatterPass";

/** Tiles each way in a page. */
export const PAGE_TILES = 32;
const PAGE_BITS = PAGE_TILES * PAGE_TILES;
/** Pages beside each other in the picture, which is then as wide as any chip can do. */
export const PAGES_ACROSS = 64;
const WIDTH = PAGES_ACROSS * PAGE_TILES;
/** Rows of pages at first and at most: 2 and 32 MB. */
const FIRST_ROWS = 8;
const MOST_ROWS = 128;
/**
 * While the page is hidden there are ticks, but no frames to send them in. With more
 * tiles than this, which take 3 or 4 MB, all are written again in the next frame.
 */
export const MOST_WAITING = 2 ** 18;

export class TrailStepPages {
  private readonly columns: number;
  /** For each square of the map the number of its page, from 1, or 0. */
  private readonly table: Uint16Array;
  private readonly tableScatter: TileScatterPass;
  private readonly scatter: TileScatterPass;
  readonly tableTex: WebGLTexture;
  private pagesTex: WebGLTexture;
  private pageRows = FIRST_ROWS;
  private mostRows: number;

  /** How many pages were ever taken, and those that are free again. */
  private taken = 0;
  private readonly free: number[] = [];
  /** The squares of the map that should have a page, when there was none left. */
  private readonly waiting = new Set<number>();
  /** For each page which of its tiles have a line, a bit for each, and how many. */
  private filled = new Uint32Array((this.capacity * PAGE_BITS) / 32);
  private counts = new Uint16Array(this.capacity);
  /** Whether everything has to be written again. */
  private isNew = true;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly mapW: number,
    mapH: number,
    private steps: TrailSteps,
    shared: TileScatterPass,
  ) {
    this.columns = Math.ceil(mapW / PAGE_TILES);
    const rows = Math.ceil(mapH / PAGE_TILES);
    this.table = new Uint16Array(this.columns * rows);
    const size = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || WIDTH;
    this.mostRows = Math.min(MOST_ROWS, Math.floor(size / PAGE_TILES));
    gl.activeTexture(gl.TEXTURE0);
    this.tableTex = createTexture2D(gl, {
      width: this.columns,
      height: rows,
      internalFormat: gl.R16UI,
      format: gl.RED_INTEGER,
      type: gl.UNSIGNED_SHORT,
      data: null,
    });
    this.pagesTex = this.makePicture();
    this.tableScatter = new TileScatterPass(
      gl,
      this.columns,
      rows,
      this.tableTex,
      1,
      shared,
    );
    this.scatter = new TileScatterPass(
      gl,
      WIDTH,
      this.height,
      this.pagesTex,
      2,
      shared,
    );
  }

  /** The picture with the pages. Another one after it has grown. */
  get texture(): WebGLTexture {
    return this.pagesTex;
  }

  private get height(): number {
    return this.pageRows * PAGE_TILES;
  }

  private get capacity(): number {
    return this.pageRows * PAGES_ACROSS;
  }

  /** Take the steps of another trail manager, if these are others. */
  use(steps: TrailSteps): void {
    if (steps !== this.steps) this.refresh(steps);
  }

  /** Take the tiles that changed in this tick. */
  update(): void {
    if (this.isNew) return;
    for (const ref of this.steps.changed) this.put(ref);
    for (const square of this.waiting) {
      if (this.free.length === 0) break;
      this.fill(square);
    }
    if (this.scatter.count > MOST_WAITING) this.refresh();
  }

  /** Write everything again in the next flush(), after a jump in the match. */
  refresh(steps = this.steps): void {
    this.steps = steps;
    this.isNew = true;
  }

  /** Write what changed. Leaves the screen as the target, and blending off. */
  flush(): void {
    if (this.isNew) {
      this.isNew = false;
      this.wipe();
      for (const ref of this.steps.refs()) this.put(ref);
    }
    this.scatter.flush();
    this.tableScatter.flush();
  }

  private wipe(): void {
    this.taken = 0;
    this.free.length = 0;
    this.waiting.clear();
    this.table.fill(0);
    this.filled.fill(0);
    this.counts.fill(0);
    for (const scatter of [this.scatter, this.tableScatter]) {
      scatter.clear();
      scatter.wipe();
    }
  }

  /** Queue all tiles of a square that had to wait for a page. */
  private fill(square: number): void {
    this.waiting.delete(square);
    const column = square % this.columns;
    const row = (square - column) / this.columns;
    const right = Math.min(this.mapW, (column + 1) * PAGE_TILES);
    for (let inY = 0; inY < PAGE_TILES; inY++) {
      const from = (row * PAGE_TILES + inY) * this.mapW;
      for (let x = column * PAGE_TILES; x < right; x++)
        if (this.steps.slotAt(from + x) > 0) this.put(from + x);
    }
  }

  /** Queue what a tile has now. */
  private put(ref: number): void {
    const slot = this.steps.slotAt(ref);
    const x = ref % this.mapW;
    const y = (ref - x) / this.mapW;
    const column = Math.floor(x / PAGE_TILES);
    const row = Math.floor(y / PAGE_TILES);
    const square = row * this.columns + column;
    if (this.table[square] === 0) {
      if (slot === 0 || this.waiting.has(square)) return;
      const page = this.takePage();
      if (page === 0) {
        this.waiting.add(square);
        return;
      }
      this.table[square] = page;
      this.tableScatter.push(column, row, page);
    }
    const page = this.table[square] - 1;
    const inX = x % PAGE_TILES;
    const inY = y % PAGE_TILES;
    this.scatter.push(
      (page % PAGES_ACROSS) * PAGE_TILES + inX,
      Math.floor(page / PAGES_ACROSS) * PAGE_TILES + inY,
      slot,
      this.steps.distanceAt(ref),
    );

    const word = (page * PAGE_BITS) / 32 + inY;
    const bit = 1 << inX;
    if (((this.filled[word] & bit) !== 0) === slot > 0) return;
    this.filled[word] ^= bit;
    this.counts[page] += slot > 0 ? 1 : -1;
    if (this.counts[page] > 0) return;
    // Every tile in it is 0 again, so another square can have it as it is.
    this.free.push(page + 1);
    this.table[square] = 0;
    this.tableScatter.push(column, row, 0);
  }

  /** The number of a page that is free, or 0 if there is none. */
  private takePage(): number {
    const page = this.free.pop();
    if (page !== undefined) return page;
    if (this.taken === this.capacity && !this.grow()) return 0;
    return ++this.taken;
  }

  /**
   * Make the picture twice as high, with what it has. Without the memory for that it stays
   * as it is from then on.
   */
  private grow(): boolean {
    if (this.pageRows >= this.mostRows) return false;
    const { gl, height, pageRows, pagesTex: old, filled, counts } = this;
    // Errors of before. A context that is lost has one each time, so not for ever.
    for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++);
    gl.activeTexture(gl.TEXTURE0);
    this.pageRows = Math.min(this.mostRows, 2 * pageRows);
    const picture = this.makePicture();
    if (gl.getError() !== gl.NO_ERROR) {
      gl.deleteTexture(picture);
      this.pageRows = this.mostRows = pageRows;
      return false;
    }
    this.filled = new Uint32Array((this.capacity * PAGE_BITS) / 32);
    this.filled.set(filled);
    this.counts = new Uint16Array(this.capacity);
    this.counts.set(counts);
    this.pagesTex = picture;
    this.scatter.moveTo(picture, this.height, height);
    gl.deleteTexture(old);
    return true;
  }

  private makePicture(): WebGLTexture {
    const { gl } = this;
    return createTexture2D(gl, {
      width: WIDTH,
      height: this.height,
      internalFormat: gl.RG16UI,
      format: gl.RG_INTEGER,
      type: gl.UNSIGNED_SHORT,
      data: null,
    });
  }

  dispose(): void {
    this.gl.deleteTexture(this.tableTex);
    this.gl.deleteTexture(this.pagesTex);
    this.tableScatter.dispose();
    this.scatter.dispose();
  }
}
