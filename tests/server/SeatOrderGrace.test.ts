import { describe, expect, it } from "vitest";
import {
  SEAT_ORDER_GRACE_MS,
  SeatOrderGrace,
} from "../../src/server/SeatOrderGrace";

describe("SeatOrderGrace", () => {
  it("exports default 3_000ms grace period and allocates monotonically from 1", () => {
    expect(SEAT_ORDER_GRACE_MS).toBe(3_000);
    const grace = new SeatOrderGrace();
    expect([grace.allocate(), grace.allocate(), grace.allocate()]).toEqual([
      1, 2, 3,
    ]);
  });

  it("saveOnDisconnect anchors to prunedAt ?? now and skips voluntary, unseated, or already-expired clients", () => {
    const grace = new SeatOrderGrace(3_000);

    expect(
      grace.saveOnDisconnect(
        "normal",
        { seatOrder: 4, spectatorReason: null, clanTag: "AAA" },
        1_000,
      ),
    ).toBe(true);
    expect(grace.peek("normal", 1_000)).toEqual({
      seatOrder: 4,
      expiresAt: 4_000,
      spectatorReason: null,
      clanTag: "AAA",
    });

    // Anchored at prunedAt (2_000 + 3_000 = 5_000 > 3_500)
    expect(
      grace.saveOnDisconnect(
        "pruned-ok",
        {
          seatOrder: 5,
          spectatorReason: "clan_overflow",
          clanTag: "BBB",
          prunedAt: 2_000,
        },
        3_500,
      ),
    ).toBe(true);
    expect(grace.peek("pruned-ok", 3_500)?.expiresAt).toBe(5_000);

    // Expired at or before now, voluntary spectator, or seatOrder <= 0 are skipped
    expect(
      grace.saveOnDisconnect(
        "pruned-exact",
        { seatOrder: 6, spectatorReason: null, clanTag: null, prunedAt: 1_000 },
        4_000,
      ),
    ).toBe(false);
    expect(
      grace.saveOnDisconnect(
        "vol",
        { seatOrder: 7, spectatorReason: "voluntary", clanTag: "AAA" },
        1_000,
      ),
    ).toBe(false);
    expect(
      grace.saveOnDisconnect(
        "unseated",
        { seatOrder: 0, spectatorReason: null, clanTag: null },
        1_000,
      ),
    ).toBe(false);
    expect(grace.peek("pruned-exact", 1_000)).toBeUndefined();
    expect(grace.peek("vol", 1_000)).toBeUndefined();
    expect(grace.peek("unseated", 1_000)).toBeUndefined();
  });

  it("peek, consume, and prune enforce inclusive expiresAt >= now boundary and clear deletes only the target key", () => {
    const grace = new SeatOrderGrace(3_000);
    grace.saveOnDisconnect(
      "inclusive",
      { seatOrder: 2, spectatorReason: null, clanTag: "A" },
      1_000, // expiresAt: 4_000
    );
    grace.saveOnDisconnect(
      "expired",
      { seatOrder: 3, spectatorReason: null, clanTag: "B" },
      999, // expiresAt: 3_999
    );
    grace.saveOnDisconnect(
      "kicked",
      { seatOrder: 4, spectatorReason: null, clanTag: "C" },
      2_000, // expiresAt: 5_000
    );

    grace.clear("kicked");
    expect(grace.peek("kicked", 2_000)).toBeUndefined();

    // At now = 4_000: expired (3_999) is pruned, inclusive (4_000) remains
    expect(grace.peek("expired", 4_000)).toBeUndefined();
    expect(grace.peek("expired", 1_000)).toBeUndefined(); // truly deleted
    expect(grace.peek("inclusive", 4_000)?.seatOrder).toBe(2);

    // consume deletes and returns at exact boundary; second consume returns undefined
    expect(grace.consume("inclusive", 4_000)?.seatOrder).toBe(2);
    expect(grace.consume("inclusive", 4_000)).toBeUndefined();
  });

  it("hasExpiredSincePrune checks strictly > graceMs", () => {
    const grace = new SeatOrderGrace(3_000);
    expect(grace.hasExpiredSincePrune(undefined, 10_000)).toBe(false);
    expect(grace.hasExpiredSincePrune(5_000, 8_000)).toBe(false);
    expect(grace.hasExpiredSincePrune(5_000, 8_001)).toBe(true);
  });

  it("shouldRestoreOverflowSpectator peeks without consuming and respects started/spectator flags", () => {
    const grace = new SeatOrderGrace(3_000);
    grace.recordDisconnect(
      {
        persistentID: "p1",
        seatOrder: 2,
        spectatorReason: "clan_overflow",
        clanTag: "AAA",
      },
      1_000,
    );
    expect(grace.shouldRestoreOverflowSpectator("p1", false, true, 2_000)).toBe(
      false,
    );
    expect(grace.shouldRestoreOverflowSpectator("p1", true, false, 2_000)).toBe(
      false,
    );
    expect(
      grace.shouldRestoreOverflowSpectator("p1", false, false, 2_000),
    ).toBe(true);
    expect(grace.peek("p1", 2_000)?.seatOrder).toBe(2);
  });

  it("assignOnJoin restores matching pre-start seatOrder and allocates fresh on tag change, voluntary spectator, or started", () => {
    const grace = new SeatOrderGrace(3_000);
    const first = grace.allocate(); // 1
    grace.recordDisconnect(
      {
        persistentID: "p1",
        seatOrder: first,
        spectatorReason: null,
        clanTag: "AAA",
      },
      1_000,
    );

    const returning = {
      persistentID: "p1",
      clanTag: "AAA",
      spectator: false,
      seatOrder: 0,
    };
    expect(
      grace.assignOnJoin(returning, {
        hasStarted: false,
        restoredOverflowSpectator: false,
        now: 2_000,
      }),
    ).toBe(true);
    expect(returning.seatOrder).toBe(1);

    // Clan tag change invalidates saved seatOrder
    grace.recordDisconnect(
      {
        persistentID: "p1",
        seatOrder: 1,
        spectatorReason: null,
        clanTag: "AAA",
      },
      2_500,
    );
    const tagChanged = {
      persistentID: "p1",
      clanTag: "BBB",
      spectator: false,
      seatOrder: 0,
    };
    expect(
      grace.assignOnJoin(tagChanged, {
        hasStarted: false,
        restoredOverflowSpectator: false,
        now: 3_000,
      }),
    ).toBe(false);
    expect(tagChanged.seatOrder).toBe(2);

    // Voluntary spectator or started game does not reuse saved seatOrder
    grace.recordDisconnect(
      {
        persistentID: "p2",
        seatOrder: 2,
        spectatorReason: null,
        clanTag: "AAA",
      },
      3_000,
    );
    const vol = {
      persistentID: "p2",
      clanTag: "AAA",
      spectator: true,
      seatOrder: 0,
    };
    expect(
      grace.assignOnJoin(vol, {
        hasStarted: false,
        restoredOverflowSpectator: false,
        now: 3_500,
      }),
    ).toBe(false);
    expect(vol.seatOrder).toBe(3);
  });

  it("assignOnRejoin clears saved grace, bumps seatOrder on pre-start tag change or prune expiry, and clears prunedAt", () => {
    const grace = new SeatOrderGrace(3_000);
    grace.allocate(); // 1
    grace.recordDisconnect(
      { persistentID: "p1", seatOrder: 1, spectatorReason: null, clanTag: "A" },
      1_000,
    );

    const client = {
      persistentID: "p1",
      seatOrder: 1,
      prunedAt: 1_000 as number | undefined,
    };
    grace.assignOnRejoin(client, {
      hasStarted: false,
      clanTagChanged: false,
      now: 4_000,
    });
    expect(client.seatOrder).toBe(1);
    expect(client.prunedAt).toBeUndefined();
    expect(grace.peek("p1", 2_000)).toBeUndefined();

    // Past prune expiry -> bumps seatOrder
    client.prunedAt = 1_000;
    grace.assignOnRejoin(client, {
      hasStarted: false,
      clanTagChanged: false,
      now: 4_001,
    });
    expect(client.seatOrder).toBe(2);

    // Pre-start clanTag change -> bumps seatOrder; after start -> preserves seatOrder
    grace.assignOnRejoin(client, {
      hasStarted: false,
      clanTagChanged: true,
      now: 4_500,
    });
    expect(client.seatOrder).toBe(3);

    client.prunedAt = 1_000;
    grace.assignOnRejoin(client, {
      hasStarted: true,
      clanTagChanged: true,
      now: 9_000,
    });
    expect(client.seatOrder).toBe(3);
    expect(client.prunedAt).toBeUndefined();
  });
});
