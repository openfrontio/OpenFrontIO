/**
 * The Play button's menu.
 */

import { html, nothing } from "lit";
import { translateText } from "../../../Utils";
import { landlessNations } from "../../PublishChecks";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { BUTTON, note, POPOVER } from "../EditorControls";
import { playScenario } from "../EditorPublish";

/** The playable nations to test play as, or why there are none. */
export function renderPlayMenu(ed: ScenarioEditor) {
  const playable = ed.doc!.nations.filter((n) => n.playable);
  const landless = new Set(landlessNations(ed.doc!));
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
                    html`<li class="flex flex-col gap-1">
                      <button
                        class="${BUTTON} w-full truncate text-left"
                        @click=${() => playScenario(ed, n.id)}
                      >
                        ${n.name}
                      </button>
                      ${
                        landless.has(n.id)
                          ? note(
                              translateText("scenario_editor.play_no_land", {
                                name: n.name,
                              }),
                              "warning",
                            )
                          : nothing
                      }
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
