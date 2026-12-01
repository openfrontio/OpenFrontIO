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
  if (hudScaleSupported()) {
    // The Steam shell zooms the whole page through its own UI scale setting,
    // which already shrinks the viewport this would measure.
    const auto = isSteamShell()
      ? 1
      : autoHudScale(window.innerWidth, window.innerHeight);
    scale = settings.hudScale() ?? auto;
  }
  document.documentElement.style.setProperty("--hud-scale", `${scale}`);
}

let listening = false;

/** Sets the HUD's zoom now and again whenever the window resizes. */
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
