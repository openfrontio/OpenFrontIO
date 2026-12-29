/**
 * The map menu, beside undo and redo: change the map's size, import the
 * terrain from a heightmap PNG, or export it to one (docs/ScenarioEditor.md,
 * "Terrain"). Change size swaps the items for the size fields.
 */

import { html, nothing } from "lit";
import { translateText } from "../../../Utils";
import { downloadHeightmap } from "../../HeightmapExport";
import { isScenarioSize, MAX_SIDE } from "../../ScenarioDocument";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { BUTTON, field, INPUT, note, POPOVER } from "../EditorControls";
import { importTerrain } from "../TerrainFile";

export function renderMapMenu(ed: ScenarioEditor) {
  return html`
    <div class="${POPOVER} w-64" data-map-menu-popover>
      ${ed.mapMenu === "size" ? renderSize(ed) : renderItems(ed)}
    </div>
  `;
}

function renderItems(ed: ScenarioEditor) {
  const busy = ed.status !== "ready" || ed.starting;
  return html`
    <button
      class="${BUTTON} text-left"
      data-change-size
      ?disabled=${busy}
      @click=${() => ed.openMapSize()}
    >
      ${translateText("scenario_editor.change_size")}
    </button>
    <label
      class="${BUTTON} flex cursor-pointer items-center has-focus-visible:outline-2 has-focus-visible:outline-aquarius has-disabled:cursor-default has-disabled:opacity-50"
      title=${translateText("scenario_editor.import_heightmap_hint")}
    >
      ${translateText("scenario_editor.import_heightmap")}
      <input
        type="file"
        accept="image/png"
        class="sr-only"
        data-import-heightmap
        ?disabled=${busy}
        @change=${(e: Event) => {
          const input = e.target as HTMLInputElement;
          const file = input.files?.[0];
          // Picking the same file again is still a change.
          input.value = "";
          if (file === undefined) return;
          ed.mapMenu = null;
          void importTerrain(ed, file);
        }}
      />
    </label>
    <button
      class="${BUTTON} text-left"
      title=${translateText("scenario_editor.export_heightmap_hint")}
      data-export-heightmap
      ?disabled=${busy}
      @click=${() => {
        ed.mapMenu = null;
        void downloadHeightmap(ed.doc!);
      }}
    >
      ${translateText("scenario_editor.export_heightmap")}
    </button>
  `;
}

/** The map's width and height, which a resize rebuilds the engine for. */
function renderSize(ed: ScenarioEditor) {
  const doc = ed.doc!;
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
    <div>
      <h2 class="font-semibold">
        ${translateText("scenario_editor.map_size")}
      </h2>
      <span class="text-xs text-white/60">
        ${translateText("scenario_editor.stock_size", {
          width: doc.width,
          height: doc.height,
        })}
      </span>
    </div>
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
      ?disabled=${
        !valid ||
        ed.status !== "ready" ||
        ed.starting ||
        (ed.width === doc.width && ed.height === doc.height)
      }
      @click=${() => {
        ed.mapMenu = null;
        void ed.resize();
      }}
    >
      ${translateText("scenario_editor.resize")}
    </button>
    <button class=${BUTTON} @click=${() => (ed.mapMenu = "items")}>
      ${translateText("common.back")}
    </button>
  `;
}
