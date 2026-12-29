/**
 * The map's nations, on the Terrain tab.
 */

import { html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { translateText } from "../../../Utils";
import { MAX_NATIONS, type MapNation } from "../../ScenarioDocument";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { BUTTON, DANGER_BUTTON, note } from "../EditorControls";
import { renderNameAndFlag } from "./NationFields";
import { nationRow, nationTag } from "./NationRow";

/**
 * The map's nations, the Terrain tab's Nations tool, which adds them and
 * places their spawns. Picking one, in the list or by its marker, opens its
 * fields.
 */
export function renderMapNations(ed: ScenarioEditor) {
  const doc = ed.doc!;
  const selected = ed.selectedMapNation();
  const unplaced = doc.mapNations.filter((n) => n.spawn === null).length;
  return html`
    <div class="flex items-center justify-between gap-2">
      <h2 class="font-semibold">
        ${translateText("scenario_editor.nations", {
          count: doc.mapNations.length,
          max: MAX_NATIONS,
        })}
      </h2>
      <button
        class=${BUTTON}
        ?disabled=${doc.mapNations.length >= MAX_NATIONS}
        @click=${() => ed.addMapNation()}
      >
        ${translateText("scenario_editor.add_nation")}
      </button>
    </div>
    ${
      unplaced === 0
        ? nothing
        : note(
            translateText("scenario_editor.spawns_missing", {
              count: unplaced,
            }),
            "warning",
          )
    }
    ${
      ed.spawnProblem
        ? note(translateText("scenario_editor.spawn_land"), "problem")
        : nothing
    }
    ${
      doc.mapNations.length === 0
        ? note(translateText("scenario_editor.map_nations_empty"))
        : html`<ul class="flex flex-col gap-0.5">
            ${repeat(
              doc.mapNations,
              (n) => n.id,
              (n) =>
                nationRow({
                  name: n.name,
                  flag: n.flag,
                  picked: n === selected,
                  aside:
                    n.spawn === null
                      ? nationTag(translateText("scenario_editor.no_spawn"))
                      : nothing,
                  onPick: () => ed.pickMapNation(n.id),
                  fields: () => renderMapNation(ed, n),
                }),
            )}
          </ul>`
    }
  `;
}

export function renderMapNation(ed: ScenarioEditor, n: MapNation) {
  const doc = ed.doc!;
  return html`
    ${renderNameAndFlag(n, (fields) => ed.setMapNation(n, fields))}
    <div class="flex items-center justify-between gap-2">
      <span class="text-white/80">
        ${
          n.spawn === null
            ? translateText("scenario_editor.spawn_none")
            : translateText("scenario_editor.spawn_at", {
                x: n.spawn % doc.width,
                y: Math.floor(n.spawn / doc.width),
              })
        }
      </span>
      <button
        class="${BUTTON} shrink-0"
        aria-pressed=${ed.placingSpawn}
        @click=${() => {
          ed.placingSpawn = !ed.placingSpawn;
          ed.spawnProblem = false;
        }}
      >
        ${translateText("scenario_editor.spawn_set")}
      </button>
    </div>
    <button
      class=${DANGER_BUTTON}
      @click=${() => ed.applyEdit({ type: "remove_map_nation", id: n.id })}
    >
      ${translateText("scenario_editor.remove_nation")}
    </button>
  `;
}
