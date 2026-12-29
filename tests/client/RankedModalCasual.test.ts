import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getUserMe = vi.fn<() => Promise<UserMeResponse | false>>();
const fetchCasualHours = vi.fn();
const fetchRankedSeason = vi.fn(async (): Promise<unknown> => null);

vi.mock("../../src/client/Api", () => ({
  getUserMe: () => getUserMe(),
  fetchCasualHours: () => fetchCasualHours(),
  fetchRankedSeason: () => fetchRankedSeason(),
}));

vi.mock("../../src/client/Auth", () => ({
  userAuth: vi.fn(async () => ({ jwt: "token" })),
}));

vi.mock("../../src/client/TerrainMapFileLoader", () => ({
  terrainMapFileLoader: { getMapData: vi.fn() },
}));

const translateText = vi.fn((key: string, params?: Record<string, unknown>) =>
  params ? `${key}:${JSON.stringify(params)}` : key,
);
vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, unknown>) =>
    translateText(key, params),
  getMapName: vi.fn(),
  getModifierLabels: vi.fn(() => []),
}));

import { RankedModal } from "../../src/client/components/RankedModal";

const NOW = new Date("2026-12-14T08:40:00Z");

function userMe(): UserMeResponse {
  return {
    user: { email: "player@example.com" },
    player: {
      publicId: "player-id",
      adfree: false,
      unlimitedRanked: false,
      canCreatePublicLobbies: false,
      achievements: { singleplayerMap: [], player: [] },
      friends: [],
      subscription: null,
      trustTier: "trusted",
    },
  } as unknown as UserMeResponse;
}

describe("RankedModal casual queues", () => {
  let modal: RankedModal;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    getUserMe.mockReset();
    fetchCasualHours.mockReset();
    getUserMe.mockResolvedValue(userMe());
    modal = new RankedModal();
    document.body.appendChild(modal);
  });

  afterEach(() => {
    modal.remove();
    vi.useRealTimers();
  });

  async function open(): Promise<HTMLButtonElement[]> {
    modal.open();
    await vi.waitFor(() => expect(fetchCasualHours).toHaveBeenCalled());
    await vi.waitFor(async () => {
      await modal.updateComplete;
      expect(modal.querySelectorAll("[data-casual]")).toHaveLength(2);
    });
    return [...modal.querySelectorAll<HTMLButtonElement>("[data-casual]")];
  }

  it("disables the casual cards while closed and says when they open", async () => {
    fetchCasualHours.mockResolvedValue({
      open: false,
      opensAt: "2026-12-14T12:00:00.000Z",
      closesAt: null,
    });
    const cards = await open();
    for (const card of cards) {
      expect(card.disabled).toBe(true);
      expect(card.textContent).toContain(
        'ranked_modal.casual_opens_in:{"time":"ranked_modal.wait_hours_minutes:{\\"h\\":3,\\"m\\":20}"}',
      );
    }
  });

  it("opens the casual 1v1 queue while open", async () => {
    fetchCasualHours.mockResolvedValue({
      open: true,
      opensAt: null,
      closesAt: "2026-12-14T22:00:00.000Z",
    });
    const opened = vi.fn();
    document.addEventListener("open-matchmaking", opened);
    const [oneVone] = await open();
    expect(oneVone.disabled).toBe(false);
    expect(oneVone.textContent).toContain("ranked_modal.casual_open_until");
    oneVone.click();
    await vi.waitFor(() => expect(opened).toHaveBeenCalled());
    expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({
      mode: "casual1v1",
    });
    document.removeEventListener("open-matchmaking", opened);
  });

  it("names the current season and the days left", async () => {
    fetchCasualHours.mockResolvedValue(null);
    fetchRankedSeason.mockResolvedValueOnce({
      number: 2,
      startDate: "2026-12-14",
      endDate: "2027-03-13",
    });
    await open();
    await vi.waitFor(async () => {
      await modal.updateComplete;
      expect(modal.querySelector("[data-season-line]")?.textContent).toContain(
        // The API's season 2 is the first after the Beta season.
        `ranked_modal.season_time_left:${JSON.stringify({
          season: 'season_names.season:{"n":1}',
          days: 89,
        })}`,
      );
    });
  });

  it("treats unknown hours as closed", async () => {
    fetchCasualHours.mockResolvedValue(null);
    const cards = await open();
    expect(cards.every((c) => c.disabled)).toBe(true);
  });

  it("ignores hours from an earlier opening that answer late", async () => {
    let late!: (hours: unknown) => void;
    fetchCasualHours.mockReturnValueOnce(new Promise((r) => (late = r)));
    modal.open();
    await vi.waitFor(() => expect(fetchCasualHours).toHaveBeenCalledTimes(1));
    modal.close();
    fetchCasualHours.mockResolvedValue({
      open: false,
      opensAt: "2026-12-14T12:00:00.000Z",
      closesAt: null,
    });
    const cards = await open();
    late({ open: true, opensAt: null, closesAt: "2026-12-14T22:00:00.000Z" });
    await new Promise((r) => setTimeout(r, 0));
    await modal.updateComplete;
    expect(cards.every((c) => c.disabled)).toBe(true);
  });
});
