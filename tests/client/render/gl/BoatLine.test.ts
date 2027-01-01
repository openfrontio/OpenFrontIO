/**
 * The line from a boat with a wake back to where it set off. The whole of
 * trail.frag.glsl runs here in JavaScript, over what TrailManager, TrailPaths and
 * TrailPass make of boats that sail.
 */

import { WAKE_STYLES, type WakeStyle } from "@openfront/shared/EffectSettings";
import { describe, expect, it } from "vitest";
import { TrailManager } from "../../../../src/client/render/frame/TrailManager";
import {
  boatPaths,
  FIRST_BOAT_SLOT,
} from "../../../../src/client/render/frame/TrailPaths";
import { TrailPass } from "../../../../src/client/render/gl/passes/TrailPass";
import { wakeLineColor } from "../../../../src/client/render/gl/passes/wake/WakeLines";
import { isMovingWake } from "../../../../src/client/render/gl/passes/wake/WakePatterns";
import type { RenderSettings } from "../../../../src/client/render/gl/RenderSettings";
import {
  EFFECT_PALETTE_BLOCKS,
  getPaletteSize,
  MAX_TRAIL_COLORS,
} from "../../../../src/client/render/gl/utils/ColorUtils";
import type { PaletteEffectAttributes } from "../../../../src/client/render/gl/utils/EffectPalette";
import { writePlayerEffects } from "../../../../src/client/render/gl/utils/PlayerPalette";
import {
  UT_TRANSPORT,
  type UnitState,
} from "../../../../src/client/render/types";
import { fakeTrailGl } from "./NukeTrailFixtures";
import { pixelShader } from "./runBlastShader";

const W = 260;
const H = 120;
const ALPHA = 150 / 255;
const PLAYER_COLOR = [0.25, 0.5, 0.75, 1];
const ALLY_COLOR = [0.1, 0.9, 0.3, 1];

type Tile = readonly [x: number, y: number];
type Item = Partial<Record<"transportShipTrail", { type: string }>>;
const ref = ([x, y]: Tile) => y * W + x;
const sea = (
  type: WakeStyle | "gradient" | "transition",
  own: object,
): Item => ({
  transportShipTrail: { type, ...own },
});
const RED_BLUE = ["#ff0000", "#0000ff"];

const INPUTS = [
  ...["uTrailTex", "uPalette", "uAffiliation", "uEffect", "uTrailSteps"],
  ...["uTrailPages", "uBoatHeads", "uHasBoatHeads", "uHasWakes"],
  ...["uLineTime", "uMapSize", "uTrailAlpha", "uTime", "uAltView", "vWorldPos"],
];

/**
 * The shader as the graphics card gets it, without the parts for a define it hasn't. How
 * it finds a tile's distance in the pages is for TrailStepPages.test.ts.
 */
function preprocessed(source: string): string {
  return source
    .replace(
      /^#ifdef (\w+)\n([^]*?)^#endif$/gm,
      (_, name: string, body: string) =>
        source.includes(`#define ${name} `) ? body : "",
    )
    .replace(/^uvec2 trailStep\([^]*?^\}/m, "");
}

function match(
  items: Record<number, Item>,
  {
    hasWakes = true,
    altView = false,
    reducedMotion = false,
    isLate = false,
  } = {},
) {
  const trails = new TrailManager(W, H);
  const boats = boatPaths(W);
  const effects = new Float32Array(
    getPaletteSize() * MAX_TRAIL_COLORS * EFFECT_PALETTE_BLOCKS * 4,
  );
  const showItems = () => {
    for (const [id, item] of Object.entries(items))
      writePlayerEffects(
        effects,
        Number(id),
        (type) =>
          item[type as keyof Item] as PaletteEffectAttributes | undefined,
        {
          setNukeTrailSpiral: () => {},
          clearNukeTrailSpiral: () => {},
          setBoatTrailPath: (owner, use) => {
            boats.setLook(owner, use);
            if (use !== null) trails.makeSteps();
          },
        },
        true,
      );
  };
  if (!isLate) showItems();

  const { gl, state } = fakeTrailGl();
  const sources: string[] = [];
  const uniforms: Record<string, unknown> = {};
  /** What is in each texture that the pass made. */
  const textures = new Map<unknown, { data: ArrayLike<number> | null }>();
  let bound: unknown;
  const set = ({ name }: { name: string }, ...values: number[]) => {
    uniforms[name] = values.length === 1 ? values[0] : values;
  };
  const watching = new Proxy(gl, {
    get(target, name: string) {
      const own: Record<string, (...args: never[]) => void> = {
        uniform1f: set as never,
        uniform1i: set as never,
        uniform2f: set as never,
        shaderSource: (_: unknown, source: string) => void sources.push(source),
        bindTexture: (_: unknown, texture: unknown) => void (bound = texture),
        texSubImage2D: (...args: unknown[]) => {
          const [, , x, y, , rows] = args as number[];
          const from = args[8] as Float32Array;
          const now = textures.get(bound)?.data as Float32Array | undefined;
          if (rows === 1 && x === 0 && y === 0) now?.set(from);
        },
        texImage2D: (...args: unknown[]) => {
          const data = args[8] as Float32Array | null;
          textures.set(bound, { data: data && data.slice() });
        },
      };
      const known = target[name as keyof typeof target] as unknown;
      if (!own[name]) return known;
      return (...args: never[]) => {
        own[name](...args);
        return (known as (...args: never[]) => unknown)(...args);
      };
    },
  });
  const clock = { ms: 0 };
  const pass = new TrailPass(
    watching,
    W,
    H,
    { name: "trails" },
    { name: "palette" },
    { name: "effects" },
    { mapOverlay: { trailAlpha: ALPHA } } as RenderSettings,
    () => reducedMotion,
  );
  pass.setTimeFn(() => clock.ms, 0);
  pass.setAltView(altView);

  const units = new Map<number, UnitState>();
  let now = 0;
  const world = {
    trails,
    boats,
    clock,
    sources,
    state,
    showItems,
    /** A tick in which these units are at a tile. The others are gone. */
    tick(
      at: Record<number, Tile>,
      kinds: Record<number, [owner: number, type: string]> = {},
    ) {
      for (const id of units.keys()) if (!at[id]) units.delete(id);
      for (const [key, tile] of Object.entries(at)) {
        const id = Number(key);
        const before = units.get(id);
        const [ownerID, unitType] = kinds[id] ?? [
          before?.ownerID ?? 1,
          before?.unitType ?? UT_TRANSPORT,
        ];
        const pos = ref(tile);
        const lastPos = before?.pos ?? pos;
        units.set(id, { id, unitType, ownerID, pos, lastPos } as UnitState);
      }
      const ids = [...units.keys()];
      now++;
      boats.update(units, ids, now);
      trails.update(units, ids, undefined, boats);
      pass.setBoatPaths(boats.getPaths());
    },
    /** A boat goes from tile to tile, a tile in each tick. */
    sail(
      id: number,
      route: readonly Tile[],
      others: Record<number, Tile> = {},
    ) {
      let [x, y] = route[0];
      world.tick({ ...others, [id]: [x, y] });
      for (const [toX, toY] of route.slice(1))
        while (x !== toX || y !== toY) {
          x += Math.sign(toX - x);
          y += Math.sign(toY - y);
          world.tick({ ...others, [id]: [x, y] });
        }
    },
    /** What the map's pixels get now, red, green, blue and alpha, or null. */
    look() {
      pass.setHasWakes(hasWakes);
      pass.setLiveRef(trails.getTrailState(), trails.getTrailSteps());
      pass.draw(new Float32Array(9));
      const source = sources
        .filter((text) => text.includes("fragColor"))
        .pop()!;
      const steps = trails.getTrailSteps();
      const state = trails.getTrailState();
      const boatHeads = [...textures.values()]
        .map(({ data }) => data)
        .find((data) => data instanceof Float32Array);
      const four = (from: ArrayLike<number>, at: number) =>
        Array.from({ length: 4 }, (_, i) => from[at + i]);
      const fetch: Record<string, (x: number, y: number) => number[]> = {
        trails: (x, y) => [state[y * W + x]],
        effects: (x, y) => four(effects, (y * getPaletteSize() + x) * 4),
        affiliation: () => ALLY_COLOR,
        boatHeads: (x) => four(boatHeads!, x * 4),
      };
      const shade = pixelShader(preprocessed(source), INPUTS, {
        texelFetch: (texture: string, at: { v: number[] }) =>
          fetch[texture](at.v[0], at.v[1]),
        trailStep: ({ v: [x, y] }: { v: number[] }) => [
          steps!.slotAt(ref([x, y])),
          steps!.distanceAt(ref([x, y])),
        ],
        texture: () => PLAYER_COLOR,
      });
      // As they are now: the next frame changes them.
      const given = { ...uniforms };
      return ([x, y]: Tile) =>
        shade({
          ...given,
          ...{ uTrailTex: "trails", uPalette: "", uEffect: "effects" },
          ...{ uAffiliation: "affiliation", uTrailSteps: "steps" },
          // Reading a table that isn't there fails.
          uBoatHeads: boatHeads ? "boatHeads" : "none",
          vWorldPos: [x + 0.5, y + 0.5],
        } as never);
    },
  };
  return world;
}

const BEHIND = [0, 3, 7, 15, 24, 60];
/** Whether a boat covers a tile: it is a diamond, two tiles to each side. */
const covers = (boat: Tile, [x, y]: Tile) =>
  Math.abs(x - boat[0]) + Math.abs(y - boat[1]) <= 2;
/** A boat that has come 80 tiles straight on. What is `behind` it. */
function crossing(item: Item, options?: Parameters<typeof match>[1]) {
  const world = match({ 1: item }, options);
  world.sail(1, [
    [10, 50],
    [90, 50],
  ]);
  return {
    world,
    at: (seconds: number) => {
      world.clock.ms = seconds * 1000;
      const look = world.look();
      return (behind: number) => look([90 - behind, 50]);
    },
  };
}

describe("a line with bands", () => {
  const item = sea("wakeLine", { colors: RED_BLUE, bandLength: 5 });

  it("has them 5 tiles long, and going back 5 tiles a second over the map", () => {
    const { at } = crossing(item);
    for (const seconds of [0, 1, 1.4]) {
      const look = at(seconds);
      for (const behind of BEHIND) {
        const band = Math.floor((behind - 80 - 5 * seconds) / 5);
        const isRed = band % 2 === 0;
        expect(look(behind), `${behind}, ${seconds}`).toEqual(
          behind < 3 ? null : [isRed ? 1 : 0, 0, isRed ? 0 : 1, ALPHA],
        );
      }
    }
  });

  it("has them pass the boat at 15 tiles a second", () => {
    const { world, at } = crossing(item);
    const before = at(0);
    const seen = Array.from({ length: 40 }, (_, behind) => before(behind));
    for (const x of [91, 92]) world.tick({ 1: [x, 50] });
    world.clock.ms = 200;
    const after = world.look();
    for (let behind = 3; behind < 40; behind++)
      expect(after([92 - behind - 3, 50]), `${behind}`).toEqual(seen[behind]);
  });

  it("is today's line in one colour, but for the boat", () => {
    for (const style of ["wakeLine", "wakeFade"] as const) {
      const { at } = crossing(sea(style, { colors: ["#ff0000"] }));
      for (const behind of BEHIND)
        expect(at(1)(behind)).toEqual(behind < 3 ? null : [1, 0, 0, ALPHA]);
    }
  });
});

describe("a line that fades", () => {
  const item = sea("wakeFade", { colors: RED_BLUE, fadeLength: 24 });

  it("has the first colour for 0.29 of its length and the second from its end", () => {
    const { at } = crossing(item);
    for (const seconds of [0, 1, 3]) {
      const look = at(seconds);
      // It sways by an eighth of its length, there and back in four seconds.
      const sway = { 0: 0, 1: 0.125, 3: -0.125 }[seconds]!;
      for (const behind of BEHIND) {
        const part = Math.min(
          1,
          Math.max(0, (behind / 24 + sway - 0.29) / 0.71),
        );
        if (behind < 3) {
          expect(look(behind)).toBeNull();
          continue;
        }
        const [r, g, b, a] = look(behind)!;
        expect(r, `${behind}, ${seconds}`).toBeCloseTo(1 - part, 6);
        expect(g).toBe(0);
        expect(b).toBeCloseTo(part, 6);
        expect(a).toBe(ALPHA);
      }
    }
    const still = at(0);
    expect(still(3)).toEqual([1, 0, 0, ALPHA]);
    expect(still(24)).toEqual([0, 0, 1, ALPHA]);
    expect(still(80)).toEqual([0, 0, 1, ALPHA]);
  });
});

it("is the same on a card as in a match", () => {
  const colors = [
    [1, 0, 0],
    [0, 0, 1],
  ];
  for (const [style, key, values] of [
    ["wakeLine", "bandLength", [2, 3, 5, 7, 20]],
    ["wakeFade", "fadeLength", [12, 24, 48]],
  ] as const)
    for (const value of values) {
      const { at } = crossing(sea(style, { colors: RED_BLUE, [key]: value }));
      const look = { style, colorCount: 2, settings: [value] };
      for (const seconds of [0, 0.7, 1, 2.5, 61.3]) {
        const inMatch = at(seconds);
        for (let behind = 3; behind <= 80; behind++) {
          const [from, to, part] = wakeLineColor(look, behind, seconds, 80);
          const color = inMatch(behind)!;
          [0, 1, 2].forEach((i) =>
            expect(
              color[i],
              `${style} ${value}, ${behind}, ${seconds}`,
            ).toBeCloseTo(
              colors[from][i] + (colors[to][i] - colors[from][i]) * part,
              6,
            ),
          );
        }
      }
    }
});

describe("the line behind a wake that moves", () => {
  /** Dark, as the sea, light. */
  const COLORS = ["#00001e", "#4785b5", "#ffffff", "#001e00", "#5090c0"];
  const item = sea("wakeScales", { colors: COLORS });

  it("comes as the wake goes, and holds 40% to where the boat set off", () => {
    const look = crossing(item).at(0);
    const strength = (behind: number) => look(behind)?.[3] ?? 0;
    for (let behind = 0; behind <= 10; behind++)
      expect(strength(behind)).toBe(0);
    for (let behind = 11; behind <= 20; behind++)
      expect(strength(behind)).toBeCloseTo((0.4 * (behind - 10)) / 10.5, 6);
    for (let behind = 21; behind <= 80; behind++)
      expect(strength(behind)).toBeCloseTo(0.4, 6);
  });

  it("has the colours that stand out most from water, in long bands that stand still", () => {
    const { world, at } = crossing(item);
    const blue = 30 / 255;
    // Its first, third and fourth colour, from the launch point on.
    for (const seconds of [0, 3]) {
      const look = at(seconds);
      expect(look(80)).toEqual([0, 0, Math.fround(blue), 0.4]);
      expect(look(80 - 31)!.slice(0, 3)).toEqual([0, 0, Math.fround(blue)]);
      expect(look(80 - 32)!.slice(0, 3)).toEqual([1, 1, 1]);
    }
    world.sail(1, [
      [90, 50],
      [200, 50],
    ]);
    const look = world.look();
    expect(look([10 + 64, 50])!.slice(0, 3)).toEqual([0, Math.fround(blue), 0]);
    expect(look([10 + 96, 50])!.slice(0, 3)).toEqual([0, 0, Math.fround(blue)]);
  });

  it("uses every colour of an item with fewer than three", () => {
    for (const colors of [["#4785b5"], ["#4785b5", "#5090c0"]]) {
      const look = crossing(sea("wakeScales", { colors })).at(0);
      const seen = [80, 40].map((behind) => Math.round(look(behind)![0] * 255));
      expect(seen).toEqual(colors.length === 1 ? [0x47, 0x47] : [0x47, 0x50]);
    }
  });

  it("goes on to the boat while the wakes aren't drawn", () => {
    const look = crossing(item, { hasWakes: false }).at(0);
    for (const behind of BEHIND)
      expect(look(behind)![3], `${behind}`).toBeCloseTo(0.4, 6);
  });
});

describe("the boat", () => {
  const items = [
    sea("wakeLine", { colors: RED_BLUE, bandLength: 4 }),
    sea("wakeFade", { colors: RED_BLUE, fadeLength: 24 }),
  ];
  /** Every tile of the boat's whole way has its line, but for those it covers. */
  const expectRoundBoat = (
    world: ReturnType<typeof match>,
    boat: Tile,
    what: string,
  ) => {
    const look = world.look();
    const state = world.trails.getTrailState();
    let covered = 0;
    for (let y = boat[1] - 9; y <= boat[1] + 9; y++)
      for (let x = boat[0] - 9; x <= boat[0] + 9; x++) {
        const isLine = state[ref([x, y])] !== 0;
        const isFree = isLine && !covers(boat, [x, y]);
        if (isLine && !isFree) covered++;
        expect(look([x, y]) !== null, `${what}: ${x}, ${y}`).toBe(isFree);
      }
    expect(covered).toBeGreaterThan(0);
  };

  it("has its line start behind it, straight on, aslant and round bends", () => {
    for (const item of items) {
      const world = match({ 1: item });
      // Steps of more than a tile, as boats make them, on a way that comes back close by.
      const turns: Tile[] = [
        [40, 50],
        [60, 50],
        [60, 62],
        [63, 62],
        [63, 50],
        [75, 62],
        [72, 59],
        [72, 80],
      ];
      let [x, y] = turns[0];
      world.tick({ 1: [x, y] });
      expectRoundBoat(world, [x, y], "at the port");
      for (const [toX, toY] of turns.slice(1))
        while (x !== toX || y !== toY) {
          x += Math.sign(toX - x) * Math.min(2, Math.abs(toX - x));
          y += Math.sign(toY - y) * Math.min(2, Math.abs(toY - y));
          world.tick({ 1: [x, y] });
          expectRoundBoat(world, [x, y], `at ${x}, ${y}`);
        }
      // It waits, and nothing changes.
      world.tick({ 1: [x, y] });
      expectRoundBoat(world, [x, y], "waiting");
    }
  });

  it("leaves no gap in another boat's line when it lands", () => {
    for (const item of items) {
      const world = match({ 1: item });
      // The second goes along the line of the first, and lands on it.
      world.sail(1, [
        [20, 50],
        [90, 50],
      ]);
      world.sail(
        2,
        [
          [40, 40],
          [40, 50],
          [50, 50],
        ],
        { 1: [90, 50] },
      );
      expect(world.look()([50, 50])).toBeNull();
      world.tick({ 1: [90, 50] });
      const look = world.look();
      for (let x = 20; x < 88; x++)
        expect(look([x, 50]), `${x}`).not.toBeNull();
      for (let y = 40; y < 50; y++) expect(look([40, y])).toBeNull();
    }
  });

  it("keeps the line of another boat over it, as today", () => {
    const world = match({ 1: items[0] });
    world.sail(1, [
      [30, 50],
      [51, 50],
    ]);
    // It waits, and the other passes right behind it.
    world.sail(
      2,
      [
        [50, 30],
        [50, 70],
      ],
      { 1: [51, 50] },
    );
    const look = world.look();
    for (const y of [49, 50, 51]) expect(look([50, y])).not.toBeNull();
    expect(look([49, 50])).toBeNull();
  });
});

describe("in a match", () => {
  const bands = sea("wakeLine", { colors: RED_BLUE, bandLength: 4 });

  it("has the newer of two boats on top, and keeps it there", () => {
    const world = match({
      1: bands,
      2: sea("wakeFade", { colors: ["#00ff00"], fadeLength: 12 }),
      3: sea("wakeLine", { colors: ["#00ff00", "#00ff01"], bandLength: 20 }),
    });
    const first: Tile[] = [
      [20, 50],
      [80, 50],
    ];
    world.sail(1, first);
    // The other goes along the same tiles for a while.
    world.tick({ 1: [81, 50], 7: [40, 49] }, { 7: [3, UT_TRANSPORT] });
    for (let i = 0; i < 20; i++)
      world.tick({ 1: [82 + i, 50], 7: [40 + i, 50] });
    for (let i = 0; i < 30; i++) {
      world.clock.ms += 100;
      world.tick({ 1: [102 + i, 50], 7: [59, 51 + i] });
      const look = world.look();
      // The last of them is under the boat at first.
      for (const x of i < 2 ? [40, 48] : [40, 48, 59])
        expect(look([x, 50])![1]).toBe(1);
      for (const x of [39, 60]) expect(look([x, 50])![1]).toBe(0);
    }
    // It has landed: those tiles are still claimed by the first boat's line.
    world.tick({ 1: [132, 50] });
    const look = world.look();
    expect(look([59, 60])).toBeNull();
    // As today they keep the newer one's colour, now without its distances.
    for (const x of [40, 48, 59])
      expect(look([x, 50]), `${x}`).toEqual([0, 1, 0, ALPHA]);
  });

  it("stays at 40% behind a wake where a newer boat of the same player was sunk", () => {
    // The first colour looks like the sea, so it's the second that has to be seen.
    const world = match({
      1: sea("wakeScales", { colors: ["#4785b5", "#ffffff"] }),
    });
    world.sail(1, [
      [20, 50],
      [50, 50],
    ]);
    // Another leaves from there too, 30 tiles behind it.
    for (let i = 0; i <= 60; i++)
      world.tick({ 1: [51 + i, 50], 2: [20 + i, 50] });
    const strength = (x: number) => world.look()([x, 50])![3];
    for (let x = 20; x <= 55; x++) expect(strength(x)).toBeCloseTo(0.4, 6);
    for (let i = 1; i <= 20; i++) {
      world.tick({ 1: [111 + i, 50] });
      const look = world.look();
      for (let x = 20; x <= 80; x++)
        expect(look([x, 50]), `${x}`).toEqual([1, 1, 1, 0.4]);
      for (let x = 81; x <= 90 + i; x++)
        expect(look([x, 50])![3], `${x}`).toBeCloseTo(0.4, 6);
    }
  });

  it("never goes past the launch point of a short crossing", () => {
    for (const item of [
      bands,
      sea("wakeFade", { colors: RED_BLUE, fadeLength: 24 }),
      sea("wakeFlame", { colors: RED_BLUE }),
    ]) {
      const world = match({ 1: item }, { hasWakes: false });
      world.sail(1, [
        [20, 50],
        [24, 50],
      ]);
      const look = world.look();
      const drawn = Array.from({ length: 20 }, (_, i) => 12 + i).filter(
        (x) => look([x, 50]) !== null,
      );
      const isLine = item.transportShipTrail!.type !== "wakeFlame";
      expect(drawn).toEqual(isLine ? [20, 21] : [20, 21, 22, 23, 24]);
    }
  });

  it("is a plain line in the first colour where the distance isn't known", () => {
    for (const style of ["wakeLine", "wakeFade"] as const) {
      const world = match(
        { 1: sea(style, { colors: RED_BLUE }) },
        { isLate: true },
      );
      world.sail(1, [
        [20, 50],
        [40, 50],
      ]);
      world.showItems();
      // Nor is it known then where the boat is, so the line goes on to it as today's.
      for (const at of [20, 30, 40])
        expect(world.look()([at, 50]), style).toEqual([1, 0, 0, ALPHA]);
      world.sail(1, [
        [40, 50],
        [100, 50],
      ]);
      const look = world.look();
      for (const at of [20, 30, 39])
        expect(look([at, 50]), style).toEqual([1, 0, 0, ALPHA]);
      const later = Array.from({ length: 50 }, (_, i) => look([50 + i, 50]));
      expect(later.some((pixel) => pixel === null || pixel[2] > 0)).toBe(true);
    }
  });

  it("has the clearest colour at 40% there behind every wake that moves", () => {
    const moving = WAKE_STYLES.filter(isMovingWake);
    expect(moving).toHaveLength(10);
    for (const style of moving)
      for (const [colors, clearest] of [
        [
          ["#4785b5", "#ffffff", "#5090c0", "#4080b0"],
          [1, 1, 1],
        ],
        [
          ["#4785b5", "#000000"],
          [0, 0, 0],
        ],
        [["#ffffff"], [1, 1, 1]],
      ] as const) {
        const item = sea(style, { colors });
        const world = match({ 1: item }, { isLate: true });
        world.sail(1, [
          [20, 50],
          [40, 50],
        ]);
        world.showItems();
        // The picture of the paths may still be missing: then the plain shader draws.
        for (const at of [20, 30, 40])
          expect(world.look()([at, 50]), style).toEqual([...clearest, 0.4]);
        world.sail(1, [
          [40, 50],
          [100, 50],
        ]);
        const look = world.look();
        for (const at of [20, 30, 39])
          expect(look([at, 50]), style).toEqual([...clearest, 0.4]);
        for (let at = 41; at <= 79; at++)
          expect(look([at, 50])![3], `${style} ${at}`).toBeCloseTo(0.4, 6);
      }
  });

  it("uses a slot again after a landing, with nothing left of the first", () => {
    const world = match({ 1: bands });
    world.sail(1, [
      [20, 50],
      [70, 50],
    ]);
    world.tick({});
    const gone = world.look();
    for (let x = 20; x <= 70; x++) expect(gone([x, 50])).toBeNull();
    for (let i = 0; i < 30; i++) world.tick({});
    world.sail(2, [
      [30, 60],
      [60, 60],
    ]);
    expect(world.boats.get(2)!.slot).toBe(FIRST_BOAT_SLOT);
    const look = world.look();
    for (let behind = 3; behind <= 30; behind++) {
      const band = Math.floor((behind - 30) / 4);
      expect(look([60 - behind, 60])![0]).toBe(band % 2 === 0 ? 1 : 0);
    }
  });

  it("has no room for the 1025th boat, which gets a line without bands", () => {
    for (const [item, pixel] of [
      [bands, [1, 0, 0, ALPHA]],
      [sea("wakeScales", { colors: ["#4785b5", "#ffffff"] }), [1, 1, 1, 0.4]],
    ] as const) {
      const world = match({ 1: item });
      // They wait, and the last two sail.
      const waiting: Record<number, Tile> = {};
      for (let id = 1; id <= 1023; id++)
        waiting[id] = [id % W, 60 + Math.floor(id / W)];
      for (let i = 0; i <= 60; i++)
        world.tick({ ...waiting, 1024: [10 + i, 30], 1025: [10 + i, 50] });
      expect(world.boats.get(1024)!.slot).toBe(FIRST_BOAT_SLOT + 1023);
      expect(world.boats.get(1025)!.slot).toBe(FIRST_BOAT_SLOT + 1024);
      const look = world.look();
      for (let x = 10; x <= 70; x++)
        expect(look([x, 50]), `${x}`).toEqual(pixel);
      const colors = new Set<string>();
      for (let x = 10; x <= 50; x++) colors.add(`${look([x, 30])}`);
      expect(colors.size).toBeGreaterThan(1);
    }
  });

  it("asks for the boats' distances in full precision", () => {
    const { world } = crossing(bands);
    world.look();
    const source = world.sources.find((text) => text.includes("TRAIL_PATHS 1"));
    expect(source).toMatch(/uniform highp sampler2D +uBoatHeads;/);
  });

  it("stands still for players who asked for less motion", () => {
    for (const item of [
      bands,
      sea("wakeFade", { colors: RED_BLUE, fadeLength: 24 }),
    ]) {
      const { at } = crossing(item, { reducedMotion: true });
      const [before, after] = [at(0), at(1.3)];
      for (let behind = 0; behind <= 80; behind++)
        expect(after(behind)).toEqual(before(behind));
    }
  });

  it("is as today in alt view", () => {
    for (const style of ["wakeLine", "wakeFade", "wakePlait"] as const) {
      const { at } = crossing(sea(style, { colors: RED_BLUE }), {
        altView: true,
      });
      for (const behind of BEHIND)
        expect(at(1)(behind)).toEqual([...ALLY_COLOR.slice(0, 3), ALPHA]);
    }
  });

  it("leaves the older trails as they were, also beside one with a wake", () => {
    const colors = ["#ff0000", "#00ff00", "#0000ff"];
    const rgb = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    const mixed = (at: number) => {
      const i = Math.floor(at);
      const [a, b] = [rgb[i % 3], rgb[(i + 1) % 3]];
      return a.map((v, c) => v + (b[c] - v) * (at % 1));
    };
    const fract = (v: number) => v - Math.floor(v);
    const wanted: [Item, (x: number, y: number, s: number) => number[]][] = [
      [
        sea("gradient", { colors, colorSize: 4, movementSpeed: 3 }),
        (x, y, s) => mixed(fract((x + y + 1 - s * 3) / 12) * 3),
      ],
      [
        sea("transition", { colors, frequency: 2 }),
        (_x, _y, s) => mixed(s * 2),
      ],
      [{}, () => PLAYER_COLOR.slice(0, 3)],
    ];
    for (const [item, color] of wanted)
      for (const hasOther of [false, true]) {
        const world = match(hasOther ? { 1: item, 2: bands } : { 1: item });
        world.tick(
          { 1: [10, 50], 2: [10, 80] },
          { 1: [1, UT_TRANSPORT], 2: [2, UT_TRANSPORT] },
        );
        for (let i = 1; i < 40; i++)
          world.tick({ 1: [10 + i, 50], 2: [10 + i, 80] });
        for (const seconds of [0, 1.3]) {
          world.clock.ms = seconds * 1000;
          const look = world.look();
          for (let x = 10; x < 50; x++) {
            const pixel = look([x, 50])!;
            color(x, 50, seconds).forEach((v, c) =>
              expect(pixel[c]).toBeCloseTo(v, 6),
            );
            expect(pixel[3]).toBe(ALPHA);
          }
        }
        expect(world.sources.some((s) => s.includes("TRAIL_PATHS 1"))).toBe(
          hasOther,
        );
      }
  });
});
