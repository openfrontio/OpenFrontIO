import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/client/Api", () => ({
  getApiBase: vi.fn(() => "https://api.test"),
}));

import type { DesktopWorkshopBridge } from "../../../src/client/DesktopShell";
import { mirrorVoteToWorkshop } from "../../../src/client/scenario/WorkshopVote";

const DETAIL = {
  id: "Scen1234",
  name: "Islands",
  description: "",
  createdAt: "2026-11-20T10:00:00.000Z",
  versions: [
    {
      version: 1,
      hash: "abc",
      engineCommit: "deadbeef",
      sizeBytes: 42,
      createdAt: "2026-11-20T11:00:00.000Z",
    },
  ],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function bridge(withVote = true) {
  const vote = vi.fn(async () => true);
  const workshop: DesktopWorkshopBridge = {
    publish: vi.fn(),
    subscribedScenarios: vi.fn(async () => []),
    open: vi.fn(async () => true),
    ...(withVote ? { vote } : {}),
  };
  return { workshop, vote };
}

describe("mirrorVoteToWorkshop", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("votes the scenario's Workshop item up or down", async () => {
    fetchMock.mockImplementation(async () =>
      json({ ...DETAIL, workshopItemId: "3012345678" }),
    );
    const { workshop, vote } = bridge();
    await mirrorVoteToWorkshop("Scen1234", "up", workshop);
    await mirrorVoteToWorkshop("Scen1234", "down", workshop);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://api.test/scenarios/Scen1234",
    );
    expect(vote.mock.calls).toEqual([
      ["3012345678", true],
      ["3012345678", false],
    ]);
  });

  it("does nothing for a vote taken back", async () => {
    const { workshop, vote } = bridge();
    await mirrorVoteToWorkshop("Scen1234", null, workshop);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vote).not.toHaveBeenCalled();
  });

  it("does nothing off Steam or on a shell without the vote bridge", async () => {
    await mirrorVoteToWorkshop("Scen1234", "up", null);
    await mirrorVoteToWorkshop("Scen1234", "up", bridge(false).workshop);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does nothing for a scenario with no Workshop item", async () => {
    const { workshop, vote } = bridge();
    fetchMock.mockResolvedValueOnce(json({ ...DETAIL, workshopItemId: null }));
    await mirrorVoteToWorkshop("Scen1234", "up", workshop);
    // An older API leaves it out.
    fetchMock.mockResolvedValueOnce(json(DETAIL));
    await mirrorVoteToWorkshop("Scen1234", "up", workshop);
    expect(vote).not.toHaveBeenCalled();
  });

  it("mirrors only the newest of quick votes, whatever order lookups end", async () => {
    const lookups: (() => void)[] = [];
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>((resolve) =>
          lookups.push(() =>
            resolve(json({ ...DETAIL, workshopItemId: "3012345678" })),
          ),
        ),
    );
    const { workshop, vote } = bridge();
    const up = mirrorVoteToWorkshop("Scen1234", "up", workshop);
    const down = mirrorVoteToWorkshop("Scen1234", "down", workshop);
    lookups[1]();
    await down;
    lookups[0]();
    await up;
    expect(vote.mock.calls).toEqual([["3012345678", false]]);
  });

  it("stops an older vote still on its way when the vote is taken back", async () => {
    let lookup = () => {};
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          lookup = () =>
            resolve(json({ ...DETAIL, workshopItemId: "3012345678" }));
        }),
    );
    const { workshop, vote } = bridge();
    const up = mirrorVoteToWorkshop("Scen1234", "up", workshop);
    await mirrorVoteToWorkshop("Scen1234", null, workshop);
    lookup();
    await up;
    expect(vote).not.toHaveBeenCalled();
  });

  it("never rejects when the lookup or the bridge fails", async () => {
    const { workshop, vote } = bridge();
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(
      mirrorVoteToWorkshop("Scen1234", "up", workshop),
    ).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(
      json({ ...DETAIL, workshopItemId: "3012345678" }),
    );
    vote.mockRejectedValueOnce(new Error("ipc gone"));
    await expect(
      mirrorVoteToWorkshop("Scen1234", "up", workshop),
    ).resolves.toBeUndefined();
  });
});
