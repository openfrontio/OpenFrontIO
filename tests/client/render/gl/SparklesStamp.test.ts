/**
 * The stamps of Sparkles: what is on them, and where they are kept. How
 * FxBlastPass uses them is in FxBlastPass.test.ts.
 */

import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import {
  type EffectSetting,
  effectStyle,
  perBomb,
} from "@openfront/shared/EffectSettings";
import { describe, expect, it } from "vitest";
import {
  makeStars,
  MAX_STAMPS,
  SparklesStamps,
  STAMP_POSES,
  STAMPS_HEIGHT,
  STAMPS_WIDTH,
  type StampLook,
} from "../../../../src/client/render/gl/passes/fx-pass/SparklesStamp";
import { fakeBlastGl } from "./BlastFixtures";

const ATOM: StampLook = { seed: 5, amount: 72, arm: 5, radius: 105 };

function makeStamps() {
  const { gl, state } = fakeBlastGl();
  const stamps = SparklesStamps.create(gl);
  return {
    stamps,
    state,
    add: (look: Partial<StampLook> = {}) => stamps.add({ ...ATOM, ...look }),
    /** Every pose of a look, as uploaded. */
    poses(look: Partial<StampLook> = {}) {
      const stamp = stamps.add({ ...ATOM, ...look })!;
      state.pictures.length = 0;
      for (let pose = 0; pose < STAMP_POSES; pose++)
        stamps.update(stamp, (pose + 0.5) / STAMP_POSES);
      stamps.remove(stamp);
      return state.pictures.splice(0);
    },
  };
}
type Picture = ReturnType<typeof fakeBlastGl>["state"]["pictures"][number];

/** The blocks that are filled in, counted from the middle, and their color. */
function blocksOf({ width, data }: Picture) {
  const blocks: { x: number; y: number; color: number }[] = [];
  data.forEach((color, i) => {
    if (color === 0) return;
    const x = (i % width) - width / 2;
    blocks.push({ x, y: Math.floor(i / width) - width / 2, color });
  });
  return blocks;
}

const LOOKS = (["atom", "hydro"] as const).flatMap(
  (bomb: NukeExplosionType) => {
    const { settings } = effectStyle("nukeExplosion", "sparklesStars")!;
    const read = (key: string, at: "min" | "default" | "max") =>
      perBomb<number>(
        settings.find((s: EffectSetting) => s.key === key)![at],
        bomb,
      );
    return (["min", "default", "max"] as const).map((at) => ({
      name: `${bomb}, ${at}`,
      amount: read("density", at),
      arm: read("starArm", at),
      radius: read("size", at) / 2,
    }));
  },
);

describe("a stamp", () => {
  it("is the same for the same seed, and differs for another", () => {
    const [a, b] = [makeStamps(), makeStamps()];
    expect(a.poses()).toEqual(b.poses());
    expect(a.poses({ seed: 6 })).not.toEqual(b.poses());
  });

  it("has the same stars without the sparks, when it is plain", () => {
    const all = makeStars(ATOM);
    const plain = makeStars({ ...ATOM, isPlain: true });
    expect(plain).toEqual(all.filter((star) => star.arm > 0));
    expect(plain.length).toBeLessThan(all.length);
    expect(plain.length).toBeGreaterThan(all.length / 2);
  });

  it("does not send its first star the same way for every place", () => {
    // The seeds blasts have: 1 to 97. The generator's first number hardly
    // differs between them.
    const angles = Array.from({ length: 97 }, (_, i) => {
      const [{ x, y }] = makeStars({ ...ATOM, seed: i + 1 });
      return Math.atan2(y, x);
    });
    const quarters = new Set(angles.map((a) => Math.floor((a * 2) / Math.PI)));
    expect(quarters.size).toBe(4);
  });

  it("keeps the earlier launches when there are more", () => {
    const few = makeStars({ ...ATOM, amount: 24 });
    const many = makeStars({ ...ATOM, amount: 112 });
    expect(few).toHaveLength(24);
    expect(many).toHaveLength(112);
    expect(many.slice(0, 24)).toEqual(few);
  });

  it("has one big star, four smaller ones and three sparks in every eight", () => {
    const arms = makeStars(ATOM).map((star) => star.arm);
    for (let i = 0; i < arms.length; i += 8)
      expect(arms.slice(i, i + 8).sort()).toEqual([0, 0, 0, 2, 2, 2, 2, 5]);
  });

  it.each(LOOKS)("stays inside its radius: $name", ({ name: _, ...look }) => {
    const h = makeStamps();
    const corner = (at: number) => Math.max(at + 1, -at); // the furthest
    let furthest = 0;
    for (let seed = 1; seed <= 97; seed += 6)
      for (const picture of h.poses({ ...look, seed }))
        for (const { x, y } of blocksOf(picture))
          furthest = Math.max(furthest, Math.hypot(corner(x), corner(y)));
    expect(furthest * 2).toBeLessThanOrEqual(look.radius);
    // And it does use the room it has.
    expect(furthest * 2).toBeGreaterThan(look.radius * 0.8);
  });

  it("has only the four colors, and an empty edge", () => {
    const pictures = makeStamps().poses();
    const colors = new Set(pictures.flatMap((p) => [...p.data]));
    expect([...colors].sort()).toEqual([0, 1, 2, 3, 4]);
    for (const picture of pictures)
      for (const { x, y } of blocksOf(picture))
        expect(Math.max(x + 1, y + 1, -x, -y)).toBeLessThan(picture.width / 2);
  });

  it("starts empty and has all but gone at the end", () => {
    const pictures = makeStamps().poses();
    const counts = pictures.map((p) => blocksOf(p).length);
    expect(counts[0]).toBe(0);
    expect(counts[STAMP_POSES - 1]).toBeLessThan(10);
    expect(Math.min(...counts.slice(3, 25))).toBeGreaterThan(40);
  });
});

describe("where stamps are kept", () => {
  /** An upload's place in the texture: left, top, right, bottom. */
  const square = ({ x, y, width, height }: Picture) => [
    x,
    y,
    x + width,
    y + height,
  ];

  it("gives every live blast a place of its own, big enough for the largest", () => {
    const h = makeStamps();
    const radius = Math.max(...LOOKS.map((look) => look.radius));
    const added = Array.from({ length: MAX_STAMPS }, () => h.add({ radius })!);
    for (const stamp of added) h.stamps.update(stamp, 0.5);
    const squares = h.state.pictures.map(square);
    expect(squares).toHaveLength(MAX_STAMPS);
    for (const [i, a] of squares.entries()) {
      expect(a[2] - a[0]).toBeGreaterThanOrEqual(radius);
      expect(Math.min(...a)).toBeGreaterThanOrEqual(0);
      expect(a[2]).toBeLessThanOrEqual(STAMPS_WIDTH);
      expect(a[3]).toBeLessThanOrEqual(STAMPS_HEIGHT);
      // The shader finds it by its middle.
      expect([(a[0] + a[2]) / 2, (a[1] + a[3]) / 2]).toEqual([
        added[i].x,
        added[i].y,
      ]);
      for (const b of squares.slice(0, i))
        expect(
          a[0] >= b[2] || b[0] >= a[2] || a[1] >= b[3] || b[1] >= a[3],
        ).toBe(true);
    }
  });

  it("takes no more than fit, and none that is too big", () => {
    const h = makeStamps();
    expect(h.add({ radius: 5000 })).toBeUndefined();
    const added = Array.from({ length: MAX_STAMPS }, () => h.add()!);
    expect(added).not.toContain(undefined);
    expect(h.add()).toBeUndefined();
    h.stamps.remove(added[7]);
    expect(h.add()).toMatchObject({ x: added[7].x, y: added[7].y });
    expect(h.add()).toBeUndefined();
    h.stamps.clear();
    for (let i = 0; i < MAX_STAMPS; i++) expect(h.add()).toBeDefined();
  });

  it("uploads a stamp once for each pose", () => {
    const h = makeStamps();
    const stamp = h.add()!;
    const uploads = (age: number) => {
      h.state.pictures.length = 0;
      h.stamps.update(stamp, age);
      return h.state.pictures.length;
    };
    expect(uploads(0)).toBe(1);
    expect(uploads(0)).toBe(0);
    expect(uploads(0.99 / STAMP_POSES)).toBe(0);
    expect(uploads(1 / STAMP_POSES)).toBe(1);
    expect(uploads(1.5 / STAMP_POSES)).toBe(0);
  });

  it("makes one texture and frees it", () => {
    const h = makeStamps();
    expect(h.state.live.size).toBe(1);
    h.stamps.dispose();
    expect(h.state.live.size).toBe(0);
  });

  it("throws when there is no memory for the texture, and leaves none", () => {
    const { gl, state } = fakeBlastGl();
    state.isFull = true;
    expect(() => SparklesStamps.create(gl)).toThrow(/stamps/);
    expect(state.live.size).toBe(0);
    // An error somebody else left behind says nothing about the texture.
    state.isFull = false;
    state.errors.push(gl.INVALID_OPERATION);
    expect(() => SparklesStamps.create(gl)).not.toThrow();
  });
});
