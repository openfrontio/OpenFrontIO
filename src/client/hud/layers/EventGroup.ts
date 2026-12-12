// Grouping for the events feed: several events of one kind that come close
// together share one row that keeps count, instead of a row each.

/** How long a row lives, in ticks: from its last event, for a group. */
export const ROW_LIFE_TICKS = 80;

export interface EventGroup<T = unknown> {
  /**
   * What the events of one row share: the message key, what tells its rows
   * apart (a sender, a bomb type) and the player whose feed it is, as the
   * replay viewer can follow another player.
   */
  key: string;
  /** Events in the group, the first one included. */
  count: number;
  /** The tick the first event came. */
  bornAt: number;
  /** The tick the last event joined: the row lives a row's life from it. */
  joinedAt: number;
  /** What the events add up to: sums, names, units. */
  data: T;
}

/** A group key from its parts. */
export function groupKey(...parts: readonly (string | number)[]): string {
  return parts.join("|");
}

/**
 * Whether an event at `now` joins the group: one came less than a row's
 * life ago. A group from later in the game, after the replay viewer seeked
 * back before its last event, is not open.
 */
export function isGroupOpen(group: EventGroup, now: number): boolean {
  const age = now - group.joinedAt;
  return age >= 0 && age < ROW_LIFE_TICKS;
}

/** Starts a group with its first event. */
export function startGroup<T>(
  key: string,
  now: number,
  data: T,
): EventGroup<T> {
  return { key, count: 1, bornAt: now, joinedAt: now, data };
}

/** Adds an event to a group, which restarts its row's life. */
export function joinGroup(group: EventGroup, now: number): void {
  group.count++;
  group.joinedAt = now;
}

/** The row whose group is open for `key`, if any. */
export function openGroup<R extends { group?: EventGroup }>(
  rows: readonly R[],
  key: string,
  now: number,
): R | undefined {
  return rows.find(
    (row) => row.group?.key === key && isGroupOpen(row.group, now),
  );
}

// A replay stores the game's updates as JSON, where a bigint comes back as a
// number, and an infinite or missing number as null. A group sums what the
// live game and the replay both send, so it reads them through these.

/** A whole amount as a bigint, from a bigint, a number or a numeric string; 0n otherwise. */
export function asBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    return Number.isFinite(value) ? BigInt(Math.trunc(value)) : 0n;
  }
  if (typeof value === "string") {
    try {
      return BigInt(value.trim().split(".")[0] || "0");
    } catch {
      return 0n;
    }
  }
  return 0n;
}

/** An amount as a finite number, from a number, a bigint or a numeric string; 0 otherwise. */
export function asNumber(value: unknown): number {
  const number =
    typeof value === "number" || typeof value === "bigint"
      ? Number(value)
      : typeof value === "string"
        ? Number(value)
        : NaN;
  return Number.isFinite(number) ? number : 0;
}
