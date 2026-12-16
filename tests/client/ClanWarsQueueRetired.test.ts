import {
  GameMode,
  GameType,
  RankedType,
} from "@openfront/engine-api/game/GameTypes";
import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Clan Wars is retired: its games, stats and ratings stay, but a player has no
// way into the queue. One test per way in there used to be.

vi.mock("../../src/client/Api", () => ({
  getUserMe: vi.fn(
    async () =>
      ({
        user: { email: "player@example.com" },
        player: { publicId: "player-id", trustTier: "trusted" },
      }) as unknown as UserMeResponse,
  ),
  // Open, so every card in the menu can be clicked.
  fetchCasualHours: async () => ({
    open: true,
    opensAt: null,
    closesAt: "2026-12-16T22:00:00Z",
  }),
  fetchCurrentSeason: async () => null,
}));

vi.mock("../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Auth")>()),
  userAuth: async () => ({ jwt: "token" }),
}));

vi.mock("../../src/client/Utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Utils")>()),
  translateText: (key: string) => key,
}));

import { RankedModal } from "../../src/client/components/RankedModal";
import "../../src/client/hud/layers/WinModal";
import type { WinModal } from "../../src/client/hud/layers/WinModal";
import { consumeRequeueUrl } from "../../src/client/RequeueUrl";
import type { GameView } from "../../src/client/view";

// jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

describe("the retired Clan Wars queue", () => {
  const openMatchmaking = vi.fn();

  beforeEach(() => {
    openMatchmaking.mockReset();
    document.addEventListener("open-matchmaking", openMatchmaking);
  });

  afterEach(() => {
    document.removeEventListener("open-matchmaking", openMatchmaking);
    document.body.replaceChildren();
  });

  it("can't be opened from the ranked menu", async () => {
    const modal = new RankedModal();
    document.body.appendChild(modal);
    modal.open();
    const cards = () => [
      ...modal.querySelectorAll<HTMLButtonElement>(
        "button:has([data-trust]):not([disabled])",
      ),
    ];
    await vi.waitFor(() => expect(cards()).toHaveLength(4));

    for (const card of cards()) card.click();
    await vi.waitFor(() => expect(openMatchmaking).toHaveBeenCalledTimes(4));
    expect(openMatchmaking.mock.calls.map(([e]) => e.detail.mode)).toEqual([
      "1v1",
      "2v2",
      "casual1v1",
      "casual2v2",
    ]);
  });

  it("can't be opened from a ?requeue=clanwars link", () => {
    const replaceUrl = vi.fn();
    expect(
      consumeRequeueUrl(
        { search: "?requeue=clanwars", pathname: "/", hash: "" },
        replaceUrl,
      ),
    ).toBeNull();
    expect(replaceUrl).toHaveBeenCalledWith("/");
  });

  it("can't be opened from the win screen", async () => {
    const shownAfter = async (rankedType: RankedType) => {
      const modal = document.createElement("win-modal") as WinModal;
      modal.game = {
        config: () => ({
          gameConfig: () => ({
            rankedType,
            matchmade: true,
            gameMode: GameMode.Team,
            gameType: GameType.Public,
          }),
          isReplay: () => false,
        }),
        myPlayer: () => null,
        inSpawnPhase: () => false,
        elapsedGameSeconds: () => 600,
        playerViews: () => [],
      } as unknown as GameView;
      document.body.appendChild(modal);
      await modal.show();
      await modal.updateComplete;
      return modal.querySelector('[data-win-action="requeue"]');
    };

    // 2v2 shows the button, so its absence below means something.
    expect(await shownAfter(RankedType.TwoVTwo)).not.toBeNull();
    expect(await shownAfter(RankedType.ClanWars)).toBeNull();
  });
});
