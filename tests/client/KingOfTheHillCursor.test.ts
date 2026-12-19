import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  BuildableUnit,
  GameMapSize,
  GameMapType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { loadTerrainMap } from "@openfront/engine-lib/game/TerrainMapLoader";
import { EventBus } from "@openfront/shared/EventBus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuildPreviewController } from "../../src/client/controllers/BuildPreviewController";
import { BuildMenu } from "../../src/client/hud/layers/BuildMenu";
import { RadialMenu } from "../../src/client/hud/layers/RadialMenu";
import {
  buildMenuElement,
  type MenuElementParams,
} from "../../src/client/hud/layers/RadialMenuElements";
import { UnitDisplay } from "../../src/client/hud/layers/UnitDisplay";
import {
  ConfirmGhostStructureEvent,
  ContextMenuEvent,
  InputHandler,
  MouseMoveEvent,
  MouseUpEvent,
  PlaceHoveredThroneEvent,
  TouchGhostPlacementMoveEvent,
  UnitSelectionEvent,
} from "../../src/client/InputHandler";
import settings from "../../src/client/render/gl/render-settings.json";
import {
  BuildUnitIntentEvent,
  SendUpgradeStructureIntentEvent,
} from "../../src/client/Transport";
import { UserSettings } from "../../src/client/UserSettings";
import { kothFiles } from "../util/kothMaps";

const cleanups: Array<() => void> = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.unstubAllGlobals();
});

async function setup(owner = 1, size = GameMapSize.Normal) {
  const frameCallbacks = new Map<number, FrameRequestCallback>();
  let nextFrameID = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const frameID = nextFrameID++;
    frameCallbacks.set(frameID, callback);
    return frameID;
  });
  vi.stubGlobal("cancelAnimationFrame", (frameID: number) => {
    frameCallbacks.delete(frameID);
  });
  const { gameMap: map } = await loadTerrainMap(
    kothFiles(GameMapType.Luna, size),
  );
  const x = size === GameMapSize.Normal ? 656 : 328;
  const y = size === GameMapSize.Normal ? 1750 : 875;
  const tile = map.ref(x, y);
  const throne: BuildableUnit = {
    type: UnitType.Throne,
    cost: 2_000_000n,
    canBuild: tile,
    canUpgrade: false,
    overlappingRailroads: [],
    ghostRailPaths: [],
  };
  const player = {
    isAlive: () => true,
    smallID: () => 1,
    gold: () => 3_000_000n,
    units: () => [],
    totalUnitLevels: () => 0,
    buildables: vi.fn(async () => [throne]),
  };
  const game = Object.assign(map, {
    config: () => ({
      isKingOfTheHill: () => true,
      isUnitDisabled: () => false,
      gameConfig: () => ({ gameMap: GameMapType.Luna, gameMapSize: size }),
    }),
    inSpawnPhase: () => false,
    gameOver: () => false,
    isSpawnImmunityActive: (): boolean => false,
    myPlayer: () => player,
    ownerID: () => owner,
    unit: () => undefined,
    units: () => [],
    players: () => [player],
  });
  const bus = new EventBus();
  const build = vi.fn(),
    contextMenu = vi.fn();
  bus.on(BuildUnitIntentEvent, build);
  bus.on(ContextMenuEvent, contextMenu);
  const view = {
    updateGhostPreview: vi.fn(),
    updateNukeTrajectory: vi.fn(),
    getSettings: () => settings,
  };
  const uiState = {
    ghostStructure: null as UnitType | null,
    preventStacking: false,
  };
  const canvas = document.createElement("div");
  document.body.append(canvas);
  const input = new InputHandler(game as any, uiState as any, canvas, bus);
  input.initialize();
  const controller = new BuildPreviewController(
    game as any,
    bus,
    uiState as any,
    {
      scale: 3,
      screenToWorldCoordinates: (x: number, y: number) => ({ x, y }),
      screenToWorldCoordinatesFloat: (x: number, y: number) => ({ x, y }),
      worldToScreenCoordinates: (point: { x: number; y: number }) => point,
    } as any,
    view as any,
    {
      cursorCostLabel: () => true,
      snapBuildPreview: () => false,
      nukeAllianceSafetyDuration: () => 0,
    } as any,
    GameMapType.Luna,
    size,
  );
  const dispose = controller.init();
  cleanups.push(() => {
    dispose();
    input.destroy();
    canvas.remove();
  });
  const move = (mx = x, my = y) => bus.emit(new MouseMoveEvent(mx, my));
  const frame = () => {
    for (const [frameID, callback] of [...frameCallbacks]) {
      if (frameCallbacks.delete(frameID)) callback(0);
    }
  };
  const leftClick = () => {
    const pointer = {
      button: 0,
      pointerType: "mouse",
      pointerId: 1,
      clientX: x,
      clientY: y,
    };
    canvas.dispatchEvent(
      new PointerEvent("pointerdown", { ...pointer, buttons: 1 }),
    );
    window.dispatchEvent(new PointerEvent("pointerup", pointer));
  };
  const rightClick = () =>
    canvas.dispatchEvent(
      new MouseEvent("contextmenu", {
        clientX: x,
        clientY: y,
        button: 2,
        cancelable: true,
      }),
    );
  return {
    bus,
    build,
    game,
    contextMenu,
    view,
    player,
    controller,
    input,
    uiState,
    throne,
    x,
    y,
    move,
    frame,
    leftClick,
    rightClick,
  };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function openBuildRadial(
  c: Awaited<ReturnType<typeof setup>>,
  cityCanBuild: TileRef | false,
  cityCanUpgrade: number | false = false,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      text: async () => '<svg viewBox="0 0 64 64"></svg>',
    })),
  );
  const buildMenu = new BuildMenu();
  buildMenu.game = c.game as any;
  buildMenu.uiState = c.uiState as any;
  const buildableUnits: BuildableUnit[] = [
    {
      ...c.throne,
      type: UnitType.City,
      canBuild: cityCanBuild,
      canUpgrade: cityCanUpgrade,
    },
    c.throne,
  ];
  buildMenu.playerBuildables = buildableUnits;
  const menu = new RadialMenu(c.bus, buildMenuElement, {
    disabled: () => true,
    action: vi.fn(),
  });
  menu.init();
  menu.setParams({
    game: c.game,
    myPlayer: c.player,
    selected: c.player,
    tile: c.game.ref(c.x, c.y),
    playerActions: { buildableUnits },
    buildMenu,
    uiState: c.uiState,
    eventBus: c.bus,
    closeMenu: () => menu.hideRadialMenu(),
  } as unknown as MenuElementParams);
  menu.showRadialMenu(c.x, c.y);
  cleanups.push(() => menu.destroy());

  const click = (unitType: UnitType) => {
    const wedge = document.querySelector(`path[data-id="build_${unitType}"]`)!;
    wedge.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    wedge.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  };
  return { menu, click };
}

describe("Automatic throne cursor", () => {
  function cancelThrone(
    c: Awaited<ReturnType<typeof setup>>,
    input: "right-click" | "Escape",
  ) {
    if (input === "right-click") c.rightClick();
    else window.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape" }));
  }

  it.each([false, true])(
    "allows a radial upgrade from inside the zone unless stacking is prevented (%s)",
    async (preventStacking) => {
      const c = await setup();
      c.uiState.preventStacking = preventStacking;
      const upgrade = vi.fn();
      c.bus.on(SendUpgradeStructureIntentEvent, upgrade);
      const { menu, click } = openBuildRadial(c, false, 7);
      click(UnitType.City);
      expect(c.build).not.toHaveBeenCalled();
      expect(menu.isMenuVisible()).toBe(preventStacking);
      if (preventStacking) expect(upgrade).not.toHaveBeenCalled();
      else
        expect(upgrade).toHaveBeenCalledWith(
          new SendUpgradeStructureIntentEvent(7, UnitType.City),
        );
    },
  );

  it.each([false, 7] as const)(
    "ends a touch placement in the zone and allows an available upgrade (%s)",
    async (canUpgrade) => {
      const c = await setup();
      const upgrade = vi.fn();
      c.bus.on(SendUpgradeStructureIntentEvent, upgrade);
      const messages = vi.fn();
      window.addEventListener("show-message", messages);
      cleanups.push(() => window.removeEventListener("show-message", messages));
      c.player.buildables.mockResolvedValue([
        { ...c.throne, type: UnitType.City, canBuild: false, canUpgrade },
      ]);

      c.uiState.ghostStructure = UnitType.City;
      c.bus.emit(new TouchGhostPlacementMoveEvent(c.x, c.y));
      await flush();
      c.bus.emit(new ConfirmGhostStructureEvent(true));
      await flush();

      expect(c.uiState.ghostStructure).toBeNull();
      expect(c.build).not.toHaveBeenCalled();
      if (canUpgrade === false) {
        expect(upgrade).not.toHaveBeenCalled();
        expect(messages).toHaveBeenCalledOnce();
      } else {
        expect(upgrade).toHaveBeenCalledWith(
          new SendUpgradeStructureIntentEvent(canUpgrade, UnitType.City, 1),
        );
        expect(messages).not.toHaveBeenCalled();
      }
    },
  );

  it.each([GameMapSize.Normal, GameMapSize.Compact])(
    "previews and places on owned land on %s",
    async (size) => {
      const c = await setup(1, size);
      c.move();
      await flush();
      c.frame();
      expect(c.view.updateGhostPreview).toHaveBeenLastCalledWith(
        expect.objectContaining({
          ghostType: UnitType.Throne,
          canBuild: true,
          cost: 2_000_000,
        }),
      );
      const click = new PlaceHoveredThroneEvent(c.x, c.y);
      c.bus.emit(click);
      await flush();
      expect(click.handled).toBe(true);
      expect(c.build).toHaveBeenCalledOnce();
      c.move(0, 0);
      expect(c.view.updateGhostPreview).toHaveBeenLastCalledWith(null);
    },
  );

  it.each([false, true])(
    "leaving the zone keeps a pending placement unless Escape is pressed (%s)",
    async (pressEscape) => {
      const c = await setup();
      c.move();
      await flush();
      let resolve!: (units: BuildableUnit[]) => void;
      c.player.buildables.mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );

      const click = new PlaceHoveredThroneEvent(c.x, c.y);
      c.bus.emit(click);
      expect(click.handled).toBe(true);
      c.move(0, 0);
      if (pressEscape) cancelThrone(c, "Escape");
      resolve([c.throne]);
      await flush();

      if (pressEscape) {
        expect(c.build).not.toHaveBeenCalled();
      } else {
        expect(c.build).toHaveBeenCalledExactlyOnceWith(
          new BuildUnitIntentEvent(UnitType.Throne, c.game.ref(c.x, c.y)),
        );
      }
    },
  );

  it("hides the hover preview in the radial menu and warns on other structures", async () => {
    const c = await setup();
    const lang = document.createElement("lang-selector");
    Object.assign(lang, {
      currentLang: "en",
      translations: {
        "unit_type.city": "City",
        "king_of_the_hill.structure_blocked":
          "You can't place a {structure} on the throne placement area",
      },
    });
    document.body.append(lang);
    const messages = vi.fn();
    window.addEventListener("show-message", messages);
    cleanups.push(() => {
      window.removeEventListener("show-message", messages);
      lang.remove();
    });
    c.move();
    await flush();
    c.frame();
    const label = document.querySelector<HTMLElement>("[role=tooltip]")!;
    expect(label.hidden).toBe(false);

    const { menu, click } = openBuildRadial(c, false);
    expect(c.view.updateGhostPreview).toHaveBeenLastCalledWith(null);
    expect(label.hidden).toBe(true);
    c.move(c.x + 1, c.y);
    c.move();
    c.controller.tick();
    await flush();
    c.frame();
    expect(c.view.updateGhostPreview).toHaveBeenLastCalledWith(null);
    expect(label.hidden).toBe(true);
    const place = new PlaceHoveredThroneEvent(c.x, c.y);
    c.bus.emit(place);
    expect(place.handled).toBe(false);

    click(UnitType.City);
    expect(messages).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: {
          message: "You can't place a city on the throne placement area",
          color: "red",
          duration: 3500,
        },
      }),
    );
    expect(c.build).not.toHaveBeenCalled();
    expect(menu.isMenuVisible()).toBe(true);

    click(UnitType.Throne);
    expect(c.build).toHaveBeenCalledWith(
      new BuildUnitIntentEvent(UnitType.Throne, c.game.ref(c.x, c.y)),
    );
    expect(menu.isMenuVisible()).toBe(false);
    c.controller.tick();
    await flush();
    c.frame();
    expect(label.hidden).toBe(false);
  });

  it("shows the PvP immunity warning when clicking the Throne wedge", async () => {
    const c = await setup();
    c.game.isSpawnImmunityActive = () => true;
    c.throne.canBuild = false;
    const warning = "You can't place a throne during PvP immunity.";
    const lang = document.createElement("lang-selector");
    Object.assign(lang, {
      currentLang: "en",
      translations: { "king_of_the_hill.immunity_blocked": warning },
    });
    document.body.append(lang);
    const messages = vi.fn();
    window.addEventListener("show-message", messages);
    cleanups.push(() => {
      window.removeEventListener("show-message", messages);
      lang.remove();
    });

    const { menu, click } = openBuildRadial(c, false);
    click(UnitType.Throne);
    expect(messages).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        detail: expect.objectContaining({ message: warning, color: "red" }),
      }),
    );
    expect(c.build).not.toHaveBeenCalled();
    expect(menu.isMenuVisible()).toBe(true);
  });

  it.each([false, true])(
    "respects the left-click radial menu setting on an owned throne site (%s)",
    async (leftClickOpensMenu) => {
      const setting = vi
        .spyOn(UserSettings.prototype, "leftClickOpensMenu")
        .mockReturnValue(leftClickOpensMenu);
      cleanups.push(() => setting.mockRestore());
      const c = await setup();
      c.move();
      await flush();
      c.leftClick();
      await flush();
      if (leftClickOpensMenu) {
        expect(c.contextMenu).toHaveBeenCalledExactlyOnceWith(
          new ContextMenuEvent(c.x, c.y),
        );
        expect(c.build).not.toHaveBeenCalled();
      } else {
        expect(c.build).toHaveBeenCalledExactlyOnceWith(
          new BuildUnitIntentEvent(UnitType.Throne, c.game.ref(c.x, c.y)),
        );
        expect(c.contextMenu).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    [0, "neutral"],
    [2, "enemy"],
    [3, "teammate"],
  ] as const)(
    "never previews or queries on %s (%s) territory",
    async (owner, _relationship) => {
      const c = await setup(owner);
      c.move();
      await flush();
      c.frame();
      expect(c.player.buildables).not.toHaveBeenCalled();
      expect(
        c.view.updateGhostPreview.mock.calls.every(([data]) => data === null),
      ).toBe(true);
      const click = new PlaceHoveredThroneEvent(c.x, c.y);
      c.bus.emit(click);
      await flush();
      expect(click.handled).toBe(false);
      expect(c.build).not.toHaveBeenCalled();
    },
  );

  it.each(["right-click", "Escape"] as const)(
    "%s dismisses until leaving and re-entering the site",
    async (input) => {
      const c = await setup();
      c.move();
      await flush();
      c.frame();
      cancelThrone(c, input);
      expect(c.view.updateGhostPreview).toHaveBeenLastCalledWith(null);
      expect(c.contextMenu).not.toHaveBeenCalled();
      c.move(c.x + 1, c.y);
      c.controller.tick();
      await flush();
      c.frame();
      expect(c.view.updateGhostPreview).toHaveBeenLastCalledWith(null);
      const click = new PlaceHoveredThroneEvent(c.x, c.y);
      c.bus.emit(click);
      await flush();
      expect(click.handled).toBe(false);
      expect(c.build).not.toHaveBeenCalled();
      c.move(0, 0);
      c.move();
      await flush();
      c.frame();
      expect(c.view.updateGhostPreview).toHaveBeenLastCalledWith(
        expect.objectContaining({ ghostType: UnitType.Throne }),
      );
    },
  );

  it("a pending preview query cannot resurrect a cancelled throne", async () => {
    const c = await setup();
    let resolve!: (units: BuildableUnit[]) => void;
    c.player.buildables.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    c.move();
    c.rightClick();
    resolve([c.throne]);
    await flush();
    c.frame();
    expect(c.view.updateGhostPreview).toHaveBeenLastCalledWith(null);
    expect(c.build).not.toHaveBeenCalled();
  });

  it.each(["right-click", "Escape"] as const)(
    "%s cancels a throne placement while its validation is pending",
    async (input) => {
      const c = await setup();
      c.move();
      await flush();
      let resolve!: (units: BuildableUnit[]) => void;
      c.player.buildables.mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );
      const click = new PlaceHoveredThroneEvent(c.x, c.y);
      c.bus.emit(click);
      expect(click.handled).toBe(true);
      cancelThrone(c, input);
      resolve([c.throne]);
      await flush();
      expect(c.build).not.toHaveBeenCalled();
      expect(c.view.updateGhostPreview).toHaveBeenLastCalledWith(null);
    },
  );

  it.each(["right-click", "Escape"] as const)(
    "%s suppresses automatic reacquisition after selecting a throne explicitly",
    async (input) => {
      const c = await setup();
      c.uiState.ghostStructure = UnitType.Throne;
      c.move();
      await flush();
      cancelThrone(c, input);
      c.controller.tick();
      await flush();
      c.frame();
      expect(c.uiState.ghostStructure).toBeNull();
      expect(c.view.updateGhostPreview).toHaveBeenLastCalledWith(null);
      expect(c.contextMenu).not.toHaveBeenCalled();
    },
  );

  it("keeps normal structure cancellation, warship cancellation and the ordinary context menu", async () => {
    const c = await setup();
    c.uiState.ghostStructure = UnitType.City;
    c.rightClick();
    expect(c.uiState.ghostStructure).toBeNull();
    expect(c.contextMenu).not.toHaveBeenCalled();
    const selections = vi.fn();
    c.bus.on(UnitSelectionEvent, selections);
    c.bus.emit(new UnitSelectionEvent({} as any, true));
    selections.mockClear();
    c.rightClick();
    expect(selections).toHaveBeenCalledWith(
      new UnitSelectionEvent(null, false),
    );
    c.rightClick();
    expect(c.contextMenu).toHaveBeenCalledOnce();
  });
});

it.each([GameMapSize.Normal, GameMapSize.Compact])(
  "selects, cancels and places a throne from the build bar on %s",
  async (size) => {
    const c = await setup(0, size);
    const site = c.game.ref(c.x, c.y);
    const owned = new Set<TileRef>();
    let gold = 1_999_999n;
    const recentlyUpdatedTiles = vi.fn((): TileRef[] => []);
    Object.assign(c.game, {
      ownerID: (tile: TileRef) => (owned.has(tile) ? 1 : 0),
      recentlyUpdatedTiles,
    });
    c.player.gold = () => gold;

    const display = new UnitDisplay();
    display.game = c.game as any;
    display.eventBus = c.bus;
    display.inputHandler = c.input;
    display.uiState = c.uiState as any;
    display.init();
    document.body.append(display);
    cleanups.push(() => display.remove());
    display.tick();
    await display.updateComplete;

    const buttons = display.querySelector(".unit-display-grid")!.children;
    expect(buttons).toHaveLength(11);
    expect(buttons[9].querySelector("of-icon[name='mirv']")).not.toBeNull();
    const item = buttons[10];
    const icon = item.querySelector("of-icon[name='throne']")!;
    expect(icon.classList.contains("scale-[1.35]")).toBe(true);
    expect(icon.getAttribute("size")).toBe(
      buttons[0].querySelector("of-icon")?.getAttribute("size"),
    );
    expect(item.querySelector(".unit-display-hotkey")).toBeNull();
    const button = item.firstElementChild as HTMLElement;
    expect(button.dataset.buildState).toBe("locked");

    owned.add(site);
    recentlyUpdatedTiles.mockReturnValueOnce([site]);
    display.tick();
    await display.updateComplete;
    expect(button.dataset.buildState).toBe("poor");
    button.click();
    expect(c.uiState.ghostStructure).toBeNull();

    gold = 2_000_000n;
    display.tick();
    await display.updateComplete;
    expect(button.dataset.buildState).toBe("ready");
    button.click();
    expect(c.uiState.ghostStructure).toBe(UnitType.Throne);
    c.move();
    await flush();
    c.frame();
    expect(c.view.updateGhostPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ ghostType: UnitType.Throne, canBuild: true }),
    );
    c.rightClick();
    expect(c.uiState.ghostStructure).toBeNull();
    expect(c.view.updateGhostPreview).toHaveBeenLastCalledWith(null);
    expect(c.contextMenu).not.toHaveBeenCalled();
    await display.updateComplete;

    button.click();
    expect(c.uiState.ghostStructure).toBe(UnitType.Throne);
    c.move();
    await flush();
    c.bus.emit(new MouseUpEvent(c.x, c.y));
    await flush();
    expect(c.build).toHaveBeenCalledWith(
      new BuildUnitIntentEvent(UnitType.Throne, site),
    );

    owned.delete(site);
    recentlyUpdatedTiles.mockReturnValueOnce([site]);
    display.tick();
    await display.updateComplete;
    expect(button.dataset.buildState).toBe("locked");
  },
);
