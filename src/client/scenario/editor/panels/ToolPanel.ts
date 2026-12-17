/**
 * The panel on the right: the open tab's tools, and the picked one's options
 * under them. It's as tall as what it holds, so the map shows below it, and
 * on a narrow screen, where it covers the map's whole width, at most half as
 * tall as the screen.
 */

import { html, nothing } from "lit";
import { hudSlider } from "../../../components/ui/HudSlider";
import { segmentedControl } from "../../../components/ui/SegmentedControl";
import { pageLocale } from "../../../Locale";
import { translateText } from "../../../Utils";
import { MAX_ELEVATION, type TerrainKind } from "../../ScenarioDocument";
import type { ScenarioEditor } from "../../ScenarioEditor";
import type { SelectionShape } from "../../SelectionCopy";
import { note } from "../EditorControls";
import { TOOL_ICONS } from "../EditorIcons";
import { filling } from "../EditorPointer";
import {
  MAX_BRUSH_RADIUS,
  TAB_TOOLS,
  type Tool,
  TOOL_KEYS,
  TOOL_NAMES,
} from "../EditorTools";
import { elevationTrack, HIGHLAND, MOUNTAIN } from "../TerrainColors";
import { renderMapNations } from "./MapNationsPanel";
import { renderMapSize } from "./MapSizePanel";
import { renderNations } from "./NationsPanel";
import { renderUnitTool } from "./UnitsPanel";

export function renderTools(ed: ScenarioEditor) {
  const tool = (t: Tool) => {
    const name = translateText(TOOL_NAMES[t]);
    const key = TOOL_KEYS[t].toUpperCase();
    // The key is drawn with no alternative text (the empty string after the
    // slash), so it isn't part of the button's name.
    return html`<button
      class="relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg bg-white/5 px-1 text-[13px] leading-4 text-white/80 transition-colors after:absolute after:end-1.5 after:top-1 after:text-[10px] after:leading-3 after:opacity-60 after:content-[attr(data-key)_/_''] hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-aquarius aria-pressed:bg-malibu-blue aria-pressed:text-white"
      aria-pressed=${t === ed.tool}
      data-key=${key}
      title=${translateText("scenario_editor.tool_key", { tool: name, key })}
      @click=${() => ed.pickTool(t)}
    >
      ${TOOL_ICONS[t]}<span class="max-w-full truncate">${name}</span>
    </button>`;
  };
  return html`
    <!-- Inert while a test play starts, whose export reads the document:
         applyEdit ignores edits then, and an input mustn't show one. -->
    <div
      id="scenario-editor-panel"
      class="absolute top-14 right-0 flex max-h-[calc(100dvh-3.5rem)] w-80 max-w-full max-sm:max-h-[50dvh] flex-col gap-3 overflow-y-auto rounded-bl-xl bg-hud-modal p-4 pt-3 text-sm shadow-hud-panel ${ed.starting ? "opacity-50" : ""}"
      ?inert=${ed.starting}
    >
      <div class="flex gap-2">${TAB_TOOLS[ed.tab].map(tool)}</div>
      ${renderTerrainRemoved(ed)}
      ${
        ed.toolOptionsOpen
          ? html`${renderToolOptions(ed)}
            ${ed.tab === "terrain" ? renderMapSize(ed) : nothing}`
          : nothing
      }
    </div>
  `;
}

/**
 * What the last terrain edit took with it: on this tab the structures and
 * warships are hidden, so nothing else would show it.
 */
function renderTerrainRemoved(ed: ScenarioEditor) {
  const removed = ed.terrainRemoved;
  if (removed === null) return nothing;
  const parts = (["structures", "warships", "spawns"] as const)
    .filter((k) => removed[k] > 0)
    .map((k) =>
      translateText(`scenario_editor.removed_${k}`, { count: removed[k] }),
    );
  return note(
    translateText("scenario_editor.terrain_removed", {
      removed: new Intl.ListFormat(pageLocale()).format(parts),
    }),
    "warning",
  );
}

/** The picked tool's options. */
function renderToolOptions(ed: ScenarioEditor) {
  switch (ed.tool) {
    case "terrain":
      return html`${renderPaintMode(ed)} ${renderTerrainKinds(ed)}
      ${ed.terrainKind === "land" ? renderElevation(ed) : nothing}
      ${ed.fill ? nothing : renderBrushSize(ed)}`;
    case "select":
      return renderSelectOptions(ed);
    case "spawn":
      return renderMapNations(ed);
    case "territory":
      return html`${renderTerritoryMode(ed)}
      ${filling(ed) ? nothing : renderBrushSize(ed)} ${renderNations(ed)}`;
    case "units":
      return renderUnitTool(ed);
  }
}

/** Brush or fill, and what a fill takes. */
function renderPaintMode(ed: ScenarioEditor) {
  return html`${segmentedControl({
    ariaLabel: translateText("scenario_editor.paint_mode"),
    value: ed.fill,
    onChange: (fill) => (ed.fill = fill),
    options: [
      { value: false, label: translateText("scenario_editor.paint_brush") },
      { value: true, label: translateText("scenario_editor.paint_fill") },
    ],
  })}
  ${ed.fill ? note(translateText("scenario_editor.fill_hint_terrain")) : nothing}`;
}

/** Brush or fill for the picked nation, or erase anyone's land. */
function renderTerritoryMode(ed: ScenarioEditor) {
  return html`${segmentedControl<"brush" | "fill" | "erase">({
    ariaLabel: translateText("scenario_editor.paint_mode"),
    value: ed.erase ? "erase" : ed.fill ? "fill" : "brush",
    onChange: (mode) => {
      ed.erase = mode === "erase";
      // Erasing leaves the Terrain tab's choice as it was.
      if (!ed.erase) ed.fill = mode === "fill";
    },
    options: [
      { value: "brush", label: translateText("scenario_editor.paint_brush") },
      { value: "fill", label: translateText("scenario_editor.paint_fill") },
      { value: "erase", label: translateText("scenario_editor.paint_erase") },
    ],
  })}
  ${filling(ed) ? note(translateText("scenario_editor.fill_hint_nation")) : nothing}`;
}

function renderBrushSize(ed: ScenarioEditor) {
  return hudSlider({
    label: translateText("scenario_editor.brush_size_label"),
    title: translateText("scenario_editor.brush_size_keys"),
    value: ed.brushRadius,
    min: 0,
    max: MAX_BRUSH_RADIUS,
    onInput: (radius) => ed.setBrushRadius(radius),
  });
}

/** Water, land or impassable, each in the colour the map draws it. */
function renderTerrainKinds(ed: ScenarioEditor) {
  const colors = ed.terrainColors;
  const [plains, highland, mountain] = [0, HIGHLAND, MOUNTAIN].map(
    (e) => colors.land[e],
  );
  const kind = (k: TerrainKind, label: string, swatch: string) =>
    html`<button
      class="min-w-0 flex-1 rounded-lg bg-white/5 p-1 pb-2 text-[13px] leading-4 text-white/80 ring-malibu-blue transition-colors ring-inset hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-aquarius aria-pressed:bg-malibu-blue/25 aria-pressed:text-white aria-pressed:ring-2"
      aria-pressed=${k === ed.terrainKind}
      @click=${() => (ed.terrainKind = k)}
    >
      <span
        class="mb-1.5 block h-8 rounded-sm"
        style="background: ${swatch}"
        aria-hidden="true"
      ></span>
      ${translateText(label)}
    </button>`;
  return html`<div class="flex gap-2">
    ${kind("water", "scenario_editor.water", colors.water)}
    ${kind(
      "land",
      "scenario_editor.land",
      `linear-gradient(100deg, ${plains} 38%, ${highland} 38% 70%, ${mountain} 70%)`,
    )}
    ${kind("impassable", "scenario_editor.impassable", colors.impassable)}
  </div>`;
}

function renderElevation(ed: ScenarioEditor) {
  const band = (from: number, to: number, label: string) =>
    html`<span
      class="min-w-0 truncate ${ed.elevation >= from && ed.elevation < to ? "text-white" : ""}"
      >${translateText(label)}</span
    >`;
  return html`<div>
    ${hudSlider({
      label: translateText("scenario_editor.elevation_label"),
      value: ed.elevation,
      min: 0,
      max: MAX_ELEVATION,
      track: elevationTrack(ed.terrainColors),
      onInput: (elevation) => (ed.elevation = elevation),
    })}
    <div class="mt-1 grid grid-cols-3 text-xs text-white/60">
      ${band(0, HIGHLAND, "scenario_editor.plains")}
      ${band(HIGHLAND, MOUNTAIN, "scenario_editor.highland")}
      ${band(MOUNTAIN, MAX_ELEVATION + 1, "scenario_editor.mountain")}
    </div>
  </div>`;
}

function renderSelectOptions(ed: ScenarioEditor) {
  const { select } = ed;
  const shape = translateText("scenario_editor.select_shape");
  const drag = translateText("scenario_editor.select_drag");
  return html`
    <div class="flex flex-col gap-1.5">
      <span class="text-white/80">${shape}</span>
      ${segmentedControl<SelectionShape>({
        ariaLabel: shape,
        value: select.selectShape,
        onChange: (s) =>
          s === "circle" ? select.pickCircle() : (select.selectShape = s),
        options: [
          {
            value: "rectangle",
            label: translateText("scenario_editor.select_rectangle"),
          },
          {
            value: "oval",
            label: translateText("scenario_editor.select_oval"),
          },
          {
            value: "circle",
            label: translateText("scenario_editor.select_circle"),
          },
        ],
      })}
    </div>
    <div class="flex flex-col gap-1.5">
      <span class="text-white/80">${drag}</span>
      ${segmentedControl({
        ariaLabel: drag,
        value: select.selectMove,
        onChange: (move) => (select.selectMove = move),
        options: [
          { value: true, label: translateText("scenario_editor.select_move") },
          { value: false, label: translateText("scenario_editor.select_copy") },
        ],
      })}
    </div>
    ${note(
      translateText(
        select.selectMove
          ? "scenario_editor.select_note_move"
          : "scenario_editor.select_note_copy",
      ),
    )}
    ${
      select.selectShape === "circle"
        ? note(translateText("scenario_editor.select_note_turn"))
        : nothing
    }
  `;
}
