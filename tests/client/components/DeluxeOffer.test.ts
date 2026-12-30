import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../src/client/components/deluxe/DeluxeOffer";
import type { DeluxeOffer } from "../../../src/client/components/deluxe/DeluxeOffer";
import { hideFloatingTooltip } from "../../../src/client/components/FloatingTooltip";

const track = vi.hoisted(() => vi.fn());
vi.mock("../../../src/client/tracking/Analytics", () => ({
  analytics: () => ({ track }),
  analyticsPlatform: () => "web",
}));

const userMe = vi.hoisted(() => ({
  last: null as { response: unknown } | null,
}));
vi.mock("../../../src/client/UserMeBroadcast", () => ({
  lastUserMeResponse: () => userMe.last,
  whenUserMeKnown: (run: (response: unknown) => void) => {
    if (userMe.last !== null) run(userMe.last.response);
    else
      document.addEventListener(
        "userMeResponse",
        (e) => run((e as CustomEvent).detail),
        { once: true },
      );
  },
}));

// An account that owns the game on Steam, without the editor.
const ownsGame = { player: { scenarioEditor: false }, steamLicence: true };

// The account answers, as Main broadcasts it.
function answer(response: unknown) {
  userMe.last = { response };
  document.dispatchEvent(
    new CustomEvent("userMeResponse", { detail: response }),
  );
}

// jsdom has no IntersectionObserver: each one made reports `entry` at once,
// as a real one first reports what is on screen.
let entry: Partial<IntersectionObserverEntry>;
const inView = {
  intersectionRatio: 1,
  boundingClientRect: { width: 300, height: 120 } as DOMRectReadOnly,
};

beforeEach(() => {
  entry = inView;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private off = false;
      constructor(private readonly seen: IntersectionObserverCallback) {}
      observe() {
        queueMicrotask(() => {
          if (this.off) return;
          this.seen(
            [entry as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
        });
      }
      disconnect() {
        this.off = true;
      }
    },
  );
});

afterEach(() => {
  hideFloatingTooltip();
  document.body.innerHTML = "";
  userMe.last = null;
  track.mockClear();
  vi.unstubAllGlobals();
});

async function mount(
  variant: DeluxeOffer["variant"] = "card",
): Promise<DeluxeOffer> {
  const el = document.createElement("deluxe-offer");
  el.placement = "scenario_offer";
  el.variant = variant;
  document.body.appendChild(el);
  await el.updateComplete;
  await Promise.resolve();
  return el;
}

const impressions = () =>
  track.mock.calls.filter(([e]) => e.event === "editor_cta_impression");
const clicks = () =>
  track.mock.calls.filter(([e]) => e.event === "editor_cta_click");

describe("<deluxe-offer>", () => {
  it("counts itself seen once, for the player's own audience", async () => {
    userMe.last = { response: false };
    const el = await mount();
    expect(impressions()).toEqual([
      [
        {
          event: "editor_cta_impression",
          placement: "scenario_offer",
          variant: "game_store",
        },
      ],
    ]);
    // Another answer from the account doesn't count it again.
    answer(false);
    await Promise.resolve();
    expect(impressions()).toHaveLength(1);
    expect(el.isConnected).toBe(true);
  });

  it("waits for the account before counting an offer already in view", async () => {
    await mount();
    expect(impressions()).toEqual([]);
    // It answers: the player owns the game. Nothing was handed to the offer.
    answer(ownsGame);
    await Promise.resolve();
    expect(impressions()).toEqual([
      [
        {
          event: "editor_cta_impression",
          placement: "scenario_offer",
          variant: "deluxe_store",
        },
      ],
    ]);
  });

  it("counts a click before the account answers once it does, as theirs", async () => {
    const el = await mount();
    const link = el.querySelector<HTMLAnchorElement>("[data-deluxe-store]")!;
    link.addEventListener("click", (e) => e.preventDefault());
    link.click();
    expect(clicks()).toEqual([]);
    answer(ownsGame);
    expect(clicks()).toEqual([
      [
        {
          event: "editor_cta_click",
          placement: "scenario_offer",
          variant: "deluxe_store",
        },
      ],
    ]);
  });

  it("drops a click before the account answers if it says they have the editor", async () => {
    const el = await mount();
    const link = el.querySelector<HTMLAnchorElement>("[data-deluxe-store]")!;
    link.addEventListener("click", (e) => e.preventDefault());
    link.click();
    // A Deluxe owner on the web: the offer isn't theirs, and goes.
    answer({ player: { scenarioEditor: true }, steamLicence: true });
    await Promise.resolve();
    expect(clicks()).toEqual([]);
    expect(impressions()).toEqual([]);
  });

  it("never counts a box with no size, which reads as wholly in view", async () => {
    userMe.last = { response: false };
    entry = {
      intersectionRatio: 1,
      boundingClientRect: { width: 0, height: 0 } as DOMRectReadOnly,
    };
    await mount();
    expect(impressions()).toEqual([]);
  });

  it("is a region on its own, and a group in the drawer", async () => {
    expect((await mount()).querySelector("section")!.getAttribute("role")).toBe(
      "region",
    );
    expect(
      (await mount("drawer")).querySelector("section")!.getAttribute("role"),
    ).toBe("group");
  });

  describe("a bonus", () => {
    const tooltip = () => document.querySelector("[role=tooltip]");
    const pointer = (el: Element, type: string, pointerType: string) =>
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType }));
    // A click as a press makes it, with its count; a key's has none.
    const press = (el: Element, pointerType: string) => {
      pointer(el, "pointerdown", pointerType);
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    };
    beforeEach(() => {
      // jsdom has no layout: the bonus has a box, so its tooltip stays.
      vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
        {},
      ] as unknown as DOMRectList);
    });
    afterEach(() => vi.restoreAllMocks());

    const caps = async () =>
      (await mount()).querySelector<HTMLButtonElement>(
        "[data-deluxe-bonus=caps]",
      )!;

    it("is a button named by its text and described by its tooltip", async () => {
      const bonus = await caps();
      expect(bonus.tagName).toBe("BUTTON");
      expect(bonus.type).toBe("button");
      const tip = document.getElementById(
        bonus.getAttribute("aria-describedby")!,
      )!;
      expect(tip.hidden).toBe(true);
      expect(tip.textContent).toBe("deluxe_offer.caps_tip");
      // Two offers on a page don't share ids.
      const other = await mount();
      expect(
        other
          .querySelector("[data-deluxe-bonus=caps]")!
          .getAttribute("aria-describedby"),
      ).not.toBe(bonus.getAttribute("aria-describedby"));
    });

    it("toggles its tooltip on a tap, which a touch's pointerleave leaves be", async () => {
      const bonus = await caps();
      pointer(bonus, "pointerenter", "touch");
      expect(tooltip()).toBeNull();
      press(bonus, "touch");
      pointer(bonus, "pointerleave", "touch");
      expect(tooltip()?.textContent?.trim()).toBe("deluxe_offer.caps_tip");
      press(bonus, "touch");
      expect(tooltip()).toBeNull();
    });

    it("shows it on hover, and a mouse's click leaves it showing", async () => {
      const bonus = await caps();
      pointer(bonus, "pointerenter", "mouse");
      expect(tooltip()).not.toBeNull();
      press(bonus, "mouse");
      expect(tooltip()).not.toBeNull();
    });

    it("keeps the tooltip a hover showed when focus leaves another bonus", async () => {
      const el = await mount();
      const xp = el.querySelector<HTMLButtonElement>("[data-deluxe-bonus=xp]")!;
      const caps = el.querySelector<HTMLButtonElement>(
        "[data-deluxe-bonus=caps]",
      )!;
      xp.focus();
      pointer(caps, "pointerenter", "mouse");
      // A click on caps moves focus off xp.
      caps.focus();
      expect(tooltip()?.textContent?.trim()).toBe("deluxe_offer.caps_tip");
    });

    it("toggles it on Enter", async () => {
      const bonus = await caps();
      bonus.dispatchEvent(
        new MouseEvent("click", { bubbles: true, detail: 0 }),
      );
      expect(tooltip()).not.toBeNull();
      bonus.dispatchEvent(
        new MouseEvent("click", { bubbles: true, detail: 0 }),
      );
      expect(tooltip()).toBeNull();
    });
  });
});
