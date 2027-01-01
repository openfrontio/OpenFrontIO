/**
 * SparklesStamps — the pictures of Sparkles, which FxBlastPass draws on the map.
 *
 * Streaks shoot out of the blast and open into stars. Each star flies on its
 * own, which is a lot to work out in a shader for every pixel, but little to do
 * here: a blast has only 32 poses. Its stamp is the picture of one pose, a byte
 * to a block: 0 for nothing, else 1 to 4 for the color.
 *
 * All stamps share one texture, which is kept from frame to frame. A blast has
 * its own place in it for as long as it lasts, and uploads a stamp only when
 * its pose changes.
 */

import { createTexture2D, GLContextLostError } from "../../utils/GlUtils";

/** Tiles in a block. The shader's PX is the same. */
const BLOCK = 2;
/** How many pictures a blast goes through. */
export const STAMP_POSES = 32;

/**
 * The room each stamp has, in blocks: the largest hydrogen bomb's 190, and an
 * empty one all round. The shader reads that where the blast's square ends in
 * the middle of a block.
 */
const ROOM = 192;
const COLUMNS = 8;
const ROWS = 8;
/** How many blasts can have a stamp at once. */
export const MAX_STAMPS = COLUMNS * ROWS;
export const STAMPS_WIDTH = COLUMNS * ROOM;
export const STAMPS_HEIGHT = ROWS * ROOM;

export interface StampLook {
  /** The same seed gives the same stars. */
  seed: number;
  /** How many streaks fly out. */
  amount: number;
  /** How far the points of the big stars reach, in blocks. */
  arm: number;
  /** Tiles. */
  radius: number;
  /** Without the sparks: only the streaks that open into a star. */
  isPlain?: boolean;
}

/** A streak and the star it opens into. Times are 0 to 1 through the blast. */
interface Star {
  /** Where it ends up, in blocks from the middle. */
  x: number;
  y: number;
  /** How far its points reach, in blocks. 0 for a spark of one block. */
  arm: number;
  /** When it sets off, has opened and is gone. */
  start: number;
  open: number;
  end: number;
  /** How far its path bends, in radians. */
  bend: number;
  /** The length of its streak, as a part of its way. */
  tail: number;
}

/** A blast's place in the texture. */
export interface SparklesStamp {
  /** The middle of its place, in texels. */
  readonly x: number;
  readonly y: number;
  /** Texels from there to the edge, the empty one included. */
  readonly half: number;
  readonly room: number;
  readonly stars: readonly Star[];
  /** The pose that is in the texture, or -1. */
  pose: number;
}

/** Blocks from the middle to the edge. */
const halfOf = (radius: number) => Math.floor(radius / BLOCK);

/** Numbers from 0 to 1, the same ones for the same seed on every computer. */
function makeRandom(seed: number): () => number {
  let state = seed | 0;
  const next = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  // The first number hardly differs between the small seeds blasts have.
  next();
  return next;
}

/** The size of each star in every eight: 2 is big, 1 medium and 0 a spark. */
const SIZES = [2, 1, 0, 1, 0, 1, 1, 0];

/** Works out a blast's stars. A larger amount adds some to the same ones. */
export function makeStars(look: StampLook): Star[] {
  const { seed, amount, arm, radius, isPlain } = look;
  const random = makeRandom(seed);
  const half = halfOf(radius);
  const arms = [0, Math.max(2, Math.round(0.45 * arm)), arm];
  const stars: Star[] = [];
  for (let i = 0; i < amount; i++) {
    const reach = arms[SIZES[i % SIZES.length]];
    let x = 0;
    let y = 0;
    // A few tries to find a place that isn't crowded.
    for (let tries = 0; tries < 6; tries++) {
      const angle = random() * Math.PI * 2;
      const distance =
        (half - 1 - reach) * (0.04 + 0.96 * Math.pow(random(), 0.86));
      x = distance * Math.cos(angle);
      y = distance * Math.sin(angle);
      const isCrowded = stars.some(
        (o) =>
          (x - o.x) ** 2 + (y - o.y) ** 2 < (0.75 * (o.arm + reach) + 1.8) ** 2,
      );
      if (!isCrowded) break;
    }
    const start = 0.025 + random() * 0.14;
    const open = start + 0.26 + 0.13 * random();
    const end = 0.64 + 0.35 * random();
    const bend = (random() - 0.5) * 0.08;
    const tail = 0.25 + 0.21 * random();
    stars.push({ x, y, arm: reach, start, open, end, bend, tail });
  }
  // Afterwards, so that the stars are where they would be with the sparks.
  return isPlain ? stars.filter((star) => star.arm > 0) : stars;
}

/**
 * Draws the stars at time t on a square picture of 2 * half blocks a side.
 * Where two overlap the brighter color, which has the lower number, is on top.
 */
function drawStars(
  stars: readonly Star[],
  t: number,
  half: number,
  out: Uint8Array,
): void {
  const side = 2 * half;
  out.fill(0, 0, side * side);
  const dot = (x: number, y: number, color: number) => {
    const at = (Math.floor(y) + half) * side + Math.floor(x) + half;
    if (out[at] === 0 || out[at] > color) out[at] = color;
  };
  for (const star of stars) {
    if (t < star.start || t >= star.end) continue;
    // How far along its way it is: fast at first.
    const way = 1 - (1 - (t - star.start) / (1 - star.start)) ** 2.35;
    const turned = star.bend * (1 - way);
    const cos = Math.cos(turned);
    const sin = Math.sin(turned);
    const x = (star.x * cos - star.y * sin) * way;
    const y = (star.y * cos + star.x * sin) * way;
    const opened = Math.min(1, (t - star.start) / (star.open - star.start));

    if (opened < 1) {
      const back = star.tail * (1 - opened ** 3) * Math.min(1, way * 2.35);
      const length = Math.ceil(back * Math.hypot(star.x, star.y));
      for (let i = 0; i < length; i++) {
        const color = i < length * 0.28 ? 2 : i < length * 0.7 ? 3 : 4;
        const behind = (back * i) / length;
        dot(x - star.x * behind, y - star.y * behind, color);
      }
    }

    // Its points come out in the last third of the opening, and fold in at the
    // end.
    const grown = Math.max(0, opened * 3 - 2);
    const left = Math.min(1, (star.end - t) / 0.21);
    const arm = Math.round(star.arm * Math.min(left, grown));
    dot(x, y, star.arm === 0 ? 2 : 1);
    for (let i = 1; i <= arm; i++) {
      const color = i === arm ? 3 : i <= arm * 0.45 ? 1 : 2;
      // A star with long points has a square middle.
      const wide = arm >= 4 && i === 1 ? 1 : 0;
      for (let j = -wide; j <= wide; j++) {
        dot(x + i, y + j, color);
        dot(x - i, y + j, color);
        dot(x + j, y + i, color);
        dot(x + j, y - i, color);
      }
    }
  }
}

export class SparklesStamps {
  /** The places nobody has. */
  private readonly free: number[] = [];
  /** Where a stamp is drawn before it is uploaded. */
  private readonly picture = new Uint8Array(ROOM * ROOM);

  private constructor(
    private gl: WebGL2RenderingContext,
    readonly texture: WebGLTexture,
  ) {
    this.clear();
  }

  /** Makes the texture, or throws when there is no memory for it. */
  static create(gl: WebGL2RenderingContext): SparklesStamps {
    if (gl.isContextLost()) throw new GLContextLostError("texture");
    while (gl.getError() !== gl.NO_ERROR); // errors from before
    gl.activeTexture(gl.TEXTURE0);
    const texture = createTexture2D(gl, {
      width: STAMPS_WIDTH,
      height: STAMPS_HEIGHT,
      internalFormat: gl.R8,
      format: gl.RED,
      type: gl.UNSIGNED_BYTE,
      data: null,
    });
    const error = gl.getError();
    if (error !== gl.NO_ERROR) {
      gl.deleteTexture(texture);
      throw new Error(`FxBlastPass: can't keep Sparkles' stamps (${error})`);
    }
    return new SparklesStamps(gl, texture);
  }

  /** Gives a blast a stamp, or returns undefined when there is no room. */
  add(look: StampLook): SparklesStamp | undefined {
    const half = halfOf(look.radius) + 1;
    if (2 * half > ROOM) return undefined;
    const room = this.free.pop();
    if (room === undefined) return undefined;
    return {
      x: (room % COLUMNS) * ROOM + half,
      y: Math.floor(room / COLUMNS) * ROOM + half,
      half,
      room,
      stars: makeStars(look),
      pose: -1,
    };
  }

  /** Lets another blast have this one's place. */
  remove(stamp: SparklesStamp): void {
    this.free.push(stamp.room);
  }

  /** Puts the pose for this age (0 to 1) in the texture, if it isn't yet. */
  update(stamp: SparklesStamp, age: number): void {
    const pose = Math.floor(age * STAMP_POSES);
    if (stamp.pose === pose) return;
    stamp.pose = pose;
    const { x, y, half, stars } = stamp;
    drawStars(stars, pose / STAMP_POSES, half, this.picture);
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      x - half,
      y - half,
      2 * half,
      2 * half,
      gl.RED,
      gl.UNSIGNED_BYTE,
      this.picture,
    );
  }

  /** Takes every stamp away. */
  clear(): void {
    this.free.length = 0;
    for (let room = MAX_STAMPS - 1; room >= 0; room--) this.free.push(room);
  }

  dispose(): void {
    this.gl.deleteTexture(this.texture);
  }
}
