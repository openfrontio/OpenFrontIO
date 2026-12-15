import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BottomHudTop } from "../../src/client/hud/BottomHudTop";

describe("BottomHudTop", () => {
  let bottomHud: HTMLElement;
  let cardHost: HTMLElement;
  let card: HTMLElement;
  let rightHud: HTMLElement;
  let observed: Set<Element>;
  let resized: () => void;
  let dispose: (() => void) | null;

  // Where each piece ends on screen; jsdom does no layout.
  function setBottom(element: HTMLElement, bottom: number): void {
    element.getBoundingClientRect = () => ({ bottom }) as DOMRect;
  }

  const topHudBottom = () =>
    bottomHud.style.getPropertyValue("--top-hud-bottom");

  // MutationObserver callbacks run as a microtask.
  const mutationsDelivered = () => Promise.resolve();

  beforeEach(() => {
    observed = new Set();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe(element: Element) {
          observed.add(element);
        }
        unobserve(element: Element) {
          observed.delete(element);
        }
        disconnect() {
          observed.clear();
        }
      },
    );
    bottomHud = document.createElement("div");
    bottomHud.id = "game-bottom-hud";
    cardHost = document.createElement("player-info-overlay");
    card = document.createElement("div");
    rightHud = document.createElement("div");
    rightHud.id = "game-right-hud";
    document.body.append(bottomHud, cardHost, rightHud);
    setBottom(card, 66);
    setBottom(rightHud, 40);
    dispose = null;
  });

  afterEach(() => {
    dispose?.();
    bottomHud.remove();
    cardHost.remove();
    rightHud.remove();
    document.documentElement.style.removeProperty("--hud-scale");
    vi.unstubAllGlobals();
  });

  it("follows the lower of the card and the right HUD", () => {
    cardHost.append(card);
    dispose = new BottomHudTop().init();
    expect(topHudBottom()).toBe("66px");
    expect(observed).toEqual(new Set([card, rightHud]));

    // A replay panel opening under the sidebar.
    setBottom(rightHud, 130.2);
    resized();
    expect(topHudBottom()).toBe("131px");
  });

  it("picks up the card once the overlay renders it", async () => {
    dispose = new BottomHudTop().init();
    expect(topHudBottom()).toBe("40px");

    cardHost.append(card);
    await mutationsDelivered();
    expect(observed.has(card)).toBe(true);
    expect(topHudBottom()).toBe("66px");
  });

  it("follows the card wrapping and the window resizing", () => {
    cardHost.append(card);
    dispose = new BottomHudTop().init();

    setBottom(card, 150);
    resized();
    expect(topHudBottom()).toBe("150px");

    setBottom(card, 90);
    window.dispatchEvent(new Event("resize"));
    expect(topHudBottom()).toBe("90px");
  });

  // The card shows on hover and empties when it hides.
  describe("a card that hides", () => {
    let panel: HTMLElement;
    function show(shown: boolean, bottom: number) {
      panel.classList.toggle("invisible", !shown);
      setBottom(card, bottom);
      resized();
    }

    beforeEach(() => {
      panel = document.createElement("div");
      panel.className = "hud-panel";
      card.append(panel);
      cardHost.append(card);
    });

    it("keeps its room until it shows again", () => {
      dispose = new BottomHudTop().init();
      show(true, 150);
      expect(topHudBottom()).toBe("150px");

      show(false, 4);
      expect(topHudBottom()).toBe("150px");

      show(true, 120);
      expect(topHudBottom()).toBe("120px");
    });

    it("lets it go on a resize or a new HUD size", async () => {
      dispose = new BottomHudTop().init();
      show(true, 150);
      show(false, 4);

      window.dispatchEvent(new Event("resize"));
      expect(topHudBottom()).toBe("40px");

      show(true, 150);
      show(false, 4);
      document.documentElement.style.setProperty("--hud-scale", "1.5");
      await mutationsDelivered();
      expect(topHudBottom()).toBe("40px");
    });

    it("keeps it when another setting writes on the page", async () => {
      dispose = new BottomHudTop().init();
      show(true, 150);
      show(false, 4);

      document.documentElement.style.setProperty("--hud-opacity", "0.5");
      await mutationsDelivered();
      expect(topHudBottom()).toBe("150px");
      document.documentElement.style.removeProperty("--hud-opacity");
    });
  });

  it("follows the bar and health offsets and the HUD size", async () => {
    cardHost.append(card);
    dispose = new BottomHudTop().init();

    // The spawn and immunity bars push the card down.
    setBottom(card, 80);
    card.style.marginTop = "calc(14px / var(--hud-zoom, 1))";
    await mutationsDelivered();
    expect(topHudBottom()).toBe("80px");

    // Health warnings push both down.
    setBottom(card, 140);
    cardHost.style.setProperty("--game-health-offset", "60px");
    await mutationsDelivered();
    expect(topHudBottom()).toBe("140px");

    setBottom(rightHud, 170);
    rightHud.style.setProperty("--game-health-offset", "60px");
    await mutationsDelivered();
    expect(topHudBottom()).toBe("170px");

    // A larger HUD size zooms them, which resizes nothing they observe.
    setBottom(rightHud, 255);
    document.documentElement.style.setProperty("--hud-scale", "1.5");
    await mutationsDelivered();
    expect(topHudBottom()).toBe("255px");
  });

  it("leaves nothing observing after dispose", async () => {
    cardHost.append(card);
    dispose = new BottomHudTop().init();
    dispose();
    dispose = null;

    expect(observed.size).toBe(0);
    expect(topHudBottom()).toBe("");

    setBottom(card, 200);
    window.dispatchEvent(new Event("resize"));
    card.style.marginTop = "7px";
    rightHud.style.setProperty("--game-health-offset", "60px");
    document.documentElement.style.setProperty("--hud-scale", "2");
    await mutationsDelivered();
    expect(topHudBottom()).toBe("");
  });

  it("does nothing without the bottom HUD", () => {
    bottomHud.remove();
    dispose = new BottomHudTop().init();
    expect(observed.size).toBe(0);
  });
});
