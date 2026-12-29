import { type Cleanup, on } from "../Lifecycle";
// Type only: the cosmetic-preview package imports this file.
import type { UserSettings } from "../UserSettings";

const QUERY = "(prefers-reduced-motion: reduce)";

// The player's Reduce motion choice; null follows the system. Only the game
// sets it (applyReducedMotion): the cosmetic-preview package never does.
let choice: boolean | null = null;
// Whether applyReducedMotion was called, so <html> is kept marked.
let marking = false;
// The value subscribers last heard, so they hear only real changes.
let current = false;
let stopListening: Cleanup | null = null;
const subscribers = new Set<() => void>();

/** Whether the system asks for less motion. */
export function systemReducedMotion(): boolean {
  try {
    return window.matchMedia?.(QUERY).matches === true;
  } catch {
    return false;
  }
}

/** Whether motion is reduced: the player's choice, or the system's until they make one. */
export function prefersReducedMotion(): boolean {
  return choice ?? systemReducedMotion();
}

function refresh() {
  const reduced = prefersReducedMotion();
  if (marking) {
    document.documentElement.classList.toggle("reduce-motion", reduced);
  }
  if (reduced === current) return;
  current = reduced;
  for (const cb of [...subscribers]) cb();
}

function listen(enabled: boolean) {
  if (enabled === (stopListening !== null)) return;
  if (enabled) {
    let query: MediaQueryList | null;
    try {
      query = window.matchMedia?.(QUERY) ?? null;
    } catch {
      query = null;
    }
    stopListening = on(
      query?.addEventListener ? query : undefined,
      "change",
      refresh,
    );
  } else {
    stopListening?.();
    stopListening = null;
  }
}

/** Calls `cb` when motion starts or stops being reduced. Returns the unsubscribe. */
export function onReducedMotionChange(cb: () => void): () => void {
  if (stopListening === null) current = prefersReducedMotion();
  subscribers.add(cb);
  listen(true);
  return () => {
    subscribers.delete(cb);
    if (subscribers.size === 0 && !marking) listen(false);
  };
}

/**
 * Reads the player's choice and marks <html> with `reduce-motion` while
 * motion is reduced (styles.css redefines Tailwind's motion variants on it).
 * Without a choice it keeps following the system.
 */
export function applyReducedMotion(settings: UserSettings): void {
  choice = settings.reduceMotion();
  marking = true;
  listen(true);
  refresh();
}
