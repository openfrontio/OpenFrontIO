/**
 * The units tool's options.
 */

import { Structures, UnitType } from "@openfront/engine-api/game/GameTypes";
import { html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import { styledSelect } from "../../../components/ui/StyledSelect";
import { translateText } from "../../../Utils";
import { MAX_WARSHIPS, type ScenarioDocument } from "../../ScenarioDocument";
import type { ScenarioEditor } from "../../ScenarioEditor";
import type { UnitPick, UnitProblem } from "../../UnitTool";
import { field, INPUT, note } from "../EditorControls";

export const UNIT_NAMES: Record<UnitPick, string> = {
  [UnitType.City]: "unit_type.city",
  [UnitType.DefensePost]: "unit_type.defense_post",
  [UnitType.SAMLauncher]: "unit_type.sam_launcher",
  [UnitType.MissileSilo]: "unit_type.missile_silo",
  [UnitType.Port]: "unit_type.port",
  [UnitType.Factory]: "unit_type.factory",
  [UnitType.Warship]: "unit_type.warship",
};

export const UNIT_PROBLEMS: Record<UnitProblem, string> = {
  disabled: "scenario_editor.unit_disabled",
  unowned: "scenario_editor.structure_unowned",
  no_shore: "scenario_editor.structure_no_shore",
  no_nation: "scenario_editor.warship_no_nation",
  land: "scenario_editor.warship_land",
  too_many: "scenario_editor.warship_too_many",
};

export const MAX_STRUCTURE_LEVEL = 100;

/** The unit types the document's settings allow. */
export function unitTypes(
  ed: ScenarioEditor,
  doc: ScenarioDocument,
): UnitPick[] {
  const disabled = doc.config.disabledUnits ?? [];
  const types: UnitPick[] = [...Structures.types, UnitType.Warship];
  return types.filter((t) => !disabled.includes(t));
}

/** The picked type, or the first allowed one if the picked one is not. */
export function placedType(
  ed: ScenarioEditor,
  doc: ScenarioDocument,
): UnitPick {
  const types = unitTypes(ed, doc);
  return types.includes(ed.unitType) ? ed.unitType : (types[0] ?? ed.unitType);
}

/**
 * The units tool's type, a structure's level or the nation a warship is
 * placed for, and why a click placed nothing.
 */
export function renderUnitTool(ed: ScenarioEditor) {
  const doc = ed.doc!;
  const types = unitTypes(ed, doc);
  const picked = placedType(ed, doc);
  const warship = picked === UnitType.Warship;
  const levels = !warship && picked !== UnitType.DefensePost;
  const unit = translateText("scenario_editor.unit_type");
  const owner = translateText("scenario_editor.warship_nation");
  return html`
    ${field(
      unit,
      styledSelect({
        ariaLabel: unit,
        value: picked,
        options: types.map((t) => ({
          value: t,
          label: translateText(UNIT_NAMES[t]),
        })),
        onChange: (t) => {
          ed.unitType = t as UnitPick;
          ed.unitProblem = null;
        },
      }),
    )}
    ${
      warship
        ? field(
            owner,
            styledSelect({
              ariaLabel: owner,
              value: ed.selectedNation()?.id ?? "",
              options: [
                {
                  value: "",
                  label: translateText("scenario_editor.no_nation"),
                },
                ...doc.nations.map((n) => ({ value: n.id, label: n.name })),
              ],
              onChange: (id) => {
                ed.nationId = id || null;
                ed.unitProblem = null;
              },
            }),
          )
        : field(
            translateText("scenario_editor.structure_level"),
            html`<input
              type="number"
              min="1"
              max=${MAX_STRUCTURE_LEVEL}
              step="1"
              class=${INPUT}
              ?disabled=${!levels}
              .value=${live(String(levels ? ed.structureLevel : 1))}
              @change=${(e: Event) => {
                const level = (e.target as HTMLInputElement).valueAsNumber;
                if (Number.isInteger(level)) {
                  ed.structureLevel = Math.max(
                    1,
                    Math.min(MAX_STRUCTURE_LEVEL, level),
                  );
                }
                ed.requestUpdate();
              }}
            />`,
          )
    }
    ${
      ed.unitProblem === null
        ? nothing
        : note(
            translateText(UNIT_PROBLEMS[ed.unitProblem], {
              max: MAX_WARSHIPS,
            }),
            "problem",
          )
    }
  `;
}
