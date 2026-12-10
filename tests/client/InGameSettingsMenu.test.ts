import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  Difficulty,
  GameMapType,
  GameMode,
  GameType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { EventBus } from "@openfront/shared/EventBus";
import type { GraphicsSettingsModal } from "../../src/client/components/GraphicsSettingsModal";
import { gamePortal } from "../../src/client/GamePortal";
import {
  SettingsModal,
  ShowSettingsModalEvent,
} from "../../src/client/hud/layers/SettingsModal";
import { AlternateViewEvent } from "../../src/client/InputHandler";
import "../../src/client/UserSettingModal";
import { PauseGameIntentEvent } from "../../src/client/Transport";
import type { UserSettingModal } from "../../src/client/UserSettingModal";
import { UserSettings } from "../../src/client/UserSettings";
import { applyReducedMotion } from "../../src/client/utilities/ReducedMotion";

type TestMenu = SettingsModal & { updateComplete: Promise<unknown> };
type TestSettings = UserSettingModal & {
  updateComplete: Promise<unknown>;
  activeTab: string;
  setActiveTab(key: string): void;
  modalConfig(): { tabs?: { key: string; label: string }[] };
};

describe("in-game menu opens the shared settings modal", () => {
  let eventBus: EventBus;
  let menu: TestMenu;
  let settings: TestSettings;
  let pauses: boolean[];
  let gameplayStop: ReturnType<typeof vi.spyOn>;
  let gameplayStart: ReturnType<typeof vi.spyOn>;

  async function settle() {
    await menu.updateComplete;
    await settings.updateComplete;
  }

  beforeEach(async () => {
    document.body.innerHTML = "";
    localStorage.clear();
    gameplayStop = vi
      .spyOn(gamePortal, "gameplayStop")
      .mockImplementation(async () => {});
    gameplayStart = vi
      .spyOn(gamePortal, "gameplayStart")
      .mockImplementation(async () => {});

    menu = document.createElement("settings-modal") as TestMenu;
    document.body.appendChild(menu);
    // Mirrors index.html: the in-game instance is mounted next to the HUD, and
    // GameRenderer hands it the bus.
    settings = document.createElement("user-setting") as TestSettings;
    settings.id = "game-settings";
    document.body.appendChild(settings);

    eventBus = new EventBus();
    pauses = [];
    eventBus.on(PauseGameIntentEvent, (e) => pauses.push(e.paused));
    menu.eventBus = eventBus;
    menu.init();
    await settle();
  });

  // Both elements are removed by the global DOM teardown in
  // tests/domTeardown.ts, which runs after this hook.
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Open the menu the way GameRightSidebar does in a single-player game. */
  async function openMenu() {
    eventBus.emit(new ShowSettingsModalEvent(true, true, false));
    await settle();
  }

  const openSettingsRow = () =>
    menu.querySelector<HTMLElement>("[data-open-settings]");

  it("hands off to #game-settings without touching the pause", async () => {
    await openMenu();
    expect(openSettingsRow()).not.toBeNull();
    expect(pauses).toEqual([true]);

    openSettingsRow()!.click();
    await settle();

    // Menu hidden, settings open, pause untouched.
    expect(menu.querySelector("[data-open-settings]")).toBeNull();
    expect(settings.isOpen()).toBe(true);
    expect(settings.activeTab).toBe("gameplay");
    expect(pauses).toEqual([true]);
  });

  it("reaches Graphics from the in-game instance, without changing the landing tab", async () => {
    await openMenu();
    openSettingsRow()!.click();
    await settle();

    // The in-game entry point still lands on Gameplay...
    expect(settings.activeTab).toBe("gameplay");
    expect(settings.querySelector("graphics-preset-selector")).toBeNull();

    // ...and Graphics is a tab the player can reach from there.
    expect(settings.modalConfig().tabs?.map((t) => t.key)).toContain(
      "graphics",
    );
    settings.setActiveTab("graphics");
    await settle();

    expect(settings.activeTab).toBe("graphics");
    expect(settings.querySelector("graphics-preset-selector")).not.toBeNull();
    expect(
      settings.querySelector("#performance-overlay-toggle"),
    ).not.toBeNull();
  });

  it("reopens the menu when the settings modal closes", async () => {
    await openMenu();
    openSettingsRow()!.click();
    await settle();

    settings.close();
    await settle();

    expect(settings.isOpen()).toBe(false);
    expect(openSettingsRow()).not.toBeNull();
    expect(pauses).toEqual([true]);
  });

  it("emits exactly one pause and one resume across the whole round trip", async () => {
    await openMenu();
    openSettingsRow()!.click();
    await settle();
    settings.close();
    await settle();

    // Closing the menu itself is what finally releases the pause.
    menu.closeModal();
    await settle();

    expect(pauses).toEqual([true, false]);
    expect(gameplayStop).toHaveBeenCalledTimes(1);
    expect(gameplayStart).toHaveBeenCalledTimes(1);
  });

  it("returns to the menu when the settings modal is dismissed with Escape", async () => {
    await openMenu();
    openSettingsRow()!.click();
    await settle();

    // The menu's own window keydown handler was registered first and must not
    // act on this keystroke — it is not visible.
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await Promise.resolve();
    await settle();

    expect(settings.isOpen()).toBe(false);
    expect(openSettingsRow()).not.toBeNull();
    expect(pauses).toEqual([true]);
  });

  it("offers direct Graphics access alongside the shared settings", async () => {
    await openMenu();

    expect(menu.querySelectorAll("[data-open-settings]")).toHaveLength(1);
    expect(menu.querySelectorAll("[data-open-graphics]")).toHaveLength(1);
  });

  it("opens the graphics panel directly and preserves the pause through Escape", async () => {
    await openMenu();
    menu.querySelector<HTMLButtonElement>("[data-open-graphics]")!.click();
    await settle();
    const panel = settings.querySelector<GraphicsSettingsModal>(
      "graphics-settings-modal",
    )!;
    await panel.updateComplete;
    expect(panel.isOpen()).toBe(true);
    expect(settings.isOpen()).toBe(false);
    expect(menu.open).toBe(false);
    expect(panel.querySelector("#name-scale-slider")).not.toBeNull();
    expect(pauses).toEqual([true]);

    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await Promise.resolve();
    await settle();
    expect(panel.isOpen()).toBe(false);
    expect(menu.open).toBe(true);
    expect(pauses).toEqual([true]);
    menu.closeModal();
    expect(pauses).toEqual([true, false]);
  });

  it("ignores reopening the menu while the graphics panel is open", async () => {
    await openMenu();
    menu.querySelector<HTMLButtonElement>("[data-open-graphics]")!.click();
    await settle();
    const panel = settings.querySelector<GraphicsSettingsModal>(
      "graphics-settings-modal",
    )!;
    await panel.updateComplete;

    eventBus.emit(new ShowSettingsModalEvent(true, true, true));
    await settle();
    expect(menu.open).toBe(false);
    expect(panel.isOpen()).toBe(true);

    panel.close();
    await settle();
    expect(menu.open).toBe(true);
    menu.closeModal();
    expect(pauses).toEqual([true, false]);
  });

  it("keeps layer updates live from the graphics panel", async () => {
    settings.mapLayers = [{ id: "forest", placement: "land", alpha: 0.8 }];
    const visibility = vi.fn();
    settings.onLayerVisibilityChange = visibility;
    await openMenu();
    menu.querySelector<HTMLButtonElement>("[data-open-graphics]")!.click();
    const panel = settings.querySelector<GraphicsSettingsModal>(
      "graphics-settings-modal",
    )!;
    await panel.updateComplete;
    await new Promise((resolve) => setTimeout(resolve, 0));
    visibility.mockClear();
    panel
      .querySelector("#map-layer-forest-toggle")!
      .dispatchEvent(new Event("change", { bubbles: true }));
    expect(visibility).toHaveBeenCalledExactlyOnceWith("forest", false);
    expect(new UserSettings().graphicsOverrides().mapLayerVisibility).toEqual({
      forest: false,
    });
    panel.close();
  });

  it("returns from the panel to the shared Graphics tab before returning to the menu", async () => {
    await openMenu();
    openSettingsRow()!.click();
    await settle();
    settings.setActiveTab("graphics");
    await settle();
    settings
      .querySelector<HTMLButtonElement>("[data-open-graphics-panel]")!
      .click();
    await settle();
    const panel = settings.querySelector<GraphicsSettingsModal>(
      "graphics-settings-modal",
    )!;
    await panel.updateComplete;
    expect(panel.isOpen()).toBe(true);
    expect(settings.isOpen()).toBe(false);
    expect(menu.open).toBe(false);
    panel.close();
    await settle();
    expect(settings.isOpen()).toBe(true);
    expect(settings.activeTab).toBe("graphics");
    expect(menu.open).toBe(false);
    settings.close();
    await settle();
    expect(menu.open).toBe(true);
    expect(pauses).toEqual([true]);
  });

  it("keeps the menu available if the shared settings instance is missing", async () => {
    settings.remove();
    await openMenu();
    menu.querySelector<HTMLButtonElement>("[data-open-graphics]")!.click();
    await menu.updateComplete;
    expect(menu.open).toBe(true);
    expect(pauses).toEqual([true]);
  });

  it("reaches the advanced graphics options through the shared modal", async () => {
    await openMenu();
    openSettingsRow()!.click();
    await settle();

    settings.setActiveTab("graphics");
    await settle();
    settings
      .querySelector<HTMLButtonElement>("[data-open-graphics-panel]")!
      .click();
    await settle();

    // A sample from each storage section the old modal wrote.
    expect(settings.querySelector("#territory-alpha-slider")).not.toBeNull();
    expect(settings.querySelector("#ocean-color-picker")).not.toBeNull();
    expect(settings.querySelector("#classic-icons-toggle")).not.toBeNull();
  });

  it("keeps the menu open when #game-settings is missing", async () => {
    // A shell running a client build without the element must not strand the
    // player with neither a menu nor settings.
    settings.remove();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await openMenu();

    openSettingsRow()!.click();
    await menu.updateComplete;

    expect(openSettingsRow()).not.toBeNull();
    expect(warn).toHaveBeenCalled();
    expect(pauses).toEqual([true]);
  });

  it("toggles the terrain view with a switch that shows its state", async () => {
    const views: boolean[] = [];
    eventBus.on(AlternateViewEvent, (e) => views.push(e.alternateView));
    await openMenu();
    const terrain = () =>
      menu.querySelector<HTMLButtonElement>("[data-toggle-terrain]")!;
    expect(terrain().getAttribute("role")).toBe("switch");
    expect(terrain().getAttribute("aria-checked")).toBe("false");

    terrain().click();
    await settle();
    expect(views).toEqual([true]);
    expect(terrain().getAttribute("aria-checked")).toBe("true");

    terrain().click();
    await settle();
    expect(views).toEqual([true, false]);
    expect(terrain().getAttribute("aria-checked")).toBe("false");
  });

  it("is a dialog named by its title", async () => {
    await openMenu();
    const dialog = menu.querySelector('[role="dialog"]')!;
    const title = document.getElementById(
      dialog.getAttribute("aria-labelledby")!,
    );
    expect(title?.textContent?.trim()).toBe("user_setting.game_menu_title");
  });

  it("closes from the header's close button and releases the pause", async () => {
    await openMenu();
    menu
      .querySelector<HTMLButtonElement>('[aria-label="common.close"]')!
      .click();
    await settle();

    expect(menu.open).toBe(false);
    expect(pauses).toEqual([true, false]);
  });

  const publicFfa = {
    gameMap: GameMapType.World,
    gameType: GameType.Public,
    gameMode: GameMode.FFA,
    difficulty: Difficulty.Medium,
    nations: "default",
    bots: 400,
    donateGold: false,
    donateTroops: false,
  } as GameConfig;
  const modifierTags = () =>
    [...menu.querySelectorAll("[data-modifier-tags] span")].map(
      (tag) => tag.textContent,
    );

  it("shows the game's modifiers", async () => {
    menu.gameConfig = {
      ...publicFfa,
      randomSpawn: true,
      nations: 5,
      publicGameModifiers: { isCrowded: true, isRandomSpawn: true },
    };
    menu.mapNationCount = 10;
    await openMenu();

    expect(modifierTags()).toEqual([
      "host_modal.crowded",
      "game_settings.random_spawn",
      "game_settings.nations: 5",
    ]);
  });

  it("shows the disabled units and host cheats with the modifiers", async () => {
    menu.gameConfig = {
      ...publicFfa,
      gameType: GameType.Private,
      difficulty: Difficulty.Easy,
      disabledUnits: [UnitType.City, UnitType.MIRV],
      hostCheats: { infiniteTroops: true, goldMultiplier: 3 },
    };
    await openMenu();

    const texts = (selector: string) =>
      [...menu.querySelectorAll(`[data-game-modifiers] ${selector} span`)].map(
        (tag) => tag.textContent,
      );
    expect(menu.querySelector("[data-modifier-tags]")).toBeNull();
    expect(texts("[data-disabled-units]")).toEqual([
      "unit_type.city",
      "unit_type.mirv",
    ]);
    expect(texts("[data-host-cheats]")).toEqual([
      "game_settings.infinite_troops",
      "game_settings.gold_multiplier: x3",
    ]);
  });

  it("leaves the modifiers out of a game without any", async () => {
    menu.gameConfig = publicFfa;
    await openMenu();

    expect(menu.querySelector("[data-game-modifiers]")).toBeNull();
  });

  describe("closing the modifiers", () => {
    const userSettings = new UserSettings();

    afterEach(() => {
      userSettings.setReduceMotion(null);
      applyReducedMotion(userSettings);
      document.documentElement.classList.remove("reduce-motion");
    });

    async function clickOpenSummary() {
      // Disabled units put the modifiers in the phone's accordion.
      menu.gameConfig = { ...publicFfa, disabledUnits: [UnitType.City] };
      await openMenu();
      const details = menu.querySelector<HTMLDetailsElement>(
        "details[data-game-modifiers]",
      )!;
      expect(details.open).toBe(true);
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      details.querySelector("summary")!.dispatchEvent(click);
      return { details, click };
    }

    it("folds them away, then closes on the transition's end", async () => {
      const { details, click } = await clickOpenSummary();
      // A phone, where the accordion stays shut (jsdom has no matchMedia, so
      // the menu takes itself for a desktop, which keeps them open).
      Object.defineProperty(menu, "isDesktop", { get: () => false });
      expect(click.defaultPrevented).toBe(true);
      expect(details.classList).toContain("is-closing");
      expect(details.open).toBe(true);

      // jsdom has no TransitionEvent: an Event that carries its propertyName.
      const end = (propertyName: string) =>
        Object.assign(new Event("transitionend"), { propertyName });
      const wrapper = details.querySelector(".details-grid-wrapper")!;
      wrapper.dispatchEvent(end("opacity"));
      expect(details.open).toBe(true);
      wrapper.dispatchEvent(end("grid-template-rows"));
      expect(details.classList).not.toContain("is-closing");
      expect(details.open).toBe(false);
    });

    it("closes at once with Reduce motion on, whatever the system says", async () => {
      userSettings.setReduceMotion(true);
      applyReducedMotion(userSettings);
      const { details, click } = await clickOpenSummary();
      expect(click.defaultPrevented).toBe(false);
      expect(details.classList).not.toContain("is-closing");
    });
  });
});
