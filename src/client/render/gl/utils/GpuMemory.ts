/**
 * Estimated GPU memory held by one WebGL2 context: the bytes of every texture
 * level, renderbuffer and buffer it has specified and not deleted. It counts
 * what we asked for, not what the driver allocated (padding, mip chains the
 * driver adds, its own buffers), so read it as a floor.
 *
 * The context's allocation methods are wrapped in place, so every pass is
 * counted without having to report its own allocations.
 */
export interface GpuMemory {
  readonly bytes: number;
  readonly peakBytes: number;
  /** Forget everything: a lost context's objects are gone with it. */
  reset(): void;
}

const trackers = new WeakMap<WebGL2RenderingContext, GpuMemoryTracker>();

/** The context's tracker, wrapping its allocation methods on first call. */
export function trackGpuMemory(gl: WebGL2RenderingContext): GpuMemory {
  let tracker = trackers.get(gl);
  if (tracker === undefined) {
    tracker = new GpuMemoryTracker(gl);
    trackers.set(gl, tracker);
  }
  return tracker;
}

type Sized = { width?: number; height?: number; byteLength?: number };

class GpuMemoryTracker implements GpuMemory {
  bytes = 0;
  peakBytes = 0;
  // Per object, bytes per `${target}:${level}` image, so re-specifying a level
  // replaces its size rather than adding to it.
  private sizes = new WeakMap<object, Map<string, number>>();

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.wrap();
  }

  reset(): void {
    this.bytes = 0;
    this.sizes = new WeakMap();
  }

  private set(obj: object | null, key: string, bytes: number): void {
    if (obj === null) return;
    let images = this.sizes.get(obj);
    if (images === undefined) {
      images = new Map();
      this.sizes.set(obj, images);
    }
    this.bytes += bytes - (images.get(key) ?? 0);
    images.set(key, bytes);
    if (this.bytes > this.peakBytes) this.peakBytes = this.bytes;
  }

  private release(obj: object | null): void {
    if (obj === null) return;
    const images = this.sizes.get(obj);
    if (images === undefined) return;
    for (const bytes of images.values()) this.bytes -= bytes;
    this.sizes.delete(obj);
  }

  private boundTexture(target: number): object | null {
    const gl = this.gl;
    const binding =
      target === gl.TEXTURE_2D
        ? gl.TEXTURE_BINDING_2D
        : target === gl.TEXTURE_2D_ARRAY
          ? gl.TEXTURE_BINDING_2D_ARRAY
          : target === gl.TEXTURE_3D
            ? gl.TEXTURE_BINDING_3D
            : target >= gl.TEXTURE_CUBE_MAP_POSITIVE_X &&
                target <= gl.TEXTURE_CUBE_MAP_NEGATIVE_Z
              ? gl.TEXTURE_BINDING_CUBE_MAP
              : null;
    return binding === null
      ? null
      : (gl.getParameter(binding) as object | null);
  }

  private boundBuffer(target: number): object | null {
    const gl = this.gl;
    const binding =
      target === gl.ARRAY_BUFFER
        ? gl.ARRAY_BUFFER_BINDING
        : target === gl.ELEMENT_ARRAY_BUFFER
          ? gl.ELEMENT_ARRAY_BUFFER_BINDING
          : target === gl.UNIFORM_BUFFER
            ? gl.UNIFORM_BUFFER_BINDING
            : target === gl.PIXEL_PACK_BUFFER
              ? gl.PIXEL_PACK_BUFFER_BINDING
              : target === gl.PIXEL_UNPACK_BUFFER
                ? gl.PIXEL_UNPACK_BUFFER_BINDING
                : null;
    return binding === null
      ? null
      : (gl.getParameter(binding) as object | null);
  }

  private wrap(): void {
    const gl = this.gl;
    // Counting must never break rendering: any failure leaves the call itself
    // untouched and just goes uncounted.
    const after = <A extends unknown[]>(
      name: keyof WebGL2RenderingContext,
      count: (...args: A) => void,
    ): void => {
      const original = gl[name] as unknown as (...args: A) => unknown;
      if (typeof original !== "function") return;
      (gl as unknown as Record<string, unknown>)[name] = (...args: A) => {
        const result = original.apply(gl, args);
        try {
          count(...args);
        } catch {
          // Uncounted.
        }
        return result;
      };
    };

    after("texImage2D", (target: number, level: number, ...rest: unknown[]) => {
      const internalFormat = rest[0] as number;
      let width: number;
      let height: number;
      let type: number;
      if (rest.length >= 6) {
        // (internalformat, width, height, border, format, type, ...)
        width = rest[1] as number;
        height = rest[2] as number;
        type = rest[5] as number;
      } else {
        // (internalformat, format, type, source)
        const source = rest[3] as Sized & {
          naturalWidth?: number;
          naturalHeight?: number;
          videoWidth?: number;
          videoHeight?: number;
        };
        // An image's width/height are its layout size; natural* (and
        // video*) are the pixels uploaded, and read 0 on other sources.
        width = firstPositive(
          source?.naturalWidth,
          source?.videoWidth,
          source?.width,
        );
        height = firstPositive(
          source?.naturalHeight,
          source?.videoHeight,
          source?.height,
        );
        type = rest[2] as number;
      }
      this.set(
        this.boundTexture(target),
        `${target}:${level}`,
        width * height * bytesPerTexel(gl, internalFormat, type),
      );
    });

    after(
      "texImage3D",
      (
        target: number,
        level: number,
        internalFormat: number,
        width: number,
        height: number,
        depth: number,
        _border: number,
        _format: number,
        type: number,
      ) => {
        this.set(
          this.boundTexture(target),
          `${target}:${level}`,
          width * height * depth * bytesPerTexel(gl, internalFormat, type),
        );
      },
    );

    after(
      "texStorage2D",
      (
        target: number,
        levels: number,
        internalFormat: number,
        width: number,
        height: number,
      ) => {
        let bytes = 0;
        for (let l = 0; l < levels; l++) {
          bytes +=
            Math.max(1, width >> l) *
            Math.max(1, height >> l) *
            bytesPerTexel(gl, internalFormat);
        }
        this.set(this.boundTexture(target), `${target}:storage`, bytes);
      },
    );

    after(
      "texStorage3D",
      (
        target: number,
        levels: number,
        internalFormat: number,
        width: number,
        height: number,
        depth: number,
      ) => {
        let bytes = 0;
        for (let l = 0; l < levels; l++) {
          bytes +=
            Math.max(1, width >> l) *
            Math.max(1, height >> l) *
            depth *
            bytesPerTexel(gl, internalFormat);
        }
        this.set(this.boundTexture(target), `${target}:storage`, bytes);
      },
    );

    after("deleteTexture", (tex: WebGLTexture | null) => this.release(tex));

    after("bufferData", (target: number, sizeOrData: unknown) => {
      const bytes =
        typeof sizeOrData === "number"
          ? sizeOrData
          : ((sizeOrData as Sized | null)?.byteLength ?? 0);
      this.set(this.boundBuffer(target), "data", bytes);
    });

    after("deleteBuffer", (buf: WebGLBuffer | null) => this.release(buf));

    const renderbufferBytes = (
      internalFormat: number,
      width: number,
      height: number,
      samples = 1,
    ) => {
      this.set(
        gl.getParameter(gl.RENDERBUFFER_BINDING) as object | null,
        "storage",
        width *
          height *
          Math.max(1, samples) *
          bytesPerTexel(gl, internalFormat),
      );
    };
    after(
      "renderbufferStorage",
      (
        _target: number,
        internalFormat: number,
        width: number,
        height: number,
      ) => renderbufferBytes(internalFormat, width, height),
    );
    after(
      "renderbufferStorageMultisample",
      (
        _target: number,
        samples: number,
        internalFormat: number,
        width: number,
        height: number,
      ) => renderbufferBytes(internalFormat, width, height, samples),
    );
    after("deleteRenderbuffer", (rb: WebGLRenderbuffer | null) =>
      this.release(rb),
    );
  }
}

/**
 * Bytes per texel of an internal format. Unsized formats (RGBA, RGB, ...)
 * take their size from the component count and `type`. Anything unknown
 * counts as 4, the common case.
 */
export function bytesPerTexel(
  gl: WebGL2RenderingContext,
  internalFormat: number,
  type?: number,
): number {
  switch (internalFormat) {
    case gl.ALPHA:
    case gl.LUMINANCE:
      return typeBytes(gl, type);
    case gl.LUMINANCE_ALPHA:
      return 2 * typeBytes(gl, type);
    case gl.RGB:
      return 3 * typeBytes(gl, type);
    case gl.RGBA:
      return 4 * typeBytes(gl, type);
    case gl.R8:
    case gl.R8UI:
    case gl.R8I:
      return 1;
    case gl.RG8:
    case gl.RG8UI:
    case gl.RG8I:
    case gl.R16F:
    case gl.R16UI:
    case gl.R16I:
    case gl.DEPTH_COMPONENT16:
      return 2;
    case gl.RGB8:
      return 3;
    case gl.RGB16F:
      return 6;
    case gl.RG32F:
    case gl.RG32UI:
    case gl.RG32I:
    case gl.RGBA16F:
    case gl.RGBA16UI:
    case gl.RGBA16I:
    case gl.DEPTH32F_STENCIL8:
      return 8;
    case gl.RGB32F:
      return 12;
    case gl.RGBA32F:
    case gl.RGBA32UI:
    case gl.RGBA32I:
      return 16;
    default:
      return 4;
  }
}

function typeBytes(
  gl: WebGL2RenderingContext,
  type: number | undefined,
): number {
  switch (type) {
    case gl.FLOAT:
      return 4;
    case gl.HALF_FLOAT:
    case gl.UNSIGNED_SHORT:
      return 2;
    default:
      return 1;
  }
}

function firstPositive(...values: Array<number | undefined>): number {
  return values.find((v) => v !== undefined && v > 0) ?? 0;
}
