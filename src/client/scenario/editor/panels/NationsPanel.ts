/**
 * The scenario's nations, on the Scenario tab.
 */

import type { ScenarioTeam } from "@openfront/engine-api/EditorCommands";
import { html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import { repeat } from "lit/directives/repeat.js";
import { styledSelect } from "../../../components/ui/StyledSelect";
import { pageLocale } from "../../../Locale";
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
  note,
  switchRow,
} from "../EditorControls";
import { renderNameAndFlag } from "./NationFields";
import { nationRow, nationTag } from "./NationRow";

/**
 * The scenario's nations, the Scenario tab's Nations tool. Picking one, in
 * the list or with Alt+click on its land, makes it what the territory brush
 * paints and whose warships the units tool places, and opens its fields.
 */
export function renderNations(ed: ScenarioEditor) {
  const doc = ed.doc!;
  const selected = ed.selectedNation();
  const land = ed.nationLand();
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
    ${
      doc.nations.length === 0
        ? note(translateText("scenario_editor.map_nations_empty"))
        : html`<ul class="flex flex-col gap-0.5">
            ${repeat(
              doc.nations,
              (n) => n.id,
              (n, i) =>
                nationRow({
                  name: n.name,
                  flag: n.flag,
                  color: nationColor(ed, n.id),
                  picked: n === selected,
                  aside:
                    land[i].tiles === 0
                      ? nationTag(translateText("scenario_editor.no_land"))
                      : html`${landShare(land[i].share)}`,
                  onPick: () => ed.pickNation(n.id),
                  fields: () => renderNation(ed, n),
                }),
            )}
          </ul>`
    }
  `;
}

/** The colour the map draws the nation in; null until the engine has it. */
function nationColor(ed: ScenarioEditor, id: string): string | null {
  const player = ed.session?.game?.players().find((p) => p.id() === id);
  return player?.territoryColor().toRgbString() ?? null;
}

/** A share of the map's land, as a percentage. */
function landShare(share: number): string {
  const percent = (n: number) =>
    n.toLocaleString(pageLocale(), {
      style: "percent",
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
  return share < 0.001 ? `<${percent(0.001)}` : percent(share);
}

export function renderNation(ed: ScenarioEditor, n: ScenarioNation) {
  return html`
    ${renderNameAndFlag(n, (fields) => ed.setNation(n, fields))}
    ${renderScenarioFields(ed, n)} ${renderAllies(ed, n)}
    <button
      class=${DANGER_BUTTON}
      @click=${() => ed.applyEdit({ type: "remove_nation", id: n.id })}
    >
      ${translateText("scenario_editor.remove_nation")}
    </button>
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
