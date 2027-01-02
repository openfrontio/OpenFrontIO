import type { Config } from "@openfront/engine-lib/configuration/Config";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MapRenderer } from "../../src/client/render/gl/MapRenderer";
import type { RenderSettings } from "../../src/client/render/gl/RenderSettings";
import type { SeasonalArt } from "../../src/client/render/gl/SeasonalArt";
import type { RendererConfig } from "../../src/client/render/types";

const stub = vi.hoisted(() => ({
  constructed: 0,
  constructorArgs: [] as unknown[][],
  disposeArgs: [] as Array<{ releaseContext?: boolean } | undefined>,
  failConstruct: false,
  failLayers: false,
  memory: { bytes: 0, peakBytes: 0, reset: () => {} },
  setAllies: vi.fn(),
}));

vi.mock("../../src/client/render/gl/Renderer", () => ({
  GPURenderer: class {
    constructor(...args: unknown[]) {
      stub.constructorArgs.push(args);
      if (stub.failConstruct) throw new Error("software context");
      stub.constructed++;
    }
    gpu = { renderer: "Test GPU", maxTextureSize: 8192, memory: stub.memory };
    dispose(opts?: { releaseContext?: boolean }) {
      stub.disposeArgs.push(opts);
    }
    resize() {}
    setMapLayers() {
      if (stub.failLayers) throw new Error("layer program link failed");
    }
    setLayerVisible() {}
    setLayerAlpha() {}
    setLayerDestroyedMask() {}
    flushTileDrip() {}
    setAllies = stub.setAllies;
  },
}));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function makeRenderer(
  seasonal?: SeasonalArt,
  reducedMotion?: () => boolean,
): {
  view: MapRenderer;
  canvas: HTMLCanvasElement;
} {
  const canvas = document.createElement("canvas");
  const view = new MapRenderer(
    canvas,
    { players: [] } as unknown as RendererConfig,
    () => new Uint8Array(0),
    new Float32Array(0),
    {} as Config,
    {} as RenderSettings,
    undefined,
    undefined,
    seasonal,
    reducedMotion,
  );
  return { view, canvas };
}

describe("MapRenderer context loss", () => {
  beforeEach(() => {
    stub.constructed = 0;
    stub.constructorArgs = [];
    stub.disposeArgs = [];
    stub.failConstruct = false;
    stub.failLayers = false;
    stub.memory.bytes = 0;
    stub.memory.peakBytes = 0;
  });

  // A GPU-process crash is a recoverable loss, but only while the page leaves
  // recovery to the browser: disposing the context with
  // WEBGL_lose_context.loseContext() re-loses it manually, Chromium then never
  // fires webglcontextrestored, and the map stays blank for the rest of the
  // session behind a HUD that keeps updating.
  it("keeps the context when disposing because the context was lost", () => {
    const { view, canvas } = makeRenderer();
    const lost = new Event("webglcontextlost", { cancelable: true });

    canvas.dispatchEvent(lost);

    expect(lost.defaultPrevented).toBe(true);
    expect(stub.disposeArgs).toEqual([{ releaseContext: false }]);
    view.dispose();
  });

  it("releases the context on ordinary teardown", () => {
    const { view } = makeRenderer();

    view.dispose();

    // No argument — dispose() releases the context by default, so repeated
    // game starts don't overflow the browser's context limit.
    expect(stub.disposeArgs).toEqual([undefined]);
  });

  it("delegates flushTileDrip to the underlying renderer", () => {
    const { view } = makeRenderer();
    const spy = vi.spyOn(view["renderer"]!, "flushTileDrip");
    view.flushTileDrip();
    expect(spy).toHaveBeenCalledOnce();
    view.dispose();
  });

  it("keeps seasonal art across a restore", () => {
    const seasonal = { unitAtlasPath: "x.png" } as unknown as SeasonalArt;
    const { view, canvas } = makeRenderer(seasonal);

    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    canvas.dispatchEvent(new Event("webglcontextrestored"));

    expect(stub.constructorArgs.map((args) => args[8])).toEqual([
      seasonal,
      seasonal,
    ]);
    view.dispose();
  });

  it("keeps asking about Reduce motion after a restore", () => {
    const reducedMotion = () => true;
    const { view, canvas } = makeRenderer(undefined, reducedMotion);

    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    canvas.dispatchEvent(new Event("webglcontextrestored"));

    expect(stub.constructorArgs.map((args) => args[9])).toEqual([
      reducedMotion,
      reducedMotion,
    ]);
    view.dispose();
  });

  it("rebuilds the renderer and re-uploads state on restore", () => {
    const { view, canvas } = makeRenderer();
    const reupload = vi.fn();
    view.onContextRestored = reupload;

    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    canvas.dispatchEvent(new Event("webglcontextrestored"));

    expect(stub.constructed).toBe(2);
    expect(reupload).toHaveBeenCalledOnce();
    view.dispose();
  });

  it("outlines the same allies again on restore", () => {
    const { view, canvas } = makeRenderer();
    view.setAllies([2, 5]);
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    stub.setAllies.mockClear();

    canvas.dispatchEvent(new Event("webglcontextrestored"));

    expect(stub.setAllies).toHaveBeenCalledWith([2, 5]);
    view.dispose();
  });

  it("survives a restore that cannot get an accelerated context back", () => {
    const { view, canvas } = makeRenderer();
    const reupload = vi.fn();
    view.onContextRestored = reupload;

    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    stub.failConstruct = true;

    expect(() =>
      canvas.dispatchEvent(new Event("webglcontextrestored")),
    ).not.toThrow();
    expect(reupload).not.toHaveBeenCalled();
    view.dispose();
  });

  it("reports each loss and its restore with the memory the renderer held", () => {
    const { view, canvas } = makeRenderer();
    const events = vi.fn();
    view.onContextEvent = events;
    stub.memory.bytes = 300;
    stub.memory.peakBytes = 400;

    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));

    expect(events.mock.calls.map(([e]) => [e.kind, e.lossCount])).toEqual([
      ["lost", 1],
      ["restored", 1],
      ["lost", 2],
    ]);
    expect(events.mock.calls[0][0]).toMatchObject({
      gpuBytes: 300,
      gpuPeakBytes: 400,
    });
    expect(view.contextLossCount).toBe(2);
    // The lost renderer is gone, but the GPU it ran on is still known.
    expect(view.gpu?.renderer).toBe("Test GPU");
    view.dispose();
  });

  it("reports a failed restore with its error", () => {
    const { view, canvas } = makeRenderer();
    const events = vi.fn();
    view.onContextEvent = events;

    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    stub.failConstruct = true;
    canvas.dispatchEvent(new Event("webglcontextrestored"));

    expect(events).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "restore_failed",
        lossCount: 1,
        error: expect.any(Error),
      }),
    );
    view.dispose();
  });

  it("keeps restoring when a context listener throws", () => {
    const { view, canvas } = makeRenderer();
    const reupload = vi.fn();
    view.onContextRestored = reupload;
    view.onContextEvent = () => {
      throw new Error("listener");
    };
    vi.spyOn(console, "error").mockImplementation(() => {});

    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    canvas.dispatchEvent(new Event("webglcontextrestored"));

    expect(reupload).toHaveBeenCalledOnce();
    view.dispose();
  });

  it("counts a restore whose map layers fail as failed, and still re-uploads", () => {
    const { view, canvas } = makeRenderer();
    view.setMapLayers(
      [{ id: "layer" }] as never,
      new Map([["layer", {} as ImageBitmap]]),
    );
    const reupload = vi.fn();
    const events = vi.fn();
    view.onContextRestored = reupload;
    view.onContextEvent = events;
    vi.spyOn(console, "error").mockImplementation(() => {});

    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    stub.failLayers = true;
    canvas.dispatchEvent(new Event("webglcontextrestored"));

    expect(reupload).toHaveBeenCalledOnce();
    expect(events).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "restore_failed", lossCount: 1 }),
    );
    view.dispose();
  });
});
