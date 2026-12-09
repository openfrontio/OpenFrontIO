import { describe, expect, it } from "vitest";
import {
  asBigInt,
  asNumber,
  EventGroup,
  groupKey,
  isGroupOpen,
  joinGroup,
  openGroup,
  ROW_LIFE_TICKS,
  startGroup,
} from "../../src/client/hud/layers/EventGroup";

describe("EventGroup", () => {
  it("starts with its first event", () => {
    const group = startGroup("k", 10, { gold: 5 });
    expect(group).toEqual({
      key: "k",
      count: 1,
      bornAt: 10,
      joinedAt: 10,
      data: { gold: 5 },
    });
  });

  it("counts a join and restarts its life, keeping its birth", () => {
    const group = startGroup("k", 10, null);
    joinGroup(group, 50);
    expect(group.count).toBe(2);
    expect(group.bornAt).toBe(10);
    expect(group.joinedAt).toBe(50);
    expect(isGroupOpen(group, 50 + ROW_LIFE_TICKS - 1)).toBe(true);
  });

  it("takes an event 79 ticks after the last one, not 80", () => {
    expect(ROW_LIFE_TICKS).toBe(80);
    const group = startGroup("k", 0, null);
    expect(isGroupOpen(group, 79)).toBe(true);
    expect(isGroupOpen(group, 80)).toBe(false);
  });

  it("is not open from before its last event, as after a replay seeks back", () => {
    const group = startGroup("k", 100, null);
    joinGroup(group, 150);
    expect(isGroupOpen(group, 120)).toBe(false);
  });

  it("builds keys from their parts, apart for different parts", () => {
    expect(groupKey("events_display.unit_destroyed", 2, 1)).not.toBe(
      groupKey("events_display.trade_ship_captured", 2, 1),
    );
    expect(groupKey("a", 1, 2)).not.toBe(groupKey("a", 2, 1));
    expect(groupKey("a", 1, 2)).toBe(groupKey("a", 1, 2));
  });

  it("finds the row whose group is open for a key", () => {
    const rows: { group?: EventGroup }[] = [
      {},
      { group: startGroup("a", 0, null) },
      { group: startGroup("b", 0, null) },
      { group: startGroup("a", 50, null) },
    ];
    expect(openGroup(rows, "b", 10)).toBe(rows[2]);
    // The first "a" is past its life; the second is open.
    expect(openGroup(rows, "a", 100)).toBe(rows[3]);
    expect(openGroup(rows, "c", 10)).toBeUndefined();
    expect(openGroup(rows, "b", 80)).toBeUndefined();
  });

  it("reads an amount a replay gives as a number, null or a string", () => {
    expect(asBigInt(5n)).toBe(5n);
    expect(asBigInt(380_000)).toBe(380_000n);
    expect(asBigInt(12.7)).toBe(12n);
    expect(asBigInt("42")).toBe(42n);
    for (const odd of [null, undefined, NaN, Infinity, "abc", {}]) {
      expect(asBigInt(odd)).toBe(0n);
    }

    expect(asNumber(21_000)).toBe(21_000);
    expect(asNumber(7n)).toBe(7);
    expect(asNumber("3.5")).toBe(3.5);
    for (const odd of [null, undefined, NaN, Infinity, "abc", {}]) {
      expect(asNumber(odd)).toBe(0);
    }
  });
});
