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
 * The two nation lists are apart: neither changes the other. One panel, on
 * the right, holds the tab's tools. The parts are in editor/.
 */

import "../hud/layers/PlayerInfoOverlay";
import { SetNationCommandSchema } from "@openfront/engine-api/EditorCommands";
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { EventBus } from "@openfront/shared/EventBus";
import { LitElement, html, nothing } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { all, on, whileConnected } from "../Lifecycle";
import { CameraGestures, ReplayCamera } from "../replay/ReplayCamera";
import { homeHref, translateText } from "../Utils";
import { DocumentEditor, type Edit } from "./DocumentEditor";
import {
  removeDraftThumbnail,
  saveDraftWithThumbnail,
} from "./DraftThumbnails";
import {
  endStroke,
  onPointerCancel,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onWheel,
} from "./editor/EditorPointer";
import { playMap, playScenario, publish } from "./editor/EditorPublish";
import {
  type Session,
  endSession,
  showScenarioPasses,
  startSession,
} from "./editor/EditorSession";
import {
  type EditorTab,
  MAX_BRUSH_RADIUS,
  type MapNationFields,
  type NationFields,
  type SettingsRemoved,
  TAB_TOOLS,
  type TerrainRemoved,
  TOOL_KEYS,
  type Tool,
  toolOnTab,
} from "./editor/EditorTools";
import {
  type SpawnMarker,
  placeSelection,
  placeSpawnMarkers,
  renderNationNames,
  renderSpawnMarkers,
} from "./editor/MapOverlays";
import { type NationLand, nationLand } from "./editor/NationLand";
import { renderHint } from "./editor/panels/HintBar";
import { renderPublishDialog } from "./editor/panels/PublishDialog";
import { renderTools } from "./editor/panels/ToolPanel";
import { renderBar } from "./editor/panels/TopBar";
import { SelectTool } from "./editor/SelectTool";
import { terrainColors } from "./editor/TerrainColors";
import {
  MAX_NATIONS,
  type MapNation,
  MapNationSchema,
  type ScenarioConfig,
  ScenarioConfigSchema,
  type ScenarioDocument,
  type ScenarioNation,
  type TerrainKind,
  isScenarioSize,
  newMapNation,
  newNation,
  newScenarioDocument,
  resizeScenarioDocument,
} from "./ScenarioDocument";
import { scenarioEditorHash } from "./ScenarioEditorRoute";
import {
  DEFAULT_SIDE,
  apiErrorText,
  takeNewDraft,
} from "./ScenarioEditorStart";
import { isMapName } from "./ScenarioExport";
import {
  type ScenarioApiError,
  ScenarioSaver,
  listMyScenarios,
  loadScenarioDocument,
  saveScenarioDocument,
} from "./ScenariosApi";
import type { BrushStroke } from "./TerrainBrush";
import type { UnitPick, UnitProblem } from "./UnitTool";

export { toolOnTab } from "./editor/EditorTools";
export { spawnMarkers } from "./editor/MapOverlays";

/** What a terrain edit can take with it. */
const holds = (doc: ScenarioDocument): TerrainRemoved => ({
  structures: doc.structures.length,
  warships: doc.warships.length,
  spawns: doc.mapNations.filter((n) => n.spawn !== null).length,
});

@customElement("scenario-editor")
export class ScenarioEditor extends LitElement {
  /** The open draft, which the URL names. */
  @property({ type: String }) draftId: string | null = null;

  @state() status: "loading" | "ready" | "error" = "loading";
  @state() private error = "";
  /** The map size the Terrain tab's size inputs hold. */
  @state() width = DEFAULT_SIDE;
  @state() height = DEFAULT_SIDE;
  @state() doc: ScenarioDocument | null = null;
  @state() tab: EditorTab = "terrain";
  @state() tool: Tool = "terrain";
  /** Whether the picked tool's options show under the tools. */
  @state() toolOptionsOpen = true;
  @state() terrainKind: TerrainKind = "land";
  @state() elevation = 0;
  /** In tiles; 0 paints one tile. */
  @state() brushRadius = 2;
  /**
   * The brush and the territory brush fill instead: a click paints the
   * connected area under it.
   */
  @state() fill = false;
  /** The territory brush clears land, whoever is picked. */
  @state() erase = false;
  @state() unitType: UnitPick = UnitType.City;
  @state() structureLevel = 1;
  /** Why the units tool's last click placed nothing. */
  @state() unitProblem: UnitProblem | null = null;
  /** Set spawn's last click was not on land. */
  @state() spawnProblem = false;
  /** The map nation picked on the Terrain tab. */
  @state() mapNationId: string | null = null;
  /**
   * After Set spawn: the picked map nation's marker follows the pointer, and
   * a click on land puts its spawn there.
   */
  @state() placingSpawn = false;
  /**
   * The scenario nation picked, which the territory brush paints for and
   * the units tool places warships for.
   */
  @state() nationId: string | null = null;
  /** The Play button's menu: the nations to play as, or why there are none. */
  @state() playMenu = false;
  /**
   * The map menu, beside undo and redo: its items, or the map size fields
   * its Change size opens.
   */
  @state() mapMenu: "items" | "size" | null = null;
  @state() settingsOpen = false;
  /** What the last settings change removed, if anything. */
  @state() settingsRemoved: SettingsRemoved | null = null;
  /** What the last terrain edit took with it, if anything. */
  @state() terrainRemoved: TerrainRemoved | null = null;
  /** What the document held when the terrain edit under way began. */
  private held: TerrainRemoved | null = null;
  /**
   * A test game is being exported and started, or a version exported and
   * published: the export reads the document, which mustn't change meanwhile.
   */
  @state() starting = false;
  @state() publishing = false;
  /** The version this session last published. */
  @state() publishedVersion: number | null = null;
  /** A version was ever published, so the API keeps the scenario's name. */
  @state() published = false;
  /** The name the API keeps for a published scenario, once known. */
  private keptName: string | null = null;
  /** Whether publishing also publishes to the Steam Workshop (desktop only). */
  @state() alsoWorkshop = true;
  /** What the next version published plays as: at least one of them. */
  @state() publishScenario = true;
  @state() publishMap = false;
  /** The dialog that asks what to publish as. */
  @state() publishDialog = false;
  /**
   * The description being typed in it, until the field is left: a render
   * meanwhile, as a save makes, would put the document's back.
   */
  @state() typedDescription: string | null = null;
  /** The press under way began beside the dialog, so its click closes it. */
  pressedBeside = false;
  /** Whether the version this session last published reached the Workshop. */
  @state() publishedToWorkshop = false;
  /** The name being typed in the bar, while renaming. */
  @state() renaming: string | null = null;

  readonly select = new SelectTool(this);
  /** The map's colours, for the terrain tool. A session reads them again. */
  terrainColors = terrainColors();

  @query("#scenario-editor-brush") brushPreview!: HTMLElement | null;
  @query("#scenario-editor-selection")
  selectionBox!: HTMLElement | null;
  @query("#scenario-editor-turn")
  turnHandleEl!: HTMLElement | null;
  @query("#scenario-editor-spawns") spawnLayer!: HTMLElement | null;
  @query("#scenario-editor-names") nameLayer!: HTMLElement | null;

  editor: DocumentEditor | null = null;
  /** The document the session started from: saved until it has an editor. */
  sessionDoc: ScenarioDocument | null = null;
  saver: ScenarioSaver | null = null;
  session: Session | null = null;
  camera: ReplayCamera | null = null;
  gestures: CameraGestures | null = null;
  /** The brush stroke in progress, by the pointer painting it. */
  stroke: {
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
  pendingClick: {
    pointerId: number;
    x: number;
    y: number;
  } | null = null;
  /** Where the pointer is over the map, in CSS px; null when off it. */
  hover: { x: number; y: number } | null = null;
  /** The spawn markers, and the editor and revision they were listed at. */
  spawnList: {
    editor: DocumentEditor;
    revision: number;
    markers: SpawnMarker[];
  } | null = null;
  /** The camera the markers were last placed for; null places them again. */
  spawnsPlacedAt: string | null = null;
  /** The same for the nations' names. */
  namesPlacedAt: string | null = null;
  /** The nations' land, and the editor and landRevision it was counted at. */
  private landList: {
    editor: DocumentEditor;
    revision: number;
    land: NationLand[];
  } | null = null;
  /** Sends pointer moves to the HUD (InputHandler does this in game). */
  hudBus = new EventBus();
  readonly abort = new AbortController();

  constructor() {
    super();
    whileConnected(this, () =>
      all(
        on(window, "keydown", (e) => this.onKey(e)),
        // Saves wait a few seconds after an edit: leaving before one asks
        // first.
        on(window, "beforeunload", (e) => {
          if (this.saver?.pending()) e.preventDefault();
        }),
      ),
    );
  }

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (this.draftId !== null) void this.openDraft(this.draftId);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.abort.abort();
    void this.saver?.flush();
    endSession(this);
  }

  protected updated(): void {
    // A render may have added, removed or reordered the markers and names.
    this.spawnsPlacedAt = null;
    this.namesPlacedAt = null;
  }

  private async openDraft(id: string): Promise<void> {
    this.status = "loading";
    try {
      // Just created by the modal: its first save makes the document.
      const created = takeNewDraft(id);
      if (created !== null) {
        this.setDraft(id);
        const session = startSession(this, created.doc, created.files);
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
      const session = startSession(this, doc);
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
  keepName(name: string): void {
    this.published = true;
    this.keptName = name;
    // The API has a picture of it now.
    if (this.draftId !== null) void removeDraftThumbnail(this.draftId);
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
      // The API has a picture of a published one.
      (id, doc) =>
        this.published
          ? saveScenarioDocument(id, doc)
          : saveDraftWithThumbnail(id, doc),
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
    endSession(this);
    this.error = message;
    this.status = "error";
  }

  async resize(): Promise<void> {
    const doc = this.doc;
    const id = this.draftId;
    // A test play starting exports from the current session; replacing it
    // would leave that export waiting on a terminated worker.
    if (doc === null || id === null || this.starting) return;
    if (!isScenarioSize(this.width, this.height)) return;
    if (this.width === doc.width && this.height === doc.height) return;
    // A stroke or turn still open goes into the resized document.
    endStroke(this);
    this.select.endTurn();
    this.status = "loading";
    try {
      const resized = resizeScenarioDocument(doc, this.width, this.height);
      const session = startSession(this, resized);
      // Saved from sessionDoc if the editor closes before the session starts.
      this.saveDraft();
      await session;
    } catch (e) {
      console.error("scenario editor: resizing failed:", e);
      this.fail(translateText("scenario_editor.open_failed"));
    }
  }

  undoOrRedo(redo: boolean): void {
    const editor = this.editor;
    // While a test play starts, its export reads the document (testPlay).
    if (editor === null || this.status !== "ready" || this.starting) return;
    // Mid-stroke, undo would split the stroke in two.
    if (this.stroke !== null || this.select.turnDrag !== null) return;
    if (redo ? !editor.canRedo() : !editor.canUndo()) return;
    if (redo) editor.redo();
    else editor.undo();
    // The selection's box no longer holds what it did.
    this.select.clearSelection();
    this.settingsRemoved = null;
    this.terrainRemoved = null;
    this.saveDraft();
    this.requestUpdate();
  }

  /**
   * An edit starts: the notes about the last one go, as undo would no longer
   * take that one back.
   */
  beginEdit(): void {
    this.settingsRemoved = null;
    this.terrainRemoved = null;
    this.held = this.doc === null ? null : holds(this.doc);
  }

  /** A terrain edit ended: says what it took with it since beginEdit. */
  noteTerrainRemoved(): void {
    const before = this.held;
    if (before === null || this.doc === null) return;
    this.held = null;
    const after = holds(this.doc);
    const removed = {
      structures: before.structures - after.structures,
      warships: before.warships - after.warships,
      spawns: before.spawns - after.spawns,
    };
    if (Object.values(removed).some((n) => n > 0)) {
      this.terrainRemoved = removed;
    }
  }

  saveDraft(): void {
    this.saver?.changed();
  }

  // ---- Nations ----

  /** The nation the territory brush paints, unless removed since. */
  selectedNation(): ScenarioNation | null {
    return this.doc?.nations.find((n) => n.id === this.nationId) ?? null;
  }

  /** Picks the nation to paint for, which ends erasing. */
  pickNation(id: string): void {
    this.nationId = id;
    this.erase = false;
    this.unitProblem = null;
  }

  /** Brings the nation picked on the map into view in the panel's list. */
  async showPickedNation(): Promise<void> {
    await this.updateComplete;
    this.querySelector("[data-picked-nation]")?.scrollIntoView?.({
      block: "nearest",
    });
  }

  /**
   * Each nation's land, counted again only when an edit changed it, and not
   * until a stroke ends: a save can render mid-stroke.
   */
  nationLand(): NationLand[] {
    const editor = this.editor!;
    const list = this.landList;
    if (
      list?.editor === editor &&
      list.land.length === editor.doc.nations.length &&
      (list.revision === editor.landRevision || this.stroke !== null)
    ) {
      return list.land;
    }
    const land = nationLand(editor.doc);
    this.landList = { editor, revision: editor.landRevision, land };
    return land;
  }

  /** The ids of the nations with no land. */
  landless(): string[] {
    const land = this.nationLand();
    return this.doc!.nations.filter((_, i) => land[i].tiles === 0).map(
      (n) => n.id,
    );
  }

  /** Keeps the description typed, as an undo step of its own. */
  keepDescription(): void {
    const description = this.typedDescription;
    this.typedDescription = null;
    if (description === null || description === this.doc?.meta.description) {
      return;
    }
    this.applyEdit({ type: "set_description", description });
  }

  /** Closes the dialog, with what was typed in it kept. */
  closePublishDialog(): void {
    this.keepDescription();
    this.publishDialog = false;
  }

  /**
   * Applies an edit, or edits, as an undo step of its own, and saves. Returns
   * whether it did.
   */
  applyEdit(edit: Edit | Edit[]): boolean {
    const editor = this.editor;
    // While a test play starts, its export reads the document: an edit then
    // could, say, make the nation being played unplayable.
    if (editor === null || this.status !== "ready" || this.starting) {
      return false;
    }
    // A stroke or turn still open ends first, as its own step.
    endStroke(this);
    this.select.endTurn();
    // Undo would now take back this edit, not the settings change the note
    // describes. setSetting sets the note again after its own edit.
    this.beginEdit();
    for (const e of [edit].flat()) editor.apply(e);
    editor.commit();
    this.saveDraft();
    this.requestUpdate();
    return true;
  }

  /** The map nation picked on the Terrain tab, unless removed since. */
  selectedMapNation(): MapNation | null {
    return this.doc?.mapNations.find((n) => n.id === this.mapNationId) ?? null;
  }

  /** The map nation Set spawn is placing: the picked one, unless removed. */
  placingNation(): MapNation | null {
    return this.placingSpawn ? this.selectedMapNation() : null;
  }

  pickMapNation(id: string | null): void {
    if (id !== this.mapNationId) this.placingSpawn = false;
    this.mapNationId = id;
    this.spawnProblem = false;
  }

  /**
   * Changes the map nation's name or flag as one undo step. Values that
   * change nothing or that the schema rejects put the inputs back.
   */
  setMapNation(nation: MapNation, fields: MapNationFields): void {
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

  addNation(): void {
    const doc = this.doc;
    if (doc === null || doc.nations.length >= MAX_NATIONS) return;
    const nation = newNation(doc, (n) =>
      translateText("scenario_editor.new_nation_name", { n }),
    );
    this.applyEdit({ type: "add_nation", nation });
    this.pickNation(nation.id);
    void this.showPickedNation();
  }

  /**
   * Changes the nation's fields as one undo step. Values that change
   * nothing or that the command schema rejects put the inputs back.
   */
  setNation(nation: ScenarioNation, fields: NationFields): void {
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
      this.closePublishDialog();
      return;
    }
    if (this.placingSpawn && e.key === "Escape") {
      this.placingSpawn = false;
      this.spawnProblem = false;
      return;
    }
    if (
      (this.select.selection !== null ||
        this.select.selectDrag !== null ||
        this.select.turnDrag !== null) &&
      e.key === "Escape"
    ) {
      this.select.clearSelection();
      return;
    }
    const t = e.target;
    // A text field keeps its keys, undo included. Other controls (a select,
    // a checkbox, a slider) keep only the brackets, so undo still works
    // after a change in one.
    if (
      t instanceof HTMLTextAreaElement ||
      (t instanceof HTMLInputElement &&
        (t.type === "text" || t.type === "number"))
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

  onPlay(): void {
    // The Terrain tab plays the map, with no nation to pick.
    if (this.tab === "terrain") {
      playMap(this);
      return;
    }
    const playable = this.doc?.nations.filter((n) => n.playable) ?? [];
    // The menu warns about one with no land.
    if (playable.length === 1 && !this.landless().includes(playable[0].id)) {
      playScenario(this, playable[0].id);
    } else this.playMenu = !this.playMenu;
    // The three open in the same place.
    if (this.playMenu) {
      this.settingsOpen = false;
      this.mapMenu = null;
    }
  }

  toggleMapMenu(): void {
    this.mapMenu = this.mapMenu === null ? "items" : null;
    if (this.mapMenu !== null) {
      this.playMenu = false;
      this.settingsOpen = false;
    }
  }

  /** The map menu's size fields, starting from the map's size. */
  openMapSize(): void {
    if (this.doc === null) return;
    this.width = this.doc.width;
    this.height = this.doc.height;
    this.mapMenu = "size";
  }

  // ---- Tools ----

  /**
   * Picks `tool` and shows its options. Picking the picked one again hides
   * them, and keeps the tool.
   */
  pickTool(tool: Tool): void {
    if (tool === this.tool) {
      this.toolOptionsOpen = !this.toolOptionsOpen;
      return;
    }
    this.tool = tool;
    this.toolOptionsOpen = true;
    // A stroke or a press from the old tool ends with it: a key can pick a
    // tool mid-drag.
    endStroke(this);
    this.pendingClick = null;
    this.placingSpawn = false;
    this.select.clearSelection();
  }

  /** Opens `tool` on `tab` with its options showing. */
  showTool(tab: EditorTab, tool: Tool): void {
    this.setTab(tab);
    if (tool !== this.tool) this.pickTool(tool);
    this.toolOptionsOpen = true;
  }

  // ---- Tabs ----

  setTab(tab: EditorTab): void {
    if (tab === this.tab) return;
    // A stroke or a press from the old tab's tool ends with it.
    endStroke(this);
    this.pendingClick = null;
    this.select.clearSelection();
    this.tab = tab;
    this.tool = toolOnTab(this.tool, tab);
    this.unitProblem = null;
    this.spawnProblem = false;
    this.terrainRemoved = null;
    this.placingSpawn = false;
    // Each tab's settings are its own, and the play menu's nations are a
    // scenario's.
    this.settingsOpen = false;
    if (tab === "terrain") this.playMenu = false;
    showScenarioPasses(this);
  }

  // ---- Settings ----

  toggleSettings(): void {
    this.settingsOpen = !this.settingsOpen;
    this.settingsRemoved = null;
    if (this.settingsOpen) {
      this.playMenu = false;
      this.mapMenu = null;
    }
  }

  /**
   * Sets one setting, or with `undefined` leaves it to the game's default,
   * as one undo step. A value that changes nothing or that the schema
   * rejects puts the input back. The edit removes what the new settings
   * don't allow, and the panel says how much.
   */
  setSetting<K extends keyof ScenarioConfig>(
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

  // ---- Pointer ----

  onPointerDown(e: PointerEvent): void {
    onPointerDown(this, e);
  }

  onPointerMove(e: PointerEvent): void {
    onPointerMove(this, e);
  }

  onPointerCancel(e: PointerEvent): void {
    onPointerCancel(this, e);
  }

  onPointerUp(e: PointerEvent): void {
    onPointerUp(this, e);
  }

  onWheel(e: WheelEvent): void {
    onWheel(this, e);
  }

  /** The frame loop's, as the turn handle is dragged. */
  applyTurn(): void {
    this.select.applyTurn();
  }

  placeSelection(canvas: HTMLCanvasElement): void {
    placeSelection(this, canvas);
  }

  placeSpawnMarkers(canvas: HTMLCanvasElement): void {
    placeSpawnMarkers(this, canvas);
  }

  publish(): Promise<void> {
    return publish(this);
  }

  /** Adds a map nation and picks it: the next click on land is its spawn. */
  addMapNation(): void {
    const doc = this.doc;
    if (doc === null || doc.mapNations.length >= MAX_NATIONS) return;
    const nation = newMapNation(doc, (n) =>
      translateText("scenario_editor.new_nation_name", { n }),
    );
    this.applyEdit({ type: "add_map_nation", nation });
    this.pickMapNation(nation.id);
    this.placingSpawn = true;
    void this.showPickedNation();
  }

  setBrushRadius(radius: number): void {
    this.brushRadius = Math.max(0, Math.min(MAX_BRUSH_RADIUS, radius));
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
                  class="pointer-events-none absolute hidden border-2 border-dashed border-white/90 bg-malibu-blue/20 shadow-[0_0_0_1px_rgba(0,0,0,0.6)] after:absolute after:top-full after:left-1/2 after:mt-1.5 after:-translate-x-1/2 after:rounded-md after:bg-hud-modal after:px-2 after:py-0.5 after:text-xs after:font-semibold after:whitespace-nowrap after:content-[attr(data-size)]"
                ></div>
                <!-- A circle's turn handle, showing how far it has turned.
                     The frame loop places it (placeSelection). -->
                <div
                  id="scenario-editor-turn"
                  class="pointer-events-none absolute hidden -translate-x-1/2 -translate-y-1/2 rounded-full bg-white px-1.5 text-xs font-semibold text-zinc-900 shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
                ></div>
                ${
                  this.tab === "terrain"
                    ? renderSpawnMarkers(this)
                    : renderNationNames(this)
                }
              `
            : nothing
        }
        <!-- Its offset puts the hover card below the bar. The Terrain tab
             hides the territory and units it describes. -->
        <player-info-overlay
          class=${this.tab === "terrain" ? "hidden" : ""}
          style="--game-health-offset: 3.5rem"
        ></player-info-overlay>
        ${this.status === "ready" ? renderBar(this) : nothing}
        ${this.status === "ready" ? renderTools(this) : nothing}
        ${this.status === "ready" ? renderHint(this) : nothing}
        ${
          this.status === "ready" && this.publishDialog
            ? renderPublishDialog(this)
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

  private renderPanel(content: unknown) {
    return html`
      <div class="absolute inset-0 flex items-center justify-center p-4">
        <div class="w-full max-w-lg max-h-full overflow-y-auto hud-modal p-6">
          ${content}
        </div>
      </div>
    `;
  }

  async startRename(): Promise<void> {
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
  finishRename(how: "enter" | "blur" | "cancel"): void {
    const name = this.renaming?.trim();
    if (name === undefined) return;
    const ok = isMapName(name);
    if (how === "enter" && !ok) return;
    this.renaming = null;
    if (how === "cancel" || !ok || this.published) return;
    if (name === this.doc?.meta.name) return;
    this.applyEdit({ type: "set_name", name });
  }

  openPublishDialog(): void {
    endStroke(this);
    this.select.endTurn();
    this.playMenu = false;
    this.settingsOpen = false;
    this.mapMenu = null;
    this.publishDialog = true;
  }
}
