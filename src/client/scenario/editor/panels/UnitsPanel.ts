/**
 * The units tool's options.
 */

import {
  StandardStructures,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import "../../../components/OfIcon";
import type { OfIconName } from "../../../components/OfIcon";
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

const UNIT_ICONS: Record<UnitPick, OfIconName> = {
  [UnitType.City]: "city",
  [UnitType.DefensePost]: "shield",
  [UnitType.SAMLauncher]: "sam-launcher",
  [UnitType.MissileSilo]: "missile-silo",
  [UnitType.Port]: "port",
  [UnitType.Factory]: "factory",
  [UnitType.Warship]: "warship",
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
  const types: UnitPick[] = [...StandardStructures.types, UnitType.Warship];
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
    <div class="grid grid-cols-3 gap-2" role="group" aria-label=${unit}>
      ${types.map((t) => {
        const name = translateText(UNIT_NAMES[t]);
        return html`<button
          class="flex h-16 min-w-0 flex-col items-center justify-center gap-1.5 rounded-lg bg-white/5 px-1 text-xs leading-4 text-white/80 ring-malibu-blue transition-colors ring-inset hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-aquarius aria-pressed:bg-malibu-blue/25 aria-pressed:text-white aria-pressed:ring-2"
          aria-pressed=${t === picked}
          title=${name}
          @click=${() => {
            ed.unitType = t;
            ed.unitProblem = null;
          }}
        >
          <of-icon name=${UNIT_ICONS[t]} size="20"></of-icon>
          <span class="max-w-full truncate">${name}</span>
        </button>`;
      })}
    </div>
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
