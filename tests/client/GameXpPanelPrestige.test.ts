import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));

import type { GameXpEligible } from "@openfront/shared/ApiSchemas";
import "../../src/client/components/GameXpPanel";
import type { GameXpPanel } from "../../src/client/components/GameXpPanel";

// A game played at level 100 before prestiging: the XP only adds to the
// lifetime total.
const AT_100: GameXpEligible = {
  gameId: "g1",
  eligible: true,
  breakdown: {
    leftEarly: false,
    played: 50,
    time: 20,
    placement: 0,
    win: 100,
    firstGame: 0,
    feats: 0,
    subtotal: 170,
    gamePermille: 1000,
    subscriberPermille: 1000,
    total: 170,
  },
  before: { prestige: 0, level: 100, xpInLevel: 0, xpForNext: 0 },
  after: {
    prestige: 0,
    level: 100,
    xpInLevel: 0,
    xpForNext: 0,
    lifetimeXp: 60_000,
    legend: false,
    canPrestige: true,
  },
  levelsReached: [],
};

describe("game-xp-panel Prestige prompt", () => {
  let panel: GameXpPanel;

  afterEach(() => {
    panel?.remove();
    vi.useRealTimers();
  });

  // Mounted with the reveal skipped, as it rests once played.
  async function mount(view: GameXpPanel["view"]): Promise<void> {
    panel = document.createElement("game-xp-panel") as GameXpPanel;
    panel.view = view;
    document.body.appendChild(panel);
    await panel.updateComplete;
    (panel as unknown as { skipReveal(): void }).skipReveal();
    await panel.updateComplete;
  }

  const prompt = () => panel.querySelector("[data-xp-prestige]");

  it("offers Prestige at level 100 with ranks left", async () => {
    await mount({ kind: "result", data: AT_100 });
    expect(prompt()?.textContent).toContain("progression.prestige_waiting");
    // The bar's empty end shows the rank Prestige leads to.
    const emblem = panel.querySelector("[data-xp-next-rank] level-badge") as
      | (HTMLElement & { level: number; prestige: number })
      | null;
    expect(emblem?.level).toBe(1);
    expect(emblem?.prestige).toBe(1);
    const open = vi.fn();
    panel.openPrestige = open;
    panel
      .querySelector<HTMLButtonElement>("[data-xp-prestige-button]")!
      .click();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("stays hidden until the reveal has played", async () => {
    vi.useFakeTimers();
    panel = document.createElement("game-xp-panel") as GameXpPanel;
    panel.view = { kind: "result", data: AT_100 };
    document.body.appendChild(panel);
    await panel.updateComplete;
    expect(
      panel
        .querySelector("[data-xp-prestige]")
        ?.closest("[data-xp-collapsible]")
        ?.getAttribute("data-xp-collapsible"),
    ).toBe("closed");
    // The next rank's emblem waits for the prompt too.
    expect(panel.querySelector("[data-xp-next-rank]")).toBeNull();
    await vi.advanceTimersByTimeAsync(20_000);
    await panel.updateComplete;
    expect(
      prompt()
        ?.closest("[data-xp-collapsible]")
        ?.getAttribute("data-xp-collapsible"),
    ).toBe("open");
    // Then it pops once, and the press brightens once: no looping motion.
    const emblem = panel.querySelector("[data-xp-next-rank]")!;
    expect(emblem.classList.contains("xp-rank-in")).toBe(true);
    const press = panel.querySelector("[data-xp-prestige-button]")!;
    expect(press.classList.contains("xp-prestige-glint")).toBe(true);
    const css = panel.querySelector("style")!.textContent!;
    expect(css).not.toMatch(/xp-(rank-in|prestige-glint)[^}]*infinite/);
    expect(css).toContain(":where(:root.reduce-motion) .xp-rank-in");
    expect(css).toContain(":where(:root.reduce-motion) .xp-prestige-glint");
  });

  it("isn't offered below level 100, for a Legend, or on a provisional figure", async () => {
    await mount({
      kind: "result",
      data: {
        ...AT_100,
        after: {
          ...AT_100.after,
          level: 99,
          xpForNext: 900,
          canPrestige: false,
        },
      },
    });
    expect(prompt()).toBeNull();
    expect(panel.querySelector("[data-xp-next-rank]")).toBeNull();
    panel.remove();

    await mount({
      kind: "result",
      data: {
        ...AT_100,
        after: {
          ...AT_100.after,
          prestige: 10,
          legend: true,
          canPrestige: false,
        },
      },
    });
    expect(prompt()).toBeNull();
    panel.remove();

    await mount({
      kind: "provisional",
      confirming: false,
      provisional: {
        response: AT_100,
        teamWinPending: false,
        featsPending: false,
      },
    } as unknown as GameXpPanel["view"]);
    expect(prompt()).toBeNull();
  });
});
