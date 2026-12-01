import { html, nothing } from "lit";
import {
  applyHudScale,
  HUD_SCALE_OPTIONS,
  hudScaleSupported,
} from "../../HudScale";
import type { UserSettings } from "../../UserSettings";
import { translateText } from "../../Utils";
import "../baseComponents/setting/SettingSelect";

/** The in-game HUD's size, in the settings page and the in-game settings. */
export function hudScaleSetting(settings: UserSettings) {
  if (!hudScaleSupported()) return nothing;
  const options = [
    { value: "auto", label: translateText("user_setting.hud_scale_auto") },
    ...HUD_SCALE_OPTIONS.map((scale) => ({
      value: scale,
      label: translateText("user_setting.display_ui_scale_option", { scale }),
    })),
  ];
  return html`
    <setting-select
      label=${translateText("user_setting.hud_scale_label")}
      description=${translateText("user_setting.hud_scale_desc")}
      .options=${options}
      .value=${String(settings.hudScale() ?? "auto")}
      @change=${(event: CustomEvent<{ value: number | string }>) => {
        const value = event.detail.value;
        settings.setHudScale(typeof value === "number" ? value : null);
        applyHudScale(settings);
      }}
    ></setting-select>
  `;
}
