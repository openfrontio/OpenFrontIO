/**
 * The editor's top bar: the scenario's name, the tabs, whether it's saved,
 * and Play, Publish and Exit.
 */

import { html, nothing } from "lit";
import { homeHref, translateText } from "../../../Utils";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { apiErrorText } from "../../ScenarioEditorStart";
import { isMapName } from "../../ScenarioExport";
import type { EditorTab } from "../EditorTools";
import { renderMapSize } from "./MapSizePanel";
import { renderPlayMenu } from "./PlayMenu";
import { renderSettings } from "./SettingsPanel";

/**
 * The scenario's name, and a pencil that turns it into a text field. A
 * published scenario keeps its name, so it has no pencil.
 */
export function renderName(ed: ScenarioEditor, name: string) {
  const typed = ed.renaming;
  if (typed === null) {
    return html`<span class="flex items-center gap-1">
      <span class="font-semibold">${name}</span>
      ${
        ed.published
          ? nothing
          : html`<button
              class="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-white disabled:opacity-50"
              title=${translateText("scenario_editor.rename")}
              aria-label=${translateText("scenario_editor.rename")}
              data-rename
              ?disabled=${ed.status !== "ready" || ed.starting}
              @click=${() => void ed.startRename()}
            >
              <svg
                class="h-4 w-4"
                viewBox="0 0 20 20"
                fill="currentColor"
                aria-hidden="true"
              >
                <path
                  d="M13.6 2.6a2 2 0 0 1 2.8 0l1 1a2 2 0 0 1 0 2.8L7.3 16.5l-4.3 1 1-4.3L13.6 2.6Z"
                />
              </svg>
            </button>`
      }
    </span>`;
  }
  const ok = isMapName(typed.trim());
  return html`<span class="flex flex-col">
    <input
      type="text"
      class="rounded border bg-zinc-800 px-2 py-1 font-semibold text-white ${
        ok ? "border-zinc-600" : "border-red-500"
      }"
      maxlength="29"
      aria-label=${translateText("scenario_editor.name")}
      aria-invalid=${!ok}
      aria-describedby=${ok ? nothing : "scenario-editor-name-invalid"}
      data-rename-input
      .value=${typed}
      @input=${(e: Event) =>
        (ed.renaming = (e.target as HTMLInputElement).value)}
      @keydown=${(e: KeyboardEvent) => {
        if (e.key === "Enter") ed.finishRename("enter");
        else if (e.key === "Escape") ed.finishRename("cancel");
      }}
      @blur=${() => ed.finishRename("blur")}
    />
    ${
      ok
        ? nothing
        : html`<span
            id="scenario-editor-name-invalid"
            class="text-sm text-red-400"
            data-name-invalid
          >
            ${translateText("scenario_editor.name_invalid")}
          </span>`
    }
  </span>`;
}

export function renderBar(ed: ScenarioEditor) {
  const doc = ed.doc!;
  const button =
    "rounded bg-zinc-700 px-3 py-1 hover:bg-zinc-600 disabled:opacity-50";
  const tab = (t: EditorTab, label: string, hint: string) =>
    html`<button
      class="flex-1 border-b-4 border-transparent px-4 text-base font-semibold text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 aria-selected:border-blue-500 aria-selected:bg-zinc-800 aria-selected:text-white"
      role="tab"
      aria-selected=${ed.tab === t}
      title=${translateText(hint)}
      data-tab=${t}
      @click=${() => ed.setTab(t)}
    >
      ${translateText(label)}
    </button>`;
  return html`
    <div
      class="absolute top-0 left-0 right-0 flex min-h-12 flex-wrap items-center gap-3 bg-zinc-900/90 px-4"
    >
      ${renderName(ed, doc.meta.name)}
      <div class="flex max-w-xl flex-1 self-stretch" role="tablist">
        ${tab(
          "terrain",
          "scenario_editor.tab_terrain",
          "scenario_editor.tab_terrain_hint",
        )}
        ${tab(
          "scenario",
          "scenario_editor.tab_scenario",
          "scenario_editor.tab_scenario_hint",
        )}
      </div>
      ${renderSaveState(ed)}
      <button
        class=${button}
        aria-expanded=${ed.settingsOpen}
        @click=${() => ed.toggleSettings()}
      >
        ${translateText(
          ed.tab === "terrain"
            ? "scenario_editor.map_size"
            : "scenario_editor.settings",
        )}
      </button>
      <button
        class=${button}
        aria-expanded=${ed.playMenu}
        ?disabled=${ed.starting}
        @click=${() => ed.onPlay()}
      >
        ${translateText(
          ed.starting && !ed.publishing
            ? "scenario_editor.starting"
            : "scenario_editor.play",
        )}
      </button>
      ${
        ed.publishedVersion !== null
          ? html`<span class="text-sm text-green-400">
              ${translateText(
                ed.publishedToWorkshop
                  ? "scenario_editor.published_workshop"
                  : "scenario_editor.published",
                { version: ed.publishedVersion },
              )}
            </span>`
          : nothing
      }
      <button
        class=${button}
        aria-haspopup="dialog"
        ?disabled=${ed.starting}
        @click=${() => ed.openPublishDialog()}
      >
        ${translateText(
          ed.publishing
            ? "scenario_editor.publishing"
            : "scenario_editor.publish",
        )}
      </button>
      <a class=${button} href=${homeHref()}>
        ${translateText("scenario_editor.exit")}
      </a>
    </div>
    ${ed.playMenu ? renderPlayMenu(ed) : nothing}
    ${
      !ed.settingsOpen
        ? nothing
        : ed.tab === "terrain"
          ? renderMapSize(ed)
          : renderSettings(ed)
    }
  `;
}

/** Whether the draft is saved, and why not if a save failed. */
export function renderSaveState(ed: ScenarioEditor) {
  const saver = ed.saver;
  if (saver === null) return nothing;
  const error = saver.error;
  if (error !== null) {
    return html`
      <span class="ml-auto text-sm text-red-400">
        ${translateText("scenario_editor.save_failed", {
          error: apiErrorText(error),
        })}
      </span>
      <button
        class="rounded bg-zinc-700 px-3 py-1 hover:bg-zinc-600"
        @click=${() => void saver.flush()}
      >
        ${translateText("scenario_editor.retry")}
      </button>
    `;
  }
  return html`<span class="ml-auto text-sm text-zinc-400">
    ${translateText(
      saver.pending() ? "scenario_editor.saving" : "scenario_editor.saved",
    )}
  </span>`;
}
