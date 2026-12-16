/**
 * The scenario's nations, on the Scenario tab.
 */

import type { ScenarioTeam } from "@openfront/engine-api/EditorCommands";
import { html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import { getTranslatedPlayerTeamLabel, translateText } from "../../../Utils";
import {
  MAX_NATIONS,
  type ScenarioNation,
  allianceIndex,
  alliancesAllowed,
  scenarioTeams,
} from "../../ScenarioDocument";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { renderNameAndFlag } from "./NationFields";

/**
 * The scenario's nations, the Scenario tab's Nations tool. Picking one
 * makes it what the territory brush paints, or nobody to erase, and whose
 * warships the units tool places. The picked one's fields are edited
 * below the list.
 */
export function renderNations(ed: ScenarioEditor) {
  const doc = ed.doc!;
  const selected = ed.selectedNation();
  const button =
    "rounded px-2 py-1 disabled:opacity-50 aria-pressed:bg-blue-600 bg-zinc-700 hover:bg-zinc-600 aria-pressed:hover:bg-blue-500";
  const pick = (id: string | null, label: string) =>
    html`<li>
      <button
        class="${button} w-full truncate text-left"
        aria-pressed=${(selected?.id ?? null) === id}
        @click=${() => {
          ed.nationId = id;
          ed.spawnProblem = false;
        }}
      >
        ${label}
      </button>
    </li>`;
  return html`
    <div
      class="flex items-center justify-between gap-2 border-t border-zinc-700 pt-2"
    >
      <h2 class="font-semibold">
        ${translateText("scenario_editor.nations", {
          count: doc.nations.length,
          max: MAX_NATIONS,
        })}
      </h2>
      <button
        class=${button}
        ?disabled=${doc.nations.length >= MAX_NATIONS}
        @click=${() => ed.addNation()}
      >
        ${translateText("scenario_editor.add_nation")}
      </button>
    </div>
    <ul class="flex max-h-60 shrink-0 flex-col gap-1 overflow-y-auto">
      ${
        // Nobody is the territory brush's eraser.
        pick(null, translateText("scenario_editor.nobody"))
      }
      ${doc.nations.map((n) => pick(n.id, n.name))}
    </ul>
    ${selected === null ? nothing : renderNation(ed, selected)}
  `;
}

export function renderNation(ed: ScenarioEditor, n: ScenarioNation) {
  return html`
    <div class="flex flex-col gap-2 border-t border-zinc-700 pt-2">
      ${renderNameAndFlag(ed, n, (fields) => ed.setNation(n, fields))}
      ${renderScenarioFields(ed, n)} ${renderAllies(ed, n)}
      <button
        class="rounded bg-red-700 px-2 py-1 hover:bg-red-600"
        @click=${() => ed.applyEdit({ type: "remove_nation", id: n.id })}
      >
        ${translateText("scenario_editor.remove_nation")}
      </button>
    </div>
  `;
}

/** The nation's team, troops, gold and whether a player may take it. */
export function renderScenarioFields(ed: ScenarioEditor, n: ScenarioNation) {
  const input = "rounded bg-zinc-800 px-2 py-1 text-white";
  const target = (e: Event) => e.target as HTMLInputElement;
  const teams = scenarioTeams(ed.doc!.config);
  return html`
    ${
      teams.length === 0
        ? nothing
        : html`<label class="flex flex-col gap-1">
            ${translateText("scenario_editor.team")}
            <select
              class=${input}
              @change=${(e: Event) =>
                ed.setNation(n, {
                  team: (e.target as HTMLSelectElement).value as ScenarioTeam,
                })}
            >
              ${teams.map(
                (team) =>
                  html`<option value=${team} .selected=${team === n.team}>
                    ${getTranslatedPlayerTeamLabel(team)}
                  </option>`,
              )}
            </select>
          </label>`
    }
    <label class="flex flex-col gap-1">
      ${translateText("scenario_editor.troops")}
      <input
        type="number"
        min="0"
        step="1"
        class=${input}
        .value=${live(String(n.troops))}
        @change=${(e: Event) =>
          ed.setNation(n, { troops: target(e).valueAsNumber })}
      />
    </label>
    <label class="flex flex-col gap-1">
      ${translateText("scenario_editor.gold")}
      <input
        type="number"
        min="0"
        step="1"
        class=${input}
        .value=${live(String(n.gold))}
        @change=${(e: Event) =>
          ed.setNation(n, { gold: target(e).valueAsNumber })}
      />
    </label>
    <label
      class="flex items-center gap-2"
      title=${translateText("scenario_editor.playable_hint")}
    >
      <input
        type="checkbox"
        .checked=${live(n.playable)}
        @change=${(e: Event) =>
          ed.setNation(n, { playable: target(e).checked })}
      />
      ${translateText("scenario_editor.playable")}
    </label>
  `;
}

/**
 * The nations `n` is allied with from the start, as one checkbox each.
 * Its teammates aren't: they fight together without an alliance.
 */
export function renderAllies(ed: ScenarioEditor, n: ScenarioNation) {
  const doc = ed.doc!;
  const others = doc.nations.filter(
    (other) => other.id !== n.id && (n.team === null || other.team !== n.team),
  );
  if (others.length === 0 || !alliancesAllowed(doc.config)) return nothing;
  return html`
    <div
      class="flex flex-col gap-1"
      title=${translateText("scenario_editor.allies_hint")}
    >
      ${translateText("scenario_editor.allies")}
      <ul class="flex max-h-40 flex-col gap-1 overflow-y-auto">
        ${others.map((other) => {
          const allied = allianceIndex(doc, n.id, other.id) !== -1;
          return html`<li>
            <label class="flex items-center gap-2">
              <input
                type="checkbox"
                .checked=${live(allied)}
                @change=${() =>
                  ed.applyEdit({
                    type: allied ? "remove_alliance" : "add_alliance",
                    nations: [n.id, other.id],
                  })}
              />
              <span class="truncate">${other.name}</span>
            </label>
          </li>`;
        })}
      </ul>
    </div>
  `;
}
