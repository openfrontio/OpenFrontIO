/**
 * Applies the player's HUD opacity to the page: --hud-opacity on <html>,
 * which the panels' colours fade with, and `hud-opaque` at 100%. There the
 * panels draw no blur (tokens.css): they are opaque enough to hide the map
 * without it, and a blurred panel is drawn again on every frame the map
 * moves behind it.
 */
export function applyHudOpacity(opacity: number): void {
  const root = document.documentElement;
  root.style.setProperty("--hud-opacity", String(opacity));
  root.classList.toggle("hud-opaque", opacity >= 1);
}
