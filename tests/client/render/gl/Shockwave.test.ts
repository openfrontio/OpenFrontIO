/** How far the ring of the new Shockwave has spread at each moment. */

import { describe, expect, it } from "vitest";
import {
  RING_STEPS as STEPS,
  ringSpread,
} from "../../../../src/client/render/gl/passes/fx-pass/BlastLimits";
import { BLAST_STYLES } from "../../../../src/client/render/gl/passes/fx-pass/BlastStyles";
import { BLAST_SOURCES } from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import type { readBlast } from "./BlastFixtures";
import { drawBlast } from "./runBlastShader";

/** In tiles, to the outer edge. Its art pixels are 2 wide. */
function reach(
  bomb: "atom" | "hydro" | "mirvWarhead",
  radius: number,
  step: number,
) {
  const damage = { atom: 30, hydro: 100, mirvWarhead: 18 }[bomb];
  const blast = {
    ...{ kind: BLAST_STYLES.shockwaveRing.kind, seed: 23, plain: 1 },
    ...{ age: (step + 0.5) / STEPS, radius, solidRadius: damage },
    solidPace: ringSpread(step, radius, damage, bomb === "hydro"),
    ...{ pixelSize: 1, lite: +(bomb === "mirvWarhead") },
    ...{ big: +(bomb === "hydro"), knobs: [4, 1, 0] },
  } as ReturnType<typeof readBlast>;
  const side = 2 * Math.ceil(radius / 4);
  const picture = drawBlast(BLAST_SOURCES.base, blast, side);
  let most = 0;
  picture.forEach((color, i) => {
    const x = (2 * (i % side) + 1) / side - 1;
    const y = (2 * Math.floor(i / side) + 1) / side - 1;
    if (color >= 0) most = Math.max(most, Math.hypot(x, y) * radius);
  });
  return most;
}
/** Where it was before a hydrogen bomb's had its own pace, for any bomb. */
const plain = (radius: number, step: number) =>
  Math.min(radius * (1 - (1 - step / STEPS) ** 1.7) * 0.97 + 3, radius - 3);

describe("Shockwave's ring", () => {
  it("keeps its pace on an atom bomb and a warhead", () => {
    for (const step of [2, 8, 13, 18])
      for (const [bomb, radius] of [
        ["atom", 105],
        ["mirvWarhead", 32],
      ] as const)
        expect(
          Math.abs(reach(bomb, radius, step) - plain(radius, step)),
        ).toBeLessThan(6);
  });

  it("stays near a hydrogen bomb's damage area for the first half", () => {
    for (const step of [4, 8, 13]) {
      // As if the item was only 1.25 times as wide as that.
      expect(
        Math.abs(reach("hydro", 240, step) - plain(125, step)),
      ).toBeLessThan(6);
      expect(reach("hydro", 240, step)).toBeLessThan(100);
    }
  });

  it("then goes as far as it always did", () => {
    const later = [13, 15, 17, 19, 21].map((step) => reach("hydro", 240, step));
    expect([...later].sort((a, b) => a - b)).toEqual(later);
    // Few pieces are left of it by now.
    expect(reach("hydro", 240, 24)).toBeGreaterThan(220);
  });

  it("stands still at its edge where it is a calmer one", () => {
    const calm = (step: number) => {
      const blast = {
        ...{ kind: BLAST_STYLES.shockwaveRing.kind, seed: 23, plain: 1 },
        ...{ age: (step + 0.5) / STEPS, radius: 30, solidRadius: 30 },
        solidPace: ringSpread(step, 105, 30, false),
        ...{ pixelSize: 1, lite: 0, big: 0, knobs: [4, 1, 1] },
      } as ReturnType<typeof readBlast>;
      return drawBlast(BLAST_SOURCES.base, blast, 30);
    };
    const shown = (step: number) => calm(step).filter((c) => c >= 0).length;
    // Its width shrinks a little, but its outer edge stays where it is.
    const edge = (step: number) => calm(step).map((c) => c === 0);
    for (const step of [6, 9, 13, 16]) expect(edge(step)).toEqual(edge(5));
    expect(shown(16)).toBeGreaterThan(100);
    expect(shown(25)).toBeLessThan(shown(16) / 4);
  });

  it("keeps its pace on a hydrogen bomb no wider than that", () => {
    for (const step of [4, 13, 18])
      expect(
        Math.abs(reach("hydro", 120, step) - plain(120, step)),
      ).toBeLessThan(6);
  });
});
