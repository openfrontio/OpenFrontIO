import { describe, expect, it } from "vitest";
import { PreviewAnimationTicker } from "../src/client/render/preview/PreviewAnimationTicker";
import { UT_ATOM_BOMB } from "../src/client/render/types/UnitType";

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
});
