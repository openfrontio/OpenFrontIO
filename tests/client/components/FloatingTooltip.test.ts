import { html } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hideFloatingTooltip,
  hideFloatingTooltipSoon,
  showFloatingTooltip,
} from "../../../src/client/components/FloatingTooltip";

// The next frame, run by hand.
let nextFrame: FrameRequestCallback | null = null;
const frame = () => {
  const run = nextFrame;
  nextFrame = null;
  run?.(0);
};

let anchor: HTMLElement;
let shown = true;

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    nextFrame = cb;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    nextFrame = null;
  });
  shown = true;
  anchor = document.createElement("div");
  // jsdom has no layout: the anchor has a box while it is shown.
  anchor.getClientRects = () => (shown ? [{}] : []) as unknown as DOMRectList;
  document.body.appendChild(anchor);
});

afterEach(() => {
  hideFloatingTooltip();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const press = (target: Element) =>
  target.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }),
  );

const tooltip = () => document.querySelector("[role=tooltip]");

describe("showFloatingTooltip", () => {
  it("stays while its anchor shows", () => {
    showFloatingTooltip(anchor, html`Tip`);
    frame();
    expect(tooltip()?.textContent?.trim()).toBe("Tip");
  });

  it("hides once its anchor is hidden under it", () => {
    showFloatingTooltip(anchor, html`Tip`);
    expect(tooltip()).not.toBeNull();
    shown = false;
    frame();
    expect(tooltip()).toBeNull();
    // And stops following it.
    expect(nextFrame).toBeNull();
  });

  it("hides once its anchor is put out of reach", () => {
    const drawer = document.createElement("div");
    document.body.appendChild(drawer);
    drawer.appendChild(anchor);
    showFloatingTooltip(anchor, html`Tip`);
    expect(tooltip()).not.toBeNull();
    drawer.setAttribute("inert", "");
    frame();
    expect(tooltip()).toBeNull();
  });

  it("lets the pointer move onto a hoverable one, and goes once it leaves", () => {
    vi.useFakeTimers();
    showFloatingTooltip(anchor, html`Tip`, { hoverable: true });
    frame();
    // Off the anchor, across the gap, onto the tooltip.
    hideFloatingTooltipSoon();
    tooltip()!.dispatchEvent(
      new PointerEvent("pointerenter", { pointerType: "mouse" }),
    );
    vi.advanceTimersByTime(1000);
    expect(tooltip()).not.toBeNull();
    tooltip()!.dispatchEvent(
      new PointerEvent("pointerleave", { pointerType: "mouse" }),
    );
    vi.advanceTimersByTime(1000);
    expect(tooltip()).toBeNull();
  });

  it("keeps focus on its anchor when a hoverable one is pressed", () => {
    showFloatingTooltip(anchor, html`Tip`, { hoverable: true });
    const down = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    tooltip()!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  it("hides on a press anywhere but its anchor and itself", () => {
    const elsewhere = document.createElement("div");
    document.body.appendChild(elsewhere);
    showFloatingTooltip(anchor, html`Tip`, { hoverable: true });
    frame();
    press(anchor);
    press(tooltip()!);
    expect(tooltip()).not.toBeNull();
    press(elsewhere);
    expect(tooltip()).toBeNull();
  });
});
