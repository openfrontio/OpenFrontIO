/**
 * The scenario's nations, on the Scenario tab.
 */

import type { ScenarioTeam } from "@openfront/engine-api/EditorCommands";
import { html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import { styledSelect } from "../../../components/ui/StyledSelect";
import { getTranslatedPlayerTeamLabel, translateText } from "../../../Utils";
import {
  MAX_NATIONS,
  type ScenarioNation,
  allianceIndex,
  alliancesAllowed,
  scenarioTeams,
} from "../../ScenarioDocument";
import type { ScenarioEditor } from "../../ScenarioEditor";
import {
  BUTTON,
  DANGER_BUTTON,
  field,
  INPUT,
  switchRow,
} from "../EditorControls";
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
  const pick = (id: string | null, label: string) =>
    html`<li>
      <button
        class="${BUTTON} w-full truncate text-left"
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
      class="flex items-center justify-between gap-2 border-t border-white/10 pt-3"
    >
      <h2 class="font-semibold">
        ${translateText("scenario_editor.nations", {
          count: doc.nations.length,
          max: MAX_NATIONS,
        })}
      </h2>
      <button
        class=${BUTTON}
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
    <div class="flex flex-col gap-2 border-t border-white/10 pt-3">
      ${renderNameAndFlag(n, (fields) => ed.setNation(n, fields))}
      ${renderScenarioFields(ed, n)} ${renderAllies(ed, n)}
      <button
        class=${DANGER_BUTTON}
        @click=${() => ed.applyEdit({ type: "remove_nation", id: n.id })}
      >
        ${translateText("scenario_editor.remove_nation")}
      </button>
    </div>
  `;
}

/** The nation's team, troops, gold and whether a player may take it. */
function renderScenarioFields(ed: ScenarioEditor, n: ScenarioNation) {
  const teams = scenarioTeams(ed.doc!.config);
  const team = translateText("scenario_editor.team");
  const amount = (value: number, set: (value: number) => void) =>
    html`<input
      type="number"
      min="0"
      step="1"
      class=${INPUT}
      .value=${live(String(value))}
      @change=${(e: Event) => set((e.target as HTMLInputElement).valueAsNumber)}
    />`;
  return html`
    ${
      teams.length === 0
        ? nothing
        : field(
            team,
            styledSelect({
              ariaLabel: team,
              value: n.team ?? "",
              options: teams.map((t) => ({
                value: t,
                label: getTranslatedPlayerTeamLabel(t),
              })),
              onChange: (t) => ed.setNation(n, { team: t as ScenarioTeam }),
            }),
          )
    }
    ${field(
      translateText("scenario_editor.troops"),
      amount(n.troops, (troops) => ed.setNation(n, { troops })),
    )}
    ${field(
      translateText("scenario_editor.gold"),
      amount(n.gold, (gold) => ed.setNation(n, { gold })),
    )}
    ${switchRow(
      translateText("scenario_editor.playable"),
      n.playable,
      (playable) => ed.setNation(n, { playable }),
      translateText("scenario_editor.playable_hint"),
    )}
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
            ${switchRow(other.name, allied, () =>
              ed.applyEdit({
                type: allied ? "remove_alliance" : "add_alliance",
                nations: [n.id, other.id],
              }),
            )}
          </li>`;
        })}
      </ul>
    </div>
  `;
}
