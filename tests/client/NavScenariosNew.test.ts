import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../src/client/components/DesktopNavBar";
import "../../src/client/components/MobileNavBar";
import { markFeatureSeen } from "../../src/client/NewFeatures";

// jsdom has no ResizeObserver, and the mobile top bar shares a subtree with
// <steam-wishlist>, which constructs one on first update.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

type Mountable = HTMLElement & { updateComplete: Promise<unknown> };

async function mount(tag: string): Promise<Mountable> {
  const el = document.createElement(tag) as Mountable;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

const scenariosItem = (root: ParentNode) =>
  root.querySelector<HTMLElement>('.nav-menu-item[data-page="page-scenarios"]');
const badge = (root: ParentNode) => root.querySelector("[data-new-badge]");

for (const tag of ["desktop-nav-bar", "mobile-nav-bar"]) {
  describe(`${tag} Scenarios item`, () => {
    beforeEach(() => {
      document.body.innerHTML = "";
      localStorage.clear();
      window.currentPageId = "page-play";
    });

    afterEach(() => localStorage.clear());

    it("routes to the scenario browser, kept off game portals", async () => {
      const bar = await mount(tag);
      const item = scenariosItem(bar)!;
      expect(item).not.toBeNull();
      expect(item.getAttribute("data-i18n")).toBe("main.scenarios");
      expect(item.closest(".no-game-portal")).not.toBeNull();
    });

    it("says New until the browser is opened", async () => {
      const bar = await mount(tag);
      expect(badge(bar)).not.toBeNull();

      // The browser marks it seen when it opens.
      markFeatureSeen("scenarios");
      await bar.updateComplete;
      expect(badge(bar)).toBeNull();

      // And it stays gone on the next page load.
      bar.remove();
      expect(badge(await mount(tag))).toBeNull();
    });

    it("clears when another tab opens the browser", async () => {
      const bar = await mount(tag);
      localStorage.setItem("scenarios-seen", "1");
      window.dispatchEvent(
        new StorageEvent("storage", { key: "scenarios-seen" }),
      );
      await bar.updateComplete;
      expect(badge(bar)).toBeNull();
    });
  });
}

describe("NewFeatures", () => {
  it("counts as seen for the rest of the page when storage won't keep it", async () => {
    // A fresh module: what it remembers for the page outlives a test.
    vi.resetModules();
    localStorage.clear();
    const features = await import("../../src/client/NewFeatures");
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    const seen = vi.fn();
    document.addEventListener(features.FEATURE_SEEN, seen);
    try {
      expect(features.featureSeen("scenario-editor")).toBe(false);
      features.markFeatureSeen("scenario-editor");
      expect(seen).toHaveBeenCalledOnce();
      expect(features.featureSeen("scenario-editor")).toBe(true);
      expect(features.featureSeen("scenarios")).toBe(false);
    } finally {
      setItem.mockRestore();
      document.removeEventListener(features.FEATURE_SEEN, seen);
    }
  });
});
