import { afterEach, describe, expect, it, vi } from "vitest";
import {
  adCovers,
  clampOffset,
  currentPlacement,
  onPlacement,
  readPosition,
  savePosition,
  setPlacement,
  sideOf,
} from "../../src/client/components/HomeXpBoosterPlacement";

// An ad unit as Playwire adds it: a <body> child with a pw- id or class,
// holding what it drew.
function adUnit(
  attrs: { id?: string; className?: string },
  drawn: { left: number; top: number; width: number; height: number },
): HTMLElement {
  const unit = document.createElement("div");
  if (attrs.id) unit.id = attrs.id;
  if (attrs.className) unit.className = attrs.className;
  const img = document.createElement("img");
  img.getBoundingClientRect = () =>
    new DOMRect(drawn.left, drawn.top, drawn.width, drawn.height);
  unit.appendChild(img);
  document.body.appendChild(unit);
  return unit;
}

// The card in the bottom-right of a 1280x800 window.
const card = new DOMRect(1190, 646, 74, 74);

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  setPlacement("corner");
});

describe("home XP booster placement", () => {
  it("reads a saved position and ignores the old {right,bottom} shape", () => {
    localStorage.setItem(
      "xpBoosterCardPosition",
      JSON.stringify({ right: 10, bottom: 20 }),
    );
    expect(readPosition()).toBeNull();
    savePosition({ side: "left", x: 12, bottom: 80 });
    expect(readPosition()).toEqual({ side: "left", x: 12, bottom: 80 });
  });

  it("reads nothing from a missing or unreadable position", () => {
    expect(readPosition()).toBeNull();
    localStorage.setItem("xpBoosterCardPosition", "{not json");
    expect(readPosition()).toBeNull();
    localStorage.setItem(
      "xpBoosterCardPosition",
      JSON.stringify({ side: "middle", x: 1, bottom: 1 }),
    );
    expect(readPosition()).toBeNull();
  });

  it("doesn't throw when saving with storage blocked", () => {
    const set = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("blocked", "QuotaExceededError");
      });
    try {
      expect(() =>
        savePosition({ side: "left", x: 20, bottom: 100 }),
      ).not.toThrow();
    } finally {
      set.mockRestore();
    }
  });

  it("picks the half the card's centre is in", () => {
    expect(sideOf(100, 320, 1280)).toBe("left");
    expect(sideOf(700, 320, 1280)).toBe("right");
    // Centre exactly on the middle counts as the right.
    expect(sideOf(480, 320, 1280)).toBe("right");
  });

  it("keeps it 8px inside the window", () => {
    expect(clampOffset(-50, 74, 1280)).toBe(8);
    expect(clampOffset(5000, 74, 1280)).toBe(1280 - 74 - 8);
    expect(clampOffset(200, 74, 1280)).toBe(200);
    // A window narrower than the card still keeps the 8px margin.
    expect(clampOffset(200, 400, 300)).toBe(8);
    // Kept 8px clear of what's taken up at that edge.
    expect(clampOffset(20, 74, 800, 100)).toBe(108);
    expect(clampOffset(200, 74, 800, 100)).toBe(200);
    // No room for both: inside the window wins.
    expect(clampOffset(80, 190, 360, 180)).toBe(360 - 190 - 8);
  });

  it("counts a pw- unit once it has drawn over the card", () => {
    adUnit(
      { id: "pw-oop-right_rail" },
      { left: 1119, top: 100, width: 160, height: 600 },
    );
    expect(adCovers(card)).toBe(true);
  });

  it("counts a unit known only by its pw- class (the corner video)", () => {
    adUnit(
      { className: "pw-corner-video" },
      { left: 1100, top: 600, width: 180, height: 120 },
    );
    expect(adCovers(card)).toBe(true);
  });

  it("ignores an empty slot, an ad elsewhere and elements that aren't ads", () => {
    adUnit(
      { id: "pw-oop-right_rail" },
      { left: 1119, top: 100, width: 0, height: 0 },
    );
    adUnit(
      { id: "pw-oop-left_rail" },
      { left: 0, top: 100, width: 160, height: 600 },
    );
    adUnit(
      { id: "featured-stream" },
      { left: 1100, top: 600, width: 180, height: 120 },
    );
    expect(adCovers(card)).toBe(false);
  });

  it("tells listeners when the placement changes, once", () => {
    const seen: string[] = [];
    const off = onPlacement((p) => seen.push(p));
    setPlacement("column");
    setPlacement("column");
    expect(currentPlacement()).toBe("column");
    setPlacement("corner");
    off();
    setPlacement("column");
    expect(seen).toEqual(["column", "corner"]);
  });
});
