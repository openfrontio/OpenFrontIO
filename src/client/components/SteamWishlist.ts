import { html, LitElement, nothing } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { isDesktopShell } from "../DesktopShell";
import { gamePortal } from "../GamePortal";
import { analytics, analyticsPlatform } from "../tracking/Analytics";
import { translateText } from "../Utils";

const STEAM_APP_ID = "3560670";
/** The Deluxe edition, which carries the scenario editor. */
export const STEAM_DELUXE_APP_ID = 5037540;

/** Nominal size of Steam's store widget, as published in its embed snippet. */
const WIDGET_WIDTH = 646;
const WIDGET_HEIGHT = 190;

/**
 * Narrowest the iframe may be laid out at. Steam's widget stylesheet has a
 * `max-width: 500px` breakpoint that stacks the capsule above the description
 * and overflows the card's fixed height. Media queries inside an iframe match
 * against the iframe's own width, so staying just above the breakpoint keeps
 * the wide layout — which itself wraps down to ~340px without clipping.
 */
const WIDGET_MIN_WIDTH = 501;

/**
 * Steam's store widget for OpenFront.
 *
 * UTM parameters are forwarded by Steam into every link the widget renders
 * (store page, "Wishlist on Steam" button), so `campaign` is what shows up in
 * the Steamworks UTM analytics dashboard. Steam requires at least one of
 * utm_source / utm_campaign for a click to be attributed.
 *
 * utm_content is the platform the player is on (web, crazygames, ...), so the
 * same dashboard splits each placement by platform.
 *
 * See https://partner.steamgames.com/doc/marketing/utm_analytics
 */
function steamWidgetUrl(campaign: string): string {
  return steamUrl(`widget/${STEAM_APP_ID}/`, "widget", campaign);
}

/** Store page for OpenFront, tagged for the same UTM dashboard. */
export function steamStoreUrl(campaign: string): string {
  return steamUrl(`app/${STEAM_APP_ID}/OpenFront/`, "link", campaign);
}

/** Store page for the Deluxe edition, tagged for the same UTM dashboard. */
export function steamDeluxeUrl(campaign: string): string {
  return steamUrl(`app/${STEAM_DELUXE_APP_ID}/`, "link", campaign);
}

function steamUrl(path: string, medium: string, campaign: string): string {
  const params = new URLSearchParams({
    utm_source: "openfront",
    utm_medium: medium,
    utm_campaign: campaign,
    utm_content: analyticsPlatform(),
  });
  return `https://store.steampowered.com/${path}?${params}`;
}

/** How much of a Steam call-to-action must be on screen to count as seen. */
const SEEN_RATIO = 0.5;

// The placements counted seen this page load.
const seenPlacements = new Set<string>();

/**
 * Counts `target` seen (steam_cta_view) the first time half of it is on
 * screen, once per placement per page load. A box with no size (a hidden
 * placement) never counts. Returns the function that stops watching.
 */
export function watchSteamCtaView(
  target: Element,
  placement: string,
  kind: "widget" | "button",
): () => void {
  if (
    seenPlacements.has(placement) ||
    typeof IntersectionObserver === "undefined"
  ) {
    return () => {};
  }
  const observer = new IntersectionObserver(
    (entries) => {
      const inView = entries.some(
        (e) =>
          e.intersectionRatio >= SEEN_RATIO &&
          e.boundingClientRect.width > 0 &&
          e.boundingClientRect.height > 0,
      );
      if (!inView || seenPlacements.has(placement)) return;
      seenPlacements.add(placement);
      observer.disconnect();
      analytics().track({ event: "steam_cta_view", placement, kind });
    },
    { threshold: SEEN_RATIO },
  );
  observer.observe(target);
  return () => observer.disconnect();
}

/**
 * Embeds the Steam store widget so players can wishlist without leaving the
 * game. Self-hides inside the Steam desktop build — those players arrived via
 * Steam already.
 *
 * The iframe is laid out between {@link WIDGET_MIN_WIDTH} and the widget's
 * native 646px and only downscaled once the container is narrower than that
 * floor, so text stays full size on everything but phones.
 */
@customElement("steam-wishlist")
export class SteamWishlist extends LitElement {
  /** UTM campaign identifying the placement, e.g. "homepage" or "winmodal". */
  @property({ type: String }) campaign = "";

  /**
   * Set false to keep the iframe out of the DOM entirely. Placements that stay
   * mounted while hidden (the win modal) use this so no browsing context is
   * created and Steam is only contacted once the widget is actually on screen.
   * The wrapper still reserves its height, so flipping this causes no jump.
   */
  @property({ type: Boolean }) active = true;

  @state() private containerWidth = WIDGET_WIDTH;

  // null, not undefined, while nothing is rendered (Lit's @query).
  @query(".steam-wishlist-frame") private frame!: HTMLElement | null;

  private resizeObserver?: ResizeObserver;
  private stopSeen?: () => void;

  createRenderRoot() {
    return this;
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.stopSeen?.();
    this.stopSeen = undefined;
  }

  protected updated() {
    if (this.frame === null) {
      // Hidden on Steam and Poki — nothing rendered to measure.
      this.resizeObserver?.disconnect();
      this.resizeObserver = undefined;
      this.stopSeen?.();
      this.stopSeen = undefined;
      return;
    }
    // Seen only with the iframe in: an inactive placement shows no widget.
    // Clicks inside Steam's iframe can't be seen from here; Steam's UTM
    // report counts them.
    if (!this.active) {
      this.stopSeen?.();
      this.stopSeen = undefined;
    } else {
      this.stopSeen ??= watchSteamCtaView(this.frame, this.campaign, "widget");
    }
    if (this.resizeObserver === undefined) {
      this.resizeObserver = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width ?? 0;
        // Width is unaffected by the height we set from it, so this settles
        // after one pass.
        if (width > 0) this.containerWidth = width;
      });
      this.resizeObserver.observe(this.frame);
    }
  }

  // The iframe's color-scheme is light, Steam's own: the page is dark
  // (index.html), and an iframe whose color scheme differs from its
  // document's gets an opaque white backdrop, a white strip under the card.
  render() {
    // Poki doesn't allow promoting other platforms, and neither app shell
    // shows it: the Steam app has nothing to wishlist, and the Android app
    // must not send the player to another store.
    if (isDesktopShell() || gamePortal.name() === "poki") return nothing;

    const frameWidth = Math.min(
      WIDGET_WIDTH,
      Math.max(WIDGET_MIN_WIDTH, this.containerWidth),
    );
    const scale = Math.min(1, this.containerWidth / frameWidth);

    return html`
      <div
        class="steam-wishlist-frame w-full mx-auto overflow-hidden"
        style="max-width: ${WIDGET_WIDTH}px; height: ${WIDGET_HEIGHT * scale}px"
      >
        ${
          this.active
            ? html`
                <iframe
                  class="block border-0 origin-top-left"
                  width=${frameWidth}
                  height=${WIDGET_HEIGHT}
                  style="transform: scale(${scale}); color-scheme: light"
                  src=${steamWidgetUrl(this.campaign)}
                  title=${translateText("steam_wishlist.buy_on_steam")}
                  loading="lazy"
                  scrolling="no"
                ></iframe>
              `
            : nothing
        }
      </div>
    `;
  }
}
