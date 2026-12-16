/**
 * The map's nations, on the Terrain tab.
 */

import { html, nothing } from "lit";
import { translateText } from "../../../Utils";
import { MAX_NATIONS, type MapNation } from "../../ScenarioDocument";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { renderNameAndFlag } from "./NationFields";

/**
 * The map's nations, the Terrain tab's Nations tool, which adds them and
 * places their spawns. Picking one, in the list or by its marker, edits it
 * below the list.
 */
export function renderMapNations(ed: ScenarioEditor) {
  const doc = ed.doc!;
  const selected = ed.selectedMapNation();
  const button =
    "rounded px-2 py-1 disabled:opacity-50 aria-pressed:bg-blue-600 bg-zinc-700 hover:bg-zinc-600 aria-pressed:hover:bg-blue-500";
  return html`
    <p class="text-zinc-400">
      ${translateText("scenario_editor.spawn_add_hint")}
    </p>
    ${
      ed.spawnProblem
        ? html`<p class="text-red-400">
            ${translateText("scenario_editor.spawn_land")}
          </p>`
        : nothing
    }
    <div
      class="flex items-center justify-between gap-2 border-t border-zinc-700 pt-2"
    >
      <h2 class="font-semibold">
        ${translateText("scenario_editor.nations", {
          count: doc.mapNations.length,
          max: MAX_NATIONS,
        })}
      </h2>
      <button
        class=${button}
        ?disabled=${doc.mapNations.length >= MAX_NATIONS}
        @click=${() => ed.addMapNation()}
      >
        ${translateText("scenario_editor.add_nation")}
      </button>
    </div>
    ${
      doc.mapNations.length === 0
        ? html`<p class="text-zinc-400">
            ${translateText("scenario_editor.map_nations_empty")}
          </p>`
        : html`<ul
            class="flex max-h-60 shrink-0 flex-col gap-1 overflow-y-auto"
          >
            ${doc.mapNations.map(
              (n) =>
                html`<li>
                  <button
                    class="${button} w-full truncate text-left"
                    aria-pressed=${selected?.id === n.id}
                    @click=${() => ed.pickMapNation(n.id)}
                  >
                    ${n.name}
                  </button>
                </li>`,
            )}
          </ul>`
    }
    ${selected === null ? nothing : renderMapNation(ed, selected)}
  `;
}

export function renderMapNation(ed: ScenarioEditor, n: MapNation) {
  const doc = ed.doc!;
  return html`
    <div class="flex flex-col gap-2 border-t border-zinc-700 pt-2">
      ${renderNameAndFlag(ed, n, (fields) => ed.setMapNation(n, fields))}
      ${
        n.spawn === null
          ? html`<p class="text-amber-300">
              ${translateText("scenario_editor.spawn_none")}
            </p>`
          : html`<p>
              ${translateText("scenario_editor.spawn_at", {
                x: n.spawn % doc.width,
                y: Math.floor(n.spawn / doc.width),
              })}
            </p>`
      }
      <button
        class="rounded bg-zinc-700 px-2 py-1 hover:bg-zinc-600 aria-pressed:bg-blue-600 aria-pressed:hover:bg-blue-500"
        aria-pressed=${ed.placingSpawn}
        @click=${() => {
          ed.placingSpawn = !ed.placingSpawn;
          ed.spawnProblem = false;
        }}
      >
        ${translateText("scenario_editor.spawn_set")}
      </button>
      ${
        ed.placingSpawn
          ? html`<p class="text-zinc-400">
              ${translateText("scenario_editor.spawn_set_hint")}
            </p>`
          : nothing
      }
      <button
        class="rounded bg-red-700 px-2 py-1 hover:bg-red-600"
        @click=${() => ed.applyEdit({ type: "remove_map_nation", id: n.id })}
      >
        ${translateText("scenario_editor.remove_nation")}
      </button>
    </div>
  `;
}
