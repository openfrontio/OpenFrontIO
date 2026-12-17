/**
 * The Play button's menu.
 */

import { html } from "lit";
import { translateText } from "../../../Utils";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { BUTTON, POPOVER } from "../EditorControls";
import { playScenario } from "../EditorPublish";

/** The playable nations to test play as, or why there are none. */
export function renderPlayMenu(ed: ScenarioEditor) {
  const playable = ed.doc!.nations.filter((n) => n.playable);
  return html`
    <div class="${POPOVER} w-64">
      ${
        playable.length === 0
          ? html`<p>${translateText("scenario_editor.play_no_playable")}</p>`
          : html`
              <h2 class="font-semibold">
                ${translateText("scenario_editor.play_as")}
              </h2>
              <ul class="flex flex-col gap-1">
                ${playable.map(
                  (n) =>
                    html`<li>
                      <button
                        class="${BUTTON} w-full truncate text-left"
                        @click=${() => playScenario(ed, n.id)}
                      >
                        ${n.name}
                      </button>
                    </li>`,
                )}
              </ul>
            `
      }
      <button class=${BUTTON} @click=${() => (ed.playMenu = false)}>
        ${translateText("common.cancel")}
      </button>
    </div>
  `;
}
