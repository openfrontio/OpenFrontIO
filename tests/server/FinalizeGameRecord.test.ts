import { PartialGameRecord } from "@openfront/shared/WireSchemas";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { finalizeGameRecord } from "../../src/server/Archive";
import {
  noteDeploymentActive,
  resetDeploymentActivity,
} from "../../src/server/DeploymentActivity";

// The deployment stamps finalizeGameRecord adds before upload. `site` groups
// blue and green under one key, which infra uses as the region for its
// public-lobby join-rate baselines.

const partial = {
  info: {},
  version: "v0.0.2",
  turns: [],
} as unknown as PartialGameRecord;

describe("finalizeGameRecord", () => {
  beforeEach(() => {
    vi.stubEnv("GIT_COMMIT", "bfd5563a11111111111111111111111111111111");
    vi.stubEnv("DOMAIN", "openfront.io");
    vi.stubEnv("SUBDOMAIN", "blue");
    vi.stubEnv("GAME_HOST", "");
    vi.stubEnv("GAME_DOMAIN", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    resetDeploymentActivity();
  });

  test("records the site the server registered under", () => {
    vi.stubEnv("SITE_HOST", "openfront.io");
    expect(finalizeGameRecord(partial)).toMatchObject({
      subdomain: "blue",
      domain: "openfront.io",
      site: "openfront.io",
    });
  });

  test("falls back to the server's own host without a site host", () => {
    vi.stubEnv("SITE_HOST", "");
    expect(finalizeGameRecord(partial).site).toBe("blue.openfront.io");
  });

  test("omits the site under local dev", () => {
    vi.stubEnv("SITE_HOST", "");
    vi.stubEnv("SUBDOMAIN", "");
    expect(finalizeGameRecord(partial).site).toBeUndefined();
  });

  const openedAt = (lobbyCreatedAt: number) =>
    ({ ...partial, info: { lobbyCreatedAt } }) as unknown as PartialGameRecord;

  test("stamps the archive time for a lobby opened while live", () => {
    vi.useFakeTimers({ now: 5_000 });
    expect(finalizeGameRecord(openedAt(4_000)).lastActiveAt).toBe(5_000);
  });

  test("stamps when the deployment stopped being live for a lobby opened idle", () => {
    noteDeploymentActive(false, 1_000);
    // A repeated inactive report keeps the first one.
    noteDeploymentActive(false, 2_000);
    vi.useFakeTimers({ now: 9_000 });
    expect(finalizeGameRecord(openedAt(3_000)).lastActiveAt).toBe(1_000);
    // A lobby opened before the drain was opened while live.
    expect(finalizeGameRecord(openedAt(500)).lastActiveAt).toBe(9_000);
  });

  test("a lobby opened while idle keeps that stamp after the deployment is live again", () => {
    noteDeploymentActive(false, 1_000);
    noteDeploymentActive(true, 3_600_000);
    vi.useFakeTimers({ now: 7_300_000 });
    expect(finalizeGameRecord(openedAt(2_000_000)).lastActiveAt).toBe(1_000);
    // One opened after it went live again counts as live.
    expect(finalizeGameRecord(openedAt(4_000_000)).lastActiveAt).toBe(
      7_300_000,
    );
  });

  test("keeps an idle period a running game opened in, however many follow it", () => {
    noteDeploymentActive(false, 1_000);
    noteDeploymentActive(true, 3_600_000);
    // Twenty more idle periods within the hour after.
    for (let i = 0; i < 20; i++) {
      const start = 3_700_000 + i * 100_000;
      noteDeploymentActive(false, start);
      noteDeploymentActive(true, start + 50_000);
    }
    vi.useFakeTimers({ now: 7_300_000 });
    expect(finalizeGameRecord(openedAt(2_000_000)).lastActiveAt).toBe(1_000);
  });

  test("forgets idle periods once no game opened in them can still be running", () => {
    noteDeploymentActive(false, 1_000);
    noteDeploymentActive(true, 2_000);
    const sevenHours = 7 * 60 * 60 * 1000;
    noteDeploymentActive(false, sevenHours);
    noteDeploymentActive(true, sevenHours + 1_000);
    vi.useFakeTimers({ now: sevenHours + 5_000 });
    expect(finalizeGameRecord(openedAt(1_500)).lastActiveAt).toBe(
      sevenHours + 5_000,
    );
  });

  const lobby = (visibleAt: number, start: number) =>
    ({
      ...partial,
      info: { lobbyCreatedAt: visibleAt - 500, visibleAt, start },
    }) as unknown as PartialGameRecord;

  test("idleBeforeStart is false for a lobby live from listing to start", () => {
    noteDeploymentActive(false, 1_000);
    noteDeploymentActive(true, 2_000);
    expect(finalizeGameRecord(lobby(3_000, 9_000)).idleBeforeStart).toBe(false);
  });

  test("idleBeforeStart is set when the deployment drained during the lobby", () => {
    noteDeploymentActive(false, 5_000);
    expect(finalizeGameRecord(lobby(3_000, 9_000)).idleBeforeStart).toBe(true);
  });

  test("idleBeforeStart is set for a lobby listed while idle that went live before start", () => {
    noteDeploymentActive(false, 1_000);
    noteDeploymentActive(true, 5_000);
    expect(finalizeGameRecord(lobby(3_000, 9_000)).idleBeforeStart).toBe(true);
  });

  test("idleBeforeStart ignores a drain after the game started", () => {
    noteDeploymentActive(false, 10_000);
    expect(finalizeGameRecord(lobby(3_000, 9_000)).idleBeforeStart).toBe(false);
  });

  test("idleBeforeStart falls back to lobby creation without a visible time", () => {
    noteDeploymentActive(false, 1_000);
    noteDeploymentActive(true, 2_000);
    const record = {
      ...partial,
      info: { lobbyCreatedAt: 1_500, start: 9_000 },
    } as unknown as PartialGameRecord;
    expect(finalizeGameRecord(record).idleBeforeStart).toBe(true);
  });
});
