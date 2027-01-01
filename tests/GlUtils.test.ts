import { describe, expect, it } from "vitest";
import {
  createProgram,
  GLContextLostError,
  ProgramBuild,
} from "../src/client/render/gl/utils/GlUtils";

const COMPILE_STATUS = 0x8b81;
const LINK_STATUS = 0x8b82;
const VERTEX_SHADER = 0x8b31;
const CONTEXT_LOST_WEBGL = 0x9242;
const UNMASKED_RENDERER = 0x9246;
const COMPLETION_STATUS_KHR = 0x91b1;

interface FakeGLOpts {
  /** Emulate a context that died: every query returns null (WebGL 1.0 §5.15.2). */
  contextLost?: boolean;
  compileOk?: boolean;
  linkOk?: boolean;
  shaderLog?: string | null;
  programLog?: string | null;
  /** Unmasked renderer string; undefined means the debug extension is hidden. */
  renderer?: string;
}

/**
 * Minimal WebGL2 stand-in. The important part is the lost-context behaviour:
 * a lost context does not throw or return false, it returns *null* from every
 * getXParameter / getXInfoLog call.
 */
function fakeGL(opts: FakeGLOpts = {}): WebGL2RenderingContext {
  const lost = opts.contextLost ?? false;
  const nullIfLost = <T>(v: T) => (lost ? null : v);
  return {
    COMPILE_STATUS,
    LINK_STATUS,
    VERTEX_SHADER,
    FRAGMENT_SHADER: 0x8b30,
    isContextLost: () => lost,
    getError: () => (lost ? CONTEXT_LOST_WEBGL : 0),
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    deleteShader: () => {},
    getShaderParameter: () => nullIfLost(opts.compileOk ?? true),
    getShaderInfoLog: () => nullIfLost(opts.shaderLog ?? ""),
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    deleteProgram: () => {},
    getProgramParameter: () => nullIfLost(opts.linkOk ?? true),
    getProgramInfoLog: () => nullIfLost(opts.programLog ?? ""),
    getExtension: (ext: string) =>
      ext === "WEBGL_debug_renderer_info" && opts.renderer !== undefined
        ? { UNMASKED_RENDERER_WEBGL: UNMASKED_RENDERER }
        : null,
    getParameter: (p: number) =>
      p === UNMASKED_RENDERER ? opts.renderer : null,
  } as unknown as WebGL2RenderingContext;
}

describe("createProgram", () => {
  it("returns the program when the shaders compile and link", () => {
    expect(createProgram(fakeGL(), "vert", "frag", "TestPass")).toBeTruthy();
  });

  it("reports a real link failure with the driver's info log", () => {
    const gl = fakeGL({ linkOk: false, programLog: "varying count exceeded" });
    expect(() => createProgram(gl, "vert", "frag", "TestPass")).toThrow(
      /Program link error \[TestPass, GPU: unknown\]:\nvarying count exceeded/,
    );
  });

  it("includes the GL error code when a real link failure has no info log", () => {
    // Drivers are allowed to link-fail with an empty log; without the error
    // code such a report carries no information at all.
    const gl = fakeGL({ linkOk: false, programLog: "" });
    expect(() => createProgram(gl, "vert", "frag", "TestPass")).toThrow(
      /Program link error \[TestPass, GPU: unknown\]: \(no info log, glGetError=0\)/,
    );
  });

  it("names the program and the GPU when a link fails with no info log", () => {
    // Mobile drivers link-fail with an empty log; the program name and the
    // renderer string are then the only way to tell which pass broke where.
    const gl = fakeGL({
      linkOk: false,
      programLog: "",
      renderer: "Adreno (TM) 610",
    });
    expect(() => createProgram(gl, "vert", "frag", "UnitPass")).toThrow(
      "Program link error [UnitPass, GPU: Adreno (TM) 610]: " +
        "(no info log, glGetError=0)",
    );
  });

  it("names which shader of the program failed to compile", () => {
    // It then doesn't link either, and says nothing about why.
    const gl = fakeGL({
      compileOk: false,
      linkOk: false,
      shaderLog: "",
      renderer: "Mali-G52",
    });
    expect(() => createProgram(gl, "vert", "frag", "UnitPass")).toThrow(
      "Shader compile error [UnitPass vertex, GPU: Mali-G52]: " +
        "(no info log, glGetError=0)",
    );
  });

  it("reports a lost context as a lost context, not a link error", () => {
    // Shaders compiled fine, then the GPU process died. LINK_STATUS reads null
    // (falsy) and getProgramInfoLog returns null, so the old code blamed the
    // shader and printed an empty log.
    const gl = fakeGL({ contextLost: true });
    let thrown: unknown;
    try {
      createProgram(gl, "vert", "frag", "TestPass");
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(GLContextLostError);
    expect((thrown as Error).message).not.toMatch(/link error/i);
    expect((thrown as Error).message).toMatch(/not a shader error/);
  });
});

describe("ProgramBuild", () => {
  /** A context that writes down each call that makes the page wait. */
  function slowGL({
    canTell = true,
    ...opts
  }: FakeGLOpts & { canTell?: boolean } = {}) {
    const gl = fakeGL(opts);
    const driver = { isDone: false, waits: 0, deleted: 0 };
    const wait =
      <T>(ask: (...args: never[]) => T) =>
      (...args: never[]) => {
        driver.waits++;
        return ask(...args);
      };
    const slow = {
      ...gl,
      getExtension: (name: string) =>
        canTell && name === "KHR_parallel_shader_compile"
          ? { COMPLETION_STATUS_KHR }
          : gl.getExtension(name),
      getProgramParameter: (program: WebGLProgram, asked: number) => {
        // A lost context says yes, so that nobody waits for it for ever.
        if (asked === COMPLETION_STATUS_KHR)
          return driver.isDone || gl.isContextLost();
        driver.waits++;
        return gl.getProgramParameter(program, asked);
      },
      getShaderParameter: wait(gl.getShaderParameter as never),
      getError: wait(gl.getError as never),
      deleteProgram: () => driver.deleted++,
    } as unknown as WebGL2RenderingContext;
    return { gl: slow, driver };
  }

  it("starts and says whether it is done without waiting", () => {
    const { gl, driver } = slowGL();
    const build = ProgramBuild.start(gl, "vert", "frag", "TestPass");
    expect(build.isDone()).toBe(false);
    driver.isDone = true;
    expect(build.isDone()).toBe(true);
    expect(driver.waits).toBe(0);
    expect(build.finish()).toBeTruthy();
  });

  it("is how createProgram builds, which asks only once how it went", () => {
    const { gl, driver } = slowGL();
    expect(createProgram(gl, "vert", "frag", "TestPass")).toBeTruthy();
    expect(driver.waits).toBe(1);
  });

  it("says that it can't tell in a browser without the extension", () => {
    const { gl, driver } = slowGL({ canTell: false });
    const build = ProgramBuild.start(gl, "vert", "frag", "TestPass");
    expect(build.isDone()).toBeUndefined();
    expect(driver.waits).toBe(0);
    expect(build.finish()).toBeTruthy();
  });

  it("reports a shader that failed, or else the link, as createProgram does", () => {
    const start = (opts: FakeGLOpts) => {
      const { gl, driver } = slowGL({ linkOk: false, ...opts });
      return {
        build: ProgramBuild.start(gl, "vert", "frag", "TestPass"),
        driver,
      };
    };
    const shader = start({ compileOk: false, shaderLog: "syntax error" });
    expect(() => shader.build.finish()).toThrow(
      /Shader compile error \[TestPass vertex, GPU: unknown\]:\nsyntax error/,
    );
    const link = start({ programLog: "varying count exceeded" });
    expect(() => link.build.finish()).toThrow(
      /Program link error \[TestPass, GPU: unknown\]:\nvarying count exceeded/,
    );
    expect([shader.driver.deleted, link.driver.deleted]).toEqual([1, 1]);
  });

  it("reports a lost context as a lost context", () => {
    const { gl } = slowGL();
    const build = ProgramBuild.start(gl, "vert", "frag", "TestPass");
    const lost = fakeGL({ contextLost: true });
    Object.assign(gl, slowGL({ contextLost: true }).gl);
    expect(build.isDone()).toBe(true);
    expect(() => build.finish()).toThrow(GLContextLostError);
    expect(() => ProgramBuild.start(lost, "vert", "frag", "TestPass")).toThrow(
      GLContextLostError,
    );
  });
});
