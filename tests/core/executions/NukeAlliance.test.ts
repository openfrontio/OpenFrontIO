import type { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  classifyNukeAllianceWarning,
  wouldNukeBreakAlliance,
} from "@openfront/engine-lib/execution/NukeAlliance";
import { describe, expect, test } from "vitest";
import { setup } from "../../util/Setup";

const magnitude = { inner: 5, outer: 8 };
const threshold = 10;

describe("NukeAlliance on a real game", () => {
  // The client warning (classifyNukeAllianceWarning) and the engine guard
  // (wouldNukeBreakAlliance) are separate code. A "traitor" warning must
  // appear exactly when the engine would block an allowBetrayal=false launch.
  test("client warning agrees with the engine's betrayal check", async () => {
    const g = await setup("big_plains", {}, [
      new PlayerInfo("loyal", PlayerType.Human, "c1", "loyal_id"),
      new PlayerInfo("traitor", PlayerType.Human, "c2", "traitor_id"),
    ]);
    const loyal = g.player("loyal_id");
    const traitor = g.player("traitor_id");
    const fill = (
      p: typeof loyal,
      x0: number,
      y0: number,
      w: number,
      h: number,
    ) => {
      for (let x = x0; x < x0 + w; x++)
        for (let y = y0; y < y0 + h; y++) p.conquer(g.ref(x, y));
    };
    fill(loyal, 20, 20, 10, 10);
    fill(traitor, 60, 20, 10, 10);
    // "both": traitor tiles come first in the scan, so the loyal ally must
    // still win after the no-mark break is already recorded.
    fill(traitor, 35, 60, 6, 10);
    fill(loyal, 41, 60, 6, 10);
    loyal.conquer(g.ref(80, 80));
    loyal.buildUnit(UnitType.City, g.ref(80, 80), {}); // 1 tile + a structure
    fill(loyal, 10, 90, 5, 2); // 10 inner tiles: exactly the threshold

    const loyalIds = new Set([loyal.smallID()]);
    const noMarkIds = new Set([traitor.smallID()]);
    const cases: [string, TileRef, string][] = [
      ["empty land", g.ref(5, 60), "none"],
      ["loyal ally land", g.ref(25, 25), "traitor"],
      ["traitor ally land", g.ref(65, 25), "breaksAlliance"],
      ["both, loyal wins", g.ref(41, 65), "traitor"],
      ["loyal structure only", g.ref(80, 80), "traitor"],
      ["at threshold, not over", g.ref(12, 90), "none"],
    ];
    for (const [label, targetTile, expected] of cases) {
      const check = { game: g, targetTile, magnitude, threshold };
      const warning = classifyNukeAllianceWarning({
        ...check,
        traitorAllySmallIds: loyalIds,
        noMarkAllySmallIds: noMarkIds,
      });
      const engineBlocks = wouldNukeBreakAlliance({
        ...check,
        allySmallIds: loyalIds,
      });
      const breaksNoMark = wouldNukeBreakAlliance({
        ...check,
        allySmallIds: noMarkIds,
      });
      expect(warning, label).toBe(expected);
      expect(warning === "traitor", `${label}: agrees with engine`).toBe(
        engineBlocks,
      );
      expect(warning === "breaksAlliance", `${label}: no-mark`).toBe(
        !engineBlocks && breaksNoMark,
      );
    }
  });

  test("forEachTileInCircle matches circleSearch and stops on false", async () => {
    const g = await setup("big_plains");
    const r = 7;
    for (const [x, y] of [
      [50, 50],
      [0, 0],
      [g.width() - 1, 40],
      [3, g.height() - 2],
    ]) {
      const center = g.ref(x, y);
      const expected = new Map<TileRef, number>();
      g.circleSearch(center, r, (t, d2) => {
        expected.set(t, d2);
        return true;
      });
      const seen = new Map<TileRef, number>();
      g.forEachTileInCircle(center, r, (t, d2) => void seen.set(t, d2));
      expect(seen, `(${x}, ${y})`).toEqual(expected);
    }

    let calls = 0;
    g.forEachTileInCircle(g.ref(50, 50), r, () => ++calls < 3);
    expect(calls).toBe(3);
  });
});
