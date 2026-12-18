/**
 * The editor's tabs and tools: which tools each tab has, their names and keys.
 */

import type { Edit } from "../DocumentEditor";
import type { MapNation } from "../ScenarioDocument";

// Each tab's Nations tool: the spawn tool adds the map's nations and places
// their spawns, and the territory brush paints the scenario's.
export type Tool = "terrain" | "select" | "territory" | "units" | "spawn";

export type NationFields = Omit<
  Extract<Edit, { type: "set_nation" }>,
  "type" | "id"
>;

export type MapNationFields = Partial<Pick<MapNation, "name" | "flag">>;

/**
 * The Terrain tab edits what a published map keeps; the Scenario tab what
 * only a scenario adds.
 */
export type EditorTab = "terrain" | "scenario";

/** Each tab's tools, in the order the tools panel lists them. */
export const TAB_TOOLS: Record<EditorTab, readonly Tool[]> = {
  terrain: ["terrain", "select", "spawn"],
  scenario: ["territory", "units"],
};

/**
 * The tool to keep on `tab`: the current one if the tab has it, Nations if
 * Nations was picked, else the tab's first.
 */
export function toolOnTab(tool: Tool, tab: EditorTab): Tool {
  if (TAB_TOOLS[tab].includes(tool)) return tool;
  if (tool === "spawn") return "territory";
  if (tool === "territory") return "spawn";
  return TAB_TOOLS[tab][0];
}

export const TOOL_NAMES: Record<Tool, string> = {
  terrain: "scenario_editor.tool_paint",
  select: "scenario_editor.tool_select",
  territory: "scenario_editor.tool_nations",
  units: "scenario_editor.tool_units",
  spawn: "scenario_editor.tool_nations",
};

/** The key that picks each tool. Each tab's Nations shares one. */
export const TOOL_KEYS: Record<Tool, string> = {
  terrain: "b",
  select: "m",
  territory: "n",
  units: "u",
  spawn: "n",
};

/** The panel's width in CSS px (its w-80), which covers the map's right. */
export const PANEL_WIDTH = 320;

export const MAX_BRUSH_RADIUS = 50;

/** How far, in CSS px, a finger moves before its touch is a stroke. */
export const TOUCH_SLOP = 8;

/** What a settings change removed from the scenario, to say so. */
export type SettingsRemoved = {
  structures: number;
  warships: number;
  alliances: number;
};

/** What a terrain edit took with it, to say so. */
export type TerrainRemoved = {
  structures: number;
  warships: number;
  spawns: number;
};
