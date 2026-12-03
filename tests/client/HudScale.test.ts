import { render } from "lit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notificationScaleSetting } from "../../src/client/components/ui/HudScaleSetting";
import {
  applyHudScale,
  autoHudScale,
  autoNotificationScale,
} from "../../src/client/HudScale";
import { UserSettings } from "../../src/client/UserSettings";

describe("autoHudScale", () => {
  it("keeps the HUD at its size on a 1080p screen", () => {
    expect(autoHudScale(1920, 1080)).toBe(1);
  });

  it("never shrinks the HUD on smaller screens", () => {
    expect(autoHudScale(1366, 768)).toBe(1);
    expect(autoHudScale(390, 844)).toBe(1);
  });

  it("grows with the screen's shorter side", () => {
    expect(autoHudScale(2560, 1440)).toBe(1.35);
    // Ultrawide: the height limits it.
    expect(autoHudScale(3440, 1440)).toBe(1.35);
  });

  it("stops at 1.5", () => {
    expect(autoHudScale(3840, 2160)).toBe(1.5);
  });
});

/** The notifications' automatic size next to the automatic HUD. */
function autoFeed(width: number, height: number) {
  return autoNotificationScale(autoHudScale(width, height), width, height);
}

describe("autoNotificationScale", () => {
  it("is a little larger than the HUD on a 1080p screen", () => {
    expect(autoFeed(1920, 1080)).toBe(1.15);
  });

  it("stays at the HUD's size in a 1080p browser window", () => {
    expect(autoFeed(1920, 950)).toBe(1);
  });

  it("grows past the HUD on large screens", () => {
    expect(autoHudScale(2560, 1297)).toBe(1.2);
    expect(autoFeed(2560, 1297)).toBe(1.4);
    expect(autoFeed(2560, 1440)).toBe(1.55);
    // Ultrawide: the height limits it.
    expect(autoFeed(3440, 1300)).toBe(1.4);
    expect(autoFeed(3840, 2000)).toBe(2.15);
  });

  it("stops at 2.25, past the HUD's 1.5", () => {
    expect(autoFeed(3840, 2160)).toBe(2.25);
    expect(autoFeed(7680, 4320)).toBe(2.25);
  });

  it("keeps the HUD's size on phones and laptops", () => {
    expect(autoFeed(390, 844)).toBe(1);
    expect(autoFeed(844, 390)).toBe(1);
    expect(autoFeed(1366, 768)).toBe(1);
  });

  it("is never smaller than the HUD size in use", () => {
    expect(autoNotificationScale(2, 1920, 1080)).toBe(2);
    expect(autoNotificationScale(1.75, 2560, 1440)).toBe(1.75);
    expect(autoNotificationScale(0.75, 1920, 1080)).toBe(1.15);
  });
});

describe("applyHudScale", () => {
  const style = document.documentElement.style;

  function resize(width: number, height: number) {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: width,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: height,
    });
    window.dispatchEvent(new Event("resize"));
  }

  function resetSettings() {
    localStorage.clear();
    (
      UserSettings as unknown as { cache: Map<string, string | null> }
    ).cache.clear();
  }

  beforeEach(() => {
    resetSettings();
    // jsdom has no CSS zoom; the HUD only scales where the browser has it.
    Object.defineProperty(Element.prototype, "currentCSSZoom", {
      configurable: true,
      get: () => 1,
    });
  });

  afterEach(() => {
    delete (Element.prototype as { currentCSSZoom?: number }).currentCSSZoom;
    style.removeProperty("--hud-scale");
    style.removeProperty("--hud-feed-scale");
    resetSettings();
  });

  it("sizes the notifications automatically, and again on resize", () => {
    resize(2560, 1440);
    applyHudScale(new UserSettings());
    expect(style.getPropertyValue("--hud-scale")).toBe("1.35");
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("1.55");

    resize(1920, 950);
    expect(style.getPropertyValue("--hud-scale")).toBe("1");
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("1");
  });

  it("keeps automatic notifications at least at a chosen HUD size", () => {
    resize(1920, 1080);
    const settings = new UserSettings();
    settings.setHudScale(2);
    applyHudScale(settings);
    expect(style.getPropertyValue("--hud-scale")).toBe("2");
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("2");
  });

  it("uses a chosen notifications size whatever the HUD's", () => {
    resize(3840, 2160);
    const settings = new UserSettings();
    settings.setNotificationScale(0.75);
    applyHudScale(settings);
    expect(style.getPropertyValue("--hud-scale")).toBe("1.5");
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("0.75");
  });

  it("keeps automatic notifications at the HUD's size in the Steam shell", () => {
    window.openfrontDesktop = { steam: {} };
    try {
      resize(3840, 2160);
      const settings = new UserSettings();
      applyHudScale(settings);
      expect(style.getPropertyValue("--hud-feed-scale")).toBe("1");
      settings.setHudScale(1.5);
      applyHudScale(settings);
      expect(style.getPropertyValue("--hud-feed-scale")).toBe("1.5");
    } finally {
      delete window.openfrontDesktop;
    }
  });

  it("leaves both at 1 where the browser can't zoom the HUD", () => {
    delete (Element.prototype as { currentCSSZoom?: number }).currentCSSZoom;
    resize(3840, 2160);
    const settings = new UserSettings();
    settings.setNotificationScale(2);
    applyHudScale(settings);
    expect(style.getPropertyValue("--hud-scale")).toBe("1");
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("1");
  });

  it("saves the size picked in the setting and applies it at once", async () => {
    resize(1920, 1080);
    const settings = new UserSettings();
    applyHudScale(settings);
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("1.15");

    const host = document.createElement("div");
    document.body.append(host);
    render(notificationScaleSetting(settings), host);
    const field = host.querySelector("setting-select") as HTMLElement & {
      updateComplete: Promise<unknown>;
    };
    await field.updateComplete;
    const select = host.querySelector("select")!;
    expect(select.value).toBe("auto");
    expect([...select.options].map((option) => option.value)).toContain("2.5");

    select.value = "2.5";
    select.dispatchEvent(new Event("change"));
    expect(new UserSettings().notificationScale()).toBe(2.5);
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("2.5");

    select.value = "auto";
    select.dispatchEvent(new Event("change"));
    expect(new UserSettings().notificationScale()).toBeNull();
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("1.15");
    host.remove();
  });
});
