/**
 * The units tool's options.
 */

import { Structures, UnitType } from "@openfront/engine-api/game/GameTypes";
import { html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import { translateText } from "../../../Utils";
import { MAX_WARSHIPS, type ScenarioDocument } from "../../ScenarioDocument";
import type { ScenarioEditor } from "../../ScenarioEditor";
import type { UnitPick, UnitProblem } from "../../UnitTool";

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
  const nation = ed.selectedNation();
  return html`
    <label class="flex flex-col gap-1">
      ${translateText("scenario_editor.unit_type")}
      <select
        class="rounded bg-zinc-800 px-2 py-1 text-white"
        @change=${(e: Event) => {
          ed.unitType = (e.target as HTMLSelectElement).value as UnitPick;
          ed.unitProblem = null;
        }}
      >
        ${types.map(
          (t) =>
            html`<option value=${t} .selected=${t === picked}>
              ${translateText(UNIT_NAMES[t])}
            </option>`,
        )}
      </select>
    </label>
    ${
      warship
        ? html`<label class="flex flex-col gap-1">
            ${translateText("scenario_editor.warship_nation")}
            <select
              class="rounded bg-zinc-800 px-2 py-1 text-white"
              @change=${(e: Event) => {
                ed.nationId = (e.target as HTMLSelectElement).value || null;
                ed.unitProblem = null;
              }}
            >
              <option value="" .selected=${nation === null}>
                ${translateText("scenario_editor.no_nation")}
              </option>
              ${doc.nations.map(
                (n) =>
                  html`<option value=${n.id} .selected=${n.id === nation?.id}>
                    ${n.name}
                  </option>`,
              )}
            </select>
          </label>`
        : html`<label class="flex flex-col gap-1 ${levels ? "" : "opacity-50"}">
            ${translateText("scenario_editor.structure_level")}
            <input
              type="number"
              min="1"
              max=${MAX_STRUCTURE_LEVEL}
              step="1"
              class="rounded bg-zinc-800 px-2 py-1 text-white"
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
            />
          </label>`
    }
    <p class="text-zinc-400">
      ${translateText(
        warship
          ? "scenario_editor.warship_hint"
          : "scenario_editor.structure_hint",
      )}
    </p>
    ${
      ed.unitProblem === null
        ? nothing
        : html`<p class="text-red-400">
            ${translateText(UNIT_PROBLEMS[ed.unitProblem], {
              max: MAX_WARSHIPS,
            })}
          </p>`
    }
  `;
}
