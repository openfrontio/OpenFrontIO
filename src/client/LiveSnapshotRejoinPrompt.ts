import { GameID } from "@openfront/engine-api/Schemas";
import { ClientEnv } from "./ClientEnv";
import { RejoinableSnapshotMeta } from "./LiveSnapshotStore";

const DEFAULT_EXISTS_TIMEOUT_MS = 4_000;
export const INTENTIONAL_EXIT_STORAGE_KEY =
  "openfront:live-snapshot-intentional-exit";
const GAME_PATH_REGEX = /^(?:\/v\/[^/]+)?\/(?:w\d+\/)?game\/([^/]+)/;

/**
 * Synchronously records that the player intentionally left the current game
 * via an in-game exit action so the homepage does not immediately prompt them
 * to rejoin it. Uses localStorage so the marker survives full-page navigation
 * and tab close before the homepage finishes loading.
 */
export function recordIntentionalGameExit(
  pathname: string = typeof window !== "undefined"
    ? window.location.pathname
    : "",
): void {
  const match = pathname.match(GAME_PATH_REGEX);
  const gameID = match?.[1];
  if (!gameID) return;
  try {
    localStorage.setItem(INTENTIONAL_EXIT_STORAGE_KEY, gameID);
  } catch {
    // Ignore storage failures (private mode, quota, non-browser tests).
  }
}

/**
 * Clears any pending intentional-exit marker for `gameID` (called when the
 * player joins/rejoins that game, so a later crash or accidental tab close
 * still offers to rejoin).
 */
export function clearIntentionalGameExit(gameID: GameID): void {
  try {
    if (localStorage.getItem(INTENTIONAL_EXIT_STORAGE_KEY) === gameID) {
      localStorage.removeItem(INTENTIONAL_EXIT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage failures.
  }
}

/**
 * Reads and clears the intentional-exit game ID, if any.
 */
export function consumeIntentionalGameExit(): GameID | null {
  try {
    const gameID = localStorage.getItem(INTENTIONAL_EXIT_STORAGE_KEY);
    if (gameID) {
      localStorage.removeItem(INTENTIONAL_EXIT_STORAGE_KEY);
      return gameID;
    }
  } catch {
    // Ignore storage failures.
  }
  return null;
}

export interface GameExistsResponse {
  exists: boolean;
  ended?: boolean;
}

export type RejoinPromptOutcome = "skipped" | "none" | "rejoined" | "dismissed";

export interface LiveSnapshotRejoinDeps {
  gitCommit: string;
  canPrompt: () => boolean;
  ensureServerList: () => Promise<unknown>;
  listRejoinableMeta: (
    expectedGitCommit: string,
  ) => Promise<RejoinableSnapshotMeta[]>;
  deleteSnapshot: (gameID: GameID) => Promise<void>;
  checkGameExists: (
    gameID: GameID,
    signal: AbortSignal,
  ) => Promise<GameExistsResponse | null>;
  confirmRejoin: (gameID: GameID) => Promise<boolean>;
  rejoinGame: (gameID: GameID) => void;
  consumeIntentionalExit?: () => GameID | null;
  timeoutMs?: number;
}

/**
 * Checks whether a live game still exists and has not ended on its worker.
 * Returns `null` on network/timeout/parse errors so callers can distinguish
 * transient failures from a confirmed missing or ended game.
 */
export async function fetchGameExists(
  gameID: GameID,
  signal: AbortSignal,
): Promise<GameExistsResponse | null> {
  const url = `${ClientEnv.gameHttpBase(gameID)}/${ClientEnv.gameWorkerPath(gameID)}/api/game/${encodeURIComponent(gameID)}/exists`;
  try {
    const res = await fetch(url, { signal });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<GameExistsResponse>;
    if (typeof data.exists !== "boolean") return null;
    return {
      exists: data.exists,
      ...(typeof data.ended === "boolean" ? { ended: data.ended } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Inspects local live snapshot metadata on a clean homepage load, checks the
 * newest rejoinable candidate(s) against `/api/game/:id/exists`, cleans up any
 * snapshot whose game has ended or vanished, and prompts the player to rejoin
 * the first active game found.
 */
export async function checkAndPromptLiveSnapshotRejoin(
  deps: LiveSnapshotRejoinDeps,
): Promise<RejoinPromptOutcome> {
  if (!deps.gitCommit || !deps.canPrompt()) {
    return "skipped";
  }

  const intentionalExitGameID = deps.consumeIntentionalExit?.() ?? null;
  if (intentionalExitGameID !== null) {
    await deps.deleteSnapshot(intentionalExitGameID);
  }

  const candidates = (await deps.listRejoinableMeta(deps.gitCommit)).filter(
    (c) => c.gameID !== intentionalExitGameID,
  );
  if (candidates.length === 0) {
    return "none";
  }

  try {
    await deps.ensureServerList();
  } catch {
    // Proceed with whatever cluster map is already loaded; individual
    // exists checks will fail gracefully and preserve snapshots on error.
  }

  const timeoutMs = deps.timeoutMs ?? DEFAULT_EXISTS_TIMEOUT_MS;

  for (const candidate of candidates) {
    if (!deps.canPrompt()) {
      return "skipped";
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let status: GameExistsResponse | null;
    try {
      status = await deps.checkGameExists(candidate.gameID, controller.signal);
    } catch {
      status = null;
    } finally {
      clearTimeout(timer);
    }

    if (status === null) {
      // Transient failure or unknown server — don't falsely delete the snapshot.
      continue;
    }

    if (!status.exists || status.ended === true) {
      await deps.deleteSnapshot(candidate.gameID);
      continue;
    }

    if (!deps.canPrompt()) {
      return "skipped";
    }

    const confirmed = await deps.confirmRejoin(candidate.gameID);
    if (confirmed) {
      if (!deps.canPrompt()) {
        return "skipped";
      }
      deps.rejoinGame(candidate.gameID);
      return "rejoined";
    }

    await deps.deleteSnapshot(candidate.gameID);
    return "dismissed";
  }

  return "none";
}
