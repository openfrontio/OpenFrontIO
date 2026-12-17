import { html } from "lit";
import type { UserSettings } from "../../UserSettings";
import {
  applyReducedMotion,
  prefersReducedMotion,
} from "../../utilities/ReducedMotion";
import { translateText } from "../../Utils";
import "../baseComponents/setting/SettingToggle";

/**
 * Reduce motion, in the settings page and the in-game settings. It shows the
 * system's preference until the player sets it; their choice then wins both
 * ways.
 */
export function reduceMotionSetting(settings: UserSettings) {
  return html`
    <setting-toggle
      label=${translateText("user_setting.reduce_motion_label")}
      description=${translateText("user_setting.reduce_motion_desc")}
      id="reduce-motion-toggle"
      .checked=${prefersReducedMotion()}
      @change=${(event: Event) => {
        settings.setReduceMotion((event.target as HTMLInputElement).checked);
        applyReducedMotion(settings);
      }}
    ></setting-toggle>
  `;
}
