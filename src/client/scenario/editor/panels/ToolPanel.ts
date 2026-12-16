/**
 * The tools of the open tab, and the picked one's options.
 */

import { html, nothing } from "lit";
import { translateText } from "../../../Utils";
import { MAX_ELEVATION, type TerrainKind } from "../../ScenarioDocument";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { REDO_ICON, TOOL_ICONS, UNDO_ICON } from "../EditorIcons";
import {
  MAX_BRUSH_RADIUS,
  TAB_TOOLS,
  TOOL_KEYS,
  TOOL_NAMES,
  type Tool,
} from "../EditorTools";
import { renderMapNations } from "./MapNationsPanel";
import { renderNations } from "./NationsPanel";
import { renderUnitTool } from "./UnitsPanel";

/**
 * The tab's tools as a column of icons, top left, with undo and redo
 * below them, and the picked tool's options beside the column. Each tab's
 * Nations tool lists its nations.
 */
export function renderTools(ed: ScenarioEditor) {
  const editor = ed.editor!;
  const button =
    "rounded px-2 py-1 disabled:opacity-50 aria-pressed:bg-blue-600 bg-zinc-700 hover:bg-zinc-600 aria-pressed:hover:bg-blue-500";
  const iconButton =
    "flex size-9 items-center justify-center rounded text-zinc-300 hover:bg-zinc-700 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent aria-pressed:bg-blue-600 aria-pressed:text-white aria-pressed:hover:bg-blue-500";
  const choice = <T>(value: T, current: T, label: string, pick: () => void) =>
    html`<button
      class="${button} flex-1"
      aria-pressed=${value === current}
      @click=${pick}
    >
      ${translateText(label)}
    </button>`;
  const tool = (t: Tool) => {
    const name = translateText(TOOL_NAMES[t]);
    return html`<button
      class=${iconButton}
      aria-pressed=${t === ed.tool}
      title=${translateText("scenario_editor.tool_key", {
        tool: name,
        key: TOOL_KEYS[t].toUpperCase(),
      })}
      @click=${() => ed.pickTool(t)}
    >
      ${TOOL_ICONS[t]}<span class="sr-only">${name}</span>
    </button>`;
  };
  const history = (redo: boolean) => {
    const name = translateText(
      redo ? "scenario_editor.redo" : "scenario_editor.undo",
    );
    return html`<button
      class=${iconButton}
      title=${translateText("scenario_editor.tool_key", {
        tool: name,
        key: redo ? "Ctrl+Shift+Z" : "Ctrl+Z",
      })}
      ?disabled=${redo ? !editor.canRedo() : !editor.canUndo()}
      @click=${() => ed.undoOrRedo(redo)}
    >
      ${redo ? REDO_ICON : UNDO_ICON}<span class="sr-only">${name}</span>
    </button>`;
  };
  return html`
    <!-- Inert while a test play starts, whose export reads the document:
         applyEdit ignores edits then, and an input mustn't show one. -->
    <div
      class="absolute top-14 left-2 flex items-start gap-2 text-sm ${ed.starting ? "opacity-50" : ""}"
      ?inert=${ed.starting}
    >
      <div class="flex flex-col gap-1 rounded-lg bg-zinc-900/90 p-1">
        ${TAB_TOOLS[ed.tab].map(tool)}
        <div class="mx-1 my-0.5 border-t border-zinc-700"></div>
        ${history(false)} ${history(true)}
      </div>
      ${
        ed.toolOptionsOpen
          ? html`<div
              class="flex max-h-[calc(100dvh-4.5rem)] w-64 flex-col gap-2 overflow-y-auto rounded-lg bg-zinc-900/90 p-3"
            >
              <h2 class="font-semibold">
                ${translateText(TOOL_NAMES[ed.tool])}
              </h2>
              ${renderToolOptions(ed, choice)}
            </div>`
          : nothing
      }
    </div>
  `;
}

/** The picked tool's options. */
export function renderToolOptions(
  ed: ScenarioEditor,
  choice: <T>(value: T, current: T, label: string, pick: () => void) => unknown,
) {
  const kind = (k: TerrainKind, label: string) =>
    choice(k, ed.terrainKind, label, () => (ed.terrainKind = k));
  // Brush or fill, then the brush's radius or what a fill takes.
  const mode = (fillHint: string) => html`
    <div class="flex gap-1">
      ${choice(false, ed.fill, "scenario_editor.paint_brush", () => (ed.fill = false))}
      ${choice(true, ed.fill, "scenario_editor.paint_fill", () => (ed.fill = true))}
    </div>
    ${
      ed.fill
        ? html`<p class="text-zinc-300">${translateText(fillHint)}</p>`
        : renderBrushSize(ed)
    }
  `;
  switch (ed.tool) {
    case "terrain":
      return html`
        ${mode("scenario_editor.fill_hint_terrain")}
        <div class="flex gap-1">
          ${kind("water", "scenario_editor.water")}
          ${kind("land", "scenario_editor.land")}
          ${kind("impassable", "scenario_editor.impassable")}
        </div>
        ${
          ed.terrainKind === "land"
            ? html`<label class="flex flex-col gap-1">
                ${translateText("scenario_editor.elevation", {
                  value: ed.elevation,
                })}
                <input
                  type="range"
                  min="0"
                  max=${MAX_ELEVATION}
                  .value=${String(ed.elevation)}
                  @input=${(e: Event) =>
                    (ed.elevation = Number(
                      (e.target as HTMLInputElement).value,
                    ))}
                />
              </label>`
            : nothing
        }
      `;
    case "select":
      return html`
        <div class="flex gap-1">
          ${choice("rectangle", ed.select.selectShape, "scenario_editor.select_rectangle", () => (ed.select.selectShape = "rectangle"))}
          ${choice("oval", ed.select.selectShape, "scenario_editor.select_oval", () => (ed.select.selectShape = "oval"))}
          ${choice("circle", ed.select.selectShape, "scenario_editor.select_circle", () => ed.select.pickCircle())}
        </div>
        <div class="flex gap-1">
          ${choice(true, ed.select.selectMove, "scenario_editor.select_move", () => (ed.select.selectMove = true))}
          ${choice(false, ed.select.selectMove, "scenario_editor.select_copy", () => (ed.select.selectMove = false))}
        </div>
        <p class="text-zinc-300">
          ${translateText(ed.select.selectMove ? "scenario_editor.select_hint_move" : "scenario_editor.select_hint")}
        </p>
        ${
          ed.select.selectShape === "circle"
            ? html`<p class="text-zinc-300">
                ${translateText("scenario_editor.select_hint_turn")}
              </p>`
            : nothing
        }
      `;
    case "spawn":
      return renderMapNations(ed);
    case "territory":
      return html`${mode("scenario_editor.fill_hint_territory")}
      ${renderNations(ed)}`;
    case "units":
      return renderUnitTool(ed);
  }
}

export function renderBrushSize(ed: ScenarioEditor) {
  return html`
    <label
      class="flex flex-col gap-1"
      title=${translateText("scenario_editor.brush_size_keys")}
    >
      ${translateText("scenario_editor.brush_size", {
        value: ed.brushRadius,
      })}
      <input
        type="range"
        min="0"
        max=${MAX_BRUSH_RADIUS}
        .value=${String(ed.brushRadius)}
        @input=${(e: Event) =>
          ed.setBrushRadius(Number((e.target as HTMLInputElement).value))}
      />
    </label>
  `;
}
