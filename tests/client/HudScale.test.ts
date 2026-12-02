import { describe, expect, it } from "vitest";
import { autoHudScale } from "../../src/client/HudScale";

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
