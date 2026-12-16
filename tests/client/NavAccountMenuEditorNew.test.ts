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
import { markScenarioEditorSeen } from "../../src/client/scenario/ScenarioEditorRoute";

function userMe(scenarioEditor: boolean): UserMeResponse {
  return {
    user: { email: "player@example.com" },
    player: { publicId: "p", scenarioEditor },
  } as unknown as UserMeResponse;
}

describe("nav-account-menu scenario editor '!'", () => {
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
  const editorItem = () =>
    document.body.querySelector<HTMLElement>(
      '[data-menu-item="scenario-editor"]',
    );

  for (const variant of ["desktop", "mobile"] as const) {
    it(`marks the ${variant} trigger and the menu entry until the editor is opened`, async () => {
      await mount(true, variant);
      expect(trigger().querySelector("[data-new-mark]")).not.toBeNull();
      expect(trigger().getAttribute("aria-label")).toContain(
        "nav_account_menu.scenario_editor_new",
      );
      trigger().click();
      await el.updateComplete;
      expect(editorItem()!.querySelector("[data-new-mark]")).not.toBeNull();

      // The editor modal marks it seen when it opens.
      markScenarioEditorSeen();
      await el.updateComplete;
      expect(trigger().querySelector("[data-new-mark]")).toBeNull();
      expect(trigger().getAttribute("aria-label")).not.toContain(
        "scenario_editor_new",
      );
      expect(editorItem()!.querySelector("[data-new-mark]")).toBeNull();
    });
  }

  it("stays gone once the editor has been opened on this device", async () => {
    markScenarioEditorSeen();
    await mount(true);
    expect(trigger().querySelector("[data-new-mark]")).toBeNull();
    trigger().click();
    await el.updateComplete;
    expect(editorItem()!.querySelector("[data-new-mark]")).toBeNull();
  });

  it("clears when another tab opens the editor", async () => {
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
    const route = await import("../../src/client/scenario/ScenarioEditorRoute");
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    const seen = vi.fn();
    document.addEventListener(route.SCENARIO_EDITOR_SEEN, seen);
    try {
      expect(route.scenarioEditorSeen()).toBe(false);
      route.markScenarioEditorSeen();
      expect(seen).toHaveBeenCalledOnce();
      expect(route.scenarioEditorSeen()).toBe(true);
    } finally {
      setItem.mockRestore();
      document.removeEventListener(route.SCENARIO_EDITOR_SEEN, seen);
    }
  });

  it("isn't shown to a player the editor isn't offered to", async () => {
    await mount(false);
    expect(trigger().querySelector("[data-new-mark]")).toBeNull();
    delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
    el.remove();
    await mount(true);
    expect(trigger().querySelector("[data-new-mark]")).toBeNull();
  });
});
