import {
  GameMode,
  HumansVsNations,
} from "@openfront/engine-api/game/GameTypes";
import type {
  GameConfig,
  TeamCountConfig,
} from "@openfront/engine-api/Schemas";
import {
  isValidTeamPin,
  namedTeamSize,
  packPinsAndClans,
  resolveTeamBounds,
} from "@openfront/engine-lib/game/TeamAssignment";
import type { SpectatorReason } from "./Client";

/** Generic lobby seat entry used by pure clan-overflow reconciliation. */
export interface SeatEntry<T> {
  item: T;
  seatOrder: number;
  clanTag: string | null;
  teamIndex: number | undefined;
  canJoinPool: boolean;
  spectator: boolean;
  spectatorReason: SpectatorReason;
}

/**
 * Returns true when clan-overflow seating rules apply to the game config. Never
 * for a matchmade game (ranked or casual): the matcher pinned its teams.
 */
export function clanOverflowApplies(
  gameConfig: Pick<
    GameConfig,
    "gameMode" | "playerTeams" | "disableClanTags"
  > & { rankedType?: GameConfig["rankedType"] },
  { matchmade = false }: { matchmade?: boolean } = {},
): boolean {
  return (
    !matchmade &&
    gameConfig.gameMode === GameMode.Team &&
    gameConfig.playerTeams !== undefined &&
    gameConfig.playerTeams !== HumansVsNations &&
    gameConfig.rankedType === undefined &&
    gameConfig.disableClanTags !== true
  );
}

/** Counts non-spectator entries currently occupying a seat. */
export function countSeated<T>(entries: readonly SeatEntry<T>[]): number {
  let count = 0;
  for (const e of entries) {
    if (!e.spectator) count++;
  }
  return count;
}

/**
 * Returns the items of seated (non-spectator) entries that would be kicked due
 * to clan overflow for fixed `(numTeams, maxTeamSize)` bounds.
 */
export function findClanOverflowKicks<T>(
  entries: readonly SeatEntry<T>[],
  numTeams: number,
  maxTeamSize: number,
): Set<T> {
  if (numTeams <= 0) return new Set();
  const playing: SeatEntry<T>[] = [];
  let hasUnpinnedClan = false;
  for (const e of entries) {
    if (e.spectator) continue;
    playing.push(e);
    if (e.clanTag && !isValidTeamPin(e.teamIndex, numTeams)) {
      hasUnpinnedClan = true;
    }
  }
  if (!hasUnpinnedClan) return new Set();
  const { kicked } = packPinsAndClans(playing, numTeams, maxTeamSize);
  return new Set(kicked);
}

function findKicksForEntries<T>(
  entries: readonly SeatEntry<T>[],
  playerTeams: TeamCountConfig,
  nationCountFor: (humans: number) => number,
): Set<T> {
  const playingCount = countSeated(entries);
  if (playingCount === 0) return new Set();
  const bounds = resolveTeamBounds(
    playerTeams,
    playingCount + nationCountFor(playingCount),
  );
  if (bounds === null) return new Set();
  return findClanOverflowKicks(entries, bounds.numTeams, bounds.maxTeamSize);
}

function insertBySeatOrder<T>(
  entries: readonly SeatEntry<T>[],
  target: SeatEntry<T>,
  opts?: {
    seatedOnly?: boolean;
    spectator?: boolean;
    spectatorReason?: SpectatorReason;
  },
): SeatEntry<T>[] {
  const result: SeatEntry<T>[] = [];
  const targetCopy: SeatEntry<T> = {
    ...target,
    ...(opts?.spectator !== undefined ? { spectator: opts.spectator } : {}),
    ...(opts?.spectatorReason !== undefined
      ? { spectatorReason: opts.spectatorReason }
      : {}),
  };
  let inserted = false;
  for (const e of entries) {
    if (opts?.seatedOnly && e.spectator) continue;
    if (e.item === target.item) continue;
    if (!inserted && e.seatOrder > target.seatOrder) {
      result.push(targetCopy);
      inserted = true;
    }
    result.push({ ...e });
  }
  if (!inserted) {
    result.push(targetCopy);
  }
  return result;
}

/**
 * Demotes overflowing clan members in-place to `"clan_overflow"` spectators
 * until no clan overflows. When `newcomer` is provided and unpinned, tries
 * demoting `newcomer` first so existing seated players are not displaced.
 */
export function demoteClanOverflow<T>(
  entries: SeatEntry<T>[],
  playerTeams: TeamCountConfig,
  nationCountFor: (humans: number) => number,
  newcomer?: T,
): void {
  let kicked = findKicksForEntries(entries, playerTeams, nationCountFor);
  if (kicked.size > 0 && newcomer !== undefined) {
    const playingCount = countSeated(entries);
    const numTeams =
      resolveTeamBounds(
        playerTeams,
        playingCount + nationCountFor(playingCount),
      )?.numTeams ?? 0;
    const newcomerEntry = entries.find(
      (e) =>
        e.item === newcomer &&
        !e.spectator &&
        Boolean(e.clanTag) &&
        !isValidTeamPin(e.teamIndex, numTeams),
    );
    if (newcomerEntry !== undefined) {
      const prevReason = newcomerEntry.spectatorReason;
      newcomerEntry.spectator = true;
      newcomerEntry.spectatorReason = "clan_overflow";
      if (
        findKicksForEntries(entries, playerTeams, nationCountFor).size === 0
      ) {
        return;
      }
      newcomerEntry.spectator = false;
      newcomerEntry.spectatorReason = prevReason;
    }
  }
  while (kicked.size > 0) {
    for (const entry of entries) {
      if (!entry.spectator && kicked.has(entry.item)) {
        entry.spectator = true;
        entry.spectatorReason = "clan_overflow";
      }
    }
    kicked = findKicksForEntries(entries, playerTeams, nationCountFor);
  }
}

/**
 * Pure prestart check: returns true if inserting `newcomerEntry` into a cloned
 * copy of `entries` (in `seatOrder` order) results in `newcomerEntry` being
 * demoted as `"clan_overflow"`. Does not mutate `entries` or `newcomerEntry`.
 */
export function wouldNewcomerOverflow<T>(
  entries: readonly SeatEntry<T>[],
  playerTeams: TeamCountConfig,
  nationCountFor: (humans: number) => number,
  newcomerEntry: SeatEntry<T>,
): boolean {
  if (newcomerEntry.spectator || !newcomerEntry.clanTag) {
    return false;
  }
  const cloned = insertBySeatOrder(entries, newcomerEntry);
  const inserted = cloned.find((e) => e.item === newcomerEntry.item);
  if (inserted === undefined) return false;
  demoteClanOverflow(cloned, playerTeams, nationCountFor, inserted.item);
  return inserted.spectator && inserted.spectatorReason === "clan_overflow";
}

/**
 * Drops one candidate from `seatedCandidates` (re-marking it `spectator = true`)
 * to resolve `kicks`. Prefers the latest candidate in `kicks`, falling back to
 * the latest candidate sharing a `clanTag` with a kicked item in `entries`, and
 * finally to the last candidate.
 */
export function dropOneBatchCandidate<T>(
  seatedCandidates: SeatEntry<T>[],
  kicks: ReadonlySet<T>,
  entries: readonly SeatEntry<T>[] = seatedCandidates,
): void {
  if (seatedCandidates.length === 0) return;
  let dropIdx = -1;
  for (let i = seatedCandidates.length - 1; i >= 0; i--) {
    if (kicks.has(seatedCandidates[i].item)) {
      dropIdx = i;
      break;
    }
  }
  if (dropIdx === -1) {
    const kickedTags = new Set<string>();
    for (const e of entries) {
      if (kicks.has(e.item) && e.clanTag) {
        kickedTags.add(e.clanTag);
      }
    }
    if (kickedTags.size > 0) {
      for (let i = seatedCandidates.length - 1; i >= 0; i--) {
        const tag = seatedCandidates[i].clanTag;
        if (tag && kickedTags.has(tag)) {
          dropIdx = i;
          break;
        }
      }
    }
  }
  if (dropIdx === -1) {
    dropIdx = seatedCandidates.length - 1;
  }
  const [dropped] = seatedCandidates.splice(dropIdx, 1);
  dropped.spectator = true;
}

/**
 * Promotes eligible `"clan_overflow"` spectators in two passes:
 * 1. A bounded batch pass to cross multi-team capacity thresholds (e.g.
 *    jumping across non-monotonic boundaries like Quads N=9).
 * 2. A greedy fixed-point pass via `tryPromoteClanOverflow`.
 */
export function promoteClanOverflowBatch<T>(
  entries: SeatEntry<T>[],
  playerTeams: TeamCountConfig,
  maxPlayers: number | undefined,
  nationCountFor: (humans: number) => number,
): void {
  const seatedCount = countSeated(entries);
  const availableSlots =
    maxPlayers !== undefined ? maxPlayers - seatedCount : Infinity;
  if (availableSlots <= 0) return;

  const namedSize = namedTeamSize(playerTeams);
  let perClanCap: number | undefined;
  if (namedSize !== undefined) {
    perClanCap = namedSize;
  } else if (maxPlayers !== undefined) {
    perClanCap = resolveTeamBounds(
      playerTeams,
      maxPlayers + nationCountFor(maxPlayers),
    )?.maxTeamSize;
  }

  let eligibleOverflowCount = 0;
  for (const e of entries) {
    if (e.spectator && e.spectatorReason === "clan_overflow" && e.canJoinPool) {
      eligibleOverflowCount++;
    }
  }
  const potentialPlayers =
    seatedCount + Math.min(availableSlots, eligibleOverflowCount);
  const numTeams =
    resolveTeamBounds(
      playerTeams,
      potentialPlayers + nationCountFor(potentialPlayers),
    )?.numTeams ?? 0;

  const seatedClanCounts = new Map<string, number>();
  if (perClanCap !== undefined) {
    for (const e of entries) {
      if (!e.spectator && !isValidTeamPin(e.teamIndex, numTeams) && e.clanTag) {
        seatedClanCounts.set(
          e.clanTag,
          (seatedClanCounts.get(e.clanTag) ?? 0) + 1,
        );
      }
    }
  }

  const admittedPerClan = new Map<string, number>();
  const seatedCandidates: SeatEntry<T>[] = [];
  for (const e of entries) {
    if (seatedCandidates.length >= availableSlots) break;
    if (
      !e.spectator ||
      e.spectatorReason !== "clan_overflow" ||
      !e.canJoinPool
    ) {
      continue;
    }
    if (
      perClanCap !== undefined &&
      !isValidTeamPin(e.teamIndex, numTeams) &&
      e.clanTag
    ) {
      const cap = Math.max(
        0,
        perClanCap - (seatedClanCounts.get(e.clanTag) ?? 0),
      );
      const admitted = admittedPerClan.get(e.clanTag) ?? 0;
      if (admitted >= cap) continue;
      admittedPerClan.set(e.clanTag, admitted + 1);
    }
    seatedCandidates.push(e);
  }

  if (seatedCandidates.length >= 2) {
    for (const e of seatedCandidates) e.spectator = false;
    while (seatedCandidates.length > 0) {
      const kicks = findKicksForEntries(entries, playerTeams, nationCountFor);
      if (kicks.size === 0) break;
      dropOneBatchCandidate(seatedCandidates, kicks, entries);
    }
    for (const e of seatedCandidates) e.spectatorReason = null;
  }

  while (
    tryPromoteClanOverflow(entries, playerTeams, maxPlayers, nationCountFor)
  ) {
    // Re-scan from earliest clan_overflow spectator until fixed point.
  }
}

/**
 * Attempts to promote the earliest eligible `"clan_overflow"` spectator in
 * `entries`. Returns true if one candidate was promoted.
 */
export function tryPromoteClanOverflow<T>(
  entries: SeatEntry<T>[],
  playerTeams: TeamCountConfig | undefined,
  maxPlayers: number | undefined,
  nationCountFor: (humans: number) => number,
): boolean {
  const seatedCount = countSeated(entries);
  if (maxPlayers !== undefined && seatedCount >= maxPlayers) {
    return false;
  }
  const nextPlaying = seatedCount + 1;
  const numTeams =
    playerTeams !== undefined
      ? (resolveTeamBounds(
          playerTeams,
          nextPlaying + nationCountFor(nextPlaying),
        )?.numTeams ?? 0)
      : 0;
  const failedTags = new Set<string>();
  for (const candidate of entries) {
    if (
      !candidate.spectator ||
      candidate.spectatorReason !== "clan_overflow" ||
      !candidate.canJoinPool
    ) {
      continue;
    }
    if (playerTeams === undefined) {
      candidate.spectator = false;
      candidate.spectatorReason = null;
      return true;
    }
    const unpinned = !isValidTeamPin(candidate.teamIndex, numTeams);
    if (
      unpinned &&
      candidate.clanTag !== null &&
      failedTags.has(candidate.clanTag)
    ) {
      continue;
    }
    candidate.spectator = false;
    if (findKicksForEntries(entries, playerTeams, nationCountFor).size === 0) {
      candidate.spectatorReason = null;
      return true;
    }
    candidate.spectator = true;
    if (unpinned && candidate.clanTag !== null) {
      failedTags.add(candidate.clanTag);
    }
  }
  return false;
}

export interface ReconcileResult<T> {
  changed: boolean;
  demoted: T[];
}

function runReconcilePasses<T>(
  entries: SeatEntry<T>[],
  opts: {
    playerTeams: TeamCountConfig | undefined;
    maxPlayers: number | undefined;
    nationCountFor: (humans: number) => number;
    demoteOnly?: boolean;
    newcomer?: T;
  },
): void {
  const {
    playerTeams,
    maxPlayers,
    nationCountFor,
    demoteOnly = false,
    newcomer,
  } = opts;
  if (playerTeams !== undefined) {
    demoteClanOverflow(entries, playerTeams, nationCountFor, newcomer);
    if (demoteOnly) return;
    promoteClanOverflowBatch(entries, playerTeams, maxPlayers, nationCountFor);
    return;
  }
  if (demoteOnly) return;
  while (
    tryPromoteClanOverflow(entries, undefined, maxPlayers, nationCountFor)
  ) {
    // Re-scan from earliest clan_overflow spectator until fixed point.
  }
}

/**
 * Runs a full clan-overflow reconciliation pass (demote overflowing clans,
 * then promote eligible `"clan_overflow"` spectators unless `demoteOnly`),
 * returning whether lobby state/blocked status may have changed and which
 * items were newly demoted to spectator.
 */
export function reconcileClanOverflow<T>(
  entries: SeatEntry<T>[],
  opts: {
    playerTeams: TeamCountConfig | undefined;
    maxPlayers: number | undefined;
    nationCountFor: (humans: number) => number;
    demoteOnly?: boolean;
    newcomer?: T;
  },
): ReconcileResult<T> {
  const initialSpectator = entries.map((e) => e.spectator);
  const hadOverflowBefore = entries.some(
    (e) => e.spectator && e.spectatorReason === "clan_overflow",
  );
  runReconcilePasses(entries, opts);

  let spectatorDiff = false;
  let hadOverflowAfter = false;
  const demoted: T[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.spectator !== initialSpectator[i]) {
      spectatorDiff = true;
      if (e.spectator) demoted.push(e.item);
    }
    if (e.spectator && e.spectatorReason === "clan_overflow") {
      hadOverflowAfter = true;
    }
  }
  return {
    changed: spectatorDiff || hadOverflowBefore || hadOverflowAfter,
    demoted,
  };
}

/**
 * Simulates `reconcileClanOverflow` on a cloned copy of `entries` for a given
 * `maxPlayers` cap and returns the resulting seated count without mutating input.
 */
export function projectedSeatedCount<T>(
  entries: readonly SeatEntry<T>[],
  opts: {
    playerTeams: TeamCountConfig | undefined;
    maxPlayers: number | undefined;
    nationCountFor: (humans: number) => number;
  },
): number {
  if (opts.maxPlayers === undefined) {
    return countSeated(entries);
  }
  const cloned = entries.map((e) => ({ ...e }));
  reconcileClanOverflow(cloned, opts);
  return countSeated(cloned);
}

/**
 * Returns true if `target` is blocked from seating specifically by clan limits
 * rather than purely by `maxPlayers` lobby capacity.
 */
export function isClanOverflowBlocked<T>(
  entries: readonly SeatEntry<T>[],
  target: SeatEntry<T>,
  opts: {
    playerTeams: TeamCountConfig | undefined;
    maxPlayers: number | undefined;
    nationCountFor: (humans: number) => number;
    seatedCount?: number;
  },
): boolean {
  if (!target.spectator || target.spectatorReason !== "clan_overflow") {
    return false;
  }
  if (!target.canJoinPool || !target.clanTag) {
    return false;
  }
  const { playerTeams, maxPlayers, nationCountFor } = opts;
  if (playerTeams === undefined) {
    return false;
  }
  const seatedCount = opts.seatedCount ?? countSeated(entries);
  const atCap = maxPlayers !== undefined && seatedCount >= maxPlayers;
  const effectivePlayers = atCap ? maxPlayers : seatedCount;
  const resolved = resolveTeamBounds(
    playerTeams,
    effectivePlayers + nationCountFor(effectivePlayers),
  );
  if (resolved === null) {
    return false;
  }
  if (isValidTeamPin(target.teamIndex, resolved.numTeams)) {
    return false;
  }
  if (!atCap) {
    return true;
  }
  return isClanBlockedAtMaxPlayers(
    entries,
    target,
    playerTeams,
    maxPlayers,
    nationCountFor,
  );
}

/**
 * Checks whether `target` would be clan-blocked at a full `maxPlayers` cap,
 * inserting `target` at its `seatOrder` position and evaluating with fixed
 * `(numTeams, maxTeamSize)` bounds derived from `maxPlayers + nationCountFor(maxPlayers)`.
 */
export function isClanBlockedAtMaxPlayers<T>(
  entries: readonly SeatEntry<T>[],
  target: SeatEntry<T>,
  playerTeams: TeamCountConfig,
  maxPlayers: number,
  nationCountFor: (humans: number) => number,
): boolean {
  const tag = target.clanTag;
  if (!tag) return false;
  const resolved = resolveTeamBounds(
    playerTeams,
    maxPlayers + nationCountFor(maxPlayers),
  );
  if (resolved === null) return false;

  let seatedClanCount = 0;
  for (const e of entries) {
    if (e.spectator || e.item === target.item) continue;
    if (!isValidTeamPin(e.teamIndex, resolved.numTeams) && e.clanTag === tag) {
      seatedClanCount++;
    }
  }
  if (seatedClanCount === 0) return false;
  if (seatedClanCount >= resolved.maxTeamSize) return true;

  const combined = insertBySeatOrder(entries, target, {
    seatedOnly: true,
    spectator: false,
    spectatorReason: null,
  });
  const kicks = findClanOverflowKicks(
    combined,
    resolved.numTeams,
    resolved.maxTeamSize,
  );
  if (kicks.size === 0) return false;
  for (const e of combined) {
    if (kicks.has(e.item) && (e.item === target.item || e.clanTag === tag)) {
      return true;
    }
  }
  return false;
}
