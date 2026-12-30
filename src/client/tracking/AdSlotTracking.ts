import { adGatekeeper } from "../AdGatekeeper";
import { analytics, type EventTracker } from "./Analytics";

// Ad exposure analytics (OPE-929): one ad_slot event per slot, summing the
// time since the slot's previous one. They go out each time the page is
// hidden or closed (with session_end) and every 10 minutes, and only for
// slots with something to report, never one per ad refresh.
//
// The counters, per slot:
// - requests: ad requests answered, with an ad or empty. Google Publisher
//   Tag's slotRenderEnded for the display units; for the corner video, which
//   plays through Google IMA in its own frame and so never reaches GPT, the
//   answers Playwire's ramp.js reports (an impression or a blank). Counting
//   the answer rather than the request keeps each fill in the same event as
//   its request; a request that never got an answer isn't counted.
// - filled: requests answered with an ad. slotRenderEnded with isEmpty
//   false; for the corner video, ramp.js's videoAdImpressionTriggered.
// - seconds_visible: seconds a filled unit had at least half its area inside
//   the viewport, not hidden by CSS, with the tab visible. The three in-game
//   units are one slot, so their time is counted once, not three times.
//
// No ad network identifiers leave the page: only the slot and the counts.

export type AdSlot =
  | "left_rail"
  | "right_rail"
  | "flex"
  | "corner_ad_video"
  | "in_game_banner";

const FLUSH_MS = 10 * 60_000;
const TICK_MS = 1_000;
// A throttled tick counts this much at most.
const MAX_TICK_MS = 2_000;
// The IAB's viewable share of an ad's area.
const MIN_IN_VIEW = 0.5;
const CORNER_VIDEO = "corner_ad_video";

// The slot a GPT unit belongs to, by its element id. The in-game units are
// matched by InGamePromo's unit types and by their container ids, since the
// repo doesn't show which one Playwire gives GPT. Either way the GPT iframe
// sits inside that element.
export function gptSlot(elementId: string): AdSlot | null {
  switch (elementId) {
    case "pw-oop-left_rail":
      return "left_rail";
    case "pw-oop-right_rail":
      return "right_rail";
    case "pw-oop-flex":
      return "flex";
    case "standard_iab_left1":
    case "standard_iab_left3":
    case "standard_iab_left4":
    case "in-game-bottom-left-ad":
    case "in-game-bottom-left-ad3":
    case "in-game-bottom-left-ad4":
      return "in_game_banner";
    default:
      return null;
  }
}

interface Counts {
  requests: number;
  filled: number;
  visibleMs: number;
}

export interface AdSlotTrackerDeps {
  tracker: Pick<EventTracker, "track" | "onHide">;
  // False drops what was counted: the player has an ad blocker, or ads
  // aren't shown at all.
  canSend: () => boolean;
  // Whether the unit's ad is on screen, the tab aside.
  onScreen?: (unitId: string) => boolean;
  pageVisible?: () => boolean;
  now?: () => number;
}

export class AdSlotTracker {
  private readonly tracker: AdSlotTrackerDeps["tracker"];
  private readonly canSend: () => boolean;
  private readonly onScreen: (unitId: string) => boolean;
  private readonly pageVisible: () => boolean;
  private readonly now: () => number;
  private readonly counts = new Map<AdSlot, Counts>();
  // Units whose latest answer was an ad, by element id.
  private readonly filledUnits = new Map<string, AdSlot>();
  private lastTick: number;
  private wasVisible: boolean;

  constructor(deps: AdSlotTrackerDeps) {
    this.tracker = deps.tracker;
    this.canSend = deps.canSend;
    this.onScreen = deps.onScreen ?? unitOnScreen;
    this.pageVisible =
      deps.pageVisible ?? (() => document.visibilityState === "visible");
    this.wasVisible = this.pageVisible();
    this.now = deps.now ?? (() => performance.now());
    this.lastTick = this.now();
    this.tracker.onHide(() => {
      // A hide between two ticks must also void the interval it falls in.
      this.wasVisible = false;
      this.flush();
    });
  }

  private slotCounts(slot: AdSlot): Counts {
    let c = this.counts.get(slot);
    if (c === undefined) {
      c = { requests: 0, filled: 0, visibleMs: 0 };
      this.counts.set(slot, c);
    }
    return c;
  }

  answered(unitId: string, slot: AdSlot, filled: boolean): void {
    const c = this.slotCounts(slot);
    c.requests++;
    if (filled) {
      c.filled++;
      this.filledUnits.set(unitId, slot);
    } else {
      this.filledUnits.delete(unitId);
    }
  }

  tick(): void {
    const now = this.now();
    const elapsed = Math.min(Math.max(0, now - this.lastTick), MAX_TICK_MS);
    this.lastTick = now;
    // The tab must be visible at both ends of the interval. The first tick
    // after a hidden one doesn't know when the tab came back, so it counts
    // nothing rather than the hidden part.
    const pageVisible = this.pageVisible();
    const counted = pageVisible && this.wasVisible;
    this.wasVisible = pageVisible;
    if (this.filledUnits.size === 0 || !counted) return;
    const visible = new Set<AdSlot>();
    for (const [unitId, slot] of this.filledUnits) {
      if (this.onScreen(unitId)) visible.add(slot);
    }
    for (const slot of visible) this.slotCounts(slot).visibleMs += elapsed;
  }

  flush(): void {
    if (!this.canSend()) {
      this.counts.clear();
      return;
    }
    for (const [slot, c] of this.counts) {
      const seconds = Math.floor(c.visibleMs / 1000);
      if (c.requests === 0 && seconds === 0) continue;
      this.tracker.track({
        event: "ad_slot",
        slot,
        requests: c.requests,
        filled: c.filled,
        seconds_visible: seconds,
      });
      c.requests = 0;
      c.filled = 0;
      c.visibleMs -= seconds * 1000;
    }
  }
}

function inView(el: Element): boolean {
  if (!el.isConnected) return false;
  const rect = el.getBoundingClientRect();
  const area = rect.width * rect.height;
  if (area === 0) return false;
  const width =
    Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0);
  const height =
    Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0);
  if ((Math.max(0, width) * Math.max(0, height)) / area < MIN_IN_VIEW) {
    return false;
  }
  return (
    el.checkVisibility?.({
      opacityProperty: true,
      visibilityProperty: true,
    }) !== false
  );
}

// A display unit's creative is its GPT iframe; the corner video's is the
// whole player: #corner_ad_video on the live site, or the pw-oop- name
// Playwire gives other no-selector units, which HomepagePromos.close() also
// allows for. Playwire removes a destroyed unit's element.
function unitOnScreen(unitId: string): boolean {
  if (unitId === CORNER_VIDEO) {
    const player =
      document.getElementById(CORNER_VIDEO) ??
      document.getElementById(`pw-oop-${CORNER_VIDEO}`);
    return player !== null && inView(player);
  }
  const frame = document.getElementById(unitId)?.querySelector("iframe");
  return frame !== null && frame !== undefined && inView(frame);
}

// Counts each call of ramp.js's `name`, then runs it as before.
function countCalls(
  ramp: Record<string, unknown>,
  name: string,
  onCall: (args: unknown[]) => void,
): void {
  const original = ramp[name];
  if (typeof original !== "function") return;
  ramp[name] = function (this: unknown, ...args: unknown[]) {
    try {
      onCall(args);
    } catch {
      // Analytics must never break an ad.
    }
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  };
}

let started = false;

// Starts counting the page's ad slots. For ad-eligible players only; once.
export function startAdSlotTracking(): void {
  if (started) return;
  started = true;
  try {
    const tracker = new AdSlotTracker({
      tracker: analytics(),
      canSend: () => adGatekeeper.canShowAds,
    });
    setInterval(() => tracker.tick(), TICK_MS);
    setInterval(() => tracker.flush(), FLUSH_MS);

    window.googletag ??= { cmd: [] };
    window.googletag.cmd.push(() => {
      window.googletag
        ?.pubads?.()
        .addEventListener("slotRenderEnded", (event) => {
          try {
            const unitId = event.slot.getSlotElementId();
            const slot = gptSlot(unitId);
            if (slot !== null) tracker.answered(unitId, slot, !event.isEmpty);
          } catch {
            // Analytics must never break an ad.
          }
        });
    });

    // Runs once ramp.js has loaded.
    window.ramp?.que.push(() => {
      const ramp = window.ramp as unknown as Record<string, unknown>;
      countCalls(ramp, "videoAdImpressionTriggered", (args) => {
        if (args[0] !== CORNER_VIDEO) return;
        tracker.answered(CORNER_VIDEO, CORNER_VIDEO, true);
      });
      countCalls(ramp, "handleBlankCornerVideoAd", () => {
        tracker.answered(CORNER_VIDEO, CORNER_VIDEO, false);
      });
    });
  } catch (e) {
    console.warn("Failed to start ad slot tracking:", e);
  }
}
