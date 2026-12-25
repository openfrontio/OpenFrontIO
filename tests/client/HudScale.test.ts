import { render } from "lit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notificationScaleSetting } from "../../src/client/components/ui/HudScaleSetting";
import {
  applyHudScale,
  autoHudScale,
  autoNotificationScale,
  maxHudScale,
  maxNotificationScale,
} from "../../src/client/HudScale";
import { UserSettings } from "../../src/client/UserSettings";

/** Phones, tablets, laptop and desktop browser windows. */
const WINDOWS: readonly [number, number][] = [
  [375, 667],
  [390, 844],
  [667, 375],
  [844, 390],
  [768, 1024],
  [1024, 768],
  [820, 1180],
  [1180, 820],
  [1280, 720],
  [1366, 657],
  [1440, 790],
  [1536, 730],
  [1920, 1080],
  [1920, 950],
  [2560, 1297],
  [2560, 1440],
  [2560, 1080],
  [3440, 1440],
  [3840, 2160],
];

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

describe("maxHudScale", () => {
  it("never limits the HUD below 1 on phones and tablets", () => {
    for (const [width, height] of WINDOWS.filter(([w]) => w <= 1180)) {
      expect(maxHudScale(width, height)).toBe(1);
    }
  });

  it("limits a large HUD on laptops", () => {
    expect(maxHudScale(1280, 720)).toBe(1.05);
    // A short window: its height limits it.
    expect(maxHudScale(1366, 657)).toBe(1.05);
    expect(maxHudScale(1440, 790)).toBe(1.2);
    expect(maxHudScale(1536, 730)).toBe(1.2);
  });

  it("holds up to 1.6 at 1080p", () => {
    expect(maxHudScale(1920, 1080)).toBe(1.6);
    expect(maxHudScale(1920, 950)).toBe(1.55);
    expect(maxHudScale(2560, 1080)).toBe(1.8);
  });

  it("holds a HUD of 2 on large screens", () => {
    expect(maxHudScale(2560, 1297)).toBe(2.15);
    expect(maxHudScale(2560, 1440)).toBe(2.15);
    expect(maxHudScale(3440, 1440)).toBe(2.4);
    expect(maxHudScale(3840, 2160)).toBe(3.25);
  });

  it("never limits the automatic size", () => {
    for (const [width, height] of WINDOWS) {
      expect(maxHudScale(width, height)).toBeGreaterThanOrEqual(
        autoHudScale(width, height),
      );
    }
  });
});

describe("maxNotificationScale", () => {
  it("uses the whole width on phones held upright", () => {
    expect(maxNotificationScale(1, 375)).toBe(1.15);
    expect(maxNotificationScale(1, 390)).toBe(1.2);
  });

  it("keeps the HUD's size where the column next to it is narrow", () => {
    for (const width of [667, 768, 820, 1024]) {
      expect(maxNotificationScale(1, width)).toBe(1);
    }
    expect(maxNotificationScale(1, 844)).toBe(1.05);
    expect(maxNotificationScale(1, 1180)).toBe(1.05);
  });

  it("leaves less room as the HUD grows", () => {
    expect(maxNotificationScale(1, 1920)).toBe(2.15);
    expect(maxNotificationScale(1.6, 1920)).toBe(1.65);
    expect(maxNotificationScale(1.05, 1280)).toBe(1.1);
    expect(maxNotificationScale(1.05, 1366)).toBe(1.25);
    expect(maxNotificationScale(1.2, 1536)).toBe(1.4);
    expect(maxNotificationScale(2, 2560)).toBe(2.3);
  });

  it("never limits the automatic size", () => {
    for (const [width, height] of WINDOWS) {
      const hud = Math.min(
        autoHudScale(width, height),
        maxHudScale(width, height),
      );
      expect(maxNotificationScale(hud, width)).toBeGreaterThanOrEqual(
        autoNotificationScale(hud, width, height),
      );
    }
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
    resize(2560, 1440);
    const settings = new UserSettings();
    settings.setHudScale(2);
    applyHudScale(settings);
    expect(style.getPropertyValue("--hud-scale")).toBe("2");
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("2");
  });

  it("draws a chosen size the window can't hold at the largest it can", () => {
    resize(1366, 657);
    const settings = new UserSettings();
    settings.setHudScale(2);
    settings.setNotificationScale(2.5);
    applyHudScale(settings);
    expect(style.getPropertyValue("--hud-scale")).toBe("1.05");
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("1.25");

    // The setting is kept: a larger window draws it again.
    resize(3840, 2160);
    expect(style.getPropertyValue("--hud-scale")).toBe("2");
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("2.5");
    expect(settings.hudScale()).toBe(2);
  });

  it("keeps a chosen size below 1 on a phone", () => {
    resize(390, 844);
    const settings = new UserSettings();
    settings.setHudScale(0.75);
    settings.setNotificationScale(0.75);
    applyHudScale(settings);
    expect(style.getPropertyValue("--hud-scale")).toBe("0.75");
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("0.75");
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

    select.value = "2";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(new UserSettings().notificationScale()).toBe(2);
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("2");

    select.value = "auto";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(new UserSettings().notificationScale()).toBeNull();
    expect(style.getPropertyValue("--hud-feed-scale")).toBe("1.15");
    host.remove();
  });
});
