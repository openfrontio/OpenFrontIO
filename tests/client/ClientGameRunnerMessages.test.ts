import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { CloseReason } from "@openfront/shared/CloseCodes";
import { EventBus } from "@openfront/shared/EventBus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { capturePagePin, resetPagePinForTests } from "../../src/client/PagePin";

// ClientGameRunner's server-message handling, driven through captured
// callbacks: the lobby-phase onmessage joinLobby installs on the transport,
// the in-game onmessage ClientGameRunner.start installs, and the worker
// update callback. Heavy renderer/audio/worker modules are mocked at import.

const captured = vi.hoisted(() => ({
  lobbyOnConnect: undefined as (() => void) | undefined,
  lobbyOnMessage: undefined as ((msg: unknown) => void) | undefined,
}));

const envMocks = vi.hoisted(() => ({
  resolveGame: vi.fn((): unknown => ({ kind: "own" })),
  // A label naming no commit matches any server (versionMatches), so the
  // versioned-page branch never fires: what most of this file wants. The
  // versioned-page tests set a real sha.
  gitCommit: vi.fn(() => "test-commit"),
  gameVersion: vi.fn((_gameID: string): string | undefined => undefined),
}));

vi.mock("../../src/client/ClientEnv", () => ({
  ClientEnv: {
    gitCommit: envMocks.gitCommit,
    resolveGame: envMocks.resolveGame,
    gameVersion: envMocks.gameVersion,
    gamePath: (gameID: string) => `/w0/game/${gameID}`,
  },
}));
vi.mock("../../src/client/Auth", () => ({
  getPlayToken: async () => "8f1d2c3e-4b5a-4c6d-8e7f-90a1b2c3d4e5",
  getPersistentID: () => "8f1d2c3e-4b5a-4c6d-8e7f-90a1b2c3d4e5",
}));
const analyticsMock = vi.hoisted(() => ({ track: vi.fn(), flush: vi.fn() }));
vi.mock("../../src/client/tracking/Analytics", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  analytics: () => analyticsMock,
}));
vi.mock("../../src/client/LocalServer", () => ({
  LocalServer: class {},
}));
vi.mock("../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn(async () => {}),
  showInGameConfirm: vi.fn(async () => false),
}));
vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string) => key,
  reloadForUpdate: vi.fn(),
  createCanvas: () => document.createElement("canvas"),
  homeHref: () => "/",
  exitGame: vi.fn(() => {
    window.location.href = "/";
  }),
}));
vi.mock("../../src/client/TerrainMapFileLoader", () => ({
  terrainMapFileLoader: {},
  loadCachedTerrainMap: vi.fn(
    async () =>
      ({
        gameMap: {
          width: () => 10,
          height: () => 10,
          ref: () => 0,
          terrainByte: () => 0,
        },
      }) as never,
  ),
}));
vi.mock("../../src/client/hud/GameRenderer", () => ({
  createRenderer: vi.fn(() => ({
    initialize: vi.fn(),
    dispose: vi.fn(),
    uiState: { attackRatio: 0.5, ghostStructure: null },
    transformHandler: {
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      observeCanvasSize: vi.fn(() => ({ disconnect: vi.fn() })),
      updateCanvasBoundingRect: vi.fn(),
      centerAll: vi.fn(),
      screenToWorldCoordinates: vi.fn(),
    },
  })),
}));
vi.mock("../../src/client/hud/layers/lib/GoldRateTracker", () => ({
  goldRateTracker: { resetAll: vi.fn() },
}));
vi.mock("../../src/client/theme/ThemeProvider", () => ({
  themeProvider: { reset: vi.fn() },
}));
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
}

vi.mock("../../src/client/sound/SoundManager", () => ({
  SoundManager: class {
    playBackgroundMusic() {}
    dispose() {}
  },
}));
vi.mock("../../src/client/sound/AudioMixer", () => ({
  audioMixer: () => ({}),
  initAudioMixer: () => ({}),
}));
vi.mock("../../src/client/InputHandler", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/InputHandler")>();
  class MockInputHandler {
    initialize = vi.fn();
    destroy = vi.fn();
  }
  return {
    ...actual,
    InputHandler: MockInputHandler,
  };
});
vi.mock("../../src/client/render/gl", () => ({
  GLUnavailableError: class extends Error {},
  MapRenderer: class {
    glLimited = null;
    getSettings() {
      return {};
    }
    rebuildTerrain() {}
    applyTerrainRects() {}
    uploadTileAndTrailState() {}
    updateStructures() {}
    uploadRailroadState() {}
    updateRelations() {}
    dispose() {}
    setCameraState() {}
    showMoveIndicator() {}
  },
  applyGraphicsOverrides: vi.fn(),
  createRenderSettings: vi.fn(() => ({})),
  deepAssign: vi.fn(),
  preloadAtlasData: vi.fn(async () => {}),
  renderDpr: () => 1,
  showGLGate: vi.fn(),
  trackGLInit: vi.fn(),
}));
const debugGui = vi.hoisted(() => {
  const destroy = vi.fn();
  return { destroy, create: vi.fn(() => ({ open: vi.fn(), destroy })) };
});
vi.mock("../../src/client/render/gl/debug/index", () => ({
  createDebugGui: debugGui.create,
}));
const explosions = vi.hoisted(() => ({
  prepare: vi.fn(),
  starting: [{ effects: {} }],
}));
vi.mock("../../src/client/WebGLFrameBuilder", () => ({
  WebGLFrameBuilder: class {
    prepareExplosions = explosions.prepare;
    clearCaches() {}
    update() {}
    refreshNames() {}
    refreshPalette() {}
    refreshCosmetics() {}
    setEffectOverride() {}
  },
}));
vi.mock("../../src/client/controllers/MapLayerController", () => ({
  MapLayerController: class {},
}));
vi.mock("../../src/client/view", () => ({
  GameView: class {
    config() {
      return {
        isRandomSpawn: () => false,
        isReplay: () => false,
        isIntentionalSpectator: () => false,
      };
    }
    isCatchingUp() {
      return false;
    }
    inSpawnPhase() {
      return false;
    }
    ticks() {
      return 0;
    }
    myPlayer() {
      return null;
    }
    update() {}
    startingCosmetics() {
      return explosions.starting;
    }
    refreshPlayerColors() {}
    invalidateTeamClanTags() {}
    frameData() {
      return {
        tileState: new Uint8Array(),
        trailState: new Uint8Array(),
        units: new Map(),
        railroadState: new Uint8Array(),
        relationMatrix: new Uint8Array(),
        relationSize: 0,
      };
    }
    terrainByte() {
      return 0;
    }
    x() {
      return 0;
    }
    y() {
      return 0;
    }
    unit() {
      return undefined;
    }
  },
  PlayerView: class {},
}));
const scenarioMocks = vi.hoisted(() => ({
  loadLobbyScenario: vi.fn(),
  useScenarioMap: vi.fn(),
  workerArgs: [] as unknown[][],
}));
vi.mock("../../src/client/scenario/LobbyScenario", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadLobbyScenario: scenarioMocks.loadLobbyScenario,
}));
vi.mock("../../src/client/scenario/ScenarioBundle", () => ({
  useScenarioMap: scenarioMocks.useScenarioMap,
}));
vi.mock("../../src/client/WorkerClient", () => ({
  WorkerClient: class {
    constructor(...args: unknown[]) {
      scenarioMocks.workerArgs.push(args);
    }
    async initialize(): Promise<void> {}
    cleanup(): void {}
    start(_cb?: unknown): void {}
    sendTurn(_turn?: unknown): void {}
  },
}));
vi.mock("../../src/client/Transport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/Transport")>();
  class MockTransport {
    constructor(..._args: unknown[]) {}
    connect(onconnect: () => void, onmessage: (msg: unknown) => void) {
      captured.lobbyOnConnect = onconnect;
      captured.lobbyOnMessage = onmessage;
    }
    joinGame() {}
    leaveGame() {}
    updateCallback() {}
    rejoinGame() {}
    acceptsIntents() {
      return true;
    }
  }
  return { ...actual, Transport: MockTransport };
});

import {
  ClientGameRunner,
  isClientGameSpectator,
  joinLobby,
  LobbyConfig,
} from "../../src/client/ClientGameRunner";
import { createRenderer } from "../../src/client/hud/GameRenderer";
import type { GameHealthIndicators } from "../../src/client/hud/layers/GameHealthIndicators";
import { showInGameAlert } from "../../src/client/InGameModal";
import {
  MouseUpEvent,
  ToggleRenderDebugGuiEvent,
} from "../../src/client/InputHandler";
import { deepAssign, MapRenderer } from "../../src/client/render/gl";
import { loadCachedTerrainMap } from "../../src/client/TerrainMapFileLoader";
import { GoToPlayerEvent } from "../../src/client/TransformHandler";
import { SendHashEvent, Transport } from "../../src/client/Transport";
import {
  GRAPHICS_KEY,
  USER_SETTINGS_CHANGED_EVENT,
} from "../../src/client/UserSettings";
import { exitGame, reloadForUpdate } from "../../src/client/Utils";
import { WorkerClient } from "../../src/client/WorkerClient";

function makeLobbyConfig(withStartInfo: boolean): LobbyConfig {
  return {
    gameID: "game1234",
    playerName: "tester",
    playerClanTag: null,
    playerRole: null,
    turnstileToken: null,
    cosmetics: {},
    ...(withStartInfo
      ? { gameStartInfo: { gameID: "game1234", config: {} } }
      : {}),
  } as unknown as LobbyConfig;
}

const startedRunners: ClientGameRunner[] = [];

// Builds a runner around fully mocked collaborators, starts it, and returns
// the callbacks start() handed to the transport and the worker.
function makeStartedRunner(
  withStartInfo: boolean,
  opts: { isLocal?: boolean; isReplay?: boolean; metrics?: object } = {},
) {
  const eventBus = new EventBus();
  const emitSpy = vi.spyOn(eventBus, "emit");
  const worker = { start: vi.fn(), sendTurn: vi.fn(), cleanup: vi.fn() };
  const transport = {
    updateCallback: vi.fn(),
    rejoinGame: vi.fn(),
    turnComplete: vi.fn(),
    leaveGame: vi.fn(),
    isLocal: opts.isLocal ?? true,
  };
  const renderer = {
    initialize: vi.fn(),
    tick: vi.fn(),
    uiState: { attackRatio: 0.5, ghostStructure: null },
    transformHandler: { screenToWorldCoordinates: vi.fn() },
  };
  const gameView = {
    config: () => ({
      isRandomSpawn: () => false,
      isReplay: () => opts.isReplay ?? false,
    }),
    isCatchingUp: vi.fn(() => false),
    inSpawnPhase: () => false,
    myPlayer: () => null,
    update: vi.fn(),
  };
  const soundManager = { playBackgroundMusic: vi.fn(), dispose: vi.fn() };
  const userSettings = { goToPlayer: () => false };

  const runner = new ClientGameRunner(
    makeLobbyConfig(withStartInfo),
    "c0000001",
    eventBus.scope(),
    renderer as never,
    { initialize: vi.fn(), destroy: vi.fn() } as never,
    transport as never,
    worker as never,
    gameView as never,
    soundManager as never,
    userSettings as never,
    null,
    null,
    (opts.metrics ?? null) as never,
  );
  runner.start();
  startedRunners.push(runner);

  const workerCallback = worker.start.mock.calls[0][0] as (gu: unknown) => void;
  const onmessage = transport.updateCallback.mock.calls[0][1] as (
    msg: unknown,
  ) => void;
  return {
    runner,
    worker,
    transport,
    gameView,
    emitSpy,
    workerCallback,
    onmessage,
  };
}

const errorModalText = () =>
  document.querySelector("#error-modal pre")?.textContent ?? "";

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  captured.lobbyOnConnect = undefined;
  captured.lobbyOnMessage = undefined;
});

afterEach(() => {
  startedRunners.splice(0).forEach((runner) => runner.stop());
  vi.useRealTimers();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("joinLobby lobby-phase messages", () => {
  it("preloads the terrain and resolves prestart on a prestart message", async () => {
    const result = joinLobby(new EventBus(), makeLobbyConfig(false));

    captured.lobbyOnMessage!({
      type: "prestart",
      gameMap: "world",
      gameMapSize: "medium",
    });

    await expect(result.prestart).resolves.toBeUndefined();
    expect(loadCachedTerrainMap).toHaveBeenCalledWith("world", "medium");
  });

  it("shows the connection-error modal when start carries no gameStartInfo", async () => {
    const result = joinLobby(new EventBus(), makeLobbyConfig(false));

    captured.lobbyOnMessage!({
      type: "start",
      myClientID: "c0000001",
      turns: [],
      gameStartInfo: undefined,
    });

    await expect(result.join).resolves.toBeUndefined();
    await vi.waitFor(() =>
      expect(document.querySelector("#error-modal")).not.toBeNull(),
    );
    expect(errorModalText()).toContain("error_modal.connection_error");
    expect(errorModalText()).toContain("game id: game1234");
    expect(errorModalText()).toContain("Error: missing gameStartInfo");
  });

  describe("a scenario lobby", () => {
    const SCENARIO = {
      id: "abcdefghijklmnopqrstuv",
      version: 2,
      hash: "a".repeat(64),
    };
    const SNAPSHOT = new Uint8Array([1, 2, 3]);

    function start() {
      captured.lobbyOnMessage!({
        type: "start",
        myClientID: "c0000001",
        turns: [],
        gameStartInfo: {
          gameID: "game1234",
          config: { gameMap: "Custom", gameType: "Private", bots: 400 },
          players: [],
          scenario: { ...SCENARIO, assignments: [] },
        },
      });
    }

    beforeEach(() => {
      scenarioMocks.workerArgs.length = 0;
    });

    it("downloads the scenario from lobby info, and loads no Custom map at prestart", () => {
      scenarioMocks.loadLobbyScenario.mockReturnValue(new Promise(() => {}));
      joinLobby(new EventBus(), makeLobbyConfig(false));

      captured.lobbyOnMessage!({
        type: "lobby_info",
        lobby: { gameID: "game1234", scenario: SCENARIO },
      });
      expect(scenarioMocks.loadLobbyScenario).toHaveBeenCalledWith(SCENARIO);

      captured.lobbyOnMessage!({
        type: "prestart",
        gameMap: "Custom",
        gameMapSize: "Normal",
      });
      expect(loadCachedTerrainMap).not.toHaveBeenCalled();
    });

    it("starts the worker from the scenario's snapshot and config", async () => {
      const bundle = { snapshot: SNAPSHOT };
      scenarioMocks.loadLobbyScenario.mockResolvedValue({
        bundle,
        gameConfig: { gameType: "Singleplayer", bots: 7 },
      });
      const result = joinLobby(new EventBus(), makeLobbyConfig(false));
      // Leave once the worker exists, before a runner is built: a runner that
      // got as far as start() here would outlive the test.
      vi.spyOn(WorkerClient.prototype, "initialize").mockImplementation(
        async () => {
          result.stop();
        },
      );
      start();

      await vi.waitFor(() => expect(scenarioMocks.workerArgs).toHaveLength(1));
      expect(scenarioMocks.loadLobbyScenario).toHaveBeenCalledWith(
        expect.objectContaining(SCENARIO),
        true,
      );
      expect(scenarioMocks.useScenarioMap).toHaveBeenCalledWith(bundle);
      const [startInfo, , snapshot] = scenarioMocks.workerArgs[0] as [
        { config: unknown },
        unknown,
        unknown,
      ];
      expect(startInfo.config).toEqual({ gameType: "Private", bots: 7 });
      expect(snapshot).toBe(SNAPSHOT);
      // The map loads only once the bundle has stood in for the Custom map.
      expect(
        vi.mocked(loadCachedTerrainMap).mock.invocationCallOrder[0],
      ).toBeGreaterThan(
        scenarioMocks.useScenarioMap.mock.invocationCallOrder[0],
      );
    });

    it("says why the scenario can't be played instead of starting", async () => {
      const { LobbyScenarioError } =
        await import("../../src/client/scenario/LobbyScenario");
      scenarioMocks.loadLobbyScenario.mockRejectedValue(
        new LobbyScenarioError("hash", "mismatch"),
      );
      joinLobby(new EventBus(), makeLobbyConfig(false));
      start();

      await vi.waitFor(() =>
        expect(document.querySelector("#error-modal")).not.toBeNull(),
      );
      expect(errorModalText()).toContain("scenario_picker.error.start_failed");
      expect(errorModalText()).toContain("scenario_picker.error.hash");
      expect(scenarioMocks.workerArgs).toHaveLength(0);
    });

    it("leaves the map alone when the lobby is left during the download", async () => {
      let resolve: (v: unknown) => void = () => {};
      scenarioMocks.loadLobbyScenario.mockReturnValue(
        new Promise((r) => (resolve = r)),
      );
      scenarioMocks.useScenarioMap.mockClear();
      const result = joinLobby(new EventBus(), makeLobbyConfig(false));
      start();
      result.stop(true);
      resolve({ bundle: { snapshot: SNAPSHOT }, gameConfig: {} });
      await new Promise((r) => setTimeout(r, 0));

      expect(scenarioMocks.useScenarioMap).not.toHaveBeenCalled();
      expect(scenarioMocks.workerArgs).toHaveLength(0);
      expect(document.querySelector("#error-modal")).toBeNull();
    });
  });

  it("cleans up worker and skips DOM/WebGL setup if stopped before worker.initialize() resolves", async () => {
    let resolveWorkerInit: () => void = () => {};
    const workerInitPromise = new Promise<void>((res) => {
      resolveWorkerInit = res;
    });

    const appendChildSpy = vi.spyOn(document.body, "appendChild");
    const insertBeforeSpy = vi.spyOn(document.body, "insertBefore");
    const appendSpy = vi.spyOn(document.body, "append");
    const cleanupSpy = vi.spyOn(WorkerClient.prototype, "cleanup");
    const startSpy = vi.spyOn(ClientGameRunner.prototype, "start");

    const result = joinLobby(new EventBus(), makeLobbyConfig(false));

    vi.spyOn(WorkerClient.prototype, "initialize").mockImplementation(() => {
      // Called after terrain load completed and passed isStopped check;
      // invoke stop() now while createClientGame is still awaiting worker init.
      result.stop();
      return workerInitPromise;
    });

    captured.lobbyOnMessage!({
      type: "start",
      myClientID: "c0000001",
      turns: [],
      gameStartInfo: {
        gameID: "game1234",
        config: { gameMap: "world", gameMapSize: "medium" },
        players: [],
      },
    });

    // Wait until worker.initialize has been invoked (and called result.stop())
    await vi.waitFor(() => {
      expect(WorkerClient.prototype.initialize).toHaveBeenCalled();
    });

    // Now resolve worker.initialize; createClientGame should abort before DOM/WebGL setup
    resolveWorkerInit();
    await result.join;
    await vi.waitFor(() => {
      expect(cleanupSpy).toHaveBeenCalled();
    });

    expect(startSpy).not.toHaveBeenCalled();
    expect(document.getElementById("game-input-overlay")).toBeNull();
    expect(document.getElementById("webgl-debug-canvas")).toBeNull();

    const insertedNodes = [
      ...appendChildSpy.mock.calls.map(([node]) => node),
      ...insertBeforeSpy.mock.calls.map(([node]) => node),
      ...appendSpy.mock.calls.flat(),
    ];
    for (const node of insertedNodes) {
      if (node instanceof Element) {
        expect(node.id).not.toBe("game-input-overlay");
        expect(node.id).not.toBe("webgl-debug-canvas");
      }
      if (node instanceof Element || node instanceof DocumentFragment) {
        expect(
          node.querySelector("#game-input-overlay, #webgl-debug-canvas"),
        ).toBeNull();
      }
    }
  });

  const startGame = () =>
    captured.lobbyOnMessage!({
      type: "start",
      myClientID: "c0000001",
      turns: [],
      gameStartInfo: {
        gameID: "game1234",
        config: { gameMap: "world", gameMapSize: "medium" },
        players: [],
      },
    });

  it("undoes a setup that fails partway and reports the setup error", async () => {
    vi.mocked(createRenderer).mockImplementationOnce(() => {
      throw new Error("renderer failed");
    });
    const cleanupSpy = vi.spyOn(WorkerClient.prototype, "cleanup");
    const disposeSpy = vi
      .spyOn(MapRenderer.prototype, "dispose")
      .mockImplementation(() => {
        throw new Error("dispose failed");
      });
    joinLobby(new EventBus(), makeLobbyConfig(false));
    startGame();

    await vi.waitFor(() =>
      expect(document.querySelector("#error-modal")).not.toBeNull(),
    );
    expect(errorModalText()).toContain("renderer failed");
    expect(disposeSpy).toHaveBeenCalled();
    expect(cleanupSpy).toHaveBeenCalled();
    expect(document.getElementById("game-input-overlay")).toBeNull();
    expect(document.getElementById("webgl-debug-canvas")).toBeNull();
    globalThis.dispatchEvent(
      new Event(`${USER_SETTINGS_CHANGED_EVENT}:${GRAPHICS_KEY}`),
    );
    expect(deepAssign).not.toHaveBeenCalled();
  });

  it("loads the game once when start repeats mid-load", async () => {
    let finishInit: () => void = () => {};
    vi.spyOn(WorkerClient.prototype, "initialize").mockImplementation(
      () => new Promise<void>((r) => (finishInit = r)),
    );
    const workersBefore = scenarioMocks.workerArgs.length;
    const result = joinLobby(new EventBus(), makeLobbyConfig(false));
    startGame();
    await vi.waitFor(() =>
      expect(scenarioMocks.workerArgs).toHaveLength(workersBefore + 1),
    );
    startGame();
    finishInit();
    await vi.waitFor(() =>
      expect(document.querySelector("game-health-indicators")).not.toBeNull(),
    );
    await new Promise((r) => setTimeout(r, 0));

    expect(scenarioMocks.workerArgs).toHaveLength(workersBefore + 1);
    expect(document.querySelectorAll("#game-input-overlay")).toHaveLength(1);
    result.stop(true);
    expect(document.getElementById("game-input-overlay")).toBeNull();
  });

  it("gets the players' explosions ready while it loads", async () => {
    explosions.prepare.mockClear();
    const result = joinLobby(new EventBus(), makeLobbyConfig(false));
    startGame(); // and no turn after it
    await vi.waitFor(() => expect(explosions.prepare).toHaveBeenCalled());
    expect(explosions.prepare.mock.calls).toEqual([[explosions.starting]]);
    result.stop(true);
  });

  it("retries a failed load on the next start", async () => {
    vi.mocked(loadCachedTerrainMap).mockRejectedValueOnce(
      new Error("terrain blip"),
    );
    const workersBefore = scenarioMocks.workerArgs.length;
    const result = joinLobby(new EventBus(), makeLobbyConfig(false));
    startGame();
    await vi.waitFor(() =>
      expect(document.querySelector("#error-modal")).not.toBeNull(),
    );
    expect(scenarioMocks.workerArgs).toHaveLength(workersBefore);

    startGame();
    await vi.waitFor(() =>
      expect(document.querySelector("game-health-indicators")).not.toBeNull(),
    );
    expect(scenarioMocks.workerArgs).toHaveLength(workersBefore + 1);
    result.stop(true);
  });

  it("closes the debug panel on stop, and skips one still loading", async () => {
    const bus = new EventBus();
    const result = joinLobby(bus, makeLobbyConfig(false));
    startGame();
    await vi.waitFor(() =>
      expect(document.querySelector("game-health-indicators")).not.toBeNull(),
    );

    bus.emit(new ToggleRenderDebugGuiEvent());
    await vi.waitFor(() => expect(debugGui.create).toHaveBeenCalledTimes(1));
    result.stop(true);
    expect(debugGui.destroy).toHaveBeenCalledTimes(1);

    const second = joinLobby(bus, makeLobbyConfig(false));
    startGame();
    await vi.waitFor(() =>
      expect(document.querySelector("game-health-indicators")).not.toBeNull(),
    );
    bus.emit(new ToggleRenderDebugGuiEvent());
    second.stop(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(debugGui.create).toHaveBeenCalledTimes(1);
  });

  it("skips worker initialization if stopped before terrain load completes", async () => {
    let resolveTerrain: (val: unknown) => void = () => {};
    const terrainPromise = new Promise((res) => {
      resolveTerrain = res;
    });
    vi.mocked(loadCachedTerrainMap).mockReturnValueOnce(
      terrainPromise as never,
    );

    const workerInitSpy = vi.spyOn(WorkerClient.prototype, "initialize");
    const startSpy = vi.spyOn(ClientGameRunner.prototype, "start");

    const result = joinLobby(new EventBus(), makeLobbyConfig(false));

    captured.lobbyOnMessage!({
      type: "start",
      myClientID: "c0000001",
      turns: [],
      gameStartInfo: {
        gameID: "game1234",
        config: { gameMap: "world", gameMapSize: "medium" },
        players: [],
      },
    });

    // Call stop() while terrain load is still pending
    result.stop();

    // Now resolve terrain load
    resolveTerrain({
      gameMap: {
        width: () => 10,
        height: () => 10,
        ref: () => 0,
        terrainByte: () => 0,
      },
    });
    await result.join;
    await terrainPromise;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(workerInitSpy).not.toHaveBeenCalled();
    expect(startSpy).not.toHaveBeenCalled();
  });

  it("cleans up worker when stop() is called on an inactive runner", () => {
    const unstartedWorker = {
      start: vi.fn(),
      sendTurn: vi.fn(),
      cleanup: vi.fn(),
    };
    const unstartedRunner = new ClientGameRunner(
      makeLobbyConfig(true),
      "c0000001",
      new EventBus().scope(),
      { initialize: vi.fn(), tick: vi.fn(), dispose: vi.fn() } as never,
      { initialize: vi.fn(), destroy: vi.fn() } as never,
      { leaveGame: vi.fn(), isLocal: true } as never,
      unstartedWorker as never,
      {
        config: () => ({ isRandomSpawn: () => false, isReplay: () => false }),
        inSpawnPhase: () => false,
      } as never,
      { playBackgroundMusic: vi.fn(), dispose: vi.fn() } as never,
      { goToPlayer: () => false } as never,
      null,
      null,
      null,
    );
    unstartedRunner.stop();
    expect(unstartedWorker.cleanup).toHaveBeenCalled();
  });

  it("notifies onTurnstileTokenAdmitted at most once across repeated lobby_info and start messages", async () => {
    const onTurnstileTokenAdmitted = vi.fn();
    const config = makeLobbyConfig(false);
    config.turnstileToken = "turnstile-token";
    config.onTurnstileTokenAdmitted = onTurnstileTokenAdmitted;

    const result = joinLobby(new EventBus(), config);
    const lobbyInfoMsg = {
      type: "lobby_info",
      myClientID: "c0000001",
      lobby: {
        gameID: "game1234",
        serverTime: 1_700_000_000_000,
        clients: [],
      },
    };

    captured.lobbyOnMessage!(lobbyInfoMsg);
    expect(onTurnstileTokenAdmitted).toHaveBeenCalledTimes(1);

    captured.lobbyOnMessage!(lobbyInfoMsg);
    expect(onTurnstileTokenAdmitted).toHaveBeenCalledTimes(1);

    captured.lobbyOnMessage!({
      type: "start",
      myClientID: "c0000001",
      turns: [],
      gameStartInfo: {
        gameID: "game1234",
        config: { gameMap: "world", gameMapSize: "medium" },
        players: [],
      },
    });
    result.stop();
    await result.join;

    expect(onTurnstileTokenAdmitted).toHaveBeenCalledTimes(1);
  });

  it("notifies onTurnstileTokenAdmitted on start when turnstileToken is updated from null before admission", async () => {
    const onTurnstileTokenAdmitted = vi.fn();
    const config = makeLobbyConfig(false);
    config.turnstileToken = null;
    config.onTurnstileTokenAdmitted = onTurnstileTokenAdmitted;

    const result = joinLobby(new EventBus(), config);

    // Simulates fallback updating lobbyConfig.turnstileToken prior to admission.
    config.turnstileToken = "fallback-turnstile-token";

    captured.lobbyOnMessage!({
      type: "start",
      myClientID: "c0000001",
      turns: [],
      gameStartInfo: {
        gameID: "game1234",
        config: { gameMap: "world", gameMapSize: "medium" },
        players: [],
      },
    });
    result.stop();
    await result.join;

    expect(onTurnstileTokenAdmitted).toHaveBeenCalledTimes(1);
  });

  it.each([null, ""])(
    "does not notify onTurnstileTokenAdmitted when turnstileToken is %j",
    async (token) => {
      const onTurnstileTokenAdmitted = vi.fn();
      const config = makeLobbyConfig(false);
      config.turnstileToken = token;
      config.onTurnstileTokenAdmitted = onTurnstileTokenAdmitted;

      const result = joinLobby(new EventBus(), config);

      captured.lobbyOnMessage!({
        type: "lobby_info",
        myClientID: "c0000001",
        lobby: {
          gameID: "game1234",
          serverTime: 1_700_000_000_000,
          clients: [],
        },
      });
      captured.lobbyOnMessage!({
        type: "start",
        myClientID: "c0000001",
        turns: [],
        gameStartInfo: {
          gameID: "game1234",
          config: { gameMap: "world", gameMapSize: "medium" },
          players: [],
        },
      });
      result.stop();
      await result.join;

      expect(onTurnstileTokenAdmitted).not.toHaveBeenCalled();
    },
  );

  it("leaves immediately, alerts, and dispatches leave-lobby on HostClosedLobby", async () => {
    let resolveAlert!: (value: boolean) => void;
    vi.mocked(showInGameAlert).mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveAlert = resolve;
      }),
    );
    const leaveGameSpy = vi.spyOn(Transport.prototype, "leaveGame");
    const leaveEvents: CustomEvent[] = [];
    const onLeave = (e: Event) => leaveEvents.push(e as CustomEvent);
    document.addEventListener("leave-lobby", onLeave);

    try {
      joinLobby(new EventBus(), makeLobbyConfig(false));

      captured.lobbyOnMessage!({
        type: "error",
        error: CloseReason.HostClosedLobby,
      });

      expect(leaveGameSpy).toHaveBeenCalledTimes(1);
      expect(showInGameAlert).toHaveBeenCalledWith(CloseReason.HostClosedLobby);
      expect(document.querySelector("#error-modal")).toBeNull();
      expect(leaveEvents).toHaveLength(0);

      resolveAlert(true);
      await Promise.resolve();

      expect(leaveEvents).toHaveLength(1);
      expect(leaveEvents[0].detail).toEqual({
        lobby: "game1234",
        cause: "host-closed",
      });
      expect(exitGame).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("leave-lobby", onLeave);
    }
  });

  it("leaves immediately, alerts, and dispatches leave-lobby on HostEndedMatch before prestart", async () => {
    let resolveAlert!: (value: boolean) => void;
    vi.mocked(showInGameAlert).mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveAlert = resolve;
      }),
    );
    const leaveGameSpy = vi.spyOn(Transport.prototype, "leaveGame");
    const leaveEvents: CustomEvent[] = [];
    const onLeave = (e: Event) => leaveEvents.push(e as CustomEvent);
    document.addEventListener("leave-lobby", onLeave);

    try {
      joinLobby(new EventBus(), makeLobbyConfig(false));

      captured.lobbyOnMessage!({
        type: "error",
        error: CloseReason.HostEndedMatch,
      });

      expect(leaveGameSpy).toHaveBeenCalledTimes(1);
      expect(showInGameAlert).toHaveBeenCalledWith(CloseReason.HostEndedMatch);
      expect(document.querySelector("#error-modal")).toBeNull();
      expect(leaveEvents).toHaveLength(0);

      resolveAlert(true);
      await Promise.resolve();

      expect(leaveEvents).toHaveLength(1);
      expect(leaveEvents[0].detail).toEqual({
        lobby: "game1234",
        cause: "host-ended",
      });
      expect(exitGame).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("leave-lobby", onLeave);
    }
  });

  it("leaves immediately, alerts, and exits the game on HostEndedMatch after prestart", async () => {
    let resolveAlert!: (value: boolean) => void;
    vi.mocked(showInGameAlert).mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveAlert = resolve;
      }),
    );
    const leaveGameSpy = vi.spyOn(Transport.prototype, "leaveGame");
    const leaveEvents: CustomEvent[] = [];
    const onLeave = (e: Event) => leaveEvents.push(e as CustomEvent);
    document.addEventListener("leave-lobby", onLeave);

    try {
      const result = joinLobby(new EventBus(), makeLobbyConfig(false));
      captured.lobbyOnMessage!({
        type: "prestart",
        gameMap: "world",
        gameMapSize: "medium",
      });
      await result.prestart;

      captured.lobbyOnMessage!({
        type: "error",
        error: CloseReason.HostEndedMatch,
      });

      expect(leaveGameSpy).toHaveBeenCalledTimes(1);
      expect(showInGameAlert).toHaveBeenCalledWith(CloseReason.HostEndedMatch);
      expect(document.querySelector("#error-modal")).toBeNull();
      expect(exitGame).not.toHaveBeenCalled();

      resolveAlert(true);
      await Promise.resolve();

      expect(exitGame).toHaveBeenCalledTimes(1);
      expect(leaveEvents).toHaveLength(0);
    } finally {
      document.removeEventListener("leave-lobby", onLeave);
    }
  });
});

describe("ClientGameRunner in-game messages", () => {
  it("forwards buffered turns to the worker on a start message", () => {
    const { worker, onmessage } = makeStartedRunner(true);
    const turns = [
      { turnNumber: 0, intents: [] },
      { turnNumber: 1, intents: [] },
    ];

    onmessage({ type: "start", turns });

    expect(worker.sendTurn).toHaveBeenCalledTimes(2);
    expect(worker.sendTurn).toHaveBeenNthCalledWith(1, turns[0]);
    expect(worker.sendTurn).toHaveBeenNthCalledWith(2, turns[1]);
  });

  it("shows the desync modal on a desync message", () => {
    const { onmessage } = makeStartedRunner(true);

    onmessage({ type: "desync" });

    expect(errorModalText()).toContain("error_modal.desync_notice");
    expect(errorModalText()).toContain("game id: game1234");
    expect(errorModalText()).toContain("client id: c0000001");
  });

  it("throws on a desync message when gameStartInfo is missing", () => {
    const { onmessage } = makeStartedRunner(false);

    expect(() => onmessage({ type: "desync" })).toThrow(
      "missing gameStartInfo",
    );
  });

  it("forwards a matching turn and rejects a wrong turn number", () => {
    const { worker, onmessage } = makeStartedRunner(true);
    const turn = { turnNumber: 0, intents: [] };

    onmessage({ type: "start", turns: [] });
    onmessage({ type: "turn", turn });
    expect(worker.sendTurn).toHaveBeenCalledWith(turn);

    onmessage({ type: "turn", turn: { turnNumber: 5, intents: [] } });
    expect(worker.sendTurn).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(
      "got wrong turn have turns 1, received turn 5",
    );
  });

  // The (re)join's start message replays every turn so far, so live turns
  // that beat it there are expected to be dropped: debug, not an error.
  it("only logs a wrong turn at debug while a start message is awaited", () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const { worker, transport, onmessage } = makeStartedRunner(true);
    const onconnect = transport.updateCallback.mock.calls[0][0] as () => void;

    onmessage({ type: "turn", turn: { turnNumber: 3, intents: [] } });
    expect(debug).toHaveBeenCalledWith(
      "got wrong turn have turns 0, received turn 3",
    );

    const turns = [0, 1, 2, 3].map((turnNumber) => ({
      turnNumber,
      intents: [],
    }));
    onmessage({ type: "start", turns });
    expect(worker.sendTurn).toHaveBeenCalledTimes(4);

    onconnect();
    onmessage({ type: "turn", turn: { turnNumber: 6, intents: [] } });
    expect(debug).toHaveBeenCalledWith(
      "got wrong turn have turns 4, received turn 6",
    );
    expect(console.error).not.toHaveBeenCalled();
  });

  it("processes a worker game update: turnComplete, hash events, render tick", () => {
    const { worker, transport, gameView, emitSpy, workerCallback } =
      makeStartedRunner(true);
    void worker;

    workerCallback({
      updates: { [GameUpdateType.Hash]: [{ tick: 3, hash: 42 }] },
      tickExecutionDuration: 1,
    });

    expect(transport.turnComplete).toHaveBeenCalled();
    expect(emitSpy).toHaveBeenCalledWith(new SendHashEvent(3, 42));
    expect(gameView.update).toHaveBeenCalled();
  });

  it("feeds tick execution and wire tick interval to the game metrics", () => {
    const metrics = {
      start: vi.fn(),
      stop: vi.fn(),
      recordTickExecution: vi.fn(),
      recordTickInterval: vi.fn(),
    };
    const { runner, onmessage, workerCallback } = makeStartedRunner(true, {
      isLocal: false,
      metrics,
    });
    expect(metrics.start).toHaveBeenCalledTimes(1);

    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1000);
    onmessage({ type: "turn", turn: { turnNumber: 0, intents: [] } });
    now.mockReturnValue(1130);
    onmessage({ type: "turn", turn: { turnNumber: 1, intents: [] } });
    // The first turn has nothing to measure against.
    expect(metrics.recordTickInterval.mock.calls).toEqual([[130]]);

    workerCallback({
      tickExecutionDuration: 4.5,
      updates: { [GameUpdateType.Hash]: [] },
    });
    workerCallback({ updates: { [GameUpdateType.Hash]: [] } });
    expect(metrics.recordTickExecution.mock.calls).toEqual([[4.5]]);

    runner.stop();
    expect(metrics.stop).toHaveBeenCalledTimes(1);
  });

  it("does not measure the tick interval of a local game", () => {
    const metrics = {
      start: vi.fn(),
      stop: vi.fn(),
      recordTickExecution: vi.fn(),
      recordTickInterval: vi.fn(),
    };
    const { onmessage } = makeStartedRunner(true, { isLocal: true, metrics });
    onmessage({ type: "turn", turn: { turnNumber: 0, intents: [] } });
    onmessage({ type: "turn", turn: { turnNumber: 1, intents: [] } });
    expect(metrics.recordTickInterval).not.toHaveBeenCalled();
  });

  it("shows the crash modal and stops on a worker error update", () => {
    const { worker, transport, workerCallback } = makeStartedRunner(true);

    workerCallback({ errMsg: "boom", stack: "trace" });

    expect(errorModalText()).toContain("Error: boom");
    expect(worker.cleanup).toHaveBeenCalled();
    expect(transport.leaveGame).toHaveBeenCalled();
  });

  it("throws on a worker update when gameStartInfo is missing", () => {
    const { workerCallback } = makeStartedRunner(false);

    expect(() => workerCallback({ errMsg: "boom" })).toThrow(
      "missing gameStartInfo",
    );
  });

  it.each([CloseReason.HostEndedMatch, CloseReason.HostClosedLobby])(
    "leaves immediately, clears window-close guard, alerts, and exits on in-game %s error",
    async (reason) => {
      let resolveAlert!: (value: boolean) => void;
      vi.mocked(showInGameAlert).mockReturnValueOnce(
        new Promise<boolean>((resolve) => {
          resolveAlert = resolve;
        }),
      );
      const { runner, transport, onmessage } = makeStartedRunner(true);
      (runner as any).myPlayer = { isAlive: () => true };
      expect(runner.shouldPreventWindowClose()).toBe(true);

      onmessage({ type: "error", error: reason });

      expect(transport.leaveGame).toHaveBeenCalledTimes(1);
      expect(runner.shouldPreventWindowClose()).toBe(false);
      expect(showInGameAlert).toHaveBeenCalledWith(reason);
      expect(document.querySelector("#error-modal")).toBeNull();
      expect(exitGame).not.toHaveBeenCalled();

      resolveAlert(true);
      await Promise.resolve();

      expect(exitGame).toHaveBeenCalledTimes(1);
    },
  );
});

describe("ClientGameRunner health diagnostics", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  });

  const indicators = () =>
    document.querySelector<GameHealthIndicators>("game-health-indicators")!;
  const startMessage = { type: "start", turns: [] };
  const turnMessage = { type: "turn", turn: { turnNumber: 0, intents: [] } };

  it("detects a stalled connection without worker updates, then clears on a turn", async () => {
    const { runner, onmessage } = makeStartedRunner(true, { isLocal: false });
    const hud = indicators();
    expect(hud).not.toBeNull();
    vi.advanceTimersByTime(1000);
    expect(hud.status.connectionUnstable).toBe(false);

    onmessage(startMessage);
    vi.advanceTimersByTime(499);
    expect(hud.status.connectionUnstable).toBe(false);
    vi.advanceTimersByTime(1);
    expect(hud.status.connectionUnstable).toBe(true);
    await hud.updateComplete;
    expect(hud.shadowRoot?.querySelectorAll("button")).toHaveLength(1);

    onmessage(turnMessage);
    vi.advanceTimersByTime(250);
    expect(hud.status.connectionUnstable).toBe(false);
    await hud.updateComplete;
    expect(hud.shadowRoot?.querySelectorAll("button")).toHaveLength(0);

    runner.stop();
    expect(indicators()).toBeNull();
    vi.advanceTimersByTime(1000);
    expect(indicators()).toBeNull();
  });

  it.each([
    { isLocal: true, isReplay: false },
    { isLocal: false, isReplay: true },
  ])(
    "suppresses network warnings for $isLocal local / $isReplay replay",
    (opts) => {
      const { onmessage } = makeStartedRunner(true, opts);
      onmessage(startMessage);
      vi.advanceTimersByTime(1000);
      expect(indicators().status.connectionUnstable).toBe(false);
      expect(indicators().status.highLatency).toBe(false);
    },
  );

  it("clears on reconnect and gives the new start a fresh turn deadline", () => {
    const { onmessage, transport } = makeStartedRunner(true, {
      isLocal: false,
    });
    onmessage(startMessage);
    vi.advanceTimersByTime(500);
    expect(indicators().status.connectionUnstable).toBe(true);
    const onconnect = transport.updateCallback.mock.calls[0][0] as () => void;
    onconnect();
    expect(indicators().status.connectionUnstable).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(indicators().status.connectionUnstable).toBe(false);
    onmessage(startMessage);
    vi.advanceTimersByTime(250);
    expect(indicators().status.connectionUnstable).toBe(false);
    vi.advanceTimersByTime(250);
    expect(indicators().status.connectionUnstable).toBe(true);
  });

  it("suppresses a deliberate pause and resets the deadline when play resumes", () => {
    const { onmessage, workerCallback } = makeStartedRunner(true, {
      isLocal: false,
    });
    onmessage(startMessage);
    const pause = (paused: boolean) =>
      workerCallback({
        updates: {
          [GameUpdateType.Hash]: [],
          [GameUpdateType.GamePaused]: [
            { type: GameUpdateType.GamePaused, paused },
          ],
        },
      });
    pause(true);
    vi.advanceTimersByTime(1500);
    expect(indicators().status.connectionUnstable).toBe(false);
    pause(false);
    vi.advanceTimersByTime(250);
    expect(indicators().status.connectionUnstable).toBe(false);
    vi.advanceTimersByTime(250);
    expect(indicators().status.connectionUnstable).toBe(true);
  });

  it("sends measured pong RTT to telemetry and displays a spike against match baseline", () => {
    const metrics = {
      start: vi.fn(),
      stop: vi.fn(),
      recordRoundTrip: vi.fn(),
    };
    const { onmessage } = makeStartedRunner(true, { isLocal: false, metrics });
    onmessage(startMessage);
    const pong = (rtt: number) =>
      onmessage({
        type: "pong",
        sentAt: Math.floor(performance.now()) - rtt,
      });
    for (let sample = 0; sample < 3; sample++) {
      vi.advanceTimersByTime(1000);
      pong(40);
    }
    expect(indicators().status.highLatency).toBe(false);
    vi.advanceTimersByTime(1000);
    pong(200);
    expect(metrics.recordRoundTrip).toHaveBeenLastCalledWith(200);
    expect(indicators().status.highLatency).toBe(true);
    vi.advanceTimersByTime(1000);
    pong(40);
    expect(indicators().status.highLatency).toBe(false);
  });

  it("reports sustained catch-up as performance trouble in a local game", async () => {
    const { onmessage, gameView } = makeStartedRunner(true, { isLocal: true });
    onmessage(startMessage);
    gameView.isCatchingUp.mockReturnValue(true);
    vi.advanceTimersByTime(1000);
    expect(indicators().status.performance).toBe(false);
    vi.advanceTimersByTime(250);
    expect(indicators().status.performance).toBe(true);
    expect(indicators().status.highLatency).toBe(false);
    expect(indicators().status.connectionUnstable).toBe(false);
    await indicators().updateComplete;
    expect(
      indicators().shadowRoot?.querySelector("[data-warning=performance]"),
    ).not.toBeNull();
    gameView.isCatchingUp.mockReturnValue(false);
    vi.advanceTimersByTime(250);
    expect(indicators().status.performance).toBe(false);
  });

  it("hides warnings while backgrounded and starts a fresh deadline on return", () => {
    const hidden = vi.spyOn(document, "hidden", "get");
    const { onmessage } = makeStartedRunner(true, { isLocal: false });
    onmessage(startMessage);
    vi.advanceTimersByTime(500);
    expect(indicators().status.connectionUnstable).toBe(true);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(indicators().status.connectionUnstable).toBe(false);
    vi.advanceTimersByTime(1000);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(indicators().status.connectionUnstable).toBe(false);
    vi.advanceTimersByTime(500);
    expect(indicators().status.connectionUnstable).toBe(true);
  });
});

// A version mismatch on a page pinned under /v/<commit>/ (multi-server v2).
// Reloading is the one thing that must not happen there: reloadForUpdate
// strips the pin, landing on `latest`, whose handleUrl sees the same game on
// the same older server and pins the page straight back -- one lap per click.
describe("version_mismatch on a pinned /v/<commit>/ page", () => {
  const realLocation = window.location;

  function stubLocation(pathname: string) {
    Object.defineProperty(window, "location", {
      value: { href: `https://openfront.io${pathname}`, pathname, search: "" },
      writable: true,
      configurable: true,
    });
    // The mismatch handler reads the pin captured at boot, so a restubbed
    // location only counts once the captured value is dropped.
    resetPagePinForTests();
  }

  afterEach(() => {
    Object.defineProperty(window, "location", {
      value: realLocation,
      writable: true,
      configurable: true,
    });
    envMocks.resolveGame.mockReturnValue({ kind: "own" });
    vi.mocked(reloadForUpdate).mockClear();
    resetPagePinForTests();
  });

  it("goes to the game's own host instead of reloading", () => {
    stubLocation("/v/5ccc50a7/game/game1234");
    envMocks.resolveGame.mockReturnValue({
      kind: "cross",
      host: "falk2-a.openfront.io",
      numWorkers: 16,
    });
    joinLobby(new EventBus(), makeLobbyConfig(false));

    captured.lobbyOnMessage!({
      type: "error",
      error: "version_mismatch",
      gitCommit: "server-commit",
    });

    expect(window.location.href).toBe(
      "https://falk2-a.openfront.io/game/game1234",
    );
    expect(reloadForUpdate).not.toHaveBeenCalled();
  });

  it("does not reload when the game is on this page's own server either", async () => {
    // Nothing this page can fetch is the build it needs -- that is what a
    // mismatch on a PINNED page means. Say so and stop.
    stubLocation("/v/5ccc50a7/game/game1234");
    joinLobby(new EventBus(), makeLobbyConfig(false));

    captured.lobbyOnMessage!({
      type: "error",
      error: "version_mismatch",
      gitCommit: "server-commit",
    });

    // The old path reloaded from the alert's .then, so drain the microtask
    // queue before believing the negative -- otherwise this passes either
    // way. The unpinned case below proves the same flush DOES see a reload.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(reloadForUpdate).not.toHaveBeenCalled();
  });

  it("still reloads an ordinary stale tab that is not pinned", async () => {
    stubLocation("/game/game1234");
    joinLobby(new EventBus(), makeLobbyConfig(false));

    captured.lobbyOnMessage!({
      type: "error",
      error: "version_mismatch",
      gitCommit: "server-commit",
    });

    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(reloadForUpdate).toHaveBeenCalled();
  });

  // The regression this pin exists for. The join flow rewrites the address
  // bar to the version-free SHARE url (Main.updateJoinUrlForShare) before a
  // mismatch can arrive, so a handler reading window.location.pathname live
  // sees an unpinned page and reloads -- onto `latest`, which re-pins to the
  // same older server, forever. The pin is taken at boot and does not move.
  it("stays pinned after the share-URL rewrite drops the prefix", async () => {
    stubLocation("/v/5ccc50a7/game/game1234");
    capturePagePin();

    // What history.replaceState(null, "", "/game/<id>") leaves behind.
    (window.location as unknown as { pathname: string }).pathname =
      "/game/game1234";

    joinLobby(new EventBus(), makeLobbyConfig(false));

    captured.lobbyOnMessage!({
      type: "error",
      error: "version_mismatch",
      gitCommit: "server-commit",
    });

    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(reloadForUpdate).not.toHaveBeenCalled();
  });
});

// The first choice on a web mismatch: this host serves every version under
// `/v/<commit>/`, one same-origin navigation away, where the cross-host
// fallback costs a full shell boot (OPE-471).
describe("version_mismatch takes the versioned page on this host first", () => {
  const OWN = "bfd5563a11111111111111111111111111111111";
  const OLD = "5ccc50a722222222222222222222222222222222";
  const SHORT_OLD = "5ccc50a";
  const realLocation = window.location;

  function stubLocation(pathname: string) {
    Object.defineProperty(window, "location", {
      value: {
        href: `https://openfront.io${pathname}`,
        hostname: "openfront.io",
        pathname,
        search: "",
      },
      writable: true,
      configurable: true,
    });
    resetPagePinForTests();
  }

  function sendMismatch(gitCommit: string | undefined) {
    joinLobby(new EventBus(), makeLobbyConfig(false));
    captured.lobbyOnMessage!({
      type: "error",
      error: "version_mismatch",
      gitCommit,
    });
  }

  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    envMocks.gitCommit.mockReturnValue(OWN);
    envMocks.gameVersion.mockReturnValue(undefined);
  });

  afterEach(() => {
    Object.defineProperty(window, "location", {
      value: realLocation,
      writable: true,
      configurable: true,
    });
    envMocks.gitCommit.mockReturnValue("test-commit");
    envMocks.gameVersion.mockReturnValue(undefined);
    envMocks.resolveGame.mockReturnValue({ kind: "own" });
    vi.mocked(reloadForUpdate).mockClear();
    resetPagePinForTests();
  });

  it("goes to the game's version on this host rather than to its host", async () => {
    stubLocation("/game/game1234");
    envMocks.gameVersion.mockReturnValue(OLD);
    envMocks.resolveGame.mockReturnValue({
      kind: "cross",
      host: "falk2-a.openfront.io",
      numWorkers: 16,
    });

    sendMismatch(OLD);

    expect(window.location.href).toBe(`/v/${SHORT_OLD}/game/game1234`);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(reloadForUpdate).not.toHaveBeenCalled();
  });

  // A legacy id with no letter, or a letter deployed after this page
  // fetched its list; the refusing server names its own build regardless.
  it("uses the refusing server's own commit when the list knows none", () => {
    stubLocation("/game/game1234");
    envMocks.gameVersion.mockReturnValue(undefined);

    sendMismatch(OLD);

    expect(window.location.href).toBe(`/v/${SHORT_OLD}/game/game1234`);
  });

  // The loop guard reads the pin, not the address bar: the join has already
  // rewritten the bar version-free, so the page looks unpinned here.
  it("stays put on a page already pinned to the version the server names", async () => {
    stubLocation(`/v/${SHORT_OLD}/game/game1234`);
    capturePagePin();
    (window.location as unknown as { pathname: string }).pathname =
      "/game/game1234";
    envMocks.gameVersion.mockReturnValue(OLD);

    sendMismatch(OLD);

    expect(window.location.href).toBe(
      `https://openfront.io/v/${SHORT_OLD}/game/game1234`,
    );
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(reloadForUpdate).not.toHaveBeenCalled();
  });

  // The list is stale-while-revalidate and may still name the build the
  // join was attempted on; the server that refused it does not.
  it("prefers the refusing server's commit over a stale list", () => {
    stubLocation("/game/game1234");
    envMocks.gameVersion.mockReturnValue(OWN);

    sendMismatch(OLD);

    expect(window.location.href).toBe(`/v/${SHORT_OLD}/game/game1234`);
  });

  // GIT_COMMIT is legitimately "DEV" or "unknown" on some deployments: no
  // build to ask for, so the older recovery answers instead.
  it("falls back when the server's commit names no build", async () => {
    stubLocation("/game/game1234");
    envMocks.resolveGame.mockReturnValue({
      kind: "cross",
      host: "falk2-a.openfront.io",
      numWorkers: 16,
    });

    sendMismatch("unknown");

    expect(window.location.href).toBe(
      "https://falk2-a.openfront.io/game/game1234",
    );
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(reloadForUpdate).not.toHaveBeenCalled();
  });

  it("still reloads a stale tab when no version can be named", async () => {
    // No build is named, so there is no versioned page to ask for.
    stubLocation("/game/game1234");

    sendMismatch(undefined);

    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(reloadForUpdate).toHaveBeenCalled();
  });
});

describe("ClientGameRunner lifecycle idempotency and cleanup", () => {
  function makeRunner(isLocal = false) {
    const eventBus = new EventBus();
    const worker = { start: vi.fn(), sendTurn: vi.fn(), cleanup: vi.fn() };
    const transport = {
      updateCallback: vi.fn(),
      rejoinGame: vi.fn(),
      turnComplete: vi.fn(),
      leaveGame: vi.fn(),
      reconnect: vi.fn(),
      isLocal,
    };
    const renderer = {
      initialize: vi.fn(),
      tick: vi.fn(),
      uiState: { attackRatio: 0.5, ghostStructure: null },
      transformHandler: {
        screenToWorldCoordinates: vi.fn(() => ({ x: 0, y: 0 })),
      },
    };
    const gameView = {
      config: () => ({
        isRandomSpawn: () => false,
        isReplay: () => false,
      }),
      isCatchingUp: vi.fn(() => false),
      inSpawnPhase: () => false,
      myPlayer: () => null,
      update: vi.fn(),
    };
    const runner = new ClientGameRunner(
      makeLobbyConfig(true),
      "c0000001",
      eventBus.scope(),
      renderer as never,
      { initialize: vi.fn(), destroy: vi.fn() } as never,
      transport as never,
      worker as never,
      gameView as never,
      { playBackgroundMusic: vi.fn(), dispose: vi.fn() } as never,
      { goToPlayer: () => false } as never,
    );
    startedRunners.push(runner);
    return { runner, eventBus, worker, transport, renderer };
  }

  it("calling start() twice does not duplicate GameHealthIndicators, eventBus listeners, or worker.start()", () => {
    const { runner, eventBus, worker } = makeRunner(true);
    const onSpy = vi.spyOn(eventBus, "on");

    runner.start();
    expect(worker.start).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll("game-health-indicators")).toHaveLength(1);
    const subscriptionCount = onSpy.mock.calls.length;
    expect(subscriptionCount).toBeGreaterThan(0);

    runner.start();
    expect(worker.start).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll("game-health-indicators")).toHaveLength(1);
    expect(onSpy).toHaveBeenCalledTimes(subscriptionCount);

    runner.stop();
    runner.start();
    expect(worker.start).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll("game-health-indicators")).toHaveLength(0);
    expect(onSpy).toHaveBeenCalledTimes(subscriptionCount);
  });

  it("calling start() after an unstarted stop() is a no-op", () => {
    const { runner, eventBus, worker } = makeRunner(true);
    const onSpy = vi.spyOn(eventBus, "on");

    runner.stop();
    runner.start();

    expect(worker.start).not.toHaveBeenCalled();
    expect(document.querySelectorAll("game-health-indicators")).toHaveLength(0);
    expect(onSpy).not.toHaveBeenCalled();
  });

  it("calling stop() before 20s cancels connectionCheckTimeout and unsubscribes eventBus listeners", () => {
    vi.useFakeTimers();
    const { runner, eventBus, transport, renderer } = makeRunner(false);
    const onSpy = vi.spyOn(eventBus, "on");

    runner.start();
    expect(onSpy.mock.calls.length).toBeGreaterThan(0);
    vi.advanceTimersByTime(10_000);

    runner.stop();
    expect([...eventBus["listeners"].values()].flat()).toHaveLength(0);

    eventBus.emit(new MouseUpEvent(10, 10));
    expect(
      renderer.transformHandler.screenToWorldCoordinates,
    ).not.toHaveBeenCalled();

    vi.advanceTimersByTime(30_000);
    expect(transport.reconnect).not.toHaveBeenCalled();
  });

  it("shouldPreventWindowClose checks gameView.myPlayer() even before any input action", () => {
    const { runner } = makeRunner(false);
    expect(runner.shouldPreventWindowClose()).toBe(false);

    let alive = true;
    const gameView = (
      runner as unknown as {
        gameView: { myPlayer: () => { isAlive: () => boolean } | null };
      }
    ).gameView;
    gameView.myPlayer = () => ({ isAlive: () => alive });

    expect(runner.shouldPreventWindowClose()).toBe(true);
    alive = false;
    expect(runner.shouldPreventWindowClose()).toBe(false);
  });

  it("marks restored live snapshot dead if the first replayed tick reports the player dead", async () => {
    const { liveSnapshotStore } =
      await import("../../src/client/LiveSnapshotStore");
    const markDeadSpy = vi
      .spyOn(liveSnapshotStore, "markPlayerDead")
      .mockResolvedValue(undefined);

    const eventBus = new EventBus();
    const worker = { start: vi.fn(), sendTurn: vi.fn(), cleanup: vi.fn() };
    const transport = {
      updateCallback: vi.fn(),
      rejoinGame: vi.fn(),
      turnComplete: vi.fn(),
      leaveGame: vi.fn(),
      reconnect: vi.fn(),
      isLocal: false,
    };
    const renderer = {
      initialize: vi.fn(),
      tick: vi.fn(),
      uiState: { attackRatio: 0.5, ghostStructure: null },
      transformHandler: {
        screenToWorldCoordinates: vi.fn(() => ({ x: 0, y: 0 })),
      },
    };
    const gameView = {
      config: () => ({
        isRandomSpawn: () => false,
        isReplay: () => false,
        isIntentionalSpectator: () => false,
      }),
      isCatchingUp: vi.fn(() => false),
      inSpawnPhase: () => false,
      myPlayer: () => ({ isAlive: () => false }),
      update: vi.fn(),
    };
    const lobby = {
      ...makeLobbyConfig(false),
      gameStartInfo: {} as never,
    };
    const runner = new ClientGameRunner(
      lobby,
      "c0000001",
      eventBus,
      renderer as never,
      { initialize: vi.fn(), destroy: vi.fn() } as never,
      transport as never,
      worker as never,
      gameView as never,
      { playBackgroundMusic: vi.fn(), dispose: vi.fn() } as never,
      { goToPlayer: () => false } as never,
      null,
      null,
      null,
      null,
      undefined,
      null,
      600,
    );
    startedRunners.push(runner);
    runner.start();

    const onUpdate = worker.start.mock.calls[0][0] as (gu: unknown) => void;
    onUpdate({
      tick: 601,
      updates: {
        [GameUpdateType.Hash]: [],
        [GameUpdateType.GamePaused]: [],
        [GameUpdateType.Win]: [],
      },
    });

    expect(markDeadSpy).toHaveBeenCalledWith("game1234");
    markDeadSpy.mockRestore();
  });

  it("finishes stop() when leaveGame() throws", () => {
    vi.useFakeTimers();
    const { runner, transport, worker } = makeRunner(false);
    transport.leaveGame.mockImplementation(() => {
      throw new Error("leave failed");
    });

    runner.start();
    expect(() => runner.stop()).toThrow("leave failed");

    expect(document.querySelectorAll("game-health-indicators")).toHaveLength(0);
    expect(worker.cleanup).toHaveBeenCalled();
    vi.advanceTimersByTime(30_000);
    expect(transport.reconnect).not.toHaveBeenCalled();
  });
});

describe("ClientGameRunner random spawn camera", () => {
  it("moves to the player's random spawn once, not again after a reconnect", () => {
    const eventBus = new EventBus();
    const goTo = vi.fn();
    eventBus.on(GoToPlayerEvent, goTo);
    const updateCallback = vi.fn();
    const runner = new ClientGameRunner(
      makeLobbyConfig(true),
      "c0000001",
      eventBus.scope(),
      { initialize: vi.fn(), tick: vi.fn() } as never,
      { initialize: vi.fn(), destroy: vi.fn() } as never,
      { updateCallback, rejoinGame: vi.fn(), leaveGame: vi.fn() } as never,
      { start: vi.fn(), sendTurn: vi.fn(), cleanup: vi.fn() } as never,
      {
        config: () => ({ isRandomSpawn: () => true, isReplay: () => false }),
        isCatchingUp: () => false,
        inSpawnPhase: () => false,
        myPlayer: () => ({ hasSpawned: () => true }),
      } as never,
      { playBackgroundMusic: vi.fn(), dispose: vi.fn() } as never,
      { goToPlayer: () => false } as never,
    );
    startedRunners.push(runner);
    runner.start();
    const onmessage = updateCallback.mock.calls[0][1];

    onmessage({ type: "start", turns: [] });
    expect(goTo).toHaveBeenCalledTimes(1);

    // The socket dropped and came back: the server sends start again.
    onmessage({ type: "start", turns: [] });
    expect(goTo).toHaveBeenCalledTimes(1);
  });
});

describe("isClientGameSpectator", () => {
  const startInfo = {
    players: [{ clientID: "player01" }, { clientID: "player02" }],
  } as unknown as LobbyConfig["gameStartInfo"];

  it("treats server-forced spectators absent from gameStartInfo.players as spectators even when lobbyConfig.spectator is false", () => {
    expect(
      isClientGameSpectator(
        { gameStartInfo: startInfo, spectator: false },
        "overflow1",
      ),
    ).toBe(true);
    expect(
      isClientGameSpectator({ gameStartInfo: startInfo }, "overflow1"),
    ).toBe(true);
  });

  it("treats seated players in gameStartInfo.players as non-spectators", () => {
    expect(
      isClientGameSpectator(
        { gameStartInfo: startInfo, spectator: false },
        "player01",
      ),
    ).toBe(false);
  });

  it("falls back to lobbyConfig.spectator for replays or missing clientID", () => {
    expect(
      isClientGameSpectator(
        {
          gameStartInfo: startInfo,
          gameRecord: {} as LobbyConfig["gameRecord"],
          spectator: false,
        },
        "overflow1",
      ),
    ).toBe(false);
    expect(
      isClientGameSpectator(
        { gameStartInfo: startInfo, spectator: true },
        undefined,
      ),
    ).toBe(true);
  });
});

describe("lobby and game analytics", () => {
  const tracked = () => analyticsMock.track.mock.calls.map((c) => c[0]);
  const lobbyInfo = {
    type: "lobby_info",
    myClientID: "c0000001",
    lobby: {
      gameID: "game1234",
      serverTime: 1_700_000_000_000,
      clients: [],
      gameConfig: { gameType: "Private", gameMode: "Team" },
    },
  };

  it("tracks the lobby the server let the player into, and a kick", () => {
    joinLobby(new EventBus(), makeLobbyConfig(false));
    captured.lobbyOnMessage!(lobbyInfo);
    captured.lobbyOnMessage!(lobbyInfo);
    captured.lobbyOnMessage!({
      type: "error",
      error: "kick_reason.duplicate_session",
    });
    expect(tracked()).toEqual([
      { event: "lobby_join", kind: "private", mode: "team" },
      { event: "lobby_exit", seconds: 0, outcome: "kicked" },
    ]);
  });

  it("tracks leaving the lobby", () => {
    const result = joinLobby(new EventBus(), makeLobbyConfig(false));
    captured.lobbyOnMessage!(lobbyInfo);
    result.stop();
    expect(tracked()).toEqual([
      { event: "lobby_join", kind: "private", mode: "team" },
      { event: "lobby_exit", seconds: 0, outcome: "left" },
    ]);
  });

  it("tracks nothing for a spectator", () => {
    const result = joinLobby(new EventBus(), {
      ...makeLobbyConfig(false),
      spectator: true,
    });
    captured.lobbyOnMessage!(lobbyInfo);
    result.stop();
    expect(tracked()).toEqual([]);
  });

  it("goes by the role the server gave the player", () => {
    const result = joinLobby(new EventBus(), makeLobbyConfig(false));
    captured.lobbyOnMessage!({
      ...lobbyInfo,
      lobby: {
        ...lobbyInfo.lobby,
        clients: [{ clientID: "c0000001", spectator: true }],
      },
    });
    result.stop();
    expect(tracked()).toEqual([]);
  });

  it("ends the lobby as spectating when the start leaves the player out", () => {
    const result = joinLobby(new EventBus(), makeLobbyConfig(false));
    captured.lobbyOnMessage!(lobbyInfo);
    captured.lobbyOnMessage!({
      type: "start",
      myClientID: "c0000001",
      turns: [],
      gameStartInfo: {
        gameID: "game1234",
        config: { gameMap: "world", gameMapSize: "medium" },
        players: [],
      },
    });
    expect(tracked()[1]).toEqual({
      event: "lobby_exit",
      seconds: 0,
      outcome: "spectating",
    });
    result.stop();
    expect(tracked()).toHaveLength(2);
  });

  it("tracks a game that failed to start as an error when the player leaves", async () => {
    vi.mocked(createRenderer).mockImplementationOnce(() => {
      throw new Error("renderer failed");
    });
    const result = joinLobby(new EventBus(), makeLobbyConfig(false));
    captured.lobbyOnMessage!(lobbyInfo);
    captured.lobbyOnMessage!({
      type: "start",
      myClientID: "c0000001",
      turns: [],
      gameStartInfo: {
        gameID: "game1234",
        config: { gameMap: "world", gameMapSize: "medium" },
        players: [{ clientID: "c0000001" }],
      },
    });
    await vi.waitFor(() =>
      expect(document.querySelector("#error-modal")).not.toBeNull(),
    );
    expect(tracked()).toHaveLength(1);
    result.stop();
    expect(tracked()[1]).toEqual({
      event: "lobby_exit",
      seconds: 0,
      outcome: "error",
    });
  });

  it("tells the lobby when the game has a winner", () => {
    const { runner, workerCallback } = makeStartedRunner(true);
    const onGameOver = vi.fn();
    runner.onGameOver = onGameOver;
    workerCallback({ updates: { [GameUpdateType.Hash]: [] } });
    expect(onGameOver).not.toHaveBeenCalled();
    // A cancelled match has no winner.
    workerCallback({
      updates: { [GameUpdateType.Hash]: [], [GameUpdateType.Win]: [{}] },
    });
    expect(onGameOver).not.toHaveBeenCalled();
    workerCallback({
      updates: {
        [GameUpdateType.Hash]: [],
        [GameUpdateType.Win]: [{ winner: ["player", "c0000001"] }],
      },
    });
    expect(onGameOver).toHaveBeenCalledTimes(1);
  });
});
