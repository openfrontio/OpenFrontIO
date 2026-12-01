import { PartialGameRecord } from "@openfront/shared/WireSchemas";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { finalizeGameRecord } from "../../src/server/Archive";
import { noteDeploymentActive } from "../../src/server/DeploymentActivity";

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
    noteDeploymentActive(true);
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

  test("stamps the archive time while the deployment is live", () => {
    vi.useFakeTimers({ now: 5_000 });
    expect(finalizeGameRecord(partial).lastActiveAt).toBe(5_000);
  });

  test("stamps when the deployment stopped being live", () => {
    noteDeploymentActive(false, 1_000);
    // A repeated inactive report keeps the first one.
    noteDeploymentActive(false, 2_000);
    vi.useFakeTimers({ now: 9_000 });
    expect(finalizeGameRecord(partial).lastActiveAt).toBe(1_000);

    noteDeploymentActive(true);
    expect(finalizeGameRecord(partial).lastActiveAt).toBe(9_000);
  });
});
