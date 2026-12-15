import type { SpectatorReason } from "./Client";

export const SEAT_ORDER_GRACE_MS = 3_000;

export interface SavedSeatOrder {
  seatOrder: number;
  expiresAt: number;
  spectatorReason: SpectatorReason;
  clanTag: string | null;
}

/**
 * Tracks monotonic lobby seat-assignment order and the short pre-start grace
 * window that preserves a disconnected player's seat order and clan-overflow
 * status across brief refreshes or socket drops.
 */
export class SeatOrderGrace {
  private nextSeatOrder = 1;
  private readonly disconnectSeatOrder = new Map<string, SavedSeatOrder>();

  constructor(private readonly graceMs: number = SEAT_ORDER_GRACE_MS) {}

  /** Allocates the next monotonic seat order starting from 1. */
  allocate(): number {
    return this.nextSeatOrder++;
  }

  /** Removes all saved entries that have expired strictly before `now`. */
  prune(now: number): void {
    for (const [key, entry] of this.disconnectSeatOrder) {
      if (entry.expiresAt < now) {
        this.disconnectSeatOrder.delete(key);
      }
    }
  }

  /**
   * Prunes expired entries and returns the unexpired entry for `key` without
   * consuming it, or `undefined` if absent or expired.
   */
  peek(key: string, now: number): SavedSeatOrder | undefined {
    this.prune(now);
    return this.disconnectSeatOrder.get(key);
  }

  /**
   * Deletes and returns the saved entry for `key` if it exists and is still
   * unexpired at `now`; otherwise returns `undefined`.
   */
  consume(key: string, now: number): SavedSeatOrder | undefined {
    const entry = this.disconnectSeatOrder.get(key);
    if (entry === undefined) {
      return undefined;
    }
    this.disconnectSeatOrder.delete(key);
    return entry.expiresAt >= now ? entry : undefined;
  }

  /**
   * Saves seat order on pre-start disconnect unless the client was a voluntary
   * spectator, had no assigned seat (`seatOrder <= 0`), or already exceeded
   * the grace window anchored at `prunedAt ?? now`.
   */
  saveOnDisconnect(
    key: string,
    info: {
      seatOrder: number;
      spectatorReason: SpectatorReason;
      clanTag: string | null;
      prunedAt?: number;
    },
    now: number,
  ): boolean {
    const expiresAt = (info.prunedAt ?? now) + this.graceMs;
    if (
      expiresAt <= now ||
      info.spectatorReason === "voluntary" ||
      info.seatOrder <= 0
    ) {
      return false;
    }
    this.disconnectSeatOrder.set(key, {
      seatOrder: info.seatOrder,
      expiresAt,
      spectatorReason: info.spectatorReason,
      clanTag: info.clanTag,
    });
    return true;
  }

  /** Removes any saved entry for `key` (e.g., on kick or direct rejoin). */
  clear(key: string): void {
    this.disconnectSeatOrder.delete(key);
  }

  /**
   * Returns true when a stale-client prune timestamp has strictly exceeded the
   * grace window at `now`.
   */
  hasExpiredSincePrune(prunedAt: number | undefined, now: number): boolean {
    return prunedAt !== undefined && now - prunedAt > this.graceMs;
  }

  /**
   * Peeks without consuming: returns true when a non-spectator reconnecting
   * before `stage === "started"` should be re-admitted as a `"clan_overflow"`
   * spectator so a full lobby does not reject them.
   */
  shouldRestoreOverflowSpectator(
    key: string,
    isSpectator: boolean,
    started: boolean,
    now: number,
  ): boolean {
    const saved = this.peek(key, now);
    return (
      !isSpectator &&
      !started &&
      saved !== undefined &&
      saved.spectatorReason === "clan_overflow"
    );
  }

  /**
   * Consumes any saved grace entry on accepted join and assigns `client.seatOrder`.
   * Returns true if the saved seat order was restored (meaning the client is not
   * treated as a newcomer for clan-overflow demotion).
   */
  assignOnJoin(
    client: {
      persistentID: string;
      clanTag: string | null;
      spectator: boolean;
      seatOrder: number;
    },
    opts: {
      hasStarted: boolean;
      restoredOverflowSpectator: boolean;
      now: number;
    },
  ): boolean {
    const consumed = this.consume(client.persistentID, opts.now);
    const usedSaved =
      !opts.hasStarted &&
      consumed !== undefined &&
      consumed.clanTag === client.clanTag &&
      (!client.spectator || opts.restoredOverflowSpectator);
    client.seatOrder = usedSaved ? consumed.seatOrder : this.allocate();
    return usedSaved;
  }

  /**
   * Clears any saved entry on rejoin, bumps `client.seatOrder` if a pre-start
   * clan-tag change or post-prune expiry occurred, and resets `client.prunedAt`.
   */
  assignOnRejoin(
    client: {
      persistentID: string;
      seatOrder: number;
      prunedAt?: number;
    },
    opts: {
      hasStarted: boolean;
      clanTagChanged: boolean;
      now: number;
    },
  ): void {
    this.clear(client.persistentID);
    if (
      !opts.hasStarted &&
      (opts.clanTagChanged ||
        this.hasExpiredSincePrune(client.prunedAt, opts.now))
    ) {
      client.seatOrder = this.allocate();
    }
    client.prunedAt = undefined;
  }

  /** Prunes expired entries and records a pre-start disconnect when eligible. */
  recordDisconnect(
    client: {
      persistentID: string;
      seatOrder: number;
      spectatorReason: SpectatorReason;
      clanTag: string | null;
      prunedAt?: number;
    },
    now: number,
  ): boolean {
    this.prune(now);
    return this.saveOnDisconnect(client.persistentID, client, now);
  }
}
