/**
 * The scenario's game settings.
 */

import { SCENARIO_TEAMS } from "@openfront/engine-api/EditorCommands";
import { Difficulty, UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  DOOMSDAY_CLOCK_SPEEDS,
  type DoomsdayClockSpeed,
} from "@openfront/engine-lib/game/DoomsdayClock";
import { html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import "../../../components/OfIcon";
import { styledSelect } from "../../../components/ui/StyledSelect";
import { HUD_ICON_BUTTON } from "../../../hud/HudModal";
import { translateText } from "../../../Utils";
import type { ScenarioConfig } from "../../ScenarioDocument";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { field, INPUT, note, POPOVER, switchRow } from "../EditorControls";

/** The units the settings can disable, as the lobby's settings list them. */
const DISABLEABLE_UNITS: [UnitType, string][] = [
  [UnitType.City, "unit_type.city"],
  [UnitType.DefensePost, "unit_type.defense_post"],
  [UnitType.Port, "unit_type.port"],
  [UnitType.Warship, "unit_type.warship"],
  [UnitType.TransportShip, "unit_type.boat"],
  [UnitType.MissileSilo, "unit_type.missile_silo"],
  [UnitType.SAMLauncher, "unit_type.sam_launcher"],
  [UnitType.AtomBomb, "unit_type.atom_bomb"],
  [UnitType.HydrogenBomb, "unit_type.hydrogen_bomb"],
  [UnitType.MIRV, "unit_type.mirv"],
  [UnitType.Factory, "unit_type.factory"],
];

/** The game's alliance duration in minutes, when the settings don't set one. */
const DEFAULT_ALLIANCE_MINUTES = 5;

/** The game settings, the lobby's options less what a scenario fixes. */
export function renderSettings(ed: ScenarioEditor) {
  const config = ed.doc!.config;
  const check = (
    key:
      | "instantBuild"
      | "infiniteGold"
      | "infiniteTroops"
      | "donateGold"
      | "donateTroops",
    label: string,
  ) =>
    switchRow(translateText(label), config[key], (on) =>
      ed.setSetting(key, on),
    );
  const overtime = config.overtime?.enabled === true;
  const difficulty = translateText("difficulty.difficulty");
  const teams = translateText("scenario_editor.teams");
  const close = translateText("common.close");
  return html`
    <!-- Inert while a test play starts, as the tools panel is. -->
    <div
      class="${POPOVER} w-80 max-w-[calc(100%-1rem)] ${ed.starting ? "opacity-50" : ""}"
      ?inert=${ed.starting}
    >
      <div class="flex items-center justify-between">
        <h2 class="font-semibold">
          ${translateText("scenario_editor.settings")}
        </h2>
        <button
          class=${HUD_ICON_BUTTON}
          aria-label=${close}
          title=${close}
          @click=${() => ed.toggleSettings()}
        >
          <of-icon name="close" size="16"></of-icon>
        </button>
      </div>
      ${
        ed.settingsRemoved === null
          ? nothing
          : note(
              translateText(
                "scenario_editor.settings_removed",
                ed.settingsRemoved,
              ),
              "warning",
            )
      }
      ${field(
        difficulty,
        styledSelect({
          ariaLabel: difficulty,
          value: config.difficulty,
          options: Object.values(Difficulty).map((d) => ({
            value: d,
            label: translateText(`difficulty.${d.toLowerCase()}`),
          })),
          onChange: (d) => ed.setSetting("difficulty", d as Difficulty),
        }),
      )}
      <div title=${translateText("scenario_editor.teams_hint")}>
        ${field(
          teams,
          styledSelect({
            ariaLabel: teams,
            value: String(config.playerTeams ?? 0),
            options: [
              { value: "0", label: translateText("game_mode.ffa") },
              ...SCENARIO_TEAMS.slice(1).map((_, i) => ({
                value: String(i + 2),
                label: translateText("mode_selector.teams_count", {
                  teamCount: i + 2,
                }),
              })),
            ],
            onChange: (n) =>
              ed.setSetting("playerTeams", n === "0" ? undefined : Number(n)),
          }),
        )}
      </div>
      ${check("instantBuild", "game_settings.instant_build")}
      ${check("infiniteGold", "game_settings.infinite_gold")}
      ${check("infiniteTroops", "game_settings.infinite_troops")}
      ${check("donateGold", "host_modal.donate_gold")}
      ${check("donateTroops", "host_modal.donate_troops")}
      ${switchRow(
        translateText("game_settings.water_nukes"),
        config.waterNukes === true,
        (on) => ed.setSetting("waterNukes", on || undefined),
      )}
      ${renderDoomsday(ed, config)}
      ${numberSetting(
        "game_settings.max_timer",
        config.maxTimerValue ?? undefined,
        { min: 1, max: 120, step: "1", start: 30 },
        (v) => ed.setSetting("maxTimerValue", v),
      )}
      ${numberSetting(
        "game_settings.gold_multiplier",
        config.goldMultiplier ?? undefined,
        { min: 0.1, max: 1000, step: "any", start: 2 },
        (v) => ed.setSetting("goldMultiplier", v),
      )}
      ${numberSetting(
        "game_settings.custom_alliances",
        config.customAllianceDuration ?? undefined,
        { min: 0, max: 15, step: "1", start: DEFAULT_ALLIANCE_MINUTES },
        (v) => ed.setSetting("customAllianceDuration", v),
      )}
      ${
        config.customAllianceDuration === 0
          ? note(translateText("public_game_modifier.disable_alliances"))
          : nothing
      }
      ${numberSetting(
        "game_settings.overtime",
        overtime ? config.overtime?.startMinutes : undefined,
        { min: 1, max: 120, step: "1", start: 30 },
        (v) =>
          ed.setSetting(
            "overtime",
            v === undefined ? undefined : { enabled: true, startMinutes: v },
          ),
        // Enabled with no start minute set: the game's default.
        overtime,
      )}
      ${renderDisabledUnits(ed, config)}
    </div>
  `;
}

function renderDoomsday(ed: ScenarioEditor, config: ScenarioConfig) {
  const on = config.doomsdayClock?.enabled === true;
  const label = translateText("game_settings.doomsday_clock");
  return html`
    ${switchRow(label, on, (checked) =>
      ed.setSetting(
        "doomsdayClock",
        checked ? { enabled: true, speed: "normal" } : undefined,
      ),
    )}
    ${
      on
        ? styledSelect({
            ariaLabel: label,
            value: config.doomsdayClock?.speed ?? "normal",
            options: DOOMSDAY_CLOCK_SPEEDS.map((speed) => ({
              value: speed,
              label: translateText(`doomsday_clock_speed.${speed}`),
            })),
            onChange: (speed) =>
              ed.setSetting("doomsdayClock", {
                enabled: true,
                speed: speed as DoomsdayClockSpeed,
              }),
          })
        : nothing
    }
  `;
}

/** The units players can't build: on means disabled, as in the lobby. */
function renderDisabledUnits(ed: ScenarioEditor, config: ScenarioConfig) {
  const disabled = config.disabledUnits ?? [];
  return html`
    <div class="flex flex-col gap-2 border-t border-white/10 pt-3">
      <h3 class="font-semibold">
        ${translateText("game_settings.disable_units")}
      </h3>
      ${DISABLEABLE_UNITS.map(([type, label]) =>
        switchRow(translateText(label), disabled.includes(type), (on) => {
          const units = disabled.filter((u) => u !== type);
          if (on) units.push(type);
          ed.setSetting("disabledUnits", units.length > 0 ? units : undefined);
        }),
      )}
    </div>
  `;
}

/**
 * A setting that is either the game's default or a number: a switch that
 * sets it, to `start`, or clears it, and the number under it.
 */
function numberSetting(
  label: string,
  value: number | undefined,
  range: { min: number; max: number; step: string; start: number },
  set: (value: number | undefined) => void,
  on = value !== undefined,
) {
  const text = translateText(label);
  return html`
    ${switchRow(text, on, (checked) => set(checked ? range.start : undefined))}
    ${
      on
        ? html`<input
            type="number"
            min=${range.min}
            max=${range.max}
            step=${range.step}
            class="${INPUT} w-24 shrink-0 self-end"
            aria-label=${text}
            .value=${live(String(value ?? range.start))}
            @change=${(e: Event) =>
              set((e.target as HTMLInputElement).valueAsNumber)}
          />`
        : nothing
    }
  `;
}
