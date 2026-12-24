/**
 * The map's width and height.
 */

import { html, nothing } from "lit";
import { translateText } from "../../../Utils";
import {
  isScenarioSize,
  MAX_SIDE,
  type ScenarioDocument,
} from "../../ScenarioDocument";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { BUTTON, field, INPUT, note } from "../EditorControls";

/**
 * The Terrain tab's settings, at the foot of its panel: the map's width and
 * height, which a resize rebuilds the engine for.
 */
export function renderMapSize(ed: ScenarioEditor) {
  const doc = ed.doc!;
  return html`
    <div
      class="-mx-4 -mb-4 flex shrink-0 flex-col gap-2 border-t border-white/10 px-4 py-3"
    >
      <div class="flex items-center justify-between gap-2">
        <div>
          ${translateText("scenario_editor.map_size")}
          <span class="block text-xs text-white/60">
            ${translateText("scenario_editor.stock_size", {
              width: doc.width,
              height: doc.height,
            })}
          </span>
        </div>
        <button
          class=${BUTTON}
          aria-expanded=${ed.settingsOpen}
          data-change-size
          @click=${() => ed.toggleSettings()}
        >
          ${translateText(
            ed.settingsOpen ? "common.cancel" : "scenario_editor.change_size",
          )}
        </button>
      </div>
      ${ed.settingsOpen ? renderSizeInputs(ed, doc) : nothing}
    </div>
  `;
}

function renderSizeInputs(ed: ScenarioEditor, doc: ScenarioDocument) {
  const valid = isScenarioSize(ed.width, ed.height);
  const input = (value: number, set: (value: number) => void) =>
    html`<input
      type="number"
      step="4"
      class=${INPUT}
      .value=${String(value)}
      @input=${(e: Event) => set(Number((e.target as HTMLInputElement).value))}
    />`;
  return html`
    ${field(
      translateText("scenario_editor.width"),
      input(ed.width, (v) => (ed.width = v)),
    )}
    ${field(
      translateText("scenario_editor.height"),
      input(ed.height, (v) => (ed.height = v)),
    )}
    ${
      valid
        ? nothing
        : note(
            translateText("scenario_editor.size_rule", {
              max: MAX_SIDE.toLocaleString(),
            }),
            "problem",
          )
    }
    <button
      class=${BUTTON}
      ?disabled=${!valid || (ed.width === doc.width && ed.height === doc.height)}
      @click=${() => void ed.resize()}
    >
      ${translateText("scenario_editor.resize")}
    </button>
  `;
}
