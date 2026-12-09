import {
  GRAPHICS_KEY,
  USER_SETTINGS_CHANGED_EVENT,
  type UserSettings,
} from "./UserSettings";

/**
 * The threat colour: what marks an attack coming at me (the attack rows, the
 * Retaliate button, the feed's detonated row, the incoming troop labels on
 * the map). Its defaults are in tokens.css. With the colourblind palette it
 * becomes the map's colourblind enemy colour, an orange that red-blind eyes
 * still tell from blue and green.
 */
export const THREAT_COLORBLIND = "#d55e00";

/** The incoming troop labels on the map, by default: red-400. */
const THREAT_MAP_LABEL = "#f87171";

// The colourblind variants, from the one hue: the troop text is lighter so
// it reads on the navy, and the Retaliate button is darker, so its white
// icon keeps a 4.5:1 contrast (the hue itself gives 3.9:1).
const COLORBLIND_TOKENS: readonly [string, string][] = [
  ["--color-hud-threat", THREAT_COLORBLIND],
  [
    "--color-hud-threat-text",
    "color-mix(in srgb, var(--color-hud-threat) 45%, white)",
  ],
  [
    "--color-hud-threat-strong",
    "color-mix(in srgb, var(--color-hud-threat) 85%, black)",
  ],
];

/**
 * Whether the threat colour follows the colourblind palette. Read from the
 * graphics settings, not from a preset, so a player who picked the palette
 * before this colour existed gets it too. graphicsOverrides() parses the
 * stored JSON on every call: callers read this when the settings change, not
 * every frame.
 */
export function threatColorblind(settings: UserSettings): boolean {
  return settings.graphicsOverrides().palette === "colorblind";
}

/** The incoming troop labels' colour on the map, as #rrggbb. */
export function threatMapLabelColor(settings: UserSettings): string {
  return threatColorblind(settings) ? THREAT_COLORBLIND : THREAT_MAP_LABEL;
}

let current: UserSettings | null = null;

function apply(settings: UserSettings) {
  const style = document.documentElement.style;
  const colorblind = threatColorblind(settings);
  for (const [name, value] of COLORBLIND_TOKENS) {
    if (colorblind) style.setProperty(name, value);
    else style.removeProperty(name);
  }
}

/**
 * Sets the threat colour on <html> now, and again whenever the graphics
 * settings change, in a game, a replay or the settings page.
 */
export function applyHudThreat(settings: UserSettings): void {
  const listening = current !== null;
  current = settings;
  apply(settings);
  if (listening) return;
  globalThis.addEventListener(
    `${USER_SETTINGS_CHANGED_EVENT}:${GRAPHICS_KEY}`,
    () => {
      if (current) apply(current);
    },
  );
}
