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
import { translateText } from "../../../Utils";
import type { ScenarioEditor } from "../../ScenarioEditor";

/** The units the settings can disable, as the lobby's settings list them. */
export const DISABLEABLE_UNITS: [UnitType, string][] = [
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
export const DEFAULT_ALLIANCE_MINUTES = 5;

/** The game settings, the lobby's options less what a scenario fixes. */
export function renderSettings(ed: ScenarioEditor) {
  const config = ed.doc!.config;
  const input = "rounded bg-zinc-800 px-2 py-1 text-white";
  const target = (e: Event) => e.target as HTMLInputElement;
  const check = (
    key:
      | "instantBuild"
      | "infiniteGold"
      | "infiniteTroops"
      | "donateGold"
      | "donateTroops",
    label: string,
  ) =>
    html`<label class="flex items-center gap-2">
      <input
        type="checkbox"
        .checked=${live(config[key])}
        @change=${(e: Event) => ed.setSetting(key, target(e).checked)}
      />
      ${translateText(label)}
    </label>`;
  const disabled = config.disabledUnits ?? [];
  const doomsday = config.doomsdayClock?.enabled === true;
  const overtime = config.overtime?.enabled === true;
  return html`
    <!-- Inert while a test play starts, as the tools panel is. Above
         the tools panel, which it overlaps on a narrow screen. -->
    <div
      class="absolute top-14 left-1/2 z-10 flex max-h-[calc(100%-4.5rem)] w-72 -translate-x-1/2 flex-col gap-2 overflow-y-auto rounded-lg bg-zinc-900/90 p-3 text-sm ${ed.starting ? "opacity-50" : ""}"
      ?inert=${ed.starting}
    >
      <div class="flex items-center justify-between">
        <h2 class="font-semibold">
          ${translateText("scenario_editor.settings")}
        </h2>
        <button
          class="text-lg leading-none text-zinc-400 hover:text-white"
          aria-label=${translateText("common.close")}
          @click=${() => ed.toggleSettings()}
        >
          &times;
        </button>
      </div>
      ${
        ed.settingsRemoved === null
          ? nothing
          : html`<p class="text-amber-300" role="status">
              ${translateText(
                "scenario_editor.settings_removed",
                ed.settingsRemoved,
              )}
            </p>`
      }
      <label class="flex flex-col gap-1">
        ${translateText("difficulty.difficulty")}
        <select
          class=${input}
          @change=${(e: Event) =>
            ed.setSetting(
              "difficulty",
              (e.target as HTMLSelectElement).value as Difficulty,
            )}
        >
          ${Object.values(Difficulty).map(
            (d) =>
              html`<option value=${d} .selected=${d === config.difficulty}>
                ${translateText(`difficulty.${d.toLowerCase()}`)}
              </option>`,
          )}
        </select>
      </label>
      <label
        class="flex flex-col gap-1"
        title=${translateText("scenario_editor.teams_hint")}
      >
        ${translateText("scenario_editor.teams")}
        <select
          class=${input}
          @change=${(e: Event) => {
            const n = Number((e.target as HTMLSelectElement).value);
            ed.setSetting("playerTeams", n === 0 ? undefined : n);
          }}
        >
          <option value="0" .selected=${config.playerTeams === undefined}>
            ${translateText("game_mode.ffa")}
          </option>
          ${SCENARIO_TEAMS.slice(1).map(
            (_, i) =>
              html`<option
                value=${i + 2}
                .selected=${config.playerTeams === i + 2}
              >
                ${translateText("mode_selector.teams_count", {
                  teamCount: i + 2,
                })}
              </option>`,
          )}
        </select>
      </label>
      ${check("instantBuild", "game_settings.instant_build")}
      ${check("infiniteGold", "game_settings.infinite_gold")}
      ${check("infiniteTroops", "game_settings.infinite_troops")}
      ${check("donateGold", "host_modal.donate_gold")}
      ${check("donateTroops", "host_modal.donate_troops")}
      <label class="flex items-center gap-2">
        <input
          type="checkbox"
          .checked=${live(config.waterNukes === true)}
          @change=${(e: Event) =>
            ed.setSetting("waterNukes", target(e).checked || undefined)}
        />
        ${translateText("game_settings.water_nukes")}
      </label>
      <div class="flex items-center gap-2">
        <label class="flex flex-1 items-center gap-2">
          <input
            type="checkbox"
            .checked=${live(doomsday)}
            @change=${(e: Event) =>
              ed.setSetting(
                "doomsdayClock",
                target(e).checked
                  ? { enabled: true, speed: "normal" }
                  : undefined,
              )}
          />
          ${translateText("game_settings.doomsday_clock")}
        </label>
        ${
          doomsday
            ? html`<select
                class=${input}
                @change=${(e: Event) =>
                  ed.setSetting("doomsdayClock", {
                    enabled: true,
                    speed: (e.target as HTMLSelectElement)
                      .value as DoomsdayClockSpeed,
                  })}
              >
                ${DOOMSDAY_CLOCK_SPEEDS.map(
                  (speed) =>
                    html`<option
                      value=${speed}
                      .selected=${
                        speed === (config.doomsdayClock?.speed ?? "normal")
                      }
                    >
                      ${translateText(`doomsday_clock_speed.${speed}`)}
                    </option>`,
                )}
              </select>`
            : nothing
        }
      </div>
      ${numberSetting(
        ed,
        "game_settings.max_timer",
        config.maxTimerValue ?? undefined,
        { min: 1, max: 120, step: "1", start: 30 },
        (v) => ed.setSetting("maxTimerValue", v),
      )}
      ${numberSetting(
        ed,
        "game_settings.gold_multiplier",
        config.goldMultiplier ?? undefined,
        { min: 0.1, max: 1000, step: "any", start: 2 },
        (v) => ed.setSetting("goldMultiplier", v),
      )}
      ${numberSetting(
        ed,
        "game_settings.custom_alliances",
        config.customAllianceDuration ?? undefined,
        { min: 0, max: 15, step: "1", start: DEFAULT_ALLIANCE_MINUTES },
        (v) => ed.setSetting("customAllianceDuration", v),
      )}
      ${
        config.customAllianceDuration === 0
          ? html`<p class="text-zinc-400">
              ${translateText("public_game_modifier.disable_alliances")}
            </p>`
          : nothing
      }
      ${numberSetting(
        ed,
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
      <div class="flex flex-col gap-1 border-t border-zinc-700 pt-2">
        ${translateText("game_settings.disable_units")}
        ${DISABLEABLE_UNITS.map(
          ([type, label]) =>
            html`<label class="flex items-center gap-2">
              <input
                type="checkbox"
                .checked=${live(disabled.includes(type))}
                @change=${(e: Event) => {
                  const units = disabled.filter((u) => u !== type);
                  if (target(e).checked) units.push(type);
                  ed.setSetting(
                    "disabledUnits",
                    units.length > 0 ? units : undefined,
                  );
                }}
              />
              ${translateText(label)}
            </label>`,
        )}
      </div>
    </div>
  `;
}

/**
 * A setting that is either the game's default or a number: a checkbox
 * that sets it, to `start`, or clears it, and the number beside it.
 */
export function numberSetting(
  ed: ScenarioEditor,
  label: string,
  value: number | undefined,
  range: { min: number; max: number; step: string; start: number },
  set: (value: number | undefined) => void,
  on = value !== undefined,
) {
  return html`
    <div class="flex items-center gap-2">
      <label class="flex flex-1 items-center gap-2">
        <input
          type="checkbox"
          .checked=${live(on)}
          @change=${(e: Event) =>
            set(
              (e.target as HTMLInputElement).checked ? range.start : undefined,
            )}
        />
        ${translateText(label)}
      </label>
      <input
        type="number"
        min=${range.min}
        max=${range.max}
        step=${range.step}
        class="w-20 rounded bg-zinc-800 px-2 py-1 text-white disabled:opacity-50"
        aria-label=${translateText(label)}
        ?disabled=${!on}
        .value=${live(on ? String(value ?? range.start) : "")}
        @change=${(e: Event) =>
          set((e.target as HTMLInputElement).valueAsNumber)}
      />
    </div>
  `;
}
