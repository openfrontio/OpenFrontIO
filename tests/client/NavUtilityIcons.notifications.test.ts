import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { closeMobileSidebar, markVersionSeen, notificationState } = vi.hoisted(
  () => ({
    closeMobileSidebar: vi.fn(),
    markVersionSeen: vi.fn(),
    notificationState: {
      hasNewVersion: true,
      requests: [
        {
          publicId: "friend.1234",
          username: "friend.1234",
          createdAt: "2026-10-02T12:00:00.000Z",
        },
      ],
    },
  }),
);

vi.mock("../../src/client/DesktopShell", () => ({
  desktopQuit: () => null,
  requestDesktopQuit: vi.fn(),
}));
vi.mock("../../src/client/Navigation", () => ({ closeMobileSidebar }));
vi.mock("../../src/client/Utils", () => ({
  getCurrentLanguage: () => "fr",
  translateText: (key: string, params?: Record<string, string | number>) => {
    if (key === "notifications.new_version") {
      return `Version ${params?.version} is now live!`;
    }
    return key;
  },
}));
vi.mock("../../src/client/components/NavNotificationsController", () => ({
  NavNotificationsController: class {
    currentVersion = () => "v9.9.9";
    friendRequests = () => notificationState.requests;
    hasNewVersion = () => notificationState.hasNewVersion;
    markVersionSeen = markVersionSeen;
    onHelpClick = vi.fn();
    onStoreClick = vi.fn();
    showBellDot = () =>
      notificationState.hasNewVersion || notificationState.requests.length > 0;
    showHelpDot = () => false;
  },
}));

import "../../src/client/components/NavUtilityIcons";

type Mountable = HTMLElement & {
  updateComplete: Promise<unknown>;
  requestUpdate: () => void;
};

async function mount(): Promise<Mountable> {
  const element = document.createElement("nav-utility-icons") as Mountable;
  document.body.appendChild(element);
  await element.updateComplete;
  return element;
}

function trigger(element: ParentNode): HTMLButtonElement {
  return element.querySelector<HTMLButtonElement>(
    "[data-notifications-trigger]",
  )!;
}

async function openMenu(element: Mountable): Promise<HTMLElement> {
  trigger(element).click();
  await element.updateComplete;
  return document.querySelector<HTMLElement>('[role="menu"]')!;
}

describe("nav notification menu", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    history.replaceState(null, "", window.location.pathname);
    notificationState.hasNewVersion = true;
    notificationState.requests = [
      {
        publicId: "friend.1234",
        username: "friend.1234",
        createdAt: "2026-10-02T12:00:00.000Z",
      },
    ];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("turns the bell into an accessible menu trigger instead of a News link", async () => {
    const element = await mount();
    const bell = trigger(element);

    expect(bell.hasAttribute("data-page")).toBe(false);
    expect(bell.getAttribute("aria-haspopup")).toBe("menu");
    expect(bell.getAttribute("aria-expanded")).toBe("false");

    const menu = await openMenu(element);

    expect(menu).not.toBeNull();
    expect(bell.getAttribute("aria-expanded")).toBe("true");
    // Looking at the list does not dismiss its version notification.
    expect(markVersionSeen).not.toHaveBeenCalled();
  });

  it("opens release notes and marks the version seen only when selected", async () => {
    const element = await mount();
    const menu = await openMenu(element);
    const versionRow = Array.from(menu.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Version v9.9.9 is now live!"),
    )!;

    versionRow.click();
    await element.updateComplete;

    expect(markVersionSeen).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe("#modal=news");
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("routes friend requests to the existing Friends tab", async () => {
    const element = await mount();
    const menu = await openMenu(element);
    const friendRow = Array.from(menu.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("friend"),
    )!;

    friendRow.click();
    await element.updateComplete;

    expect(window.location.hash).toBe("#modal=account&tab=friends");
    expect(markVersionSeen).not.toHaveBeenCalled();
    expect(closeMobileSidebar).toHaveBeenCalled();
  });

  it("formats request dates with the language selected in the app", async () => {
    const dateSpy = vi
      .spyOn(Date.prototype, "toLocaleDateString")
      .mockReturnValue("2 oct. 2026");
    const element = await mount();
    const menu = await openMenu(element);

    expect(menu.textContent).toContain("2 oct. 2026");
    expect(dateSpy).toHaveBeenCalledWith("fr", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  });

  it("closes when a game starts, since hiding the nav cannot reach its body portal", async () => {
    const element = await mount();
    const bell = trigger(element);
    await openMenu(element);
    expect(document.querySelector('[role="menu"]')).not.toBeNull();

    document.dispatchEvent(new CustomEvent("game-starting"));
    await element.updateComplete;

    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(bell.getAttribute("aria-expanded")).toBe("false");
  });

  it("closes on Escape and removes its body portal on disconnect", async () => {
    const element = await mount();
    const menu = await openMenu(element);
    const items = menu.querySelectorAll<HTMLElement>('[role="menuitem"]');
    expect(document.activeElement).toBe(items[0]);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    expect(document.activeElement).toBe(items[1]);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await element.updateComplete;
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger(element));

    await openMenu(element);
    element.remove();
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("clamps the notifications panel within the viewport on narrow screens", async () => {
    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      value: 375,
      configurable: true,
    });
    const element = await mount();
    const bell = trigger(element);
    vi.spyOn(bell, "getBoundingClientRect").mockReturnValue({
      top: 10,
      bottom: 46,
      left: 164,
      right: 200,
      width: 36,
      height: 36,
      x: 164,
      y: 10,
      toJSON: () => ({}),
    });

    const menu = await openMenu(element);
    const portal = menu.parentElement!;
    Object.defineProperty(portal, "offsetWidth", {
      value: 352,
      configurable: true,
    });
    // Re-position with mocked offsetWidth
    element.requestUpdate();
    await element.updateComplete;

    expect(Number.parseFloat(portal.style.right)).toBeLessThanOrEqual(
      375 - 352 - 8,
    );
    Object.defineProperty(window, "innerWidth", {
      value: prevInnerWidth,
      configurable: true,
    });
  });
});
