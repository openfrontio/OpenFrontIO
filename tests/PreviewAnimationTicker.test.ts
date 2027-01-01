import { describe, expect, it } from "vitest";
import {
  MIRV_WARHEAD_TARGETS,
  type PreviewAnimationConfig,
  PreviewAnimationTicker,
} from "../src/client/render/preview/PreviewAnimationTicker";
import {
  UT_ATOM_BOMB,
  UT_HYDROGEN_BOMB,
  UT_MIRV,
} from "../src/client/render/types/UnitType";

describe("PreviewAnimationTicker", () => {
  it("lets a long blast play out in full before the nuke flies again", () => {
    // A 15s blast is the FX limit. The flight takes 3.4s, then a 0.5s pause.
    const ticker = new PreviewAnimationTicker(
      {
        mode: "NUKE_EXPLOSION",
        cosmeticUnitType: UT_ATOM_BOMB,
        explosionDurationSec: 15,
      },
      0,
    );
    expect(ticker.sample(0).isNewCycle).toBe(true);
    // 12.5s after impact the blast is still playing: no restart yet.
    expect(ticker.sample((3.4 + 12.5) * 1000).isNewCycle).toBe(false);
    // Once it has played and paused, the next nuke flies.
    expect(ticker.sample((3.4 + 15 + 0.5 + 0.1) * 1000).isNewCycle).toBe(true);
  });

  /** For each of the first two loops, when it starts and its bombs land, in ms. */
  function loops(config: PreviewAnimationConfig) {
    const ticker = new PreviewAnimationTicker(config, 0);
    const found: { start: number; hits: { ms: number; x: number }[] }[] = [];
    for (let ms = 0; ms < 20_000; ms += 10) {
      const { isNewCycle, detonationEvents } = ticker.sample(ms);
      if (isNewCycle) found.push({ start: ms, hits: [] });
      const { start, hits } = found[found.length - 1];
      for (const { x } of detonationEvents) hits.push({ ms: ms - start, x });
    }
    return found.slice(0, 2);
  }
  const atom = {
    mode: "NUKE_EXPLOSION",
    cosmeticUnitType: UT_ATOM_BOMB,
  } as const;
  const mirv = { mode: "MIRV_CLUSTER", cosmeticUnitType: UT_MIRV } as const;

  // Shorter than the time that a blast gets on Normal.
  const explosionDurationSec = 0.85;
  const expectNear = (ms: number, expected: number) =>
    expect(Math.abs(ms - expected)).toBeLessThanOrEqual(20);

  it.each([
    ["an atom bomb", atom, 1],
    ["a hydrogen bomb", { ...atom, cosmeticUnitType: UT_HYDROGEN_BOMB }, 1],
    ["five missiles", { ...atom, salvoMode: true }, 5],
  ])("starts every loop at the impact of %s", (_, flight, bombs) => {
    const config = { ...flight, explosionDurationSec };
    const [first, second] = loops({ ...config, startsAtImpact: true });
    for (const { hits } of [first, second]) {
      expect(hits).toHaveLength(bombs);
      expectNear(hits[0].ms, 300);
    }
    // The next starts 0.6 s after the last blast is over.
    expectNear(second.start, first.hits[bombs - 1].ms + 850 + 600);

    // The whole flight gives the blast 2.5 s at least, and a pause of 0.5 s.
    const [whole, next] = loops(config);
    expectNear(whole.hits[0].ms, 3400);
    expectNear(next.start, whole.hits[bombs - 1].ms + 3000);
  });

  it("starts a MIRV at the impact of the warhead that Close looks at", () => {
    const found = loops({
      ...mirv,
      explosionDurationSec,
      startsAtImpact: true,
    });
    for (const { hits } of found) {
      // None of the others landed in the part that was cut.
      expect(hits).toHaveLength(MIRV_WARHEAD_TARGETS.length);
      const seen = hits.find((h) => h.x === MIRV_WARHEAD_TARGETS[0].x)!;
      expectNear(seen.ms, 300);
    }
    const last = Math.max(...found[0].hits.map((h) => h.ms));
    expectNear(found[1].start, last + 850 + 600);
  });
});
