import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyHudThreat,
  THREAT_COLORBLIND,
  threatMapLabelColor,
} from "../../src/client/HudThreat";
import { UserSettings } from "../../src/client/UserSettings";

describe("applyHudThreat", () => {
  const root = document.documentElement;
  const settings = new UserSettings();
  const threat = () => root.style.getPropertyValue("--color-hud-threat");
  const text = () => root.style.getPropertyValue("--color-hud-threat-text");
  const strong = () => root.style.getPropertyValue("--color-hud-threat-strong");

  afterEach(() => {
    settings.setGraphicsOverrides({});
  });

  it("leaves the default threat colour to the stylesheet", () => {
    applyHudThreat(settings);
    expect(threat()).toBe("");
    expect(text()).toBe("");
    expect(strong()).toBe("");
  });

  it("turns the threat colour orange under the colourblind palette, with its variants", () => {
    settings.setGraphicsOverrides({ palette: "colorblind" });
    applyHudThreat(settings);
    expect(threat()).toBe(THREAT_COLORBLIND);
    expect(text()).toContain("var(--color-hud-threat)");
    expect(strong()).toContain("var(--color-hud-threat)");
  });

  it("darkens the colourblind Retaliate fill enough for its white icon", () => {
    settings.setGraphicsOverrides({ palette: "colorblind" });
    applyHudThreat(settings);
    // An sRGB mix toward black scales each channel by the hue's share.
    const mix =
      /^color-mix\(in srgb, var\(--color-hud-threat\) ([\d.]+)%, black\)$/.exec(
        strong(),
      );
    expect(mix).not.toBeNull();
    const share = Number(mix![1]) / 100;
    const [r, g, b] = THREAT_COLORBLIND.match(/[0-9a-f]{2}/gi)!.map((hex) => {
      const c = (parseInt(hex, 16) / 255) * share;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    expect(1.05 / (luminance + 0.05)).toBeGreaterThanOrEqual(4.5);
  });

  it("follows a palette change made later, live", () => {
    applyHudThreat(settings);
    settings.setGraphicsOverrides({ palette: "colorblind" });
    expect(threat()).toBe(THREAT_COLORBLIND);

    settings.setGraphicsOverrides({ palette: "default" });
    expect(threat()).toBe("");
    expect(text()).toBe("");
  });

  it("reads the legacy colourblind switch too", () => {
    applyHudThreat(settings);
    // Stored before the palette existed: { accessibility: { colorblind } }.
    settings.setGraphicsOverrides({
      accessibility: { colorblind: true },
    } as never);
    expect(threat()).toBe(THREAT_COLORBLIND);
  });

  it("listens once however often it is applied", async () => {
    // A fresh copy of the module, which has not listened yet.
    vi.resetModules();
    const fresh = await import("../../src/client/HudThreat");
    const add = vi.spyOn(globalThis, "addEventListener");
    try {
      fresh.applyHudThreat(settings);
      fresh.applyHudThreat(settings);
      fresh.applyHudThreat(settings);
      const graphics = add.mock.calls.filter(
        ([type]) => type === "event:user-settings-changed:settings.graphics",
      );
      expect(graphics).toHaveLength(1);
    } finally {
      add.mockRestore();
    }
  });
});

describe("threatMapLabelColor", () => {
  const settings = new UserSettings();

  afterEach(() => {
    settings.setGraphicsOverrides({});
  });

  it("is red-400 by default and the colourblind orange with that palette", () => {
    expect(threatMapLabelColor(settings)).toBe("#f87171");
    settings.setGraphicsOverrides({ palette: "colorblind" });
    expect(threatMapLabelColor(settings)).toBe("#d55e00");
  });
});
