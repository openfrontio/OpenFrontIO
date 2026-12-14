import {
  CustomGameMap,
  GameMapSize,
  GameMapType,
} from "@openfront/engine-api/game/GameTypes";
import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Cosmetics", () => ({
  getPlayerCosmetics: vi.fn(async () => ({})),
  prewarmCosmetics: vi.fn(async () => {}),
}));

vi.mock("../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: {
    isOnCrazyGames: vi.fn(() => false),
    requestMidgameAd: vi.fn(async () => {}),
  },
}));

vi.mock("../../src/client/TerrainMapFileLoader", () => ({
  terrainMapFileLoader: {
    getMapData: vi.fn(() => ({
      manifest: async () => ({ nations: [{}, {}, {}] }),
    })),
  },
}));

const picker = vi.hoisted(() => ({ downloadPlayableMap: vi.fn() }));
vi.mock("../../src/client/scenario/ScenarioPicker", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  downloadPlayableMap: picker.downloadPlayableMap,
}));

const bundleModule = vi.hoisted(() => ({ useScenarioMap: vi.fn() }));
vi.mock("../../src/client/scenario/ScenarioBundle", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useScenarioMap: bundleModule.useScenarioMap,
}));

const dialogs = vi.hoisted(() => ({
  showInGameAlert: vi.fn(async () => true),
  showInGameConfirm: vi.fn(async () => true),
}));
vi.mock("../../src/client/InGameModal", () => dialogs);

// Side-effect import so the custom element registers.
import "../../src/client/SinglePlayerModal";

const ENTRY = {
  id: "abcdefghijklmnopqrstuv",
  name: "Archipelago",
  description: "",
  version: 3,
};
const CUSTOM_MAP = { id: ENTRY.id, version: 3, hash: "a".repeat(64) };

function downloaded(nations = 8) {
  return {
    customMap: CUSTOM_MAP,
    bundle: { header: {}, files: { manifest: { nations: Array(nations) } } },
  };
}

function createModal(): { modal: any; joins: any[] } {
  const modal = document.createElement("single-player-modal") as any;
  const joins: any[] = [];
  modal.addEventListener("join-lobby", (e: Event) =>
    joins.push((e as CustomEvent).detail),
  );
  return { modal, joins };
}

function pick(modal: any): Promise<void> {
  return modal.handleCustomMapPick(
    new CustomEvent("custom-map-pick", { detail: ENTRY }),
  );
}

describe("SinglePlayerModal custom maps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    picker.downloadPlayableMap.mockResolvedValue(downloaded());
  });

  it("plays a picked map's downloaded bundle, naming its version", async () => {
    const { modal, joins } = createModal();

    await pick(modal);

    expect(picker.downloadPlayableMap).toHaveBeenCalledWith(ENTRY.id);
    // The slider offers the map's own nations.
    expect(modal.nations).toBe(8);
    expect(modal.customMapReady()).toBe(true);

    await modal.startGame();

    expect(joins).toHaveLength(1);
    const config = joins[0].gameStartInfo.config;
    expect(config.gameMap).toBe(CustomGameMap);
    expect(config.customMap).toEqual(CUSTOM_MAP);
    expect(config.gameMapSize).toBe(GameMapSize.Normal);
    expect(bundleModule.useScenarioMap).toHaveBeenCalledWith(
      downloaded().bundle,
    );
  });

  it("plays a compact game with a quarter of the map's nations", async () => {
    const { modal, joins } = createModal();
    modal.compactMap = true;

    await pick(modal);
    expect(modal.nations).toBe(2);
    await modal.startGame();

    const config = joins[0].gameStartInfo.config;
    expect(config.gameMap).toBe(CustomGameMap);
    expect(config.gameMapSize).toBe(GameMapSize.Compact);
  });

  it("won't save a preset while a custom map is picked", async () => {
    const { modal } = createModal();
    modal.selectedMap = GameMapType.World;
    await pick(modal);
    const before = modal.lobbyPresets;

    modal.handlePresetSave(new CustomEvent("preset-save", { detail: "X" }));

    expect(modal.lobbyPresets).toBe(before);
  });

  it("plays a stock map picked after a custom one", async () => {
    const { modal, joins } = createModal();
    await pick(modal);

    modal.handleMapSelection(GameMapType.Africa);
    await modal.startGame();

    const config = joins[0].gameStartInfo.config;
    expect(config.gameMap).toBe(GameMapType.Africa);
    expect(config.customMap).toBeUndefined();
    expect(bundleModule.useScenarioMap).not.toHaveBeenCalled();
  });

  it("drops a download that lands after its pick was replaced", async () => {
    let finish!: (d: unknown) => void;
    picker.downloadPlayableMap.mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    );
    const { modal } = createModal();

    const picking = pick(modal);
    // Start waits for the download.
    expect(modal.customMap.download).toBe("loading");
    expect(modal.customMapReady()).toBe(false);
    modal.handleMapSelection(GameMapType.Africa);
    finish(downloaded());
    await picking;

    expect(modal.customMap).toBeNull();
  });

  it("can't start a map whose download failed", async () => {
    picker.downloadPlayableMap.mockResolvedValue("hash");
    const { modal } = createModal();

    await pick(modal);

    expect(modal.customMap.download).toBe("hash");
    expect(modal.customMapReady()).toBe(false);
  });

  it("drops the picked scenario when a map is picked", async () => {
    const { modal } = createModal();
    const panel = document.createElement("scenario-picker-panel");
    const reset = vi.spyOn(panel, "reset");
    modal.appendChild(panel);

    await pick(modal);

    expect(reset).toHaveBeenCalled();
    expect(modal.customMap).not.toBeNull();
  });

  it("drops the picked map when a scenario is picked", async () => {
    const { modal } = createModal();
    await pick(modal);
    // A download still in flight doesn't bring the map back either.
    let finish!: (d: unknown) => void;
    picker.downloadPlayableMap.mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    );
    const picking = pick(modal);

    modal.handleScenarioSelection({
      currentTarget: { isConnected: true },
      detail: "pending",
    });
    finish(downloaded());
    await picking;

    expect(modal.customMap).toBeNull();
    expect(modal.scenarioSelection).toBe("pending");
    // The slider goes back to the stock map's nations.
    await vi.waitFor(() => expect(modal.nations).toBe(3));
  });

  it("drops the picked map when the account loses the Custom tab", async () => {
    const { modal } = createModal();
    modal.handleUserMeResponse(
      new CustomEvent("userMeResponse", {
        detail: {
          user: {},
          player: {
            publicId: "p",
            flares: ["scenario_editor"],
            achievements: { singleplayerMap: [] },
          },
        } as unknown as UserMeResponse,
      }),
    );
    await pick(modal);
    expect(modal.customMap).not.toBeNull();

    modal.handleUserMeResponse(
      new CustomEvent("userMeResponse", { detail: false }),
    );

    expect(modal.customMap).toBeNull();
  });
});
