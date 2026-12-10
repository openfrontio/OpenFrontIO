import {
  pickLaunchSilo,
  planLaunches,
  siloLastDeparture,
} from "@openfront/engine-lib/game/SiloLaunch";

// Tiles on a line: distance is the difference of the refs.
const line = { manhattanDist: (a: number, b: number) => Math.abs(a - b) };
const TARGET = 1000;

describe("siloLastDeparture", () => {
  test("is 0 for an empty queue", () => {
    expect(siloLastDeparture([])).toBe(0);
  });

  test("spaces launches reserved in the same tick a tick apart", () => {
    expect(siloLastDeparture([5, 5, 5])).toBe(8);
  });

  test("restarts from a later reservation", () => {
    expect(siloLastDeparture([1, 2, 50])).toBe(51);
  });
});

describe("pickLaunchSilo", () => {
  test("picks the nearest silo when none has launches queued", () => {
    const near = { tile: 900, lastDeparture: 0 };
    const far = { tile: 800, lastDeparture: 0 };
    expect(pickLaunchSilo(line, [far, near], TARGET, 10, 4)).toBe(near);
  });

  test("breaks ties by the lower tile, whatever the candidate order", () => {
    const a = { tile: 900, lastDeparture: 0 };
    const b = { tile: 1100, lastDeparture: 0 };
    expect(pickLaunchSilo(line, [a, b], TARGET, 10, 4)).toBe(a);
    expect(pickLaunchSilo(line, [b, a], TARGET, 10, 4)).toBe(a);
    // Equal scores from different waits: 3 ticks + 100 tiles against
    // 1 tick + 108 tiles.
    const queued = { tile: 1100, lastDeparture: 13 };
    const farther = { tile: 892, lastDeparture: 11 };
    expect(pickLaunchSilo(line, [queued, farther], TARGET, 10, 4)).toBe(
      farther,
    );
    expect(pickLaunchSilo(line, [farther, queued], TARGET, 10, 4)).toBe(
      farther,
    );
  });

  test("charges a queued silo nukeSpeed tiles per tick of waiting", () => {
    // near waits 3 ticks (12 tiles at speed 4); far is 10 tiles farther.
    const near = { tile: 900, lastDeparture: 13 };
    const far = { tile: 890, lastDeparture: 0 };
    expect(pickLaunchSilo(line, [near, far], TARGET, 10, 4)).toBe(far);
    // 2 ticks of waiting (8 tiles) is cheaper than 10 tiles of flight.
    near.lastDeparture = 12;
    expect(pickLaunchSilo(line, [near, far], TARGET, 10, 4)).toBe(near);
  });

  test("ignores departures that have already happened", () => {
    const near = { tile: 900, lastDeparture: 7 };
    const far = { tile: 899, lastDeparture: 0 };
    expect(pickLaunchSilo(line, [near, far], TARGET, 10, 4)).toBe(near);
  });

  test("returns null without candidates", () => {
    expect(pickLaunchSilo(line, [], TARGET, 10, 4)).toBeNull();
  });
});

describe("planLaunches", () => {
  test("alternates once the nearer silo's queue outweighs the extra flight", () => {
    const near = { tile: 900, lastDeparture: 0, tubes: 10 };
    // 2 ticks farther; on a higher tile, so ties go to near.
    const next = { tile: 1108, lastDeparture: 0, tubes: 10 };
    const plan = planLaunches(line, [near, next], TARGET, 10, 4);
    expect(plan.slice(0, 10)).toEqual([
      near,
      near,
      near,
      next,
      near,
      next,
      near,
      next,
      near,
      next,
    ]);
  });

  test("uses every free tube once and skips silos without one", () => {
    const a = { tile: 900, lastDeparture: 0, tubes: 2 };
    const b = { tile: 800, lastDeparture: 0, tubes: 1 };
    const empty = { tile: 999, lastDeparture: 0, tubes: 0 };
    const plan = planLaunches(line, [a, b, empty], TARGET, 10, 4);
    expect(plan).toEqual([a, a, b]);
    // The inputs are not consumed.
    expect(a.tubes).toBe(2);
  });
});
