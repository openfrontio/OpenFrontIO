import { describe, expect, it, vi } from "vitest";
import {
  isBootDialogOpen,
  whileBootDialogOpen,
} from "../../src/client/BootInterrupts";
import {
  checkAndPromptLiveSnapshotRejoin,
  clearIntentionalGameExit,
  consumeIntentionalGameExit,
  GameExistsResponse,
  LiveSnapshotRejoinDeps,
  peekIntentionalGameExit,
  recordIntentionalGameExit,
  setActiveLiveGameID,
} from "../../src/client/LiveSnapshotRejoinPrompt";
import { RejoinableSnapshotMeta } from "../../src/client/LiveSnapshotStore";

function makeDeps(
  overrides: Partial<LiveSnapshotRejoinDeps> = {},
): LiveSnapshotRejoinDeps & {
  deleted: string[];
  rejoined: string[];
  prompted: string[];
} {
  const deleted: string[] = [];
  const rejoined: string[] = [];
  const prompted: string[] = [];
  const deps: LiveSnapshotRejoinDeps = {
    gitCommit: "commit_a",
    canPrompt: () => true,
    ensureServerList: vi.fn(async () => {}),
    listRejoinableMeta: vi.fn(async () => []),
    deleteSnapshot: vi.fn(async (gameID) => {
      deleted.push(gameID);
      return true;
    }),
    checkGameExists: vi.fn(async () => ({ exists: true, ended: false })),
    confirmRejoin: vi.fn(async (gameID) => {
      prompted.push(gameID);
      return true;
    }),
    rejoinGame: vi.fn((gameID) => {
      rejoined.push(gameID);
    }),
    ...overrides,
  };
  return { ...deps, deleted, rejoined, prompted };
}

const CAND_NEW: RejoinableSnapshotMeta = {
  gameID: "game_new",
  tick: 600,
  savedAt: 2000,
};
const CAND_OLD: RejoinableSnapshotMeta = {
  gameID: "game_old",
  tick: 400,
  savedAt: 1000,
};

describe("checkAndPromptLiveSnapshotRejoin", () => {
  it("skips immediately when canPrompt is false or gitCommit is empty", async () => {
    const deps = makeDeps({
      canPrompt: () => false,
      listRejoinableMeta: vi.fn(async () => [CAND_NEW]),
    });
    expect(await checkAndPromptLiveSnapshotRejoin(deps)).toBe("skipped");
    expect(deps.listRejoinableMeta).not.toHaveBeenCalled();
    expect(deps.ensureServerList).not.toHaveBeenCalled();

    const emptyCommit = makeDeps({ gitCommit: "" });
    expect(await checkAndPromptLiveSnapshotRejoin(emptyCommit)).toBe("skipped");
  });

  it("does not fetch server list when there are no rejoinable snapshots", async () => {
    const deps = makeDeps();
    expect(await checkAndPromptLiveSnapshotRejoin(deps)).toBe("none");
    expect(deps.ensureServerList).not.toHaveBeenCalled();
    expect(deps.checkGameExists).not.toHaveBeenCalled();
  });

  it("prompts and rejoins when the newest snapshot game is active", async () => {
    const deps = makeDeps({
      listRejoinableMeta: vi.fn(async () => [CAND_NEW, CAND_OLD]),
    });

    expect(await checkAndPromptLiveSnapshotRejoin(deps)).toBe("rejoined");
    expect(deps.ensureServerList).toHaveBeenCalledTimes(1);
    expect(deps.checkGameExists).toHaveBeenCalledTimes(1);
    expect(deps.prompted).toEqual(["game_new"]);
    expect(deps.rejoined).toEqual(["game_new"]);
    expect(deps.deleted).toEqual([]);
  });

  it("deletes the snapshot when the user dismisses the rejoin prompt", async () => {
    const deps = makeDeps({
      listRejoinableMeta: vi.fn(async () => [CAND_NEW]),
      confirmRejoin: vi.fn(async () => false),
    });

    expect(await checkAndPromptLiveSnapshotRejoin(deps)).toBe("dismissed");
    expect(deps.rejoined).toEqual([]);
    expect(deps.deleted).toEqual(["game_new"]);
  });

  it("deletes missing or ended games and falls through to the next active candidate", async () => {
    const responses: Record<string, GameExistsResponse> = {
      game_missing: { exists: false },
      game_ended: { exists: true, ended: true },
      game_active: { exists: true, ended: false },
    };
    const deps = makeDeps({
      listRejoinableMeta: vi.fn(async () => [
        { gameID: "game_missing", tick: 700, savedAt: 3000 },
        { gameID: "game_ended", tick: 600, savedAt: 2000 },
        { gameID: "game_active", tick: 500, savedAt: 1000 },
      ]),
      checkGameExists: vi.fn(async (id) => responses[id]),
    });

    expect(await checkAndPromptLiveSnapshotRejoin(deps)).toBe("rejoined");
    expect(deps.deleted).toEqual(["game_missing", "game_ended"]);
    expect(deps.rejoined).toEqual(["game_active"]);
  });

  it("does not prompt or delete snapshot on transient network error", async () => {
    const deps = makeDeps({
      listRejoinableMeta: vi.fn(async () => [CAND_NEW]),
      checkGameExists: vi.fn(async () => null),
    });

    expect(await checkAndPromptLiveSnapshotRejoin(deps)).toBe("none");
    expect(deps.deleted).toEqual([]);
    expect(deps.prompted).toEqual([]);
    expect(deps.rejoined).toEqual([]);
  });

  it("aborts without prompting if canPrompt turns false while checking exists", async () => {
    let allowed = true;
    const deps = makeDeps({
      canPrompt: () => allowed,
      listRejoinableMeta: vi.fn(async () => [CAND_NEW]),
      checkGameExists: vi.fn(async () => {
        allowed = false;
        return { exists: true, ended: false };
      }),
    });

    expect(await checkAndPromptLiveSnapshotRejoin(deps)).toBe("skipped");
    expect(deps.prompted).toEqual([]);
    expect(deps.rejoined).toEqual([]);
    expect(deps.deleted).toEqual([]);
  });

  it("deletes and does not prompt for a game left via intentional exit", async () => {
    const cleared: string[] = [];
    const deps = makeDeps({
      listRejoinableMeta: vi.fn(async () => [CAND_NEW]),
      peekIntentionalExit: () => CAND_NEW.gameID,
      clearIntentionalExit: (id) => cleared.push(id),
    });

    expect(await checkAndPromptLiveSnapshotRejoin(deps)).toBe("none");
    expect(deps.deleted).toEqual(["game_new"]);
    expect(cleared).toEqual(["game_new"]);
    expect(deps.checkGameExists).not.toHaveBeenCalled();
    expect(deps.prompted).toEqual([]);
    expect(deps.rejoined).toEqual([]);
  });

  it("retains the intentional exit marker when snapshot deletion fails", async () => {
    const cleared: string[] = [];
    const deps = makeDeps({
      listRejoinableMeta: vi.fn(async () => [CAND_NEW]),
      deleteSnapshot: vi.fn(async () => false),
      peekIntentionalExit: () => CAND_NEW.gameID,
      clearIntentionalExit: (id) => cleared.push(id),
    });

    expect(await checkAndPromptLiveSnapshotRejoin(deps)).toBe("none");
    expect(cleared).toEqual([]);
    expect(deps.prompted).toEqual([]);
  });

  it("records, clears, and consumes intentional game exit paths including streamer mode", () => {
    setActiveLiveGameID(null);
    recordIntentionalGameExit("/w0/game/abc12345");
    expect(peekIntentionalGameExit()).toBe("abc12345");
    expect(consumeIntentionalGameExit()).toBe("abc12345");
    expect(consumeIntentionalGameExit()).toBeNull();

    // Streamer mode hides the game ID from window.location.pathname.
    setActiveLiveGameID("streamer99");
    recordIntentionalGameExit("/streamer-mode");
    expect(consumeIntentionalGameExit()).toBe("streamer99");
    setActiveLiveGameID(null);

    recordIntentionalGameExit("/v/deadbeef/w1/game/xyz98765");
    clearIntentionalGameExit("xyz98765");
    expect(consumeIntentionalGameExit()).toBeNull();
  });

  it("tracks boot dialog open state via whileBootDialogOpen", async () => {
    expect(isBootDialogOpen()).toBe(false);
    let inside = false;
    await whileBootDialogOpen(async () => {
      inside = isBootDialogOpen();
    });
    expect(inside).toBe(true);
    expect(isBootDialogOpen()).toBe(false);
  });

  it("skips prompting without deleting when the game is active in another tab", async () => {
    const deps = makeDeps({
      listRejoinableMeta: vi.fn(async () => [CAND_NEW]),
      isGameActiveInOtherTab: vi.fn(async () => true),
    });

    expect(await checkAndPromptLiveSnapshotRejoin(deps)).toBe("none");
    expect(deps.checkGameExists).not.toHaveBeenCalled();
    expect(deps.deleted).toEqual([]);
    expect(deps.prompted).toEqual([]);
  });

  it("aborts rejoin and deletion if another tab claims the game while the prompt is open", async () => {
    let activeInOtherTab = false;
    const deps = makeDeps({
      listRejoinableMeta: vi.fn(async () => [CAND_NEW]),
      isGameActiveInOtherTab: vi.fn(async () => activeInOtherTab),
      confirmRejoin: vi.fn(async () => {
        activeInOtherTab = true;
        return true;
      }),
    });

    expect(await checkAndPromptLiveSnapshotRejoin(deps)).toBe("skipped");
    expect(deps.rejoined).toEqual([]);
    expect(deps.deleted).toEqual([]);
  });
});
