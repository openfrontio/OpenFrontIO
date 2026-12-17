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

import type { Progress, UserMeResponse } from "@openfront/shared/ApiSchemas";
import { NavAccountMenu } from "../../src/client/components/NavAccountMenu";

const AT_100: Progress = {
  prestige: 0,
  level: 100,
  xpInLevel: 0,
  xpForNext: 0,
  lifetimeXp: 60_000,
  legend: false,
  canPrestige: true,
};

function userMe(progress: Progress): UserMeResponse {
  return {
    user: { email: "wonder@example.com" },
    player: { publicId: "wonder", progress },
  } as unknown as UserMeResponse;
}

describe("nav-account-menu Prestige", () => {
  let el: NavAccountMenu;

  beforeEach(() => {
    if (!customElements.get("nav-account-menu")) {
      customElements.define("nav-account-menu", NavAccountMenu);
    }
  });

  afterEach(() => {
    el?.remove();
    history.replaceState(null, "", window.location.pathname);
  });

  async function mount(
    progress: Progress,
    variant: "desktop" | "mobile" = "desktop",
  ): Promise<void> {
    el = document.createElement("nav-account-menu") as NavAccountMenu;
    el.variant = variant;
    document.body.appendChild(el);
    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: userMe(progress) }),
    );
    await el.updateComplete;
  }

  async function openMenu(): Promise<void> {
    el.querySelector<HTMLButtonElement>("[data-account-trigger]")!.click();
    await el.updateComplete;
  }

  const item = (key: string) =>
    document.body.querySelector<HTMLButtonElement>(`[data-menu-item="${key}"]`);

  for (const variant of ["desktop", "mobile"] as const) {
    it(`marks the ${variant} trigger while Prestige is waiting`, async () => {
      await mount(AT_100, variant);
      expect(el.querySelector("[data-account-prestige-dot]")).not.toBeNull();
      expect(
        el.querySelector("[data-account-trigger]")!.getAttribute("aria-label"),
      ).toContain("nav_account_menu.prestige_ready");
    });
  }

  it("heads the menu with Prestige, which opens the Account page's confirmation", async () => {
    await mount(AT_100);
    await openMenu();
    const items = [
      ...document.body.querySelectorAll<HTMLElement>("[data-menu-item]"),
    ];
    expect(items[0].dataset.menuItem).toBe("prestige");
    item("prestige")!.click();
    expect(window.location.hash).toBe("#modal=account&prestige=1");
  });

  it("offers nothing to a player who can't prestige", async () => {
    await mount({
      ...AT_100,
      level: 42,
      xpInLevel: 10,
      xpForNext: 500,
      canPrestige: false,
    });
    expect(el.querySelector("[data-account-prestige-dot]")).toBeNull();
    await openMenu();
    expect(item("view-account")).not.toBeNull();
    expect(item("prestige")).toBeNull();
  });
});
