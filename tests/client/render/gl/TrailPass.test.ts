import { afterEach, describe, expect, it, vi } from "vitest";
import { FIRST_BOAT_SLOT } from "../../../../src/client/render/frame/TrailPaths";
import { TrailSteps } from "../../../../src/client/render/frame/TrailSteps";
import { TrailPass } from "../../../../src/client/render/gl/passes/TrailPass";
import type { RenderSettings } from "../../../../src/client/render/gl/RenderSettings";
import { fakeTrailGl } from "./NukeTrailFixtures";

describe("TrailPass uploads", () => {
  const W = 300;
  const TRAIL = { name: "trail" };

  function makePass(H = 200) {
    const { gl, state } = fakeTrailGl();
    const pass = new TrailPass(gl, W, H, TRAIL, {}, {}, {
      mapOverlay: {},
    } as RenderSettings);
    const trails = new Uint16Array(W * H);
    return {
      pass,
      trails,
      /** Tiles that got the value 5 in this tick, and the rows they are in. */
      tick(tiles: number[], withList = true) {
        for (const ref of tiles) trails[ref] = 5;
        const rows = tiles.map((ref) => Math.floor(ref / W));
        const [first, last] = [Math.min(...rows), Math.max(...rows)];
        pass.applyLiveDelta(trails, first, last, withList ? tiles : undefined);
      },
      /** A frame: the tiles that were sent, [x, y, value], and the rows, [first, how many]. */
      frame() {
        state.draws.length = 0;
        state.uploads.length = 0;
        pass.flushTexture();
        const tiles = state.draws.flatMap(({ data, count }) =>
          Array.from({ length: count }, (_, i) => [
            ...data.slice(3 * i, 3 * i + 3),
          ]),
        );
        return { tiles, rows: state.uploads.map((u) => [u.first, u.rows]) };
      },
    };
  }
  const NOTHING = { tiles: [], rows: [] };
  const WHOLE = { tiles: [], rows: [[0, 200]] };

  it("sends the tiles that changed, of all ticks since the last frame", () => {
    const h = makePass();
    h.tick([15, 199 * W + 25]);
    h.tick([35]);
    const tiles = [
      [15, 0, 5],
      [25, 199, 5],
      [35, 0, 5],
    ];
    expect(h.frame()).toEqual({ tiles, rows: [] });
    expect(h.frame()).toEqual(NOTHING);
  });

  it("never sends the rows between them, however many there are", () => {
    const h = makePass();
    // Two MIRVs at both ends of the map would be all of it.
    const refs = Array.from({ length: 9000 }, (_, i) =>
      i % 2 === 0 ? i : W * 200 - i,
    );
    h.tick(refs);
    const { tiles, rows } = h.frame();
    expect(rows).toEqual([]);
    expect(tiles).toEqual(refs.map((ref) => [ref % W, Math.floor(ref / W), 5]));
  });

  it("sends the whole map after a jump in the match, and no tiles from before", () => {
    const h = makePass();
    h.tick([15, 25]);
    h.pass.setLiveRef(h.trails);
    h.tick([35]);
    expect(h.frame()).toEqual(WHOLE);
    expect(h.frame()).toEqual(NOTHING);
    h.tick([45]);
    expect(h.frame()).toEqual({ tiles: [[45, 0, 5]], rows: [] });
  });

  it("sends the whole map once when too many wait in a hidden page", () => {
    const h = makePass();
    for (let tick = 0; tick < 50; tick++)
      h.tick(Array.from({ length: 900 }, (_, i) => tick * 900 + i));
    expect(h.frame()).toEqual(WHOLE);
    expect(h.frame()).toEqual(NOTHING);
  });

  it("keeps no more than 3 MB for a hidden page, however large the map is", () => {
    const H = 40_000;
    const h = makePass(H);
    const most = 2 ** 18;
    const many = (n: number) => Array.from({ length: n }, (_, i) => 7 * i);
    // That many fit, which is more than a dozen MIRVs in one frame.
    for (let i = 0; i < 4; i++) h.tick(many(most / 4));
    const { tiles, rows } = h.frame();
    expect([tiles.length, rows]).toEqual([most, []]);
    for (let i = 0; i < 4; i++) h.tick(many(most / 4));
    h.tick([5]);
    expect(h.frame()).toEqual({ tiles: [], rows: [[0, H]] });
    // And then only what changes again.
    h.tick([9]);
    expect(h.frame()).toEqual({ tiles: [[9, 0, 5]], rows: [] });
  });

  it("sends the rows for a caller that doesn't know the tiles", () => {
    const h = makePass();
    h.tick([10 * W, 20 * W], false);
    h.tick([30 * W], false);
    expect(h.frame()).toEqual({ tiles: [], rows: [[10, 21]] });
    expect(h.frame()).toEqual(NOTHING);
  });
});

describe("TrailPass with the boat wakes", () => {
  const W = 100;
  const H = 120;
  const CAMERA = new Float32Array(9);
  const textures = {
    trail: { name: "trail" },
    palette: { name: "palette" },
    effect: { name: "effect" },
  };

  function makePass() {
    const { gl, state } = fakeTrailGl();
    const pass = new TrailPass(
      gl,
      W,
      H,
      textures.trail,
      textures.palette,
      textures.effect,
      { mapOverlay: { trailAlpha: 0.5 } } as RenderSettings,
    );
    /** What a match starts with. */
    const made = { programs: state.programs, live: state.live.size };
    const trails = new Uint16Array(W * H);
    const steps = new TrailSteps();
    return {
      pass,
      state,
      made,
      trails,
      steps,
      /** A tick in which these tiles changed, or the rows when it isn't said which. */
      change(tiles?: number[], withSteps = true, rows = [0, 2]) {
        pass.applyLiveDelta(
          trails,
          rows[0],
          rows[1],
          tiles,
          withSteps ? steps : null,
        );
        steps.clearChanged();
      },
      /** A frame, and the draw call for the map. */
      draw() {
        state.draws.length = 0;
        state.uploads.length = 0;
        state.rows.length = 0;
        pass.draw(CAMERA);
        return state.draws[state.draws.length - 1];
      },
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("makes nothing more without such a trail", () => {
    const h = makePass();
    h.pass.setLiveRef(h.trails, null);
    h.draw();
    h.change([5, 205], false);
    h.draw();
    expect(h.state.programs).toBe(h.made.programs);
    expect(h.state.live.size).toBe(h.made.live);
    expect(h.state.textures).toEqual([]);
    expect(h.state.uploads).toEqual([]);
  });

  it("gets ready for one without waiting for a program", () => {
    const h = makePass();
    h.pass.setLiveRef(h.trails, null);
    h.draw();
    h.state.isDone = false;
    h.pass.setSteps(h.steps);
    // A table of squares and a first picture of pages, whatever the size of the map.
    expect(h.state.textures).toEqual(["4x4", "2048x256"]);
    expect(h.state.programs).toBe(h.made.programs);
    // Its shader is built from the next frame on, and the lines are as before.
    const { program } = h.draw();
    expect(h.state.programs).toBe(h.made.programs + 1);
    h.state.isDone = true;
    expect(h.draw().program).not.toBe(program);
    expect(h.state.programs).toBe(h.made.programs + 1);
  });

  it("always sends the distances tile by tile", () => {
    const h = makePass();
    h.steps.set(2 * W + 9, 1, 5);
    h.pass.setLiveRef(h.trails, h.steps);
    h.steps.clearChanged();
    const { units } = h.draw();
    const all = { texture: textures.trail, first: 0, rows: H };
    expect(h.state.uploads).toEqual([all]);
    expect(h.state.wipes).toBe(2);
    expect([...h.state.draws[0].data]).toEqual([9, 2, 1, 5]);
    // Its square of the map has the first page.
    expect([...h.state.draws[1].data]).toEqual([0, 0, 1]);
    expect(units[0]).toBe(textures.trail);

    // The lines go as rows when it isn't said which tiles changed. The distances never do.
    h.steps.set(7 * W + 4, 3, 77);
    h.change(undefined, true, [5, 9]);
    h.draw();
    expect(h.state.uploads).toEqual([{ ...all, first: 5, rows: 5 }]);
    expect(h.state.draws.length).toBe(2);
    expect([...h.state.draws[0].data]).toEqual([4, 7, 3, 77]);
    h.trails[7 * W + 4] = 9;
    h.steps.set(7 * W + 4, 2, 78);
    h.change([7 * W + 4]);
    h.draw();
    expect(h.state.uploads).toEqual([]);
    const [distances, lines, map] = h.state.draws;
    expect([...lines.data]).toEqual([4, 7, 9]);
    expect([...distances.data]).toEqual([4, 7, 2, 78]);
    expect(map.target).toBeNull();
    // The same program for both, and it is none of the map's.
    expect(distances.program).toBe(lines.program);
    expect(map.program).not.toBe(lines.program);
    expect(h.state.wipes).toBe(2);
  });

  it("draws all distances again after a jump in the match", () => {
    const h = makePass();
    h.pass.setLiveRef(h.trails, h.steps);
    h.steps.set(5, 1, 1);
    h.change([5]);
    // Before the next frame: what waits is out of date.
    h.steps.clear();
    h.steps.set(8, 2, 6);
    h.pass.setLiveRef(h.trails, h.steps);
    h.draw();
    expect(h.state.wipes).toBe(2);
    expect(h.state.draws.length).toBe(3);
    expect([...h.state.draws[0].data]).toEqual([8, 0, 2, 6]);
  });

  it("draws them with the distances once it can", () => {
    const h = makePass();
    h.pass.setLiveRef(h.trails, h.steps);
    const { units } = h.draw();
    for (const unit of [4, 5]) {
      expect(units[unit]).toBeInstanceOf(Object);
      expect(Object.values(textures)).not.toContain(units[unit]);
    }
    expect(units[4]).not.toBe(units[5]);
  });

  it("gets ready for boats with a wake, and keeps how far each has come", () => {
    const h = makePass();
    h.pass.setLiveRef(h.trails, null);
    h.pass.setBoatPaths([]);
    const plain = h.draw().program;
    expect(h.state.textures).toEqual([]);
    expect(h.state.programs).toBe(h.made.programs);
    // Their shader is there before the first boat.
    h.pass.setSteps(h.steps);
    expect(h.draw().program).not.toBe(plain);
    expect(h.state.textures).toEqual(["4x4", "2048x256"]);

    const slot = FIRST_BOAT_SLOT;
    h.pass.setBoatPaths([
      { slot, headDist: 4, end: 206 },
      { slot: slot + 2, headDist: 9.5, end: 315 },
      { slot: slot + 5000, headDist: 1, end: 3 }, // no room
    ]);
    const { units } = h.draw();
    expect(h.state.textures).toHaveLength(3);
    // And the tile it is on: the map is 100 tiles wide.
    expect(h.state.rows.map((row) => [...row])).toEqual([
      [4, 6, 2, 0, 0, 0, 0, 0, 9.5, 15, 3, 0],
    ]);
    expect(units[6]).toBe(h.state.uploads[0].texture);
    // Nothing moved, and then only the first did.
    h.pass.setBoatPaths([{ slot, headDist: 4, end: 206 }]);
    h.draw();
    expect(h.state.rows).toEqual([]);
    h.pass.setBoatPaths([{ slot, headDist: 5, end: 207 }]);
    h.draw();
    expect(h.state.rows.map((row) => [...row])).toEqual([[5, 7, 2, 0]]);
    // Another boat that has come as far, from somewhere else.
    h.pass.setBoatPaths([{ slot, headDist: 5, end: 300 }]);
    h.draw();
    expect(h.state.rows.map((row) => [...row])).toEqual([[5, 0, 3, 0]]);
    h.pass.dispose();
    expect(h.state.live.size).toBe(1);
  });

  it("sends the lines, the distances and the boats in one frame", () => {
    const h = makePass();
    h.pass.setLiveRef(h.trails, h.steps);
    h.draw();
    h.trails[9] = 7;
    h.steps.set(9, FIRST_BOAT_SLOT, 40);
    h.change([9]);
    h.pass.setBoatPaths([{ slot: FIRST_BOAT_SLOT, headDist: 41, end: 9 }]);
    const map = h.draw();
    const sent = h.state.draws
      .slice(0, -1)
      .map(({ data, count }, i) => [...data.slice(0, count * (i ? 3 : 4))]);
    expect(sent).toEqual([
      [9, 0, FIRST_BOAT_SLOT, 40],
      [0, 0, 1],
      [9, 0, 7],
    ]);
    expect(h.state.rows.map((row) => [...row])).toEqual([[41, 9, 0, 0]]);
    expect(map.target).toBeNull();
  });

  it("stays with the plain lines when the shader can't be built", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = makePass();
    const plain = h.draw().program;
    h.pass.setLiveRef(h.trails, h.steps);
    h.state.compiles = false;
    expect(h.draw().program).toBe(plain);
    h.state.compiles = true;
    const { programs } = h.state;
    expect(h.draw().program).toBe(plain);
    expect(h.state.programs).toBe(programs);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("survives a context that is lost in the middle of a tick", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = makePass();
    const plain = h.draw().program;
    h.state.lost = true;
    expect(() => h.change([5, 205])).not.toThrow();
    expect(h.draw().program).toBe(plain);
    expect(error).not.toHaveBeenCalled();
    h.state.lost = false;
    expect(h.draw().program).not.toBe(plain);
  });

  it("lets go of all it made, also halfway through a build", () => {
    for (const isDone of [true, false]) {
      const h = makePass();
      h.state.isDone = isDone;
      h.pass.setLiveRef(h.trails, h.steps);
      h.draw();
      expect(h.state.live.size).toBeGreaterThan(h.made.live);
      h.pass.dispose();
      // The corners of the map's own rectangle stay until the context goes (GlUtils).
      expect(h.state.live.size).toBe(1);
    }
  });
});
