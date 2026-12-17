/**
 * <scenario-editor>, the full-page scenario editor (docs/ScenarioEditor.md,
 * "Editor runtime"). Main opens it for `#scenario-editor=<draftID>`
 * (ScenarioEditorRoute); ScenarioEditorModal lists and creates the drafts.
 *
 * It owns the document and one editor engine in a worker. Each edit goes to
 * both; the worker's updates reach GameView, the renderer and the borrowed
 * HUD layers as in game. Resizing the map rebuilds the engine.
 *
 * Two tabs split the tools by what a published map keeps. The Terrain tab
 * has the terrain brush (with the map size) and the map's nations, with a
 * marker at each one's spawn and the territory and units hidden; its Play
 * starts a game on the map. The Scenario tab has the scenario's nations,
 * whose territory the brush paints, the units tool and the settings panel.
 * The two nation lists are apart: neither changes the other. One panel, top
 * right, holds the tab's tools.
 */

import {
  type ScenarioTeam,
  SCENARIO_TEAMS,
  SetNationCommandSchema,
} from "@openfront/engine-api/EditorCommands";
import type { GameMap } from "@openfront/engine-api/game/GameMap";
import {
  Cell,
  Difficulty,
  Structures,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import type { MapFiles } from "@openfront/engine-api/game/MapFiles";
import { Config } from "@openfront/engine-lib/configuration/Config";
import {
  DOOMSDAY_CLOCK_SPEEDS,
  type DoomsdayClockSpeed,
} from "@openfront/engine-lib/game/DoomsdayClock";
import { loadTerrainMap } from "@openfront/engine-lib/game/TerrainMapLoader";
import { EventBus } from "@openfront/shared/EventBus";
import { html, LitElement, nothing, svg, type TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import Countries from "resources/countries.json" with { type: "json" };
import { ClientEnv } from "../ClientEnv";
import "../components/OfIcon";
import { desktopWorkshop, type DesktopWorkshopBridge } from "../DesktopShell";
import "../hud/layers/PlayerInfoOverlay";
import type { PlayerInfoOverlay } from "../hud/layers/PlayerInfoOverlay";
import { showInGameAlert } from "../InGameModal";
import { MouseMoveEvent } from "../InputHandler";
import type { JoinLobbyEvent } from "../Main";
import { fallbackPlayerName } from "../PlayerName";
import {
  applyGraphicsOverrides,
  createRenderSettings,
  GLUnavailableError,
  MapRenderer,
  preloadAtlasData,
  renderDpr,
  type RenderSettings,
  showGLGate,
} from "../render/gl";
import { ALL_UNIT_TYPES } from "../render/types";
import { CameraGestures, ReplayCamera } from "../replay/ReplayCamera";
import type { TransformHandler } from "../TransformHandler";
import type { UsernameInput } from "../UsernameInput";
import { UserSettings } from "../UserSettings";
import {
  getTranslatedPlayerTeamLabel,
  homeHref,
  returnFromGameTo,
  translateText,
} from "../Utils";
import { GameView } from "../view/GameView";
import { WebGLFrameBuilder } from "../WebGLFrameBuilder";
import { WorkerClient } from "../WorkerClient";
import { DocumentEditor, type Edit } from "./DocumentEditor";
import { editorStartInfo, startEditorEngine } from "./EditorEngine";
import type { BundleKind } from "./ScenarioBundle";
import {
  allianceIndex,
  alliancesAllowed,
  IMPASSABLE,
  isOwnable,
  isScenarioSize,
  land,
  type MapNation,
  MapNationSchema,
  MAX_NATIONS,
  MAX_SIDE,
  MAX_WARSHIPS,
  MAX_ELEVATION,
  newMapNation,
  newNation,
  newScenarioDocument,
  resizeScenarioDocument,
  type ScenarioConfig,
  ScenarioConfigSchema,
  type ScenarioDocument,
  type ScenarioNation,
  scenarioTeams,
  type TerrainKind,
  WATER,
} from "./ScenarioDocument";
import { scenarioEditorHash } from "./ScenarioEditorRoute";
import {
  apiErrorText,
  DEFAULT_SIDE,
  takeNewDraft,
} from "./ScenarioEditorStart";
import {
  exportScenario,
  isMapName,
  lacksPlayableNation,
  mapNationsMatch,
  renderScenarioThumbnail,
} from "./ScenarioExport";
import {
  listMyScenarios,
  loadScenarioDocument,
  publishScenarioVersion,
  refusedText,
  uploadVersionDocument,
  type ScenarioApiError,
  ScenarioSaver,
} from "./ScenariosApi";
import {
  mapGameStart,
  type ScenarioPlayer,
  scenarioGameStart,
} from "./ScenarioStart";
import {
  circleAround,
  clipRect,
  copySelection,
  inShape,
  readTerrain,
  rectBetween,
  type SelectionShape,
  snapTurn,
  type TerrainSnapshot,
  type TileRect,
  turnCircle,
} from "./SelectionCopy";
import {
  type BrushStroke,
  TerrainStroke,
  terrainFill,
  TerritoryStroke,
  territoryFill,
} from "./TerrainBrush";
import { unitClick, type UnitPick, type UnitProblem } from "./UnitTool";
import { publishToWorkshop } from "./WorkshopPublish";

const WHEEL_ZOOM = 1.0015;
const MAX_BRUSH_RADIUS = 50;
/** How far, in CSS px, a finger moves before its touch is a stroke. */
const TOUCH_SLOP = 8;
/** How far, in CSS px, the circle's turn handle sits outside it. */
const HANDLE_GAP = 16;
/** How near, in CSS px, a press grabs the turn handle. */
const HANDLE_REACH = 14;

// Each tab's Nations tool: the spawn tool adds the map's nations and places
// their spawns, and the territory brush paints the scenario's.
type Tool = "terrain" | "select" | "territory" | "units" | "spawn";
type NationFields = Omit<Extract<Edit, { type: "set_nation" }>, "type" | "id">;
type MapNationFields = Partial<Pick<MapNation, "name" | "flag">>;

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

/** A map nation's marker on the Terrain tab, at its spawn. */
export interface SpawnMarker {
  id: string;
  name: string;
  /** Null until Set spawn places it: then it shows only while placing. */
  tile: number | null;
}

/** The markers of the map's nations. */
export function spawnMarkers(doc: ScenarioDocument): SpawnMarker[] {
  return doc.mapNations.map(({ id, name, spawn }) => ({
    id,
    name,
    tile: spawn,
  }));
}

/**
 * The render passes that draw what only a scenario adds (territory, its
 * borders and names, structures, warships and their bars): off on the
 * Terrain tab, so the map looks as published.
 */
const SCENARIO_PASSES = [
  "territory",
  "borderStamp",
  "name",
  "structure",
  "unit",
  "bar",
] as const;

/** How far from a unit, in CSS px, a click still hits it. */
const UNIT_REACH = 10;
const MAX_STRUCTURE_LEVEL = 100;

const TOOL_NAMES: Record<Tool, string> = {
  terrain: "scenario_editor.tool_brush",
  select: "scenario_editor.tool_select",
  territory: "scenario_editor.tool_nations",
  units: "scenario_editor.tool_units",
  spawn: "scenario_editor.tool_nations",
};

/** The key that picks each tool. Each tab's Nations shares one. */
const TOOL_KEYS: Record<Tool, string> = {
  terrain: "b",
  select: "m",
  territory: "n",
  units: "u",
  spawn: "n",
};

const icon = (paths: TemplateResult) =>
  html`<svg
    viewBox="0 0 24 24"
    class="size-5"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    ${paths}
  </svg>`;

const NATIONS_ICON = icon(
  svg`<path d="M5 21V4" /><path d="M5 4h11l-2 4 2 4H5" />`,
);

const TOOL_ICONS: Record<Tool, TemplateResult> = {
  terrain: icon(
    svg`<path d="M18 3l3 3-9 9-3-3z" /><path d="M9 12c-3 0-5 2-5 5 0 1-1 2-2 2 2 2 7 2 9-1 1-1 1-3 1-3" />`,
  ),
  select: icon(
    svg`<rect x="4" y="4" width="16" height="16" stroke-dasharray="3 2" />`,
  ),
  territory: NATIONS_ICON,
  units: html`<of-icon name="warship" size="20"></of-icon>`,
  spawn: NATIONS_ICON,
};

const UNDO_ICON = icon(
  svg`<path d="M9 14L4 9l5-5" /><path d="M4 9h11a5 5 0 010 10h-3" />`,
);
const REDO_ICON = icon(
  svg`<path d="M15 14l5-5-5-5" /><path d="M20 9H9a5 5 0 000 10h3" />`,
);

const UNIT_NAMES: Record<UnitPick, string> = {
  [UnitType.City]: "unit_type.city",
  [UnitType.DefensePost]: "unit_type.defense_post",
  [UnitType.SAMLauncher]: "unit_type.sam_launcher",
  [UnitType.MissileSilo]: "unit_type.missile_silo",
  [UnitType.Port]: "unit_type.port",
  [UnitType.Factory]: "unit_type.factory",
  [UnitType.Warship]: "unit_type.warship",
};

const UNIT_PROBLEMS: Record<UnitProblem, string> = {
  disabled: "scenario_editor.unit_disabled",
  unowned: "scenario_editor.structure_unowned",
  no_shore: "scenario_editor.structure_no_shore",
  no_nation: "scenario_editor.warship_no_nation",
  land: "scenario_editor.warship_land",
  too_many: "scenario_editor.warship_too_many",
};

/** The units the settings can disable, as the lobby's settings list them. */
const DISABLEABLE_UNITS: [UnitType, string][] = [
  [UnitType.City, "unit_type.city"],
  [UnitType.DefensePost, "unit_type.defense_post"],
  [UnitType.Port, "unit_type.port"],
  [UnitType.Warship, "unit_type.warship"],
  [UnitType.TransportShip, "unit_type.boat"],
  [UnitType.MissileSilo, "unit_type.missile_silo"],
  [UnitType.SAMLauncher, "unit_type.sam_launcher"],
  [UnitType.AtomBomb, "unit_type.atom_bomb"],
  [UnitType.HydrogenBomb, "unit_type.hydrogen_bomb"],
  [UnitType.MIRV, "unit_type.mirv"],
  [UnitType.Factory, "unit_type.factory"],
];

/** The game's alliance duration in minutes, when the settings don't set one. */
const DEFAULT_ALLIANCE_MINUTES = 5;

/** What a settings change removed from the scenario, to say so. */
type SettingsRemoved = {
  structures: number;
  warships: number;
  alliances: number;
};

/** The flags a nation can take, as the flag picker lists them. */
const FLAGS = Countries.filter((c) => c.code !== "xx" && c.restricted !== true);

/** Copies of the files' maps: the client and the worker each take theirs. */
function copyMapFiles(files: MapFiles): MapFiles {
  return {
    ...files,
    mapBin: files.mapBin?.slice(),
    map4xBin: files.map4xBin?.slice(),
  };
}

/** What runs while a document is open; a resize replaces it. */
interface Session {
  abort: AbortController;
  worker: WorkerClient | null;
  view: MapRenderer | null;
  canvas: HTMLCanvasElement | null;
  rafId: number | null;
  /** The renderer's pass switches, and what the settings had them at. */
  passes: {
    live: RenderSettings["passEnabled"];
    shown: RenderSettings["passEnabled"];
  } | null;
}

@customElement("scenario-editor")
export class ScenarioEditor extends LitElement {
  /** The open draft, which the URL names. */
  @property({ type: String }) draftId: string | null = null;

  @state() private status: "loading" | "ready" | "error" = "loading";
  @state() private error = "";
  /** The map size the Terrain tab's size inputs hold. */
  @state() private width = DEFAULT_SIDE;
  @state() private height = DEFAULT_SIDE;
  @state() private doc: ScenarioDocument | null = null;
  @state() private tab: EditorTab = "terrain";
  @state() private tool: Tool = "terrain";
  /** Whether the picked tool's options show beside the tool column. */
  @state() private toolOptionsOpen = true;
  @state() private terrainKind: TerrainKind = "land";
  @state() private elevation = 0;
  /** The select tool's shape, and whether a drag moves or copies. */
  @state() private selectShape: SelectionShape = "rectangle";
  @state() private selectMove = false;
  /** In tiles; 0 paints one tile. */
  @state() private brushRadius = 2;
  /**
   * The brush and the territory brush fill instead: a click paints the
   * connected area under it.
   */
  @state() private fill = false;
  @state() private unitType: UnitPick = UnitType.City;
  @state() private structureLevel = 1;
  /** Why the units tool's last click placed nothing. */
  @state() private unitProblem: UnitProblem | null = null;
  /** Set spawn's last click was not on land. */
  @state() private spawnProblem = false;
  /** The map nation picked on the Terrain tab. */
  @state() private mapNationId: string | null = null;
  /**
   * After Set spawn: the picked map nation's marker follows the pointer, and
   * a click on land puts its spawn there.
   */
  @state() private placingSpawn = false;
  /**
   * The scenario nation picked, which the territory brush paints (null, or
   * a nation since removed, erases) and the units tool places warships for.
   */
  @state() private nationId: string | null = null;
  /** The Play button's menu: the nations to play as, or why there are none. */
  @state() private playMenu = false;
  @state() private settingsOpen = false;
  /** What the last settings change removed, if anything. */
  @state() private settingsRemoved: SettingsRemoved | null = null;
  /**
   * A test game is being exported and started, or a version exported and
   * published: the export reads the document, which mustn't change meanwhile.
   */
  @state() private starting = false;
  @state() private publishing = false;
  /** The version this session last published. */
  @state() private publishedVersion: number | null = null;
  /** A version was ever published, so the API keeps the scenario's name. */
  @state() private published = false;
  /** The name the API keeps for a published scenario, once known. */
  private keptName: string | null = null;
  /** Whether publishing also publishes to the Steam Workshop (desktop only). */
  @state() private alsoWorkshop = true;
  /** What the next version published plays as: at least one of them. */
  @state() private publishScenario = true;
  @state() private publishMap = false;
  /** The dialog that asks what to publish as. */
  @state() private publishDialog = false;
  /** Whether the version this session last published reached the Workshop. */
  @state() private publishedToWorkshop = false;
  /** The name being typed in the bar, while renaming. */
  @state() private renaming: string | null = null;

  @query("#scenario-editor-brush") private brushPreview!: HTMLElement | null;
  @query("#scenario-editor-selection")
  private selectionBox!: HTMLElement | null;
  @query("#scenario-editor-turn")
  private turnHandleEl!: HTMLElement | null;
  @query("#scenario-editor-spawns") private spawnLayer!: HTMLElement | null;

  private editor: DocumentEditor | null = null;
  /** The document the session started from: saved until it has an editor. */
  private sessionDoc: ScenarioDocument | null = null;
  private saver: ScenarioSaver | null = null;
  private session: Session | null = null;
  private camera: ReplayCamera | null = null;
  private gestures: CameraGestures | null = null;
  /** The brush stroke in progress, by the pointer painting it. */
  private stroke: {
    pointerId: number;
    brush: BrushStroke;
    x: number;
    y: number;
    startX: number;
    startY: number;
    /**
     * A touch paints nothing until it moves or lifts: until then a second
     * finger may still make it a pinch.
     */
    confirmed: boolean;
  } | null = null;
  /**
   * The units tool's press, or a fill's, which acts on release unless it
   * moved (a drag pans) or a second finger came (a pinch).
   */
  private pendingClick: {
    pointerId: number;
    x: number;
    y: number;
  } | null = null;
  /** Where the pointer is over the map, in CSS px; null when off it. */
  private hover: { x: number; y: number } | null = null;
  /**
   * The select tool's box, which may reach past the map's edge after a
   * copy; null when nothing is selected.
   */
  private selection: TileRect | null = null;
  /**
   * The select tool's drag: drawing a box, or dragging the selection to copy
   * its terrain (`move`). Nothing changes until it lifts; a press that
   * doesn't move past the slop is a click, which clears the selection.
   */
  private selectDrag: {
    pointerId: number;
    move: boolean;
    /** Where it is, in CSS px, and where it started. */
    x: number;
    y: number;
    startX: number;
    startY: number;
    /** The tiles under where it started and where it is. */
    from: { x: number; y: number };
    to: { x: number; y: number };
    confirmed: boolean;
  } | null = null;
  /**
   * The circle's turn since it was drawn or moved: the terrain it held
   * then, how far it has turned, how far of that is applied, and the
   * editor's revision after its last turn. Each turn starts again from
   * `base`, so turning twice is as sharp as turning once. Stale once the
   * selection changes or anything else edits.
   */
  private turn: {
    box: TileRect;
    base: TerrainSnapshot;
    angle: number;
    applied: number;
    revision: number;
  } | null = null;
  /**
   * Dragging the circle's handle: where it is, in CSS px, the handle's
   * bearing from the centre when pressed, and the turn then. The frame
   * loop applies the turn as it goes; the release ends the undo step.
   */
  private turnDrag: {
    pointerId: number;
    x: number;
    y: number;
    from: number;
    angle: number;
  } | null = null;
  /** The spawn markers, and the editor and revision they were listed at. */
  private spawnList: {
    editor: DocumentEditor;
    revision: number;
    markers: SpawnMarker[];
  } | null = null;
  /** The camera the markers were last placed for; null places them again. */
  private spawnsPlacedAt: string | null = null;
  /** Sends pointer moves to the HUD (InputHandler does this in game). */
  private hudBus = new EventBus();
  private readonly abort = new AbortController();

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", (e) => this.onKey(e), {
      signal: this.abort.signal,
    });
    // Saves wait a few seconds after an edit: leaving before one asks first.
    window.addEventListener(
      "beforeunload",
      (e) => {
        if (this.saver?.pending()) e.preventDefault();
      },
      { signal: this.abort.signal },
    );
    if (this.draftId !== null) void this.openDraft(this.draftId);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.abort.abort();
    void this.saver?.flush();
    this.endSession();
  }

  protected updated(): void {
    // A render may have added, removed or reordered the spawn markers.
    this.spawnsPlacedAt = null;
  }

  private async openDraft(id: string): Promise<void> {
    this.status = "loading";
    try {
      // Just created by the modal: its first save makes the document.
      const created = takeNewDraft(id);
      if (created !== null) {
        this.setDraft(id);
        const session = this.startSession(created.doc, created.files);
        this.saveDraft();
        await session;
        return;
      }
      const loaded = await loadScenarioDocument(id);
      // Removed meanwhile (a lobby join): leave the URL and engine alone.
      if (this.abort.signal.aborted) return;
      if (typeof loaded === "string") {
        this.fail(apiErrorText(loaded));
        return;
      }
      const doc = loaded ?? (await this.blankDraft(id));
      if (this.abort.signal.aborted) return;
      if (typeof doc === "string") {
        this.fail(apiErrorText(doc));
        return;
      }
      this.setDraft(id);
      void this.lookUpPublished(id);
      const session = this.startSession(doc);
      if (loaded === null) this.saveDraft();
      await session;
    } catch (e) {
      console.error("scenario editor: opening the draft failed:", e);
      this.fail(translateText("scenario_editor.open_failed"));
    }
  }

  /**
   * A blank document for a draft whose first save never landed (the tab
   * closed first), under the draft's name and description.
   */
  private async blankDraft(
    id: string,
  ): Promise<ScenarioDocument | ScenarioApiError> {
    // Not a fallback name: saving the blank would rename the draft.
    const mine = await listMyScenarios();
    if (typeof mine === "string") return mine;
    const scenario = mine.find((s) => s.id === id);
    if (scenario === undefined) return "not_found";
    const doc = newScenarioDocument(scenario.name, DEFAULT_SIDE, DEFAULT_SIDE);
    return { ...doc, meta: { ...doc.meta, description: scenario.description } };
  }

  /**
   * If a version of the draft was ever published, keeps the name the API
   * has for it (keepName).
   */
  private async lookUpPublished(id: string): Promise<void> {
    const mine = await listMyScenarios();
    if (typeof mine === "string" || this.draftId !== id) return;
    const scenario = mine.find((s) => s.id === id);
    if (scenario !== undefined && scenario.latestVersion !== null) {
      this.keepName(scenario.name);
    }
  }

  /**
   * A published scenario keeps its name: the document takes it back, and
   * undo stops renaming, so saves go through again. Other edits stay.
   */
  private keepName(name: string): void {
    this.published = true;
    this.keptName = name;
    const doc = this.editor?.doc ?? this.sessionDoc;
    if (doc === null) return;
    const renamed = doc.meta.name !== name;
    if (this.editor !== null) this.editor.keepName(name);
    else doc.meta.name = name;
    if (renamed) this.saveDraft();
    this.requestUpdate();
  }

  private setDraft(id: string): void {
    this.draftId = id;
    this.saver = new ScenarioSaver(
      id,
      () => this.editor?.doc ?? this.sessionDoc,
      () => {
        // Published since the lookup, or the lookup failed: the API says so,
        // and has the name to keep.
        const doc = this.editor?.doc ?? this.sessionDoc;
        if (
          this.saver?.error === "published" &&
          doc?.meta.name !== this.keptName
        ) {
          this.published = true;
          void this.lookUpPublished(id);
        }
        this.requestUpdate();
      },
    );
    history.replaceState(
      history.state,
      "",
      window.location.pathname +
        window.location.search +
        scenarioEditorHash(id),
    );
  }

  private fail(message: string): void {
    this.endSession();
    this.error = message;
    this.status = "error";
  }

  private async resize(): Promise<void> {
    const doc = this.doc;
    const id = this.draftId;
    // A test play starting exports from the current session; replacing it
    // would leave that export waiting on a terminated worker.
    if (doc === null || id === null || this.starting) return;
    if (!isScenarioSize(this.width, this.height)) return;
    if (this.width === doc.width && this.height === doc.height) return;
    // A stroke or turn still open goes into the resized document.
    this.endStroke();
    this.endTurn();
    this.status = "loading";
    try {
      const resized = resizeScenarioDocument(doc, this.width, this.height);
      const session = this.startSession(resized);
      // Saved from sessionDoc if the editor closes before the session starts.
      this.saveDraft();
      await session;
    } catch (e) {
      console.error("scenario editor: resizing failed:", e);
      this.fail(translateText("scenario_editor.open_failed"));
    }
  }

  private undoOrRedo(redo: boolean): void {
    const editor = this.editor;
    // While a test play starts, its export reads the document (testPlay).
    if (editor === null || this.status !== "ready" || this.starting) return;
    // Mid-stroke, undo would split the stroke in two.
    if (this.stroke !== null || this.turnDrag !== null) return;
    if (redo ? !editor.canRedo() : !editor.canUndo()) return;
    if (redo) editor.redo();
    else editor.undo();
    // The selection's box no longer holds what it did.
    this.clearSelection();
    this.settingsRemoved = null;
    this.saveDraft();
    this.requestUpdate();
  }

  private saveDraft(): void {
    this.saver?.changed();
  }

  // ---- Nations ----

  /** The nation the territory brush paints, unless removed since. */
  private selectedNation(): ScenarioNation | null {
    return this.doc?.nations.find((n) => n.id === this.nationId) ?? null;
  }

  /** Applies an edit, or edits, as an undo step of its own, and saves. */
  private applyEdit(edit: Edit | Edit[]): void {
    const editor = this.editor;
    // While a test play starts, its export reads the document: an edit then
    // could, say, make the nation being played unplayable.
    if (editor === null || this.status !== "ready" || this.starting) return;
    // A stroke or turn still open ends first, as its own step.
    this.endStroke();
    this.endTurn();
    // Undo would now take back this edit, not the settings change the note
    // describes. setSetting sets the note again after its own edit.
    this.settingsRemoved = null;
    for (const e of [edit].flat()) editor.apply(e);
    editor.commit();
    this.saveDraft();
    this.requestUpdate();
  }

  /** The map nation picked on the Terrain tab, unless removed since. */
  private selectedMapNation(): MapNation | null {
    return this.doc?.mapNations.find((n) => n.id === this.mapNationId) ?? null;
  }

  /** The map nation Set spawn is placing: the picked one, unless removed. */
  private placingNation(): MapNation | null {
    return this.placingSpawn ? this.selectedMapNation() : null;
  }

  private pickMapNation(id: string | null): void {
    if (id !== this.mapNationId) this.placingSpawn = false;
    this.mapNationId = id;
    this.spawnProblem = false;
  }

  /**
   * Changes the map nation's name or flag as one undo step. Values that
   * change nothing or that the schema rejects put the inputs back.
   */
  private setMapNation(nation: MapNation, fields: MapNationFields): void {
    const keys = Object.keys(fields) as (keyof MapNationFields)[];
    if (
      keys.every((k) => fields[k] === nation[k]) ||
      !MapNationSchema.safeParse({ ...nation, ...fields }).success
    ) {
      this.requestUpdate();
      return;
    }
    this.applyEdit({ type: "set_map_nation", id: nation.id, ...fields });
  }

  private addNation(): void {
    const doc = this.doc;
    if (doc === null || doc.nations.length >= MAX_NATIONS) return;
    const nation = newNation(doc, (n) =>
      translateText("scenario_editor.new_nation_name", { n }),
    );
    this.applyEdit({ type: "add_nation", nation });
    this.nationId = nation.id;
  }

  /**
   * Changes the nation's fields as one undo step. Values that change
   * nothing or that the command schema rejects put the inputs back.
   */
  private setNation(nation: ScenarioNation, fields: NationFields): void {
    const edit: Edit = { type: "set_nation", id: nation.id, ...fields };
    const keys = Object.keys(fields) as (keyof NationFields)[];
    if (
      keys.every((k) => fields[k] === nation[k]) ||
      !SetNationCommandSchema.safeParse(edit).success
    ) {
      this.requestUpdate();
      return;
    }
    this.applyEdit(edit);
  }

  private onKey(e: KeyboardEvent): void {
    if (this.publishDialog && e.key === "Escape") {
      this.publishDialog = false;
      return;
    }
    if (this.placingSpawn && e.key === "Escape") {
      this.placingSpawn = false;
      this.spawnProblem = false;
      return;
    }
    if (
      (this.selection !== null ||
        this.selectDrag !== null ||
        this.turnDrag !== null) &&
      e.key === "Escape"
    ) {
      this.clearSelection();
      return;
    }
    const t = e.target;
    // A text field keeps its keys, undo included. Other controls (a select,
    // a checkbox, a slider) keep only the brackets, so undo still works
    // after a change in one.
    if (
      t instanceof HTMLInputElement &&
      (t.type === "text" || t.type === "number")
    ) {
      return;
    }
    const control =
      t instanceof HTMLInputElement || t instanceof HTMLSelectElement;
    // Some layouts type the brackets with AltGr (Ctrl+Alt) or Option.
    if (!e.metaKey && (e.key === "[" || e.key === "]")) {
      if (control) return;
      this.setBrushRadius(this.brushRadius + (e.key === "]" ? 1 : -1));
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      // Holding a key toggles the options once.
      if (control || e.repeat) return;
      const tool = TAB_TOOLS[this.tab].find(
        (t) => TOOL_KEYS[t] === e.key.toLowerCase(),
      );
      if (tool !== undefined && !this.starting) this.pickTool(tool);
      return;
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === "z") this.undoOrRedo(e.shiftKey);
    else if (key === "y") this.undoOrRedo(true);
    else return;
    e.preventDefault();
  }

  // ---- Test play ----

  private onPlay(): void {
    // The Terrain tab plays the map, with no nation to pick.
    if (this.tab === "terrain") {
      this.playMap();
      return;
    }
    const playable = this.doc?.nations.filter((n) => n.playable) ?? [];
    if (playable.length === 1) this.playScenario(playable[0].id);
    else this.playMenu = !this.playMenu;
    // The two open in the same place.
    if (this.playMenu) this.settingsOpen = false;
  }

  // ---- Tools ----

  /**
   * Picks `tool` and shows its options. Picking the picked one again hides
   * them, and keeps the tool.
   */
  private pickTool(tool: Tool): void {
    if (tool === this.tool) {
      this.toolOptionsOpen = !this.toolOptionsOpen;
      return;
    }
    this.tool = tool;
    this.toolOptionsOpen = true;
    // A stroke or a press from the old tool ends with it: a key can pick a
    // tool mid-drag.
    this.endStroke();
    this.pendingClick = null;
    this.placingSpawn = false;
    this.clearSelection();
  }

  // ---- Tabs ----

  private setTab(tab: EditorTab): void {
    if (tab === this.tab) return;
    // A stroke or a press from the old tab's tool ends with it.
    this.endStroke();
    this.pendingClick = null;
    this.clearSelection();
    this.tab = tab;
    this.tool = toolOnTab(this.tool, tab);
    this.unitProblem = null;
    this.spawnProblem = false;
    this.placingSpawn = false;
    // Each tab's settings are its own, and the play menu's nations are a
    // scenario's.
    this.settingsOpen = false;
    if (tab === "terrain") this.playMenu = false;
    this.showScenarioPasses();
  }

  /** Draws territory and units on the Scenario tab only. */
  private showScenarioPasses(): void {
    const passes = this.session?.passes;
    if (passes === null || passes === undefined) return;
    for (const p of SCENARIO_PASSES) {
      passes.live[p] = this.tab === "scenario" && passes.shown[p];
    }
  }

  /** The Terrain tab's markers, listed again only when the document changed. */
  private currentSpawnMarkers(editor: DocumentEditor): SpawnMarker[] {
    const list = this.spawnList;
    if (list?.editor === editor && list.revision === editor.revision) {
      return list.markers;
    }
    const markers = spawnMarkers(editor.doc);
    this.spawnList = { editor, revision: editor.revision, markers };
    return markers;
  }

  // ---- Settings ----

  private toggleSettings(): void {
    this.settingsOpen = !this.settingsOpen;
    this.settingsRemoved = null;
    if (this.settingsOpen) this.playMenu = false;
  }

  /**
   * Sets one setting, or with `undefined` leaves it to the game's default,
   * as one undo step. A value that changes nothing or that the schema
   * rejects puts the input back. The edit removes what the new settings
   * don't allow, and the panel says how much.
   */
  private setSetting<K extends keyof ScenarioConfig>(
    key: K,
    value: ScenarioConfig[K] | undefined,
  ): void {
    const doc = this.doc;
    if (doc === null) return;
    const config: ScenarioConfig = { ...doc.config, [key]: value };
    if (value === undefined) delete config[key];
    if (
      JSON.stringify(value) === JSON.stringify(doc.config[key]) ||
      !ScenarioConfigSchema.safeParse(config).success
    ) {
      this.requestUpdate();
      return;
    }
    const before = this.counts(doc);
    this.applyEdit({ type: "set_config", config });
    const after = this.counts(doc);
    const removed = {
      structures: before.structures - after.structures,
      warships: before.warships - after.warships,
      alliances: before.alliances - after.alliances,
    };
    this.settingsRemoved = Object.values(removed).some((n) => n > 0)
      ? removed
      : null;
  }

  private counts(doc: ScenarioDocument): SettingsRemoved {
    return {
      structures: doc.structures.length,
      warships: doc.warships.length,
      alliances: doc.alliances.length,
    };
  }

  /** Plays the document as a scenario, as `nationID`. */
  private playScenario(nationID: string): void {
    void this.testPlay(["scenario"], (bundle, _id, player) =>
      scenarioGameStart(bundle, nationID, player),
    );
  }

  /**
   * Plays the document as a map: a singleplayer game on its terrain with
   * its map nations, as the Solo modal starts one on a published map.
   */
  private playMap(): void {
    const doc = this.doc;
    if (doc === null || this.status !== "ready" || this.starting) return;
    if (!isMapName(doc.meta.name)) {
      void showInGameAlert(
        translateText("scenario_editor.play_map_name_invalid"),
      );
      return;
    }
    // A stroke or turn still open may take away the last land.
    this.endStroke();
    this.endTurn();
    if (!doc.terrain.some(isOwnable)) {
      void showInGameAlert(translateText("scenario_editor.play_map_no_land"));
      return;
    }
    void this.testPlay(["map"], mapGameStart);
  }

  /**
   * Plays the document as a singleplayer game, from a bundle of `kinds`
   * exported in memory, which `start` starts (docs/ScenarioEditor.md, "Test
   * play from the editor"). Leaving the game loads the page again on this
   * draft, so the draft is saved first; the undo history doesn't survive it.
   */
  private async testPlay(
    kinds: BundleKind[],
    start: (
      bundle: Uint8Array,
      id: string,
      player: ScenarioPlayer,
    ) => Promise<JoinLobbyEvent>,
  ): Promise<void> {
    const editor = this.editor;
    const worker = this.session?.worker ?? null;
    const id = this.draftId;
    const saver = this.saver;
    if (editor === null || worker === null || id === null || saver === null) {
      return;
    }
    if (this.status !== "ready" || this.starting) return;
    this.endStroke();
    this.endTurn();
    this.playMenu = false;
    this.starting = true;
    try {
      const unsaved = await saver.flush();
      if (unsaved !== null) {
        void showInGameAlert(apiErrorText(unsaved));
        return;
      }
      const bundle = await exportScenario(
        editor.doc,
        (c) => worker.editorCommand(c),
        // Unpublished: the draft's id, and no version yet.
        {
          scenario: { id, version: 0 },
          gitCommit: ClientEnv.gitCommit(),
          kinds,
        },
      );
      const usernameInput = document.querySelector(
        "username-input",
      ) as UsernameInput | null;
      const name = usernameInput?.resolvedName() ?? fallbackPlayerName();
      const clanTag = new UserSettings().anonymizeToggle()
        ? null
        : (usernameInput?.getClanTag() ?? null);
      const detail = await start(bundle, id, {
        username: name.name,
        clanTag,
      });
      if (this.abort.signal.aborted) return;
      returnFromGameTo(scenarioEditorHash(id));
      this.dispatchEvent(
        new CustomEvent("join-lobby", {
          detail,
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
    } catch (e) {
      console.error("scenario editor: test play failed:", e);
      void showInGameAlert(translateText("scenario_editor.play_failed"));
    } finally {
      this.starting = false;
    }
  }

  // ---- Publish ----

  /**
   * Saves the draft, then exports it and publishes it as the next version.
   * The API numbers versions from 1 and takes only the next one, which the
   * bundle's header names.
   */
  private async publish(): Promise<void> {
    const editor = this.editor;
    const worker = this.session?.worker ?? null;
    const id = this.draftId;
    const saver = this.saver;
    if (editor === null || worker === null || id === null || saver === null) {
      return;
    }
    if (this.status !== "ready" || this.starting) return;
    // A stroke or turn still open may take a spawn's land: the checks see
    // the map as it publishes.
    this.endStroke();
    this.endTurn();
    const kinds: BundleKind[] = [
      ...(this.publishScenario ? (["scenario"] as const) : []),
      ...(this.publishMap ? (["map"] as const) : []),
    ];
    if (kinds.length === 0) return;
    if (this.publishMap && !isMapName(editor.doc.meta.name)) {
      void showInGameAlert(translateText("scenario_editor.map_name_invalid"));
      return;
    }
    const unplaced = editor.doc.mapNations.find((n) => n.spawn === null);
    if (this.publishMap && unplaced !== undefined) {
      void showInGameAlert(
        translateText("scenario_editor.map_nation_no_spawn", {
          name: unplaced.name,
        }),
      );
      return;
    }
    if (kinds.length > 1 && !mapNationsMatch(editor.doc)) {
      void showInGameAlert(
        translateText("scenario_editor.map_nations_mismatch"),
      );
      return;
    }
    if (lacksPlayableNation(editor.doc, kinds)) {
      void showInGameAlert(
        translateText("scenario_editor.publish_no_playable"),
      );
      return;
    }
    this.publishDialog = false;
    this.playMenu = false;
    this.starting = true;
    this.publishing = true;
    const workshop = this.alsoWorkshop ? desktopWorkshop() : null;
    try {
      const unsaved = await saver.flush();
      if (unsaved !== null) {
        void showInGameAlert(apiErrorText(unsaved));
        return;
      }
      const mine = await listMyScenarios();
      if (typeof mine === "string") {
        void showInGameAlert(apiErrorText(mine));
        return;
      }
      const scenario = mine.find((s) => s.id === id);
      if (scenario === undefined) {
        void showInGameAlert(apiErrorText("not_found"));
        return;
      }
      const version = (scenario.latestVersion ?? 0) + 1;
      const { meta } = editor.doc;
      // Kept for the Workshop's preview.
      let thumbnail: Uint8Array = new Uint8Array();
      // The bundle's document, stored with it for remixing: edits made
      // while it exports go only into the live one.
      const exported = structuredClone(editor.doc);
      const bundle = await exportScenario(
        exported,
        (c) => worker.editorCommand(c),
        {
          scenario: { id, version },
          gitCommit: ClientEnv.gitCommit(),
          kinds,
          renderThumbnail: async (files) =>
            (thumbnail = await renderScenarioThumbnail(files)),
        },
      );
      const published = await publishScenarioVersion(id, bundle);
      if (this.abort.signal.aborted) return;
      if (typeof published === "string") {
        void showInGameAlert(apiErrorText(published, refusedText()));
        return;
      }
      this.publishedVersion = published.version;
      this.keepName(exported.meta.name);
      this.publishedToWorkshop = false;
      // The version is out either way; without its document it just can't
      // be remixed.
      const stored = await uploadVersionDocument(
        id,
        published.version,
        exported,
      );
      if (typeof stored === "string") {
        console.warn("scenario editor: storing the document failed:", stored);
      }
      if (workshop !== null) {
        await this.publishWorkshop(workshop, {
          id,
          name: meta.name,
          description: meta.description,
          version: published.version,
          thumbnail,
        });
      }
    } catch (e) {
      console.error("scenario editor: publishing failed:", e);
      void showInGameAlert(translateText("scenario_editor.publish_failed"));
    } finally {
      this.starting = false;
      this.publishing = false;
    }
  }

  /**
   * The Workshop step of publish(). The version is already published, so
   * a failure here is only reported.
   */
  private async publishWorkshop(
    workshop: DesktopWorkshopBridge,
    scenario: Parameters<typeof publishToWorkshop>[1],
  ): Promise<void> {
    try {
      const result = await publishToWorkshop(workshop, scenario);
      if (this.abort.signal.aborted) return;
      if (!result.ok) throw new Error(result.error);
      this.publishedToWorkshop = true;
      if (result.legalAgreementRequired) {
        // The item's page shows Steam's agreement banner.
        void workshop.open(result.itemId).catch(() => {});
        void showInGameAlert(
          translateText("scenario_editor.workshop_agreement"),
        );
      }
    } catch (e) {
      console.error("scenario editor: Workshop publishing failed:", e);
      if (this.abort.signal.aborted) return;
      void showInGameAlert(translateText("scenario_editor.workshop_failed"));
    }
  }

  // ---- The engine and the view ----

  /**
   * Builds the editor engine for the document, and the view of it: on the
   * stock map's files if given, else on a blank map with the document
   * replayed into it. Replaces the open session.
   */
  private async startSession(
    doc: ScenarioDocument,
    stockFiles?: MapFiles,
  ): Promise<void> {
    this.endSession();
    this.status = "loading";
    this.sessionDoc = doc;
    this.doc = null;
    this.editor = null;
    this.width = doc.width;
    this.height = doc.height;
    const session: Session = {
      abort: new AbortController(),
      worker: null,
      view: null,
      canvas: null,
      rafId: null,
      passes: null,
    };
    this.session = session;
    const { signal } = session.abort;
    await Promise.all([preloadAtlasData(), this.updateComplete]);
    if (signal.aborted) return;

    const userSettings = new UserSettings();
    const start = editorStartInfo();
    const config = new Config(start.config, false);
    let gameView: GameView | null = null;
    let builder: WebGLFrameBuilder | null = null;
    const overlay = this.querySelector<PlayerInfoOverlay>(
      "player-info-overlay",
    );

    const send = await startEditorEngine(
      doc,
      async (files) => {
        const terrain = await loadTerrainMap(copyMapFiles(files));
        if (signal.aborted) throw new DOMException("closed", "AbortError");
        const worker = new WorkerClient(start, undefined, undefined, files);
        session.worker = worker;
        await worker.initialize();
        if (signal.aborted) {
          // endSession may have run before the worker existed.
          worker.cleanup();
          throw new DOMException("closed", "AbortError");
        }
        const view = new GameView(
          worker,
          config,
          terrain,
          undefined,
          "",
          null,
          start.gameID,
          [],
        );
        gameView = view;
        builder = this.createView(
          session,
          terrain.gameMap,
          view,
          config,
          userSettings,
        );
        worker.start((gu) => {
          if ("errMsg" in gu) {
            console.error("scenario editor: engine error:", gu.errMsg);
            return;
          }
          view.update(gu);
          builder?.update(view);
          overlay?.tick();
        });
        return (command) => {
          worker.editorCommand(command).catch((e: unknown) => {
            console.error("scenario editor: command failed:", command.type, e);
          });
        };
      },
      stockFiles,
    ).catch((e: unknown) => {
      if (signal.aborted) return null;
      throw e;
    });
    if (send === null || signal.aborted) return;

    this.editor = new DocumentEditor(doc, send);
    // The new editor has no undo history to bring removed content back.
    this.settingsRemoved = null;
    this.doc = doc;
    this.status = "ready";
    if (overlay !== null && gameView !== null) {
      overlay.game = gameView;
      overlay.eventBus = this.hudBus;
      overlay.transform = this.transform(session.canvas!);
      overlay.init();
    }
  }

  /** The renderer on a new canvas, and the frame loop that draws it. */
  private createView(
    session: Session,
    map: GameMap,
    gameView: GameView,
    config: Config,
    userSettings: UserSettings,
  ): WebGLFrameBuilder {
    const mapWidth = map.width();
    const mapHeight = map.height();
    // A new canvas each time: a disposed renderer leaves its context lost.
    const canvas = document.createElement("canvas");
    canvas.className = "absolute inset-0 w-full h-full";
    this.querySelector("#scenario-editor-canvas")!.replaceChildren(canvas);
    session.canvas = canvas;

    const settings = createRenderSettings();
    applyGraphicsOverrides(settings, userSettings.graphicsOverrides());
    let pending: FrameRequestCallback | null = null;
    let view: MapRenderer;
    try {
      view = new MapRenderer(
        canvas,
        {
          mapWidth,
          mapHeight,
          unitTypes: [...ALL_UNIT_TYPES],
          players: [],
          maxPlayers: 1024,
        },
        () => {
          const bytes = new Uint8Array(mapWidth * mapHeight);
          for (let t = 0; t < bytes.length; t++) bytes[t] = map.terrainByte(t);
          return bytes;
        },
        new Float32Array(4096 * 2 * 4),
        config,
        settings,
        (cb) => {
          pending = cb;
          return 0;
        },
        () => {
          pending = null;
        },
      );
    } catch (err) {
      if (err instanceof GLUnavailableError) showGLGate(err.glStatus);
      throw err;
    }
    session.view = view;
    // The renderer reads them each frame.
    session.passes = {
      live: settings.passEnabled,
      shown: { ...settings.passEnabled },
    };
    this.showScenarioPasses();
    const builder = new WebGLFrameBuilder(view);
    // The editor never ticks, so nothing else would redraw the state.
    view.onContextRestored = () => builder.restoreContext(gameView);

    const camera = new ReplayCamera(mapWidth, mapHeight);
    camera.fit(canvas.clientWidth, canvas.clientHeight);
    this.camera = camera;
    this.gestures = new CameraGestures(camera);
    let last: number | null = null;
    const loop = (now: number) => {
      camera.step(last === null ? 0 : now - last);
      last = now;
      view.setCameraState(camera.x, camera.y, camera.zoom * renderDpr());
      const cb = pending;
      pending = null;
      cb?.(now);
      session.rafId = requestAnimationFrame(loop);
      // At most one terrain edit a frame, however often the pointer moves.
      if (this.stroke?.confirmed) this.stroke.brush.flush();
      if (this.turnDrag !== null) this.applyTurn();
      this.placeBrushPreview(canvas);
      this.placeSelection(canvas);
      this.placeSpawnMarkers(canvas);
    };
    session.rafId = requestAnimationFrame(loop);
    return builder;
  }

  /** The hover card's TransformHandler: the camera stands in for it. */
  private transform(canvas: HTMLCanvasElement): TransformHandler {
    return {
      screenToWorldCoordinates: (sx: number, sy: number) => {
        const rect = canvas.getBoundingClientRect();
        const w = this.camera!.worldAt(
          sx - rect.left,
          sy - rect.top,
          rect.width,
          rect.height,
        );
        return new Cell(Math.floor(w.x), Math.floor(w.y));
      },
    } as unknown as TransformHandler;
  }

  private endSession(): void {
    const session = this.session;
    if (session === null) return;
    this.session = null;
    session.abort.abort();
    if (session.rafId !== null) cancelAnimationFrame(session.rafId);
    session.view?.dispose();
    session.canvas?.remove();
    session.worker?.cleanup();
    // A stroke still open is dropped with the editor it paints through.
    this.stroke = null;
    this.pendingClick = null;
    this.clearSelection();
    this.camera = null;
    this.gestures = null;
    // The overlay listens on the bus; a new one leaves the old listeners.
    this.hudBus = new EventBus();
  }

  // ---- Pointer ----

  // With a brush tool, the primary button or a single finger paints.
  // The other buttons and two fingers move the camera. With the units
  // tool, a click places or removes and a drag pans; with a brush set to
  // fill, a click fills and a drag pans. With the spawn tool, a
  // click picks the map nation whose marker it's on, or after Set spawn puts
  // the picked one's spawn there, and a drag pans. With the select tool, a
  // drag draws a box, a drag from inside the box moves what it holds, and a
  // click clears it.

  private onPointerDown(e: PointerEvent): void {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const stroke = this.stroke;
    if (stroke !== null) {
      // A second finger: the two pinch. A touch that hasn't painted yet
      // was the start of the pinch, so it paints nothing.
      if (stroke.confirmed) this.endStroke();
      else this.stroke = null;
      this.gestures?.down(stroke.pointerId, stroke.x, stroke.y);
    } else if (this.selectDrag !== null) {
      // A second finger: the two pinch, and the drag changes nothing.
      const drag = this.selectDrag;
      this.selectDrag = null;
      this.gestures?.down(drag.pointerId, drag.x, drag.y);
    } else if (this.turnDrag !== null) {
      // A second finger: the two pinch, and the turn so far stays.
      const drag = this.turnDrag;
      this.endTurn();
      this.gestures?.down(drag.pointerId, drag.x, drag.y);
    } else if (this.tool === "select") {
      if (
        e.button === 0 &&
        this.gestures?.active === false &&
        (this.startTurn(e.pointerId, x, y, rect) ||
          this.startSelectDrag(e.pointerId, x, y, rect))
      ) {
        return;
      }
    } else if (
      this.tool === "units" ||
      this.tool === "spawn" ||
      this.filling()
    ) {
      // A second finger makes the first one's press a pinch.
      this.pendingClick =
        e.button === 0 && this.gestures?.active === false
          ? { pointerId: e.pointerId, x, y }
          : null;
    } else if (
      e.button === 0 &&
      this.gestures?.active === false &&
      this.startStroke(e.pointerId, e.pointerType !== "touch", x, y, rect)
    ) {
      return;
    }
    this.gestures?.down(e.pointerId, x, y);
  }

  private startStroke(
    pointerId: number,
    confirmed: boolean,
    x: number,
    y: number,
    rect: DOMRect,
  ): boolean {
    const editor = this.editor;
    // While a test play starts, the draft it plays is already saved, and a
    // stroke still open when the editor is removed would never be.
    if (editor === null || this.status !== "ready" || this.starting) {
      return false;
    }
    this.settingsRemoved = null;
    const brush =
      this.tool === "terrain"
        ? new TerrainStroke(editor, this.pickedTerrain(), this.brushRadius)
        : new TerritoryStroke(
            editor,
            this.selectedNation()?.id ?? null,
            this.brushRadius,
          );
    this.stroke = {
      pointerId,
      brush,
      x,
      y,
      startX: x,
      startY: y,
      confirmed,
    };
    this.paint(x, y, rect);
    return true;
  }

  /** The terrain byte the brush paints. */
  private pickedTerrain(): number {
    if (this.terrainKind === "water") return WATER;
    return this.terrainKind === "land" ? land(this.elevation) : IMPASSABLE;
  }

  /** Whether a click with the picked tool fills. */
  private filling(): boolean {
    return this.fill && (this.tool === "terrain" || this.tool === "territory");
  }

  /**
   * Fills the area under (x, y), with the brush's terrain or the territory
   * brush's nation, as one undo step.
   */
  private fillAt(x: number, y: number, rect: DOMRect): void {
    const doc = this.doc;
    const tile = this.worldTile(x, y, rect);
    if (
      doc === null ||
      tile === null ||
      tile.x < 0 ||
      tile.y < 0 ||
      tile.x >= doc.width ||
      tile.y >= doc.height
    ) {
      return;
    }
    const t = tile.y * doc.width + tile.x;
    if (this.tool === "terrain") {
      const edits = terrainFill(doc, t, this.pickedTerrain());
      if (edits.length > 0) this.applyEdit(edits);
      return;
    }
    const edit = territoryFill(doc, t, this.selectedNation()?.id ?? null);
    if (edit !== null) this.applyEdit(edit);
  }

  /** Moves the stroke's brush to the tile under (x, y). */
  private paint(x: number, y: number, rect: DOMRect): void {
    const stroke = this.stroke;
    const camera = this.camera;
    if (stroke === null || camera === null) return;
    stroke.x = x;
    stroke.y = y;
    const world = camera.worldAt(x, y, rect.width, rect.height);
    stroke.brush.moveTo(Math.floor(world.x), Math.floor(world.y));
  }

  /** Applies what the stroke has left, as one undo step, and saves. */
  private endStroke(): void {
    const stroke = this.stroke;
    if (stroke === null) return;
    this.stroke = null;
    if (stroke.brush.end()) this.saveDraft();
    this.requestUpdate();
  }

  private onPointerMove(e: PointerEvent): void {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.hover = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const click = this.pendingClick;
    if (
      click?.pointerId === e.pointerId &&
      Math.hypot(this.hover.x - click.x, this.hover.y - click.y) > TOUCH_SLOP
    ) {
      this.pendingClick = null;
    }
    const stroke = this.stroke;
    if (stroke?.pointerId === e.pointerId) {
      if ((e.buttons & 1) !== 0) {
        const { x, y } = this.hover;
        if (Math.hypot(x - stroke.startX, y - stroke.startY) > TOUCH_SLOP) {
          stroke.confirmed = true;
        }
        this.paint(x, y, rect);
        return;
      }
      // The primary button is up but another is held (pointerup waits for
      // the last): the stroke ends and that button moves the camera.
      this.endStroke();
      this.gestures?.down(e.pointerId, this.hover.x, this.hover.y);
    }
    const drag = this.selectDrag;
    if (drag?.pointerId === e.pointerId) {
      if ((e.buttons & 1) !== 0) {
        this.dragSelection(this.hover.x, this.hover.y, rect);
        return;
      }
      // As for a stroke: another button held moves the camera.
      this.selectDrag = null;
      this.gestures?.down(e.pointerId, this.hover.x, this.hover.y);
    }
    if (this.turnDrag?.pointerId === e.pointerId) {
      if ((e.buttons & 1) !== 0) {
        this.dragTurn(this.hover.x, this.hover.y, rect);
        return;
      }
      this.endTurn();
      this.gestures?.down(e.pointerId, this.hover.x, this.hover.y);
    }
    // Inside the selection, a drag moves it; on the handle, turns it.
    const tile = this.worldTile(this.hover.x, this.hover.y, rect);
    (e.currentTarget as HTMLElement).style.cursor = this.onHandle(
      this.hover.x,
      this.hover.y,
      rect,
    )
      ? "grab"
      : this.tool === "select" &&
          this.selection !== null &&
          tile !== null &&
          inShape(this.selection, this.selectShape, tile.x, tile.y)
        ? "move"
        : "";
    const g = this.gestures;
    if (this.status === "ready" && g?.active === false) {
      this.hudBus.emit(new MouseMoveEvent(e.clientX, e.clientY));
    }
    g?.move(
      e.pointerId,
      e.clientX - rect.left,
      e.clientY - rect.top,
      rect.width,
      rect.height,
    );
  }

  private onPointerCancel(e: PointerEvent): void {
    this.pendingClick = null;
    if (this.selectDrag?.pointerId === e.pointerId) this.selectDrag = null;
    // A cancelled touch, as palm rejection sends, is not a lift: if it
    // hasn't painted yet, it paints nothing.
    if (this.stroke?.pointerId === e.pointerId && !this.stroke.confirmed) {
      this.stroke = null;
    }
    this.onPointerUp(e);
  }

  private onPointerUp(e: PointerEvent): void {
    if (this.stroke?.pointerId === e.pointerId) this.endStroke();
    if (this.selectDrag?.pointerId === e.pointerId) this.endSelectDrag();
    if (this.turnDrag?.pointerId === e.pointerId) this.endTurn();
    const click = this.pendingClick;
    if (click?.pointerId === e.pointerId) {
      this.pendingClick = null;
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      // A move under the slop still pans, which keeps the pressed point
      // under the pointer: the release point is the one clicked.
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (this.tool === "units") this.clickUnit(x, y, rect);
      else if (this.filling()) this.fillAt(x, y, rect);
      else if (this.placingNation() !== null) {
        this.placeSpawn(x, y, rect);
      } else {
        const marker = this.markerAt(x, y, rect);
        if (marker !== null) this.pickMapNation(marker);
      }
    }
    this.gestures?.up(e.pointerId);
    // A finger lifted leaves nothing to preview the brush under.
    if (e.pointerType !== "mouse") this.hover = null;
  }

  /** The tile under (x, y), on the map or off it; null with no camera. */
  private worldTile(
    x: number,
    y: number,
    rect: DOMRect,
  ): { x: number; y: number } | null {
    const camera = this.camera;
    if (camera === null) return null;
    const world = camera.worldAt(x, y, rect.width, rect.height);
    return { x: Math.floor(world.x), y: Math.floor(world.y) };
  }

  /** The select tool's press: starts drawing a box, or moving the one there. */
  private startSelectDrag(
    pointerId: number,
    x: number,
    y: number,
    rect: DOMRect,
  ): boolean {
    const tile = this.worldTile(x, y, rect);
    if (this.editor === null || this.status !== "ready" || tile === null) {
      return false;
    }
    const selection = this.selection;
    this.selectDrag = {
      pointerId,
      move:
        selection !== null &&
        inShape(selection, this.selectShape, tile.x, tile.y),
      x,
      y,
      startX: x,
      startY: y,
      from: tile,
      to: tile,
      confirmed: false,
    };
    return true;
  }

  private dragSelection(x: number, y: number, rect: DOMRect): void {
    const drag = this.selectDrag;
    const tile = this.worldTile(x, y, rect);
    if (drag === null || tile === null) return;
    drag.x = x;
    drag.y = y;
    drag.to = tile;
    if (Math.hypot(x - drag.startX, y - drag.startY) > TOUCH_SLOP) {
      drag.confirmed = true;
    }
  }

  /**
   * The select tool's release: a drawn box becomes the selection, a dragged
   * one copies its terrain there as one undo step, and a click clears it.
   */
  private endSelectDrag(): void {
    const drag = this.selectDrag;
    const doc = this.doc;
    this.selectDrag = null;
    if (drag === null || doc === null) return;
    const { from, to } = drag;
    if (!drag.confirmed) {
      this.clearSelection();
    } else if (!drag.move) {
      this.selection = this.drawnBox(from, to, doc);
    } else if (this.selection !== null) {
      this.copySelected(to.x - from.x, to.y - from.y);
    }
    this.requestUpdate();
  }

  /**
   * Copies or moves the selection's terrain, and moves the selection onto
   * the copy, part of it past the map's edge if the copy is.
   */
  private copySelected(dx: number, dy: number): void {
    const editor = this.editor;
    const selection = this.selection;
    // As applyEdit: no edit while a test play starts.
    if (
      editor === null ||
      selection === null ||
      this.status !== "ready" ||
      this.starting
    ) {
      return;
    }
    this.endStroke();
    this.settingsRemoved = null;
    const options = { shape: this.selectShape, move: this.selectMove };
    if (copySelection(editor, selection, dx, dy, options)) this.saveDraft();
    // Unclipped, so an oval past the map's edge keeps its shape; dropped
    // once none of it is on the map.
    const moved = { ...selection, x: selection.x + dx, y: selection.y + dy };
    this.selection =
      clipRect(moved, editor.doc.width, editor.doc.height) === null
        ? null
        : moved;
  }

  /**
   * The box a drag from tile `from` to `to` draws: a box with those
   * corners, clipped to the map, or for a circle the one centred on `from`
   * reaching `to`, unclipped so it keeps its shape. Null if none is on the
   * map.
   */
  private drawnBox(
    from: { x: number; y: number },
    to: { x: number; y: number },
    doc: ScenarioDocument,
  ): TileRect | null {
    if (this.selectShape !== "circle") {
      return rectBetween(from.x, from.y, to.x, to.y, doc.width, doc.height);
    }
    const radius = Math.round(Math.hypot(to.x - from.x, to.y - from.y));
    const box = circleAround(from.x, from.y, radius);
    return clipRect(box, doc.width, doc.height) === null ? null : box;
  }

  /** A box isn't a circle, so picking Circle clears it. */
  private pickCircle(): void {
    if (this.selectShape !== "circle") this.clearSelection();
    this.selectShape = "circle";
  }

  private clearSelection(): void {
    this.endTurn();
    this.selection = null;
    this.selectDrag = null;
    this.turn = null;
  }

  /** How far the circle has turned since it was drawn or moved. */
  private turnAngle(): number {
    const turn = this.turn;
    const current =
      turn !== null &&
      turn.box === this.selection &&
      (this.turnDrag !== null || turn.revision === this.editor?.revision);
    return current ? turn.angle : 0;
  }

  /**
   * The circle's turn handle and centre, in CSS px over a `w` x `h`
   * canvas; null unless the select tool has a circle.
   */
  private turnHandle(
    w: number,
    h: number,
  ): { x: number; y: number; cx: number; cy: number } | null {
    const box = this.selection;
    const camera = this.camera;
    if (
      box === null ||
      camera === null ||
      this.tool !== "select" ||
      this.selectShape !== "circle"
    ) {
      return null;
    }
    const cx = (box.x + box.width / 2 - camera.x) * camera.zoom + w / 2;
    const cy = (box.y + box.height / 2 - camera.y) * camera.zoom + h / 2;
    const reach = (box.width / 2) * camera.zoom + HANDLE_GAP;
    const a = (this.turnAngle() * Math.PI) / 180;
    return { x: cx + reach * Math.sin(a), y: cy - reach * Math.cos(a), cx, cy };
  }

  private onHandle(x: number, y: number, rect: DOMRect): boolean {
    const handle = this.turnHandle(rect.width, rect.height);
    return (
      handle !== null && Math.hypot(x - handle.x, y - handle.y) <= HANDLE_REACH
    );
  }

  /** A press on the circle's handle: starts turning it. */
  private startTurn(
    pointerId: number,
    x: number,
    y: number,
    rect: DOMRect,
  ): boolean {
    const editor = this.editor;
    const box = this.selection;
    const handle = this.turnHandle(rect.width, rect.height);
    // As applyEdit: no edit while a test play starts.
    if (
      editor === null ||
      box === null ||
      handle === null ||
      this.status !== "ready" ||
      this.starting ||
      !this.onHandle(x, y, rect)
    ) {
      return false;
    }
    const angle = this.turnAngle();
    if (angle === 0) {
      this.turn = {
        box,
        base: readTerrain(editor, box),
        angle: 0,
        applied: 0,
        revision: editor.revision,
      };
    }
    this.settingsRemoved = null;
    this.turnDrag = {
      pointerId,
      x,
      y,
      from: bearing(x - handle.cx, y - handle.cy),
      angle,
    };
    return true;
  }

  private dragTurn(x: number, y: number, rect: DOMRect): void {
    const drag = this.turnDrag;
    const turn = this.turn;
    const handle = this.turnHandle(rect.width, rect.height);
    if (drag === null || turn === null || handle === null) return;
    drag.x = x;
    drag.y = y;
    const now = bearing(x - handle.cx, y - handle.cy);
    turn.angle = snapTurn(drag.angle + now - drag.from);
  }

  /** Turns the circle's terrain as far as the handle has gone. */
  private applyTurn(): void {
    const editor = this.editor;
    const turn = this.turn;
    if (editor === null || turn === null || turn.applied === turn.angle) {
      return;
    }
    // From where the drag started, so a tile the last frame turned to water
    // gets back its owner, structures and spawn.
    editor.revertOpen();
    turnCircle(editor, turn.box, turn.base, turn.angle);
    turn.applied = turn.angle;
  }

  /** The handle's release: the whole turn is one undo step. */
  private endTurn(): void {
    const drag = this.turnDrag;
    const editor = this.editor;
    const turn = this.turn;
    this.turnDrag = null;
    if (drag === null || editor === null || turn === null) return;
    this.applyTurn();
    editor.commit();
    const changed = editor.revision !== turn.revision;
    turn.revision = editor.revision;
    if (changed) this.saveDraft();
    this.requestUpdate();
  }

  /** The units tool's click at (x, y): places or removes a unit. */
  private clickUnit(x: number, y: number, rect: DOMRect): void {
    const doc = this.doc;
    const camera = this.camera;
    if (doc === null || camera === null) return;
    const world = camera.worldAt(x, y, rect.width, rect.height);
    const tx = Math.floor(world.x);
    const ty = Math.floor(world.y);
    if (tx < 0 || ty < 0 || tx >= doc.width || ty >= doc.height) return;
    const result = unitClick(
      doc,
      ty * doc.width + tx,
      this.placedType(doc),
      this.structureLevel,
      this.selectedNation()?.id ?? null,
      UNIT_REACH / camera.zoom,
    );
    if (typeof result === "string") {
      this.unitProblem = result;
      return;
    }
    this.unitProblem = null;
    this.applyEdit(result);
  }

  /** The tile under (x, y), or null off the map. */
  private tileAt(x: number, y: number, rect: DOMRect): number | null {
    const doc = this.doc;
    const camera = this.camera;
    if (doc === null || camera === null) return null;
    const world = camera.worldAt(x, y, rect.width, rect.height);
    const tx = Math.floor(world.x);
    const ty = Math.floor(world.y);
    if (tx < 0 || ty < 0 || tx >= doc.width || ty >= doc.height) return null;
    return ty * doc.width + tx;
  }

  /** The map nation whose marker is nearest (x, y), if one is in reach. */
  private markerAt(x: number, y: number, rect: DOMRect): string | null {
    const doc = this.doc;
    const camera = this.camera;
    if (doc === null || camera === null) return null;
    // A marker is at least 12px across, as placeSpawnMarkers draws it.
    const reach = Math.max(UNIT_REACH, Math.max(12, camera.zoom) / 2);
    let best: string | null = null;
    let bestDistance = reach;
    for (const n of doc.mapNations) {
      if (n.spawn === null) continue;
      const mx =
        ((n.spawn % doc.width) + 0.5 - camera.x) * camera.zoom + rect.width / 2;
      const my =
        (Math.floor(n.spawn / doc.width) + 0.5 - camera.y) * camera.zoom +
        rect.height / 2;
      const distance = Math.hypot(x - mx, y - my);
      // On a tie the later marker wins, as it's drawn on top, but the
      // picked one is drawn above them all.
      if (
        distance < bestDistance ||
        (distance === bestDistance &&
          (best === null || best !== this.mapNationId))
      ) {
        bestDistance = distance;
        best = n.id;
      }
    }
    return best;
  }

  /** Adds a map nation with no spawn yet, and picks it. */
  private addMapNation(): void {
    const doc = this.doc;
    if (doc === null || doc.mapNations.length >= MAX_NATIONS) return;
    const nation = newMapNation(doc, (n) =>
      translateText("scenario_editor.new_nation_name", { n }),
    );
    this.applyEdit({ type: "add_map_nation", nation });
    this.pickMapNation(nation.id);
  }

  /**
   * Set spawn's click at (x, y): on land, puts the picked map nation's spawn
   * there, which ends the Set spawn. Off the map or on water, it keeps
   * waiting.
   */
  private placeSpawn(x: number, y: number, rect: DOMRect): void {
    const doc = this.doc;
    const nation = this.placingNation();
    const tile = this.tileAt(x, y, rect);
    if (doc === null || nation === null || tile === null) return;
    this.spawnProblem = !isOwnable(doc.terrain[tile]);
    if (this.spawnProblem) return;
    this.placingSpawn = false;
    if (nation.spawn !== tile) {
      this.applyEdit({ type: "set_map_nation", id: nation.id, spawn: tile });
    }
  }

  private setBrushRadius(radius: number): void {
    this.brushRadius = Math.max(0, Math.min(MAX_BRUSH_RADIUS, radius));
  }

  /** Outlines the tiles the brush would paint under the pointer. */
  private placeBrushPreview(canvas: HTMLCanvasElement): void {
    const el = this.brushPreview;
    const camera = this.camera;
    const hover = this.hover;
    if (el === null) return;
    if (hover === null || camera === null) {
      el.style.display = "none";
      return;
    }
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const world = camera.worldAt(hover.x, hover.y, w, h);
    // The centre tile's centre, on screen; the disc reaches radius + 0.5.
    const cx = (Math.floor(world.x) + 0.5 - camera.x) * camera.zoom + w / 2;
    const cy = (Math.floor(world.y) + 0.5 - camera.y) * camera.zoom + h / 2;
    // A stroke keeps the radius it started with. A unit, a spawn or a fill
    // takes a tile.
    const radius =
      this.stroke?.brush.radius ??
      (this.tool === "units" ||
      this.tool === "spawn" ||
      this.tool === "select" ||
      this.filling()
        ? 0
        : this.brushRadius);
    const size = (2 * radius + 1) * camera.zoom;
    el.style.display = "block";
    el.style.left = `${cx - size / 2}px`;
    el.style.top = `${cy - size / 2}px`;
    el.style.width = `${size}px`;
    el.style.height = `${size}px`;
  }

  /**
   * Outlines the selection, or the box being drawn, or where the selection
   * is being dragged to.
   */
  private placeSelection(canvas: HTMLCanvasElement): void {
    const el = this.selectionBox;
    const camera = this.camera;
    const doc = this.doc;
    if (el === null) return;
    const drag = this.selectDrag?.confirmed ? this.selectDrag : null;
    let box: TileRect | null = this.selection;
    if (drag !== null && doc !== null) {
      const { from, to } = drag;
      box = drag.move
        ? box && { ...box, x: box.x + to.x - from.x, y: box.y + to.y - from.y }
        : this.drawnBox(from, to, doc);
    }
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    // The circle's handle, unless it's being moved or a new one drawn.
    const knob = this.turnHandleEl;
    const handle = drag === null ? this.turnHandle(w, h) : null;
    if (knob !== null) {
      knob.style.display = handle === null ? "none" : "block";
      if (handle !== null) {
        knob.style.left = `${handle.x}px`;
        knob.style.top = `${handle.y}px`;
        const label = `${this.turnAngle()}°`;
        if (knob.textContent !== label) knob.textContent = label;
      }
    }
    if (box === null || camera === null || this.tool !== "select") {
      el.style.display = "none";
      return;
    }
    el.style.display = "block";
    el.style.left = `${(box.x - camera.x) * camera.zoom + w / 2}px`;
    el.style.top = `${(box.y - camera.y) * camera.zoom + h / 2}px`;
    el.style.width = `${box.width * camera.zoom}px`;
    el.style.height = `${box.height * camera.zoom}px`;
    el.style.borderRadius = this.selectShape === "rectangle" ? "" : "50%";
  }

  /**
   * Puts each spawn marker on its tile, when the camera has moved, the
   * document has changed or the markers have rendered since they were last
   * placed.
   */
  private placeSpawnMarkers(canvas: HTMLCanvasElement): void {
    const layer = this.spawnLayer;
    const camera = this.camera;
    const doc = this.doc;
    if (layer === null || camera === null || doc === null) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const revision = this.editor?.revision;
    // After Set spawn, the picked one's marker follows the pointer while
    // it's over the map.
    const placing = this.placingNation();
    const follow =
      placing !== null && this.hover !== null
        ? { id: placing.id, ...this.hover }
        : null;
    const followAt =
      follow === null ? "" : `${follow.id} ${follow.x} ${follow.y}`;
    const at = `${revision} ${camera.x} ${camera.y} ${camera.zoom} ${w} ${h} ${followAt}`;
    if (at === this.spawnsPlacedAt) return;
    this.spawnsPlacedAt = at;
    // A stroke can take a map nation's land before the markers render again.
    const spawns = new Map(doc.mapNations.map((n) => [n.id, n.spawn]));
    // At least a few pixels across, however far out the camera is.
    layer.style.setProperty("--spawn-size", `${Math.max(12, camera.zoom)}px`);
    for (const el of layer.children as HTMLCollectionOf<HTMLElement>) {
      const id = el.dataset.spawnMarker!;
      if (follow?.id === id) {
        el.hidden = !spawns.has(id);
        el.style.transform = `translate(${follow.x}px, ${follow.y}px)`;
        continue;
      }
      const tile = el.dataset.tile === "" ? null : Number(el.dataset.tile);
      el.hidden = tile === null || spawns.get(id) !== tile;
      if (tile === null) continue;
      const x = (tile % doc.width) + 0.5;
      const y = Math.floor(tile / doc.width) + 0.5;
      el.style.transform = `translate(${(x - camera.x) * camera.zoom + w / 2}px, ${(y - camera.y) * camera.zoom + h / 2}px)`;
    }
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.camera?.zoomAt(
      e.clientX - rect.left,
      e.clientY - rect.top,
      Math.pow(WHEEL_ZOOM, -e.deltaY),
      rect.width,
      rect.height,
    );
  }

  // ---- Render ----

  render() {
    return html`
      <!-- Below the game's modals (z-[9999] and up), like the replay viewer. -->
      <div class="fixed inset-0 z-[9000] bg-black text-white">
        <div id="scenario-editor-canvas" class="absolute inset-0"></div>
        <div
          class="absolute inset-0 touch-none cursor-crosshair"
          @pointerdown=${this.onPointerDown}
          @pointermove=${this.onPointerMove}
          @pointerup=${this.onPointerUp}
          @pointercancel=${this.onPointerCancel}
          @pointerleave=${() => (this.hover = null)}
          @wheel=${this.onWheel}
          @contextmenu=${(e: Event) => {
            // The right button pans, or moves the picked map nation.
            e.preventDefault();
          }}
        ></div>
        ${
          this.status === "ready"
            ? html`
                <!-- The frame loop places it (placeBrushPreview). -->
                <div
                  id="scenario-editor-brush"
                  class="pointer-events-none absolute hidden rounded-full border border-white/80 shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
                ></div>
                <!-- The frame loop places it (placeSelection). -->
                <div
                  id="scenario-editor-selection"
                  class="pointer-events-none absolute hidden border-2 border-dashed border-white/90 bg-white/10 shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
                ></div>
                <!-- A circle's turn handle, showing how far it has turned.
                     The frame loop places it (placeSelection). -->
                <div
                  id="scenario-editor-turn"
                  class="pointer-events-none absolute hidden -translate-x-1/2 -translate-y-1/2 rounded-full bg-white px-1.5 text-xs font-semibold text-zinc-900 shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
                ></div>
                ${this.tab === "terrain" ? this.renderSpawnMarkers() : nothing}
              `
            : nothing
        }
        <!-- Its offset puts the hover card below the bar. The Terrain tab
             hides the territory and units it describes. -->
        <player-info-overlay
          class=${this.tab === "terrain" ? "hidden" : ""}
          style="--game-health-offset: 3.5rem"
        ></player-info-overlay>
        ${this.status === "ready" ? this.renderBar() : nothing}
        ${this.status === "ready" ? this.renderTools() : nothing}
        ${
          this.status === "ready" && this.publishDialog
            ? this.renderPublishDialog()
            : nothing
        }
        ${
          this.status === "loading"
            ? this.renderPanel(
                html`<p>${translateText("scenario_editor.loading")}</p>`,
              )
            : nothing
        }
        ${
          this.status === "error"
            ? this.renderPanel(html`
                <p class="mb-4">${this.error}</p>
                <a class="underline" href=${homeHref()}>
                  ${translateText("scenario_editor.exit")}
                </a>
              `)
            : nothing
        }
      </div>
    `;
  }

  /**
   * A marker at each map nation's spawn, named, the picked one highlighted.
   * The frame loop places them (placeSpawnMarkers).
   */
  private renderSpawnMarkers() {
    const selected = this.selectedMapNation()?.id;
    return html`
      <div
        id="scenario-editor-spawns"
        class="pointer-events-none absolute inset-0 overflow-hidden"
      >
        ${this.currentSpawnMarkers(this.editor!).map((m) => {
          const picked = m.id === selected;
          const ring = picked ? "border-yellow-300" : "border-white";
          const fill = picked ? "bg-yellow-300/50" : "bg-white/40";
          return html`<div
            class="absolute top-0 left-0 ${picked ? "z-10" : ""}"
            data-spawn-marker=${m.id}
            data-tile=${m.tile ?? ""}
          >
            <div
              class="absolute size-[var(--spawn-size)] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-[0_0_0_1px_rgba(0,0,0,0.6)] ${ring} ${fill}"
            ></div>
            <span
              class="absolute top-[calc(var(--spawn-size)/2_+_2px)] -translate-x-1/2 whitespace-nowrap text-xs [text-shadow:0_0_3px_black] ${picked ? "font-semibold text-yellow-300" : "text-white"}"
              >${m.name}</span
            >
          </div>`;
        })}
      </div>
    `;
  }

  private renderPanel(content: unknown) {
    return html`
      <div class="absolute inset-0 flex items-center justify-center p-4">
        <div
          class="w-full max-w-lg max-h-full overflow-y-auto rounded-lg bg-zinc-900 p-6 shadow-xl"
        >
          ${content}
        </div>
      </div>
    `;
  }

  private sizeInputs() {
    const valid = isScenarioSize(this.width, this.height);
    return html`
      <label class="flex items-center gap-1">
        ${translateText("scenario_editor.width")}
        <input
          type="number"
          step="4"
          class="w-24 rounded bg-zinc-800 px-2 py-1 text-white"
          .value=${String(this.width)}
          @input=${(e: Event) =>
            (this.width = Number((e.target as HTMLInputElement).value))}
        />
      </label>
      <label class="flex items-center gap-1">
        ${translateText("scenario_editor.height")}
        <input
          type="number"
          step="4"
          class="w-24 rounded bg-zinc-800 px-2 py-1 text-white"
          .value=${String(this.height)}
          @input=${(e: Event) =>
            (this.height = Number((e.target as HTMLInputElement).value))}
        />
      </label>
      ${
        valid
          ? nothing
          : html`<p class="w-full text-sm text-red-400">
              ${translateText("scenario_editor.size_rule", {
                max: MAX_SIDE.toLocaleString(),
              })}
            </p>`
      }
    `;
  }

  /**
   * The scenario's name, and a pencil that turns it into a text field. A
   * published scenario keeps its name, so it has no pencil.
   */
  private renderName(name: string) {
    const typed = this.renaming;
    if (typed === null) {
      return html`<span class="flex items-center gap-1">
        <span class="font-semibold">${name}</span>
        ${
          this.published
            ? nothing
            : html`<button
                class="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-white disabled:opacity-50"
                title=${translateText("scenario_editor.rename")}
                aria-label=${translateText("scenario_editor.rename")}
                data-rename
                ?disabled=${this.status !== "ready" || this.starting}
                @click=${() => void this.startRename()}
              >
                <svg
                  class="h-4 w-4"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path
                    d="M13.6 2.6a2 2 0 0 1 2.8 0l1 1a2 2 0 0 1 0 2.8L7.3 16.5l-4.3 1 1-4.3L13.6 2.6Z"
                  />
                </svg>
              </button>`
        }
      </span>`;
    }
    const ok = isMapName(typed.trim());
    return html`<span class="flex flex-col">
      <input
        type="text"
        class="rounded border bg-zinc-800 px-2 py-1 font-semibold text-white ${
          ok ? "border-zinc-600" : "border-red-500"
        }"
        maxlength="29"
        aria-label=${translateText("scenario_editor.name")}
        aria-invalid=${!ok}
        aria-describedby=${ok ? nothing : "scenario-editor-name-invalid"}
        data-rename-input
        .value=${typed}
        @input=${(e: Event) =>
          (this.renaming = (e.target as HTMLInputElement).value)}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Enter") this.finishRename("enter");
          else if (e.key === "Escape") this.finishRename("cancel");
        }}
        @blur=${() => this.finishRename("blur")}
      />
      ${
        ok
          ? nothing
          : html`<span
              id="scenario-editor-name-invalid"
              class="text-sm text-red-400"
              data-name-invalid
            >
              ${translateText("scenario_editor.name_invalid")}
            </span>`
      }
    </span>`;
  }

  private async startRename(): Promise<void> {
    if (this.doc === null || this.published) return;
    this.renaming = this.doc.meta.name;
    await this.updateComplete;
    const input = this.querySelector<HTMLInputElement>("[data-rename-input]");
    input?.focus();
    input?.select();
  }

  /**
   * Renames the scenario to the name typed, as an undo step, if it's one a
   * map can have, so the draft can still publish as one. Enter on one that
   * isn't leaves the field open to fix it; leaving the field drops it.
   */
  private finishRename(how: "enter" | "blur" | "cancel"): void {
    const name = this.renaming?.trim();
    if (name === undefined) return;
    const ok = isMapName(name);
    if (how === "enter" && !ok) return;
    this.renaming = null;
    if (how === "cancel" || !ok || this.published) return;
    if (name === this.doc?.meta.name) return;
    this.applyEdit({ type: "set_name", name });
  }

  private renderBar() {
    const doc = this.doc!;
    const button =
      "rounded bg-zinc-700 px-3 py-1 hover:bg-zinc-600 disabled:opacity-50";
    const tab = (t: EditorTab, label: string, hint: string) =>
      html`<button
        class="flex-1 border-b-4 border-transparent px-4 text-base font-semibold text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 aria-selected:border-blue-500 aria-selected:bg-zinc-800 aria-selected:text-white"
        role="tab"
        aria-selected=${this.tab === t}
        title=${translateText(hint)}
        data-tab=${t}
        @click=${() => this.setTab(t)}
      >
        ${translateText(label)}
      </button>`;
    return html`
      <div
        class="absolute top-0 left-0 right-0 flex min-h-12 flex-wrap items-center gap-3 bg-zinc-900/90 px-4"
      >
        ${this.renderName(doc.meta.name)}
        <div class="flex max-w-xl flex-1 self-stretch" role="tablist">
          ${tab(
            "terrain",
            "scenario_editor.tab_terrain",
            "scenario_editor.tab_terrain_hint",
          )}
          ${tab(
            "scenario",
            "scenario_editor.tab_scenario",
            "scenario_editor.tab_scenario_hint",
          )}
        </div>
        ${this.renderSaveState()}
        <button
          class=${button}
          aria-expanded=${this.settingsOpen}
          @click=${() => this.toggleSettings()}
        >
          ${translateText(
            this.tab === "terrain"
              ? "scenario_editor.map_size"
              : "scenario_editor.settings",
          )}
        </button>
        <button
          class=${button}
          aria-expanded=${this.playMenu}
          ?disabled=${this.starting}
          @click=${() => this.onPlay()}
        >
          ${translateText(
            this.starting && !this.publishing
              ? "scenario_editor.starting"
              : "scenario_editor.play",
          )}
        </button>
        ${
          this.publishedVersion !== null
            ? html`<span class="text-sm text-green-400">
                ${translateText(
                  this.publishedToWorkshop
                    ? "scenario_editor.published_workshop"
                    : "scenario_editor.published",
                  { version: this.publishedVersion },
                )}
              </span>`
            : nothing
        }
        <button
          class=${button}
          aria-haspopup="dialog"
          ?disabled=${this.starting}
          @click=${() => this.openPublishDialog()}
        >
          ${translateText(
            this.publishing
              ? "scenario_editor.publishing"
              : "scenario_editor.publish",
          )}
        </button>
        <a class=${button} href=${homeHref()}>
          ${translateText("scenario_editor.exit")}
        </a>
      </div>
      ${this.playMenu ? this.renderPlayMenu() : nothing}
      ${
        !this.settingsOpen
          ? nothing
          : this.tab === "terrain"
            ? this.renderMapSize()
            : this.renderSettings()
      }
    `;
  }

  /** Whether the draft is saved, and why not if a save failed. */
  private renderSaveState() {
    const saver = this.saver;
    if (saver === null) return nothing;
    const error = saver.error;
    if (error !== null) {
      return html`
        <span class="ml-auto text-sm text-red-400">
          ${translateText("scenario_editor.save_failed", {
            error: apiErrorText(error),
          })}
        </span>
        <button
          class="rounded bg-zinc-700 px-3 py-1 hover:bg-zinc-600"
          @click=${() => void saver.flush()}
        >
          ${translateText("scenario_editor.retry")}
        </button>
      `;
    }
    return html`<span class="ml-auto text-sm text-zinc-400">
      ${translateText(
        saver.pending() ? "scenario_editor.saving" : "scenario_editor.saved",
      )}
    </span>`;
  }

  private openPublishDialog(): void {
    this.endStroke();
    this.endTurn();
    this.playMenu = false;
    this.settingsOpen = false;
    this.publishDialog = true;
  }

  /** What to publish the next version as, and whether to the Workshop too. */
  private renderPublishDialog() {
    const button =
      "rounded bg-zinc-700 px-3 py-1 hover:bg-zinc-600 disabled:opacity-50";
    const kind = (
      checked: boolean,
      set: (checked: boolean) => void,
      label: string,
      hint: string,
    ) => html`
      <label class="flex items-start gap-2">
        <input
          type="checkbox"
          class="mt-1"
          .checked=${live(checked)}
          @change=${(e: Event) => set((e.target as HTMLInputElement).checked)}
        />
        <span>
          <span class="font-semibold">${translateText(label)}</span>
          <span class="block text-zinc-400">${translateText(hint)}</span>
        </span>
      </label>
    `;
    return html`
      <div
        class="absolute inset-0 z-10 flex items-center justify-center bg-black/60"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.publishDialog = false;
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="scenario-editor-publish-title"
          class="flex w-96 max-w-[calc(100%-2rem)] flex-col gap-3 rounded-lg bg-zinc-900 p-4 text-sm"
        >
          <h2
            id="scenario-editor-publish-title"
            class="text-base font-semibold"
          >
            ${translateText("scenario_editor.publish_as")}
          </h2>
          ${kind(
            this.publishScenario,
            (c) => (this.publishScenario = c),
            "scenario_editor.publish_scenario",
            "scenario_editor.publish_scenario_hint",
          )}
          ${kind(
            this.publishMap,
            (c) => (this.publishMap = c),
            "scenario_editor.publish_map",
            "scenario_editor.publish_map_hint",
          )}
          ${
            desktopWorkshop() !== null
              ? html`<label class="flex items-center gap-2">
                  <input
                    type="checkbox"
                    .checked=${live(this.alsoWorkshop)}
                    @change=${(e: Event) =>
                      (this.alsoWorkshop = (
                        e.target as HTMLInputElement
                      ).checked)}
                  />
                  ${translateText("scenario_editor.publish_workshop")}
                </label>`
              : nothing
          }
          <div class="flex justify-end gap-2">
            <button
              class=${button}
              @click=${() => (this.publishDialog = false)}
            >
              ${translateText("common.cancel")}
            </button>
            <button
              class="rounded bg-blue-600 px-3 py-1 hover:bg-blue-500 disabled:opacity-50"
              ?disabled=${
                this.starting || (!this.publishScenario && !this.publishMap)
              }
              @click=${() => void this.publish()}
            >
              ${translateText("scenario_editor.publish")}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  /** The playable nations to test play as, or why there are none. */
  private renderPlayMenu() {
    const playable = this.doc!.nations.filter((n) => n.playable);
    const button =
      "rounded bg-zinc-700 px-2 py-1 hover:bg-zinc-600 disabled:opacity-50";
    return html`
      <div
        class="absolute top-14 left-1/2 flex max-h-[calc(100%-4.5rem)] w-64 -translate-x-1/2 flex-col gap-2 overflow-y-auto rounded-lg bg-zinc-900/90 p-3 text-sm"
      >
        ${
          playable.length === 0
            ? html`<p>${translateText("scenario_editor.play_no_playable")}</p>`
            : html`
                <h2 class="font-semibold">
                  ${translateText("scenario_editor.play_as")}
                </h2>
                <ul class="flex flex-col gap-1">
                  ${playable.map(
                    (n) =>
                      html`<li>
                        <button
                          class="${button} w-full truncate text-left"
                          @click=${() => this.playScenario(n.id)}
                        >
                          ${n.name}
                        </button>
                      </li>`,
                  )}
                </ul>
              `
        }
        <button class=${button} @click=${() => (this.playMenu = false)}>
          ${translateText("common.cancel")}
        </button>
      </div>
    `;
  }

  /** The game settings, the lobby's options less what a scenario fixes. */
  private renderSettings() {
    const config = this.doc!.config;
    const input = "rounded bg-zinc-800 px-2 py-1 text-white";
    const target = (e: Event) => e.target as HTMLInputElement;
    const check = (
      key:
        | "instantBuild"
        | "infiniteGold"
        | "infiniteTroops"
        | "donateGold"
        | "donateTroops",
      label: string,
    ) =>
      html`<label class="flex items-center gap-2">
        <input
          type="checkbox"
          .checked=${live(config[key])}
          @change=${(e: Event) => this.setSetting(key, target(e).checked)}
        />
        ${translateText(label)}
      </label>`;
    const disabled = config.disabledUnits ?? [];
    const doomsday = config.doomsdayClock?.enabled === true;
    const overtime = config.overtime?.enabled === true;
    return html`
      <!-- Inert while a test play starts, as the tools panel is. Above
           the tools panel, which it overlaps on a narrow screen. -->
      <div
        class="absolute top-14 left-1/2 z-10 flex max-h-[calc(100%-4.5rem)] w-72 -translate-x-1/2 flex-col gap-2 overflow-y-auto rounded-lg bg-zinc-900/90 p-3 text-sm ${this.starting ? "opacity-50" : ""}"
        ?inert=${this.starting}
      >
        <div class="flex items-center justify-between">
          <h2 class="font-semibold">
            ${translateText("scenario_editor.settings")}
          </h2>
          <button
            class="text-lg leading-none text-zinc-400 hover:text-white"
            aria-label=${translateText("common.close")}
            @click=${() => this.toggleSettings()}
          >
            &times;
          </button>
        </div>
        ${
          this.settingsRemoved === null
            ? nothing
            : html`<p class="text-amber-300" role="status">
                ${translateText(
                  "scenario_editor.settings_removed",
                  this.settingsRemoved,
                )}
              </p>`
        }
        <label class="flex flex-col gap-1">
          ${translateText("difficulty.difficulty")}
          <select
            class=${input}
            @change=${(e: Event) =>
              this.setSetting(
                "difficulty",
                (e.target as HTMLSelectElement).value as Difficulty,
              )}
          >
            ${Object.values(Difficulty).map(
              (d) =>
                html`<option value=${d} .selected=${d === config.difficulty}>
                  ${translateText(`difficulty.${d.toLowerCase()}`)}
                </option>`,
            )}
          </select>
        </label>
        <label
          class="flex flex-col gap-1"
          title=${translateText("scenario_editor.teams_hint")}
        >
          ${translateText("scenario_editor.teams")}
          <select
            class=${input}
            @change=${(e: Event) => {
              const n = Number((e.target as HTMLSelectElement).value);
              this.setSetting("playerTeams", n === 0 ? undefined : n);
            }}
          >
            <option value="0" .selected=${config.playerTeams === undefined}>
              ${translateText("game_mode.ffa")}
            </option>
            ${SCENARIO_TEAMS.slice(1).map(
              (_, i) =>
                html`<option
                  value=${i + 2}
                  .selected=${config.playerTeams === i + 2}
                >
                  ${translateText("mode_selector.teams_count", {
                    teamCount: i + 2,
                  })}
                </option>`,
            )}
          </select>
        </label>
        ${check("instantBuild", "game_settings.instant_build")}
        ${check("infiniteGold", "game_settings.infinite_gold")}
        ${check("infiniteTroops", "game_settings.infinite_troops")}
        ${check("donateGold", "host_modal.donate_gold")}
        ${check("donateTroops", "host_modal.donate_troops")}
        <label class="flex items-center gap-2">
          <input
            type="checkbox"
            .checked=${live(config.waterNukes === true)}
            @change=${(e: Event) =>
              this.setSetting("waterNukes", target(e).checked || undefined)}
          />
          ${translateText("game_settings.water_nukes")}
        </label>
        <div class="flex items-center gap-2">
          <label class="flex flex-1 items-center gap-2">
            <input
              type="checkbox"
              .checked=${live(doomsday)}
              @change=${(e: Event) =>
                this.setSetting(
                  "doomsdayClock",
                  target(e).checked
                    ? { enabled: true, speed: "normal" }
                    : undefined,
                )}
            />
            ${translateText("game_settings.doomsday_clock")}
          </label>
          ${
            doomsday
              ? html`<select
                  class=${input}
                  @change=${(e: Event) =>
                    this.setSetting("doomsdayClock", {
                      enabled: true,
                      speed: (e.target as HTMLSelectElement)
                        .value as DoomsdayClockSpeed,
                    })}
                >
                  ${DOOMSDAY_CLOCK_SPEEDS.map(
                    (speed) =>
                      html`<option
                        value=${speed}
                        .selected=${
                          speed === (config.doomsdayClock?.speed ?? "normal")
                        }
                      >
                        ${translateText(`doomsday_clock_speed.${speed}`)}
                      </option>`,
                  )}
                </select>`
              : nothing
          }
        </div>
        ${this.numberSetting(
          "game_settings.max_timer",
          config.maxTimerValue ?? undefined,
          { min: 1, max: 120, step: "1", start: 30 },
          (v) => this.setSetting("maxTimerValue", v),
        )}
        ${this.numberSetting(
          "game_settings.gold_multiplier",
          config.goldMultiplier ?? undefined,
          { min: 0.1, max: 1000, step: "any", start: 2 },
          (v) => this.setSetting("goldMultiplier", v),
        )}
        ${this.numberSetting(
          "game_settings.custom_alliances",
          config.customAllianceDuration ?? undefined,
          { min: 0, max: 15, step: "1", start: DEFAULT_ALLIANCE_MINUTES },
          (v) => this.setSetting("customAllianceDuration", v),
        )}
        ${
          config.customAllianceDuration === 0
            ? html`<p class="text-zinc-400">
                ${translateText("public_game_modifier.disable_alliances")}
              </p>`
            : nothing
        }
        ${this.numberSetting(
          "game_settings.overtime",
          overtime ? config.overtime?.startMinutes : undefined,
          { min: 1, max: 120, step: "1", start: 30 },
          (v) =>
            this.setSetting(
              "overtime",
              v === undefined ? undefined : { enabled: true, startMinutes: v },
            ),
          // Enabled with no start minute set: the game's default.
          overtime,
        )}
        <div class="flex flex-col gap-1 border-t border-zinc-700 pt-2">
          ${translateText("game_settings.disable_units")}
          ${DISABLEABLE_UNITS.map(
            ([type, label]) =>
              html`<label class="flex items-center gap-2">
                <input
                  type="checkbox"
                  .checked=${live(disabled.includes(type))}
                  @change=${(e: Event) => {
                    const units = disabled.filter((u) => u !== type);
                    if (target(e).checked) units.push(type);
                    this.setSetting(
                      "disabledUnits",
                      units.length > 0 ? units : undefined,
                    );
                  }}
                />
                ${translateText(label)}
              </label>`,
          )}
        </div>
      </div>
    `;
  }

  /**
   * A setting that is either the game's default or a number: a checkbox
   * that sets it, to `start`, or clears it, and the number beside it.
   */
  private numberSetting(
    label: string,
    value: number | undefined,
    range: { min: number; max: number; step: string; start: number },
    set: (value: number | undefined) => void,
    on = value !== undefined,
  ) {
    return html`
      <div class="flex items-center gap-2">
        <label class="flex flex-1 items-center gap-2">
          <input
            type="checkbox"
            .checked=${live(on)}
            @change=${(e: Event) =>
              set(
                (e.target as HTMLInputElement).checked
                  ? range.start
                  : undefined,
              )}
          />
          ${translateText(label)}
        </label>
        <input
          type="number"
          min=${range.min}
          max=${range.max}
          step=${range.step}
          class="w-20 rounded bg-zinc-800 px-2 py-1 text-white disabled:opacity-50"
          aria-label=${translateText(label)}
          ?disabled=${!on}
          .value=${live(on ? String(value ?? range.start) : "")}
          @change=${(e: Event) =>
            set((e.target as HTMLInputElement).valueAsNumber)}
        />
      </div>
    `;
  }

  /**
   * The tab's tools as a column of icons, top left, with undo and redo
   * below them, and the picked tool's options beside the column. Each tab's
   * Nations tool lists its nations.
   */
  private renderTools() {
    const editor = this.editor!;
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
        aria-pressed=${t === this.tool}
        title=${translateText("scenario_editor.tool_key", {
          tool: name,
          key: TOOL_KEYS[t].toUpperCase(),
        })}
        @click=${() => this.pickTool(t)}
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
        @click=${() => this.undoOrRedo(redo)}
      >
        ${redo ? REDO_ICON : UNDO_ICON}<span class="sr-only">${name}</span>
      </button>`;
    };
    return html`
      <!-- Inert while a test play starts, whose export reads the document:
           applyEdit ignores edits then, and an input mustn't show one. -->
      <div
        class="absolute top-14 left-2 flex items-start gap-2 text-sm ${this.starting ? "opacity-50" : ""}"
        ?inert=${this.starting}
      >
        <div class="flex flex-col gap-1 rounded-lg bg-zinc-900/90 p-1">
          ${TAB_TOOLS[this.tab].map(tool)}
          <div class="mx-1 my-0.5 border-t border-zinc-700"></div>
          ${history(false)} ${history(true)}
        </div>
        ${
          this.toolOptionsOpen
            ? html`<div
                class="flex max-h-[calc(100dvh-4.5rem)] w-64 flex-col gap-2 overflow-y-auto rounded-lg bg-zinc-900/90 p-3"
              >
                <h2 class="font-semibold">
                  ${translateText(TOOL_NAMES[this.tool])}
                </h2>
                ${this.renderToolOptions(choice)}
              </div>`
            : nothing
        }
      </div>
    `;
  }

  /** The picked tool's options. */
  private renderToolOptions(
    choice: <T>(
      value: T,
      current: T,
      label: string,
      pick: () => void,
    ) => unknown,
  ) {
    const kind = (k: TerrainKind, label: string) =>
      choice(k, this.terrainKind, label, () => (this.terrainKind = k));
    // Brush or fill, then the brush's radius or what a fill takes.
    const mode = (fillHint: string) => html`
      <div class="flex gap-1">
        ${choice(false, this.fill, "scenario_editor.paint_brush", () => (this.fill = false))}
        ${choice(true, this.fill, "scenario_editor.paint_fill", () => (this.fill = true))}
      </div>
      ${
        this.fill
          ? html`<p class="text-zinc-300">${translateText(fillHint)}</p>`
          : this.renderBrushSize()
      }
    `;
    switch (this.tool) {
      case "terrain":
        return html`
          ${mode("scenario_editor.fill_hint_terrain")}
          <div class="flex gap-1">
            ${kind("water", "scenario_editor.water")}
            ${kind("land", "scenario_editor.land")}
            ${kind("impassable", "scenario_editor.impassable")}
          </div>
          ${
            this.terrainKind === "land"
              ? html`<label class="flex flex-col gap-1">
                  ${translateText("scenario_editor.elevation", {
                    value: this.elevation,
                  })}
                  <input
                    type="range"
                    min="0"
                    max=${MAX_ELEVATION}
                    .value=${String(this.elevation)}
                    @input=${(e: Event) =>
                      (this.elevation = Number(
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
            ${choice("rectangle", this.selectShape, "scenario_editor.select_rectangle", () => (this.selectShape = "rectangle"))}
            ${choice("oval", this.selectShape, "scenario_editor.select_oval", () => (this.selectShape = "oval"))}
            ${choice("circle", this.selectShape, "scenario_editor.select_circle", () => this.pickCircle())}
          </div>
          <div class="flex gap-1">
            ${choice(true, this.selectMove, "scenario_editor.select_move", () => (this.selectMove = true))}
            ${choice(false, this.selectMove, "scenario_editor.select_copy", () => (this.selectMove = false))}
          </div>
          <p class="text-zinc-300">
            ${translateText(this.selectMove ? "scenario_editor.select_hint_move" : "scenario_editor.select_hint")}
          </p>
          ${
            this.selectShape === "circle"
              ? html`<p class="text-zinc-300">
                  ${translateText("scenario_editor.select_hint_turn")}
                </p>`
              : nothing
          }
        `;
      case "spawn":
        return this.renderMapNations();
      case "territory":
        return html`${mode("scenario_editor.fill_hint_territory")}
        ${this.renderNations()}`;
      case "units":
        return this.renderUnitTool();
    }
  }

  private renderBrushSize() {
    return html`
      <label
        class="flex flex-col gap-1"
        title=${translateText("scenario_editor.brush_size_keys")}
      >
        ${translateText("scenario_editor.brush_size", {
          value: this.brushRadius,
        })}
        <input
          type="range"
          min="0"
          max=${MAX_BRUSH_RADIUS}
          .value=${String(this.brushRadius)}
          @input=${(e: Event) =>
            this.setBrushRadius(Number((e.target as HTMLInputElement).value))}
        />
      </label>
    `;
  }

  /**
   * The Terrain tab's settings: the map's width and height, which a resize
   * rebuilds the engine for.
   */
  private renderMapSize() {
    const doc = this.doc!;
    return html`
      <!-- Inert while a test play starts, as the tools are. -->
      <div
        class="absolute top-14 left-1/2 z-10 flex w-72 -translate-x-1/2 flex-col gap-2 rounded-lg bg-zinc-900/90 p-3 text-sm ${this.starting ? "opacity-50" : ""}"
        ?inert=${this.starting}
      >
        <div class="flex items-center justify-between">
          <h2 class="font-semibold">
            ${translateText("scenario_editor.map_size")}
          </h2>
          <button
            class="text-lg leading-none text-zinc-400 hover:text-white"
            aria-label=${translateText("common.close")}
            @click=${() => this.toggleSettings()}
          >
            &times;
          </button>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          ${this.sizeInputs()}
          <button
            class="rounded bg-zinc-700 px-2 py-1 hover:bg-zinc-600 disabled:opacity-50"
            ?disabled=${
              !isScenarioSize(this.width, this.height) ||
              (this.width === doc.width && this.height === doc.height)
            }
            @click=${() => void this.resize()}
          >
            ${translateText("scenario_editor.resize")}
          </button>
        </div>
      </div>
    `;
  }

  /** The unit types the document's settings allow. */
  private unitTypes(doc: ScenarioDocument): UnitPick[] {
    const disabled = doc.config.disabledUnits ?? [];
    const types: UnitPick[] = [...Structures.types, UnitType.Warship];
    return types.filter((t) => !disabled.includes(t));
  }

  /** The picked type, or the first allowed one if the picked one is not. */
  private placedType(doc: ScenarioDocument): UnitPick {
    const types = this.unitTypes(doc);
    return types.includes(this.unitType)
      ? this.unitType
      : (types[0] ?? this.unitType);
  }

  /**
   * The units tool's type, a structure's level or the nation a warship is
   * placed for, and why a click placed nothing.
   */
  private renderUnitTool() {
    const doc = this.doc!;
    const types = this.unitTypes(doc);
    const picked = this.placedType(doc);
    const warship = picked === UnitType.Warship;
    const levels = !warship && picked !== UnitType.DefensePost;
    const nation = this.selectedNation();
    return html`
      <label class="flex flex-col gap-1">
        ${translateText("scenario_editor.unit_type")}
        <select
          class="rounded bg-zinc-800 px-2 py-1 text-white"
          @change=${(e: Event) => {
            this.unitType = (e.target as HTMLSelectElement).value as UnitPick;
            this.unitProblem = null;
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
                  this.nationId = (e.target as HTMLSelectElement).value || null;
                  this.unitProblem = null;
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
          : html`<label
              class="flex flex-col gap-1 ${levels ? "" : "opacity-50"}"
            >
              ${translateText("scenario_editor.structure_level")}
              <input
                type="number"
                min="1"
                max=${MAX_STRUCTURE_LEVEL}
                step="1"
                class="rounded bg-zinc-800 px-2 py-1 text-white"
                ?disabled=${!levels}
                .value=${live(String(levels ? this.structureLevel : 1))}
                @change=${(e: Event) => {
                  const level = (e.target as HTMLInputElement).valueAsNumber;
                  if (Number.isInteger(level)) {
                    this.structureLevel = Math.max(
                      1,
                      Math.min(MAX_STRUCTURE_LEVEL, level),
                    );
                  }
                  this.requestUpdate();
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
        this.unitProblem === null
          ? nothing
          : html`<p class="text-red-400">
              ${translateText(UNIT_PROBLEMS[this.unitProblem], {
                max: MAX_WARSHIPS,
              })}
            </p>`
      }
    `;
  }

  /**
   * The scenario's nations, the Scenario tab's Nations tool. Picking one
   * makes it what the territory brush paints, or nobody to erase, and whose
   * warships the units tool places. The picked one's fields are edited
   * below the list.
   */
  private renderNations() {
    const doc = this.doc!;
    const selected = this.selectedNation();
    const button =
      "rounded px-2 py-1 disabled:opacity-50 aria-pressed:bg-blue-600 bg-zinc-700 hover:bg-zinc-600 aria-pressed:hover:bg-blue-500";
    const pick = (id: string | null, label: string) =>
      html`<li>
        <button
          class="${button} w-full truncate text-left"
          aria-pressed=${(selected?.id ?? null) === id}
          @click=${() => {
            this.nationId = id;
            this.spawnProblem = false;
          }}
        >
          ${label}
        </button>
      </li>`;
    return html`
      <div
        class="flex items-center justify-between gap-2 border-t border-zinc-700 pt-2"
      >
        <h2 class="font-semibold">
          ${translateText("scenario_editor.nations", {
            count: doc.nations.length,
            max: MAX_NATIONS,
          })}
        </h2>
        <button
          class=${button}
          ?disabled=${doc.nations.length >= MAX_NATIONS}
          @click=${() => this.addNation()}
        >
          ${translateText("scenario_editor.add_nation")}
        </button>
      </div>
      <ul class="flex max-h-60 shrink-0 flex-col gap-1 overflow-y-auto">
        ${
          // Nobody is the territory brush's eraser.
          pick(null, translateText("scenario_editor.nobody"))
        }
        ${doc.nations.map((n) => pick(n.id, n.name))}
      </ul>
      ${selected === null ? nothing : this.renderNation(selected)}
    `;
  }

  /**
   * The map's nations, the Terrain tab's Nations tool, which adds them and
   * places their spawns. Picking one, in the list or by its marker, edits it
   * below the list.
   */
  private renderMapNations() {
    const doc = this.doc!;
    const selected = this.selectedMapNation();
    const button =
      "rounded px-2 py-1 disabled:opacity-50 aria-pressed:bg-blue-600 bg-zinc-700 hover:bg-zinc-600 aria-pressed:hover:bg-blue-500";
    return html`
      <p class="text-zinc-400">
        ${translateText("scenario_editor.spawn_add_hint")}
      </p>
      ${
        this.spawnProblem
          ? html`<p class="text-red-400">
              ${translateText("scenario_editor.spawn_land")}
            </p>`
          : nothing
      }
      <div
        class="flex items-center justify-between gap-2 border-t border-zinc-700 pt-2"
      >
        <h2 class="font-semibold">
          ${translateText("scenario_editor.nations", {
            count: doc.mapNations.length,
            max: MAX_NATIONS,
          })}
        </h2>
        <button
          class=${button}
          ?disabled=${doc.mapNations.length >= MAX_NATIONS}
          @click=${() => this.addMapNation()}
        >
          ${translateText("scenario_editor.add_nation")}
        </button>
      </div>
      ${
        doc.mapNations.length === 0
          ? html`<p class="text-zinc-400">
              ${translateText("scenario_editor.map_nations_empty")}
            </p>`
          : html`<ul
              class="flex max-h-60 shrink-0 flex-col gap-1 overflow-y-auto"
            >
              ${doc.mapNations.map(
                (n) =>
                  html`<li>
                    <button
                      class="${button} w-full truncate text-left"
                      aria-pressed=${selected?.id === n.id}
                      @click=${() => this.pickMapNation(n.id)}
                    >
                      ${n.name}
                    </button>
                  </li>`,
              )}
            </ul>`
      }
      ${selected === null ? nothing : this.renderMapNation(selected)}
    `;
  }

  private renderMapNation(n: MapNation) {
    const doc = this.doc!;
    return html`
      <div class="flex flex-col gap-2 border-t border-zinc-700 pt-2">
        ${this.renderNameAndFlag(n, (fields) => this.setMapNation(n, fields))}
        ${
          n.spawn === null
            ? html`<p class="text-amber-300">
                ${translateText("scenario_editor.spawn_none")}
              </p>`
            : html`<p>
                ${translateText("scenario_editor.spawn_at", {
                  x: n.spawn % doc.width,
                  y: Math.floor(n.spawn / doc.width),
                })}
              </p>`
        }
        <button
          class="rounded bg-zinc-700 px-2 py-1 hover:bg-zinc-600 aria-pressed:bg-blue-600 aria-pressed:hover:bg-blue-500"
          aria-pressed=${this.placingSpawn}
          @click=${() => {
            this.placingSpawn = !this.placingSpawn;
            this.spawnProblem = false;
          }}
        >
          ${translateText("scenario_editor.spawn_set")}
        </button>
        ${
          this.placingSpawn
            ? html`<p class="text-zinc-400">
                ${translateText("scenario_editor.spawn_set_hint")}
              </p>`
            : nothing
        }
        <button
          class="rounded bg-red-700 px-2 py-1 hover:bg-red-600"
          @click=${() => this.applyEdit({ type: "remove_map_nation", id: n.id })}
        >
          ${translateText("scenario_editor.remove_nation")}
        </button>
      </div>
    `;
  }

  /** A nation's name and flag inputs, which `set` changes. */
  private renderNameAndFlag(
    n: { name: string; flag: string | null },
    set: (fields: MapNationFields) => void,
  ) {
    const input = "rounded bg-zinc-800 px-2 py-1 text-white";
    const flags =
      n.flag === null || FLAGS.some((c) => c.code === n.flag)
        ? FLAGS
        : [{ code: n.flag, name: n.flag }, ...FLAGS];
    return html`
      <label class="flex flex-col gap-1">
        ${translateText("scenario_editor.name")}
        <input
          class=${input}
          maxlength="64"
          .value=${live(n.name)}
          @change=${(e: Event) =>
            set({ name: (e.target as HTMLInputElement).value.trim() })}
        />
      </label>
      <label class="flex flex-col gap-1">
        ${translateText("scenario_editor.flag")}
        <select
          class=${input}
          @change=${(e: Event) =>
            set({ flag: (e.target as HTMLSelectElement).value || null })}
        >
          <option value="" .selected=${n.flag === null}>
            ${translateText("scenario_editor.no_flag")}
          </option>
          ${flags.map(
            (c) =>
              html`<option value=${c.code} .selected=${c.code === n.flag}>
                ${c.name}
              </option>`,
          )}
        </select>
      </label>
    `;
  }

  private renderNation(n: ScenarioNation) {
    return html`
      <div class="flex flex-col gap-2 border-t border-zinc-700 pt-2">
        ${this.renderNameAndFlag(n, (fields) => this.setNation(n, fields))}
        ${this.renderScenarioFields(n)} ${this.renderAllies(n)}
        <button
          class="rounded bg-red-700 px-2 py-1 hover:bg-red-600"
          @click=${() => this.applyEdit({ type: "remove_nation", id: n.id })}
        >
          ${translateText("scenario_editor.remove_nation")}
        </button>
      </div>
    `;
  }

  /** The nation's team, troops, gold and whether a player may take it. */
  private renderScenarioFields(n: ScenarioNation) {
    const input = "rounded bg-zinc-800 px-2 py-1 text-white";
    const target = (e: Event) => e.target as HTMLInputElement;
    const teams = scenarioTeams(this.doc!.config);
    return html`
      ${
        teams.length === 0
          ? nothing
          : html`<label class="flex flex-col gap-1">
              ${translateText("scenario_editor.team")}
              <select
                class=${input}
                @change=${(e: Event) =>
                  this.setNation(n, {
                    team: (e.target as HTMLSelectElement).value as ScenarioTeam,
                  })}
              >
                ${teams.map(
                  (team) =>
                    html`<option value=${team} .selected=${team === n.team}>
                      ${getTranslatedPlayerTeamLabel(team)}
                    </option>`,
                )}
              </select>
            </label>`
      }
      <label class="flex flex-col gap-1">
        ${translateText("scenario_editor.troops")}
        <input
          type="number"
          min="0"
          step="1"
          class=${input}
          .value=${live(String(n.troops))}
          @change=${(e: Event) =>
            this.setNation(n, { troops: target(e).valueAsNumber })}
        />
      </label>
      <label class="flex flex-col gap-1">
        ${translateText("scenario_editor.gold")}
        <input
          type="number"
          min="0"
          step="1"
          class=${input}
          .value=${live(String(n.gold))}
          @change=${(e: Event) =>
            this.setNation(n, { gold: target(e).valueAsNumber })}
        />
      </label>
      <label
        class="flex items-center gap-2"
        title=${translateText("scenario_editor.playable_hint")}
      >
        <input
          type="checkbox"
          .checked=${live(n.playable)}
          @change=${(e: Event) =>
            this.setNation(n, { playable: target(e).checked })}
        />
        ${translateText("scenario_editor.playable")}
      </label>
    `;
  }

  /**
   * The nations `n` is allied with from the start, as one checkbox each.
   * Its teammates aren't: they fight together without an alliance.
   */
  private renderAllies(n: ScenarioNation) {
    const doc = this.doc!;
    const others = doc.nations.filter(
      (other) =>
        other.id !== n.id && (n.team === null || other.team !== n.team),
    );
    if (others.length === 0 || !alliancesAllowed(doc.config)) return nothing;
    return html`
      <div
        class="flex flex-col gap-1"
        title=${translateText("scenario_editor.allies_hint")}
      >
        ${translateText("scenario_editor.allies")}
        <ul class="flex max-h-40 flex-col gap-1 overflow-y-auto">
          ${others.map((other) => {
            const allied = allianceIndex(doc, n.id, other.id) !== -1;
            return html`<li>
              <label class="flex items-center gap-2">
                <input
                  type="checkbox"
                  .checked=${live(allied)}
                  @change=${() =>
                    this.applyEdit({
                      type: allied ? "remove_alliance" : "add_alliance",
                      nations: [n.id, other.id],
                    })}
                />
                <span class="truncate">${other.name}</span>
              </label>
            </li>`;
          })}
        </ul>
      </div>
    `;
  }
}

/** The bearing of (dx, dy) in degrees, clockwise from up. */
function bearing(dx: number, dy: number): number {
  return (Math.atan2(dx, -dy) * 180) / Math.PI;
}
