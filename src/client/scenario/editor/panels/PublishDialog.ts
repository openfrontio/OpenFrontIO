/**
 * The dialog that asks what to publish the next version as.
 */

import { html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import { desktopWorkshop } from "../../../DesktopShell";
import { translateText } from "../../../Utils";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { BAR_BUTTON, BAR_BUTTON_MAIN } from "../EditorControls";
import { publish } from "../EditorPublish";

/** What to publish the next version as, and whether to the Workshop too. */
export function renderPublishDialog(ed: ScenarioEditor) {
  const kind = (
    checked: boolean,
    set: (checked: boolean) => void,
    label: string,
    hint: string,
  ) => html`
    <label class="flex items-start gap-3">
      <input
        type="checkbox"
        class="mt-1 accent-malibu-blue"
        .checked=${live(checked)}
        @change=${(e: Event) => set((e.target as HTMLInputElement).checked)}
      />
      <span>
        <span class="font-semibold">${translateText(label)}</span>
        <span class="block text-white/60">${translateText(hint)}</span>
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
        class="flex max-h-[calc(100%-2rem)] w-[26rem] max-w-[calc(100%-2rem)] flex-col gap-4 overflow-y-auto hud-modal p-6 text-sm"
      >
        <h2
          id="scenario-editor-publish-title"
          class="text-lg leading-6 font-semibold"
        >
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
            ? html`<label class="flex items-center gap-3">
                <input
                  type="checkbox"
                  class="accent-malibu-blue"
                  .checked=${live(ed.alsoWorkshop)}
                  @change=${(e: Event) =>
                    (ed.alsoWorkshop = (e.target as HTMLInputElement).checked)}
                />
                ${translateText("scenario_editor.publish_workshop")}
              </label>`
            : nothing
        }
        <div class="flex justify-end gap-2">
          <button
            class=${BAR_BUTTON}
            @click=${() => (ed.publishDialog = false)}
          >
            ${translateText("common.cancel")}
          </button>
          <button
            class=${BAR_BUTTON_MAIN}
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
