/**
 * How the previews in the shop and the inventory use the explosions' pass. The passes
 * are replaced: only the calls they get matter here.
 */

import type { NukeExplosionAttributes } from "@openfront/shared/CosmeticSchemas";
import {
  EFFECT_SETTINGS,
  offersBomb,
  perBomb,
  WAKE_STYLES,
} from "@openfront/shared/EffectSettings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CosmeticPreviewHandle,
  CosmeticPreviewRequest,
  PreviewTeam,
} from "../../../../src/client/cosmetic-preview/api";
import { PREVIEW_TEAMS } from "../../../../src/client/cosmetic-preview/checks";
import type { ResolvedCosmetic } from "../../../../src/client/Cosmetics";
import { TRAIL_STEP_BIT } from "../../../../src/client/render/frame/TrailManager";
import {
  FIRST_BOAT_SLOT,
  type TrailPath,
} from "../../../../src/client/render/frame/TrailPaths";
import type { TrailSteps } from "../../../../src/client/render/frame/TrailSteps";
import { isMovingWake } from "../../../../src/client/render/gl/passes/wake/WakePatterns";
import { createThemeSettings } from "../../../../src/client/render/gl/RenderSettings";
import { getPaletteSize } from "../../../../src/client/render/gl/utils/ColorUtils";
import { FIRST_WAKE_STYLE_ID } from "../../../../src/client/render/gl/utils/EffectPalette";
import type { CosmeticPreviewConfig } from "../../../../src/client/render/preview/CosmeticPreviewRenderer";
import type { LookConfig as Look } from "../../../../src/client/render/preview/LookScene";
import { SettingsTheme } from "../../../../src/client/theme/ThemeProvider";
import { resolvePlayerColors } from "../../../../src/client/view/PlayerColors";
import { teamPattern } from "../../../../src/client/view/TeamPattern";
import { attributesToExplosionParams } from "../../../../src/client/WebGLFrameBuilder";
import { BOIL, fakeBlastGl } from "./BlastFixtures";

/** Calls to WebGL and to the passes, in order. */
const { gl, state } = fakeBlastGl();

const passes = vi.hoisted(() => ({
  calls: undefined as string[] | undefined,
  /** What each was made with. */
  made: {} as Record<string, unknown[]>,
  /** What a method returns, by pass and name. */
  answers: {} as Record<string, (...args: unknown[]) => unknown>,
  /** A pass that writes down what it is asked for. */
  recorder: (name: string) =>
    class {
      constructor(...args: unknown[]) {
        passes.made[name] = args;
        return new Proxy(this, {
          get:
            (_target, method) =>
            (...given: unknown[]) => {
              const call = `${name}.${String(method)}`;
              passes.calls?.push(call);
              return passes.answers[call]?.(...given);
            },
        });
      }
    },
}));

const wakes = vi.hoisted(() => ({
  /** Whether players see them. */
  areLive: false,
  /** Whether the graphics card refuses what draws them. */
  haveFailed: false,
}));
vi.mock("@openfront/shared/EffectSettings", async (original) => ({
  ...(await original<object>()),
  get BOAT_WAKES_LIVE() {
    return wakes.areLive;
  },
}));
vi.mock("../../../../src/client/render/gl/passes/WakePass", () => ({
  WakePass: class {
    constructor(...args: unknown[]) {
      const pass = new (passes.recorder("wake"))(...args);
      return new Proxy(this, {
        get: (_target, name) =>
          name === "isReady"
            ? !wakes.haveFailed
            : pass[name as keyof typeof pass],
      });
    }
  },
}));

const preview = vi.hoisted(() => ({ map: undefined as unknown }));
vi.mock("../../../../src/client/render/preview/loadPreviewMap", () => ({
  loadPreviewMap: () => preview.map,
}));
vi.mock("../../../../src/client/render/gl/initGL", () => ({
  initGL: () => ({ gl }),
}));
vi.mock(
  "../../../../src/client/render/gl/passes/fx-pass",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    FxPass: passes.recorder("fx"),
  }),
);
vi.mock("../../../../src/client/render/gl/passes/BorderComputePass", () => ({
  BorderComputePass: passes.recorder("border"),
}));
vi.mock("../../../../src/client/render/gl/passes/BorderStampPass", () => ({
  BorderStampPass: passes.recorder("borderStamp"),
}));
vi.mock("../../../../src/client/render/gl/passes/RailroadPass", () => ({
  RailroadPass: passes.recorder("railroad"),
}));
vi.mock("../../../../src/client/render/gl/passes/SpiralRibbonPass", () => ({
  SpiralRibbonPass: passes.recorder("spiral"),
}));
vi.mock("../../../../src/client/render/gl/passes/StructurePass", () => ({
  StructurePass: passes.recorder("structure"),
}));
vi.mock("../../../../src/client/render/gl/passes/TerrainPass", () => ({
  TerrainPass: passes.recorder("terrain"),
}));
vi.mock("../../../../src/client/render/gl/passes/TrailPass", () => ({
  TrailPass: passes.recorder("trail"),
}));
vi.mock("../../../../src/client/render/gl/passes/UnitPass", () => ({
  UnitPass: passes.recorder("unit"),
}));
vi.mock(
  "../../../../src/client/render/preview/passes/PreviewTerritoryPass",
  () => ({
    PREVIEW_OWNER_ID: 1,
    PreviewTerritoryPass: passes.recorder("territory"),
  }),
);

const { CosmeticPreviewRenderer } =
  await import("../../../../src/client/render/preview/CosmeticPreviewRenderer");
const {
  buildPreviewMap,
  getPreviewRailLoop,
  PREVIEW_CROSSING,
  PREVIEW_MAP_H,
  PREVIEW_MAP_W,
} = await import("../../../../src/client/render/preview/PreviewMap");

const { CosmeticRenderCanvas } =
  await import("../../../../src/client/components/cosmetics/CosmeticRenderCanvas");
const { previewModule } =
  await import("../../../../src/client/cosmetic-preview/preview");

const EXPLOSION = {
  mode: "NUKE_EXPLOSION",
  cosmeticUnitType: "Atom Bomb",
  explosionParams: BOIL,
} as const;

const makePreview = (
  options?: ConstructorParameters<typeof CosmeticPreviewRenderer>[2],
  size = { clientWidth: 400, clientHeight: 300 },
) =>
  new CosmeticPreviewRenderer(
    size as HTMLCanvasElement,
    buildPreviewMap(new Uint8Array(PREVIEW_MAP_W * PREVIEW_MAP_H)),
    options,
  );

// The inventory's whole look is so far out that a player would see the simpler
// version of their own item.
it("shows explosions in full, however small the preview is", () => {
  makePreview();
  const { made } = passes;
  // The seventh is simplifiesFarOut: FxPassFallback.test.ts has what it does.
  expect(made.fx[6]).toBe(false);
});

it("draws explosions off screen before it draws anything on the screen", () => {
  passes.calls = state.calls;
  const preview = makePreview();
  preview.setCosmetic({
    mode: "NUKE_EXPLOSION",
    cosmeticUnitType: "Atom Bomb",
  });

  const start = performance.now();
  let blasts = 0;
  for (let ms = 0; ms < 10_000; ms += 100) {
    state.calls.length = 0;
    preview.render(start + ms);
    const calls = state.calls.filter((c) =>
      /^fx\.(?!clear|isGettingReady)|^clear$|\.draw$/.test(c),
    );
    if (calls[0] === "fx.applyDeadUnits") {
      blasts++;
      calls.shift();
    }
    // A blast that lands in this frame is already in what is drawn off screen.
    expect(calls.slice(0, 4)).toEqual([
      "fx.tick",
      "fx.drawOffscreen",
      "clear",
      "terrain.draw",
    ]);
    expect(calls[calls.length - 1]).toBe("fx.draw");
    expect(calls.filter((c) => c.startsWith("fx."))).toHaveLength(3);
  }
  expect(blasts).toBeGreaterThan(0);
});

describe("while the explosion gets ready", () => {
  const LOOK = {
    territoryColors: [],
    effects: new Map(),
    explosionParams: BOIL,
  };
  /** Draws a second in frames of 100 ms. Returns when, if at all, a bomb landed. */
  const play = (preview: Preview, fromMs: number, seconds: number) => {
    const landed: number[] = [];
    for (let ms = fromMs; ms < fromMs + seconds * 1000; ms += 100) {
      state.calls.length = 0;
      preview.render(START + ms);
      expect(state.calls).toContain("fx.tick"); // it only gets ready in frames
      expect(state.calls).toContain("terrain.draw");
      if (state.calls.includes("fx.applyDeadUnits")) landed.push(ms);
    }
    return landed;
  };
  const START = 50_000;
  type Preview = ReturnType<typeof makePreview>;
  const isGettingReady = vi.fn<(...args: unknown[]) => boolean>();

  beforeEach(() => {
    passes.calls = state.calls;
    vi.spyOn(performance, "now").mockReturnValue(START);
    isGettingReady.mockReset().mockReturnValue(true);
    passes.answers = { "fx.isGettingReady": isGettingReady };
  });
  afterEach(() => {
    passes.answers = {};
    vi.restoreAllMocks();
  });

  it.each([
    ["one item", (p: Preview) => p.setCosmetic(EXPLOSION)],
    ["an item being edited", (p: Preview) => void p.updateCosmetic(EXPLOSION)],
    [
      "a whole look",
      (p: Preview) =>
        p.setLook({ ...LOOK, nukeUnitType: "Atom Bomb" } as unknown as Look),
    ],
  ])("stands still, and then plays in full: %s", (_, show) => {
    const inFull = makePreview();
    isGettingReady.mockReturnValue(false);
    show(inFull);
    const [flight] = play(inFull, 0, 5);
    expect(flight).toBeGreaterThan(3000);

    const preview = makePreview();
    isGettingReady.mockReturnValue(true);
    show(preview);
    expect(play(preview, 0, 8)).toEqual([]);
    isGettingReady.mockReturnValue(false);
    expect(play(preview, 8000, 5)).toEqual([7900 + flight]);
  });

  it("asks for the bomb that lands in the scene", () => {
    const askedFor = (show: (preview: Preview) => void) => {
      const preview = makePreview();
      show(preview);
      isGettingReady.mockClear();
      preview.render(START);
      return isGettingReady.mock.calls;
    };
    for (const [cosmeticUnitType, lands] of [
      ["Atom Bomb", "Atom Bomb"],
      ["Hydrogen Bomb", "Hydrogen Bomb"],
    ])
      expect(
        askedFor((p) => p.setCosmetic({ ...EXPLOSION, cosmeticUnitType })),
      ).toEqual([[lands, BOIL]]);
    expect(
      askedFor((p) =>
        p.setCosmetic({
          ...EXPLOSION,
          mode: "MIRV_CLUSTER",
          cosmeticUnitType: "MIRV",
        }),
      ),
    ).toEqual([["MIRV Warhead", BOIL]]);
    for (const [nukeUnitType, lands] of [
      ["Atom Bomb", "Atom Bomb"],
      ["Hydrogen Bomb", "Hydrogen Bomb"],
      ["MIRV", "MIRV Warhead"],
    ])
      expect(
        askedFor((p) =>
          p.setLook({ ...LOOK, nukeUnitType } as unknown as Look),
        ),
      ).toEqual([[lands, BOIL]]);
  });
});

// The cosmetic-preview package, for the effect editor: the new styles, drawn as
// in a match, whatever the game shows its players.
it("can draw the new styles, simpler far out as in a match", () => {
  const { made } = passes;
  const settings = () => made.fx[2] as { fx: { redrawnExplosions: boolean } };
  makePreview({ redrawnExplosions: true });
  expect(settings().fx.redrawnExplosions).toBe(true);
  expect(made.fx[6]).toBe(true);
  // And the game's own previews stay as they are.
  makePreview();
  expect(settings().fx.redrawnExplosions).toBe(false);
  expect(made.fx[6]).toBe(false);
});

describe("the boat wakes", () => {
  const START = 50_000;
  const COLORS = ["#401b30", "#a73527", "#f97c34"];
  const boat = (type: string, colors = COLORS) =>
    ({
      mode: "WARSHIP_BOAT_TRAIL",
      cosmeticUnitType: "Transport",
      effectAttributes: { type, colors, colorSize: 2, movementSpeed: 3 },
    }) as unknown as CosmeticPreviewConfig;
  type Preview = ReturnType<typeof makePreview>;
  type Unit = { pos: number; unitType: string };
  let ms = 0;
  // What the passes were last told.
  let paths: readonly TrailPath<unknown>[] = [];
  let effects = new Float32Array();
  let trail = new Uint16Array();
  let steps: TrailSteps | null = null;
  let boats: { slot: number; headDist: number; end: number }[] = [];
  let hasWakes: unknown;
  /** How many rows of the map each upload had. */
  let rows: number[] = [];
  let units: Unit[] = [];
  let updates = 0;
  /** The time that the wakes go by, and what they count from. */
  let clock: [() => number, number] | undefined;

  beforeEach(() => {
    ms = 0;
    updates = 0;
    paths = [];
    clock = undefined;
    steps = null;
    boats = [];
    rows = [];
    hasWakes = undefined;
    passes.calls = state.calls;
    delete passes.made.wake;
    vi.spyOn(performance, "now").mockImplementation(() => START + ms);
    passes.answers = {
      "fx.isGettingReady": () => false,
      "wake.update": (given) => {
        updates++;
        paths = given as TrailPath<unknown>[];
      },
      "wake.setEffects": (given) => {
        effects = (given as Float32Array).slice();
      },
      "wake.setTimeFn": (...given) => {
        clock = given as typeof clock;
      },
      "trail.setLiveRef": (given, along) => {
        trail = given as Uint16Array<ArrayBuffer>;
        steps = (along ?? null) as typeof steps;
        rows.push(PREVIEW_MAP_H);
      },
      "trail.applyLiveDelta": (given, first, last, _tiles, along) => {
        trail = given as Uint16Array<ArrayBuffer>;
        steps = (along ?? null) as typeof steps;
        rows.push(Math.max(0, (last as number) - (first as number) + 1));
      },
      "trail.setBoatPaths": (given) => {
        boats = given as typeof boats;
      },
      "trail.setHasWakes": (given) => {
        hasWakes = given;
      },
      "unit.updateUnits": (given) => {
        units = [...(given as Map<number, Unit>).values()];
      },
    };
  });
  afterEach(() => {
    wakes.areLive = wakes.haveFailed = false;
    passes.answers = {};
    vi.restoreAllMocks();
  });
  /** Draws frames of 50 ms for some seconds. Returns the calls of the last one. */
  const play = (preview: Preview, seconds: number) => {
    for (const end = ms + seconds * 1000; ms < end;) {
      ms += 50;
      state.calls.length = 0;
      preview.render(START + ms);
    }
    return [...state.calls];
  };
  const on = { newBoatWakes: true };
  const lineTiles = () => trail.filter((value) => value !== 0).length;
  /** Each tile from the launch point to the boat, once, with how far along it is. */
  const expectLine = () => {
    const tiles = [...trail.keys()].filter((ref) => trail[ref] !== 0);
    const { from, turn } = PREVIEW_CROSSING;
    const at = place(units[0]);
    const gone = Math.abs(at.x - from.x) + Math.abs(at.y - turn.y);
    expect(boats).toEqual([
      { slot: FIRST_BOAT_SLOT, headDist: gone, end: units[0].pos },
    ]);
    expect(tiles).toHaveLength(gone + 1);
    for (const ref of tiles) {
      const x = ref % PREVIEW_MAP_W;
      const y = Math.floor(ref / PREVIEW_MAP_W);
      expect([steps!.slotAt(ref), steps!.distanceAt(ref)]).toEqual([
        FIRST_BOAT_SLOT,
        Math.abs(x - from.x) + Math.abs(y - from.y),
      ]);
    }
  };
  const place = ({ pos }: Unit) => ({
    x: pos % PREVIEW_MAP_W,
    y: Math.floor(pos / PREVIEW_MAP_W),
  });
  /** The number that stands for a style in the palette, and the first colour's red. */
  const packed = () => {
    const size = getPaletteSize() * 4;
    return [effects[size + 4 + 3], effects[4]];
  };

  it.each(WAKE_STYLES.filter(isMovingWake))(
    "are drawn by the game's own pass, under the boat: %s",
    (style) => {
      const preview = makePreview(on);
      preview.setCosmetic(boat(style));
      const calls = play(preview, 3);
      const order = ["terrain.draw", "wake.draw", "unit.drawGround", "fx.draw"];
      expect(calls.filter((c) => order.includes(c))).toEqual(order);
      expect(paths).toHaveLength(1);
      expect(paths[0].ownerID).toBe(1);
      expect(paths[0].sampleCount).toBeGreaterThan(20);
      // And its line, from the launch point to the boat.
      expectLine();
      expect(hasWakes).toBe(true);
      expect(packed()).toEqual([
        FIRST_WAKE_STYLE_ID + WAKE_STYLES.indexOf(style),
        Math.fround(0x40 / 255),
      ]);
    },
  );

  it.each(["wakeLine", "wakeFade"])(
    "have their line alone for %s, and hand over only its rows",
    (style) => {
      const preview = makePreview(on);
      preview.setCosmetic(boat(style));
      rows = []; // without what it was made with
      for (let i = 0; i < 8; i++) {
        play(preview, 1);
        if (units.length > 0) expectLine();
        // It goes at once when the boat lands.
        else expect(lineTiles()).toBe(0);
      }
      expect(Math.max(...rows)).toBeLessThan(40);
      expect(passes.made.wake).toBeUndefined();
      // And nothing of it is left behind an older trail.
      preview.updateCosmetic(boat("gradient"));
      play(preview, 1);
      expect([...steps!.refs()]).toEqual([]);
    },
  );

  it("go on once in a tick, by the clock of the scene", () => {
    const preview = makePreview(on);
    preview.setCosmetic(boat("wakeFlame"));
    play(preview, 2);
    expect(updates).toBeGreaterThanOrEqual(20);
    expect(updates).toBeLessThanOrEqual(21);
    expect(clock![1]).toBe(START);
    expect(clock![0]()).toBe(START + ms);
    const { travelled } = paths[0];
    preview.setSpeed(0);
    play(preview, 1);
    expect(paths[0].travelled).toBe(travelled);
    expect(clock![0]()).toBe(START + 2000);
  });

  it("follow a boat that turns once and lands, again and again", () => {
    const preview = makePreview(on);
    preview.setCosmetic(boat("wakePlait"));
    let turns = 0;
    let landings = 0;
    let way = "";
    let left = 0;
    // Every look is halfway through a tick, and this one sees where the boat starts.
    play(preview, 0.05);
    let before = units[0] as Unit | undefined;
    expect(place(before!)).toEqual(PREVIEW_CROSSING.from);
    for (let i = 0; i < 200; i++) {
      play(preview, 0.1);
      const [now] = units as (Unit | undefined)[];
      if (!now && before) {
        landings++;
        expect(place(before)).toEqual(PREVIEW_CROSSING.to);
        // It has landed, and its wake is left to go.
        expect(paths[0].gone).toBe(true);
      }
      if (!now) left = paths.length;
      if (now && !before) {
        expect(place(now)).toEqual(PREVIEW_CROSSING.from);
        expect(left).toBe(0);
        way = "";
      }
      if (now && before) {
        const [a, b] = [place(before), place(now)];
        const step = [b.x - a.x, b.y - a.y];
        // A tile in each tick, or it would jerk.
        expect(Math.hypot(...step)).toBe(1);
        if (way !== "" && way !== String(step)) turns++;
        way = String(step);
      }
      before = now;
    }
    expect(landings).toBe(2);
    expect(turns).toBe(2);
  });

  it("aren't there while the game doesn't show them, nor for other items", () => {
    const shown = (
      options: Parameters<typeof makePreview>[0],
      config: CosmeticPreviewConfig,
    ) => {
      const preview = makePreview(options);
      preview.setCosmetic(config);
      state.calls.length = 0;
      const calls = play(preview, 1);
      expect(lineTiles() > 0).toBe(config.cosmeticUnitType === "Transport");
      return calls.some((c) => c.startsWith("wake."));
    };
    expect(shown({}, boat("wakeFlame"))).toBe(false);
    expect(shown({ redrawnExplosions: true }, boat("wakeScales"))).toBe(false);
    expect(shown(on, boat("gradient"))).toBe(false);
    expect(
      shown(on, { ...boat("wakeFlame"), cosmeticUnitType: "Warship" }),
    ).toBe(false);
    // Nor the two that are a line.
    expect(shown(on, boat("wakeLine"))).toBe(false);
    expect(shown(on, boat("wakeFade"))).toBe(false);
    // Nor one without a usable colour, which has the player's own.
    expect(shown(on, boat("wakeFlame", ["nope"]))).toBe(false);
    expect(passes.made.wake).toBeUndefined();
  });

  it("leave the older trails on their patrol, in the view they have", () => {
    const preview = makePreview(on);
    preview.setCosmetic(boat("gradient"));
    play(preview, 0.1);
    expect(place(units[0])).toEqual({ x: 377, y: 576 });
    expect(preview.camera.getState()).toEqual({ x: 400, y: 600, zoom: 4.4 });
  });

  it("get a new style or colours at sea, without a new start", () => {
    const preview = makePreview(on);
    preview.setCosmetic(boat("wakeScales"));
    play(preview, 3);
    const [path] = paths;
    const { travelled } = path;
    preview.updateCosmetic(boat("wakeFlame", ["#ff0000"]));
    expect(packed()).toEqual([
      FIRST_WAKE_STYLE_ID + WAKE_STYLES.indexOf("wakeFlame"),
      1,
    ]);
    play(preview, 0.2);
    expect(paths).toEqual([path]);
    expect(path.travelled).toBeGreaterThan(travelled);
  });

  it("start the scene again when they come or go", () => {
    const preview = makePreview(on);
    preview.setCosmetic(boat("gradient"));
    play(preview, 3);
    preview.updateCosmetic(boat("wakeScales"));
    play(preview, 0.5);
    expect(paths[0].travelled).toBeLessThan(6);
    expect(preview.camera.getState().y).not.toBe(600);
    state.calls.length = 0;
    preview.updateCosmetic(boat("gradient"));
    expect(state.calls).toContain("wake.dispose");
    expect(play(preview, 0.5).join()).not.toContain("wake.");
    expect(lineTiles()).toBeGreaterThan(0);
    expect(preview.camera.getState()).toEqual({ x: 400, y: 600, zoom: 4.4 });
  });

  it("begin again with a replay", () => {
    const preview = makePreview(on);
    preview.setCosmetic(boat("wakeScales"));
    play(preview, 3);
    preview.replay();
    play(preview, 0.5);
    expect(paths).toHaveLength(1);
    expect(paths[0].travelled).toBeLessThan(6);
  });

  it("stand still for someone who wants less motion", () => {
    const preview = makePreview(on);
    preview.setCosmetic(boat("wakeScales"));
    const wantsLess = passes.made.wake[7] as () => boolean;
    expect(wantsLess()).toBe(false);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
    }));
    expect(wantsLess()).toBe(true);
    vi.unstubAllGlobals();
  });

  it("are today's line if the graphics card refuses them", () => {
    wakes.haveFailed = true;
    const preview = makePreview(on);
    preview.setCosmetic(boat("wakeScales"));
    play(preview, 1);
    expect(lineTiles()).toBe(11);
  });

  it("are on the inventory's map, beside the nuke's own trail", () => {
    const look = (type: string, colors = COLORS) =>
      ({
        territoryColors: [],
        effects: new Map([[0, { type, colors }]]),
        nukeUnitType: "Atom Bomb",
      }) as unknown as Look;
    wakes.areLive = true;
    const preview = makePreview();
    preview.setLook(look("wakeScales"));
    play(preview, 1.5);
    expect(paths).toHaveLength(1);
    // The boat's line has its path. The nuke has one of the older trails, without.
    for (const [value, slot] of [
      [TRAIL_STEP_BIT | 1, FIRST_BOAT_SLOT],
      [(1 << 12) | 1, 0],
    ]) {
      const tiles = [...trail.keys()].filter((ref) => trail[ref] === value);
      expect(tiles.length).toBeGreaterThan(0);
      expect(new Set(tiles.map((ref) => steps!.slotAt(ref)))).toEqual(
        new Set([slot]),
      );
    }
    const { travelled } = paths[0];

    // The warship and the boat go on where they are.
    preview.setLook(look("wakeScales", ["#00ff00"]));
    expect(packed()[1]).toBe(0);
    play(preview, 0.1);
    expect(paths[0].travelled).toBeGreaterThan(travelled);

    preview.setLook(look("gradient"));
    expect(play(preview, 0.1).join()).not.toContain("wake.");
    expect([...trail].some((value) => value === 1)).toBe(true);
  });

  it("let go of what they used", () => {
    const before = new Set(state.live);
    const preview = makePreview(on);
    const without = new Set(state.live);
    preview.setCosmetic(boat("wakeScales"));
    play(preview, 0.2);
    // The land, which its shader needs.
    const [land, ...others] = [...state.live].filter((o) => !without.has(o));
    expect(others).toEqual([]);
    expect(passes.made.wake[3]).toBe(land);
    state.calls.length = 0;
    preview.dispose();
    expect(state.calls.filter((c) => c === "wake.dispose")).toHaveLength(1);
    expect(state.live).toEqual(before);
  });
});

describe("playback controls", () => {
  const START = 50_000;
  type Preview = ReturnType<typeof makePreview>;
  type Blast = { unitType: string; pos: number };
  const isGettingReady = vi.fn<(...args: unknown[]) => boolean>();
  const clocks: Record<string, () => number> = {};
  let blasts: Array<Blast & { ms: number }> = [];
  let ms = 0;

  beforeEach(() => {
    passes.calls = state.calls;
    vi.spyOn(performance, "now").mockImplementation(() => START + ms);
    isGettingReady.mockReset().mockReturnValue(false);
    blasts = [];
    ms = 0;
    passes.answers = {
      "fx.isGettingReady": isGettingReady,
      "fx.applyDeadUnits": (units) => {
        for (const { unitType, pos } of units as Blast[])
          blasts.push({ unitType, pos, ms });
      },
    };
    for (const name of [
      "fx",
      "unit",
      "trail",
      "spiral",
      "structure",
      "railroad",
    ])
      passes.answers[`${name}.setTimeFn`] = (fn) => {
        clocks[name] = fn as () => number;
      };
  });
  afterEach(() => {
    passes.answers = {};
    vi.restoreAllMocks();
  });

  /** Draws frames of 100 ms for `seconds`. Returns the blasts in them. */
  const play = (preview: Preview, seconds: number) => {
    const before = blasts.length;
    for (const end = ms + seconds * 1000; ms < end;) {
      ms += 100;
      state.calls.length = 0;
      preview.render(START + ms);
      expect(state.calls).toContain("terrain.draw");
    }
    return blasts.slice(before);
  };
  const shown = () => {
    const preview = makePreview({ redrawnExplosions: true });
    preview.setCosmetic(EXPLOSION);
    return preview;
  };
  /** How long after its start the single bomb of EXPLOSION lands. */
  const FLIGHT_MS = 3400;

  it("runs every pass by the scene's own clock", () => {
    const preview = shown();
    play(preview, 1);
    preview.setSpeed(0);
    const frozen = clocks.fx();
    play(preview, 1);
    for (const name of [
      "fx",
      "unit",
      "trail",
      "spiral",
      "structure",
      "railroad",
    ])
      expect(clocks[name]()).toBe(frozen);
  });

  it("slows the scene down, without a jump when the speed changes", () => {
    const preview = shown();
    play(preview, 1);
    const before = clocks.fx();
    preview.setSpeed(0.25);
    expect(clocks.fx()).toBe(before);
    play(preview, 0.4);
    expect(clocks.fx()).toBeCloseTo(before + 100);
    // 1.1 of its 3.4 s are done: the other 2.3 take four times as long.
    const [landed] = play(preview, 12);
    expect(landed.ms).toBeGreaterThanOrEqual(1400 + 2300 * 4);
    expect(landed.ms).toBeLessThanOrEqual(1400 + 2300 * 4 + 400);
  });

  it("stands still at speed 0, and carries on from there", () => {
    const preview = shown();
    play(preview, 2);
    preview.setSpeed(0);
    expect(play(preview, 10)).toEqual([]);
    preview.setSpeed(1);
    const [landed] = play(preview, 3);
    expect(landed.ms).toBeLessThanOrEqual(12_000 + FLIGHT_MS - 2000 + 100);
  });

  it("replays the scene from its start", () => {
    const preview = shown();
    expect(play(preview, 5)).toHaveLength(1);
    state.calls.length = 0;
    preview.replay();
    expect(state.calls).toContain("fx.clear");
    const [again] = play(preview, 5);
    expect(again.ms).toBeGreaterThanOrEqual(5000 + FLIGHT_MS);
    expect(again.ms).toBeLessThanOrEqual(5000 + FLIGHT_MS + 100);
  });

  it("replays a paused scene from its start, once it plays", () => {
    const preview = shown();
    play(preview, 2);
    preview.setSpeed(0);
    preview.replay();
    play(preview, 2);
    preview.setSpeed(1);
    const [landed] = play(preview, 5);
    expect(landed.ms).toBeGreaterThanOrEqual(4000 + FLIGHT_MS);
  });

  it("replays a waiting scene once it is ready", () => {
    isGettingReady.mockReturnValue(true);
    const preview = shown();
    play(preview, 2);
    preview.replay();
    expect(play(preview, 8)).toEqual([]);
    isGettingReady.mockReturnValue(false);
    const [landed] = play(preview, 5);
    expect(landed.ms).toBeGreaterThanOrEqual(10_000 + FLIGHT_MS - 100);
    expect(landed.ms).toBeLessThanOrEqual(10_000 + FLIGHT_MS + 100);
  });

  describe("zoom", () => {
    // The camera centres: the scene's, and where its bomb lands.
    const SCENE = { x: 520, y: 380 };
    const IMPACT = { x: 524, y: 364 };

    it("shows an explosion from three distances", () => {
      const preview = shown();
      play(preview, 0.1);
      const view = () => preview.camera.getState();
      expect(view()).toEqual({ ...SCENE, zoom: 1.35 });
      preview.setZoomLevel("close");
      // An atom bomb's 60 tiles across 45% of the 300 pixels.
      expect(view()).toEqual({ ...IMPACT, zoom: 2.25 });
      preview.setZoomLevel("far");
      expect(view()).toEqual({ ...SCENE, zoom: 0.675 });
      preview.setZoomLevel("normal");
      expect(view()).toEqual({ ...SCENE, zoom: 1.35 });
    });

    it("comes closer on one of a MIRV's warheads", () => {
      const preview = shown();
      preview.setCosmetic({ ...EXPLOSION, mode: "MIRV_CLUSTER" });
      play(preview, 0.1);
      preview.setZoomLevel("close");
      expect(preview.camera.getState()).toEqual({ x: 584, y: 380, zoom: 3.75 });
    });

    it("keeps the distance for the next cosmetic, whatever it is", () => {
      const preview = shown();
      preview.setZoomLevel("far");
      preview.setCosmetic({ mode: "BUILDING" });
      expect(preview.camera.zoom).toBeCloseTo(1.2);
      preview.setZoomLevel("close");
      expect(preview.camera.zoom).toBeCloseTo(9.6);
    });
  });

  describe("close to an explosion", () => {
    const HYDRO = { ...EXPLOSION, cosmeticUnitType: "Hydrogen Bomb" } as const;
    const MIRV = {
      ...EXPLOSION,
      mode: "MIRV_CLUSTER",
      cosmeticUnitType: "MIRV",
    } as const;
    const canvas = (clientWidth: number, clientHeight: number) => ({
      clientWidth,
      clientHeight,
    });
    const close = (
      config: CosmeticPreviewConfig = EXPLOSION,
      size = canvas(700, 390),
    ) => {
      const preview = makePreview({ redrawnExplosions: true }, size);
      preview.setZoomLevel("close");
      preview.setCosmetic(config);
      return preview;
    };
    /** Milliseconds from `from` to each of these. */
    const after = (from: number, landed: { ms: number }[]) =>
      landed.map((b) => b.ms - from);
    const expectSoon = (delay: number) => {
      expect(delay).toBeGreaterThanOrEqual(300);
      expect(delay).toBeLessThanOrEqual(400);
    };

    describe.each([
      [700, 390],
      [350, 260],
      [260, 350],
    ])("on %i by %i", (width, height) => {
      const side = Math.min(width, height);
      // 45% of the side, but a hydrogen bomb is seen as near as on Normal if at
      // most 90% of the side fits it.
      const hydro = Math.min(1.35, (0.9 * side) / 200);
      it.each([
        ["atom", EXPLOSION, 60, { x: 524, y: 364 }, (0.45 * side) / 60],
        ["hydrogen", HYDRO, 200, { x: 524, y: 364 }, hydro],
        ["MIRV", MIRV, 36, { x: 584, y: 380 }, (0.45 * side) / 36],
      ])("fits the largest %s blast", (_, config, widest, centre, fitted) => {
        for (const maxRadius of [widest / 5, widest / 2]) {
          const preview = close(
            { ...config, explosionParams: { ...BOIL, maxRadius } },
            canvas(width, height),
          );
          play(preview, 0.1);
          const { x, y, zoom } = preview.camera.getState();
          expect({ x, y }).toEqual(centre);
          expect(zoom).toBeCloseTo(fitted);
        }
      });
    });

    /** Each style on each bomb it is for, as an artist starts with it. */
    const starts = EFFECT_SETTINGS.nukeExplosion.styles.flatMap((style) =>
      (["atom", "hydro", "mirvWarhead"] as const)
        // The catalogue doesn't take Classic yet.
        .filter((bomb) => style.type !== "classic" && offersBomb(style, bomb))
        .map((bomb) => {
          const attributes: Record<string, unknown> = {
            type: style.type,
            nukeType: bomb,
            colors: ["#ff0000"],
          };
          for (const s of style.settings)
            attributes[s.key] = perBomb(s.default, bomb);
          const config: CosmeticPreviewConfig = {
            ...{ atom: EXPLOSION, hydro: HYDRO, mirvWarhead: MIRV }[bomb],
            explosionParams: attributesToExplosionParams(
              attributes as NukeExplosionAttributes,
            ),
          };
          const area = { atom: 60, hydro: 200, mirvWarhead: 36 }[bomb];
          return [style.type, bomb, config, area] as const;
        }),
    );

    it.each(starts)(
      "has all of %s in view on a bomb: %s",
      (_, bomb, c, area) => {
        const start = 2 * c.explosionParams!.maxRadius;
        for (const [width, height] of [
          [700, 390],
          [350, 260],
        ]) {
          const preview = close(c, canvas(width, height));
          play(preview, 0.1);
          const { zoom } = preview.camera.getState();
          for (const tiles of [start, area])
            expect(tiles * zoom).toBeLessThanOrEqual(0.9 * height + 0.001);
          // And no smaller than it has to be.
          if (start * zoom < 0.9 * height - 0.001)
            expect(area * zoom).toBeGreaterThanOrEqual(0.45 * height - 0.001);
          if (bomb === "hydro" && height === 390 && start <= area)
            expect(zoom).toBeGreaterThanOrEqual(1.35);
        }
      },
    );

    it("fits another style again, unless the person has moved the view", () => {
      const ring = starts.find(([type]) => type === "shockwaveRing")![2];
      const wide = (0.9 * 390) / 210;
      const preview = close();
      play(preview, 0.1);
      expect(preview.updateCosmetic(ring)).toBe("replay");
      expect(preview.camera.zoom).toBeCloseTo(wide);
      const widest = { ...ring.explosionParams!, maxRadius: 300 };
      preview.updateCosmetic({ ...ring, explosionParams: widest });
      expect(preview.camera.zoom).toBeCloseTo(wide);
      preview.updateCosmetic(EXPLOSION);
      expect(preview.camera.zoom).toBeCloseTo(2.925);
      preview.pan(5, 5);
      const chosen = preview.camera.getState();
      preview.updateCosmetic(ring);
      expect(preview.camera.getState()).toEqual(chosen);
    });

    it("leaves the camera alone when the diameter is changed", () => {
      const preview = close();
      play(preview, 0.1);
      preview.pan(5, 5);
      const chosen = preview.camera.getState();
      expect(
        preview.updateCosmetic({
          ...EXPLOSION,
          explosionParams: { ...BOIL, maxRadius: 12 },
        }),
      ).toBe("replay");
      expect(preview.camera.getState()).toEqual(chosen);
    });

    it.each(["single", "salvo"] as const)(
      "fits a %s again on another size, or once it shows",
      (blasts) => {
        const size = canvas(0, 0);
        const preview = close(EXPLOSION, size);
        preview.setBlasts(blasts);
        preview.render(START);
        Object.assign(size, canvas(700, 390));
        play(preview, 0.1);
        expect(preview.camera.zoom).toBeCloseTo((0.45 * 390) / 60);
        Object.assign(size, canvas(350, 260));
        play(preview, 0.1);
        expect(preview.camera.zoom).toBeCloseTo((0.45 * 260) / 60);
        preview.zoomBy(2);
        const chosen = preview.camera.getState();
        Object.assign(size, canvas(700, 390));
        play(preview, 0.1);
        expect(preview.camera.getState()).toEqual(chosen);
      },
    );

    it("shows the blast at once, after a replay, an edit and on every loop", () => {
      const preview = close();
      const [first, second] = play(preview, 4);
      expectSoon(first.ms);
      // 1 s for the blast, a pause of 0.6 s and the 0.3 s again.
      expect(Math.abs(second.ms - first.ms - 1900)).toBeLessThanOrEqual(100);

      preview.replay();
      let from = ms;
      expectSoon(after(from, play(preview, 1))[0]);

      preview.updateCosmetic({
        ...EXPLOSION,
        explosionParams: { ...BOIL, maxRadius: 12 },
      });
      from = ms;
      expectSoon(after(from, play(preview, 1))[0]);
    });

    it.each([
      // Its burst takes 0.63 s, longer than this ring.
      ["shockwaveRing", 630],
      ["shockwave", 630],
      ["boil", 200],
    ] as const)("lets all of a short %s play before the next", (type, last) => {
      const [, , config] = starts.find((s) => s[0] === type)!;
      const explosionParams = {
        ...config.explosionParams!,
        maxRadius: 20,
        speed: 200,
      };
      const [first, second] = play(close({ ...config, explosionParams }), 3);
      expect(Math.abs(second.ms - first.ms - (last + 900))).toBeLessThanOrEqual(
        100,
      );
    });

    it("counts the 0.3 s by the scene's clock", () => {
      const preview = close();
      preview.setSpeed(0.25);
      const [landed] = play(preview, 2);
      expect(landed.ms).toBeGreaterThanOrEqual(1200);
      expect(landed.ms).toBeLessThanOrEqual(1300);
    });

    it("waits for the style to get ready first", () => {
      isGettingReady.mockReturnValue(true);
      const preview = close();
      expect(play(preview, 3)).toEqual([]);
      isGettingReady.mockReturnValue(false);
      const from = ms;
      const [delay] = after(from, play(preview, 1));
      // The frame in which it is ready moves the clock already.
      expect(delay).toBeGreaterThanOrEqual(200);
      expect(delay).toBeLessThanOrEqual(400);
    });

    it("starts again when the view comes closer, and flies again elsewhere", () => {
      const preview = shown();
      play(preview, 1);
      preview.setZoomLevel("close");
      let from = ms;
      expectSoon(after(from, play(preview, 1))[0]);
      for (const level of ["normal", "far"] as const) {
        preview.setZoomLevel("close");
        preview.setZoomLevel(level);
        from = ms;
        const [delay] = after(from, play(preview, 4));
        expect(delay).toBeGreaterThanOrEqual(FLIGHT_MS);
        expect(delay).toBeLessThanOrEqual(FLIGHT_MS + 100);
      }
    });

    it("carries on playing between normal and far", () => {
      const preview = shown();
      play(preview, 2);
      preview.setZoomLevel("far");
      const [landed] = play(preview, 2);
      expect(landed.ms).toBeLessThanOrEqual(FLIGHT_MS + 100);
    });

    it("is as it was for a crowd and for trails", () => {
      const preview = close();
      play(preview, 0.1);
      preview.setBlasts("crowd");
      const crowd = makePreview({ redrawnExplosions: true }, canvas(700, 390));
      crowd.setCosmetic(EXPLOSION);
      crowd.setBlasts("crowd");
      crowd.render(START + ms);
      expect(preview.camera.zoom).toBeCloseTo(crowd.camera.zoom * 4);

      preview.setCosmetic({
        mode: "NUKE_MISSILE_TRAIL",
        cosmeticUnitType: "Atom Bomb",
      });
      expect(preview.camera.getState()).toEqual({ x: 520, y: 380, zoom: 5.4 });
      const from = ms;
      expect(after(from, play(preview, 4))[0]).toBeGreaterThanOrEqual(
        FLIGHT_MS,
      );
    });
  });

  describe("salvo", () => {
    it("drops five in a row", () => {
      const preview = shown();
      preview.setBlasts("salvo");
      const landed = play(preview, 5);
      expect(landed).toHaveLength(5);
      expect(landed[4].ms - landed[0].ms).toBeLessThanOrEqual(500);
      expect(new Set(landed.map((b) => b.pos)).size).toBe(1);
    });

    it("is a MIRV's single for a MIRV, which carries on playing", () => {
      const preview = shown();
      preview.setCosmetic({
        ...EXPLOSION,
        mode: "MIRV_CLUSTER",
        cosmeticUnitType: "MIRV",
      });
      preview.setBlasts("single");
      play(preview, 2);
      preview.setBlasts("salvo");
      const landed = play(preview, 3);
      expect(landed).toHaveLength(8);
      expect(landed[7].ms).toBeLessThanOrEqual(3900);
    });

    it("is there for the next explosion, and not for a trail", () => {
      const preview = shown();
      preview.setBlasts("salvo");
      preview.setCosmetic({
        mode: "NUKE_MISSILE_TRAIL",
        cosmeticUnitType: "Atom Bomb",
      });
      expect(play(preview, 5)).toHaveLength(1);
      preview.setCosmetic(EXPLOSION);
      expect(play(preview, 5)).toHaveLength(5);
    });

    it("keeps the view the person has chosen", () => {
      const preview = shown();
      play(preview, 0.1);
      preview.pan(30, 20);
      const chosen = preview.camera.getState();
      preview.setBlasts("salvo");
      preview.setBlasts("single");
      expect(preview.camera.getState()).toEqual(chosen);
    });
  });

  describe("crowd", () => {
    const crowded = (config: object = EXPLOSION, seconds = 2) => {
      const preview = makePreview({ redrawnExplosions: true });
      preview.setCosmetic(config as typeof EXPLOSION);
      preview.setBlasts("crowd");
      return { preview, landed: play(preview, seconds) };
    };

    it.each([
      ["Atom Bomb", EXPLOSION],
      ["Hydrogen Bomb", { ...EXPLOSION, cosmeticUnitType: "Hydrogen Bomb" }],
      [
        "MIRV Warhead",
        { ...EXPLOSION, mode: "MIRV_CLUSTER", cosmeticUnitType: "MIRV" },
      ],
    ])("drops 30 of the %s in one second, apart", (unitType, config) => {
      const { landed } = crowded(config);
      expect(landed).toHaveLength(30);
      expect(new Set(landed.map((b) => b.unitType))).toEqual(
        new Set([unitType]),
      );
      expect(new Set(landed.map((b) => b.pos)).size).toBe(30);
      expect(landed[29].ms - landed[0].ms).toBeGreaterThanOrEqual(900);
      expect(landed[29].ms - landed[0].ms).toBeLessThanOrEqual(1000);
    });

    it("lays them out the same way every time", () => {
      const first = crowded().landed.map((b) => b.pos);
      ms = 0;
      expect(crowded().landed.map((b) => b.pos)).toEqual(first);
    });

    it("has them all in view at the normal distance", () => {
      const { preview } = crowded({
        ...EXPLOSION,
        cosmeticUnitType: "Hydrogen Bomb",
      });
      const { minX, maxX, minY, maxY } = preview.camera.getWorldBounds();
      for (const { pos } of blasts) {
        expect(pos % PREVIEW_MAP_W).toBeGreaterThan(minX);
        expect(pos % PREVIEW_MAP_W).toBeLessThan(maxX);
        expect(Math.floor(pos / PREVIEW_MAP_W)).toBeGreaterThan(minY);
        expect(Math.floor(pos / PREVIEW_MAP_W)).toBeLessThan(maxY);
      }
    });

    it("goes back to the single scene when turned off", () => {
      const { preview } = crowded();
      preview.setBlasts("single");
      expect(preview.camera.zoom).toBeCloseTo(1.35);
      expect(play(preview, 5)).toHaveLength(1);
    });

    it("waits while the style gets ready", () => {
      isGettingReady.mockReturnValue(true);
      const { preview, landed } = crowded(EXPLOSION, 5);
      expect(landed).toEqual([]);
      isGettingReady.mockReturnValue(false);
      expect(play(preview, 2)).toHaveLength(30);
    });

    // The camera of a crowd is fitted to the canvas, which a host may hide or
    // resize at any time.
    describe("on a canvas that changes size", () => {
      const HYDRO = { ...EXPLOSION, cosmeticUnitType: "Hydrogen Bomb" };
      const canvas = (clientWidth: number, clientHeight: number) => ({
        clientWidth,
        clientHeight,
      });
      const on = (size: ReturnType<typeof canvas>) => {
        const preview = makePreview({ redrawnExplosions: true }, size);
        preview.setCosmetic(HYDRO);
        return preview;
      };
      /** The camera of a crowd on a canvas that had this size all along. */
      const fitted = (width: number, height: number) => {
        const preview = on(canvas(width, height));
        preview.setBlasts("crowd");
        play(preview, 0.1);
        return preview.camera.getState();
      };
      const resize = (
        preview: Preview,
        size: ReturnType<typeof canvas>,
        width: number,
        height: number,
      ) => {
        size.clientWidth = width;
        size.clientHeight = height;
        play(preview, 0.1);
      };

      it.each([
        ["before it was hidden", true],
        ["while it was hidden", false],
      ])("fits a crowd asked for %s once it shows", (_, early) => {
        const size = canvas(0, 0);
        const preview = on(size);
        if (early) preview.setBlasts("crowd");
        // A hidden canvas draws nothing, but its frames go on.
        preview.render(START + 100);
        if (!early) preview.setBlasts("crowd");
        preview.render(START + 200);
        ms = 200;
        resize(preview, size, 400, 300);
        expect(preview.camera.getState()).toEqual(fitted(400, 300));
      });

      it("fits the crowd again", () => {
        const size = canvas(400, 300);
        const preview = on(size);
        preview.setBlasts("crowd");
        play(preview, 0.1);
        resize(preview, size, 200, 150);
        expect(preview.camera.getState()).toEqual(fitted(200, 150));
      });

      it.each([
        ["wheeled", (p: Preview) => p.zoomAtScreen(2, 10, 10)],
        ["zoomed with a button", (p: Preview) => p.zoomBy(1.25)],
        ["dragged", (p: Preview) => p.pan(30, 20)],
      ])("leaves a view the person has %s", (_, move) => {
        const size = canvas(400, 300);
        const preview = on(size);
        preview.setBlasts("crowd");
        play(preview, 0.1);
        move(preview);
        const chosen = preview.camera.getState();
        resize(preview, size, 200, 150);
        expect(preview.camera.getState()).toEqual(chosen);
        // Until a distance is asked for again.
        preview.setZoomLevel("normal");
        expect(preview.camera.getState()).toEqual(fitted(200, 150));
      });
    });

    it("is there for the next explosion, and not for other cosmetics", () => {
      const { preview } = crowded();
      preview.setCosmetic({
        mode: "NUKE_MISSILE_TRAIL",
        cosmeticUnitType: "Atom Bomb",
      });
      expect(play(preview, 4)).toHaveLength(1);
      preview.setCosmetic(EXPLOSION);
      expect(play(preview, 2)).toHaveLength(30);
    });
  });
});

// A small pattern eases in to 2.2 times the usual distance, and that is its
// "normal". Here the canvas component drives the renderer.
describe("the distance of a small pattern", () => {
  // An 8x8 pattern at scale 1 with diagonal stripes.
  const PATTERN = {
    type: "pattern",
    cosmetic: { pattern: "ADEYB4PB4HA4HA4" },
    colorPalette: null,
    key: "pattern:preview",
  } as unknown as ResolvedCosmetic;
  let frame: (now: number) => void;
  let loadMap: () => void;
  let now = 0;

  beforeEach(() => {
    now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (fn: (now: number) => void) => {
      frame = fn;
      return 1;
    });
    preview.map = new Promise<void>((resolve) => (loadMap = resolve)).then(() =>
      buildPreviewMap(new Uint8Array(PREVIEW_MAP_W * PREVIEW_MAP_H)),
    );
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mount = async () => {
    const canvas = new CosmeticRenderCanvas();
    canvas.reuseScene = true;
    canvas.resolved = PATTERN;
    document.body.append(canvas);
    await canvas.updateComplete;
    const element = canvas.querySelector("canvas")!;
    Object.defineProperty(element, "clientWidth", { value: 400 });
    Object.defineProperty(element, "clientHeight", { value: 300 });
    return canvas;
  };
  const load = async () => {
    loadMap();
    await vi.waitFor(() => expect(frame).toBeDefined());
  };
  /** Draws the three seconds in which a small pattern eases in. */
  const settle = (canvas: InstanceType<typeof CosmeticRenderCanvas>) => {
    for (let i = 0; i < 30; i++) frame((now += 100));
    return (canvas as unknown as { renderer: { zoom: number } }).renderer.zoom;
  };

  it("is today's at normal, and a multiple of it otherwise", async () => {
    const canvas = await mount();
    await load();
    expect(settle(canvas)).toBeCloseTo(2.2);
    canvas.setZoom("normal");
    expect(settle(canvas)).toBeCloseTo(2.2);
    canvas.setZoom("far");
    expect(settle(canvas)).toBeCloseTo(1.1);
    canvas.setZoom("normal");
    expect(settle(canvas)).toBeCloseTo(2.2);
    canvas.setZoom("close");
    expect(settle(canvas)).toBeCloseTo(8.8);
  });

  it.each([
    [["far"], 1.1],
    [["close"], 8.8],
    [["far", "normal"], 2.2],
  ] as const)("asked as %s before loading is %s", async (asked, zoom) => {
    const canvas = await mount();
    for (const level of asked) canvas.setZoom(level);
    await load();
    expect(settle(canvas)).toBeCloseTo(zoom);
  });
});

// playWith, from the package's handles down to the scenes. The frames are ours: both
// previews draw in each, as on a page.
describe("two previews that play together", () => {
  const FRAME_MS = 1000 / 60;
  /** How many frames a time takes. */
  const frames = (seconds: number) => Math.round((seconds * 1000) / FRAME_MS);

  let now = 0;
  let frame = 0;
  let queue: { of: number; draw: (now: number) => void }[] = [];
  /** Whose frame it is: previews count from 0 in the order they start. */
  let drawing: number | null = null;
  let started = 0;
  /** The frames in which each preview's bombs land. */
  let landed: number[][] = [];
  /** The playback speeds of the blasts that aren't ready. */
  const unready = new Set<number>();

  beforeEach(() => {
    now = 50_000;
    frame = started = 0;
    queue = [];
    drawing = null;
    landed = [[], [], []];
    unready.clear();
    passes.calls = undefined;
    passes.answers = {
      "fx.isGettingReady": (_, params) =>
        unready.has((params as { speed?: number } | undefined)?.speed ?? 0),
      "fx.applyDeadUnits": () => void landed[drawing!].push(frame),
    };
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("requestAnimationFrame", (draw: (now: number) => void) => {
      queue.push({ of: drawing ?? started++, draw });
      return queue.length;
    });
    const proto = HTMLCanvasElement.prototype;
    vi.spyOn(proto, "clientWidth", "get").mockReturnValue(700);
    vi.spyOn(proto, "clientHeight", "get").mockReturnValue(390);
    preview.map = buildPreviewMap(
      new Uint8Array(PREVIEW_MAP_W * PREVIEW_MAP_H),
    );
  });
  afterEach(() => {
    document.body.innerHTML = "";
    passes.answers = {};
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const effect = (
    effectType: string,
    attributes: Record<string, unknown>,
  ): CosmeticPreviewRequest => ({
    type: "effect",
    effect: {
      effectType,
      name: "test",
      product: null,
      rarity: "common",
      attributes,
    },
  });
  const COLORS = ["#ff0000", "#0000ff"];
  const BANDS = (colors = COLORS) => ({
    type: "gradient",
    colors,
    colorSize: 4,
    movementSpeed: 2,
  });
  /** A Boil on an atom bomb: 60 tiles, so it lasts 60 / speed seconds. */
  const boil = (speed: number) => {
    const attributes: Record<string, unknown> = {
      type: "boil",
      nukeType: "atom",
      colors: COLORS,
    };
    const { settings } = EFFECT_SETTINGS.nukeExplosion.styles.find(
      (s) => s.type === "boil",
    )!;
    for (const s of settings) attributes[s.key] = perBomb(s.default, "atom");
    return effect("nukeExplosion", { ...attributes, speed });
  };
  const trail = (colors = COLORS) => effect("nukeTrail", BANDS(colors));
  /** How long a loop of boil(speed) takes on Close, in frames. */
  const loop = (speed: number) => frames(0.3 + 60 / speed + 0.6);

  const settle = () => new Promise((done) => setTimeout(done, 5));
  const mount = async (request: CosmeticPreviewRequest, level = "close") => {
    const host = document.createElement("div");
    document.body.append(host);
    const { handle, result } = previewModule.mountCosmeticPreview(
      host,
      request,
    );
    expect(result).toEqual({ ok: true });
    handle.setZoom(level as "close");
    handle.setBlasts("single");
    await settle();
    return { handle, host };
  };
  const pair = async (speedA = 71, speedB = 40) => {
    const a = await mount(boil(speedA));
    const b = await mount(boil(speedB));
    a.handle.playWith(b.handle);
    return [a.handle, b.handle, a.host, b.host] as const;
  };
  /** Draws frames for `seconds`, and returns where each one's bombs landed in them. */
  const play = async (seconds: number) => {
    await settle(); // a new cosmetic reaches the canvas after a moment
    const from = landed.map((l) => l.length);
    for (let i = 0; i < frames(seconds); i++) {
      now += FRAME_MS;
      frame++;
      const drawn = queue;
      queue = [];
      for (const { of, draw } of drawn) {
        drawing = of;
        draw(now);
      }
      drawing = null;
    }
    return landed.map((l, i) => l.slice(from[i]));
  };
  const gaps = (at: number[]) => at.slice(1).map((f, i) => f - at[i]);
  /** Expects each time to be within a frame of this many. */
  const expectAll = (values: number[], expected: number, least = 1) => {
    expect(values.length).toBeGreaterThanOrEqual(least);
    for (const value of values)
      expect(Math.abs(value - expected)).toBeLessThanOrEqual(1);
  };
  const expectTogether = (a: number[], b: number[], least = 1) => {
    expect(b).toHaveLength(a.length);
    expectAll(
      a.map((f, i) => f - b[i]),
      0,
      least,
    );
  };

  it("each go their own way when nothing links them", async () => {
    await mount(boil(71));
    await mount(boil(40));
    const [a, b] = await play(24);
    expectAll(gaps(a), loop(71), 10);
    expectAll(gaps(b), loop(40), 8);
  });

  it.each([1, 0.25])(
    "are still together after ten loops, at speed %s",
    async (speed) => {
      const [a, b] = await pair();
      for (const handle of [a, b]) handle.setSpeed(speed);
      const [atA, atB] = await play((2.4 * 11) / speed);
      expectTogether(atA, atB, 11);
      expect(Math.abs(atA[10] - atA[0] - (10 * loop(40)) / speed)).toBeLessThan(
        3,
      );
      expectAll([atA[0] - frames(0.3 / speed)], 0);
    },
  );

  it.each([
    // What the other shows, and its own loop in seconds.
    ["a trail", trail(), 3.4 + 3.5 + 0.5],
    ["a boat", effect("transportShipTrail", BANDS())],
    ["a train", effect("train", BANDS())],
    ["a building", effect("structures", BANDS())],
    ["a pattern", { type: "pattern", pattern: "ADEYB4PB4HA4HA4" } as const],
  ] as const)("take the longer loop beside %s", async (what, other, sec?) => {
    const a = await mount(boil(71));
    const b = await mount(other);
    a.handle.playWith(b.handle);
    const [atA, atB] = await play(60);
    if (what === "a boat") return expectAll(gaps(atA), frames(19.2), 3);
    if (what === "a train") {
      const { length } = getPreviewRailLoop().path;
      return expectAll(gaps(atA), Math.max(loop(71), frames(length / 20)), 1);
    }
    expectAll(gaps(atA), sec ? frames(sec) : loop(71), 7);
    if (sec)
      expectAll(
        atB.map((f, i) => f - atA[i]),
        frames(3.1),
        7,
      );
  });

  it("take the longer loop of a single and a salvo", async () => {
    const [, b] = await pair(40, 40);
    b.setBlasts("salvo");
    const [atA, atB] = await play(14);
    expectAll(gaps(atA), loop(40) + frames(0.4), 4);
    const firsts = atB.filter((_, i) => i % 5 === 0);
    expectTogether(atA, firsts, 5);
  });

  it("wait for the one that is getting ready", async () => {
    unready.add(40);
    const [, b] = await pair();
    expect((await play(0.5)).flat()).toEqual([]);
    unready.clear();
    const from = frame;
    let [atA, atB] = await play(6);
    expectTogether(atA, atB, 3);
    expectAll([atA[0] - from], frames(0.3));

    // And again when an edit brings in something new.
    unready.add(50);
    b.show(boil(50));
    expect((await play(0.5)).flat()).toEqual([]);
    unready.clear();
    [atA, atB] = await play(6);
    expectTogether(atA, atB, 3);
  });

  it.each([
    ["an edit", (_: Handle, b: Handle) => void b.show(boil(35)), 35],
    ["a shorter blast", (_: Handle, b: Handle) => void b.show(boil(90)), 71],
    ["a replay", (_: Handle, b: Handle) => b.replay(), 40],
    ["a replay of the other", (a: Handle) => a.replay(), 40],
  ])("both start again after %s", async (_, change, longer) => {
    const [a, b] = await pair();
    await play(3.1);
    const from = frame;
    change(a, b);
    const [atA, atB] = await play(8);
    expectAll([atA[0] - from], frames(0.3));
    expectTogether(atA, atB, 3);
    expectAll(gaps(atA), loop(longer), 2);
  });
  type Handle = CosmeticPreviewHandle;

  it("both start again when one goes to another distance", async () => {
    const [a, b] = await pair();
    await play(1);
    b.setZoom("normal");
    const from = frame;
    const [atA, atB] = await play(12);
    expectAll([atA[0] - from], frames(0.3));
    expectAll([atB[0] - from], frames(3.4));
    expectAll(gaps(atA), frames(3.4 + 2.5 + 0.5), 1);
    a.setZoom("normal");
    const both = await play(12);
    expectTogether(both[0], both[1], 2);
  });

  it("start together when they are linked, from either side", async () => {
    const a = await mount(boil(71));
    await play(1);
    const b = await mount(boil(40));
    await play(1);
    b.handle.playWith(a.handle);
    const from = frame;
    const [atA, atB] = await play(6);
    expectAll([atA[0] - from], frames(0.3));
    expectTogether(atA, atB, 3);
  });

  it("go their own way again after null, from a new start", async () => {
    const [a, b] = await pair();
    await play(3);
    b.playWith(null);
    const from = frame;
    const [atA, atB] = await play(12);
    for (const at of [atA, atB]) expectAll([at[0] - from], frames(0.3));
    expectAll(gaps(atA), loop(71), 5);
    expectAll(gaps(atB), loop(40), 3);

    // With no link left there is nothing to end, or to start again.
    a.playWith(null);
    const [next] = await play(4);
    expectAll([next[0] - atA[atA.length - 1]], loop(71));
  });

  it("let go of the first when one is linked to a third", async () => {
    const [a] = await pair();
    const c = await mount(boil(35));
    await play(1);
    a.playWith(c.handle);
    const [atA, atB, atC] = await play(15);
    expectTogether(atA, atC, 5);
    expectAll(gaps(atA), loop(35), 4);
    expectAll(gaps(atB), loop(40), 4);
    c.handle.replay();
    const from = frame;
    const next = await play(3);
    expectAll([next[0][0] - from, next[2][0] - from], frames(0.3), 2);
  });

  it("the other goes on alone once one is destroyed", async () => {
    const [a, b] = await pair();
    await play(1);
    b.destroy();
    expectAll(gaps((await play(8))[0]), loop(71), 3);
    // A destroyed one can't be linked, and doesn't end a link there is.
    a.playWith(b);
    b.playWith(a);
    expectAll(gaps((await play(8))[0]), loop(71), 3);
  });

  it("ignores what isn't another preview", async () => {
    const [a, b] = await pair();
    await play(1);
    for (const other of [a, { ...b }, undefined, 5, "b", {}])
      a.playWith(other as Handle);
    const [atA, atB] = await play(7);
    expectTogether(atA, atB, 2);
    expectAll(gaps(atA), loop(40), 2);
  });

  it("one that can't draw doesn't hold the other up", async () => {
    const a = await mount(boil(71));
    preview.map = Promise.reject(new Error("no map"));
    const b = await mount(boil(40));
    unready.add(40);
    a.handle.playWith(b.handle);
    expectAll(gaps((await play(8))[0]), loop(71), 3);
  });

  it("starts both once the late one is there", async () => {
    const a = await mount(boil(71));
    const map = preview.map;
    let load = () => {};
    preview.map = new Promise((done) => (load = () => done(map)));
    const b = await mount(boil(40));
    a.handle.playWith(b.handle);
    expectAll(gaps((await play(8))[0]), loop(71), 3);
    load();
    await settle();
    const from = frame;
    const [atA, atB] = await play(8);
    expectAll([atA[0] - from], frames(0.3));
    expectTogether(atA, atB, 3);
  });

  it("does the same for one that is out of sight", async () => {
    unready.add(40);
    const [, , , host] = await pair();
    const canvas = host.querySelector("canvas")!;
    Object.defineProperty(canvas, "clientWidth", {
      value: 0,
      configurable: true,
    });
    await play(0.1);
    const [alone] = await play(8);
    expect(alone.length).toBeGreaterThanOrEqual(3);
    unready.clear();
    Object.defineProperty(canvas, "clientWidth", { value: 350 });
    const from = frame + 1; // the frame that first shows it
    const [atA, atB] = await play(8);
    expectAll([atA[0] - from], frames(0.3));
    expectTogether(atA, atB, 3);
  });

  it.each([
    ["while its blast plays", 0.6],
    ["while it waits for the other", 1.9],
  ])(
    "goes back to its own loop when the longer one is hidden %s",
    async (_, hiddenAfter) => {
      const [, , , host] = await pair();
      const [[first]] = await play(hiddenAfter);
      const hiddenAt = frame;
      Object.defineProperty(host.querySelector("canvas")!, "clientWidth", {
        value: 0,
        configurable: true,
      });
      const [alone] = await play(8);
      // The blast that is playing ends as it would have: nothing starts again.
      const end = first + loop(71) - frames(0.3);
      expectAll([alone[0]], Math.max(end, hiddenAt) + frames(0.3));
      expectAll(gaps(alone), loop(71), 3);
    },
  );

  it.each([
    ["at sea", 3, 9.1],
    ["after it has landed", 12, 12],
  ])(
    "lets a boat that lands go back to its own loop when the longer one is hidden, %s",
    async (_, hiddenAfter, nextStart) => {
      const wake = { type: "wakeScales", colors: COLORS };
      const a = await mount(effect("transportShipTrail", wake), "normal");
      /** The frames in which a new wake begins. */
      const starts: number[] = [];
      let most = 0;
      let serial = -1;
      passes.answers["wake.update"] = (given) => {
        const paths = given as TrailPath<unknown>[];
        most = Math.max(most, paths.length);
        if (paths.length === 0 || paths[0].serial === serial) return;
        serial = paths[0].serial;
        starts.push(frame);
      };
      // The older trails' patrol takes 19.2 seconds.
      const b = await mount(effect("transportShipTrail", BANDS()), "normal");
      a.handle.playWith(b.handle);
      const from = frame;
      await play(hiddenAfter);
      expect(starts).toHaveLength(1);
      Object.defineProperty(b.host.querySelector("canvas")!, "clientWidth", {
        value: 0,
        configurable: true,
      });
      await play(40);
      // To within a tick, as it goes on once in each.
      expect(Math.abs(starts[1] - from - frames(nextStart))).toBeLessThan(8);
      const alone = gaps(starts.slice(1));
      expect(alone.length).toBeGreaterThanOrEqual(3);
      for (const gap of alone)
        expect(Math.abs(gap - frames(9.1))).toBeLessThan(8);
      expect(most).toBe(1);
    },
  );

  describe("have the same moving colours", () => {
    const MOVING = ["structure", "unit", "trail", "spiral", "railroad"];
    /** The clock of each preview's passes, and what each pass counts from. */
    let clocks: Map<unknown, Record<string, number>>;
    let flicker: number[];
    /** The colours' own time (uTime) in every pass, by preview. */
    const colorTimes = () =>
      [...clocks].map(([clock, from]) =>
        MOVING.map((name) => (clock as () => number)() - from[name]),
      );

    beforeEach(() => {
      clocks = new Map();
      flicker = [];
      for (const name of MOVING)
        passes.answers[`${name}.setTimeFn`] = (clock, startTime?) => {
          const from = clocks.get(clock) ?? {};
          // Each pass counts from when it was made, unless it is told otherwise.
          from[name] = (startTime as number | undefined) ?? from[name] ?? now;
          clocks.set(clock, from);
        };
      passes.answers["unit.setFrameTick"] = (tick) =>
        void (flicker[drawing!] = tick as number);
    });
    const expectSame = () => {
      const [a, b] = colorTimes();
      expect(a).toHaveLength(MOVING.length);
      expect(b).toEqual(a);
      expect(flicker[1]).toBe(flicker[0]);
    };
    const late = async (request: CosmeticPreviewRequest) => {
      const a = await mount(request, "normal");
      await play(1.234);
      const b = await mount(request, "normal");
      await play(0.4);
      return [a.handle, b.handle] as const;
    };

    it.each([
      ["a wake", effect("transportShipTrail", BANDS())],
      ["a train", effect("train", BANDS())],
      ["a trail", trail()],
      ["buildings", effect("structures", BANDS())],
    ])("for %s, however much later the second was made", async (_, item) => {
      const [a, b] = await late(item);
      const [before] = colorTimes();
      // On their own, each goes by its own time.
      expect(colorTimes()[1]).not.toEqual(before);
      a.playWith(b);
      await play(0.5);
      expectSame();
    });

    it.each<[string, (all: Handle[]) => void]>([
      ["another team", (all) => all.forEach((h) => h.setTeamView("Red"))],
      ["another distance", (all) => all.forEach((h) => h.setZoom("close"))],
      ["another type", (all) => all.forEach((h) => void h.show(trail()))],
      ["a replay of one", ([a]) => a.replay()],
      ["a replay of both", (all) => all.forEach((h) => h.replay())],
    ])("and still after %s", async (_, change) => {
      const [a, b] = await late(effect("warship", BANDS()));
      a.playWith(b);
      await play(0.7);
      change([a, b]);
      await play(0.7);
      expectSame();
    });

    it("and leave one on its own as it was", async () => {
      const { handle } = await mount(trail(), "normal");
      const made = [...clocks.values()].map((from) => ({ ...from }));
      handle.replay();
      handle.setTeamView("Red");
      await play(1);
      expect([...clocks.values()]).toEqual(made);
    });
  });

  it("a new colour on a trail leaves both playing", async () => {
    const a = await mount(trail());
    const b = await mount(trail());
    a.handle.playWith(b.handle);
    await play(2);
    b.handle.show(trail(["#00ff00"]));
    const [atA, atB] = await play(2);
    expectAll([atA[0]], frames(3.4));
    expectTogether(atA, atB);
  });

  it("the store's own switch counts as a change", async () => {
    const mountPlain = async () => {
      const host = document.createElement("div");
      document.body.append(host);
      const { handle } = previewModule.mountCosmeticPreview(host, boil(40));
      await settle();
      return { handle, host };
    };
    const a = await mountPlain();
    const b = await mountPlain();
    a.handle.playWith(b.handle);
    await play(1);
    b.host.querySelector("button")!.click();
    await settle();
    const from = frame;
    const [atA, atB] = await play(5);
    expectAll([atA[0] - from, atB[0] - from], frames(3.4), 2);
  });
});

describe("in a team game", () => {
  type Handle = CosmeticPreviewHandle;
  type Rgb = [number, number, number];
  const START = 50_000;
  const theme = new SettingsTheme(createThemeSettings());
  /** A team's fill and border, 0 to 255, as the game's theme has them. */
  const themeColors = (team: PreviewTeam): [Rgb, Rgb] => {
    const rgb = (c: ReturnType<typeof theme.teamColor>): Rgb => {
      const { r, g, b } = c.toRgb();
      return [r, g, b];
    };
    const fill = theme.teamColor(team);
    return [rgb(fill), rgb(theme.borderColor(fill))];
  };

  /** What the graphics card holds: players' colours, effects' colours, who owns a tile. */
  let palette: Float32Array;
  let effects: Float32Array;
  let tiles: Uint16Array;
  let tileUploads = 0;
  let frame: (now: number) => void;
  let now = START;

  beforeEach(() => {
    passes.calls = state.calls;
    now = START;
    tileUploads = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (f: typeof frame) => {
      frame = f;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    preview.map = Promise.resolve(
      buildPreviewMap(new Uint8Array(PREVIEW_MAP_W * PREVIEW_MAP_H).fill(0x80)),
    );
    passes.answers = {
      "fx.isGettingReady": () => false,
      "territory.setTileState": (state) => {
        tiles = (state as Uint16Array).slice();
        tileUploads++;
      },
    };
    (gl as unknown as Record<string, unknown>).texSubImage2D = (
      ...args: unknown[]
    ) => {
      const data = (args[8] as Float32Array).slice();
      if (args[5] === 2) palette = data;
      else effects = data;
    };
  });
  afterEach(() => {
    delete (gl as unknown as Record<string, unknown>).texSubImage2D;
    passes.answers = {};
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const BANDS = { type: "gradient", colorSize: 4, movementSpeed: 2 };
  const boil = (nukeType: "atom" | "mirvWarhead") => {
    const { settings } = EFFECT_SETTINGS.nukeExplosion.styles.find(
      (s) => s.type === "boil",
    )!;
    const values = settings.map((s) => [s.key, perBomb(s.default, nukeType)]);
    return { type: "boil", nukeType, ...Object.fromEntries(values) };
  };
  const EFFECTS: Record<string, [string, Record<string, unknown>]> = {
    "an explosion": ["nukeExplosion", boil("atom")],
    "a MIRV's explosion": ["nukeExplosion", boil("mirvWarhead")],
    "a trail": ["nukeTrail", BANDS],
    "a wake": ["transportShipTrail", BANDS],
    "a warship": ["warship", BANDS],
    "a building": ["structures", BANDS],
    "a train": ["train", BANDS],
    "a railroad": ["railroad", BANDS],
  };
  const effect = (name: string, colors = ["#ffd543", "#c22f1f"]) => {
    const [effectType, attributes] = EFFECTS[name];
    return {
      type: "effect",
      effect: {
        ...{ effectType, name: "test", product: null, rarity: "common" },
        attributes: { ...attributes, colors },
      },
    } as CosmeticPreviewRequest;
  };

  /** toEqual takes seconds for a whole map. */
  const same = (a: ArrayBufferView, b: ArrayBufferView) =>
    Buffer.compare(
      new Uint8Array(a.buffer, a.byteOffset, a.byteLength),
      new Uint8Array(b.buffer, b.byteOffset, b.byteLength),
    ) === 0;

  const settle = () => new Promise((done) => setTimeout(done, 0));
  const mount = async (
    request: CosmeticPreviewRequest,
    before?: (handle: Handle) => void,
  ) => {
    const host = document.createElement("div");
    document.body.append(host);
    const { handle, result } = previewModule.mountCosmeticPreview(
      host,
      request,
    );
    expect(result).toEqual({ ok: true });
    before?.(handle);
    // The renderer starts with the map's own tiles, not through setTileState.
    tiles = ((await preview.map) as { tileState: Uint16Array }).tileState;
    await settle();
    const canvas = host.querySelector("canvas")!;
    Object.defineProperty(canvas, "clientWidth", { value: 700 });
    Object.defineProperty(canvas, "clientHeight", { value: 440 });
    const element = host.firstElementChild as unknown as {
      renderer: Preview;
    };
    return { handle, renderer: element.renderer };
  };
  type Preview = ReturnType<typeof makePreview>;
  const show = async (handle: Handle, request: CosmeticPreviewRequest) => {
    expect(handle.show(request)).toEqual({ ok: true });
    await settle();
  };
  /** Draws the next frame. Returns the passes that drew, in order. */
  const draw = () => {
    state.calls.length = 0;
    frame((now += 100));
    return state.calls.filter((c) => /^\w+\.draw/.test(c));
  };
  /** The colours of an owner, 0 to 255: fill, border. */
  const colorsOf = (owner: number): [Rgb, Rgb] => {
    const width = palette.length / 8;
    const at = (row: number) =>
      [0, 1, 2].map((i) =>
        Math.round(palette[(row * width + owner) * 4 + i] * 255),
      ) as Rgb;
    return [at(0), at(1)];
  };
  /** Who owns the tiles that the camera sees. */
  const ownersInView = (renderer: Preview) => {
    const { x, y, zoom } = renderer.camera.getState();
    const owners = new Set<number>();
    for (let row = Math.ceil(y - 220 / zoom); row < y + 220 / zoom; row++)
      for (let col = Math.ceil(x - 350 / zoom); col < x + 350 / zoom; col++)
        owners.add(tiles[row * PREVIEW_MAP_W + col]);
    return [...owners].sort();
  };

  it.each(PREVIEW_TEAMS.map((team, i) => [team, i] as const))(
    "gives %s's owner and neighbour their theme's colours",
    async (team, i) => {
      const { handle } = await mount(effect("an explosion"));
      handle.setTeamView(team);
      const next = PREVIEW_TEAMS[(i + 1) % PREVIEW_TEAMS.length];
      expect(colorsOf(1)).toEqual(themeColors(team));
      expect(colorsOf(2)).toEqual(themeColors(next));
    },
  );

  it.each(Object.keys(EFFECTS))(
    "draws the land of both, for %s",
    async (it) => {
      const { handle, renderer } = await mount(effect(it));
      draw();
      handle.setTeamView("Red");
      const passed = draw();
      // The land under everything else, with a border as in a match.
      expect(passed.slice(1, 5)).toEqual([
        "terrain.draw",
        "territory.draw",
        "border.draw",
        "borderStamp.draw",
      ]);
      // All of this map is land: on the real one, a ship only sees its coast from afar.
      expect(ownersInView(renderer)).toEqual([1, 2]);
    },
  );

  it("shows both around a blast close up", async () => {
    for (const bomb of ["an explosion", "a MIRV's explosion"]) {
      const { handle, renderer } = await mount(effect(bomb));
      handle.setTeamView("Red");
      handle.setZoom("close");
      draw();
      expect(ownersInView(renderer)).toEqual([1, 2]);
    }
  });

  it("keeps buildings, stations and rails on their owner's land", async () => {
    const ofOwner: number[] = [];
    passes.answers["structure.updateStructures"] = (all) => {
      for (const { pos } of (all as Map<number, { pos: number }>).values())
        ofOwner.push(tiles[pos]);
    };
    for (const scene of ["a building", "a train"]) {
      const { handle } = await mount(effect(scene));
      handle.setTeamView("Red");
      draw();
    }
    expect(ofOwner).toHaveLength(6 + 2);
    expect(new Set(ofOwner)).toEqual(new Set([1]));
    for (const ref of getPreviewRailLoop().path) expect(tiles[ref]).toBe(1);
  });

  it.each(Object.keys(EFFECTS))(
    "goes back to exactly the free-for-all scene for null: %s",
    async (it) => {
      const plain = await mount(effect(it));
      const drawn = draw();
      const before = { palette, effects, tiles };
      // As it is before anybody asks for a team.
      expect(drawn).not.toContain("borderStamp.draw");
      plain.handle.setTeamView(null);
      expect(tileUploads).toBe(0);
      expect(draw()).toEqual(drawn);

      plain.handle.setTeamView("Green");
      draw();
      expect(same(palette, before.palette)).toBe(false);
      expect(same(tiles, before.tiles)).toBe(false);
      plain.handle.setTeamView(null);
      expect(draw()).toEqual(drawn);
      expect(same(palette, before.palette)).toBe(true);
      expect(same(effects, before.effects)).toBe(true);
      expect(same(tiles, before.tiles)).toBe(true);
    },
  );

  it("leaves the artist's colours alone", async () => {
    const { handle } = await mount(effect("a trail"));
    const own = effects;
    handle.setTeamView("Blue");
    await show(handle, effect("a trail"));
    expect(same(effects, own)).toBe(true);
  });

  it("carries on playing, from where one is looking", async () => {
    const { handle, renderer } = await mount(effect("an explosion"));
    draw();
    handle.zoomIn();
    const view = renderer.camera.getState();
    state.calls.length = 0;
    handle.setTeamView("Teal");
    handle.setTeamView("Purple");
    expect(renderer.camera.getState()).toEqual(view);
    expect(state.calls).not.toContain("fx.clear"); // no new start
  });

  it("stays for the next cosmetics, and moves the border to their scene", async () => {
    const { handle, renderer } = await mount(effect("an explosion"));
    handle.setTeamView("Orange");
    for (const next of ["a train", "a building", "a trail"]) {
      await show(handle, effect(next));
      expect(colorsOf(1)).toEqual(themeColors("Orange"));
      expect(colorsOf(2)).toEqual(themeColors("Green"));
      draw();
      expect(ownersInView(renderer)).toEqual([1, 2]);
    }
    // An edit of the same scene has no new land to load.
    const uploads = tileUploads;
    await show(handle, effect("a trail", ["#00ff00", "#0000ff"]));
    expect(tileUploads).toBe(uploads);
    expect(colorsOf(1)).toEqual(themeColors("Orange"));
  });

  it("can be asked for before the map is there", async () => {
    await mount(effect("an explosion"), (h) => h.setTeamView("Yellow"));
    expect(colorsOf(1)).toEqual(themeColors("Yellow"));
    expect(draw()).toContain("borderStamp.draw");
  });

  it.each([
    ["mostly primary", "ADEYB4PB4HA4HA4"],
    // 2x2, with three of its four squares in the second colour.
    ["mostly secondary", "AAAABw"],
  ])(
    "draws a %s pattern without colours of its own as a match does",
    async (_, patternData) => {
      const decorate = vi.fn();
      passes.answers["territory.setDecoration"] = decorate;
      const { handle } = await mount({ type: "pattern", pattern: patternData });
      // In the store: its own blues.
      const store = colorsOf(1);
      expect(store).toEqual([
        [0x3b, 0x82, 0xf6],
        [0x1d, 0x4e, 0xd8],
      ]);
      handle.setTeamView("Red");
      const { territory, border, pattern } = resolvePlayerColors(
        theme,
        theme.teamColor("Red"),
        { pattern: { name: "test", patternData } },
        "Red",
        false,
      );
      const rgb = ({ r, g, b }: { r: number; g: number; b: number }) => [
        ...[r, g, b],
      ];
      expect(decorate).toHaveBeenLastCalledWith(
        undefined,
        pattern!.patternData,
      );
      expect(colorsOf(1)).toEqual([
        rgb(territory.toRgb()),
        rgb(border.toRgb()),
      ]);
      handle.setTeamView(null);
      expect(decorate).toHaveBeenLastCalledWith(undefined, patternData);
      expect(colorsOf(1)).toEqual(store);
    },
  );

  it("tints a skin, and gives a pattern its team form", async () => {
    const isTinted = vi.fn();
    const decorate = vi.fn();
    passes.answers["territory.setTeamMode"] = isTinted;
    passes.answers["territory.setDecoration"] = decorate;
    const { handle } = await mount({
      type: "skin",
      url: "https://cdn.example.com/s.png",
    });
    expect(isTinted).toHaveBeenLastCalledWith(false);
    handle.setTeamView("Red");
    expect(isTinted).toHaveBeenLastCalledWith(true);
    expect(colorsOf(1)).toEqual(themeColors("Red"));

    const pattern = "ADEYB4PB4HA4HA4";
    const colors: [string, string] = ["#102030", "#405060"];
    await show(handle, { type: "pattern", pattern, colors });
    const drawn = teamPattern({
      name: "",
      patternData: pattern,
      colorPalette: {
        ...{ name: "", primaryColor: colors[0], secondaryColor: colors[1] },
      },
    });
    const accent =
      drawn.colorPalette!.secondaryColor === colors[1]
        ? [0x40, 0x50, 0x60]
        : [0x10, 0x20, 0x30];
    expect(decorate).toHaveBeenLastCalledWith(undefined, drawn.patternData);
    expect(colorsOf(1)).toEqual([themeColors("Red")[0], accent]);
    handle.setTeamView(null);
    expect(decorate).toHaveBeenLastCalledWith(undefined, pattern);
    expect(colorsOf(1)).toEqual([
      [0x10, 0x20, 0x30],
      [0x40, 0x50, 0x60],
    ]);
  });
});
