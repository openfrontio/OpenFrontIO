/**
 * The pages that hold how far along its path each tile of a nuke's line is. Whatever
 * happens, the shader has to find in them just what TrailSteps has.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { TrailSteps } from "../../../../src/client/render/frame/TrailSteps";
import type { TileScatterPass } from "../../../../src/client/render/gl/passes/TileScatterPass";
import {
  PAGE_TILES,
  PAGES_ACROSS,
  TrailStepPages,
} from "../../../../src/client/render/gl/passes/TrailStepPages";
import { fakeTrailGl } from "./NukeTrailFixtures";

/** What is in each texture, [x, y] to its values. */
const pictures = new Map<unknown, Map<string, number[]>>();

/**
 * A graphics chip that does what TileScatterPass really asks it for: it writes points into
 * the picture that is attached, copies one into another and wipes one.
 */
function pictureGl() {
  const { gl: base, state } = fakeTrailGl();
  const chip = { hasRoom: true };
  type Attached = { picture?: unknown };
  let attached: Attached | null = null;
  let texture: unknown = null;
  const buffers = new Map<unknown, Float32Array<ArrayBuffer>>();
  let buffer: unknown = null;
  let viewport: number[] = [];
  let mapSize: number[] = [];
  let error = "NO_ERROR";
  const strides = new Map<unknown, number>();
  const sizes = new Map<unknown, number[]>();
  let vao: unknown = null;
  const target = () => pictures.get(attached!.picture)!;
  const methods: Record<string, (...args: never[]) => unknown> = {
    bindTexture: (_: string, bound: unknown) => {
      texture = bound;
    },
    texImage2D: (...args: unknown[]) => {
      const [width, height] = args.slice(3) as number[];
      state.textures.push(`${width}x${height}`);
      if (!chip.hasRoom) {
        error = "OUT_OF_MEMORY";
        return;
      }
      pictures.set(texture, new Map());
      sizes.set(texture, [width, height]);
    },
    deleteTexture: (gone: object) => {
      pictures.delete(gone);
      state.live.delete(gone);
    },
    getError: () => {
      const last = error;
      error = "NO_ERROR";
      return last;
    },
    bindFramebuffer: (_: string, framebuffer: Attached | null) => {
      attached = framebuffer;
    },
    framebufferTexture2D: (...args: unknown[]) => {
      attached!.picture = args[3];
    },
    bindVertexArray: (bound: unknown) => {
      vao = bound;
    },
    vertexAttribPointer: (...args: unknown[]) => {
      strides.set(vao, (args[4] as number) / 4);
    },
    bindBuffer: (_: string, bound: unknown) => {
      buffer = bound;
    },
    bufferData: (_: string, from: Float32Array<ArrayBuffer>) => {
      buffers.set(buffer, from.slice());
    },
    bufferSubData: (_: string, at: number, from: Float32Array) => {
      buffers.get(buffer)!.set(from, at);
    },
    viewport: (...box: number[]) => {
      viewport = box;
    },
    uniform2f: (_: unknown, ...size: number[]) => {
      mapSize = size;
    },
    drawArrays: (_: string, _first: number, count: number) => {
      const size = sizes.get(attached!.picture)!;
      expect(viewport).toEqual([0, 0, ...size]);
      expect(mapSize).toEqual(size);
      const stride = strides.get(vao)!;
      const data = buffers.get(buffer)!;
      for (let i = 0; i < count; i++) {
        const [x, y, ...values] = data.slice(i * stride, (i + 1) * stride);
        expect(x < size[0] && y < size[1]).toBe(true);
        target().set(`${x},${y}`, values);
      }
    },
    copyTexSubImage2D: (...args: unknown[]) => {
      const [toX, toY, fromX, fromY, width, height] = args.slice(2) as number[];
      const into = pictures.get(texture)!;
      for (const [at, values] of target()) {
        const [x, y] = at.split(",").map(Number);
        if (x < fromX || y < fromY) continue;
        if (x >= fromX + width || y >= fromY + height) continue;
        into.set(`${x - fromX + toX},${y - fromY + toY}`, values);
      }
    },
    clearBufferuiv: (_: string, _buffer: number, values: number[]) => {
      expect(values).toEqual([0, 0, 0, 0]);
      target().clear();
    },
  };
  const gl = new Proxy(base, {
    get: (from, name: string) =>
      methods[name] ?? from[name as keyof WebGL2RenderingContext],
  });
  return { gl, state, chip };
}

const W = 5000;
const H = 2600;

beforeEach(() => {
  pictures.clear();
});

function make() {
  const { gl, state, chip } = pictureGl();
  const steps = new TrailSteps();
  const shared = {} as TileScatterPass;
  const pages = new TrailStepPages(gl, W, H, steps, shared);
  return {
    steps,
    pages,
    state,
    chip,
    /** A tick and a frame. */
    send() {
      pages.update();
      steps.clearChanged();
      pages.flush();
    },
    /** As trailStep() in the shader. */
    at(ref: number): number[] {
      const x = ref % W;
      const y = Math.floor(ref / W);
      const square = `${Math.floor(x / PAGE_TILES)},${Math.floor(y / PAGE_TILES)}`;
      const page = (pictures.get(pages.tableTex)!.get(square)?.[0] ?? 0) - 1;
      if (page < 0) return [0, 0];
      const atX = (page % PAGES_ACROSS) * PAGE_TILES + (x % PAGE_TILES);
      const atY = Math.floor(page / PAGES_ACROSS) * PAGE_TILES;
      const seen = pictures.get(pages.texture)!;
      return seen.get(`${atX},${atY + (y % PAGE_TILES)}`) ?? [0, 0];
    },
    has: (ref: number) => [steps.slotAt(ref), steps.distanceAt(ref)],
  };
}

describe("TrailStepPages", () => {
  it("has what TrailSteps has, while lines come, cross and go", () => {
    const h = make();
    let seed = 5;
    const random = (most: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return Math.floor((seed / 2 ** 31) * most);
    };
    const seen = new Set<number>();
    const lines: number[][] = [];
    let touched: number[] = [];
    for (let tick = 0; tick < 60; tick++) {
      // A line of 600 tiles on a slant, and every third tick an old one goes.
      const from = random(H - 300) * W + random(W - 600);
      const line = Array.from(
        { length: 600 },
        (_, i) => from + i + Math.floor(i / 2) * W,
      );
      line.forEach((ref, i) => h.steps.set(ref, 1 + (tick % 255), i));
      lines.push(line);
      const gone = tick % 3 === 2 ? lines.shift()! : [];
      for (const ref of gone) h.steps.set(ref, 0, 0);
      for (const ref of line) seen.add(ref);
      touched.push(...line, ...gone);
      // Now and then two ticks in one frame, and a jump in the match.
      if (tick % 7 === 3) {
        h.pages.update();
        h.steps.clearChanged();
        continue;
      }
      if (tick % 20 === 19) h.pages.refresh();
      h.send();
      // What changed, and now and then every tile that ever had a line.
      const wrong = (tick % 10 === 9 ? [...seen] : touched).filter((ref) => {
        const [slot, distance] = h.at(ref);
        const [rightSlot, rightDistance] = h.has(ref);
        return slot !== rightSlot || distance !== rightDistance;
      });
      expect(wrong).toEqual([]);
      touched = [];
    }
  });

  it("keeps the last boat and the longest way whole", () => {
    const h = make();
    h.steps.set(77, 1279, 41_234);
    h.steps.set(78, 1280, 70_000);
    h.send();
    expect(h.at(77)).toEqual([1279, 41_234]);
    // Further than any boat on any map: it stays at the most there can be.
    expect(h.at(78)).toEqual([1280, 65_535]);
  });

  it("has all of it after many ticks in a hidden page", () => {
    const h = make();
    for (let tick = 0; tick < 30; tick++) {
      for (let i = 0; i < 10_000; i++) h.steps.set(i, 1 + (tick % 2), tick);
      h.pages.update();
      h.steps.clearChanged();
    }
    h.pages.flush();
    for (const ref of [0, 5000, 9999]) expect(h.at(ref)).toEqual([2, 29]);
    h.steps.set(3, 9, 9);
    h.send();
    expect(h.at(3)).toEqual([9, 9]);
  });

  it("uses a page again once its line is gone", () => {
    const h = make();
    for (let i = 0; i < 3000; i++) {
      const ref = (i % 150) * PAGE_TILES + 40 * Math.floor(i / 150) * W;
      h.steps.set(ref, 1, i);
      h.send();
      h.steps.set(ref, 0, 0);
      h.send();
    }
    expect(h.state.textures).toEqual([
      `${Math.ceil(W / 32)}x${Math.ceil(H / 32)}`,
      "2048x256",
    ]);
  });

  it("grows, up to 32 MB, and then leaves out what comes too late", () => {
    const h = make();
    const columns = Math.floor(W / PAGE_TILES);
    const places = Array.from(
      { length: 9000 },
      (_, i) =>
        (i % columns) * PAGE_TILES + Math.floor(i / columns) * PAGE_TILES * W,
    );
    places.forEach((ref, i) => {
      h.steps.set(ref, 7, i);
      if (i % 500 === 499) h.send();
    });
    h.send();
    expect(h.state.textures.slice(1)).toEqual(
      [256, 512, 1024, 2048, 4096].map((height) => `2048x${height}`),
    );
    const found = places.filter((ref) => h.at(ref)[0] === 7);
    expect(found).toEqual(places.slice(0, 8192));
    for (const ref of found) expect(h.at(ref)).toEqual(h.has(ref));
    // When others go there is room again, and those that were left out come, also those
    // of their tiles that were there first.
    h.steps.set(places[8500] + 3, 9, 1);
    h.steps.set(places[8999], 0, 0);
    h.send();
    expect(h.at(places[8500] + 3)).toEqual([0, 0]);
    for (const ref of places.slice(0, 500)) h.steps.set(ref, 0, 0);
    h.send();
    const late = places.slice(8192).filter((ref) => h.at(ref)[0] > 0);
    expect(late).toHaveLength(500);
    for (const ref of places.slice(500, 1000)) h.steps.set(ref, 0, 0);
    h.send();
    for (const ref of [...places, places[8500] + 3])
      expect(h.at(ref)).toEqual(h.has(ref));
    expect(h.state.textures).toHaveLength(6);
  });

  it("keeps what it has when the chip has no memory for a larger picture", () => {
    const h = make();
    const at = (i: number) => (i % 150) * 32 + 32 * Math.floor(i / 150) * W;
    for (let i = 0; i < 512; i++) h.steps.set(at(i), 5, i);
    h.send();
    const { texture } = h.pages;
    const { size } = h.state.live;
    h.chip.hasRoom = false;
    for (let i = 512; i < 600; i++) h.steps.set(at(i), 5, i);
    h.send();
    expect(h.pages.texture).toBe(texture);
    expect(h.state.live.size).toBe(size);
    for (let i = 0; i < 600; i++)
      expect(h.at(at(i))).toEqual(i < 512 ? [5, i] : [0, 0]);
    // It doesn't try again, and uses the pages that it has.
    const made = h.state.textures.length;
    for (let i = 0; i < 88; i++) h.steps.set(at(i), 0, 0);
    h.send();
    expect(h.state.textures).toHaveLength(made);
    for (let i = 0; i < 600; i++) expect(h.at(at(i))).toEqual(h.has(at(i)));
  });

  it("takes the steps of another match", () => {
    const h = make();
    h.steps.set(5, 1, 2);
    h.send();
    const other = new TrailSteps();
    other.set(9, 3, 4);
    h.pages.use(other);
    h.pages.flush();
    expect(h.at(5)).toEqual([0, 0]);
    expect(h.at(9)).toEqual([3, 4]);
  });
});
