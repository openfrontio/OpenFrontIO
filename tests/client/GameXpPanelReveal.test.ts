import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));

import type { GameXpEligible } from "@openfront/shared/ApiSchemas";
import "../../src/client/components/GameXpPanel";
import type { GameXpPanel } from "../../src/client/components/GameXpPanel";

const data: GameXpEligible = {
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
  before: { prestige: 0, level: 4, xpInLevel: 100, xpForNext: 400 },
  after: {
    prestige: 0,
    level: 4,
    xpInLevel: 270,
    xpForNext: 400,
    lifetimeXp: 2000,
    legend: false,
    canPrestige: false,
  },
  levelsReached: [],
};

describe("game-xp-panel reveal polish", () => {
  let panel: GameXpPanel;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    panel?.remove();
    vi.useRealTimers();
  });

  async function mount(view: GameXpPanel["view"]): Promise<void> {
    panel = document.createElement("game-xp-panel") as GameXpPanel;
    panel.view = view;
    document.body.appendChild(panel);
    await panel.updateComplete;
  }

  async function step(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    await panel.updateComplete;
  }

  const fill = () => panel.querySelector<HTMLElement>("[data-xp-bar-fill]")!;

  it("lights the bar's leading edge only while it fills", async () => {
    await mount({ kind: "result", data });
    expect(fill().classList.contains("xp-bar-filling")).toBe(false);
    // Into the first source's climb.
    let filling = false;
    for (let i = 0; i < 40 && !filling; i++) {
      await step(25);
      filling = fill().classList.contains("xp-bar-filling");
    }
    expect(filling).toBe(true);
    // The fill and its edge move together: the class rides with the width
    // transition.
    expect(fill().classList.contains("transition-[width]")).toBe(true);
    // Once the reveal is over, the bar rests without it.
    await step(20_000);
    expect(panel.querySelector("[data-xp-revealing]")).toBeNull();
    expect(fill().classList.contains("xp-bar-filling")).toBe(false);
  });

  it("draws the edge and sheen as pseudo-elements, off under reduced motion", async () => {
    await mount({ kind: "result", data });
    const css = panel.querySelector("style")!.textContent!;
    expect(css).toContain(".xp-bar-filling::after");
    expect(css).toContain(".xp-bar-filling::before");
    // The sheen moves by transform, not by background-position.
    const sheen = css.slice(css.indexOf("@keyframes xp-bar-sheen"));
    expect(sheen.slice(0, sheen.indexOf("}") + 1)).toContain("transform");
    expect(css).toContain(
      ":where(:root.reduce-motion) [data-xp-panel] .xp-bar-filling::before",
    );
    expect(css).toContain(
      ":where(:root.reduce-motion) [data-xp-panel] .xp-bar-filling::after",
    );
  });

  it("holds the calculating spinner still under reduced motion", async () => {
    await mount({ kind: "calculating" });
    const spinner = panel.querySelector(".animate-spin")!;
    expect(spinner.classList.contains("motion-reduce:animate-none")).toBe(true);
  });

  describe("the Caps booster's line", () => {
    async function finish(): Promise<void> {
      for (
        let i = 0;
        i < 200 && panel.querySelector("[data-xp-revealing]");
        i++
      ) {
        await step(100);
      }
    }

    it("says what a Caps booster added to the win, once the reveal is over", async () => {
      await mount({
        kind: "result",
        data: { ...data, capsBooster: { baseCaps: "250", bonusCaps: "250" } },
      });
      const slot = () =>
        panel
          .querySelector("[data-xp-caps-booster]")
          ?.closest("[data-xp-collapsible]")
          ?.getAttribute("data-xp-collapsible");
      // Its space stays shut until the reveal is over.
      expect(slot()).toBe("closed");
      await finish();
      expect(slot()).toBe("open");
      const line = panel.querySelector("[data-xp-caps-booster]")!;
      expect(line.textContent).toContain(
        'progression.caps_booster_line:{"caps":"250","multiplier":"2"}',
      );
      expect(line.className).toContain("text-amber-300");
    });

    it("shows nothing for a game without one", async () => {
      await mount({ kind: "result", data });
      await finish();
      expect(panel.querySelector("[data-xp-caps-booster]")).toBeNull();
    });
  });

  describe("the XP booster's colours", () => {
    const boosted: GameXpEligible = {
      ...data,
      breakdown: {
        ...data.breakdown,
        boosterPermille: 2000,
        boosterXp: 170,
        total: 340,
      },
    };

    async function finish(): Promise<void> {
      for (
        let i = 0;
        i < 200 && panel.querySelector("[data-xp-revealing]");
        i++
      ) {
        await step(100);
      }
    }

    it("draws the booster line in Malibu Blue and Aquarius", async () => {
      await mount({ kind: "result", data: boosted });
      await finish();
      expect(
        panel
          .querySelector('[data-xp-multiplier="booster"]')
          ?.getAttribute("style"),
      ).toBe("--accent-a: #0084d1; --accent-b: #3fa9f5");
      // With no subscription tier, the panel takes the booster's blues too.
      expect(
        panel.querySelector("[data-xp-panel]")?.getAttribute("style"),
      ).toBe("--accent-a: #0084d1; --accent-b: #3fa9f5");
    });

    // Every style each multiplier's caption wore, from slam-in to hold.
    async function captionStyles(
      breakdown: Partial<GameXpEligible["breakdown"]>,
    ): Promise<Record<string, (string | null)[]>> {
      await mount({
        kind: "result",
        data: {
          ...boosted,
          breakdown: { ...boosted.breakdown, ...breakdown },
        },
      });
      const seen: Record<string, Set<string | null>> = {};
      for (
        let i = 0;
        i < 800 && panel.querySelector("[data-xp-revealing]");
        i++
      ) {
        const el = panel.querySelector("[data-xp-caption] .xp-bonus-text");
        if (el !== null) {
          (seen[el.textContent!.trim()] ??= new Set()).add(
            el.getAttribute("style"),
          );
        }
        await step(25);
      }
      return Object.fromEntries(
        Object.entries(seen).map(([text, styles]) => [text, [...styles]]),
      );
    }

    it("keeps each caption in its own colours throughout, whatever the panel wears", async () => {
      const styles = Object.values(
        await captionStyles({
          gamePermille: 1500,
          subscriberPermille: 2000,
          total: 1020,
        }),
      );
      // One look per caption: the game's bonus in the default lime, the
      // tier's gold, the booster's blues.
      expect(styles).toEqual([
        ["--accent-a: initial; --accent-b: initial"],
        ["--accent-a: #ffc713; --accent-b: #ffde90"],
        ["--accent-a: #0084d1; --accent-b: #3fa9f5"],
      ]);
    });

    it("keeps a subscriber's tier colours on the panel when both apply", async () => {
      await mount({
        kind: "result",
        data: {
          ...boosted,
          breakdown: {
            ...boosted.breakdown,
            subscriberPermille: 2000,
            total: 680,
          },
        },
      });
      await finish();
      expect(
        panel.querySelector("[data-xp-panel]")?.getAttribute("style"),
      ).toBe("--accent-a: #ffc713; --accent-b: #ffde90");
    });
  });
});
