import type {
  JingleJamFeed,
  JingleJamPackTier,
} from "@openfront/shared/ApiSchemas";
import { getJingleJam } from "./Api";
import { isDesktopShell, isSteamShell } from "./DesktopShell";
import { FeedPoller } from "./FeedPoller";
import { gamePortal } from "./GamePortal";

export const JINGLE_JAM_OFF: JingleJamFeed = {
  mode: "off",
  updatedAt: "1970-01-01T00:00:00.000Z",
  copy: "default",
  liveStreams: [],
  rewards: [],
};

const STREAMS_MAX_AGE_MS = 15 * 60_000;
const TOTALS_MAX_AGE_MS = 60 * 60_000;

// `updatedAt` is when the API last read Tiltify, and the API deliberately keeps the
// last good total up through a Tiltify outage, so an old feed is downgraded, never
// turned off: after 15 minutes the live streams are dropped (who was live then may not
// be now), and after an hour a live total is dropped too, which leaves the static
// banner and Donate. An ended feed's total is final, so its age doesn't matter.
// A fetched feed plus when this client received it (client-only, not in the schema).
export type ReceivedJingleJamFeed = JingleJamFeed & { receivedAt?: number };

export function acceptJingleJam(
  feed: ReceivedJingleJamFeed,
  now: number,
): ReceivedJingleJamFeed {
  if (feed.mode !== "live" && feed.mode !== "static") return feed;
  // Measured on the server's clock when it says what that is: a player whose own
  // clock is hours out would otherwise lose a healthy total (fast clock) or keep a
  // stale one (slow clock). The time since it arrived is added on, so a feed held
  // while polling is paused (a long game) keeps ageing when it is re-checked.
  const reference = feed.servedAt
    ? Date.parse(feed.servedAt) + Math.max(0, now - (feed.receivedAt ?? now))
    : now;
  const age = reference - Date.parse(feed.updatedAt);
  let out = feed;
  if (age > STREAMS_MAX_AGE_MS) {
    out = { ...out, liveStreams: [], pinned: undefined };
  }
  if (out.mode === "live" && age > TOTALS_MAX_AGE_MS) {
    out = { ...out, mode: "static", totals: undefined };
  }
  return out;
}

// Shared by the homepage banner and the lobby tracker, so the lobby wait reuses the
// homepage's answer instead of fetching again. Stops in-game like the streams feed.
export const jingleJamFeed = new FeedPoller<ReceivedJingleJamFeed>({
  name: "jingle-jam-feed",
  fetch: async () => ({ ...(await getJingleJam()), receivedAt: Date.now() }),
  empty: JINGLE_JAM_OFF,
  accept: acceptJingleJam,
});

// Where the event is shown: the web and the Steam shell, whose window-open policy
// sends Donate to the system browser. Not on a portal, which doesn't allow outside
// links, nor in the Android app. Neither component subscribes where it's hidden, so
// no request is made either.
export function jingleJamAllowedHere(): boolean {
  if (gamePortal.isOnGamePortal()) return false;
  return !isDesktopShell() || isSteamShell();
}

// The iOS app is a Capacitor WebView served at capacitor://<host>. Whether or not it
// also defines the desktop-shell global, the scheme (or Capacitor's own global) gives
// it away.
function isIosAppShell(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.location.protocol === "capacitor:" ||
    (window as { Capacitor?: unknown }).Capacitor !== undefined
  );
}

// The GOSH pack rewards are bought on Tiltify, outside the app. They show wherever
// the event does (the web and Steam) except the iOS app: Apple's rule 3.1.3 doesn't
// allow unlocking content paid for elsewhere, or pointing players to it.
export function jingleJamPacksAllowedHere(): boolean {
  return jingleJamAllowedHere() && !isIosAppShell();
}

// The pack tiers to offer, or null when the button must not show: only while the
// event runs (live, or static when the total is hidden or stale), only when the API
// sends them, and only where the packs are allowed.
export function packTiersOf(feed: JingleJamFeed): JingleJamPackTier[] | null {
  if (feed.mode !== "live" && feed.mode !== "static") return null;
  if (!feed.packRewards) return null;
  if (!jingleJamPacksAllowedHere()) return null;
  return feed.packRewards.tiers;
}

// Whole pounds, en-GB grouping: 1823250 -> "£18,233". Rounds to the nearest pound —
// the banner is a headline, not a receipt.
export function formatGbp(pence: number): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    maximumFractionDigits: 0,
    minimumFractionDigits: 0,
  }).format(Math.round(pence / 100));
}

// A pack tier's price: whole pounds when it is one (500 -> "£5"), pence otherwise
// (550 -> "£5.50"). Unlike formatGbp, never rounded, since it is what they pay.
export function formatPackGbp(pence: number): string {
  const whole = pence % 100 === 0;
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    maximumFractionDigits: whole ? 0 : 2,
    minimumFractionDigits: whole ? 0 : 2,
  }).format(pence / 100);
}

// How full the match bar is, 0–100. A zero cap (no match this year) reads as empty
// rather than dividing by zero.
export function matchPercent(matchPence: number, capPence: number): number {
  if (capPence <= 0) return 0;
  return Math.min(100, Math.max(0, (matchPence / capPence) * 100));
}
