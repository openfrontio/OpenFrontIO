import { describe, expect, it } from "vitest";
import { trackGpuMemory } from "../../../../src/client/render/gl/utils/GpuMemory";

// The real GLenum values the tracker branches on.
const GL = {
  TEXTURE_2D: 0x0de1,
  TEXTURE_2D_ARRAY: 0x8c1a,
  TEXTURE_3D: 0x806f,
  TEXTURE_CUBE_MAP_POSITIVE_X: 0x8515,
  TEXTURE_CUBE_MAP_NEGATIVE_Z: 0x851a,
  TEXTURE_BINDING_2D: 0x8069,
  TEXTURE_BINDING_2D_ARRAY: 0x8c1d,
  TEXTURE_BINDING_3D: 0x806a,
  TEXTURE_BINDING_CUBE_MAP: 0x8514,
  ARRAY_BUFFER: 0x8892,
  ELEMENT_ARRAY_BUFFER: 0x8893,
  UNIFORM_BUFFER: 0x8a11,
  PIXEL_PACK_BUFFER: 0x88eb,
  PIXEL_UNPACK_BUFFER: 0x88ec,
  ARRAY_BUFFER_BINDING: 0x8894,
  ELEMENT_ARRAY_BUFFER_BINDING: 0x8895,
  UNIFORM_BUFFER_BINDING: 0x8a28,
  PIXEL_PACK_BUFFER_BINDING: 0x88ed,
  PIXEL_UNPACK_BUFFER_BINDING: 0x88ef,
  RENDERBUFFER_BINDING: 0x8ca7,
  RGBA: 0x1908,
  RGBA8: 0x8058,
  RGBA32F: 0x8814,
  R8UI: 0x8232,
  UNSIGNED_BYTE: 0x1401,
  FLOAT: 0x1406,
};

// Just enough of a context: binding state the tracker reads back through
// getParameter, and allocation calls that do nothing.
function fakeGl() {
  const bound = new Map<number, object | null>();
  const gl = {
    ...GL,
    getParameter: (p: number) => bound.get(p) ?? null,
    bindTexture: (target: number, tex: object | null) =>
      bound.set(
        target === GL.TEXTURE_2D
          ? GL.TEXTURE_BINDING_2D
          : GL.TEXTURE_BINDING_2D_ARRAY,
        tex,
      ),
    bindBuffer: (_target: number, buf: object | null) =>
      bound.set(GL.ARRAY_BUFFER_BINDING, buf),
    texImage2D: () => {},
    texImage3D: () => {},
    texStorage2D: () => {},
    texStorage3D: () => {},
    deleteTexture: () => {},
    bufferData: () => {},
    deleteBuffer: () => {},
    renderbufferStorage: () => {},
    renderbufferStorageMultisample: () => {},
    deleteRenderbuffer: () => {},
  };
  return gl as unknown as WebGL2RenderingContext & typeof gl;
}

describe("trackGpuMemory", () => {
  it("counts texture levels by format and frees them on delete", () => {
    const gl = fakeGl();
    const memory = trackGpuMemory(gl);
    const tex = {};

    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      GL.RGBA32F,
      64,
      32,
      0,
      GL.RGBA,
      GL.FLOAT,
      null,
    );
    expect(memory.bytes).toBe(64 * 32 * 16);

    gl.deleteTexture(tex);
    expect(memory.bytes).toBe(0);
    expect(memory.peakBytes).toBe(64 * 32 * 16);
  });

  it("replaces a level's size when the level is re-specified", () => {
    const gl = fakeGl();
    const memory = trackGpuMemory(gl);
    gl.bindTexture(gl.TEXTURE_2D, {});

    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      GL.R8UI,
      32,
      100,
      0,
      0,
      GL.UNSIGNED_BYTE,
      null,
    );
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      GL.R8UI,
      32,
      200,
      0,
      0,
      GL.UNSIGNED_BYTE,
      null,
    );

    expect(memory.bytes).toBe(32 * 200);
  });

  it("sizes an image upload from its source and an unsized format from its type", () => {
    const gl = fakeGl();
    const memory = trackGpuMemory(gl);
    gl.bindTexture(gl.TEXTURE_2D, {});

    gl.texImage2D(gl.TEXTURE_2D, 0, GL.RGBA, GL.RGBA, GL.UNSIGNED_BYTE, {
      width: 10,
      height: 10,
      naturalWidth: 128,
      naturalHeight: 64,
    } as unknown as HTMLImageElement);

    expect(memory.bytes).toBe(128 * 64 * 4);
  });

  it("counts a texStorage mip chain and an array texture's layers", () => {
    const gl = fakeGl();
    const memory = trackGpuMemory(gl);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, {});

    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 2, GL.RGBA8, 128, 128, 4);

    expect(memory.bytes).toBe((128 * 128 + 64 * 64) * 4 * 4);
  });

  it("counts buffers by byte length", () => {
    const gl = fakeGl();
    const memory = trackGpuMemory(gl);
    const buf = {};
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);

    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(256), 0);
    gl.bufferData(gl.ARRAY_BUFFER, 4096, 0);
    expect(memory.bytes).toBe(4096);

    gl.deleteBuffer(buf);
    expect(memory.bytes).toBe(0);
  });

  it("wraps a context once and starts over on reset", () => {
    const gl = fakeGl();
    const memory = trackGpuMemory(gl);
    expect(trackGpuMemory(gl)).toBe(memory);

    gl.bindTexture(gl.TEXTURE_2D, {});
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      GL.RGBA8,
      4,
      4,
      0,
      GL.RGBA,
      GL.UNSIGNED_BYTE,
      null,
    );
    memory.reset();

    expect(memory.bytes).toBe(0);
    expect(memory.peakBytes).toBe(64);
  });
});
