import { html } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hideFloatingTooltip,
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
});

const tooltip = () => document.querySelector("[role=tooltip]");

describe("showFloatingTooltip", () => {
  it("stays while its anchor shows", () => {
    showFloatingTooltip(anchor, html`Tip`);
    frame();
    expect(tooltip()?.textContent?.trim()).toBe("Tip");
  });

  it("hides once its anchor is hidden under it", () => {
    showFloatingTooltip(anchor, html`Tip`);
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
    drawer.inert = true;
    frame();
    expect(tooltip()).toBeNull();
  });
});
