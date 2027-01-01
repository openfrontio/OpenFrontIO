/** Circuit drawn small: its end squares keep a dark edge all round. */

import { expect, it } from "vitest";
import { BLAST_STYLES } from "../../../../src/client/render/gl/passes/fx-pass/BlastStyles";
import { BLAST_SOURCES } from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import type { readBlast } from "./BlastFixtures";
import { drawBlast } from "./runBlastShader";

it.each([
  // Radius and art pixel in tiles, tracks on each side, and the art pixels from the
  // middle of a square to its edge.
  ["atom", 30, 1, 3, 2],
  ["atom", 30, 2, 3, 1],
  ["atom", 12, 0.8, 3, 1],
  ["hydro", 40, 1, 5, 1],
  ["hydro", 100, 4, 5, 1],
  ["mirvWarhead", 18, 1, 2, 1],
  ["mirvWarhead", 7.5, 0.5, 2, 1],
] as const)(
  "on %s, %f tiles with art pixels of %f",
  (bomb, radius, pixelSize, tracks, edge) => {
    const side = (2 * radius) / pixelSize;
    for (const seed of [1, 14, 23, 50, 97]) {
      const blast = {
        ...{ kind: BLAST_STYLES.circuit.kind, age: 0.55, seed, plain: 0 },
        ...{ radius, solidRadius: radius, solidPace: 1, pixelSize },
        ...{ lite: +(bomb === "mirvWarhead"), big: +(bomb === "hydro") },
        knobs: [3, 1.5, 1],
      } as ReturnType<typeof readBlast>;
      const picture = drawBlast(
        BLAST_SOURCES[BLAST_STYLES.circuit.group],
        blast,
        side,
      );
      let squares = 0;
      picture.forEach((color, i) => {
        const x = i % side;
        const y = Math.floor(i / side);
        const out = Math.max(
          Math.abs(x + 0.5 - side / 2),
          Math.abs(y + 0.5 - side / 2),
        );
        // By now the tracks have lost their bright tips: only the middle of the
        // squares, and of the chip, is this bright.
        if (color !== 0 || out < side * 0.2) return;
        squares++;
        for (let dy = -edge; dy <= edge; dy++)
          for (let dx = -edge; dx <= edge; dx++)
            if (Math.max(Math.abs(dx), Math.abs(dy)) === edge)
              expect(picture[(y + dy) * side + x + dx], `look ${seed}`).toBe(3);
      });
      expect(squares, `look ${seed}`).toBe(4 * tracks);
    }
  },
);
