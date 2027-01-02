/**
 * The moving boat wakes: the cells and pictures that WakePass gives the graphics card,
 * and its pixel shader run in JavaScript over them. fixtures/makeWakePatterns.py made
 * wake-patterns.json from films of the wakes as designed.
 */

import {
  effectStyle,
  WAKE_STYLES,
  type WakeStyle,
} from "@openfront/shared/EffectSettings";
import { describe, expect, it, vi } from "vitest";
import { effectLimits } from "../../../../src/client/cosmetic-preview/checks";
import {
  type BoatPathUse,
  type TrailPath,
  TrailPaths,
  WAKE_TILES,
} from "../../../../src/client/render/frame/TrailPaths";
import {
  gradientWakeLimits,
  transitionWakeColor,
  widestPlait,
  widestScales,
} from "../../../../src/client/render/gl/passes/fx-pass/BlastLimits";
import { WakeCells } from "../../../../src/client/render/gl/passes/wake/WakeCells";
import {
  drawWake,
  isMovingWake,
  NEAR_ZOOM,
  SOFT_BIT,
  WAKE_COLUMNS,
  WAKE_ROWS,
  type WakeLook,
  wakeReach,
  wakeWave,
} from "../../../../src/client/render/gl/passes/wake/WakePatterns";
import { WakePass } from "../../../../src/client/render/gl/passes/WakePass";
import renderSettings from "../../../../src/client/render/gl/render-settings.json";
import { GPURenderer } from "../../../../src/client/render/gl/Renderer";
import {
  createRenderSettings,
  type RenderSettings,
} from "../../../../src/client/render/gl/RenderSettings";
import {
  EFFECT_PALETTE_BLOCKS,
  getPaletteSize,
  MAX_TRAIL_COLORS,
} from "../../../../src/client/render/gl/utils/ColorUtils";
import type { PaletteEffectAttributes } from "../../../../src/client/render/gl/utils/EffectPalette";
import { writePlayerEffects } from "../../../../src/client/render/gl/utils/PlayerPalette";
import { boatWakeStill } from "../../../../src/client/render/preview/BoatWakeStill";
import {
  UT_TRANSPORT,
  type UnitState,
} from "../../../../src/client/render/types";
import { placesOf } from "../../WakeStillPlaces";
import films from "./fixtures/wake-patterns.json";
import { pixelShader } from "./runBlastShader";

// The real one, which also counts.
vi.mock(
  "../../../../src/client/render/gl/passes/wake/WakePatterns",
  async (original) => {
    const real =
      await original<
        typeof import("../../../../src/client/render/gl/passes/wake/WakePatterns")
      >();
    return { ...real, drawWake: vi.fn(real.drawWake) };
  },
);

const MAP = 200;
const MOVING = WAKE_STYLES.filter(isMovingWake);
const WITH_GLOW: readonly WakeStyle[] = [
  ...(["wakeTransition", "wakePaddles", "wakeFoamBeads"] as const),
  ...(["wakeScales", "wakeEddies", "wakePlait"] as const),
];
/** Red tells which colour it is: the first is 1/16. */
const COLORS = Array.from({ length: 8 }, (_, i) => {
  const red = (16 * (i + 1)).toString(16).padStart(2, "0");
  return `#${red}4080`;
});
const colorNumber = (red: number) => Math.round((red * 255) / 16) - 1;

const settingsOf = (style: WakeStyle) =>
  effectStyle("transportShipTrail", style)!.settings;
const defaultsOf = (style: WakeStyle) =>
  Object.fromEntries(
    settingsOf(style).map((s) => [s.key, s.default as number]),
  );

const wake = (style: WakeStyle, colorCount = 4, own: object = {}) =>
  ({
    type: style,
    colors: COLORS.slice(0, colorCount),
    ...defaultsOf(style),
    ...own,
  }) as unknown as PaletteEffectAttributes;

/** The effect palette with the wake of each owner, and whose boats have a path. */
function palette(wakes: Record<number, PaletteEffectAttributes>) {
  const rows = MAX_TRAIL_COLORS * EFFECT_PALETTE_BLOCKS;
  const effects = new Float32Array(getPaletteSize() * rows * 4);
  const uses: Record<number, BoatPathUse | null> = {};
  const sink = {
    setNukeTrailSpiral: () => {},
    clearNukeTrailSpiral: () => {},
    setBoatTrailPath: (id: number, use: BoatPathUse | null) => {
      uses[id] = use;
    },
  };
  for (const [id, attributes] of Object.entries(wakes)) {
    const given = { transportShipTrail: attributes };
    writePlayerEffects(
      effects,
      Number(id),
      (type) => given[type as keyof typeof given],
      sink,
      true,
    );
  }
  return { effects, uses };
}

/** The path of a boat that came straight to (x, y), at a tile a tick. */
function straightPath(
  ownerID: number,
  x = 100.5,
  y = 100.5,
  degrees = 0,
): TrailPath<true> {
  const dirX = Math.cos((degrees * Math.PI) / 180);
  const dirY = Math.sin((degrees * Math.PI) / 180);
  const samples: number[] = [];
  for (let back = 22; back >= 0; back -= 0.5)
    samples.push(x - dirX * back, y - dirY * back, -dirY, dirX, 30 - back);
  return {
    id: ownerID,
    serial: ownerID,
    ownerID,
    slot: 256,
    look: true,
    headDist: 30,
    travelled: 30,
    end: 0,
    gone: false,
    speed: 1,
    headingX: dirX,
    headingY: dirY,
    ticks: 0,
    sampleCount: samples.length / 5,
    aheadCount: 0,
    samples: new Float32Array(samples),
  };
}

/** What a graphics card does with the shader. */
interface Card {
  /** Whether it is done building. Left out, the browser can't tell. */
  isDone?: () => boolean;
  refuses?: boolean;
  isLost?: boolean;
}

/** A WebGL context that keeps what is uploaded and drawn. */
function fakeGl(card: Card = {}) {
  const uniforms: Record<string, unknown> = {};
  const state = {
    uniforms,
    sources: [] as string[],
    /** aPlace and aOwner of each cell. */
    places: new Float32Array(),
    /** aColor of each cell. */
    colors: new Uint8Array(),
    /** The arguments of each upload to a texture. */
    uploads: [] as unknown[][],
    /** How many cells each draw call was for. */
    draws: [] as number[],
    /** What was made and not deleted. */
    alive: new Set<unknown>(),
  };
  const setUniform = (name: string, ...values: unknown[]) => {
    uniforms[name] = values.length === 1 ? values[0] : values;
  };
  const known: Record<string, unknown> = {
    isContextLost: () => card.isLost === true,
    getExtension: () =>
      card.isDone ? { COMPLETION_STATUS_KHR: "done" } : null,
    getProgramParameter: (_: unknown, what: string) =>
      what === "done" ? card.isDone!() : !card.refuses && !card.isLost,
    getShaderParameter: () => !card.refuses && !card.isLost,
    getUniformLocation: (_: unknown, name: string) => name,
    shaderSource: (_: unknown, source: string) => state.sources.push(source),
    uniform1f: setUniform,
    uniform1i: setUniform,
    uniform2i: setUniform,
    uniformMatrix3fv: (name: string, _: boolean, value: unknown) =>
      setUniform(name, value),
    bufferData: (_: unknown, data: Float32Array | Uint8Array) => {
      if (data instanceof Float32Array) state.places = data.slice();
      else state.colors = data.slice();
    },
    texSubImage2D: (...args: unknown[]) => state.uploads.push(args),
    drawArraysInstanced: (...[, , , count]: number[]) =>
      state.draws.push(count),
  };
  const gl = new Proxy(known, {
    get(target, name: string) {
      if (name in target) return target[name];
      if (/^TEXTURE\d+$/.test(name)) return Number(name.slice(7));
      if (/^[A-Z\d_]+$/.test(name)) return name;
      if (name.startsWith("create"))
        return () => {
          const made = { kind: name.slice(6) };
          state.alive.add(made);
          return made;
        };
      if (name.startsWith("delete"))
        return (made: unknown) => state.alive.delete(made);
      return () => ({});
    },
  });
  return { gl: gl as unknown as WebGL2RenderingContext, state };
}

/** A camera that shows the map from (x, y) on, `size` tiles wide and high. */
const cameraAt = (x: number, y: number, size: number) =>
  new Float32Array([
    ...[2 / size, 0, 0],
    ...[0, -2 / size, 0],
    ...[(-2 * x) / size - 1, (2 * y) / size + 1, 1],
  ]);
const EVERYTHING = cameraAt(0, 0, MAP);

function setup(
  wakes: Record<number, PaletteEffectAttributes>,
  reducedMotion?: () => boolean,
  card?: Card,
) {
  const { gl, state } = fakeGl(card);
  const settings = createRenderSettings();
  settings.mapOverlay.boatWakes = true;
  const texture = (name: string) => name as unknown as WebGLTexture;
  const pass = new WakePass(
    gl,
    MAP,
    MAP,
    texture("terrain"),
    texture("effects"),
    settings,
    100,
    reducedMotion,
  );
  const clock = { ms: 0 };
  pass.setTimeFn(() => clock.ms, 0);
  const { effects } = palette(wakes);
  pass.setEffects(effects);
  return { pass, state, settings, clock, effects };
}

type Drawn = Pick<ReturnType<typeof setup>, "state" | "effects">;
/** What the pixel shader gets for each pixel. */
const INPUTS = [
  ...["uTerrain", "uEffect", "uMapSize"],
  ...["vWorld", "vMade", "vOwner", "vColor"],
];

/** Runs the pixel shader at places on the map, with what the pass sent. */
function drawnBy({ state, effects }: Drawn, isLand = (_x: number) => false) {
  const { uniforms, sources, places } = state;
  const effectRows = new Set<number>();
  const textures = {
    terrain: (x: number) => [isLand(x) ? 128 : 0],
    effects: (x: number, y: number) => {
      effectRows.add(y);
      const at = (y * getPaletteSize() + x) * 4;
      return [...effects.subarray(at, at + 4)];
    },
  };
  const source = sources.find((text) => text.includes("fragColor"))!;
  const shade = pixelShader(source, INPUTS, {
    texelFetch: (texture: keyof typeof textures, at: { v: number[] }) =>
      textures[texture](at.v[0], at.v[1]),
  });

  /** The cells, by where their middle is. */
  const cells = new Map<string, number[][]>();
  state.colors.forEach((color, i) => {
    const cell = [...places.subarray(i * 5, i * 5 + 5), color];
    const key = `${cell[0]},${cell[1]}`;
    cells.set(key, [...(cells.get(key) ?? []), cell]);
  });
  const size = uniforms.uCellSize as number;
  const offset = ((places[0] / size) % 1) * size; // a line's cells are on the grid of the tiles
  const middle = (at: number) =>
    Math.round((at - offset) / size) * size + offset;

  /** The colour and strength of a place, or null for nothing. */
  const at = (x: number, y: number): [color: number, alpha: number] | null => {
    let drawn: [number, number] | null = null;
    for (const cell of cells.get(`${middle(x)},${middle(y)}`) ?? []) {
      // As in the vertex shader.
      const [, , made, growMade, owner, color] = cell;
      if (color === 0) continue;
      const part = uniforms.uTickPart as number;
      const result = shade({
        uTerrain: "terrain",
        uEffect: "effects",
        uMapSize: [MAP, MAP],
        vWorld: [x, y],
        vMade: made + growMade * part,
        vOwner: owner,
        vColor: color,
      });
      if (result !== null) drawn = [colorNumber(result[0]), result[3]];
    }
    return drawn;
  };
  return { at, effectRows, cells };
}

/** The strength without a glow, by half tiles behind the boat. */
const strengthAt = (column: number) =>
  0.96 * Math.min(1, Math.max(0, (41 - column) / 21));

/** What is at a place next to another one, as a number, or a string for a film. */
type Around = (dx: number, dy: number) => unknown;

/**
 * Whether a place is the middle of a small plus, with arms of one to four cells, and
 * nothing in the plus is also in what is round it.
 */
function isPlus(around: Around): boolean {
  const WAYS = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const middle = new Set([around(0, 0), ...WAYS.map(([x, y]) => around(x, y))]);
  const reach = WAYS.map(([x, y]) => {
    let arm = 1;
    while (arm < 4 && middle.has(around(x * (arm + 1), y * (arm + 1)))) arm++;
    return arm;
  });
  return [[1, 1, 1, 1], [2, 2, 2, 2], reach].some((arms) => {
    const own = new Set([around(0, 0)]);
    const others = new Set<unknown>();
    WAYS.forEach(([x, y], way) => {
      for (let i = 1; i <= arms[way]; i++) {
        own.add(around(x * i, y * i));
        others.add(around(x * i + y, y * i + x));
        others.add(around(x * i - y, y * i - x));
      }
      others.add(around(x * (arms[way] + 1), y * (arms[way] + 1)));
    });
    return [...own].every((there) => !others.has(there));
  });
}

/** Rows of characters with every plus made a square of three by three. */
function withoutPluses(rows: readonly string[]): string[][] {
  const cells = Array.from({ length: WAKE_ROWS }, (_, y) => [
    ...(rows[y] ?? "").padEnd(WAKE_COLUMNS, "."),
  ]);
  for (let y = 0; y < WAKE_ROWS; y++) {
    for (let x = 0; x < WAKE_COLUMNS; x++) {
      if (!isPlus((dx, dy) => cells[y + dy]?.[x + dx] ?? ".")) continue;
      const middle = cells[y][x];
      for (const dy of [-1, 0, 1]) cells[y + dy].fill(middle, x - 1, x + 2);
    }
  }
  return cells;
}

const FRAMES = ["0", "12", "24", "36"] as const;
const CASES = films.flatMap((film) =>
  FRAMES.map((frame) => [film.style, film.colorCount, frame, film] as const),
);

describe("the wakes as designed", () => {
  it("has a film of each moving wake", () => {
    expect(new Set(films.map((film) => film.style))).toEqual(new Set(MOVING));
  });

  it.each(CASES)("draws %s in %i colours as in frame %s", (...given) => {
    const [name, colorCount, frame, film] = given;
    const style = name as WakeStyle;
    const rows = withoutPluses(film.frames[frame]);
    const filmed = (column: number, y: number) => rows[y]?.[column] ?? ".";
    const drawnAt = (shown: number) => {
      const drawing = setup({ 1: wake(style, colorCount) });
      drawing.clock.ms = (shown * 1000) / 12;
      drawing.pass.update([straightPath(1)]);
      drawing.pass.draw(EVERYTHING, 4);
      const { at } = drawnBy(drawing);
      return (column: number, y: number) =>
        at(100.5 - column / 2, 100.5 + (y - 15) / 2);
    };
    let at = drawnAt(Number(frame));
    if (style === "wakeTransition") {
      // Its colours are the film's, but not when each comes: the film had too many
      // changes in some seconds. Column 20 has a crest here, with its border round it.
      const y = rows.findIndex((_, row) =>
        [-1, 0, 1].every((dy) => filmed(20, row + dy) !== "."),
      );
      for (let shown = 0; String(at(20, y)?.[0]) !== filmed(20, y); shown++) {
        expect(shown).toBeLessThan(72);
        at = drawnAt(shown);
      }
    }

    let others = 0;
    let recoloured = 0;
    for (let y = 0; y < WAKE_ROWS; y++) {
      for (let column = 0; column < WAKE_COLUMNS; column++) {
        const pixel = at(column, y);
        const strength = strengthAt(column);
        // The film shows nothing where the wake has faded out.
        if (strength === 0) continue;
        const there = filmed(column, y);
        if ((pixel ? String(pixel[0]) : ".") === there) {
          // On a wake with a glow, everything in the third colour is faint.
          const isSoft = there === "2" && WITH_GLOW.includes(style);
          const expected = isSoft ? (strength * 0.42) / 0.96 : strength;
          if (pixel) expect(pixel[1]).toBeCloseTo(expected, 5);
          continue;
        }
        if (pixel && there !== ".") recoloured++;
        else others++;
        // The film rounds its columns: only an edge may be elsewhere.
        const around = [-1, 0, 1].flatMap((dy) =>
          [-1, 0, 1].map((dx) => filmed(column + dx, y + dy)),
        );
        expect(around.some((other) => other !== there)).toBe(true);
      }
    }
    // A Gradient has the film's shape, but its colours go on evenly and not by columns: an
    // edge between two can be half a tile further on, in both of its crests.
    expect(others).toBeLessThanOrEqual(1);
    expect(recoloured).toBeLessThanOrEqual(style === "wakeGradient" ? 11 : 1);
  });
});

/** Every setting at its ends and in the middle, together. */
function* extremes(
  style: WakeStyle,
  colorCounts = [1, 2, 3, 8],
): Generator<WakeLook> {
  const values = settingsOf(style).map((s) => {
    const [min, max] = [s.min as number, s.max as number];
    return [min, s.default as number, max];
  });
  const all = values.reduce<number[][]>(
    (sets, options) => sets.flatMap((set) => options.map((o) => [...set, o])),
    [[]],
  );
  for (const settings of all)
    for (const colorCount of colorCounts) yield { style, colorCount, settings };
}
const cellsOf = (look: WakeLook, frame: number, isNear = false) => {
  const cells = new Uint8Array(WAKE_COLUMNS * WAKE_ROWS);
  drawWake(look, frame, cells, isNear);
  return cells;
};

describe("at any settings", () => {
  it.each(MOVING)("keeps %s in its picture ", (style) => {
    for (const look of extremes(style)) {
      const reach = wakeReach(look);
      // Or the picture would cut something off.
      expect(reach).toBeLessThanOrEqual(WAKE_ROWS / 4);
      for (const frame of [0, 5, 31]) {
        const cells = cellsOf(look, frame);
        cells.forEach((cell, i) => {
          if (cell === 0) return;
          expect((cell & 15) - 1).toBeLessThan(look.colorCount);
          const row = Math.floor(i / WAKE_COLUMNS) - 15;
          expect(Math.abs(row) / 2).toBeLessThan(reach);
        });
      }
    }
  });

  it("gives a glow in the third colour, or the first with fewer", () => {
    const glowOf = (colorCount: number) => {
      const settings = settingsOf("wakePlait").map((s) => s.default as number);
      const cells = cellsOf({ style: "wakePlait", colorCount, settings }, 0);
      const glows = cells.filter((cell) => cell & SOFT_BIT);
      return [...new Set(glows)].map((cell) => (cell & 15) - 1);
    };
    expect([1, 2, 3, 8].map(glowOf)).toEqual([[0], [0], [2], [2]]);
  });

  // With few colours that would leave little of the shapes.
  it("draws the shapes in the glow's colour faintly from six colours on", () => {
    for (const style of WITH_GLOW) {
      const settings = settingsOf(style).map((s) => s.default as number);
      const hasSolid = [3, 4, 5, 6, 7, 8].map((colorCount) =>
        Array.from({ length: 48 }, (_, frame) => frame).some((frame) =>
          cellsOf({ style, colorCount, settings }, frame).includes(3),
        ),
      );
      expect(hasSolid.slice(3), style).toEqual([false, false, false]);
      expect(hasSolid[0], style).toBe(true);
    }
  });

  const gradientAt = (
    frame: number,
    count: number,
    size: number,
    speed: number,
  ) =>
    cellsOf(
      { style: "wakeGradient", colorCount: count, settings: [size, speed] },
      frame,
    );

  /**
   * colorSize and movementSpeed of a Gradient: the defaults, and the ends of what the editor
   * offers, in between too. Around 10 tiles a second, its colours hardly move on the map.
   */
  const gradientsOf = (count: number): [size: number, speed: number][] => {
    const { smallest } = gradientWakeLimits(2, count);
    return [smallest, 5, 9, 50].flatMap((size) => {
      const { slowest, fastest } = gradientWakeLimits(size, count);
      const between = size < 9 ? [0, 5, 6.77, 9, 10, 11, 12] : [];
      const speeds = [slowest, ...between, fastest];
      const within = speeds.filter((v) => v >= slowest && v <= fastest);
      return [
        ...new Set(within.map((v) => Math.max(-40, Math.min(40, v)))),
      ].map((speed): [number, number] => [size, speed]);
    });
  };

  it.each([false, true])(
    "never flashes a Gradient: three changes in any second at most (near: %s)",
    (isNear) => {
      let changing = 0;
      for (const colorCount of [2, 3, 4, 5, 6, 7, 8]) {
        for (const settings of gradientsOf(colorCount)) {
          const look = { style: "wakeGradient", colorCount, settings } as const;
          const seen = Array.from({ length: 120 }, (_, frame) =>
            cellsOf(look, frame, isNear),
          );
          const fast = seen[0].filter((_, i) => {
            // From one colour straight to another. Where it frays there are holes as well,
            // but those are small and far apart.
            const frames = seen.flatMap((picture, frame) => {
              const before = frame > 0 ? seen[frame - 1][i] : 0;
              const changes = before !== 0 && picture[i] !== 0;
              return changes && picture[i] !== before ? [frame] : [];
            });
            changing += frames.length;
            return frames.some((frame, n) => frames[n + 3] - frame < 12);
          });
          expect(fast.length, `${colorCount} colours at ${settings}`).toBe(0);
        }
      }
      expect(changing).toBeGreaterThan(0);
    },
  );

  /** Where a boat is at a tick. On a slant it goes sideways and down in turns. */
  const WAYS = {
    straight: (tick: number) => [tick, 0],
    "on a slant": (tick: number) => [Math.ceil(tick / 2), Math.floor(tick / 2)],
    "on a flat slant": (tick: number) => {
      const down = Math.floor(tick / 4);
      return [tick - down, down];
    },
    "round a bend": (tick: number) => {
      const late = Math.max(0, tick - 30);
      return [tick - Math.floor(late / 2), Math.floor(late / 2)];
    },
  };

  /**
   * What each place on the map shows, by the frames of a screen, while a boat goes by at a
   * tile a tick: 0 for nothing, or the number of a colour and one more. `late` is how late
   * each tick comes, in milliseconds.
   */
  function seenOnMap(
    style: WakeStyle,
    count: number,
    own: object = {},
    zoom = 4,
    route = WAYS.straight,
    late = (_tick: number) => 0,
  ) {
    const wakes = { 1: wake(style, count, own) };
    const { pass, state, clock } = setup(wakes);
    const paths = new TrailPaths<BoatPathUse>(MAP, "boat", WAKE_TILES);
    paths.setLook(1, "wake");
    const places = new Map<string, number[]>();
    const TICKS = 70;
    for (let frame = 0, tick = -1; frame < TICKS * 6; frame++) {
      clock.ms = (frame * 1000) / 60;
      while (
        tick + 1 < TICKS &&
        (tick + 1) * 100 + late(tick + 1) <= clock.ms
      ) {
        const [x, y] = route(++tick);
        const pos = (50 + y) * MAP + 20 + x;
        const boat = { id: 1, unitType: UT_TRANSPORT, ownerID: 1, pos };
        paths.update(new Map([[1, boat as UnitState]]), [1], tick);
        pass.update(paths.getPaths());
      }
      pass.draw(EVERYTHING, zoom);
      state.colors.forEach((color, i) => {
        if (color === 0) return;
        const key = `${state.places[i * 5]},${state.places[i * 5 + 1]}`;
        const seen = places.get(key) ?? new Array(TICKS * 6).fill(0);
        seen[frame] = color & 15;
        places.set(key, seen);
      });
    }
    return places;
  }
  /** How many changes each place has in its busiest second, from colour to colour. */
  function mostChanges(places: Map<string, number[]>): number[] {
    return [...places.values()].map((seen) => {
      let last = 0;
      const frames: number[] = [];
      seen.forEach((color, frame) => {
        if (color === 0) return;
        if (last !== 0 && color !== last) frames.push(frame);
        last = color;
      });
      const inSecond = (from: number) =>
        frames.filter((at) => at >= from && at - from < 60).length;
      return Math.max(0, ...frames.map(inSecond));
    });
  }

  // With colours that take turns, light and dark, six are three flashes: no place may have
  // more. That was still too much with ten wakes side by side, so nearly all have five.
  it.each(
    Object.entries(WAYS).flatMap(([name, way]) =>
      [4, NEAR_ZOOM].map((zoom) => [name, zoom, way] as const),
    ),
  )(
    "changes a place on the map five times a second at most, as a Gradient goes by %s at zoom %i",
    (_, zoom, way) => {
      for (const count of [2, 3, 4, 5, 6, 7, 8]) {
        for (const [colorSize, movementSpeed] of gradientsOf(count)) {
          const own = { colorSize, movementSpeed };
          const most = mostChanges(
            seenOnMap("wakeGradient", count, own, zoom, way),
          );
          const what = `${count} colours of ${colorSize} at ${movementSpeed}`;
          expect(Math.max(...most), what).toBeLessThanOrEqual(6);
          // Only on the inside of a bend, where the nearest part of the route changes.
          const over = most.filter((changes) => changes > 5).length;
          const allowed = way === WAYS["round a bend"] ? 0.001 : 0;
          expect(over / most.length, what).toBeLessThanOrEqual(allowed);
        }
      }
    },
    30_000,
  );

  // The edges of its colours only go one way over the map. Rounded to the columns of a new
  // picture, or while the boat waits for a tick, they went to and fro: up to ten changes.
  it.each<[string, (tick: number) => number]>([
    ["in time", () => 0],
    ["a little late", (tick) => (tick * 37) % 61],
    ["two at once", (tick) => (tick % 4 === 3 ? -95 : 0)],
    ["very late", (tick) => [150, 60, 0, 0, 0, 0, 0][tick % 7]],
  ])(
    "changes as little as a Gradient does by itself, with ticks that come %s",
    (_, late) => {
      for (const [count, colorSize, movementSpeed] of [
        [4, 3.42, 6.77],
        [4, 5, 5],
        [8, 5, 5],
        [2, 3, 5],
      ]) {
        const own = { colorSize, movementSpeed };
        for (const zoom of [4, NEAR_ZOOM]) {
          const seen = seenOnMap(
            "wakeGradient",
            count,
            own,
            zoom,
            WAYS.straight,
            late,
          );
          const what = `${count} colours of ${colorSize}, zoom ${zoom}`;
          expect(Math.max(...mostChanges(seen)), what).toBeLessThanOrEqual(3);
        }
      }
    },
  );

  // A band that was broken up over and over at the far end left a row of single cells.
  it.each([4, NEAR_ZOOM])(
    "ends in whole bands of colour on a slant, at zoom %i",
    (zoom) => {
      for (const count of [2, 4, 8]) {
        const places = seenOnMap(
          "wakeGradient",
          count,
          {},
          zoom,
          WAYS["on a slant"],
        );
        let ending = 0;
        let single = 0;
        for (const [key, seen] of places) {
          const [x, y] = key.split(",").map(Number);
          const backwards = [...seen].reverse();
          const last =
            seen.length - 1 - backwards.findIndex((color) => color !== 0);
          // While it is still going on, this is no end.
          if (last > seen.length - 12) continue;
          for (let frame = Math.max(0, last - 24); frame <= last; frame += 3) {
            const beside = [
              [0.5, 0],
              [-0.5, 0],
              [0, 0.5],
              [0, -0.5],
            ].flatMap(([dx, dy]) => {
              const color = places.get(`${x + dx},${y + dy}`)?.[frame] ?? 0;
              return color === 0 ? [] : [color];
            });
            if (seen[frame] === 0 || beside.length === 0) continue;
            ending++;
            if (!beside.includes(seen[frame])) single++;
          }
        }
        expect(ending).toBeGreaterThan(1000);
        expect(single / ending, `${count} colours`).toBeLessThan(0.06);
      }
    },
  );

  /** The share of all places that flash more than three times in some second. */
  function flashing(places: Map<string, number[]>): number {
    let fast = 0;
    for (const seen of places.values()) {
      // There or not, whatever its colour: each time it comes is a flash.
      const comes = seen.flatMap((color, frame) =>
        frame > 0 && color !== 0 && seen[frame - 1] === 0 ? [frame] : [],
      );
      if (comes.some((from, i) => comes[i + 3] - from < 60)) fast++;
    }
    return fast / places.size;
  }

  // Its pictures come twelve times a second and the boat goes on forty times. Shapes that
  // only moved with a new picture would go back and forth on the map all the time.
  it.each(MOVING)(
    "leaves the shapes of %s in their place on the map",
    (style) => {
      const far = flashing(seenOnMap(style, 4));
      const near = flashing(seenOnMap(style, 4, {}, NEAR_ZOOM));
      // The blocks of Steps are behind the boat and go on with it: as designed, a place has
      // three a second.
      if (style === "wakeStepped") {
        expect(far).toBeGreaterThan(0.5);
        expect(near).toBeLessThan(0.1);
        return;
      }
      expect(far).toBeLessThan(0.1);
      expect(near).toBeLessThan(0.02);
    },
  );

  // These flashed the most in a search through the ends of every setting.
  it.each<[WakeStyle, object]>([
    ["wakeGradient", { colorSize: 50, movementSpeed: -40 }],
    ["wakeGradient", { colorSize: 50, movementSpeed: 40 }],
    ["wakeScales", { pitch: 3, fan: 9, bow: 7 }],
    ["wakePlait", { pitch: 9, width: 5, weave: 4 }],
  ])("flashes little close up, also as %s with %o", (style, own) => {
    const share = flashing(seenOnMap(style, 2, own, NEAR_ZOOM));
    expect(share).toBeLessThan(0.05);
  });

  it("is as designed up to zoom 10, and calmer in part from there", () => {
    const shownAt = (style: WakeStyle, zoom: number, frame: number) => {
      const { pass, state, clock } = setup({ 1: wake(style) });
      clock.ms = (frame * 1000) / 12;
      pass.update([straightPath(1)]);
      // In the same pass before: it has to change with the zoom.
      pass.draw(EVERYTHING, zoom === 4 ? 20 : 4);
      pass.draw(EVERYTHING, zoom);
      return state.colors;
    };
    for (const style of MOVING) {
      for (const frame of [0, 4, 12]) {
        const designed = shownAt(style, 4, frame);
        expect(shownAt(style, NEAR_ZOOM - 0.1, frame), style).toEqual(designed);
        if (style === "wakeStepped" || style === "wakeGradient")
          expect(shownAt(style, NEAR_ZOOM, frame)).not.toEqual(designed);
        else expect(shownAt(style, NEAR_ZOOM, frame), style).toEqual(designed);
      }
    }
  });

  const limitsOf = (style: WakeStyle, colors: string[], own: object = {}) =>
    effectLimits("transportShipTrail", {
      ...wake(style, 8, own),
      colors,
    } as unknown as Record<string, unknown>).settings;

  it("tells the editor where a Gradient stops getting faster", () => {
    for (const count of [2, 3, 4, 5, 6, 7, 8]) {
      for (const size of [2, 5, 9]) {
        const limits = (colors: string[]) =>
          limitsOf("wakeGradient", colors, { colorSize: size }).movementSpeed;
        const { min, max, hasEffect } = limits(COLORS.slice(0, count));
        const { slowest, fastest } = gradientWakeLimits(size, count);
        expect([min, max]).toEqual([
          Math.max(-40, slowest),
          Math.min(40, fastest),
        ]);
        expect(hasEffect).toBe(true);
        // The drawing stops at the same speed, and not before.
        const at = (speed: number) =>
          [7, 30, 55].map((frame) => gradientAt(frame, count, size, speed));
        expect(at(max)).toEqual(at(40));
        expect(at(min)).toEqual(at(-40));
        expect(at(max * 0.8)).not.toEqual(at(max));
        // Only what the game takes for a colour counts, and no more than eight.
        const some = ["no colour", ...COLORS.slice(0, count), 5 as never];
        expect(limits(some)).toEqual(limits(COLORS.slice(0, count)));
      }
    }
    expect(limitsOf("wakeGradient", [...COLORS, ...COLORS])).toEqual(
      limitsOf("wakeGradient", COLORS),
    );
    // The defaults are never held back.
    for (const count of [2, 3, 4, 5, 6, 7, 8]) {
      const limits = limitsOf("wakeGradient", COLORS.slice(0, count));
      for (const { key, default: usual } of settingsOf("wakeGradient")) {
        expect(limits[key].min).toBeLessThanOrEqual(usual as number);
        expect(limits[key].max).toBeGreaterThanOrEqual(usual as number);
      }
    }
    // With one colour nothing moves, and nothing shows it if all are the same.
    for (const colors of [["#fff"], ["#fff", "#ffffff", "white"]]) {
      const { movementSpeed, colorSize } = limitsOf("wakeGradient", colors);
      expect([movementSpeed.hasEffect, colorSize.hasEffect]).toEqual([
        false,
        false,
      ]);
    }
  });

  // A limit between two steps of the slider would leave it there, next to all the others.
  it("gives a Gradient limits that its sliders can reach, and that are safe", () => {
    const steps = settingsOf("wakeGradient").map(({ step }) => step);
    expect(steps).toEqual([1, 1]);
    for (const count of [2, 3, 4, 5, 6, 7, 8]) {
      for (const size of [2, 3, 3.42, 5, 7.5, 9, 50]) {
        const limits = gradientWakeLimits(size, count);
        for (const limit of Object.values(limits)) {
          expect(Number.isInteger(limit)).toBe(true);
          expect(Object.is(limit, -0)).toBe(false);
        }
        // How often the colour changes in a second, on the map and beside the boat.
        const changes = (speed: number, boatSpeed: number) => {
          const settings = [size, speed];
          const look = { style: "wakeGradient", colorCount: count, settings };
          const { colors, perTile, perSecond } = wakeWave(look as WakeLook)!;
          const turns = Math.abs(perTile * boatSpeed - perSecond);
          const edges = [...colors, ...colors, ...colors].flatMap(
            (color, i, all) => (color !== (all[i - 1] ?? color) ? [i] : []),
          );
          const inSecond = (from: number) =>
            edges.filter((at) => at >= from && at - from < turns * 1024).length;
          return Math.max(
            ...edges.filter((at) => at < 1024).map((at) => inSecond(at)),
          );
        };
        const what = `${count} colours of ${size}`;
        for (const speed of [-40, 40]) {
          expect(changes(speed, 10), what).toBeLessThanOrEqual(5);
          expect(changes(speed, 0), what).toBeLessThanOrEqual(3);
        }
      }
    }
  });

  it("tells the editor how small a Gradient's colours can be", () => {
    for (const count of [2, 3, 4, 5, 6, 7, 8]) {
      const colors = COLORS.slice(0, count);
      const limits = (colorSize: number, movementSpeed: number) =>
        limitsOf("wakeGradient", colors, { colorSize, movementSpeed });
      const { smallest } = gradientWakeLimits(2, count);
      const { min, hasEffect } = limits(2, 0).colorSize;
      expect([min, hasEffect]).toEqual([Math.max(2, smallest), true]);
      // The drawing stops there too, and larger ones still differ.
      const at = (size: number) =>
        [7, 30, 55].map((frame) => gradientAt(frame, count, size, 0));
      expect(at(2)).toEqual(at(Math.max(2, smallest)));
      expect(at(min + 1)).not.toEqual(at(min));
      // A wake that stands still behind its boat is always possible.
      for (const size of [2, 5, 50]) {
        const { movementSpeed } = limits(size, 0);
        expect(movementSpeed.min).toBeLessThanOrEqual(0);
        expect(movementSpeed.max).toBeGreaterThan(0);
      }
    }
  });

  // Close together and wide, these flash too much with ten wakes side by side.
  it.each([
    ["wakeScales", "fan", widestScales],
    ["wakePlait", "width", widestPlait],
  ] as const)(
    "tells the editor how wide %s can be, as it is drawn",
    (style, key, widest) => {
      const pitches = settingsOf(style)[0];
      const range = settingsOf(style).find((s) => s.key === key)!;
      const [least, most] = [range.min as number, range.max as number];
      for (let pitch = +pitches.min; pitch <= +pitches.max; pitch++) {
        const { min, max, hasEffect } = limitsOf(style, COLORS, { pitch })[key];
        expect([min, max]).toEqual([least, Math.min(most, widest(pitch))]);
        expect(hasEffect).toBe(true);
        const at = (width: number, isNear: boolean) =>
          [7, 30, 55].map((frame) => {
            const own = { ...defaultsOf(style), pitch, [key]: width };
            const settings = settingsOf(style).map((s) => own[s.key]);
            const look = { style, colorCount: 8, settings };
            const out = new Uint8Array(WAKE_COLUMNS * WAKE_ROWS);
            drawWake(look, frame, out, isNear);
            return [wakeReach(look), out];
          });
        for (const isNear of [false, true]) {
          expect(at(max, isNear)).toEqual(at(most, isNear));
          expect(at(max - 1, isNear)).not.toEqual(at(max, isNear));
        }
      }
    },
  );

  it("holds back no wake with the usual settings", () => {
    for (const style of MOVING) {
      for (let count = 2; count <= 8; count++) {
        const limits = limitsOf(style, COLORS.slice(0, count));
        for (const { key, default: usual } of settingsOf(style)) {
          expect(limits[key].min, `${style} ${key}`).toBeLessThanOrEqual(
            +usual,
          );
          expect(limits[key].max, `${style} ${key}`).toBeGreaterThanOrEqual(
            +usual,
          );
        }
      }
    }
  });

  /** The colour of a crest, some way behind the boat, in each frame. */
  const transitionOver = (frames: number, frequency: number, count: number) =>
    Array.from({ length: frames }, (_, frame) => {
      const look = { colorCount: count, settings: [frequency] };
      const cells = cellsOf({ style: "wakeTransition", ...look }, frame);
      const inColumn = Array.from(
        { length: WAKE_ROWS },
        (_, row) => cells[row * WAKE_COLUMNS + 20],
      );
      // Above the middle: the border, the crest and the border.
      const crest = inColumn.findIndex((cell) => cell !== 0) + 1;
      return inColumn[crest] & 15;
    });
  const changesIn = (seen: number[]) =>
    seen.flatMap((color, i) => (i > 0 && color !== seen[i - 1] ? [i] : []));

  it("holds Transition in one colour at 0, and otherwise keeps to its frequency", () => {
    expect(new Set(transitionOver(96, 0, 6)).size).toBe(1);
    for (const [count, frequency] of [
      [6, 2],
      [8, 3],
      [3, 1],
    ]) {
      const { length } = changesIn(transitionOver(24 * 12, frequency, count));
      expect(Math.abs(length - 24 * frequency)).toBeLessThanOrEqual(1);
    }
    const frequencyOf = (colors: string[]) =>
      limitsOf("wakeTransition", colors).frequency;
    const frequency = (colors: number) => frequencyOf(COLORS.slice(0, colors));
    // Without an effect it keeps its range: an editor that clamps must not change it.
    for (const colors of [0, 1])
      expect(frequency(colors)).toEqual({ min: 0, max: 3, hasEffect: false });
    expect(frequencyOf(["#123456", "#123456"]).hasEffect).toBe(false);
    expect(frequency(6)).toMatchObject({ min: 0, max: 3, hasEffect: true });
  });

  it("has every colour of Transition before its start too", () => {
    for (const count of [1, 2, 3, 6, 8]) {
      const colorAt = (seconds: number) =>
        transitionWakeColor(seconds, 2, count);
      // Once there and back at least, in steps of a change.
      for (let seconds = -0.25; seconds > -9; seconds -= 0.5) {
        expect(colorAt(seconds)).toBeGreaterThanOrEqual(0);
        expect(colorAt(seconds)).toBeLessThan(count);
      }
      // 480 changes are a whole number of turns there and back for each of these.
      for (let change = 1; change <= 20; change++)
        expect(colorAt(-change / 2)).toBe(colorAt((480 - change) / 2));
    }
  });

  it("never flashes a Transition: three changes in any second at most", () => {
    for (const count of [2, 3, 4, 5, 6, 7, 8]) {
      for (const frequency of [0.7, 1, 2, 2.5, 2.9, 3, 9]) {
        const frames = changesIn(transitionOver(720, frequency, count));
        expect(frames.length).toBeGreaterThan(40);
        for (let n = 3; n < frames.length; n++)
          expect(frames[n] - frames[n - 3]).toBeGreaterThanOrEqual(12);
      }
    }
  });
});

describe("on the map", () => {
  const PADDLES = { 1: wake("wakePaddles") };
  const drawOne = (path: TrailPath<true>, wakes = PADDLES) => {
    const drawing = setup(wakes);
    drawing.pass.update([path]);
    drawing.pass.draw(EVERYTHING, 4);
    return drawing;
  };

  /** A route tile by tile, as boats go, sailed for some ticks. */
  function sail(places: [x: number, y: number][], ticks: number) {
    const route = [places[0]];
    for (const [toX, toY] of places.slice(1)) {
      let [x, y] = route[route.length - 1];
      const [wide, high] = [Math.abs(toX - x), Math.abs(toY - y)];
      let lead = wide - high;
      while (x !== toX || y !== toY) {
        if (y === toY || (lead > 0 && x !== toX)) {
          x += Math.sign(toX - x);
          lead -= 2 * high;
        } else {
          y += Math.sign(toY - y);
          lead += 2 * wide;
        }
        route.push([x, y]);
      }
    }
    const paths = new TrailPaths<true>(MAP, "boat", WAKE_TILES);
    paths.setLook(1, true);
    for (let tick = 0; tick < Math.min(ticks, route.length); tick++) {
      const [x, y] = route[tick];
      const pos = y * MAP + x;
      const boat = { id: 1, unitType: UT_TRANSPORT, ownerID: 1, pos };
      const units = new Map([[1, { ...boat, lastPos: pos } as UnitState]]);
      paths.update(units, [1], tick);
    }
    return paths.getPaths()[0] as TrailPath<true>;
  }
  const ROUTES: [string, [number, number][]][] = [
    [
      "straight on",
      [
        [60, 100],
        [95, 100],
      ],
    ],
    [
      "on a slant",
      [
        [60, 80],
        [95, 96],
      ],
    ],
    [
      "at 45 degrees",
      [
        [70, 70],
        [95, 95],
      ],
    ],
    [
      "round a corner",
      [
        [60, 100],
        [80, 100],
        [80, 112],
      ],
    ],
    [
      "round a sharp U-turn",
      [
        [70, 96],
        [85, 96],
        [85, 99],
        [74, 99],
      ],
    ],
  ];

  /** The cells of a wide wake: x, y, behind the boat, to the side, and made since. */
  function cellsAlong(path: TrailPath<true>) {
    const laid = new WakeCells();
    laid.lay(path, 4, 0.5, 0);
    const cells = new Map<string, number[][]>();
    for (let i = 0; i < laid.count; i++) {
      const [x, y, made] = laid.places.subarray(i * 3);
      const across = (laid.rows[i] / WAKE_COLUMNS - 15) / 2;
      const key = `${x},${y}`;
      const there = cells.get(key) ?? [];
      cells.set(key, [...there, [x, y, laid.behind[i], across, made]]);
    }
    return cells;
  }

  it.each(ROUTES)("has each square once, %s", (_, places) => {
    const cells = cellsAlong(sail(places, 99));
    expect(cells.size).toBeGreaterThan(300);
    for (const [key, there] of cells) {
      expect(there, key).toHaveLength(1);
      expect(there[0][0] * 2).toBe(Math.round(there[0][0] * 2));
      expect(there[0][1] * 2).toBe(Math.round(there[0][1] * 2));
    }
  });

  it.each(ROUTES)("has no gaps, and no odd squares, %s", (_, places) => {
    const cells = cellsAlong(sail(places, 99));
    for (const [cell] of cells.values()) {
      const [x, y, behind, across, made] = cell;
      // Within its reach, on all sides but in front of the boat and at the far end.
      const isInside = Math.abs(across) < 3 && behind > 2 && made < 18;
      if (!isInside) continue;
      for (const [dx, dy] of [
        [0.5, 0],
        [-0.5, 0],
        [0, 0.5],
        [0, -0.5],
      ]) {
        const beside = cells.get(`${x + dx},${y + dy}`)?.[0];
        expect(beside, `beside ${x}, ${y}`).toBeDefined();
        // Close to the route, squares that touch are close in the wake as well.
        if (Math.abs(across) >= 1 || Math.abs(beside![3]) >= 1) continue;
        if (Math.abs(beside![2] - behind) > 4) continue; // the other leg
        expect(Math.abs(beside![2] - behind)).toBeLessThan(1.6);
        expect(Math.abs(beside![3] - across)).toBeLessThan(1.6);
      }
    }
  });

  // The far end of the route is longer than what shows of it.
  it("shows the newer leg of a U-turn where the older one has faded out", () => {
    const path = sail(ROUTES[4][1], 99);
    const settings = settingsOf("wakeGradient").map((s) => s.default as number);
    const look: WakeLook = { style: "wakeGradient", colorCount: 8, settings };
    const cells = new WakeCells();
    cells.lay(path, wakeReach(look) + 0.36, 0.5, 0, true);
    const painted = new Uint8Array(cells.count);
    cells.paint(cellsOf(look, 0), 0, painted, 0, undefined, wakeWave(look), 0);
    let found = 0;
    for (let i = 0; i < cells.count; i++) {
      const [x, y, made] = cells.places.subarray(i * 3);
      expect(made).toBeLessThan(20.25);
      // Nearer to the first leg, which is 20.5 tiles old there.
      if (x !== 79 || y !== 97.5) continue;
      found++;
      expect(made).toBeCloseTo(4.5, 0);
      expect(painted[i]).toBe(7);
    }
    expect(found).toBe(1);
  });

  // A boat makes 20 tiles for each 14 that it gets on at 45 degrees.
  it("keeps its shapes on a slant, and is gone with its path", () => {
    const cells = cellsAlong(sail(ROUTES[2][1], 99));
    for (const [[x, y, behind, , made]] of cells.values()) {
      if (Math.abs(x - y) > 0.1 || behind < 4) continue;
      expect(behind).toBeCloseTo(Math.hypot(95.5 - x, 95.5 - y), 0);
      expect(made / behind).toBeGreaterThan(1.3);
      expect(made).toBeLessThan(21);
    }
  });

  // No wake may show a small cross, whatever the colours. A slant or a bend can make one
  // of a gap that is none on a straight route.
  it.each(MOVING)(
    "has no plus in %s, at any settings or colours",
    (style) => {
      const picture = new Uint8Array(WAKE_COLUMNS * WAKE_ROWS);
      const painted = new Uint8Array(4000);
      const isLikely = style === "wakeFoamBeads" || style === "wakePlait";
      const found: string[] = [];
      const wide = 2 * MAP;
      const map = new Uint8Array(wide * wide);
      for (const [name, places] of ROUTES) {
        const path = sail(places, 99);
        for (const look of extremes(style, [1, 6])) {
          const cells = new WakeCells();
          const wave = wakeWave(look);
          cells.lay(path, wakeReach(look) + 0.36, 0.5, 0, wave !== null);
          const spots = Array.from({ length: cells.count }, (_, i) => {
            const [x, y] = cells.places.subarray(i * 3);
            return (y * wide + x) * 2;
          });
          map.fill(0);
          for (let frame = 0; frame < 48; frame += isLikely ? 1 : 5) {
            drawWake(look, frame, picture);
            const gone = ((wave?.perSecond ?? 0) * frame) / 12;
            const tickPart = (frame % 5) / 4;
            cells.paint(picture, tickPart, painted, 0, undefined, wave, gone);
            for (let i = 0; i < spots.length; i++) map[spots[i]] = painted[i];
            for (const spot of spots) {
              const there = map[spot];
              // No middle of a plus has its own on a slant beside it.
              if (
                there !== map[spot - wide - 1] &&
                there !== map[spot - wide + 1] &&
                there !== map[spot + wide - 1] &&
                there !== map[spot + wide + 1] &&
                isPlus((dx, dy) => map[spot + dy * wide + dx])
              )
                found.push(
                  `${name} ${look.settings} ${look.colorCount} ${frame}`,
                );
            }
          }
        }
      }
      expect(found).toEqual([]);
    },
    30_000,
  );

  it("makes a plus a square, and leaves the rest of the picture", () => {
    const path = straightPath(1);
    const cells = new WakeCells();
    cells.lay(path, 4, 0.5, 0);
    const painted = (rows: string[]) => {
      const picture = new Uint8Array(WAKE_COLUMNS * WAKE_ROWS);
      rows.forEach((row, y) =>
        [...row].forEach((cell, x) => {
          picture[(y + 11) * WAKE_COLUMNS + x + 6] = Number(cell);
        }),
      );
      const out = new Uint8Array(cells.count);
      cells.paint(picture, 0, out, 0);
      const seen = rows.map((row) => [...row]);
      for (let i = 0; i < cells.count; i++) {
        const x = Math.round((100.5 - cells.places[i * 3]) * 2) - 6;
        const y = cells.rows[i] / WAKE_COLUMNS - 11;
        if (seen[y]?.[x] !== undefined) seen[y][x] = String(out[i]);
      }
      return seen.map((row) => row.join(""));
    };
    expect(painted(["2222222", "2221222", "2211122", "2221222", "2222222"])) //
      .toEqual(["2222222", "2211122", "2211122", "2211122", "2222222"]);
    // Of two cells, and of more than one kind.
    const large = ["2222222", "2220222", "2220222", "2003102"].concat([
      ...["2220222", "2220222", "2222222"],
    ]);
    expect(painted(large)).toEqual(
      ["2222222", "2220222", "2233322", "2033302"].concat([
        ...["2233322", "2220222", "2222222"],
      ]),
    );
    // With arms that aren't equal.
    const uneven = ["2222222", "2221222", "2111112", "2221222", "2221222"];
    expect(painted([...uneven, "2222222"])).toEqual(
      ["2222222", "2211122", "2111112"].concat([
        ...["2211122", "2221222", "2222222"],
      ]),
    );
    for (const same of [
      ["2222222", "2221222", "2211122", "2221122", "2222222"],
      ["2222222", "2211122", "2211122", "2211122", "2222222"],
      ["2222222", "2221122", "2221122", "2222222", "2222222"],
      ["2222222", "2210222", "2111112", "2221222", "2222222"],
      // Two long lines that cross are no small plus.
      [
        "00000100000",
        "00000100000",
        "11111111111",
        "00000100000",
        "00000100000",
      ],
    ])
      expect(painted(same)).toEqual(same);
  });

  it("leaves no plus with a wave either: no hole, and no piece of the wake", () => {
    const cells = new WakeCells();
    cells.lay(straightPath(1), 4, 0.5, 0, true);
    const settings = settingsOf("wakeGradient").map((s) => s.default as number);
    const wave = wakeWave({ style: "wakeGradient", colorCount: 4, settings });
    const hole = ["1111111", "1110111", "1100011", "1110111", "1111111"];
    const piece = ["0000000", "0001000", "0011100", "0001000", "0000000"];
    const large = ["0001000", "0001000", "0111110", "0001000", "0001000"];
    for (const rows of [hole, piece, large]) {
      const picture = new Uint8Array(WAKE_COLUMNS * WAKE_ROWS);
      rows.forEach((row, y) =>
        [...row].forEach((cell, x) => {
          picture[(y + 17) * WAKE_COLUMNS + x + 14] = Number(cell);
        }),
      );
      for (const turns of [0, 0.1, 0.25, 0.4, 0.6, 0.8]) {
        const out = new Uint8Array(cells.count);
        cells.paint(picture, 0, out, 0, undefined, wave, turns);
        const seen = new Map<string, number>();
        let changed = 0;
        for (let i = 0; i < cells.count; i++) {
          const column = Math.round((100.5 - cells.places[i * 3]) * 2);
          const row = cells.rows[i] / WAKE_COLUMNS;
          seen.set(`${column},${row}`, out[i]);
          const isThere = picture[row * WAKE_COLUMNS + column] !== 0;
          if (isThere !== (out[i] !== 0)) changed++;
        }
        const at = (x: number, y: number) => seen.get(`${x},${y}`) ?? 0;
        for (let y = 15; y < 24; y++)
          for (let x = 12; x < 24; x++)
            expect(isPlus((dx, dy) => at(x + dx, y + dy))).toBe(false);
        expect(changed).toBe(1);
      }
    }
  });

  it("uses its arrays again for the next tick", () => {
    const cells = new WakeCells();
    cells.lay(straightPath(1), 4, 0.5, 0);
    const { places, count } = cells;
    cells.lay(straightPath(1, 90.5, 80.5), 4, 0.5, 0);
    expect(cells.places).toBe(places);
    expect(cells.count).toBe(count);
  });

  it("stops at the coast", () => {
    const { at } = drawnBy(drawOne(straightPath(1)), (x) => x >= 97);
    let wet = 0;
    for (let y = 90; y < 111; y += 0.5) {
      for (let x = 80.25; x < 102; x += 0.5) {
        if (x >= 97) expect(at(x, y)).toBeNull();
        else if (at(x, y)) wet++;
      }
    }
    expect(wet).toBeGreaterThan(40);
  });

  it("moves along between ticks, and is gone with its path", () => {
    const { pass, state, clock } = setup(PADDLES);
    const path = straightPath(1);
    pass.update([path]);
    clock.ms = 40;
    pass.draw(EVERYTHING, 4);
    expect(state.uniforms.uTickPart).toBeCloseTo(0.4, 5);
    // A late tick doesn't push the wake on.
    clock.ms = 900;
    pass.draw(EVERYTHING, 4);
    expect(state.uniforms.uTickPart).toBe(1);
    expect(state.draws).toHaveLength(2);
    pass.update([]);
    pass.draw(EVERYTHING, 4);
    expect(state.draws).toHaveLength(2);
  });

  it("goes on from the last tick when that is sent again", () => {
    const { pass, state, clock } = setup(PADDLES);
    const paths = [straightPath(1)];
    pass.update(paths);
    clock.ms = 70;
    pass.update(paths);
    pass.draw(EVERYTHING, 4);
    expect(state.uniforms.uTickPart).toBeCloseTo(0.7, 5);
    paths[0].headDist++;
    pass.update(paths);
    pass.draw(EVERYTHING, 4);
    expect(state.uniforms.uTickPart).toBe(0);
  });

  // Of the numbers of all boats, only the sum would be the same here.
  it("sees that other boats are there, whatever their numbers add up to", () => {
    const { pass, state } = setup({ ...PADDLES, 2: wake("wakeScales") });
    const pathOf = (serial: number, owner: number) => ({
      ...straightPath(owner, 100.5, 60.5 + 20 * owner),
      serial,
    });
    const paths = [pathOf(1, 1), pathOf(4, 1)];
    pass.update(paths);
    pass.draw(EVERYTHING, 4);
    const before = state.places;
    paths.splice(0, 2, pathOf(2, 2), pathOf(3, 2));
    pass.update(paths);
    pass.draw(EVERYTHING, 4);
    expect(state.places).not.toEqual(before);
  });

  it("holds still with reduced motion", () => {
    const looks = (reduced: boolean) => {
      const { pass, state, clock } = setup(PADDLES, () => reduced);
      pass.update([straightPath(1)]);
      const seen = new Set<string>();
      // From the end of the tick on, when the boat is still too.
      for (clock.ms = 100; clock.ms < 1100; clock.ms += 100) {
        pass.draw(EVERYTHING, 4);
        seen.add(state.colors.join());
      }
      return seen.size;
    };
    expect(looks(true)).toBe(1);
    expect(looks(false)).toBeGreaterThan(5);
  });
});

describe("the draw call", () => {
  /** This many boats of one or more players, all on the screen. */
  const boats = (count: number, owners = count) =>
    Array.from({ length: count }, (_, i) =>
      straightPath(1 + (i % owners), 40.5 + i, 20.5 + i),
    );
  const everyone = Object.fromEntries(
    Array.from({ length: 100 }, (_, i) => [
      i + 1,
      wake(MOVING[i % MOVING.length], 3),
    ]),
  );

  it("is one for a hundred boats of a hundred players", () => {
    const { pass, state } = setup(everyone);
    pass.update(boats(100));
    pass.draw(EVERYTHING, 4);
    expect(state.draws).toHaveLength(1);
    expect(state.draws[0]).toBe(state.colors.length);
    expect(state.draws[0]).toBe(state.places.length / 5);
  });

  it("isn't there without wakes, with none in view, or while they are off", () => {
    const { pass, state, settings, effects } = setup({ 1: wake("wakeScales") });
    pass.draw(EVERYTHING, 4);
    pass.update([]);
    pass.draw(EVERYTHING, 4);
    pass.update([straightPath(1)]);
    pass.draw(cameraAt(0, 0, 50), 4);
    settings.mapOverlay.boatWakes = false;
    pass.draw(EVERYTHING, 4);
    settings.mapOverlay.boatWakes = true;
    // Its owner's effects are gone, as when a player hides cosmetics.
    pass.setEffects(new Float32Array(effects.length));
    pass.draw(EVERYTHING, 4);
    expect(state.draws).toHaveLength(0);
    pass.setEffects(effects);
    pass.draw(EVERYTHING, 4);
    expect(state.draws).toHaveLength(1);
  });

  it.each(["wakeLine", "wakeFade", "gradient", "transition"] as const)(
    "isn't there for %s, which the boat's line shows",
    (type) => {
      const own = { frequency: 1, colorSize: 5, movementSpeed: 5 };
      const attributes = { type, colors: COLORS, ...own };
      const { pass, state } = setup({
        1: attributes as unknown as PaletteEffectAttributes,
      });
      pass.update([straightPath(1)]);
      pass.draw(EVERYTHING, 4);
      expect(state.draws).toHaveLength(0);
    },
  );

  /** A line is all in one colour, and has no empty cells. */
  const isAllLines = ({ colors }: { colors: Uint8Array }) =>
    colors.every((color) => color === 3);

  it("is of lines from 25 wakes in view, until there are fewer than 18", () => {
    const { pass, state } = setup(everyone);
    const isLine = (count: number) => {
      pass.update(boats(count));
      pass.draw(EVERYTHING, 4);
      return isAllLines(state);
    };
    expect([20, 24, 25, 24, 18, 17, 18, 24, 25].map(isLine)).toEqual(
      ["", "", "x", "x", "x", "", "", "", "x"].map(Boolean),
    );
    // Those out of view don't count.
    const { pass: other, state: seen } = setup(everyone);
    other.update(boats(100));
    other.draw(cameraAt(20, 0, 30), 4);
    expect(isAllLines(seen)).toBe(false);
  });

  it("is of lines under one and a half pixels a tile", () => {
    const { pass, state } = setup(everyone);
    pass.update(boats(3));
    pass.draw(EVERYTHING, 1.5);
    expect(state.uniforms.uCellSize).toBe(0.5);
    expect(isAllLines(state)).toBe(false);
    // Each cell is a pixel at least, or some would be missed.
    for (const [zoom, uCellSize] of [
      [1.4, 1],
      [1, 1],
      [0.9, 2],
      [0.3, 4],
    ]) {
      pass.draw(EVERYTHING, zoom);
      expect(state.uniforms.uCellSize).toBe(uCellSize);
      expect(isAllLines(state)).toBe(true);
    }
  });

  it("has a line far out as long as any of its cells is on the screen", () => {
    const { pass, state } = setup({ 1: wake("wakeStepped") });
    // Its cells are eight tiles wide here, and go further than the wake does close up.
    const path = straightPath(1, 100.5, 104.1);
    pass.update([path]);
    pass.draw(EVERYTHING, 0.2);
    expect(state.uniforms.uCellSize).toBe(8);
    const rows = state.places.filter((_, i) => i % 5 === 1);
    const lowest = Math.max(...rows) + 4;
    expect(lowest).toBe(112);
    pass.draw(cameraAt(60, lowest - 1, 60), 0.2);
    expect(state.draws).toHaveLength(2);
    pass.draw(cameraAt(60, lowest + 9, 60), 0.2);
    expect(state.draws).toHaveLength(2);
  });

  it("tells when its wakes are only lines, and not once they are gone", () => {
    const { pass, effects } = setup(everyone);
    const isOfLines = (count: number, camera = EVERYTHING, zoom = 4) => {
      pass.update(boats(count));
      pass.draw(camera, zoom);
      return pass.showsLines;
    };
    expect(pass.showsLines).toBe(false);
    expect(isOfLines(3)).toBe(false);
    expect(isOfLines(3, EVERYTHING, 1.4)).toBe(true);
    expect(isOfLines(3)).toBe(false);
    expect(isOfLines(25)).toBe(true);
    expect(isOfLines(20)).toBe(true);
    // Somewhere without any, and after the last one's owner has another look.
    expect(isOfLines(20, cameraAt(-500, -500, 10))).toBe(false);
    expect(isOfLines(25)).toBe(true);
    pass.setEffects(new Float32Array(effects.length));
    expect(isOfLines(25)).toBe(false);
  });

  it("draws a line one tile wide, in the last colour, that fades", () => {
    const drawing = setup({ 1: wake("wakePaddles", 3) });
    drawing.pass.update([straightPath(1)]);
    drawing.pass.draw(EVERYTHING, 1.4);
    const { at } = drawnBy(drawing);
    for (const back of [1, 8, 14, 19]) {
      const [color, alpha] = at(100.5 - back, 100.6)!;
      expect(color).toBe(2);
      expect(alpha).toBeCloseTo(strengthAt(back * 2), 5);
      expect(at(100.5 - back, 101.1)).toBeNull();
      expect(at(100.5 - back, 99.9)).toBeNull();
    }
    expect(at(100.5 - 20.8, 100.6)?.[1] ?? 0).toBe(0);
  });

  it("gives each player their own picture, also after others came into view", () => {
    const { pass, state } = setup(everyone);
    const paths = Array.from({ length: 90 }, (_, i) =>
      straightPath(1 + i, 50.5, 10.5 + 2 * i),
    );
    pass.update(paths);
    for (const from of [10, 40, 70, 100, 130, 160, 10, 25]) {
      const view = cameraAt(30, from, 25);
      pass.draw(view, 4);
      expect(isAllLines(state)).toBe(false);
      // As if they had never seen any others.
      const fresh = setup(everyone);
      fresh.pass.update(paths);
      fresh.pass.draw(view, 4);
      expect(state.places).toEqual(fresh.state.places);
      expect(state.colors).toEqual(fresh.state.colors);
      expect(new Set(state.places.filter((_, i) => i % 5 === 4)).size) //
        .toBeGreaterThan(5);
    }
  });

  it("draws one picture for all players whose wakes look the same", () => {
    const fast = { ...wake("wakeGradient", 3), movementSpeed: 2 };
    const { pass, clock, effects } = setup({
      1: wake("wakeGradient", 3),
      2: wake("wakeGradient", 3),
      3: fast as PaletteEffectAttributes,
      4: wake("wakeGradient", 4),
      5: wake("wakeScales", 3),
      6: wake("wakeScales", 3),
    });
    const drawn = vi.mocked(drawWake);
    const drawnAt = (ms: number) => {
      drawn.mockClear();
      clock.ms = ms;
      pass.draw(EVERYTHING, 4);
      return drawn.mock.calls.length;
    };
    pass.update(boats(12, 6));
    // Scales come with the picture after this one, so the first time there is one more. A
    // Gradient's picture has no colours that go on, so it needs no other.
    expect([0, 10, 100].map(drawnAt)).toEqual([5, 0, 4]);
    // Also after the palette was sent again, with somebody else's effects changed.
    pass.setEffects(effects);
    expect([110, 120].map(drawnAt)).toEqual([5, 0]);
  });

  it("uploads nothing again while nothing changes", () => {
    const { pass, state, clock } = setup({ 1: wake("wakeScales") });
    pass.update([straightPath(1)]);
    clock.ms = 500;
    pass.draw(EVERYTHING, 4);
    const { places, colors } = state;
    clock.ms = 510;
    pass.draw(EVERYTHING, 4);
    expect(state.draws).toHaveLength(2);
    expect(state.places).toBe(places);
    expect(state.colors).toBe(colors);
  });
});

describe("what it needs on the graphics card", () => {
  const start = (
    wakes: Record<number, PaletteEffectAttributes>,
    card: Card = {},
  ) => {
    const drawing = setup(wakes, undefined, card);
    drawing.pass.update([straightPath(1)]);
    return drawing;
  };
  const old = { colors: COLORS, colorSize: 5, movementSpeed: 5 };
  const OLD = { type: "gradient", ...old } as PaletteEffectAttributes;

  it("isn't built while wakes are off, or for a match without any", () => {
    const off = start({ 1: wake("wakeScales") });
    off.settings.mapOverlay.boatWakes = false;
    const none = [start({}), start({ 1: wake("wakeLine", 2), 2: OLD }), off];
    for (const { pass, state } of none) {
      for (let i = 0; i < 3; i++) pass.draw(EVERYTHING, 4);
      expect(state.sources).toEqual([]);
      expect(state.alive.size).toBe(0);
      expect(state.uploads).toEqual([]);
    }
    off.settings.mapOverlay.boatWakes = true;
    off.pass.draw(EVERYTHING, 4);
    expect(off.state.draws).toHaveLength(1);
  });

  it("says from when on it draws the wakes", () => {
    let isDone = false;
    const { pass, settings } = setup({ 1: wake("wakeScales") }, undefined, {
      isDone: () => isDone,
    });
    pass.update([straightPath(1)]);
    pass.draw(EVERYTHING, 4);
    expect(pass.isReady).toBe(false);
    isDone = true;
    pass.draw(EVERYTHING, 4);
    expect(pass.isReady).toBe(true);
    settings.mapOverlay.boatWakes = false;
    expect(pass.isReady).toBe(false);
  });

  it("is built in the background, once", () => {
    let isDone = false;
    const { pass, state } = start(
      { 1: wake("wakeScales") },
      { isDone: () => isDone },
    );
    for (let i = 0; i < 5; i++) pass.draw(EVERYTHING, 4);
    expect(state.draws).toHaveLength(0);
    isDone = true;
    for (let i = 0; i < 5; i++) pass.draw(EVERYTHING, 4);
    expect(state.draws).toHaveLength(5);
    expect(state.sources).toHaveLength(2);
  });

  it("gives flat lines when the shader is refused, and a warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { pass, state, effects } = start(
      { 1: wake("wakeScales"), 2: wake("wakeLine", 2), 3: OLD },
      { refuses: true },
    );
    const before = effects.slice();
    for (let i = 0; i < 3; i++) pass.draw(EVERYTHING, 4);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(state.draws).toHaveLength(0);
    expect(state.sources).toHaveLength(2);
    expect(state.alive.size).toBe(0);

    /** The styles of the first three players, as the boats' trail then reads them. */
    const stylesIn = (upload: unknown[]) => {
      const [, , x, y, width, height, , , row] = upload;
      expect([x, y, width, height]).toEqual([0, 1, getPaletteSize(), 1]);
      return [1, 2, 3].map((id) => (row as Float32Array)[id * 4 + 3]);
    };
    const second = (id: number) => effects[(getPaletteSize() + id) * 4 + 3];
    expect(state.uploads.map(stylesIn)).toEqual([[2, second(2), 0]]);
    // The palette goes up as a whole when it changes, so it has to be done again.
    pass.setEffects(effects);
    expect(state.uploads.map(stylesIn)[1]).toEqual([2, second(2), 0]);
    expect(effects).toEqual(before);
    warn.mockRestore();
  });

  it("is let go of with the pass, also while it is being built", () => {
    const { pass, state } = start({ 1: wake("wakeScales") });
    pass.draw(EVERYTHING, 4);
    expect([...state.alive].map((made) => (made as { kind: string }).kind)) //
      .toEqual(expect.arrayContaining(["Program", "VertexArray", "Buffer"]));
    pass.dispose();
    expect(state.alive.size).toBe(0);
    pass.dispose();

    const early = start({ 1: wake("wakeScales") }, { isDone: () => false });
    early.pass.draw(EVERYTHING, 4);
    expect(early.state.alive.size).toBeGreaterThan(0);
    early.pass.dispose();
    expect(early.state.alive.size).toBe(0);
  });

  it("comes back with a new renderer after the context was lost", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Lost before it starts building, and while it is at it.
    for (const steps of [0, 2]) {
      const card: Card = { isDone: () => steps === 0 || card.isLost === true };
      const { pass, state } = start({ 1: wake("wakeScales") }, card);
      for (let i = 0; i < steps; i++) pass.draw(EVERYTHING, 4);
      card.isLost = true;
      for (let i = 0; i < 3; i++) pass.draw(EVERYTHING, 4);
      expect(state.sources).toHaveLength(steps);
      expect(state.draws).toHaveLength(0);
      expect(state.uploads).toHaveLength(0);
      pass.dispose();
    }
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();

    // The new one gets the palette and the paths as they are by then.
    const before = start({ 1: wake("wakeScales") });
    before.pass.draw(EVERYTHING, 4);
    before.pass.dispose();
    const after = start({ 1: wake("wakeScales") });
    after.pass.draw(EVERYTHING, 4);
    expect(after.state.draws).toEqual(before.state.draws);
    expect(after.state.colors).toEqual(before.state.colors);
  });
});

describe("the shaders", () => {
  const drawing = setup({ 1: wake("wakeScales") });
  drawing.pass.draw(EVERYTHING, 4);
  const { sources } = drawing.state;
  /** What Direct3D's compiler makes slow or wrong (render/CLAUDE.md). */
  it("only leave a pixel out at the top of main()", () => {
    const [vertex, code] = sources.map((text) => text.replace(/\/\/.*/g, ""));
    const main = code.slice(code.indexOf("void main()"));
    expect(code.slice(0, code.indexOf("void main()"))).not.toContain("discard");
    for (const line of main.split("\n").filter((l) => l.includes("discard")))
      expect(line).toMatch(/^  if \(.*\) discard;$/);
    for (const source of [vertex, code]) {
      expect(source).not.toContain("return");
      expect(source).not.toContain("atan");
      expect(source).not.toMatch(/\b(for|while)\b/);
    }
  });
});

describe("a player's effects", () => {
  it("tell whose boats need a path, and who only needs it for a line", () => {
    const none = { ...wake("wakeScales"), colors: ["no colour"] };
    const { uses } = palette({
      1: wake("wakeScales"),
      2: wake("wakeLine", 2),
      3: { type: "gradient", colors: COLORS } as PaletteEffectAttributes,
      4: none as PaletteEffectAttributes,
      // Of one colour: the line still has to know where the boat is.
      5: wake("wakeLine", 1),
      6: wake("wakeFade", 1),
      7: wake("wakeFade", 2),
      8: wake("wakeScales", 1),
    });
    expect(uses).toEqual({
      ...{ 1: "wake", 2: "line", 3: null, 4: null },
      ...{ 5: "line", 6: "line", 7: "line", 8: "wake" },
    });
  });
});

describe("in the game", () => {
  /** The passes in the order that they draw in. */
  function drawOrder(altView: boolean, trail = true) {
    const order: string[] = [];
    const settings = structuredClone(renderSettings);
    settings.passEnabled.trail = trail;
    const own: Record<string, unknown> = {
      altView,
      settings,
    };
    const renderer = new Proxy(own, {
      get(target, name: string) {
        if (name in target) return target[name];
        if (!name.endsWith("Pass")) return vi.fn();
        return new Proxy(
          {},
          {
            get: (_, method: string) => () => {
              if (method.startsWith("draw")) order.push(`${name}.${method}`);
            },
          },
        );
      },
    });
    own.gl = new Proxy({}, { get: () => () => {} });
    own.camera = { getWorldBounds: () => ({}) };
    (
      GPURenderer.prototype as unknown as {
        renderOverlays(camera: Float32Array, zoom: number): void;
      }
    ).renderOverlays.call(renderer as never, EVERYTHING, 4);
    return order;
  }

  it("draws them on the railroads and under the boats", () => {
    const order = drawOrder(false);
    const at = order.indexOf("wakePass.draw");
    expect(order.slice(at - 1, at + 2)).toEqual([
      "railroadPass.draw",
      "wakePass.draw",
      "unitPass.drawGround",
    ]);
  });

  it("leaves them out in alt view, and with the trails off", () => {
    for (const order of [drawOrder(true), drawOrder(false, false)]) {
      expect(order).toContain("unitPass.drawGround");
      expect(order).not.toContain("wakePass.draw");
    }
  });

  it("is off for players, whatever a saved settings file says", async () => {
    expect(createRenderSettings().mapOverlay.boatWakes).toBe(false);
    // Settings saved from the debug panel hold every value it shows.
    expect(renderSettings.mapOverlay).not.toHaveProperty("boatWakes");
    const path = "../../../../src/client/render/gl/render-settings.json";
    const mapOverlay = { ...renderSettings.mapOverlay, boatWakes: true };
    vi.resetModules();
    vi.doMock(path, () => ({ default: { ...renderSettings, mapOverlay } }));
    const again =
      await import("../../../../src/client/render/gl/RenderSettings");
    const settings: RenderSettings = again.createRenderSettings();
    expect(settings.mapOverlay.boatWakes).toBe(false);
    vi.doUnmock(path);
  });
});

/** A card has to show what a match does: BoatWakeStill.ts has its own way to get there. */
describe("on a card", () => {
  const CARD_FRAMES = 72;
  /**
   * Finds the moment of a match that is on the card of a wake, and returns the places
   * that differ even so. Null if it is none of its first six seconds.
   */
  function compare(attributes: PaletteEffectAttributes) {
    const still = boatWakeStill(attributes)!;
    const card = placesOf(still);
    // Longer bands are squeezed on a card, or some of the colours would be out of view.
    const { colors, colorSize } = attributes as unknown as {
      colors: string[];
      colorSize?: number;
    };
    const most = Math.floor(32 / colors.length);
    const drawn = setup({
      1:
        colorSize !== undefined && colorSize > most
          ? ({ ...attributes, colorSize: most } as typeof attributes)
          : attributes,
    });
    const { pass, state, clock } = drawn;
    const paths = new TrailPaths<true>(MAP, "boat", WAKE_TILES);
    paths.setLook(1, true);
    const head = { x: 100, y: 100 };
    for (let x = head.x - 30, tick = 0; x <= head.x; x++, tick++) {
      const pos = head.y * MAP + x;
      const unit = { id: 1, unitType: UT_TRANSPORT, ownerID: 1, pos };
      paths.update(new Map([[1, unit as UnitState]]), [1], tick);
    }
    const left = head.x - still.boat.x;
    const top = head.y - still.boat.y;

    /** The places where a card and a match don't have the same colour and strength. */
    const differences = (): string[] => {
      const { at, cells } = drawnBy(drawn);
      const sent = new Map<string, string>();
      for (const [[x, y]] of cells.values()) {
        const found = at(x, y);
        if (found === null || found[1] === 0) continue;
        const look = `${COLORS[found[0]]} ${found[1].toFixed(3)}`;
        // A cell is half a tile, so it has four of the card's places.
        for (const dx of [-0.125, 0.125])
          for (const dy of [-0.125, 0.125]) {
            const place = [x + dx - left, y + dy - top];
            if (place.every((p) => p > 0 && p < still.tiles))
              sent.set(place.join(), look);
          }
      }
      const shown = new Map(
        [...card].map(([place, { color, opacity }]) => [
          place,
          `${color} ${opacity.toFixed(3)}`,
        ]),
      );
      return [...new Set([...sent.keys(), ...shown.keys()])].filter(
        (place) => sent.get(place) !== shown.get(place),
      );
    };
    /** Which places have a colour, to find the card's frame without the shader. */
    const outline = (colors: Iterable<string>) => [...colors].sort().join(" ");
    const cardOutline = outline(
      [...card].map(([place, { color }]) => `${place} ${color}`),
    );
    const sentOutline = () => {
      const places: string[] = [];
      state.colors.forEach((color, i) => {
        const [x, y, made] = state.places.subarray(i * 5, i * 5 + 3);
        // Nothing is left to see of what is older.
        if (color === 0 || made >= 20.25) return;
        const hex = COLORS[(color & ~SOFT_BIT) - 1];
        for (const dx of [-0.125, 0.125])
          for (const dy of [-0.125, 0.125]) {
            const place = [x + dx - left, y + dy - top];
            if (place.every((p) => p > 0 && p < still.tiles))
              places.push(`${place.join()} ${hex}`);
          }
      });
      return outline(places);
    };

    for (let frame = 0; frame < CARD_FRAMES; frame++) {
      clock.ms = (frame * 1000) / 12;
      // Where the boat is at the start of a tick.
      pass.update([...paths.getPaths()]);
      pass.draw(EVERYTHING, 8);
      if (sentOutline() === cardOutline) return differences();
    }
    return null;
  }

  it.each(MOVING)("is %s as in a match, to the last cell", (style) => {
    const atEnds = settingsOf(style).flatMap((s) =>
      [s.min as number, s.max as number].map((value) =>
        wake(style, 4, { [s.key]: value }),
      ),
    );
    for (const attributes of [
      ...[1, 2, 3, 5, 8].map((count) => wake(style, count)),
      ...atEnds,
    ])
      expect(compare(attributes), JSON.stringify(attributes)).toEqual([]);
  });
});
