import { RankedType } from "@openfront/engine-api/game/GameTypes";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Utils", () => ({
  translateText: vi.fn((key: string) => key),
}));
vi.mock("../../src/client/LazyModals", () => ({
  loadModal: vi.fn(async () => {}),
}));
vi.mock("../../src/client/ProgressionAccount", () => ({
  isRealAccount: vi.fn(async () => true),
}));
vi.mock("../../src/client/Api", () => ({
  fetchPlayerLeaderboard: vi.fn(),
  fetchFfaRankLeaderboard: vi.fn(),
  fetchFfaAllRanksLeaderboard: vi.fn(),
  fetchFfaRankPosition: vi.fn(),
  getUserMe: vi.fn(async () => false),
}));

import { fetchPlayerLeaderboard } from "../../src/client/Api";
import type { LeaderboardPlayerList } from "../../src/client/components/leaderboard/LeaderboardPlayerList";
import "../../src/client/components/leaderboard/LeaderboardPlayerList";
import { announceStaffTagSaved } from "../../src/client/StaffTagEvents";

// The leaderboard shows a staff tag beside staff names (staffRole on each
// row). Your own rows follow "Show staff tag" as soon as Settings saves it.

const row = (rank: number, id: string, staffRole: string | null) => ({
  rank,
  elo: 2000 - rank,
  peakElo: 2000,
  wins: 1,
  losses: 1,
  total: 2,
  public_id: id,
  accountUsername: id,
  staffRole,
});

let list: LeaderboardPlayerList;
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await list.updateComplete;
  }
};
const tagOf = (id: string) =>
  list
    .querySelector(`tr[data-player-id="${id}"]`)
    ?.querySelector("[data-staff-tag]")
    ?.getAttribute("data-staff-tag") ?? null;

describe("leaderboard staff tags", () => {
  beforeEach(async () => {
    document.body.innerHTML = "";
    // Each test starts signed out: the last profile is module state.
    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: false }),
    );
    vi.mocked(fetchPlayerLeaderboard).mockResolvedValue({
      "1v1": [
        row(1, "me", "mod"),
        row(2, "kestrel", "lead_mod"),
        row(3, "amy", null),
      ],
      "2v2": [],
      ffa: [],
    } as any);
    list = document.createElement(
      "leaderboard-player-list",
    ) as LeaderboardPlayerList;
    list.rankedType = RankedType.OneVOne as LeaderboardPlayerList["rankedType"];
    document.body.appendChild(list);
    await list.loadPlayerLeaderboard(true);
    await settle();
  });

  it("shows each row's tag, and none for a player who isn't staff", () => {
    expect(tagOf("me")).toBe("mod");
    expect(tagOf("kestrel")).toBe("lead_mod");
    expect(tagOf("amy")).toBeNull();
  });

  it("takes your own tag off when you hide it, leaving everyone else's", async () => {
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: {
          player: { publicId: "me", staffRole: "mod", showStaffTag: false },
        },
      }),
    );
    await settle();
    expect(tagOf("me")).toBeNull();
    expect(tagOf("kestrel")).toBe("lead_mod");

    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: {
          player: { publicId: "me", staffRole: "mod", showStaffTag: true },
        },
      }),
    );
    await settle();
    // Rows already loaded keep the tag off; showing waits for the board.
    expect(tagOf("me")).toBeNull();
    await list.loadPlayerLeaderboard(true);
    await settle();
    expect(tagOf("me")).toBe("mod");
  });

  it("doesn't let rows loaded later bring a hidden tag back", async () => {
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: {
          player: { publicId: "me", staffRole: "mod", showStaffTag: false },
        },
      }),
    );
    // A reload that answers with the API's cached rows, still tagged.
    await list.loadPlayerLeaderboard(true);
    await settle();
    expect(tagOf("me")).toBeNull();
    expect(tagOf("kestrel")).toBe("lead_mod");
  });

  it("never shows a tag the API leaves off (a banned staff member's own row)", async () => {
    vi.mocked(fetchPlayerLeaderboard).mockResolvedValue({
      "1v1": [row(1, "me", null)],
      "2v2": [],
      ffa: [],
    } as any);
    await list.loadPlayerLeaderboard(true);
    await settle();
    // /users/@me always sends the real role; the board's null wins.
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: {
          player: { publicId: "me", staffRole: "mod", showStaffTag: true },
        },
      }),
    );
    await settle();
    expect(tagOf("me")).toBeNull();
  });

  it("knows a tag hidden before it connected (it loads after Main's broadcast)", async () => {
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: {
          player: { publicId: "me", staffRole: "mod", showStaffTag: false },
        },
      }),
    );
    list.remove();
    list = document.createElement(
      "leaderboard-player-list",
    ) as LeaderboardPlayerList;
    list.rankedType = RankedType.OneVOne as LeaderboardPlayerList["rankedType"];
    document.body.appendChild(list);
    await list.loadPlayerLeaderboard(true);
    await settle();
    expect(tagOf("me")).toBeNull();
    expect(tagOf("kestrel")).toBe("lead_mod");
  });

  it("follows a save Settings confirms, without a profile broadcast", async () => {
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: {
          player: { publicId: "me", staffRole: "mod", showStaffTag: true },
        },
      }),
    );
    await settle();
    expect(tagOf("me")).toBe("mod");
    announceStaffTagSaved({ publicId: "me", showStaffTag: false });
    await settle();
    expect(tagOf("me")).toBeNull();
    // Someone else's save is not ours.
    announceStaffTagSaved({ publicId: "kestrel", showStaffTag: false });
    await settle();
    expect(tagOf("kestrel")).toBe("lead_mod");
  });

  it("keeps a hidden tag hidden after signing out", async () => {
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: {
          player: { publicId: "me", staffRole: "mod", showStaffTag: false },
        },
      }),
    );
    await settle();
    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: false }),
    );
    await settle();
    expect(tagOf("me")).toBeNull();
  });

  it("keeps the tag off rows loaded while it was hidden, even after signing out", async () => {
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: {
          player: { publicId: "me", staffRole: "mod", showStaffTag: false },
        },
      }),
    );
    // The board's cached rows still carry the tag.
    await list.loadPlayerLeaderboard(true);
    await settle();
    expect(tagOf("me")).toBeNull();
    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: false }),
    );
    await settle();
    expect(tagOf("me")).toBeNull();
  });

  it("knows a save confirmed before it connected, when the re-read failed", async () => {
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: {
          player: { publicId: "me", staffRole: "mod", showStaffTag: true },
        },
      }),
    );
    announceStaffTagSaved({ publicId: "me", showStaffTag: false });
    list.remove();
    list = document.createElement(
      "leaderboard-player-list",
    ) as LeaderboardPlayerList;
    list.rankedType = RankedType.OneVOne as LeaderboardPlayerList["rankedType"];
    document.body.appendChild(list);
    await list.loadPlayerLeaderboard(true);
    await settle();
    expect(tagOf("me")).toBeNull();
  });
});
