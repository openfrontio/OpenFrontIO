import { afterEach, describe, expect, it, vi } from "vitest";

const activateXpBooster = vi.fn();
vi.mock("../../src/client/XpBoostersApi", async (importActual) => ({
  ...(await importActual<typeof import("../../src/client/XpBoostersApi")>()),
  activateXpBooster: (id: string) => activateXpBooster(id),
}));

const broadcastFreshUserMe = vi.fn<() => Promise<unknown>>(async () => false);
vi.mock("../../src/client/Cosmetics", () => ({
  broadcastFreshUserMe: () => broadcastFreshUserMe(),
}));

// The session the request is made under, and the one its answer finds.
const auth = {
  sub: "sub-a" as string | null,
  publicId: "pub-a" as string | null,
  otherSession: false,
};
vi.mock("../../src/client/Auth", () => ({
  getAuthHeader: async () => "Bearer x",
  currentSessionSub: () => auth.sub,
  currentPublicId: () => auth.publicId,
  isOtherSession: () => auth.otherSession,
}));

import type { XpBooster } from "@openfront/shared/ApiSchemas";
import {
  activateBooster,
  refreshBoosters,
} from "../../src/client/XpBoosterActivation";

function booster(id: string, state: XpBooster["state"]): XpBooster {
  return {
    id,
    kind: "xp",
    multiplierPermille: 2000,
    chargesTotal: 2,
    chargesLeft: 2,
    state,
    source: "steam_dlc",
    grantedAt: 0,
    activatedAt: state === "active" ? 1 : null,
  };
}

// A request that resolves when the test says, so the session can change
// while it runs.
function pending(mock: ReturnType<typeof vi.fn>) {
  let resolve!: (value: unknown) => void;
  mock.mockReturnValueOnce(
    new Promise((r) => {
      resolve = r;
    }),
  );
  return (value: unknown) => resolve(value);
}

afterEach(() => {
  activateXpBooster.mockReset();
  broadcastFreshUserMe.mockReset();
  broadcastFreshUserMe.mockResolvedValue(false);
  auth.sub = "sub-a";
  auth.publicId = "pub-a";
  auth.otherSession = false;
});

describe("XP booster activation", () => {
  it("returns the list on ok", async () => {
    const list = [booster("7", "active")];
    activateXpBooster.mockResolvedValue({
      status: "ok",
      data: { outcome: "active", boosters: list },
    });
    expect(await activateBooster("7")).toEqual({ kind: "ok", boosters: list });
    expect(activateXpBooster).toHaveBeenCalledWith("7");
  });

  it("maps conflict and not_found to refused", async () => {
    activateXpBooster.mockResolvedValueOnce({ status: "conflict" });
    expect(await activateBooster("7")).toEqual({ kind: "refused" });
    activateXpBooster.mockResolvedValueOnce({ status: "not_found" });
    expect(await activateBooster("7")).toEqual({ kind: "refused" });
  });

  it("passes signed_out and error through", async () => {
    activateXpBooster.mockResolvedValueOnce({ status: "signed_out" });
    expect(await activateBooster("7")).toEqual({ kind: "signed_out" });
    activateXpBooster.mockResolvedValueOnce({ status: "error" });
    expect(await activateBooster("7")).toEqual({ kind: "error" });
  });

  it("drops an answer that arrives after another tab signs in", async () => {
    const resolve = pending(activateXpBooster);
    const result = activateBooster("7");
    auth.otherSession = true;
    auth.publicId = "pub-b";
    resolve({ status: "ok", data: { outcome: "active", boosters: [] } });
    expect(await result).toEqual({ kind: "stale" });
  });

  it("drops an answer that arrives after a sign-out", async () => {
    const resolve = pending(activateXpBooster);
    const result = activateBooster("7");
    document.dispatchEvent(new Event("session-cleared"));
    resolve({ status: "error" });
    expect(await result).toEqual({ kind: "stale" });
  });

  it("refresh: loaded with the profile's boosters", async () => {
    const list = [booster("7", "active")];
    broadcastFreshUserMe.mockResolvedValue({
      player: { publicId: "pub-a", xpBoosters: list },
    });
    expect(await refreshBoosters()).toEqual({ kind: "loaded", boosters: list });
  });

  it("refresh: an empty list when the profile has no boosters field", async () => {
    broadcastFreshUserMe.mockResolvedValue({ player: { publicId: "pub-a" } });
    expect(await refreshBoosters()).toEqual({ kind: "loaded", boosters: [] });
  });

  it("refresh: failed when the profile didn't load", async () => {
    expect(await refreshBoosters()).toEqual({ kind: "failed" });
  });

  it("refresh: stale for a profile loaded for another account", async () => {
    broadcastFreshUserMe.mockResolvedValue({
      player: { publicId: "pub-b", xpBoosters: [] },
    });
    expect(await refreshBoosters()).toEqual({ kind: "stale" });
  });

  it("refresh: stale when the session ended while it loaded", async () => {
    const resolve = pending(broadcastFreshUserMe);
    const result = refreshBoosters();
    document.dispatchEvent(new Event("session-reauth"));
    resolve({ player: { publicId: "pub-a", xpBoosters: [] } });
    expect(await result).toEqual({ kind: "stale" });
  });
});
