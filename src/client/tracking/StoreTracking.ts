import type {
  StoreOpenSource,
  StorePlacement,
} from "@openfront/shared/ApiSchemas";
import { crazyGamesSDK } from "../CrazyGamesSDK";
import { isSteamShell } from "../DesktopShell";
import { type Cleanup, on } from "../Lifecycle";
import { analytics, type EventTracker } from "./Analytics";

// Store analytics. An impression is a card at least half visible for a full
// second, counted once per item per page view; a click is counted once per
// item per page view. Events go through the page's analytics tracker
// (Analytics.ts), which sends them every 30 s and when the page is hidden or
// closed.

const IMPRESSION_MS = 1000;
// Share of a card that must be in view for its second to count.
const IMPRESSION_RATIO = 0.5;

// The key a store item is tracked under. The card is the unit shown and
// scored, so a pattern is always `pattern:<name>`: a palette variant
// (`pattern:<name>:<palette>`) folds into it. Every other key is already a
// card's key. The API folds palette keys the same way.
export function storeItemKey(key: string): string {
  if (!key.startsWith("pattern:")) return key;
  const [, name] = key.split(":");
  return `pattern:${name}`;
}

// The custom Plutonium amount card's key. It has no catalog entry; the API
// lists it under this key (pack:custom_amount, type "pack").
export const CUSTOM_AMOUNT_ITEM_KEY = "pack:custom_amount";

const OPEN_SOURCES: ReadonlySet<string> = new Set<StoreOpenSource>([
  "nav",
  "news_banner",
  "insufficient_currency",
  "purchase_nudge",
  "resume_purchase",
  "inventory",
  "equipped",
  "subscription",
  "username",
  "host_lobby",
  "matchmaking",
  "clan",
  "affiliate_link",
  "starter_offer_win",
  "starter_offer_home",
  "link",
  "other",
]);

/**
 * The entry point that opened the store, from the open's args. Entry points
 * name themselves with `from=<source>` in the store's hash; the menu's Store
 * button opens it with no args at all; a creator link (`#affiliate=`) passes
 * only its code; any other store URL (a reload, a shared or typed link) is
 * "link".
 */
export function storeOpenSource(
  args?: Record<string, unknown>,
): StoreOpenSource {
  if (args === undefined) return "nav";
  if (typeof args.from === "string") {
    return OPEN_SOURCES.has(args.from)
      ? (args.from as StoreOpenSource)
      : "other";
  }
  if (typeof args.affiliateCode === "string") return "affiliate_link";
  return "link";
}

export function storePlatform(): "web" | "steam" | "crazygames" {
  if (isSteamShell()) return "steam";
  if (crazyGamesSDK.isOnCrazyGames()) return "crazygames";
  return "web";
}

type Events = Pick<EventTracker, "track" | "flush" | "onHide">;

export interface StoreTrackerDeps {
  events?: Events;
}

interface Watched {
  item: string;
  placement: StorePlacement;
  timer: ReturnType<typeof setTimeout> | null;
  // At least IMPRESSION_RATIO of the card is in view, as last reported.
  visible: boolean;
}

export class StoreTracker {
  private readonly events: Events;
  private observer: IntersectionObserver | null = null;
  private readonly watched = new Map<Element, Watched>();
  private seenImpressions = new Set<string>();
  private seenClicks = new Set<string>();
  private readonly stopListening: Cleanup;
  // The store visit open now, from its shop_open: when it opened and the
  // items it has shown. Null outside a visit (and for the other surfaces
  // that track impressions, which have no visits).
  private visitStart: number | null = null;
  private readonly visitItems = new Set<string>();
  // The tab and sub-tab shown, as `tab:subTab`; null outside a visit.
  private shownTab: string | null = null;
  // A shop_close was sent when the page was hidden, and the page hasn't been
  // shown since.
  private closedOnHide = false;
  private offHide: (() => void) | null = null;

  constructor(deps: StoreTrackerDeps = {}) {
    this.events = deps.events ?? analytics();
    this.stopListening = on(document, "visibilitychange", this.onVisibility);
  }

  // Intersection is geometric and ignores whether the tab is in front, so a
  // hidden tab stops every pending impression; coming back needs a fresh
  // second of view.
  private readonly onVisibility = () => {
    if (document.visibilityState === "hidden") {
      for (const w of this.watched.values()) this.stopTimer(w);
      return;
    }
    this.closedOnHide = false;
    for (const w of this.watched.values()) {
      if (w.visible) this.startTimer(w);
    }
  };

  beginPageView(): void {
    this.seenImpressions.clear();
    this.seenClicks.clear();
    // Lit keeps a card's element when the next view shows the same item in
    // the same slot, and observe() then changes nothing. Watch each card
    // afresh, so its next second in view counts for this view: the observer
    // reports a newly observed element's state straight away.
    for (const [el, w] of this.watched) {
      this.stopTimer(w);
      w.visible = false;
      this.observer?.unobserve(el);
      this.observer?.observe(el);
    }
  }

  // Call releaseDetached() once per pass over the cards, not per card.
  observe(el: Element, key: string, placement: StorePlacement): void {
    const item = storeItemKey(key);
    const known = this.watched.get(el);
    if (
      known !== undefined &&
      known.item === item &&
      JSON.stringify(known.placement) === JSON.stringify(placement)
    ) {
      return;
    }
    this.observer ??= new IntersectionObserver(
      (entries) => this.onEntries(entries),
      { threshold: IMPRESSION_RATIO },
    );
    if (known !== undefined) {
      // Lit reuses a card element for another item when the list changes.
      // Watch it afresh so the impression is for what it shows now.
      this.stopTimer(known);
      this.observer.unobserve(el);
    }
    this.watched.set(el, { item, placement, timer: null, visible: false });
    this.observer.observe(el);
  }

  // Lit replaces cards when a tab or list changes. Stop watching the ones it
  // dropped so a long session does not keep them, and their timers, alive.
  // One walk of the watched cards: the caller runs it once per update.
  releaseDetached(): void {
    for (const [el, w] of this.watched) {
      if (el.isConnected) continue;
      if (w.timer !== null) clearTimeout(w.timer);
      this.observer?.unobserve(el);
      this.watched.delete(el);
    }
  }

  private onEntries(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      const w = this.watched.get(entry.target);
      if (w === undefined) continue;
      this.stopTimer(w);
      // The observer also reports crossings back below the threshold, still
      // intersecting, so the ratio decides, not isIntersecting alone.
      w.visible =
        entry.isIntersecting && entry.intersectionRatio >= IMPRESSION_RATIO;
      if (w.visible && document.visibilityState !== "hidden") {
        this.startTimer(w);
      }
    }
  }

  private startTimer(w: Watched): void {
    this.stopTimer(w);
    w.timer = setTimeout(() => {
      w.timer = null;
      if (this.seenImpressions.has(w.item)) return;
      this.seenImpressions.add(w.item);
      if (this.visitStart !== null) this.visitItems.add(w.item);
      this.events.track({
        event: "item_impression",
        item: w.item,
        placement: w.placement,
      });
    }, IMPRESSION_MS);
  }

  private stopTimer(w: Watched): void {
    if (w.timer === null) return;
    clearTimeout(w.timer);
    w.timer = null;
  }

  click(key: string, placement: StorePlacement): void {
    const item = storeItemKey(key);
    if (this.seenClicks.has(item)) return;
    this.seenClicks.add(item);
    this.events.track({ event: "item_click", item, placement });
  }

  /** One store opening, from the entry point that opened it. */
  open(source: StoreOpenSource): void {
    this.events.track({ event: "shop_open", source });
    this.visitStart = Date.now();
    this.visitItems.clear();
    this.closedOnHide = false;
    this.offHide ??= this.events.onHide(() => this.hidden());
  }

  /**
   * The tab the store shows. Counted as a shop_tab when it changes during a
   * visit; before the visit's open is counted it is the tab the visit opened
   * on, which isn't a change. Nor is `landing`: a cold open's own move to the
   * tab it lands on, made once its catalog arrives.
   */
  tab(tab: string, subTab?: string, landing = false): void {
    const key = `${tab}:${subTab ?? ""}`;
    if (key === this.shownTab) return;
    this.shownTab = key;
    if (this.visitStart === null || landing) return;
    this.events.track({
      event: "shop_tab",
      tab,
      ...(subTab !== undefined ? { sub_tab: subTab } : {}),
    });
  }

  /** The store closed: the visit's shop_close, sent now. */
  close(): void {
    this.shownTab = null;
    if (this.visitStart !== null) this.trackClose();
    this.visitStart = null;
    this.visitItems.clear();
    this.flush();
  }

  // Hidden or closed with the store open: a shop_close now, as session_end
  // does, since a page that is never shown again never closes the store. A
  // visit that is hidden and comes back sends another when it closes (the
  // last is longest).
  private hidden(): void {
    if (this.visitStart === null || this.closedOnHide) return;
    this.closedOnHide = true;
    this.trackClose();
  }

  private trackClose(): void {
    if (this.visitStart === null) return;
    this.events.track({
      event: "shop_close",
      seconds: Math.max(0, Math.round((Date.now() - this.visitStart) / 1000)),
      items_seen: this.visitItems.size,
    });
  }

  /** Sends what is queued now, rather than at the next 30 s flush. */
  flush(): void {
    this.events.flush();
  }

  dispose(): void {
    this.flush();
    this.stopListening();
    this.offHide?.();
    this.offHide = null;
    for (const w of this.watched.values()) {
      if (w.timer !== null) clearTimeout(w.timer);
    }
    this.watched.clear();
    this.observer?.disconnect();
    this.observer = null;
  }
}
