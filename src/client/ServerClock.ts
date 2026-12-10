// The API's clock, as the client best knows it. Store availability (a swap,
// a season or limited window) turns on the server's clock, so a device clock
// that is off would show an item that can't be bought, or hide one that can.
// No imports: the homepage and the store both read it.

// Server time minus device time, from the latest API response read.
let offsetMs = 0;

// A larger offset is taken for a stale Date header (a cache that sent no
// Age), not a device clock that far out: it's ignored.
const MAX_OFFSET_MS = 24 * 60 * 60 * 1000;

/** Now on the server's clock: Date.now() corrected by the API's Date header. */
export function serverNow(): number {
  return Date.now() + offsetMs;
}

/**
 * Takes the server's clock from an API response's `Date` header (exposed
 * through CORS). A missing or unreadable header changes nothing, and so does
 * a cached copy (one with an `Age` header), whose Date is when it was first
 * served rather than now. An offset of more than a day is ignored too.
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
  const offset = at - Date.now();
  if (Math.abs(offset) > MAX_OFFSET_MS) return;
  offsetMs = offset;
}

/** Tests only: back to the device clock. */
export function resetServerClock(): void {
  offsetMs = 0;
}
