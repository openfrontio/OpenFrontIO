/**
 * The map's width and height.
 */

import { html, nothing } from "lit";
import { translateText } from "../../../Utils";
import { MAX_SIDE, isScenarioSize } from "../../ScenarioDocument";
import type { ScenarioEditor } from "../../ScenarioEditor";

/**
 * The Terrain tab's settings: the map's width and height, which a resize
 * rebuilds the engine for.
 */
export function renderMapSize(ed: ScenarioEditor) {
  const doc = ed.doc!;
  return html`
    <!-- Inert while a test play starts, as the tools are. -->
    <div
      class="absolute top-14 left-1/2 z-10 flex w-72 -translate-x-1/2 flex-col gap-2 rounded-lg bg-zinc-900/90 p-3 text-sm ${ed.starting ? "opacity-50" : ""}"
      ?inert=${ed.starting}
    >
      <div class="flex items-center justify-between">
        <h2 class="font-semibold">
          ${translateText("scenario_editor.map_size")}
        </h2>
        <button
          class="text-lg leading-none text-zinc-400 hover:text-white"
          aria-label=${translateText("common.close")}
          @click=${() => ed.toggleSettings()}
        >
          &times;
        </button>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        ${sizeInputs(ed)}
        <button
          class="rounded bg-zinc-700 px-2 py-1 hover:bg-zinc-600 disabled:opacity-50"
          ?disabled=${
            !isScenarioSize(ed.width, ed.height) ||
            (ed.width === doc.width && ed.height === doc.height)
          }
          @click=${() => void ed.resize()}
        >
          ${translateText("scenario_editor.resize")}
        </button>
      </div>
    </div>
  `;
}

export function sizeInputs(ed: ScenarioEditor) {
  const valid = isScenarioSize(ed.width, ed.height);
  return html`
    <label class="flex items-center gap-1">
      ${translateText("scenario_editor.width")}
      <input
        type="number"
        step="4"
        class="w-24 rounded bg-zinc-800 px-2 py-1 text-white"
        .value=${String(ed.width)}
        @input=${(e: Event) =>
          (ed.width = Number((e.target as HTMLInputElement).value))}
      />
    </label>
    <label class="flex items-center gap-1">
      ${translateText("scenario_editor.height")}
      <input
        type="number"
        step="4"
        class="w-24 rounded bg-zinc-800 px-2 py-1 text-white"
        .value=${String(ed.height)}
        @input=${(e: Event) =>
          (ed.height = Number((e.target as HTMLInputElement).value))}
      />
    </label>
    ${
      valid
        ? nothing
        : html`<p class="w-full text-sm text-red-400">
            ${translateText("scenario_editor.size_rule", {
              max: MAX_SIDE.toLocaleString(),
            })}
          </p>`
    }
  `;
}
