// The playback controls of the preview's canvas, which makes its renderer only
// once the preview map has loaded. The renderer is replaced.

import { CosmeticRenderCanvas } from "../../src/client/components/cosmetics/CosmeticRenderCanvas";
import type { ResolvedCosmetic } from "../../src/client/Cosmetics";

const { made, calls, map } = vi.hoisted(() => {
  let load!: () => void;
  const loaded = new Promise<void>((resolve) => (load = resolve));
  return {
    made: [] as unknown[][],
    calls: [] as unknown[][],
    map: { load: () => load(), loaded },
  };
});

vi.mock("../../src/client/render/preview/loadPreviewMap", () => ({
  loadPreviewMap: () => map.loaded,
}));
vi.mock("../../src/client/render/preview/CosmeticPreviewRenderer", () => ({
  CosmeticPreviewRenderer: class {
    constructor(...args: unknown[]) {
      made.push(args);
      return new Proxy(this, {
        get:
          (_target, method) =>
          (...given: unknown[]) => {
            calls.push([method, ...given]);
          },
      });
    }
  },
}));

const controls = () =>
  calls.filter(([method]) =>
    ["replay", "setSpeed", "setZoomLevel", "setBlasts"].includes(
      method as string,
    ),
  );

test("keeps what was asked before the renderer was there, and passes on the rest", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const canvas = new CosmeticRenderCanvas();
  canvas.redrawnExplosions = true;
  canvas.resolved = {
    type: "skin",
    cosmetic: { url: "https://cdn.example/s.png" },
    key: "skin:preview",
  } as unknown as ResolvedCosmetic;
  canvas.newBoatWakes = true;
  document.body.append(canvas);
  await canvas.updateComplete;

  canvas.replay();
  canvas.setSpeed(0.25);
  canvas.setZoom("far");
  canvas.setBlasts("crowd");
  expect(made).toEqual([]);

  map.load();
  await vi.waitFor(() => expect(made).toHaveLength(1));
  expect(made[0][2]).toEqual({
    redrawnExplosions: true,
    newBoatWakes: true,
  });
  expect(controls()).toEqual([
    ["setSpeed", 0.25],
    ["setZoomLevel", "far"],
    ["setBlasts", "crowd"],
    // And for the skin itself, with its own distance.
    ["setZoomLevel", "far", 1],
  ]);
  // A big skin's own framing would undo the distance asked for.
  expect(calls.map(([method]) => method)).not.toContain("zoomTo");

  calls.length = 0;
  canvas.replay();
  canvas.setSpeed(1);
  canvas.setZoom("close");
  canvas.setBlasts("single");
  expect(controls()).toEqual([
    ["replay"],
    ["setSpeed", 1],
    ["setZoomLevel", "close", 1],
    ["setBlasts", "single"],
  ]);
  canvas.remove();
  vi.unstubAllGlobals();
});

test("goes straight to a small pattern's own distance when asked before the map has loaded", async () => {
  let frames = 0;
  vi.stubGlobal("requestAnimationFrame", (draw: (now: number) => void) => {
    if (frames++ < 3) setTimeout(() => draw(performance.now() + 1000));
    return 1;
  });
  made.length = calls.length = 0;
  const canvas = new CosmeticRenderCanvas();
  canvas.resolved = {
    type: "pattern",
    cosmetic: { name: "test", pattern: "" },
    key: "pattern:test",
  } as unknown as ResolvedCosmetic;
  canvas.setZoom("normal");
  document.body.append(canvas);
  map.load();
  await vi.waitFor(() => expect(frames).toBeGreaterThan(3));

  const sent = controls();
  expect(sent[sent.length - 1]).toEqual(["setZoomLevel", "normal", 2.2]);
  expect(calls.map(([method]) => method)).not.toContain("zoomTo");
  canvas.remove();
  vi.unstubAllGlobals();
});
