/**
 * What the cosmetic-preview package's distances show of a ship, a train, the rails and
 * the buildings, on the real preview map and at the effects editor's own sizes. The
 * passes are replaced: they only say what they were asked to draw.
 */

import { EFFECT_SETTINGS, perBomb } from "@openfront/shared/EffectSettings";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CosmeticPreviewHandle,
  CosmeticPreviewRequest,
  PreviewTeam,
} from "../../../../src/client/cosmetic-preview/api";
import renderSettings from "../../../../src/client/render/gl/render-settings.json";
import { fakeBlastGl } from "./BlastFixtures";

const { gl } = fakeBlastGl();

type Answer = (...args: unknown[]) => unknown;
const passes = vi.hoisted(() => ({
  answers: {} as Record<string, Answer>,
  settings: undefined as { railroad: { railMinZoom: number } } | undefined,
  pass: (name: string) =>
    class {
      constructor(...args: unknown[]) {
        if (name === "railroad")
          passes.settings = args[args.length - 1] as typeof passes.settings;
        return new Proxy(this, {
          get:
            (_target, method) =>
            (...given: unknown[]) =>
              passes.answers[`${name}.${String(method)}`]?.(...given),
        });
      }
    },
}));
const preview = vi.hoisted(() => ({ map: undefined as unknown }));
vi.mock("../../../../src/client/render/preview/loadPreviewMap", () => ({
  loadPreviewMap: () => Promise.resolve(preview.map),
}));
vi.mock("../../../../src/client/render/gl/initGL", () => ({
  initGL: () => ({ gl }),
}));
vi.mock(
  "../../../../src/client/render/gl/passes/fx-pass",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    FxPass: passes.pass("fx"),
  }),
);
vi.mock("../../../../src/client/render/gl/passes/BorderComputePass", () => ({
  BorderComputePass: passes.pass("border"),
}));
vi.mock("../../../../src/client/render/gl/passes/BorderStampPass", () => ({
  BorderStampPass: passes.pass("borderStamp"),
}));
vi.mock("../../../../src/client/render/gl/passes/RailroadPass", () => ({
  RailroadPass: passes.pass("railroad"),
}));
vi.mock("../../../../src/client/render/gl/passes/SpiralRibbonPass", () => ({
  SpiralRibbonPass: passes.pass("spiral"),
}));
vi.mock("../../../../src/client/render/gl/passes/StructurePass", () => ({
  StructurePass: passes.pass("structure"),
}));
vi.mock("../../../../src/client/render/gl/passes/TerrainPass", () => ({
  TerrainPass: passes.pass("terrain"),
}));
vi.mock("../../../../src/client/render/gl/passes/TrailPass", () => ({
  TrailPass: passes.pass("trail"),
}));
vi.mock("../../../../src/client/render/gl/passes/WakePass", () => ({
  WakePass: passes.pass("wake"),
}));
vi.mock("../../../../src/client/render/gl/passes/UnitPass", () => ({
  UnitPass: passes.pass("unit"),
}));
vi.mock(
  "../../../../src/client/render/preview/passes/PreviewTerritoryPass",
  () => ({
    PREVIEW_OWNER_ID: 1,
    PreviewTerritoryPass: passes.pass("territory"),
  }),
);

const {
  buildPreviewMap,
  getPreviewRailLoop,
  PREVIEW_CROSSING,
  PREVIEW_MAP_W: W,
  PREVIEW_RAIL_STATIONS,
} = await import("../../../../src/client/render/preview/PreviewMap");
const { previewModule } =
  await import("../../../../src/client/cosmetic-preview/preview");

preview.map = buildPreviewMap(
  new Uint8Array(readFileSync("resources/maps/australia/map4x.bin")),
);
const { terrainBytes, tileState } = preview.map as {
  terrainBytes: Uint8Array;
  tileState: Uint16Array;
};
const isLand = (x: number, y: number) => (terrainBytes[y * W + x] & 0x80) !== 0;
const { iconSize, iconGrowZoom, shapes } = renderSettings.structure;
/** How many pixels wide the port is drawn. It grows with the zoom from iconGrowZoom on. */
const portSize = (zoom: number) =>
  iconSize * shapes.Port.scale * Math.max(1, zoom / iconGrowZoom);

type Point = { x: number; y: number };
type Unit = { pos: number; unitType: string };
type Level = "close" | "normal" | "far";
type Size = readonly [width: number, height: number];

/** The map's size in the effects editor: 1366 wide, then 390; one, then two. */
const DESKTOP: Size = [702, 344];
const DESKTOP_PAIR: Size = [346, 344];
const PHONE: Size = [358, 224];
const PHONE_PAIR: Size = [173, 173];
const SIZES = [DESKTOP, DESKTOP_PAIR, PHONE, PHONE_PAIR];
const MODES = [null, "Red"] as const;
const each = SIZES.flatMap((size) =>
  MODES.map((team) => [size.join("x"), team ?? "free-for-all", size, team]),
) as [string, string, Size, PreviewTeam | null][];

const EFFECTS: Record<string, string> = {
  "a wake": "transportShipTrail",
  "a boat that lands": "transportShipTrail",
  "a warship": "warship",
  "a building": "structures",
  "a train": "train",
  "a railroad": "railroad",
  "a trail": "nukeTrail",
};
const request = (what: string): CosmeticPreviewRequest => {
  let attributes: Record<string, unknown> = {
    ...{ type: "gradient", colorSize: 4, movementSpeed: 2 },
  };
  if (what.endsWith("explosion")) {
    const nukeType = what.includes("MIRV") ? "mirvWarhead" : "atom";
    const { settings } = EFFECT_SETTINGS.nukeExplosion.styles.find(
      (s) => s.type === "boil",
    )!;
    attributes = { type: "boil", nukeType };
    for (const s of settings) attributes[s.key] = perBomb(s.default, nukeType);
  }
  if (what === "a boat that lands") attributes = { type: "wakeFlame" };
  return {
    type: "effect",
    effect: {
      ...{ name: "test", product: null, rarity: "common" },
      effectType: EFFECTS[what] ?? "nukeExplosion",
      attributes: { ...attributes, colors: ["#ffd543", "#c22f1f"] },
    },
  } as CosmeticPreviewRequest;
};

let now = 0;
let frame: (now: number) => void;
let size: Size = DESKTOP;
let tiles = tileState;
let units: Unit[] = [];
let structures: Unit[] = [];

beforeEach(() => {
  now = 50_000;
  size = DESKTOP;
  tiles = tileState;
  units = structures = [];
  passes.answers = {
    "fx.isGettingReady": () => false,
    "territory.setTileState": (state) => void (tiles = state as Uint16Array),
    "unit.updateUnits": (all) =>
      void (units = [...(all as Map<number, Unit>).values()]),
    "structure.updateStructures": (all) =>
      void (structures = [...(all as Map<number, Unit>).values()]),
  };
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (f: typeof frame) => {
    frame = f;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const proto = HTMLCanvasElement.prototype;
  vi.spyOn(proto, "clientWidth", "get").mockImplementation(() => size[0]);
  vi.spyOn(proto, "clientHeight", "get").mockImplementation(() => size[1]);
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Preview = {
  camera: { getState(): Point & { zoom: number } };
  pan(x: number, y: number): void;
};
const settle = () => new Promise((done) => setTimeout(done, 0));
const mount = async (
  what: string,
  at: Size,
  level?: Level,
  team: PreviewTeam | null = null,
) => {
  size = at;
  const host = document.createElement("div");
  document.body.append(host);
  const { handle, result } = previewModule.mountCosmeticPreview(
    host,
    request(what),
  );
  expect(result).toEqual({ ok: true });
  await settle();
  if (level) handle.setZoom(level);
  if (team) handle.setTeamView(team);
  const { renderer } = host.firstElementChild as unknown as {
    renderer: Preview;
  };
  draw();
  return { handle, renderer };
};
/** Draws the next tick's frame. */
const draw = () => frame((now += 100));
const show = async (handle: CosmeticPreviewHandle, what: string) => {
  expect(handle.show(request(what))).toEqual({ ok: true });
  await settle();
};

const place = ({ pos }: Unit): Point => ({
  x: (pos % W) + 0.5,
  y: Math.floor(pos / W) + 0.5,
});
/** How far inside the picture's nearest edge a point is, in tiles. */
const inside = ({ camera }: Preview, p: Point): number => {
  const { x, y, zoom } = camera.getState();
  return Math.min(
    size[0] / 2 / zoom - Math.abs(p.x - x),
    size[1] / 2 / zoom - Math.abs(p.y - y),
  );
};
/** Whose land is in the picture, at least `least` tiles of each. */
const ownersInView = ({ camera }: Preview, least = 20) => {
  const { x, y, zoom } = camera.getState();
  const [w, h] = [size[0] / 2 / zoom, size[1] / 2 / zoom];
  const seen = [0, 0, 0];
  for (let row = Math.ceil(y - h); row < y + h; row++)
    for (let col = Math.ceil(x - w); col < x + w; col++)
      seen[tiles[row * W + col]]++;
  return [1, 2].filter((owner) => seen[owner] >= least);
};
/** The least that `far` gives over a whole patrol, or a whole loop of the train. */
const least = (sec: number, far: () => number) => {
  let min = Infinity;
  for (let i = 0; i < sec * 10; i++) {
    draw();
    min = Math.min(min, far());
  }
  return min;
};
const PATROL_SEC = 19.2;
/** A boat's way to land, its wake that goes, and the next one. */
const CROSSING_SEC = 10;
const LOOP_SEC = getPreviewRailLoop().path.length / 20;
/** A ship's hull fills 13 tiles round its own; a train's car 5. */
const HULL = 6.5;
const CAR = 2.5;

describe.each(each)("a preview of %s, %s", (_size, _mode, at, team) => {
  it("follows the whole hull close up", async () => {
    for (const what of ["a warship", "a wake"]) {
      const { renderer } = await mount(what, at, "close", team);
      const hull = () => inside(renderer, place(units[0]));
      expect(least(PATROL_SEC, hull)).toBeGreaterThanOrEqual(HULL);
      // And it is about the hull: it fills a good part of the picture.
      const { zoom } = renderer.camera.getState();
      const share = (2 * HULL * zoom) / Math.min(...at);
      expect(share).toBeGreaterThan(0.45);
      document.body.innerHTML = "";
    }
  });

  it("leaves most of the space behind a hull with a wake", async () => {
    const { renderer } = await mount("a wake", at, "close", team);
    let before = place(units[0]);
    let heading = "";
    let sinceTurn = 0;
    let straight = 0;
    for (let i = 0; i < PATROL_SEC * 10; i++) {
      draw();
      const hull = place(units[0]);
      const step = { x: hull.x - before.x, y: hull.y - before.y };
      const camera = renderer.camera.getState();
      const ahead =
        (hull.x - camera.x) * Math.sign(step.x) +
        (hull.y - camera.y) * Math.sign(step.y);
      const course = `${Math.sign(step.x)},${Math.sign(step.y)}`;
      sinceTurn = course === heading ? sinceTurn + 1 : 0;
      heading = course;
      // For a moment after a turn, the wake is still round the corner.
      if (sinceTurn > 8) {
        straight++;
        expect(ahead).toBeGreaterThan(4);
      }
      before = hull;
    }
    expect(straight).toBeGreaterThan(100);
  });

  it.each(["normal", "far"] as const)(
    "has a ship's whole patrol in view on %s",
    async (level) => {
      for (const what of ["a warship", "a wake"]) {
        const { renderer } = await mount(what, at, level, team);
        const view = renderer.camera.getState();
        const hull = () => inside(renderer, place(units[0]));
        expect(least(PATROL_SEC, hull)).toBeGreaterThanOrEqual(HULL);
        expect(renderer.camera.getState()).toEqual(view);
        document.body.innerHTML = "";
      }
    },
  );

  it("has a boat's whole way to land in view, and follows it close up", async () => {
    for (const level of ["close", "normal", "far", undefined] as const) {
      const { renderer } = await mount("a boat that lands", at, level, team);
      const view = renderer.camera.getState();
      const hull = () => (units[0] ? inside(renderer, place(units[0])) : 99);
      // Close up, the camera is at the landing already when the hull gets there.
      expect(least(CROSSING_SEC, hull)).toBeGreaterThanOrEqual(HULL);
      if (level !== "close") {
        expect(renderer.camera.getState()).toEqual(view);
        // It is a wake that one looks at, and not a line.
        expect(view.zoom).toBeGreaterThan(1.5);
      }
      document.body.innerHTML = "";
    }
  });

  it("follows the whole train close up", async () => {
    const { renderer } = await mount("a train", at, "close", team);
    const cars = () =>
      Math.min(...units.map((car) => inside(renderer, place(car))));
    expect(least(LOOP_SEC, cars)).toBeGreaterThanOrEqual(CAR);
    expect(units).toHaveLength(7);
  });

  it("holds a straight with a bend in view for a railroad close up", async () => {
    const { renderer } = await mount("a railroad", at, "close", team);
    const view = renderer.camera.getState();
    const { path, railroadState } = getPreviewRailLoop();
    const inView = path.filter(
      (ref) => inside(renderer, place({ pos: ref, unitType: "" })) >= 1,
    );
    const types = new Set(inView.map((ref) => railroadState[ref]));
    // Both directions and the corner between them.
    expect(types.size).toBeGreaterThanOrEqual(3);
    expect(inView.length).toBeGreaterThanOrEqual(15);
    expect(view.zoom).toBeGreaterThanOrEqual(9);
    least(LOOP_SEC, () => 0);
    expect(renderer.camera.getState()).toEqual(view);
  });

  it.each(["normal", "far"] as const)(
    "has the whole railway loop in view on %s, and its rails drawn in full",
    async (level) => {
      for (const what of ["a train", "a railroad"]) {
        const { renderer } = await mount(what, at, level, team);
        const { zoom } = renderer.camera.getState();
        const refs = getPreviewRailLoop().path;
        for (const pos of refs)
          expect(
            inside(renderer, place({ pos, unitType: "" })),
          ).toBeGreaterThanOrEqual(CAR);
        expect(passes.settings!.railroad.railMinZoom).toBeLessThanOrEqual(zoom);
        document.body.innerHTML = "";
      }
    },
  );

  it("shows the port and its shoreline close up", async () => {
    const { renderer } = await mount("a building", at, "close", team);
    const port = place(structures.find((s) => s.unitType === "Port")!);
    const { zoom } = renderer.camera.getState();
    const half = portSize(zoom) / 2;
    expect(inside(renderer, port) * zoom).toBeGreaterThanOrEqual(half);
    expect(isLand(Math.floor(port.x), Math.floor(port.y) - 3)).toBe(true);
    expect(isLand(Math.floor(port.x), Math.floor(port.y) + 6)).toBe(false);
  });

  it.each([
    ["normal", 5],
    ["far", 6],
  ] as const)("has the buildings in view on %s", async (level, count) => {
    const { renderer } = await mount("a building", at, level, team);
    const { zoom } = renderer.camera.getState();
    const inView = structures.filter(
      (s) =>
        inside(renderer, place(s)) * zoom >=
        30 *
          Math.min(1, zoom / 3) *
          (s.unitType === "Missile Silo" ? 1.55 : 1.4),
    );
    expect(inView.length).toBeGreaterThanOrEqual(count);
  });
});

it.each([
  ["narrow", [80, 173]],
  ["low", [358, 80]],
] as [string, Size][])(
  "fits the whole port in a %s picture close up",
  async (_, at) => {
    const { renderer } = await mount("a building", at, "close");
    const port = place(structures.find((s) => s.unitType === "Port")!);
    const { zoom } = renderer.camera.getState();
    const half = portSize(zoom) / 2;
    expect(inside(renderer, port) * zoom).toBeGreaterThanOrEqual(half);
  },
);

it("sends the boat over open sea to the first tile of land", () => {
  const { from, turn, to } = PREVIEW_CROSSING;
  // With room on both sides for the widest wake.
  for (let x = from.x - 9; x <= turn.x + 9; x++)
    for (let y = turn.y - 9; y <= from.y + 9; y++)
      expect(isLand(x, y), `${x},${y}`).toBe(false);
  for (let y = to.y + 1; y <= turn.y; y++)
    expect(isLand(to.x, y), `${y}`).toBe(false);
  expect(isLand(to.x, to.y)).toBe(true);
});

it.each(SIZES.map((at) => [at.join("x"), at] as const))(
  "shows both teams' land on far for everything, at %s",
  async (_, at) => {
    const all = [...Object.keys(EFFECTS), "an explosion", "a MIRV explosion"];
    for (const what of all) {
      const { renderer } = await mount(what, at, "far", "Red");
      expect([what, ownersInView(renderer)]).toEqual([what, [1, 2]]);
      document.body.innerHTML = "";
    }
  },
);

it("is the same view in both modes", async () => {
  for (const what of Object.keys(EFFECTS))
    for (const level of ["close", "normal", "far"] as const) {
      const { handle, renderer } = await mount(what, DESKTOP, level);
      const view = renderer.camera.getState();
      handle.setTeamView("Teal");
      expect([what, renderer.camera.getState()]).toEqual([what, view]);
      document.body.innerHTML = "";
    }
});

describe("a host that never sets a distance", () => {
  // The in-game store and inventory: as they always were.
  it.each([
    ["a wake", 400, 600, 4.4],
    ["a warship", 400, 600, 4.4],
    ["a building", 400, 480, 2.4],
    ["a train", 520, 380, 6.5],
    ["a railroad", 520, 380, 6.5],
  ])("still sees %s from %d,%d at %d", async (what, x, y, zoom) => {
    for (const at of SIZES) {
      const { renderer } = await mount(what, at);
      least(PATROL_SEC, () => 0);
      expect(renderer.camera.getState()).toEqual({ x, y, zoom });
      if (y !== 600) continue;
      const ys: number[] = [];
      least(PATROL_SEC, () => ys.push(place(units[0]).y));
      expect([Math.min(...ys), Math.max(...ys)]).toEqual([576.5, 624.5]);
    }
    expect(passes.settings!.railroad.railMinZoom).toBe(3);
  });

  it("has them again after a team game", async () => {
    const { handle, renderer } = await mount("a warship", DESKTOP);
    handle.setTeamView("Red");
    draw();
    expect(ownersInView(renderer)).toEqual([1, 2]);
    expect(renderer.camera.getState().y).not.toBe(600);
    handle.setTeamView(null);
    draw();
    expect(renderer.camera.getState()).toEqual({ x: 400, y: 600, zoom: 4.4 });
    expect(place(units[0]).y).toBeCloseTo(576.5);
  });
});

it("fits the scene again in a new size, unless one has chosen a view", async () => {
  const { renderer } = await mount("a warship", DESKTOP, "far");
  const wide = renderer.camera.getState().zoom;
  size = PHONE_PAIR;
  draw();
  const small = renderer.camera.getState().zoom;
  expect(small).toBeLessThan(wide);
  renderer.pan(3, 0);
  const chosen = renderer.camera.getState();
  size = DESKTOP;
  draw();
  expect(renderer.camera.getState()).toEqual(chosen);
});

it("keeps one's own distance and place beside a ship that it follows", async () => {
  const { handle, renderer } = await mount("a warship", DESKTOP, "close");
  const offset = () => {
    const { x, y } = renderer.camera.getState();
    const hull = place(units[0]);
    return { x: x - hull.x, y: y - hull.y };
  };
  handle.zoomOut();
  const { zoom } = renderer.camera.getState();
  renderer.pan(5, -2);
  const own = offset();
  for (let i = 0; i < 60; i++) draw();
  expect(renderer.camera.getState().zoom).toBe(zoom);
  expect(offset().x).toBeCloseTo(own.x);
  expect(offset().y).toBeCloseTo(own.y);
  // And the button for it brings the ship back.
  handle.setZoom("close");
  draw();
  expect(offset().x).toBeCloseTo(0);
  expect(offset().y).toBeCloseTo(0);
});

it("frames each new scene on the same distance", async () => {
  const railroad = await mount("a railroad", PHONE, "close");
  const { handle, renderer } = await mount("a warship", PHONE, "close");
  await show(handle, "a railroad");
  draw();
  expect(renderer.camera.getState()).toEqual(
    railroad.renderer.camera.getState(),
  );
  await show(handle, "a train");
  draw();
  expect(units.length).toBeGreaterThan(1);
  expect(inside(renderer, place(units[3]))).toBeGreaterThan(8);
});

it("keeps the stations on their owner's land", async () => {
  for (const { x, y } of Object.values(PREVIEW_RAIL_STATIONS)) {
    await mount("a train", DESKTOP, "far", "Red");
    expect(tiles[y * W + x]).toBe(1);
  }
});
