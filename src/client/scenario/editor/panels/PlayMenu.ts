/**
 * The Play button's menu.
 */

import { html } from "lit";
import { translateText } from "../../../Utils";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { playScenario } from "../EditorPublish";

/** The playable nations to test play as, or why there are none. */
export function renderPlayMenu(ed: ScenarioEditor) {
  const playable = ed.doc!.nations.filter((n) => n.playable);
  const button =
    "rounded bg-zinc-700 px-2 py-1 hover:bg-zinc-600 disabled:opacity-50";
  return html`
    <div
      class="absolute top-14 left-1/2 flex max-h-[calc(100%-4.5rem)] w-64 -translate-x-1/2 flex-col gap-2 overflow-y-auto rounded-lg bg-zinc-900/90 p-3 text-sm"
    >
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
                        class="${button} w-full truncate text-left"
                        @click=${() => playScenario(ed, n.id)}
                      >
                        ${n.name}
                      </button>
                    </li>`,
                )}
              </ul>
            `
      }
      <button class=${button} @click=${() => (ed.playMenu = false)}>
        ${translateText("common.cancel")}
      </button>
    </div>
  `;
}
