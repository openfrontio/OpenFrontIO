import { EventBus } from "@openfront/shared/EventBus";
import { afterEach, describe, expect, it } from "vitest";
import {
  GameLeftSidebar,
  LeaderboardVisibleEvent,
} from "../../src/client/hud/layers/GameLeftSidebar";

describe("GameLeftSidebar LeaderboardVisibleEvent", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("emits when the leaderboard opens and closes, once per change", async () => {
    const eventBus = new EventBus();
    const seen: boolean[] = [];
    eventBus.on(LeaderboardVisibleEvent, (e) => seen.push(e.visible));

    const sidebar = new GameLeftSidebar();
    sidebar.eventBus = eventBus;
    document.body.appendChild(sidebar);
    await sidebar.updateComplete;
    expect(seen).toEqual([]);

    const s = sidebar as unknown as { isPlayerStatsShown: boolean };
    s.isPlayerStatsShown = true;
    await sidebar.updateComplete;
    sidebar.requestUpdate();
    await sidebar.updateComplete;
    s.isPlayerStatsShown = false;
    await sidebar.updateComplete;

    expect(seen).toEqual([true, false]);
  });
});
