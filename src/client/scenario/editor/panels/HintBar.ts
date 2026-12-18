/**
 * The line at the bottom of the map that says what a click or drag does with
 * the picked tool.
 */

import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { html } from "lit";
import { translateText } from "../../../Utils";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { placedType, unitTypes } from "./UnitsPanel";

export function renderHint(ed: ScenarioEditor) {
  return html`
    <p
      id="scenario-editor-hint"
      class="pointer-events-none absolute bottom-3 left-2 w-fit max-w-[calc(100%-1rem)] rounded-lg bg-hud-modal/90 px-4 py-2 text-[13px] leading-4.5 text-white/80 shadow-hud-panel md:left-[calc(50%-10rem)] md:max-w-[calc(100%-22rem)] md:-translate-x-1/2"
    >
      ${hint(ed)}
    </p>
  `;
}

function hint(ed: ScenarioEditor): string {
  switch (ed.tool) {
    case "terrain":
      return translateText(
        ed.fill
          ? "scenario_editor.hint_fill_terrain"
          : "scenario_editor.hint_brush_terrain",
      );
    case "select":
      return selectHint(ed);
    case "spawn":
      return translateText(
        ed.placingNation() === null
          ? "scenario_editor.hint_spawns"
          : "scenario_editor.spawn_set_hint",
      );
    case "territory": {
      if (ed.erase) return translateText("scenario_editor.hint_erase");
      const nation = ed.selectedNation();
      if (nation === null) {
        return translateText(
          ed.doc!.nations.length === 0
            ? "scenario_editor.hint_add_nation"
            : "scenario_editor.hint_pick_nation",
        );
      }
      return translateText(
        ed.fill
          ? "scenario_editor.hint_fill_nation"
          : "scenario_editor.hint_paint_nation",
        { name: nation.name },
      );
    }
    case "units":
      if (unitTypes(ed, ed.doc!).length === 0) {
        return translateText("scenario_editor.units_all_disabled");
      }
      return translateText(
        placedType(ed, ed.doc!) === UnitType.Warship
          ? "scenario_editor.hint_warship"
          : "scenario_editor.hint_structure",
      );
  }
}

function selectHint(ed: ScenarioEditor): string {
  const { selection, selectShape, selectMove } = ed.select;
  if (selection === null) {
    return translateText(
      selectShape === "circle"
        ? "scenario_editor.hint_select_circle"
        : "scenario_editor.hint_select",
    );
  }
  return translateText(
    selectMove
      ? "scenario_editor.hint_select_move"
      : "scenario_editor.hint_select_copy",
  );
}
