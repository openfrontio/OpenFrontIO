import { GLUnavailableError, initGL } from "../../src/client/render/gl/initGL";

// WEBGL_debug_renderer_info.UNMASKED_RENDERER_WEBGL
const UNMASKED_RENDERER_WEBGL = 0x9246;
// GL_MAX_TEXTURE_SIZE
const MAX_TEXTURE_SIZE = 0x0d33;

// jsdom has no WebGL, so stand in a minimal fake context. When `renderer` is
// provided the fake exposes WEBGL_debug_renderer_info reporting it.
// `maxTextureSize` defaults to a typical desktop-GPU value.
function fakeContext(
  renderer?: string,
  maxTextureSize = 16384,
): WebGL2RenderingContext {
  return {
    MAX_TEXTURE_SIZE,
    getExtension: (name: string) =>
      name === "WEBGL_debug_renderer_info" && renderer !== undefined
        ? { UNMASKED_RENDERER_WEBGL }
        : null,
    getParameter: (param: number) =>
      param === UNMASKED_RENDERER_WEBGL
        ? renderer
        : param === MAX_TEXTURE_SIZE
          ? maxTextureSize
          : null,
  } as unknown as WebGL2RenderingContext;
}

// initGL distinguishes the accelerated request from the probe by the presence
// of failIfMajorPerformanceCaveat in the attrs, so the stub branches on it.
// A failed getContext fires webglcontextcreationerror on the canvas before
// returning; `creationError` is the message it carries.
function stubGetContext(opts: {
  accelerated: WebGL2RenderingContext | null;
  probe: WebGL2RenderingContext | null;
  creationError?: string;
}) {
  return vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation(function (
      this: HTMLCanvasElement,
      _type: string,
      attrs?: WebGLContextAttributes,
    ) {
      const gl = attrs?.failIfMajorPerformanceCaveat
        ? opts.accelerated
        : opts.probe;
      if (gl === null && opts.creationError !== undefined) {
        this.dispatchEvent(
          Object.assign(new Event("webglcontextcreationerror"), {
            statusMessage: opts.creationError,
          }),
        );
      }
      return gl;
    } as any);
}

describe("initGL", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns ok with the accelerated context when the renderer is hardware", () => {
    const accel = fakeContext("Apple M1");
    stubGetContext({ accelerated: accel, probe: fakeContext() });

    const res = initGL(document.createElement("canvas"));

    expect(res.status).toBe("ok");
    expect(res.gl).toBe(accel);
  });

  it("reports software when getContext returns a software renderer (accel off)", () => {
    // failIfMajorPerformanceCaveat doesn't reject SwiftShader when hardware
    // acceleration is disabled in settings, so a context is still returned.
    stubGetContext({
      accelerated: fakeContext("Google SwiftShader"),
      probe: null,
    });

    const res = initGL(document.createElement("canvas"));

    expect(res.status).toBe("software");
    expect(res.gl).toBeNull();
    if (res.status === "software") {
      expect(res.renderer).toBe("Google SwiftShader");
    }
  });

  it.each([
    // Firefox ignores failIfMajorPerformanceCaveat by default and passes the
    // WARP name through its renderer sanitizer.
    "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0), or similar",
    // Chrome's unsanitized ANGLE string for WARP.
    "ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    // Firefox's sanitized llvmpipe.
    "llvmpipe, or similar",
  ])("reports software for the software renderer %s", (renderer) => {
    stubGetContext({ accelerated: fakeContext(renderer), probe: null });

    const res = initGL(document.createElement("canvas"));

    expect(res.status).toBe("software");
    expect(res.gl).toBeNull();
  });

  it("does not gate a renderer masked by resistFingerprinting", () => {
    // RFP reports "Mozilla" for every GPU, so it can't be classified; its
    // MAX_TEXTURE_SIZE cap is what surfaces it (as "limited").
    const accel = fakeContext("Mozilla", 2048);
    stubGetContext({ accelerated: accel, probe: null });

    const res = initGL(document.createElement("canvas"));

    expect(res.status).toBe("limited");
    expect(res.gl).toBe(accel);
  });

  it("requests the accelerated context with the caller's attrs plus the caveat flag", () => {
    const spy = stubGetContext({ accelerated: fakeContext(), probe: null });

    initGL(document.createElement("canvas"), {
      alpha: false,
      powerPreference: "high-performance",
    });

    expect(spy).toHaveBeenCalledWith("webgl2", {
      alpha: false,
      powerPreference: "high-performance",
      failIfMajorPerformanceCaveat: true,
    });
  });

  it("reports software with the unmasked renderer when only a non-accelerated context exists", () => {
    stubGetContext({ accelerated: null, probe: fakeContext("SwiftShader") });

    const res = initGL(document.createElement("canvas"));

    expect(res.status).toBe("software");
    expect(res.gl).toBeNull();
    if (res.status === "software") {
      expect(res.renderer).toBe("SwiftShader");
    }
  });

  it("reports software with an 'unknown' renderer when the debug extension is unavailable", () => {
    stubGetContext({ accelerated: null, probe: fakeContext() });

    const res = initGL(document.createElement("canvas"));

    expect(res.status).toBe("software");
    if (res.status === "software") {
      expect(res.renderer).toBe("unknown");
    }
  });

  it("reports limited (but still returns the context) when MAX_TEXTURE_SIZE is below the palette size", () => {
    // privacy.resistFingerprinting (LibreWolf default, Firefox opt-in) caps
    // MAX_TEXTURE_SIZE at 2048 on an otherwise hardware-accelerated context;
    // the 4096-wide palette texture then fails silently and the map renders
    // with black areas (#4357). The player is warned but may continue.
    const accel = fakeContext("AMD Radeon", 2048);
    stubGetContext({ accelerated: accel, probe: null });

    const res = initGL(document.createElement("canvas"));

    expect(res.status).toBe("limited");
    expect(res.gl).toBe(accel);
    if (res.status === "limited") {
      expect(res.renderer).toBe("AMD Radeon");
      expect(res.maxTextureSize).toBe(2048);
    }
  });

  it("returns ok when MAX_TEXTURE_SIZE is exactly the palette size", () => {
    const accel = fakeContext("Adreno 640", 4096);
    stubGetContext({ accelerated: accel, probe: null });

    const res = initGL(document.createElement("canvas"));

    expect(res.status).toBe("ok");
    expect(res.gl).toBe(accel);
  });

  it("reports software (not limited) when a software renderer also has capped textures", () => {
    stubGetContext({
      accelerated: fakeContext("Google SwiftShader", 2048),
      probe: null,
    });

    const res = initGL(document.createElement("canvas"));

    expect(res.status).toBe("software");
  });

  it("reports unsupported when no WebGL2 context can be created at all", () => {
    stubGetContext({ accelerated: null, probe: null });

    const res = initGL(document.createElement("canvas"));

    expect(res.status).toBe("unsupported");
    expect(res.gl).toBeNull();
  });

  it("reports blocked when Chromium has blocked the site after a GPU reset", () => {
    stubGetContext({
      accelerated: null,
      probe: null,
      creationError: "Web page caused context loss and was blocked",
    });

    const res = initGL(document.createElement("canvas"));

    expect(res.status).toBe("blocked");
    if (res.status === "blocked") {
      expect(res.statusMessage).toBe(
        "Web page caused context loss and was blocked",
      );
    }
  });

  it("keeps the browser's message on an unsupported result", () => {
    stubGetContext({
      accelerated: null,
      probe: null,
      creationError: "Could not create a WebGL2 context",
    });

    const res = initGL(document.createElement("canvas"));

    expect(res.status).toBe("unsupported");
    if (res.status === "unsupported") {
      expect(res.statusMessage).toBe("Could not create a WebGL2 context");
    }
  });

  it("returns the GPU renderer string on an ok context", () => {
    stubGetContext({ accelerated: fakeContext("Apple M1"), probe: null });

    const res = initGL(document.createElement("canvas"));

    expect(res.status === "ok" && res.renderer).toBe("Apple M1");
  });
});

describe("GLUnavailableError", () => {
  it("is an Error carrying the status and renderer", () => {
    const err = new GLUnavailableError("software", "SwiftShader");

    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("GLUnavailableError");
    expect(err.glStatus).toBe("software");
    expect(err.renderer).toBe("SwiftShader");
  });

  it("carries the browser's creation-error message", () => {
    const err = new GLUnavailableError("blocked", "", "was blocked");

    expect(err.glStatus).toBe("blocked");
    expect(err.statusMessage).toBe("was blocked");
  });
});
