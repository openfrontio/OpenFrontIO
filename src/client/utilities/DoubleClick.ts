// Two clicks this close in time and place are one double click: the usual
// system interval, and a finger's slop on touch screens.
export const DOUBLE_CLICK_MS = 500;
export const DOUBLE_CLICK_SLOP_PX = 16;

export interface ClickAt {
  time: number;
  x: number;
  y: number;
}

// When and where a click or a tap happened. A tap's position is on its touch
// point, not on the event. The time is the handler's: it runs as the event
// comes.
export function clickAt(event: Event): ClickAt {
  const point =
    "changedTouches" in event
      ? (event as TouchEvent).changedTouches[0]
      : (event as MouseEvent);
  return {
    time: performance.now(),
    x: point?.clientX ?? 0,
    y: point?.clientY ?? 0,
  };
}

// Whether this click is the second of a double click that began with first.
export function isSecondClick(first: ClickAt | null, event: Event): boolean {
  if (first === null) return false;
  const next = clickAt(event);
  const dx = next.x - first.x;
  const dy = next.y - first.y;
  return (
    next.time - first.time < DOUBLE_CLICK_MS &&
    dx * dx + dy * dy <= DOUBLE_CLICK_SLOP_PX * DOUBLE_CLICK_SLOP_PX
  );
}
