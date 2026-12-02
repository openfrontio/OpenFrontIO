import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { sortByColumn } from "@openfront/engine/execution/Util";

// Large inputs take a counting sort; it must order exactly like the stable comparison sort
describe("sortByColumn", () => {
  it.each([10, 1023, 1024, 5000])(
    "orders %i tiles like a stable sort by column",
    (n) => {
      const rand = new PseudoRandom(n);
      const w = 300;
      const tiles: number[] = [];
      for (let i = 0; i < n; i++) {
        // Few columns, so most tiles tie with others
        tiles.push(rand.nextInt(0, 500) * w + rand.nextInt(100, 140));
      }
      const expected = [...tiles].sort((a, b) => (a % w) - (b % w));
      expect(sortByColumn(tiles, w)).toEqual(expected);
    },
  );
});
