/**
 * The top bar's menu imports a heightmap PNG into the open scenario
 * (docs/ScenarioEditor.md, "Terrain"): its terrain replaces the scenario's,
 * and a PNG of another size resizes the map to it first.
 */

import { showInGameAlert, showInGameConfirm } from "../../InGameModal";
import { translateText } from "../../Utils";
import {
  heightmapPixels,
  heightmapSize,
  heightmapTerrain,
  openHeightmap,
} from "../HeightmapImport";
import { MIN_SIDE } from "../ScenarioDocument";
import type { ScenarioEditor } from "../ScenarioEditor";

export async function importTerrain(
  ed: ScenarioEditor,
  file: Blob,
): Promise<void> {
  let size: { width: number; height: number } | null;
  let terrain: Uint8Array;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await openHeightmap(file);
    size = heightmapSize(bitmap.width, bitmap.height);
    if (size === null) {
      void showInGameAlert(
        translateText("scenario_editor.import_heightmap_too_small", {
          width: bitmap.width,
          height: bitmap.height,
          min: MIN_SIDE,
        }),
      );
      return;
    }
    terrain = heightmapTerrain(
      size.width,
      size.height,
      heightmapPixels(bitmap, size.width, size.height),
    );
  } catch (e) {
    // Not an image, or a canvas over the browser's size limit.
    console.error("scenario editor: reading the heightmap failed:", e);
    void showInGameAlert(
      translateText("scenario_editor.import_heightmap_failed"),
    );
    return;
  } finally {
    bitmap?.close();
  }

  const before = ed.doc;
  if (before === null) return;
  if (before.width !== size.width || before.height !== size.height) {
    // A resize starts a new session, which undo can't go back past.
    const resize = await showInGameConfirm(
      translateText("scenario_editor.import_heightmap_resize", {
        width: size.width,
        height: size.height,
      }),
      { variant: "warning" },
    );
    if (!resize || ed.doc !== before) return;
    ed.width = size.width;
    ed.height = size.height;
    await ed.resize();
  }

  // The resize failed, or the editor moved on meanwhile.
  const doc = ed.doc;
  if (doc === null || doc.width !== size.width || doc.height !== size.height) {
    return;
  }
  const tiles: number[] = [];
  const values: number[] = [];
  for (let t = 0; t < terrain.length; t++) {
    if (doc.terrain[t] !== terrain[t]) {
      tiles.push(t);
      values.push(terrain[t]);
    }
  }
  if (tiles.length === 0) return;
  if (ed.applyEdit({ type: "set_terrain", tiles, terrain: values })) {
    ed.noteTerrainRemoved();
  }
}
