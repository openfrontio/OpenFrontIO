/**
 * WebGL2 context acquisition that demands a GPU-accelerated context.
 *
 * Software-rendered WebGL (SwiftShader/llvmpipe — hardware acceleration off,
 * blocklisted driver, or a locked-down machine) runs the game at ~1fps, which
 * is unplayable. `failIfMajorPerformanceCaveat: true` forces a real GPU
 * context: Chrome returns null instead of silently handing back a software
 * context. We branch on that to gate the user with an actionable message
 * rather than running at 1fps.
 */

import type { WebGLGateStatus } from "../../components/WebGLGate";
import { on } from "../../Lifecycle";
import { reportEvent } from "../../Telemetry";
import { getPaletteSize } from "./utils/ColorUtils";
import { readRenderer } from "./utils/GlUtils";
import { trackGpuMemory } from "./utils/GpuMemory";

export type GLUnavailableStatus = "software" | "unsupported" | "blocked";

export type GLResult =
  | { gl: WebGL2RenderingContext; status: "ok"; renderer: string }
  | {
      gl: WebGL2RenderingContext;
      status: "limited";
      renderer: string;
      maxTextureSize: number;
    }
  | {
      gl: null;
      status: GLUnavailableStatus;
      renderer: string;
      /** The browser's webglcontextcreationerror message, "" when none. */
      statusMessage: string;
    };

// The renderer unconditionally allocates a PALETTE_SIZE-wide (4096) palette
// texture, so a context whose MAX_TEXTURE_SIZE is below that renders wrong:
// the oversized texImage2D calls fail silently and territory/map areas come
// out black (#4357). In practice this means fingerprinting protection —
// privacy.resistFingerprinting (on by default in LibreWolf, opt-in in
// Firefox) caps MAX_TEXTURE_SIZE at 2048. "limited" still returns the
// context: the player is warned with fix instructions but may continue.
const REQUIRED_TEXTURE_SIZE = getPaletteSize();

// Renderer strings reported by software WebGL backends. Mirrors the detection
// in utilities/Diagnostic.ts. "Basic Render Driver" is D3D11 WARP, which
// Firefox on Windows falls back to and reports unbucketed, e.g. "ANGLE
// (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0), or
// similar". A renderer masked by resistFingerprinting ("Mozilla") is left
// alone: it hides real GPUs too, and the same setting caps MAX_TEXTURE_SIZE
// at 2048, which already lands the player on the "limited" warning.
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|software|basic render driver/i;

// Chromium's creation-error message once it has blocked 3D APIs for a site
// whose page it blamed for a GPU reset. The block lasts until the browser
// restarts, so it needs its own advice: the device itself supports WebGL2.
const BLOCKED_MESSAGE = /caused context loss and was blocked/i;

/** getContext("webgl2") on `canvas`, keeping the creation-error message. */
function getContext(
  canvas: HTMLCanvasElement,
  attrs: WebGLContextAttributes,
): { gl: WebGL2RenderingContext | null; statusMessage: string } {
  let statusMessage = "";
  const onError = (e: Event) => {
    statusMessage = (e as WebGLContextEvent).statusMessage ?? "";
  };
  const stopListening = on(canvas, "webglcontextcreationerror", onError);
  try {
    return { gl: canvas.getContext("webgl2", attrs), statusMessage };
  } finally {
    stopListening();
  }
}

/**
 * Acquire a GPU-accelerated WebGL2 context on `canvas`.
 *
 * @param attrs Context attributes to merge with the mandatory
 *   `failIfMajorPerformanceCaveat: true`. A second `getContext("webgl2")`
 *   call on the same canvas returns the already-created context (ignoring
 *   attrs), so these must be the attributes the renderer wants.
 */
export function initGL(
  canvas: HTMLCanvasElement,
  attrs: WebGLContextAttributes = {},
): GLResult {
  // 1. demand a GPU-accelerated context
  const { gl: accel, statusMessage: accelMessage } = getContext(canvas, {
    ...attrs,
    failIfMajorPerformanceCaveat: true,
  });
  if (accel) {
    // failIfMajorPerformanceCaveat does NOT reliably reject a software context
    // when hardware acceleration is turned off in browser settings (as opposed
    // to a blocklisted driver) — Chrome still hands back a SwiftShader context.
    // Firefox ignores the attribute entirely by default
    // (webgl.disable-fail-if-major-performance-caveat), so there this check is
    // the only gate. Inspect the renderer and gate if it's software; the game
    // is unplayable (~1fps) on it either way.
    const renderer = readRenderer(accel);
    if (SOFTWARE_RENDERER.test(renderer)) {
      return { gl: null, status: "software", renderer, statusMessage: "" };
    }
    // Fingerprinting protection caps texture sizes on an otherwise
    // hardware-accelerated context; the map renders with black areas (#4357).
    const maxTextureSize = Number(accel.getParameter(accel.MAX_TEXTURE_SIZE));
    trackGpuMemory(accel);
    if (maxTextureSize < REQUIRED_TEXTURE_SIZE) {
      return { gl: accel, status: "limited", renderer, maxTextureSize };
    }
    return { gl: accel, status: "ok", renderer };
  }

  // 2. probe what's actually available. A canvas locks to the first context
  // that *succeeds*; the failed (null) call above does NOT lock it, but we use
  // a throwaway canvas here regardless to avoid any chance of context lock-in.
  const { gl: probe, statusMessage: probeMessage } = getContext(
    document.createElement("canvas"),
    {},
  );
  const statusMessage = accelMessage || probeMessage;
  if (!probe) {
    return {
      gl: null,
      status: BLOCKED_MESSAGE.test(statusMessage) ? "blocked" : "unsupported",
      renderer: "",
      statusMessage,
    };
  }

  // WebGL2 exists but couldn't be obtained accelerated → treat as software.
  return {
    gl: null,
    status: "software",
    renderer: readRenderer(probe),
    statusMessage,
  };
}

/**
 * Thrown by the renderer when a GPU-accelerated WebGL2 context can't be
 * obtained. Carries the detected status + renderer so the caller can gate the
 * user and log the outcome.
 */
export class GLUnavailableError extends Error {
  constructor(
    readonly glStatus: GLUnavailableStatus,
    readonly renderer: string,
    readonly statusMessage = "",
  ) {
    super(`WebGL2 unavailable: ${glStatus}`);
    this.name = "GLUnavailableError";
  }
}

/**
 * Report the WebGL2 GPU-init outcome to Google Analytics and Faro on every
 * game start, so a failure rate can be read against the starts that worked,
 * per GPU. Google Analytics gets the GPU string only for non-ok outcomes.
 */
export function trackGLInit(init: {
  status: "ok" | "limited" | GLUnavailableStatus;
  renderer: string;
  maxTextureSize?: number;
  statusMessage?: string;
}): void {
  const { status, renderer, maxTextureSize, statusMessage } = init;
  window.gtag?.("event", "gl_init", {
    status,
    renderer: status === "ok" ? "" : renderer,
    ...(maxTextureSize !== undefined && {
      max_texture_size: maxTextureSize,
    }),
  });
  reportEvent("gl_init", {
    status,
    renderer,
    ...(maxTextureSize !== undefined && {
      maxTextureSize: String(maxTextureSize),
    }),
    ...(statusMessage && { statusMessage }),
  });
}

/**
 * Show the full-screen WebGL gate (no GPU-accelerated context). The markup and
 * per-browser fix steps live in the <webgl-gate> Lit component, which is loaded
 * on demand — it's only ever needed in this failure case.
 */
export function showGLGate(status: WebGLGateStatus): void {
  const existing = document.querySelector<
    HTMLElement & { status: WebGLGateStatus }
  >("webgl-gate");
  if (existing) {
    if (existing.status === "limited" && status !== "limited") {
      existing.status = status;
    }
    return;
  }
  void import("../../components/WebGLGate").then(({ WebGLGate }) => {
    const mounted = document.querySelector<
      HTMLElement & { status: WebGLGateStatus }
    >("webgl-gate");
    if (mounted) {
      if (mounted.status === "limited" && status !== "limited") {
        mounted.status = status;
      }
      return;
    }
    const gate = new WebGLGate();
    gate.status = status;
    document.body.appendChild(gate);
  });
}
