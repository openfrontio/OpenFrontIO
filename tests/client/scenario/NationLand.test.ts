import { describe, expect, it, vi } from "vitest";
import { nationLand } from "../../../src/client/scenario/editor/NationLand";
import {
  land,
  newScenarioDocument,
} from "../../../src/client/scenario/ScenarioDocument";

const W = 100;

/** All land, with each nation owning the tiles its test accepts. */
function map(...owns: ((x: number, y: number) => boolean)[]) {
  const doc = newScenarioDocument("Land", W, W);
  doc.terrain.fill(land(0));
  doc.nations = owns.map((_, i) => ({
    id: `NATION0${i}`,
    name: `N${i}`,
    flag: null,
    troops: 0,
    gold: 0,
    playable: false,
    team: null,
  }));
  for (let t = 0; t < W * W; t++) {
    const i = owns.findIndex((own) => own(t % W, Math.floor(t / W)));
    doc.owners[t] = i + 1;
  }
  return doc;
}

describe("nationLand", () => {
  it("counts each nation's tiles and its share of the land", () => {
    const doc = map(
      (x) => x < 25,
      () => false,
    );
    expect(nationLand(doc).map((n) => [n.tiles, n.share])).toEqual([
      [2500, 0.25],
      [0, 0],
    ]);
    expect(nationLand(doc)[1].centre).toBeNull();
    // Water isn't land anyone could have.
    doc.terrain.fill(0, 5000);
    expect(nationLand(doc)[0].share).toBeCloseTo(0.5);
  });

  it("is in the middle of a block of land", () => {
    const [{ centre }] = nationLand(
      map((x, y) => x >= 20 && x < 41 && y >= 50 && y < 71),
    );
    expect(centre).toEqual({ x: 30, y: 60, reach: 11 });
  });

  it("is on the nation's land, where the average of a horseshoe isn't", () => {
    const shoe = (x: number, y: number) =>
      x >= 10 && x < 90 && y >= 10 && y < 90 && !(x >= 30 && x < 70 && y >= 30);
    const doc = map(shoe);
    const { centre } = nationLand(doc)[0];
    expect(shoe(centre!.x, centre!.y)).toBe(true);
  });

  it("is on the widest part, not on an outlying island", () => {
    const { centre } = nationLand(
      map((x, y) => (x < 30 && y < 30) || (x > 95 && y > 95)),
    )[0];
    expect(centre!.x).toBeLessThan(30);
  });

  it("finds land too small for the samples to hit", () => {
    const doc = map((x, y) => x === 3 && y === 7);
    // One sample for every 25x25 tiles.
    expect(nationLand(doc, 16)[0].centre).toEqual({ x: 3, y: 7, reach: 0.5 });
  });

  it("finds each of many nations the samples miss, without a scan for each", () => {
    const doc = map(
      ...Array.from(
        { length: 90 },
        (_, i) => (x: number, y: number) => y === 99 && x === i,
      ),
    );
    const scan = vi.spyOn(doc.owners, "indexOf");
    const found = nationLand(doc, 16).map((n) => n.centre);
    expect(found).toEqual(
      Array.from({ length: 90 }, (_, i) => ({ x: i, y: 99, reach: 0.5 })),
    );
    expect(scan).not.toHaveBeenCalled();
  });

  it("keeps to its own land when it samples a large map", () => {
    const doc = map(
      (x) => x < 50,
      (x) => x >= 50,
    );
    const [a, b] = nationLand(doc, 100);
    expect(doc.owners[a.centre!.y * W + a.centre!.x]).toBe(1);
    expect(doc.owners[b.centre!.y * W + b.centre!.x]).toBe(2);
  });
});
