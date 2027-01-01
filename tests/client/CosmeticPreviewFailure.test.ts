// What a host is told when a preview can't start: with the real canvas, on a map or
// a renderer that fails.

import type { CosmeticPreviewRequest } from "../../src/client/cosmetic-preview/api";
import { previewModule } from "../../src/client/cosmetic-preview/preview";

const fails = vi.hoisted(() => ({ map: "", renderer: "" }));

vi.mock("../../src/client/render/preview/loadPreviewMap", () => ({
  loadPreviewMap: async () => {
    if (fails.map) throw new Error(fails.map);
  },
}));
vi.mock("../../src/client/render/preview/CosmeticPreviewRenderer", () => ({
  CosmeticPreviewRenderer: class {
    constructor() {
      if (fails.renderer) throw new Error(fails.renderer);
      return new Proxy(this, { get: () => () => {} });
    }
  },
}));

const REQUEST: CosmeticPreviewRequest = {
  type: "skin",
  url: "https://cdn.example/s.png",
};

let host: HTMLElement;
beforeEach(() => {
  Object.assign(fails, { map: "", renderer: "" });
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Long enough for the canvas to start, or to fail to. */
const settle = () => new Promise((done) => setTimeout(done, 20));

function mount(request = REQUEST) {
  const onError = vi.fn();
  const preview = previewModule.mountCosmeticPreview(host, request, {
    onError,
  });
  return { ...preview, onError };
}

test.each([
  ["map", "Failed to fetch"],
  ["renderer", "WebGL2 unavailable: software"],
] as const)("says once that the %s failed, and why", async (part, why) => {
  fails[part] = why;
  const { handle, result, onError } = mount();
  // The request itself is fine, and the host has its handle first.
  expect(result).toEqual({ ok: true });
  expect(onError).not.toHaveBeenCalled();
  await settle();
  expect(onError.mock.calls).toEqual([[why]]);

  expect(handle.show(REQUEST)).toEqual({ ok: true });
  expect(handle.show({ ...REQUEST, url: "http://x" } as never).ok).toBe(false);
  await settle();
  expect(onError).toHaveBeenCalledTimes(1);
});

test("says nothing when it draws", async () => {
  const { onError } = mount();
  await settle();
  expect(onError).not.toHaveBeenCalled();
});

test("says nothing of a bad request, but does once a later show() can't be drawn", async () => {
  fails.map = "Failed to fetch";
  const { handle, result, onError } = mount({ type: "skin", url: "http://x" });
  await settle();
  expect(result.ok).toBe(false);
  expect(onError).not.toHaveBeenCalled();
  handle.show(REQUEST);
  await settle();
  expect(onError).toHaveBeenCalledTimes(1);
});

test("says nothing once it is destroyed", async () => {
  fails.map = "Failed to fetch";
  const { handle, onError } = mount();
  handle.destroy();
  await settle();
  expect(onError).not.toHaveBeenCalled();
});

test("doesn't need anybody to listen", async () => {
  fails.map = "Failed to fetch";
  expect(previewModule.mountCosmeticPreview(host, REQUEST).result.ok).toBe(
    true,
  );
  previewModule.mountCosmeticPreview(host, REQUEST, {});
  await settle();
});
