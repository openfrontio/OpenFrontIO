/**
 * The Store's explosion swatches with one of the newer styles, whose settings
 * may be missing or wrong. jsdom has no element.animate, so it is recorded.
 */

import type { NukeExplosionAttributes } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../src/client/components/EffectPreview";
import type {
  ShockwaveSwatch,
  SparklesSwatch,
} from "../../src/client/components/EffectPreview";

const bad: NukeExplosionAttributes = {
  type: "boil",
  nukeType: "atom",
  colors: ["#ff0000", "#00ff00"],
  size: "wide",
  speed: null,
  transitionSpeed: NaN,
};

describe("explosion swatches with bad settings", () => {
  const animate = vi.fn(
    (_frames: Keyframe[], _timing: { duration: number }) => ({
      cancel: () => {},
    }),
  );

  beforeEach(() => {
    animate.mockClear();
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      value: animate,
    });
  });
  afterEach(() => {
    document.body.replaceChildren();
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  });

  async function show(
    tag: "shockwave-swatch" | "sparkles-swatch",
    explosion = bad,
  ) {
    const el = document.createElement(tag) as ShockwaveSwatch | SparklesSwatch;
    el.explosion = explosion;
    document.body.appendChild(el);
    await el.updateComplete;
    expect(animate).toHaveBeenCalled();
    for (const [, timing] of animate.mock.calls) {
      expect(timing.duration).toBeGreaterThan(0);
    }
    return el;
  }

  it("draws the ring at a real size and pace", async () => {
    const el = await show("shockwave-swatch");
    const ring = el.querySelector<HTMLElement>("[data-ring]")!;
    expect(parseFloat(ring.style.borderWidth)).toBeGreaterThan(0);
  });

  it.each([
    "shockwaveRing",
    "pixelsSlam",
    "pixelsSplit",
    "pixelsSurge",
  ] as const)(
    "draws %s as thick as an old style with the same settings",
    async (type) => {
      const width = async (explosion: NukeExplosionAttributes) => {
        const el = await show("shockwave-swatch", explosion);
        return el.querySelector<HTMLElement>("[data-ring]")!.style.borderWidth;
      };
      const item = {
        nukeType: "atom" as const,
        colors: ["#ff0000"],
        size: 60,
        speed: 60,
        thickness: 12,
        transitionSpeed: 0,
        density: 100,
      };
      const old = await width({ ...item, type: "embers" });
      expect(old).toBe("20px");
      expect(await width({ ...item, type })).toBe(old);
      expect(
        parseFloat(await width({ ...item, type, thickness: "wide" })),
      ).toBeCloseTo(6.67);
    },
  );

  describe("the number of dots", () => {
    const dots = async (
      type: "sparkles" | "sparklesStars",
      nukeType: "atom" | "hydro",
      density: unknown,
    ) => {
      const el = await show("sparkles-swatch", {
        type,
        nukeType,
        colors: ["#ff0000"],
        size: 210,
        speed: 140,
        thickness: 4,
        transitionSpeed: 0,
        density,
      } as NukeExplosionAttributes);
      return el.querySelectorAll("[data-dot]").length;
    };

    it("is the amount of the old Sparkles, within reason", async () => {
      expect(await dots("sparkles", "atom", 25)).toBe(25);
      expect(await dots("sparkles", "atom", 1)).toBe(4);
      expect(await dots("sparkles", "atom", 300)).toBe(40);
    });

    it("follows the new Sparkles over its whole range", async () => {
      const type = "sparklesStars";
      expect(await dots(type, "atom", 1)).toBe(8);
      expect(await dots(type, "atom", 24)).toBe(8);
      expect(await dots(type, "atom", 72)).toBe(24);
      expect(await dots(type, "atom", 112)).toBe(37);
      expect(await dots(type, "hydro", 120)).toBe(40);
      expect(await dots(type, "hydro", 136)).toBe(40);
    });
  });

  it("draws the usual number of dots for an amount that isn't a number", async () => {
    const stars: NukeExplosionAttributes = {
      ...bad,
      type: "sparklesStars",
      density: "lots",
    };
    for (const item of [stars, { ...stars, density: undefined }]) {
      const el = await show("sparkles-swatch", item);
      expect(el.querySelectorAll("[data-dot]")).toHaveLength(24);
    }
  });

  it("draws the dots at a real size and pace", async () => {
    const el = await show("sparkles-swatch");
    const dots = [...el.querySelectorAll<HTMLElement>("[data-dot]")];
    expect(dots.length).toBeGreaterThan(0);
    for (const dot of dots) {
      expect(parseFloat(dot.style.width)).toBeGreaterThan(0);
      expect(parseFloat(dot.style.height)).toBeGreaterThan(0);
    }
  });
});
