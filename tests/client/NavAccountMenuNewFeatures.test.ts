import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Auth", () => ({ logOut: vi.fn() }));
vi.mock("../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: {
    isOnCrazyGames: () => false,
    getUserProfile: vi.fn(async () => null),
    showAuthPrompt: vi.fn(),
  },
}));
vi.mock("../../src/client/InGameModal", () => ({ showInGameConfirm: vi.fn() }));
vi.mock("../../src/client/Navigation", () => ({
  closeMobileSidebar: vi.fn(),
}));
vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
  copyToClipboard: vi.fn(),
  showToast: vi.fn(),
}));

import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { NavAccountMenu } from "../../src/client/components/NavAccountMenu";
import { markFeatureSeen } from "../../src/client/NewFeatures";

function userMe(scenarioEditor: boolean): UserMeResponse {
  return {
    user: { email: "player@example.com" },
    player: { publicId: "p", scenarioEditor },
  } as unknown as UserMeResponse;
}

describe("nav-account-menu New marks", () => {
  let el: NavAccountMenu;

  beforeEach(() => {
    if (!customElements.get("nav-account-menu")) {
      customElements.define("nav-account-menu", NavAccountMenu);
    }
    localStorage.clear();
    (window as { openfrontDesktop?: unknown }).openfrontDesktop = {
      steam: {},
    };
  });

  afterEach(() => {
    el?.remove();
    localStorage.clear();
    delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
  });

  async function mount(
    entitled: boolean,
    variant: "desktop" | "mobile" = "desktop",
  ): Promise<void> {
    el = document.createElement("nav-account-menu") as NavAccountMenu;
    el.variant = variant;
    document.body.appendChild(el);
    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: userMe(entitled) }),
    );
    await el.updateComplete;
  }

  const trigger = () =>
    el.querySelector<HTMLButtonElement>("[data-account-trigger]")!;
  const item = (key: string) =>
    document.body.querySelector<HTMLElement>(`[data-menu-item="${key}"]`);
  const editorItem = () => item("scenario-editor");

  for (const variant of ["desktop", "mobile"] as const) {
    it(`marks the ${variant} trigger and the menu entry until the editor is opened`, async () => {
      markFeatureSeen("scenarios");
      await mount(true, variant);
      expect(trigger().querySelector("[data-new-mark]")).not.toBeNull();
      expect(trigger().getAttribute("aria-label")).toContain(
        "nav_account_menu.scenario_editor_new",
      );
      trigger().click();
      await el.updateComplete;
      expect(editorItem()!.querySelector("[data-new-mark]")).not.toBeNull();

      // The editor modal marks it seen when it opens.
      markFeatureSeen("scenario-editor");
      await el.updateComplete;
      expect(trigger().querySelector("[data-new-mark]")).toBeNull();
      expect(trigger().getAttribute("aria-label")).not.toContain(
        "scenario_editor_new",
      );
      expect(editorItem()!.querySelector("[data-new-mark]")).toBeNull();
    });
  }

  it("stays gone once both have been opened on this device", async () => {
    markFeatureSeen("scenario-editor");
    markFeatureSeen("scenarios");
    await mount(true);
    expect(trigger().querySelector("[data-new-mark]")).toBeNull();
    trigger().click();
    await el.updateComplete;
    expect(editorItem()!.querySelector("[data-new-mark]")).toBeNull();
    expect(item("scenarios")!.querySelector("[data-new-mark]")).toBeNull();
  });

  it("marks Scenarios until the browser is opened, for players without the editor too", async () => {
    await mount(false);
    expect(trigger().querySelector("[data-new-mark]")).not.toBeNull();
    expect(trigger().getAttribute("aria-label")).toContain(
      "nav_account_menu.scenarios_new",
    );
    expect(trigger().getAttribute("aria-label")).not.toContain(
      "scenario_editor_new",
    );
    trigger().click();
    await el.updateComplete;
    expect(item("scenarios")!.querySelector("[data-new-mark]")).not.toBeNull();

    // The browser marks it seen when it opens.
    markFeatureSeen("scenarios");
    await el.updateComplete;
    expect(trigger().querySelector("[data-new-mark]")).toBeNull();
    expect(item("scenarios")!.querySelector("[data-new-mark]")).toBeNull();
  });

  it("keeps the dot while either is still new", async () => {
    await mount(true);
    markFeatureSeen("scenarios");
    await el.updateComplete;
    expect(trigger().querySelector("[data-new-mark]")).not.toBeNull();
    markFeatureSeen("scenario-editor");
    await el.updateComplete;
    expect(trigger().querySelector("[data-new-mark]")).toBeNull();
  });

  it("clears when another tab opens the editor", async () => {
    markFeatureSeen("scenarios");
    await mount(true);
    localStorage.setItem("scenario-editor-seen", "1");
    window.dispatchEvent(
      new StorageEvent("storage", { key: "scenario-editor-seen" }),
    );
    await el.updateComplete;
    expect(trigger().querySelector("[data-new-mark]")).toBeNull();
  });

  it("counts as seen for the rest of the page when storage won't keep it", async () => {
    // A fresh module: what it remembers for the page outlives a test.
    vi.resetModules();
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

  it("doesn't mark the editor for a player it isn't offered to", async () => {
    markFeatureSeen("scenarios");
    await mount(false);
    expect(trigger().querySelector("[data-new-mark]")).toBeNull();
    delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
    el.remove();
    await mount(true);
    expect(trigger().querySelector("[data-new-mark]")).toBeNull();
  });
});
