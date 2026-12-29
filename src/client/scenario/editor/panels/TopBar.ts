/**
 * The editor's top bar: the scenario's name, the tabs, whether it's saved,
 * undo and redo, the map menu, and Play, Publish and Exit.
 */

import { html, nothing } from "lit";
import { homeHref, translateText } from "../../../Utils";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { apiErrorText } from "../../ScenarioEditorStart";
import { isMapName } from "../../ScenarioExport";
import { BAR_BUTTON, BAR_BUTTON_MAIN } from "../EditorControls";
import { MAP_ICON, REDO_ICON, UNDO_ICON } from "../EditorIcons";
import type { EditorTab } from "../EditorTools";
import { renderMapMenu } from "./MapMenu";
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
      <span class="max-w-60 truncate font-semibold">${name}</span>
      ${
        ed.published
          ? nothing
          : html`<button
              class="rounded p-1 text-white/60 hover:bg-white/10 hover:text-white disabled:opacity-50"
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
      class="h-8 rounded-lg border bg-black/40 px-2 font-semibold text-white ${
        ok ? "border-white/20" : "border-red-500"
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
            class="fixed top-14 left-3 z-10 mt-2 max-w-72 rounded-lg bg-hud-modal px-3 py-2 text-red-400 shadow-hud-panel"
            data-name-invalid
          >
            ${translateText("scenario_editor.name_invalid")}
          </span>`
    }
  </span>`;
}

export function renderBar(ed: ScenarioEditor) {
  const doc = ed.doc!;
  const tab = (t: EditorTab, label: string, hint: string) =>
    html`<button
      class="h-9 rounded-lg px-3 text-white/70 transition-colors hover:bg-white/5 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-aquarius aria-selected:bg-white/10 aria-selected:text-white lg:px-4"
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
      class="absolute top-0 right-0 left-0 flex h-14 items-center gap-2 bg-hud-modal px-3 text-sm shadow-hud-panel max-md:overflow-x-auto lg:px-4"
    >
      <div class="flex min-w-0 flex-col max-md:shrink-0 lg:min-w-56">
        ${renderName(ed, doc.meta.name)} ${renderSaveState(ed)}
      </div>
      <div class="flex shrink-0 gap-1" role="tablist">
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
      <div class="ms-auto flex shrink-0">
        ${renderHistory(ed, false)} ${renderHistory(ed, true)}
        <button
          class=${ICON_BUTTON}
          title=${translateText("scenario_editor.map_menu")}
          aria-expanded=${ed.mapMenu !== null}
          data-map-menu
          @click=${() => ed.toggleMapMenu()}
        >
          ${MAP_ICON}<span class="sr-only"
            >${translateText("scenario_editor.map_menu")}</span
          >
        </button>
      </div>
      ${
        ed.tab === "scenario"
          ? html`<button
              class=${BAR_BUTTON}
              aria-expanded=${ed.settingsOpen}
              @click=${() => ed.toggleSettings()}
            >
              ${translateText("scenario_editor.settings")}
            </button>`
          : nothing
      }
      <button
        class=${BAR_BUTTON}
        aria-expanded=${ed.playMenu}
        ?disabled=${ed.starting}
        @click=${() => ed.onPlay()}
      >
        ${translateText(
          ed.starting && !ed.publishing
            ? "scenario_editor.starting"
            : "scenario_editor.test_play",
        )}
      </button>
      <button
        class=${BAR_BUTTON_MAIN}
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
      <a
        class="rounded-lg px-2 py-2 text-white/80 hover:text-white focus-visible:outline-2 focus-visible:outline-aquarius lg:px-3"
        href=${homeHref()}
      >
        ${translateText("scenario_editor.exit")}
      </a>
    </div>
    ${ed.playMenu ? renderPlayMenu(ed) : nothing}
    ${ed.mapMenu !== null ? renderMapMenu(ed) : nothing}
    ${ed.settingsOpen && ed.tab === "scenario" ? renderSettings(ed) : nothing}
  `;
}

/** Undo, redo and the map menu: an icon each. */
const ICON_BUTTON =
  "grid size-9 place-items-center rounded-lg text-white/80 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-aquarius disabled:opacity-35 disabled:hover:bg-transparent";

/** The undo button, or redo. */
function renderHistory(ed: ScenarioEditor, redo: boolean) {
  const editor = ed.editor!;
  const name = translateText(
    redo ? "scenario_editor.redo" : "scenario_editor.undo",
  );
  return html`<button
    class=${ICON_BUTTON}
    title=${translateText("scenario_editor.tool_key", {
      tool: name,
      key: redo ? "Ctrl+Shift+Z" : "Ctrl+Z",
    })}
    ?disabled=${ed.starting || (redo ? !editor.canRedo() : !editor.canUndo())}
    @click=${() => ed.undoOrRedo(redo)}
  >
    ${redo ? REDO_ICON : UNDO_ICON}<span class="sr-only">${name}</span>
  </button>`;
}

/** Whether the draft is saved, and why not if a save failed. */
function renderSaveState(ed: ScenarioEditor) {
  const saver = ed.saver;
  if (saver !== null && saver.error !== null) {
    const text = translateText("scenario_editor.save_failed", {
      error: apiErrorText(saver.error),
    });
    return html`<span class="flex max-w-96 items-center gap-2 text-xs">
      <span class="min-w-0 truncate text-red-400" title=${text}>${text}</span>
      <button
        class="shrink-0 rounded-sm text-aquarius hover:underline focus-visible:outline-2 focus-visible:outline-aquarius"
        @click=${() => void saver.flush()}
      >
        ${translateText("scenario_editor.retry")}
      </button>
    </span>`;
  }
  return html`<span class="flex gap-2 text-xs whitespace-nowrap text-white/60">
    ${
      saver === null
        ? nothing
        : html`<span
            >${translateText(
              saver.pending()
                ? "scenario_editor.saving"
                : "scenario_editor.saved",
            )}</span
          >`
    }
    ${
      ed.publishedVersion === null
        ? nothing
        : html`<span class="text-green-400"
            >${translateText(
              ed.publishedToWorkshop
                ? "scenario_editor.published_workshop"
                : "scenario_editor.published",
              { version: ed.publishedVersion },
            )}</span
          >`
    }
  </span>`;
}
