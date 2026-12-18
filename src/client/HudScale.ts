import { isSteamShell } from "./DesktopShell";
import type { UserSettings } from "./UserSettings";

/**
 * The in-game HUD's size. Panels are laid out in CSS pixels, so on a large
 * monitor at 100% OS scaling they cover a small share of the screen. The
 * `hud-zoom` utility zooms them by `--hud-scale`, set on <html> here.
 *
 * Automatic keeps the share a 1920x1080 screen gives, up to AUTO_MAX: the
 * smaller of the two ratios, so a wide or tall window doesn't overflow along
 * its short side. Never below 1: small screens keep their own layouts.
 */
export const HUD_SCALE_OPTIONS: readonly number[] = [
  0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2,
];

const REFERENCE_WIDTH = 1920;
const REFERENCE_HEIGHT = 1080;
const AUTO_MAX = 1.5;

export function autoHudScale(width: number, height: number): number {
  const ratio = Math.min(width / REFERENCE_WIDTH, height / REFERENCE_HEIGHT);
  // Rounded so a window dragged a pixel wider doesn't relayout the HUD.
  const scale = Math.round(ratio * 20) / 20;
  return Math.min(AUTO_MAX, Math.max(1, scale));
}

/**
 * The notifications' size (the events column: chat, event feed, alliance
 * requests), zoomed by `--hud-feed-scale` through the `hud-zoom-feed`
 * utility. Options are absolute sizes, like the HUD's.
 */
export const NOTIFICATION_SCALE_OPTIONS: readonly number[] = [
  0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5,
];

const FEED_AUTO_FACTOR = 1.15;
const FEED_AUTO_MAX = 2.25;

/**
 * Automatic: a little larger than the HUD's share of a 1920x1080 screen, and
 * past the HUD's cap on 4K, where text read at a glance is still small. From
 * the unrounded ratio, so it grows smoothly from 1080p instead of jumping.
 * Never below the HUD size in use: the feed shouldn't shrink next to it.
 */
export function autoNotificationScale(
  hudScale: number,
  width: number,
  height: number,
): number {
  const ratio = Math.min(width / REFERENCE_WIDTH, height / REFERENCE_HEIGHT);
  const scale = Math.round(ratio * FEED_AUTO_FACTOR * 20) / 20;
  return Math.max(hudScale, Math.min(FEED_AUTO_MAX, scale));
}

// The HUD's layouts switch on the window's width, but a zoomed HUD only has
// the window divided by its zoom. This is the room, in the HUD's own pixels,
// it needs at its widest: the top row (leaderboard, player card, sidebar) is
// up to 1173 wide.
const HUD_MIN_WIDTH = 1180;
const HUD_MIN_HEIGHT = 600;

/** Rounded down, so the size found always fits. */
function floorToStep(value: number): number {
  return Math.floor(value * 20 + 1e-9) / 20;
}

/**
 * The largest HUD size the window holds: a chosen or automatic size above it
 * is drawn at this one. Never below 1: a smaller window keeps its own layout
 * at the HUD's size, and a size chosen below 1 stays as it is.
 */
export function maxHudScale(width: number, height: number): number {
  const fit = Math.min(width / HUD_MIN_WIDTH, height / HUD_MIN_HEIGHT);
  return Math.max(1, floorToStep(fit));
}

// Tailwind's sm and lg, and the bottom HUD's middle column (the control
// panel) and side padding there, in the HUD's pixels.
const SM = 640;
const LG = 1024;
const PADDED = 1200;
const HUD_COLUMN = 500;
const HUD_PADDING = 32;
// Below this width, in its own pixels, the feed's rows wrap into a sliver.
const FEED_MIN_WIDTH = 320;

/** The width on screen of the bottom HUD's notifications column. */
function feedColumnWidth(hudScale: number, width: number): number {
  if (width < SM) return width;
  if (width < LG) return width - HUD_COLUMN * hudScale;
  const padding = width >= PADDED ? HUD_PADDING : 0;
  return (width - (HUD_COLUMN + padding) * hudScale) / 2;
}

/**
 * The largest notifications size the window holds next to a HUD drawn at
 * `hudScale`: the feed keeps FEED_MIN_WIDTH of its own pixels in its column.
 * Never below the HUD's size: the feed then wraps in its column as the HUD's
 * own panels do.
 */
export function maxNotificationScale(hudScale: number, width: number): number {
  const fit = feedColumnWidth(hudScale, width) / FEED_MIN_WIDTH;
  return Math.max(hudScale, floorToStep(fit));
}

/**
 * Whether the browser has standardized CSS zoom (Chrome 128, Firefox 126,
 * Safari 26.4). Older ones zoom without currentCSSZoom, which the HUD reads to
 * place what it positions, and measure zoomed boxes differently: the HUD
 * stays at its size there.
 */
export function hudScaleSupported(): boolean {
  return (
    typeof Element !== "undefined" && "currentCSSZoom" in Element.prototype
  );
}

function apply(settings: UserSettings) {
  let scale = 1;
  let feedScale = 1;
  if (hudScaleSupported()) {
    const { innerWidth: width, innerHeight: height } = window;
    // The Steam shell zooms the whole page through its own UI scale setting,
    // which already shrinks the viewport this would measure.
    const steam = isSteamShell();
    scale = Math.min(
      settings.hudScale() ?? (steam ? 1 : autoHudScale(width, height)),
      maxHudScale(width, height),
    );
    feedScale = Math.min(
      settings.notificationScale() ??
        (steam ? scale : autoNotificationScale(scale, width, height)),
      maxNotificationScale(scale, width),
    );
  }
  const style = document.documentElement.style;
  style.setProperty("--hud-scale", `${scale}`);
  style.setProperty("--hud-feed-scale", `${feedScale}`);
}

let listening = false;

/**
 * Sets the HUD's and the notifications' zoom now and again whenever the
 * window resizes.
 */
export function applyHudScale(settings: UserSettings) {
  apply(settings);
  if (listening) return;
  listening = true;
  window.addEventListener("resize", () => apply(settings));
}

/**
 * Draws a popover under <body> at the zoom of the HUD part it belongs to, and
 * returns that zoom: its left and top are then in zoomed pixels, so a
 * position measured on screen (getBoundingClientRect) is divided by it.
 */
export function matchHudZoom(portal: HTMLElement, owner: Element | null) {
  const zoom = owner?.currentCSSZoom ?? 1;
  portal.style.setProperty("--hud-zoom", `${zoom}`);
  portal.style.zoom = `${zoom}`;
  return zoom;
}
