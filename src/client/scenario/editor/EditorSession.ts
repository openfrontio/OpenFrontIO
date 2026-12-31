/**
 * The editor's engine in a worker, the view of it and the frame loop that
 * draws it. One runs while a document is open; a resize replaces it.
 */

import type { GameMap } from "@openfront/engine-api/game/GameMap";
import { Cell } from "@openfront/engine-api/game/GameTypes";
import type { MapFiles } from "@openfront/engine-api/game/MapFiles";
import { Config } from "@openfront/engine-lib/configuration/Config";
import { loadTerrainMap } from "@openfront/engine-lib/game/TerrainMapLoader";
import { EventBus } from "@openfront/shared/EventBus";
import type { PlayerInfoOverlay } from "../../hud/layers/PlayerInfoOverlay";
import {
  GLUnavailableError,
  MapRenderer,
  type RenderSettings,
  applyGraphicsOverrides,
  createRenderSettings,
  preloadAtlasData,
  renderDpr,
  showGLGate,
} from "../../render/gl";
import { ALL_UNIT_TYPES } from "../../render/types";
import { CameraGestures, ReplayCamera } from "../../replay/ReplayCamera";
import type { TransformHandler } from "../../TransformHandler";
import { UserSettings } from "../../UserSettings";
import { prefersReducedMotion } from "../../utilities/ReducedMotion";
import { GameView } from "../../view/GameView";
import { WebGLFrameBuilder } from "../../WebGLFrameBuilder";
import { WorkerClient } from "../../WorkerClient";
import { DocumentEditor } from "../DocumentEditor";
import { editorStartInfo, startEditorEngine } from "../EditorEngine";
import type { ScenarioDocument } from "../ScenarioDocument";
import type { ScenarioEditor } from "../ScenarioEditor";
import { PANEL_WIDTH } from "./EditorTools";
import {
  placeBrushPreview,
  placeNationNames,
  placeSelection,
  placeSpawnMarkers,
} from "./MapOverlays";
import { terrainColors } from "./TerrainColors";

/**
 * The render passes that draw what only a scenario adds (territory, its
 * borders and names, structures, warships and their bars): off on the
 * Terrain tab, so the map looks as published.
 */
export const SCENARIO_PASSES = [
  "territory",
  "borderStamp",
  "name",
  "structure",
  "unit",
  "bar",
] as const;

/**
 * How far out the camera goes, in CSS px per tile: far enough to see the
 * whole of the largest map beside the panel in a narrow window.
 */
export const EDITOR_MIN_ZOOM = 0.04;

/** Copies of the files' maps: the client and the worker each take theirs. */
export function copyMapFiles(files: MapFiles): MapFiles {
  return {
    ...files,
    mapBin: files.mapBin?.slice(),
    map4xBin: files.map4xBin?.slice(),
  };
}

/** What runs while a document is open; a resize replaces it. */
export interface Session {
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
  /** The engine's state, which has the nations' colours. */
  game: GameView | null;
  /** How large the renderer draws structures. */
  structure: RenderSettings["structure"] | null;
}

/** Draws territory and units on the Scenario tab only. */
export function showScenarioPasses(ed: ScenarioEditor): void {
  const passes = ed.session?.passes;
  if (passes === null || passes === undefined) return;
  for (const p of SCENARIO_PASSES) {
    passes.live[p] = ed.tab === "scenario" && passes.shown[p];
  }
}

/**
 * Builds the editor engine for the document, and the view of it: on the
 * stock map's files if given, else on a blank map with the document
 * replayed into it. Replaces the open session.
 */
export async function startSession(
  ed: ScenarioEditor,
  doc: ScenarioDocument,
  stockFiles?: MapFiles,
): Promise<void> {
  endSession(ed);
  ed.status = "loading";
  ed.sessionDoc = doc;
  ed.doc = null;
  ed.editor = null;
  ed.width = doc.width;
  ed.height = doc.height;
  const session: Session = {
    abort: new AbortController(),
    worker: null,
    view: null,
    canvas: null,
    rafId: null,
    passes: null,
    game: null,
    structure: null,
  };
  ed.session = session;
  const { signal } = session.abort;
  await Promise.all([preloadAtlasData(), ed.updateComplete]);
  if (signal.aborted) return;

  const userSettings = new UserSettings();
  const start = editorStartInfo();
  const config = new Config(start.config, false);
  let gameView: GameView | null = null;
  let builder: WebGLFrameBuilder | null = null;
  const overlay = ed.querySelector<PlayerInfoOverlay>("player-info-overlay");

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
      session.game = view;
      builder = createView(
        ed,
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
        // A nation just added has its colour now. Mid-stroke nothing in the
        // panel changes, and counting the land would slow the stroke.
        if (
          ed.status === "ready" &&
          ed.stroke === null &&
          ed.select.turnDrag === null
        ) {
          ed.requestUpdate();
        }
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

  ed.editor = new DocumentEditor(doc, send);
  // The new editor has no undo history to bring removed content back.
  ed.settingsRemoved = null;
  ed.terrainRemoved = null;
  ed.doc = doc;
  ed.status = "ready";
  if (overlay !== null && gameView !== null) {
    overlay.game = gameView;
    overlay.eventBus = ed.hudBus;
    overlay.transform = transform(ed, session.canvas!);
    overlay.init();
  }
}

/** The renderer on a new canvas, and the frame loop that draws it. */
export function createView(
  ed: ScenarioEditor,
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
  ed.querySelector("#scenario-editor-canvas")!.replaceChildren(canvas);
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
      undefined,
      prefersReducedMotion,
    );
  } catch (err) {
    if (err instanceof GLUnavailableError) showGLGate(err.glStatus);
    throw err;
  }
  session.view = view;
  session.structure = settings.structure;
  // The renderer reads them each frame.
  session.passes = {
    live: settings.passEnabled,
    shown: { ...settings.passEnabled },
  };
  showScenarioPasses(ed);
  const builder = new WebGLFrameBuilder(view);
  // The editor never ticks, so nothing else would redraw the state.
  view.onContextRestored = () => builder.restoreContext(gameView);

  const camera = new ReplayCamera(mapWidth, mapHeight, EDITOR_MIN_ZOOM);
  fitBesidePanel(camera, canvas.clientWidth, canvas.clientHeight);
  ed.terrainColors = terrainColors();
  ed.camera = camera;
  ed.gestures = new CameraGestures(camera);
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
    if (ed.stroke?.confirmed) ed.stroke.brush.flush();
    if (ed.select.turnDrag !== null) ed.select.applyTurn();
    placeBrushPreview(ed, canvas);
    placeSelection(ed, canvas);
    placeSpawnMarkers(ed, canvas);
    placeNationNames(ed, canvas);
  };
  session.rafId = requestAnimationFrame(loop);
  return builder;
}

/** The hover card's TransformHandler: the camera stands in for it. */
export function transform(
  ed: ScenarioEditor,
  canvas: HTMLCanvasElement,
): TransformHandler {
  return {
    screenToWorldCoordinates: (sx: number, sy: number) => {
      const rect = canvas.getBoundingClientRect();
      const w = ed.camera!.worldAt(
        sx - rect.left,
        sy - rect.top,
        rect.width,
        rect.height,
      );
      return new Cell(Math.floor(w.x), Math.floor(w.y));
    },
  } as unknown as TransformHandler;
}

export function endSession(ed: ScenarioEditor): void {
  const session = ed.session;
  if (session === null) return;
  ed.session = null;
  session.abort.abort();
  if (session.rafId !== null) cancelAnimationFrame(session.rafId);
  session.view?.dispose();
  session.canvas?.remove();
  session.worker?.cleanup();
  // A stroke still open is dropped with the editor it paints through.
  ed.stroke = null;
  ed.pendingClick = null;
  ed.select.clearSelection();
  ed.camera = null;
  ed.gestures = null;
  // The overlay listens on the bus; a new one leaves the old listeners.
  ed.hudBus = new EventBus();
}

/**
 * Fits the map in the room the panel leaves, or on a screen too narrow to
 * share, in the whole of it.
 */
export function fitBesidePanel(
  camera: ReplayCamera,
  width: number,
  height: number,
): void {
  const panel = width >= 2 * PANEL_WIDTH ? PANEL_WIDTH : 0;
  camera.fit(width - panel, height);
  camera.panBy(-panel / 2, 0);
}
