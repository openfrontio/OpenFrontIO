/**
 * The dialog that asks what to publish the next version as.
 */

import { html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import { desktopWorkshop } from "../../../DesktopShell";
import { translateText } from "../../../Utils";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { publish } from "../EditorPublish";

/** What to publish the next version as, and whether to the Workshop too. */
export function renderPublishDialog(ed: ScenarioEditor) {
  const button =
    "rounded bg-zinc-700 px-3 py-1 hover:bg-zinc-600 disabled:opacity-50";
  const kind = (
    checked: boolean,
    set: (checked: boolean) => void,
    label: string,
    hint: string,
  ) => html`
    <label class="flex items-start gap-2">
      <input
        type="checkbox"
        class="mt-1"
        .checked=${live(checked)}
        @change=${(e: Event) => set((e.target as HTMLInputElement).checked)}
      />
      <span>
        <span class="font-semibold">${translateText(label)}</span>
        <span class="block text-zinc-400">${translateText(hint)}</span>
      </span>
    </label>
  `;
  return html`
    <div
      class="absolute inset-0 z-10 flex items-center justify-center bg-black/60"
      @click=${(e: Event) => {
        if (e.target === e.currentTarget) ed.publishDialog = false;
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="scenario-editor-publish-title"
        class="flex w-96 max-w-[calc(100%-2rem)] flex-col gap-3 rounded-lg bg-zinc-900 p-4 text-sm"
      >
        <h2 id="scenario-editor-publish-title" class="text-base font-semibold">
          ${translateText("scenario_editor.publish_as")}
        </h2>
        ${kind(
          ed.publishScenario,
          (c) => (ed.publishScenario = c),
          "scenario_editor.publish_scenario",
          "scenario_editor.publish_scenario_hint",
        )}
        ${kind(
          ed.publishMap,
          (c) => (ed.publishMap = c),
          "scenario_editor.publish_map",
          "scenario_editor.publish_map_hint",
        )}
        ${
          desktopWorkshop() !== null
            ? html`<label class="flex items-center gap-2">
                <input
                  type="checkbox"
                  .checked=${live(ed.alsoWorkshop)}
                  @change=${(e: Event) =>
                    (ed.alsoWorkshop = (e.target as HTMLInputElement).checked)}
                />
                ${translateText("scenario_editor.publish_workshop")}
              </label>`
            : nothing
        }
        <div class="flex justify-end gap-2">
          <button class=${button} @click=${() => (ed.publishDialog = false)}>
            ${translateText("common.cancel")}
          </button>
          <button
            class="rounded bg-blue-600 px-3 py-1 hover:bg-blue-500 disabled:opacity-50"
            ?disabled=${ed.starting || (!ed.publishScenario && !ed.publishMap)}
            @click=${() => void publish(ed)}
          >
            ${translateText("scenario_editor.publish")}
          </button>
        </div>
      </div>
    </div>
  `;
}
