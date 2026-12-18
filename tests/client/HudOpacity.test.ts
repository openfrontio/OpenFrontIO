import { afterEach, describe, expect, it } from "vitest";
import { applyHudOpacity } from "../../src/client/HudOpacity";

describe("applyHudOpacity", () => {
  const root = document.documentElement;

  afterEach(() => {
    root.style.removeProperty("--hud-opacity");
    root.classList.remove("hud-opaque");
  });

  it("marks the page opaque at 100%, where the panels draw no blur", () => {
    applyHudOpacity(1);
    expect(root.style.getPropertyValue("--hud-opacity")).toBe("1");
    expect(root.classList.contains("hud-opaque")).toBe(true);
  });

  it("keeps the blur below 100%, and takes the mark off again", () => {
    applyHudOpacity(1);
    applyHudOpacity(0.99);
    expect(root.style.getPropertyValue("--hud-opacity")).toBe("0.99");
    expect(root.classList.contains("hud-opaque")).toBe(false);

    applyHudOpacity(0);
    expect(root.classList.contains("hud-opaque")).toBe(false);
  });
});
