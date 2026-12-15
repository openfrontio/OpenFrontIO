import { html, nothing } from "lit";
import {
  applyHudScale,
  HUD_SCALE_OPTIONS,
  hudScaleSupported,
  NOTIFICATION_SCALE_OPTIONS,
} from "../../HudScale";
import type { UserSettings } from "../../UserSettings";
import { translateText } from "../../Utils";
import "../baseComponents/setting/SettingSelect";

function scaleSelect(
  label: string,
  description: string,
  scales: readonly number[],
  value: number | null,
  save: (value: number | null) => void,
) {
  const options = [
    { value: "auto", label: translateText("user_setting.hud_scale_auto") },
    ...scales.map((scale) => ({
      value: scale,
      label: translateText("user_setting.display_ui_scale_option", { scale }),
    })),
  ];
  return html`
    <setting-select
      label=${label}
      description=${description}
      .options=${options}
      .value=${String(value ?? "auto")}
      @change=${(event: CustomEvent<{ value: number | string }>) => {
        const value = event.detail.value;
        save(typeof value === "number" ? value : null);
      }}
    ></setting-select>
  `;
}

/** The in-game HUD's size, in the settings page and the in-game settings. */
export function hudScaleSetting(settings: UserSettings) {
  if (!hudScaleSupported()) return nothing;
  return scaleSelect(
    translateText("user_setting.hud_scale_label"),
    translateText("user_setting.hud_scale_desc"),
    HUD_SCALE_OPTIONS,
    settings.hudScale(),
    (value) => {
      settings.setHudScale(value);
      applyHudScale(settings);
    },
  );
}

/** The notifications' size, shown right after the HUD's. */
export function notificationScaleSetting(settings: UserSettings) {
  if (!hudScaleSupported()) return nothing;
  return scaleSelect(
    translateText("user_setting.notification_scale_label"),
    translateText("user_setting.notification_scale_desc"),
    NOTIFICATION_SCALE_OPTIONS,
    settings.notificationScale(),
    (value) => {
      settings.setNotificationScale(value);
      applyHudScale(settings);
    },
  );
}
