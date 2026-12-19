import {
  Difficulty,
  GameMapSize,
  GameMapType,
  GameMode,
  GameType,
} from "@openfront/engine-api/game/GameTypes";
import type {
  GameConfig,
  GameConfigPatch,
} from "@openfront/engine-api/Schemas";
import { KING_OF_THE_HILL_MAPS } from "@openfront/engine-lib/game/KingOfTheHill";
import { EventBus } from "@openfront/shared/EventBus";
import { LobbyInfoEvent } from "@openfront/shared/WireSchemas";
import { render } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const presenceMocks = vi.hoisted(() => ({
  isAvailable: vi.fn(() => false),
  openInviteDialog: vi.fn(async () => true),
}));

// The desktop bridge is absent in a browser and in jsdom. Mocking the module
// lets each test state which shell it is running in, which is the only thing
// the invite button is gated on.
vi.mock("../../src/client/DesktopPresence", () => ({
  desktopPresence: {
    isAvailable: presenceMocks.isAvailable,
    openInviteDialog: presenceMocks.openInviteDialog,
    set: vi.fn(),
    consumePendingInvite: vi.fn(async () => null),
    subscribeInvites: vi.fn(() => () => undefined),
  },
}));

import { ClientEnv } from "../../src/client/ClientEnv";
import type {
  GameConfigSettings,
  ToggleOptionConfig,
} from "../../src/client/components/GameConfigSettings";
import type { MapDisplay } from "../../src/client/components/map/MapDisplay";
import { MapPicker } from "../../src/client/components/map/MapPicker";
import { HostLobbyModal } from "../../src/client/HostLobbyModal";
import { SendSpectateEvent } from "../../src/client/LobbyEvents";
import {
  type LobbyPresetConfig,
  LobbyPresetConfigSchema,
} from "../../src/client/LobbyPresets";
import { notableLobbySettings } from "../../src/client/utilities/LobbySettingsSummary";
import { translateText } from "../../src/client/Utils";

// The host holds the lobby code and decides who joins, so they are the player
// most likely to want this — and they were the one surface the button missed
// when it first shipped, because it lived inline in JoinLobbyModal. The
// gating and wiring are pinned here; whether Steam's dialog actually renders
// needs a packaged build, per OPE-200's acceptance criterion.
describe("HostLobbyModal Steam invite button", () => {
  const INVITE = "[data-test-invite-friends]";
  const COPY = "copy-button";

  function renderHeader(modal: HostLobbyModal): HTMLElement {
    const container = document.createElement("div");
    render(
      (
        modal as unknown as { renderHeaderSlot(): unknown }
      ).renderHeaderSlot() as never,
      container,
    );
    return container;
  }

  function hostModal(): HostLobbyModal {
    const modal = new HostLobbyModal();
    (modal as unknown as { lobbyId: string }).lobbyId = "ABCD1234";
    return modal;
  }

  beforeEach(() => {
    presenceMocks.isAvailable.mockReset().mockReturnValue(false);
    presenceMocks.openInviteDialog.mockReset().mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is absent in a browser, leaving the copy button alone", () => {
    presenceMocks.isAvailable.mockReturnValue(false);
    const header = renderHeader(hostModal());

    expect(header.querySelector(INVITE)).toBeNull();
    expect(header.querySelector(COPY)).not.toBeNull();
  });

  // createLobby() assigns lobbyId asynchronously and this modal renders before
  // it lands. A button live in that window has no shadow lobby behind it, so
  // the invite would silently no-op.
  it("is absent until the lobby id lands, even on the desktop shell", () => {
    presenceMocks.isAvailable.mockReturnValue(true);
    const modal = new HostLobbyModal();

    expect(renderHeader(modal).querySelector(INVITE)).toBeNull();
  });

  it("appears beside the copy button on the desktop shell", () => {
    presenceMocks.isAvailable.mockReturnValue(true);
    const header = renderHeader(hostModal());

    expect(header.querySelector(INVITE)).not.toBeNull();
    expect(header.querySelector(COPY)).not.toBeNull();
  });

  it("opens the Steam invite dialog when clicked", () => {
    presenceMocks.isAvailable.mockReturnValue(true);
    const button =
      renderHeader(hostModal()).querySelector<HTMLButtonElement>(INVITE);

    button?.click();

    expect(presenceMocks.openInviteDialog).toHaveBeenCalledOnce();
  });
});

describe("HostLobbyModal KOTH map selection", () => {
  it("returns to World in the regular picker after turning KOTH off", async () => {
    const modal = new HostLobbyModal();
    const state = modal as unknown as {
      selectedMap: GameMapType;
      useRandomMap: boolean;
      handleConfigOptionToggleChanged(event: Event): void;
      handleMapSelection(map: GameMapType): Promise<void>;
      loadNationCount(): Promise<void>;
      constructUrl(): Promise<string>;
      updateLobbyHistory(url: string): void;
    };
    state.selectedMap = GameMapType.Europe;
    vi.spyOn(state, "loadNationCount").mockResolvedValue(undefined);
    vi.spyOn(state, "constructUrl").mockResolvedValue("http://localhost/");
    vi.spyOn(state, "updateLobbyHistory").mockImplementation(() => {});
    let lastConfig: GameConfigPatch | undefined;
    modal.addEventListener("update-game-config", (event) => {
      lastConfig = (event as CustomEvent<{ config: GameConfigPatch }>).detail
        .config;
    });
    const toggleKoth = (checked: boolean) => {
      state.handleConfigOptionToggleChanged(
        new CustomEvent("option-toggle-changed", {
          detail: { labelKey: "king_of_the_hill.name", checked },
        }),
      );
    };

    toggleKoth(true);
    await state.handleMapSelection(GameMapType.IrishSea);
    await vi.waitFor(() => {
      expect(lastConfig).toMatchObject({
        kingOfTheHill: true,
        gameMap: GameMapType.IrishSea,
      });
    });

    toggleKoth(false);
    await vi.waitFor(() => {
      expect(lastConfig).toMatchObject({
        kingOfTheHill: false,
        gameMap: GameMapType.World,
      });
    });

    const picker = new MapPicker();
    picker.selectedMap = state.selectedMap;
    picker.useRandomMap = state.useRandomMap;
    const container = document.createElement("div");
    render(picker.render(), container);
    const cards = [...container.querySelectorAll<MapDisplay>("map-display")];
    expect(cards.find((card) => card.selected)?.mapKey).toBe("World");
    expect(cards.some((card) => card.mapKey === "IrishSea")).toBe(false);
  });
});

describe("HostLobbyModal disableClanTags", () => {
  type HostLobbyModalTestAccess = {
    gameMode: GameMode;
    disableClanTags: boolean;
    lobbyId: string;
    renderBody(): unknown;
    putGameConfig(): Promise<void>;
    handleConfigOptionToggleChanged(e: Event): void;
    exportPresetConfig(): LobbyPresetConfig;
    importPresetConfig(config: LobbyPresetConfig): Promise<void>;
    loadNationCount(): Promise<void>;
    handleLobbyInfo(event: LobbyInfoEvent): void;
    onClose(): void;
  };

  function access(modal: HostLobbyModal): HostLobbyModalTestAccess {
    return modal as unknown as HostLobbyModalTestAccess;
  }

  function renderSettingsToggles(modal: HostLobbyModal): ToggleOptionConfig[] {
    const container = document.createElement("div");
    render(access(modal).renderBody() as never, container);
    const settingsEl = container.querySelector(
      "game-config-settings",
    ) as GameConfigSettings | null;
    expect(settingsEl?.settings).toBeDefined();
    return settingsEl!.settings!.options.toggles;
  }

  function makeGameConfig(overrides: Partial<GameConfig> = {}): GameConfig {
    return {
      gameMap: GameMapType.World,
      difficulty: Difficulty.Easy,
      donateGold: true,
      donateTroops: true,
      gameType: GameType.Private,
      gameMode: GameMode.Team,
      gameMapSize: GameMapSize.Normal,
      nations: "default",
      bots: 400,
      infiniteGold: false,
      infiniteTroops: false,
      instantBuild: false,
      randomSpawn: false,
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.spyOn(ClientEnv, "gamePath").mockImplementation((id) => `/w0/${id}`);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hides host_modal.disable_clan_tags in FFA mode and shows it in Team mode", () => {
    const modal = new HostLobbyModal();

    access(modal).gameMode = GameMode.FFA;
    const ffaToggle = renderSettingsToggles(modal).find(
      (t: ToggleOptionConfig) => t.labelKey === "host_modal.disable_clan_tags",
    );
    expect(ffaToggle).toBeDefined();
    expect(ffaToggle?.hidden).toBe(true);

    access(modal).gameMode = GameMode.Team;
    const teamToggle = renderSettingsToggles(modal).find(
      (t: ToggleOptionConfig) => t.labelKey === "host_modal.disable_clan_tags",
    );
    expect(teamToggle).toBeDefined();
    expect(teamToggle?.hidden).toBe(false);
  });

  it("sends disableClanTags: true in Team mode and false in FFA mode via putGameConfig", async () => {
    const modal = new HostLobbyModal();
    access(modal).lobbyId = "ABCD1234";

    const dispatched: GameConfigPatch[] = [];
    modal.addEventListener("update-game-config", (e: Event) => {
      const detail = (e as CustomEvent<{ config: GameConfigPatch }>).detail;
      dispatched.push(detail.config);
    });

    access(modal).gameMode = GameMode.Team;
    access(modal).handleConfigOptionToggleChanged(
      new CustomEvent("option-toggle-changed", {
        detail: {
          labelKey: "host_modal.disable_clan_tags",
          checked: true,
        },
      }),
    );

    await vi.waitFor(() => {
      expect(dispatched).toHaveLength(1);
    });
    expect(dispatched[0]?.disableClanTags).toBe(true);

    access(modal).gameMode = GameMode.FFA;
    await access(modal).putGameConfig();

    expect(dispatched).toHaveLength(2);
    expect(dispatched[1]?.disableClanTags).toBe(false);
  });

  it("preserves disableClanTags across preset export/import and resets on close", async () => {
    const source = new HostLobbyModal();
    access(source).gameMode = GameMode.Team;
    access(source).disableClanTags = true;

    const exported = access(source).exportPresetConfig();
    expect(exported.disableClanTags).toBe(true);
    expect(LobbyPresetConfigSchema.parse(exported).disableClanTags).toBe(true);

    const target = new HostLobbyModal();
    access(target).lobbyId = "WXYZ5678";
    vi.spyOn(access(target), "loadNationCount").mockResolvedValue();

    const dispatched: GameConfigPatch[] = [];
    target.addEventListener("update-game-config", (e: Event) => {
      const detail = (e as CustomEvent<{ config: GameConfigPatch }>).detail;
      dispatched.push(detail.config);
    });

    await access(target).importPresetConfig(exported);

    expect(access(target).disableClanTags).toBe(true);
    expect(dispatched[dispatched.length - 1]?.disableClanTags).toBe(true);

    access(target).onClose();
    expect(access(target).disableClanTags).toBe(false);
  });

  it("keeps the preset's map and Throne toggle when the first lobby update arrives", async () => {
    const el = new HostLobbyModal();
    const modal = access(el);
    modal.lobbyId = "ABCD1234";
    const sent: GameConfigPatch[] = [];
    el.addEventListener("update-game-config", (event: Event) => {
      sent.push(
        (event as CustomEvent<{ config: GameConfigPatch }>).detail.config,
      );
    });
    let finishLoading!: () => void;
    const loading = new Promise<void>((resolve) => {
      finishLoading = resolve;
    });
    vi.spyOn(modal, "loadNationCount").mockReturnValue(loading);
    const preset = modal.importPresetConfig({
      ...modal.exportPresetConfig(),
      gameMap: GameMapType.Europe,
      kingOfTheHill: false,
      gameMode: GameMode.FFA,
      disableClanTags: undefined,
    });
    modal.handleLobbyInfo(
      new LobbyInfoEvent(
        {
          gameID: modal.lobbyId,
          serverTime: 0,
          gameConfig: makeGameConfig({
            gameMap: GameMapType.Luna,
            kingOfTheHill: true,
          }),
        },
        "host0000",
      ),
    );
    finishLoading();
    await preset;

    expect(modal.gameMode).toBe(GameMode.FFA);
    expect(sent).toEqual([
      expect.objectContaining({
        gameMap: GameMapType.Europe,
        kingOfTheHill: false,
        gameMode: GameMode.FFA,
      }),
    ]);
  });

  it("surfaces disable_clan_tags in notableLobbySettings only when Team mode and enabled", () => {
    const label = translateText("host_modal.disable_clan_tags");
    const enabled = translateText("common.enabled");

    const teamEnabled = notableLobbySettings(
      makeGameConfig({ gameMode: GameMode.Team, disableClanTags: true }),
      null,
    );
    expect(teamEnabled).toContainEqual({ label, value: enabled });

    const teamDisabled = notableLobbySettings(
      makeGameConfig({ gameMode: GameMode.Team, disableClanTags: false }),
      null,
    );
    expect(teamDisabled.some((item) => item.label === label)).toBe(false);

    const ffaEnabled = notableLobbySettings(
      makeGameConfig({
        gameMode: GameMode.FFA,
        donateGold: false,
        donateTroops: false,
        disableClanTags: true,
      }),
      null,
    );
    expect(ffaEnabled.some((item) => item.label === label)).toBe(false);
  });

  it("shows a one-shot red toast when host receives clanOverflowBlocked and resets on close", () => {
    const modal = new HostLobbyModal();
    access(modal).lobbyId = "HOST1234";

    const messages: { message: string; color: string }[] = [];
    const onShowMessage = (e: Event) => {
      const detail = (e as CustomEvent<{ message: string; color: string }>)
        .detail;
      messages.push({ message: detail.message, color: detail.color });
    };
    window.addEventListener("show-message", onShowMessage);
    try {
      const deliver = (clanOverflowBlocked: boolean) => {
        access(modal).handleLobbyInfo(
          new LobbyInfoEvent(
            {
              gameID: "HOST1234",
              serverTime: 1_000,
              clients: [
                {
                  clientID: "host0000",
                  username: "Host",
                  clanTag: "CLAN",
                  spectator: clanOverflowBlocked || undefined,
                },
              ],
            },
            "host0000",
            [],
            clanOverflowBlocked,
          ),
        );
      };

      deliver(false);
      expect(messages).toHaveLength(0);

      deliver(true);
      expect(messages).toEqual([
        {
          message: translateText("private_lobby.clan_team_full"),
          color: "red",
        },
      ]);

      // Subsequent 1s lobby_info ticks while still blocked must not re-fire.
      deliver(true);
      expect(messages).toHaveLength(1);

      // Promotion out of overflow fires a green toast once.
      deliver(false);
      expect(messages).toHaveLength(2);
      expect(messages[1]).toEqual({
        message: translateText("private_lobby.clan_team_promoted"),
        color: "green",
      });
      deliver(false);
      expect(messages).toHaveLength(2);

      // Reset on close allows firing again in a later lobby.
      access(modal).onClose();
      access(modal).lobbyId = "HOST1234";
      deliver(true);
      expect(messages).toHaveLength(3);
    } finally {
      window.removeEventListener("show-message", onShowMessage);
    }
  });

  it("renders Play/Spectate toggle for the host, emits SendSpectateEvent, and respects clanOverflowBlocked", () => {
    const eventBus = new EventBus();
    const emitted: SendSpectateEvent[] = [];
    eventBus.on(SendSpectateEvent, (e) => emitted.push(e));

    const modal = new HostLobbyModal();
    modal.eventBus = eventBus;
    access(modal).lobbyId = "HOST1234";

    const deliverHost = (spectator: boolean, clanOverflowBlocked: boolean) => {
      (
        modal as unknown as {
          handleLobbyInfo: (e: LobbyInfoEvent) => void;
        }
      ).handleLobbyInfo(
        new LobbyInfoEvent(
          {
            gameID: "HOST1234",
            serverTime: 1_000,
            lobbyCreatorClientID: "host0000",
            clients: [
              {
                clientID: "host0000",
                username: "Host",
                clanTag: "CLAN",
                spectator: spectator || undefined,
              },
            ],
          },
          "host0000",
          [],
          clanOverflowBlocked,
        ),
      );
    };

    const renderToggle = () => {
      const box = document.createElement("div");
      render(
        (
          modal as unknown as { renderSpectateToggle(): unknown }
        ).renderSpectateToggle() as never,
        box,
      );
      return Array.from(box.querySelectorAll("button"));
    };

    // Seated host: Play is active/disabled, Spectate is enabled and emits SendSpectateEvent(true).
    deliverHost(false, false);
    let [playBtn, spectateBtn] = renderToggle();
    expect(playBtn.disabled).toBe(true);
    expect(spectateBtn.disabled).toBe(false);
    spectateBtn.click();
    expect(emitted.map((e) => e.spectator)).toEqual([true]);

    // Voluntary spectating host: Play is enabled and emits SendSpectateEvent(false).
    deliverHost(true, false);
    [playBtn, spectateBtn] = renderToggle();
    expect(playBtn.disabled).toBe(false);
    expect(spectateBtn.disabled).toBe(true);
    playBtn.click();
    expect(emitted.map((e) => e.spectator)).toEqual([true, false]);

    // Overflow-blocked host: Play is disabled with clan_team_full tooltip, Spectate stays clickable.
    deliverHost(true, true);
    [playBtn, spectateBtn] = renderToggle();
    expect(playBtn.disabled).toBe(true);
    expect(playBtn.getAttribute("title")).toBe(
      translateText("private_lobby.clan_team_full"),
    );
    expect(spectateBtn.disabled).toBe(false);
    spectateBtn.click();
    expect(emitted.map((e) => e.spectator)).toEqual([true, false, true]);

    // Solo spectating host has 0 seated players, so Start button stays disabled with waiting text.
    const body = document.createElement("div");
    render(
      (modal as unknown as { renderBody(): unknown }).renderBody() as never,
      body,
    );
    const startBtn = body.querySelector("o-button") as
      | (HTMLElement & { title?: string; disable?: boolean })
      | null;
    expect(startBtn).not.toBeNull();
    expect(startBtn?.title).toBe(translateText("host_modal.waiting"));
    expect(startBtn?.disable).toBe(true);
  });

  it("preserves Team mode when a returning host toggles disable_clan_tags on an existing Team lobby", async () => {
    const modal = new HostLobbyModal();
    access(modal).lobbyId = "TEAM1234";

    const dispatched: { gameMode?: GameMode; disableClanTags?: boolean }[] = [];
    modal.addEventListener("update-game-config", (e: Event) => {
      const cfg = (
        e as CustomEvent<{
          config: { gameMode?: GameMode; disableClanTags?: boolean };
        }>
      ).detail.config;
      dispatched.push(cfg);
    });

    // Returning host attaches to an existing Team lobby (initial gameMode defaults to FFA)
    access(modal).handleLobbyInfo(
      new LobbyInfoEvent(
        {
          gameID: "TEAM1234",
          serverTime: 1_000,
          gameConfig: makeGameConfig({
            gameMode: GameMode.Team,
            playerTeams: 2,
          }),
        },
        "host0000",
      ),
    );

    (
      modal as unknown as {
        handleConfigOptionToggleChanged(e: Event): void;
      }
    ).handleConfigOptionToggleChanged(
      new CustomEvent("toggle-changed", {
        detail: { labelKey: "host_modal.disable_clan_tags", checked: true },
      }),
    );
    await new Promise((r) => setTimeout(r, 0));

    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].gameMode).toBe(GameMode.Team);
    expect(dispatched[0].disableClanTags).toBe(true);
  });
});

// A custom map picked while a stock pick is still loading wins: the stock
// pick's config must not name its map (the server would drop the custom map).
describe("HostLobbyModal stock and custom map picks", () => {
  type Access = {
    lobbyId: string;
    selectedMap: GameMapType;
    compactMap: boolean;
    randomSpawn: boolean;
    nations: number;
    defaultNationCount: number;
    mapLoader: unknown;
    customMap: unknown;
    pendingCustomMap: unknown;
    customMapPicks: number;
    loadNationCount(): Promise<void>;
    handleMapSelection(map: GameMapType): Promise<void>;
    handleConfigOptionToggleChanged(event: Event): void;
    handleCompactMapChange(value: boolean): void;
    handleRandomSpawnChange(value: boolean): void;
    handleNationsChange(event: Event): void;
    exportPresetConfig(): LobbyPresetConfig;
    importPresetConfig(config: LobbyPresetConfig): Promise<void>;
  };
  const MAP = { id: "MAP00001", version: 2, hash: "cd".repeat(32) };

  function hostModal(): { modal: Access; sent: GameConfigPatch[] } {
    const el = new HostLobbyModal();
    const modal = el as unknown as Access;
    modal.lobbyId = "ABCD1234";
    modal.mapLoader = {
      getMapData: () => ({
        manifest: async () => ({ nations: new Array(16).fill({}) }),
      }),
    };
    const sent: GameConfigPatch[] = [];
    el.addEventListener("update-game-config", (e: Event) => {
      sent.push((e as CustomEvent<{ config: GameConfigPatch }>).detail.config);
    });
    return { modal, sent };
  }

  beforeEach(() => {
    vi.spyOn(ClientEnv, "gamePath").mockImplementation((id) => `/w0/${id}`);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends the stock map even while lobby info still has the custom one", async () => {
    const { modal, sent } = hostModal();
    vi.spyOn(modal, "loadNationCount").mockImplementation(async () => {
      // Lobby info from before the server saw the stock pick.
      modal.customMap = MAP;
    });
    await modal.handleMapSelection(GameMapType.Africa);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].gameMap).toBe(GameMapType.Africa);
  });

  it("leaves the map alone when a custom map is picked during a stock pick", async () => {
    const { modal, sent } = hostModal();
    vi.spyOn(modal, "loadNationCount").mockImplementation(async () => {
      // handleCustomMapPick finishing first.
      modal.customMapPicks++;
      modal.pendingCustomMap = MAP;
    });
    await modal.handleMapSelection(GameMapType.Africa);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].gameMap).toBeUndefined();
  });

  it("switches a custom map lobby to a supported map when enabling Throne Mode", async () => {
    const { modal, sent } = hostModal();
    modal.customMap = MAP;

    modal.handleConfigOptionToggleChanged(
      new CustomEvent("option-toggle-changed", {
        detail: { labelKey: "king_of_the_hill.name", checked: true },
      }),
    );

    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      gameMap: KING_OF_THE_HILL_MAPS[0],
      kingOfTheHill: true,
      nations: "default",
    });
  });

  it.each([
    { compactMap: false, sliderValue: 18 },
    { compactMap: true, sliderValue: 4 },
  ] as const)(
    "shows the eligible map default and accepts overrides in Throne Mode (compact: $compactMap)",
    async ({ compactMap, sliderValue }) => {
      const { modal, sent } = hostModal();
      modal.selectedMap = GameMapType.IrishSea;
      modal.compactMap = compactMap;
      modal.nations = 0;

      modal.handleConfigOptionToggleChanged(
        new CustomEvent("option-toggle-changed", {
          detail: { labelKey: "king_of_the_hill.name", checked: true },
        }),
      );

      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(modal.nations).toBe(sliderValue);
      expect(modal.defaultNationCount).toBe(sliderValue);
      expect(sent[0]).toMatchObject({
        gameMap: GameMapType.IrishSea,
        kingOfTheHill: true,
        nations: "default",
      });

      modal.handleNationsChange(
        new CustomEvent("nations-changed", { detail: { value: 2 } }),
      );
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1].nations).toBe(2);
      expect(modal.defaultNationCount).toBe(sliderValue);
    },
  );

  it("recalculates the Throne default when Random Spawn or Compact changes", async () => {
    const { modal, sent } = hostModal();
    modal.selectedMap = GameMapType.Sierpinski;
    modal.handleConfigOptionToggleChanged(
      new CustomEvent("option-toggle-changed", {
        detail: { labelKey: "king_of_the_hill.name", checked: true },
      }),
    );
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(modal.defaultNationCount).toBe(1);

    modal.handleRandomSpawnChange(true);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(modal.nations).toBe(9);
    expect(modal.defaultNationCount).toBe(9);

    modal.handleCompactMapChange(true);
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(modal.nations).toBe(2);
    expect(modal.defaultNationCount).toBe(2);
    expect(sent[2]).toMatchObject({
      gameMapSize: GameMapSize.Compact,
      randomSpawn: true,
      nations: "default",
    });

    modal.handleNationsChange(
      new CustomEvent("nations-changed", { detail: { value: 5 } }),
    );
    await vi.waitFor(() => expect(sent).toHaveLength(4));
    modal.handleRandomSpawnChange(false);
    await vi.waitFor(() => expect(sent).toHaveLength(5));
    expect(modal.defaultNationCount).toBe(0);
    expect(modal.nations).toBe(5);
    expect(sent[4].nations).toBe(5);
  });

  it.each([
    { choice: "disabled", value: 0, initialRandomSpawn: true },
    { choice: 2, value: 2, initialRandomSpawn: false },
  ] as const)(
    "preserves the Throne Nations choice $choice when it matches a new map default",
    async ({ choice, value, initialRandomSpawn }) => {
      const { modal, sent } = hostModal();
      modal.selectedMap = GameMapType.Sierpinski;
      modal.compactMap = true;
      modal.randomSpawn = initialRandomSpawn;
      modal.handleConfigOptionToggleChanged(
        new CustomEvent("option-toggle-changed", {
          detail: { labelKey: "king_of_the_hill.name", checked: true },
        }),
      );
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0].nations).toBe("default");
      expect(modal.defaultNationCount).not.toBe(value);

      modal.handleNationsChange(
        new CustomEvent("nations-changed", { detail: { value } }),
      );
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1].nations).toBe(choice);

      modal.handleRandomSpawnChange(!initialRandomSpawn);
      await vi.waitFor(() => expect(sent).toHaveLength(3));
      expect(modal.defaultNationCount).toBe(value);
      expect(sent[2].nations).toBe(choice);
      const preset = modal.exportPresetConfig();
      expect(preset.nations).toBe(choice);

      const restored = hostModal();
      await restored.modal.importPresetConfig(preset);
      expect(restored.sent[0].nations).toBe(choice);
      restored.modal.handleRandomSpawnChange(initialRandomSpawn);
      await vi.waitFor(() => expect(restored.sent).toHaveLength(2));
      expect(restored.modal.defaultNationCount).not.toBe(value);
      expect(restored.modal.nations).toBe(value);
      expect(restored.sent[1].nations).toBe(choice);
    },
  );

  // A scenario still downloading would otherwise replace the map on landing.
  it("drops a scenario picked in the panel when a custom map is picked", async () => {
    const el = new HostLobbyModal();
    const panel = document.createElement("scenario-picker-panel");
    const reset = vi.spyOn(panel, "reset");
    el.appendChild(panel);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 404 }),
    );

    await (
      el as unknown as { pickCustomMap(e: unknown): Promise<void> }
    ).pickCustomMap({ id: MAP.id, name: "M", description: "", version: 2 });

    expect(reset).toHaveBeenCalled();
  });
});

describe("HostLobbyModal nation counts", () => {
  type Access = {
    customMap: unknown;
    customMapPicks: number;
    defaultNationCount: number;
    mapLoader: unknown;
    loadNationCount(): Promise<void>;
  };
  const MAP = { id: "MAP00001", version: 2, hash: "cd".repeat(32) };

  function withManifest(nations: number, during: (m: Access) => void) {
    const modal = new HostLobbyModal() as unknown as Access;
    modal.mapLoader = {
      getMapData: () => ({
        manifest: async () => {
          during(modal);
          return { nations: Array.from({ length: nations }, () => ({})) };
        },
      }),
    };
    return modal;
  }

  it("applies a stock map's count though lobby info still names the custom map", async () => {
    const modal = withManifest(7, (m) => (m.customMap = MAP));
    await modal.loadNationCount();
    expect(modal.defaultNationCount).toBe(7);
  });

  it("drops a stock map's count once a custom map is picked", async () => {
    const modal = withManifest(7, (m) => {
      m.defaultNationCount = 20;
      m.customMapPicks++;
    });
    await modal.loadNationCount();
    expect(modal.defaultNationCount).toBe(20);
  });
});
