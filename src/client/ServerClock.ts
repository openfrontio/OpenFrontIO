// The API's clock, as the client best knows it. Store availability (a swap,
// a season or limited window) turns on the server's clock, so a device clock
// that is off would show an item that can't be bought, or hide one that can.
// No imports: the homepage and the store both read it.

// Server time minus device time, from the latest API response read.
let offsetMs = 0;

// A Date header outside these years is nonsense, not the server's clock:
// it's ignored. Any device clock, however far out (a dead clock battery back
// in 1970, a year typed wrong), is corrected.
const MIN_SERVER_DATE = Date.UTC(2025, 0, 1);
const MAX_SERVER_DATE = Date.UTC(2100, 0, 1);

/** Now on the server's clock: Date.now() corrected by the API's Date header. */
export function serverNow(): number {
  return Date.now() + offsetMs;
}

/**
 * Server time minus device time. A timer set for a server instant is timed
 * with the offset of its day; one that changes means rescheduling it.
 */
export function serverClockOffset(): number {
  return offsetMs;
}

// The Date header counts whole seconds, so two readings of the same clock
// can differ by up to about a second: no real move.
const OFFSET_TOLERANCE_MS = 1_000;

/**
 * Whether the offset has really moved since `offset` (a timer's): by more
 * than the Date header's one-second resolution. A timer set under an offset
 * within it is kept, rather than re-armed after almost every response.
 */
export function serverClockMovedFrom(offset: number): boolean {
  return Math.abs(offsetMs - offset) > OFFSET_TOLERANCE_MS;
}

const clockListeners = new Set<() => void>();

/**
 * Calls `listener` whenever a response sets the offset, so a timer set for a
 * server instant outside the store's render loop (an open dialog's) can check
 * serverClockMovedFrom and time itself again. Returns the unsubscribe.
 */
export function onServerClockChange(listener: () => void): () => void {
  clockListeners.add(listener);
  return () => clockListeners.delete(listener);
}

/**
 * Takes the server's clock from an API response's `Date` header (exposed
 * through CORS). A missing or unreadable header changes nothing. The caller
 * fetches with `cache: "no-cache"`, so the browser revalidates and the Date
 * is fresh: a copy from the browser's own cache carries no `Age`, and `Age`
 * isn't exposed through CORS anyway. An `Age` that is readable (same-origin,
 * or a shell's bridge) still marks a cached copy, which is skipped. A date
 * outside 2025–2099 is ignored too; any offset from the device clock is
 * taken.
 */
export function noteServerDate(response: Response): void {
  // Optional: a response-like object (a test double, a shell's bridge) may
  // carry no headers at all.
  const headers = response.headers as Headers | undefined;
  if (typeof headers?.get !== "function") return;
  if (headers.get("Age") !== null) return;
  const date = headers.get("Date");
  if (date === null) return;
  const at = Date.parse(date);
  if (!Number.isFinite(at)) return;
  if (at < MIN_SERVER_DATE || at >= MAX_SERVER_DATE) return;
  offsetMs = at - Date.now();
  for (const listener of clockListeners) listener();
}

/** Tests only: back to the device clock. */
export function resetServerClock(): void {
  offsetMs = 0;
}
