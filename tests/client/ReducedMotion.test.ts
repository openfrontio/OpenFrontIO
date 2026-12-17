import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UserSettings } from "../../src/client/UserSettings";

type Motion = typeof import("../../src/client/utilities/ReducedMotion");

// A system preference the tests can flip, with the listeners it holds.
let systemReduces = false;
const listeners = new Set<() => void>();

function setSystem(reduce: boolean) {
  systemReduces = reduce;
  for (const listener of [...listeners]) listener();
}

let motion: Motion;
const settings = new UserSettings();

beforeEach(async () => {
  systemReduces = false;
  listeners.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query === "(prefers-reduced-motion: reduce)" && systemReduces;
    },
    addEventListener: (_: string, listener: () => void) =>
      listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) =>
      listeners.delete(listener),
  }));
  // The helper keeps the player's choice in module state: start fresh.
  vi.resetModules();
  motion = await import("../../src/client/utilities/ReducedMotion");
});

afterEach(() => {
  settings.setReduceMotion(null);
  document.documentElement.classList.remove("reduce-motion");
  vi.unstubAllGlobals();
});

const marked = () =>
  document.documentElement.classList.contains("reduce-motion");

describe("Reduce motion", () => {
  it.each([
    { system: false, choice: null, reduced: false },
    { system: true, choice: null, reduced: true },
    { system: false, choice: true, reduced: true },
    { system: true, choice: true, reduced: true },
    { system: false, choice: false, reduced: false },
    { system: true, choice: false, reduced: false },
  ])(
    "system $system, choice $choice: reduced $reduced",
    ({ system, choice, reduced }) => {
      setSystem(system);
      settings.setReduceMotion(choice);
      motion.applyReducedMotion(settings);
      expect(motion.prefersReducedMotion()).toBe(reduced);
      expect(motion.systemReducedMotion()).toBe(system);
      expect(marked()).toBe(reduced);
    },
  );

  it("follows the system before applyReducedMotion, without marking <html>", () => {
    setSystem(true);
    expect(motion.prefersReducedMotion()).toBe(true);
    expect(marked()).toBe(false);
  });

  it("follows a system change while the player has not chosen", () => {
    motion.applyReducedMotion(settings);
    expect(marked()).toBe(false);
    setSystem(true);
    expect(motion.prefersReducedMotion()).toBe(true);
    expect(marked()).toBe(true);
    setSystem(false);
    expect(marked()).toBe(false);
  });

  it("ignores system changes once the player has chosen", () => {
    settings.setReduceMotion(false);
    motion.applyReducedMotion(settings);
    setSystem(true);
    expect(motion.prefersReducedMotion()).toBe(false);
    expect(marked()).toBe(false);

    settings.setReduceMotion(true);
    motion.applyReducedMotion(settings);
    setSystem(false);
    expect(motion.prefersReducedMotion()).toBe(true);
    expect(marked()).toBe(true);
  });

  it("follows the system again when the choice is cleared", () => {
    settings.setReduceMotion(true);
    motion.applyReducedMotion(settings);
    settings.setReduceMotion(null);
    motion.applyReducedMotion(settings);
    expect(marked()).toBe(false);
    setSystem(true);
    expect(marked()).toBe(true);
  });

  it("tells subscribers only when the effective value changes", () => {
    const heard = vi.fn();
    const stop = motion.onReducedMotionChange(heard);
    motion.applyReducedMotion(settings);
    expect(heard).not.toHaveBeenCalled();

    settings.setReduceMotion(true);
    motion.applyReducedMotion(settings);
    expect(heard).toHaveBeenCalledTimes(1);

    // Already reduced: the system agreeing changes nothing.
    setSystem(true);
    motion.applyReducedMotion(settings);
    expect(heard).toHaveBeenCalledTimes(1);

    settings.setReduceMotion(false);
    motion.applyReducedMotion(settings);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  it("tells subscribers about system changes without applyReducedMotion", () => {
    const heard = vi.fn();
    const stop = motion.onReducedMotionChange(heard);
    setSystem(true);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(motion.prefersReducedMotion()).toBe(true);
    stop();
  });

  it("leaves no system listener once the last subscriber is gone", () => {
    const stopA = motion.onReducedMotionChange(() => {});
    const stopB = motion.onReducedMotionChange(() => {});
    expect(listeners.size).toBe(1);
    stopA();
    expect(listeners.size).toBe(1);
    stopB();
    expect(listeners.size).toBe(0);
  });

  it("answers false when the browser has no matchMedia", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(motion.systemReducedMotion()).toBe(false);
    expect(motion.prefersReducedMotion()).toBe(false);
    expect(() => motion.onReducedMotionChange(() => {})()).not.toThrow();
  });

  it("stores the choice outside the graphics settings", () => {
    expect(settings.reduceMotion()).toBeNull();
    settings.setReduceMotion(true);
    expect(localStorage.getItem("settings.reduceMotion")).toBe("true");
    expect(settings.reduceMotion()).toBe(true);
    settings.setReduceMotion(false);
    expect(settings.reduceMotion()).toBe(false);
    settings.setReduceMotion(null);
    expect(localStorage.getItem("settings.reduceMotion")).toBeNull();
    expect(settings.reduceMotion()).toBeNull();
  });
});
