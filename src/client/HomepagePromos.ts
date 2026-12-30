import { LitElement } from "lit";
import { customElement } from "lit/decorators.js";
import {
  creativeAttributes,
  findEscapedAds,
  findStrayAdFrames,
  mayAddEscapedAd,
  trackAdCreatives,
} from "./AdForensics";
import { adGatekeeper } from "./AdGatekeeper";
import { menuChromeIsTornDown } from "./MenuChrome";
import { reportEvent } from "./Telemetry";
import { startAdSlotTracking } from "./tracking/AdSlotTracking";
import { getGamesPlayed } from "./Utils";

const STRAY_FRAME_SCAN_MS = 1000;
// A docked flex unit is a 90px leaderboard. Taller is a skin/takeover
// creative, which would push an open page (locked to the viewport) out of
// view, so while a page is open it is destroyed instead of given room. Not on
// the homepage: it scrolls, and the destroy would drop the container's height
// lock mid-scroll.
const MAX_DOCKED_AD_HEIGHT = 120;
// A normal unit can measure tall for a moment as it docks, before its frame
// shrinks to the leaderboard.
const OVERSIZE_SETTLE_MS = 1000;
// The flex unit covers much of the homepage, so a new player doesn't see it on
// their first two menu visits. gamesPlayed counts up as each game is joined,
// so 2 means the player is back on the menu for the third time.
const FLEX_AD_MIN_GAMES_PLAYED = 2;

const pageIsOpen = () => document.body.classList.contains("page-open");

// ─── Gutter Ads ──────────────────────────────────────────────────────────────

@customElement("homepage-promos")
export class HomepagePromos extends LitElement {
  private adLoaded: boolean = false;
  private cornerAdLoaded: boolean = false;
  private cornerAdDestroyed: boolean = false;

  private onUserMeResponse = () => {
    // Ahead of the torn-down check: the in-game banner is counted too.
    if (window.adsEnabled) startAdSlotTracking();
    // userMeResponse also fires mid-game (a session dropped by a 401, a
    // purchase's balance recheck), after close() has reset adLoaded.
    // restoreMenuChrome() calls show() once the player is back on the menu.
    if (menuChromeIsTornDown()) return;
    if (window.adsEnabled) {
      console.log("showing homepage ads");
      this.show();
      this.loadCornerAdVideo();
    } else {
      console.log("not showing homepage ads");
    }
  };

  private onJoinLobby = (event: DocumentEventMap["join-lobby"]) => {
    this.lobby = {
      gameID: event.detail?.gameID ?? "",
      source: event.detail?.source ?? "",
    };
    this.spawnEndedAt = null;
  };

  private lobby: { gameID: string; source: string } | null = null;

  // From spawnPhaseEnded() until the next lobby is joined: while set, ad
  // frames over the game are reported.
  private spawnEndedAt: number | null = null;
  private strayFrameScan: ReturnType<typeof setInterval> | null = null;
  private escapedAdScan: ReturnType<typeof setInterval> | null = null;
  private reportedStrayFrames = new WeakSet<Element>();

  // The header ad ("flex" leaderboard, GumGum via Playwire) renders in a
  // #pw-oop-flex element that ramp.js nests inside a #pw-oop-flex_container
  // <body> child and docks fixed at the viewport top (#adBanner is an older
  // Playwire container that idles parked offscreen at 10x10/bottom:-100px —
  // watched as a fallback). Measure the docked banner and expose
  // --top-ad-height on <html> so the fixed/sticky bars shift below it, and
  // --top-ad-pad so page content shifts below it when no inline slot reserves
  // the space (consumed in index.html / PlayPage).
  private topAdEl: HTMLElement | null = null;
  private topAdResize: ResizeObserver | null = null;
  private topAdStyle: MutationObserver | null = null;
  private topAdMutation: MutationObserver | null = null;
  private bodyClass: MutationObserver | null = null;
  private reservedFlexHeight: number = 0;
  private oversizedTopAd: HTMLElement | null = null;
  private oversizeCheck: ReturnType<typeof setTimeout> | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    trackAdCreatives();
    document.addEventListener("userMeResponse", this.onUserMeResponse);
    document.addEventListener("join-lobby", this.onJoinLobby);
    // Fires on every DOM change in the page, so it must not measure: it only
    // notices the banner element arriving or leaving, and the observers
    // syncTopAd attaches to the banner itself track its size and position.
    this.topAdMutation = new MutationObserver((records) => {
      if (this.findTopAd() !== this.topAdEl) this.syncTopAd();
      // Here as well as on the scan, so one is gone before it is painted.
      if (mayAddEscapedAd(records)) this.removeEscapedAds();
    });
    // subtree: the banner is nested inside a wrapper (#pw-oop-flex_container),
    // so watching body's direct children alone misses it.
    this.topAdMutation.observe(document.body, {
      childList: true,
      subtree: true,
    });
    // Opening a page over an already docked unit moves it by stylesheet only,
    // which the unit's own observers don't see.
    this.bodyClass = new MutationObserver(() => this.updateTopAdHeight());
    this.bodyClass.observe(document.body, {
      attributes: true,
      attributeFilter: ["class"],
    });
    // On its own timer, from the spawn phase on: the observer sees new
    // elements, not an existing one that takes the class later.
    this.escapedAdScan ??= setInterval(
      () => this.removeEscapedAds(),
      STRAY_FRAME_SCAN_MS,
    );
    this.syncTopAd();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("userMeResponse", this.onUserMeResponse);
    document.removeEventListener("join-lobby", this.onJoinLobby);
    this.topAdMutation?.disconnect();
    this.bodyClass?.disconnect();
    this.stopStrayFrameScan();
    if (this.escapedAdScan !== null) clearInterval(this.escapedAdScan);
    this.escapedAdScan = null;
    this.topAdStyle?.disconnect();
    this.topAdResize?.disconnect();
    if (this.oversizeCheck !== null) clearTimeout(this.oversizeCheck);
    this.oversizeCheck = null;
    document.documentElement.style.removeProperty("--top-ad-height");
    document.documentElement.style.removeProperty("--top-ad-pad");
    document
      .getElementById("pw-oop-flex_container")
      ?.style.removeProperty("min-height");
  }

  private findTopAd(): HTMLElement | null {
    return (
      document.getElementById("pw-oop-flex") ??
      document.getElementById("adBanner")
    );
  }

  private syncTopAd(): void {
    const el = this.findTopAd();
    if (el !== this.topAdEl) {
      this.topAdResize?.disconnect();
      this.topAdResize = null;
      this.topAdStyle?.disconnect();
      this.topAdStyle = null;
      if (this.oversizeCheck !== null) clearTimeout(this.oversizeCheck);
      this.oversizeCheck = null;
      this.topAdEl = el;
      if (el) {
        this.topAdResize = new ResizeObserver(() => this.updateTopAdHeight());
        this.topAdResize.observe(el);
        // Playwire repositions the container via inline styles (parked
        // offscreen <-> docked at top), which a ResizeObserver alone misses.
        this.topAdStyle = new MutationObserver(() => this.updateTopAdHeight());
        this.topAdStyle.observe(el, {
          attributes: true,
          attributeFilter: ["style", "class"],
        });
      }
    }
    this.updateTopAdHeight();
  }

  private updateTopAdHeight(): void {
    let dockedHeight = 0;
    let inlineHeight = 0;
    let unitVisible = false;
    if (this.topAdEl) {
      const rect = this.topAdEl.getBoundingClientRect();
      const style = getComputedStyle(this.topAdEl);
      unitVisible =
        this.topAdEl !== this.oversizedTopAd &&
        style.display !== "none" &&
        rect.height >= 30;
      if (unitVisible && style.position === "fixed") {
        dockedHeight = this.dockedHeight(this.topAdEl);
        if (
          dockedHeight > MAX_DOCKED_AD_HEIGHT &&
          pageIsOpen() &&
          this.topAdEl.id === "pw-oop-flex"
        ) {
          this.checkOversizedTopAd();
        }
      } else if (unitVisible) {
        inlineHeight = Math.ceil(rect.height);
      }
    }

    // The flex unit swaps between an inline expanded state (in the document
    // flow inside #pw-oop-flex_container) and a smaller fixed leaderboard once
    // scrolled past. Docking empties the container, which would yank the whole
    // page up by the expanded height mid-scroll — so once the unit has shown
    // inline, lock the container to that height for as long as the unit lives.
    // Dock/undock then never changes the document height, and the reserved
    // slot is refilled whenever Playwire re-expands the unit at the top.
    const container = document.getElementById("pw-oop-flex_container");
    if (container && this.topAdEl?.id === "pw-oop-flex") {
      if (!unitVisible) {
        this.reservedFlexHeight = 0;
      } else if (inlineHeight > this.reservedFlexHeight) {
        this.reservedFlexHeight = inlineHeight;
      }
      if (this.reservedFlexHeight > 0) {
        container.style.minHeight = `${this.reservedFlexHeight}px`;
      } else {
        container.style.removeProperty("min-height");
      }
    } else {
      this.reservedFlexHeight = 0;
      container?.style.removeProperty("min-height");
    }

    // --top-ad-height offsets the fixed/sticky bars (viewport-level, never
    // shifts the document). --top-ad-pad pushes the page content down and is
    // only needed when the docked banner has no reserved inline slot backing
    // it (e.g. the legacy #adBanner container, which is fixed from the start).
    const pad = this.reservedFlexHeight > 0 ? 0 : dockedHeight;
    this.setHtmlVar("--top-ad-height", dockedHeight);
    this.setHtmlVar("--top-ad-pad", pad);
  }

  private dockedHeight(el: HTMLElement): number {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (style.display === "none" || style.position !== "fixed") return 0;
    // Only make room while the banner is actually docked at the viewport
    // top — not while parked offscreen.
    if (rect.top >= window.innerHeight / 4) return 0;
    return Math.ceil(Math.max(0, rect.bottom));
  }

  private checkOversizedTopAd(): void {
    if (this.oversizeCheck !== null) return;
    const el = this.topAdEl;
    this.oversizeCheck = setTimeout(() => {
      this.oversizeCheck = null;
      if (el === null || el !== this.topAdEl) return;
      const height = this.dockedHeight(el);
      if (height > MAX_DOCKED_AD_HEIGHT && pageIsOpen()) {
        this.destroyOversizedTopAd(el, height);
      }
    }, OVERSIZE_SETTLE_MS);
  }

  private destroyOversizedTopAd(el: HTMLElement, height: number): void {
    this.oversizedTopAd = el;
    el.style.visibility = "hidden";
    reportEvent("top_ad_oversized", {
      height: String(height),
      ...creativeAttributes(el, "flex"),
    });
    this.updateTopAdHeight();
    // destroyUnits can throw synchronously or reject; neither may escape.
    Promise.resolve()
      .then(() => window.ramp?.destroyUnits?.("pw-oop-flex"))
      .catch((e: unknown) => {
        console.warn("error destroying oversized header ad", e);
      })
      .finally(() => {
        // Still here once the destroy settled: nothing else will remove it.
        if (document.getElementById("pw-oop-flex") === el) el.remove();
      });
  }

  private setHtmlVar(name: string, px: number): void {
    if (px > 0) {
      document.documentElement.style.setProperty(name, `${px}px`);
    } else {
      document.documentElement.style.removeProperty(name);
    }
  }

  public show(): void {
    this.loadGutterAds();
  }

  public close(): void {
    this.adLoaded = false;
    // index.html stubs window.ramp; without ramp.js (an ad blocker) there is
    // no destroyUnits and no units to destroy.
    if (typeof window.ramp?.destroyUnits === "function") {
      try {
        // Destroy gutter rails and the header ad. These are no-selector
        // units, registered under pw-oop- ids. The header ad must go too:
        // nothing hides #pw-oop-flex_container in-game and its docked state
        // is fixed at the viewport top, so it would sit over the map.
        Promise.all([
          window.ramp.destroyUnits("pw-oop-left_rail"),
          window.ramp.destroyUnits("pw-oop-right_rail"),
          window.ramp.destroyUnits("pw-oop-flex"),
        ])
          .then(() =>
            console.log("successfully destroyed gutter rails and header ad"),
          )
          .catch((e: unknown) => {
            console.warn("error destroying gutter rails and header ad", e);
          });
      } catch (e) {
        console.warn("error destroying gutter rails and header ad", e);
      }
    }
    // Adblock-detected users get NO in-game ads (the AdGatekeeper latch is
    // permanent, surviving the blocker being disabled), so the corner video
    // must not keep playing into the game for them. Blocker-free users keep
    // it — same policy as InGamePromo's bottom-left ad.
    if (!adGatekeeper.canShowAds) {
      this.destroyCornerAdVideo();
    }
  }

  // The game left its spawn phase: from here on, an ad frame over the map is
  // one that escaped its slot.
  public spawnPhaseEnded(): void {
    if (this.spawnEndedAt !== null) return;
    this.spawnEndedAt = performance.now();
    this.startStrayFrameScan();
  }

  // Polled rather than driven by the body observer: a frame can appear
  // through a style change alone, and watching every attribute in a game
  // costs more than a scan.
  private startStrayFrameScan(): void {
    this.strayFrameScan ??= setInterval(
      () => this.reportStrayAdFrames(),
      STRAY_FRAME_SCAN_MS,
    );
  }

  private stopStrayFrameScan(): void {
    if (this.strayFrameScan !== null) clearInterval(this.strayFrameScan);
    this.strayFrameScan = null;
  }

  // From the spawn phase on: an escaped ad is never one that belongs there.
  private removeEscapedAds(): void {
    if (!menuChromeIsTornDown()) return;
    for (const { root, attributes } of findEscapedAds()) {
      root.remove();
      this.reportAdFrame(attributes, "removed");
    }
  }

  // Reported, not removed: outside the confirmed escapes the match is a
  // heuristic, and some stray frames may be formats sold on purpose.
  private reportStrayAdFrames(): void {
    if (this.spawnEndedAt === null || !menuChromeIsTornDown()) {
      this.stopStrayFrameScan();
      return;
    }
    // First, so an escaped ad is reported once, as removed, not as stray.
    this.removeEscapedAds();
    for (const { root, attributes } of findStrayAdFrames()) {
      if (this.reportedStrayFrames.has(root)) continue;
      this.reportedStrayFrames.add(root);
      this.reportAdFrame(attributes, "reported");
    }
  }

  private reportAdFrame(
    attributes: Record<string, string>,
    action: "removed" | "reported",
  ): void {
    const spawnEndedAt = this.spawnEndedAt;
    reportEvent("ad_frame_in_game", {
      gameID: this.lobby?.gameID ?? "",
      lobbySource: this.lobby?.source ?? "",
      // Seconds since the spawn phase ended, empty during it. Named for the
      // bottom rail's destroy, which used to mark the spawn phase's end.
      secondsAfterDestroy:
        spawnEndedAt === null
          ? ""
          : String(Math.round((performance.now() - spawnEndedAt) / 1000)),
      ...attributes,
      action,
    });
  }

  private loadGutterAds(): void {
    if (!window.adsEnabled) return;
    console.log("loading ramp gutter rails and header ad");
    if (!window.ramp) {
      console.warn("Playwire RAMP not available");
      return;
    }

    if (this.adLoaded) {
      console.log("Ads already loaded, skipping");
      return;
    }

    try {
      window.ramp.que.push(() => {
        // The queue drains when ramp.js loads, which can be after a game has
        // started (close() found only the index.html stub and destroyed
        // nothing) or after the player turned out ad-free.
        if (menuChromeIsTornDown() || !window.adsEnabled) return;
        try {
          window.ramp.spaAddAds([
            { type: "left_rail" },
            { type: "right_rail" },
            // Header ad (GumGum flex leaderboard); the page shifts below it
            // via --top-ad-height / --top-ad-pad (see syncTopAd).
            ...(getGamesPlayed() >= FLEX_AD_MIN_GAMES_PLAYED
              ? [{ type: "flex" }]
              : []),
          ]);
          this.adLoaded = true;
          console.log("Gutter rails and header ad loaded");
        } catch (e) {
          console.log(e);
        }
      });
    } catch (error) {
      console.warn("Failed to load gutter rails and header ad:", error);
    }
  }

  private loadCornerAdVideo(): void {
    if (this.cornerAdLoaded || this.cornerAdDestroyed) return;
    if (window.innerWidth < 1280) return;
    if (!window.ramp) {
      console.warn("Playwire RAMP not available for corner_ad_video");
      return;
    }
    try {
      window.ramp.que.push(() => {
        try {
          window.ramp
            .addUnits([{ type: "corner_ad_video" }])
            .then(() => {
              // Game started while the unit was still loading — never show it.
              if (this.cornerAdDestroyed) return;
              this.cornerAdLoaded = true;
              window.ramp.displayUnits();
              console.log("corner_ad_video loaded");
            })
            .catch((e: unknown) => {
              console.warn("Failed to display corner_ad_video:", e);
            });
        } catch (e) {
          console.warn("Failed to add corner_ad_video:", e);
        }
      });
    } catch (error) {
      console.warn("Failed to load corner_ad_video:", error);
    }
  }

  private destroyCornerAdVideo(): void {
    // Latch first so an addUnits call still in flight skips displayUnits.
    this.cornerAdDestroyed = true;
    if (!this.cornerAdLoaded) return;
    this.cornerAdLoaded = false;
    try {
      window.ramp
        .destroyUnits("corner_ad_video")
        // No-selector units can be registered under a pw-oop- id (see
        // close); retry with the prefixed name if the plain
        // type isn't recognized.
        .catch(() => window.ramp.destroyUnits("pw-oop-corner_ad_video"))
        .then(() => console.log("corner_ad_video destroyed"))
        .catch((e: unknown) => {
          console.warn("Error destroying corner_ad_video:", e);
        });
    } catch (e) {
      console.warn("Error destroying corner_ad_video:", e);
    }
  }
}
