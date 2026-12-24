/**
 * The menu beside undo and redo: import the terrain from a heightmap PNG,
 * or export it to one (docs/ScenarioEditor.md, "Terrain").
 */

import { html } from "lit";
import { translateText } from "../../../Utils";
import { downloadHeightmap } from "../../HeightmapExport";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { BUTTON, POPOVER } from "../EditorControls";
import { importTerrain } from "../TerrainFile";

export function renderFileMenu(ed: ScenarioEditor) {
  const busy = ed.status !== "ready" || ed.starting;
  return html`
    <div class="${POPOVER} w-64" data-file-menu-popover>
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
            ed.fileMenu = false;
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
          ed.fileMenu = false;
          void downloadHeightmap(ed.doc!);
        }}
      >
        ${translateText("scenario_editor.export_heightmap")}
      </button>
    </div>
  `;
}
