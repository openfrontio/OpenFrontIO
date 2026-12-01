import { render } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";

// The desktop bridge is absent in jsdom; mock it like HostLobbyModal.test.ts.
vi.mock("../../src/client/DesktopPresence", () => ({
  desktopPresence: {
    isAvailable: vi.fn(() => false),
    openInviteDialog: vi.fn(async () => true),
    set: vi.fn(),
    consumePendingInvite: vi.fn(async () => null),
    subscribeInvites: vi.fn(() => () => undefined),
  },
}));

// The lobby lists' name and thumbnail, answered without the API.
vi.mock("../../src/client/scenario/ScenarioName", () => ({
  publishedScenarioName: vi.fn(
    (_id: string, _onLoaded: () => void): string | undefined => "Europe 1939",
  ),
  scenarioThumbnailUrl: vi.fn((id: string, v: number) => `/thumbs/${id}/${v}`),
}));

import { CustomGameMap, GameMode } from "@openfront/engine-api/game/GameTypes";
import { LobbyInfoEvent, PublicGameInfo } from "@openfront/shared/WireSchemas";
import { DetailedGameViewModal } from "../../src/client/components/DetailedGameViewModal";
import type { ListLobbyDialog } from "../../src/client/components/ListLobbyDialog";
import { mapAspectRatios } from "../../src/client/components/LobbyCard";
import { GameModeSelector } from "../../src/client/GameModeSelector";
import { HostLobbyModal } from "../../src/client/HostLobbyModal";
import { JoinLobbyModal } from "../../src/client/JoinLobbyModal";
import { SendSetLobbyScenarioEvent } from "../../src/client/LobbyEvents";
import {
  publishedScenarioName,
  scenarioThumbnailUrl,
} from "../../src/client/scenario/ScenarioName";
import { testGameConfig } from "../util/Wire";

const LOBBY = "ABCD1234";
const SCENARIO = {
  id: "abcdefghijklmnopqrstuv",
  version: 3,
  hash: "f".repeat(64),
};

function client(clientID: string, spectator = false) {
  return { clientID, username: clientID, spectator };
}

function chosen(nations: string[]) {
  return new CustomEvent("choose-scenario", {
    detail: {
      id: SCENARIO.id,
      version: SCENARIO.version,
      bundle: { header: { hash: SCENARIO.hash } },
      nations: nations.map((id) => ({
        id,
        name: id,
        flag: null,
        playable: true,
      })),
    },
  });
}

describe("HostLobbyModal scenario", () => {
  afterEach(() => vi.restoreAllMocks());

  function host(clients = [client("host")]) {
    const modal = new HostLobbyModal() as any;
    modal.lobbyId = LOBBY;
    modal.clients = clients;
    const emit = vi.fn();
    modal.eventBus = { emit };
    const toasts: string[] = [];
    window.addEventListener("show-message", (e) =>
      toasts.push((e as CustomEvent).detail.message),
    );
    return { modal, emit, toasts };
  }

  it("sets the chosen scenario on the lobby", () => {
    const { modal, emit } = host();
    modal.chooseScenario(chosen(["fr", "it"]));
    expect(emit).toHaveBeenCalledTimes(1);
    const event = emit.mock.calls[0][0];
    expect(event).toBeInstanceOf(SendSetLobbyScenarioEvent);
    expect(event.scenario).toEqual({ ...SCENARIO, nations: ["fr", "it"] });
  });

  it("shows the picked scenario until lobby info has it", () => {
    vi.useFakeTimers();
    try {
      const { modal } = host();
      modal.chooseScenario(chosen(["fr", "it"]));
      expect(modal.shownScenario()).toEqual(SCENARIO);

      modal.handleLobbyInfo(
        new LobbyInfoEvent(
          { gameID: LOBBY, clients: [], scenario: SCENARIO } as any,
          "host",
        ),
      );
      vi.advanceTimersByTime(60_000);
      expect(modal.pendingScenario).toBeNull();
      expect(modal.shownScenario()).toEqual(SCENARIO);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the picked scenario if lobby info never has it", () => {
    vi.useFakeTimers();
    try {
      const { modal } = host();
      modal.chooseScenario(chosen(["fr", "it"]));
      // The server refused it without a word: lobby info keeps saying none.
      modal.handleLobbyInfo(
        new LobbyInfoEvent({ gameID: LOBBY, clients: [] } as any, "host"),
      );
      expect(modal.shownScenario()).toEqual(SCENARIO);

      vi.advanceTimersByTime(10_000);
      expect(modal.shownScenario()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a scenario with fewer nations than seated players", () => {
    const { modal, emit, toasts } = host([
      client("host"),
      client("b"),
      client("c"),
      client("watcher", true),
    ]);
    modal.chooseScenario(chosen(["fr", "it"]));
    expect(emit).not.toHaveBeenCalled();
    expect(toasts[toasts.length - 1]).toContain(
      "scenario_picker.lobby_too_many_players",
    );

    modal.chooseScenario(chosen(["fr", "it", "es"]));
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("refuses a scenario with one playable nation", () => {
    const { modal, emit, toasts } = host();
    modal.chooseScenario(chosen(["fr"]));
    expect(emit).not.toHaveBeenCalled();
    expect(toasts[toasts.length - 1]).toContain(
      "scenario_picker.lobby_too_few_nations",
    );
  });

  it("refuses a scenario when lobby info says the lobby is a team game", () => {
    const { modal, emit, toasts } = host();
    // A host back at its lobby (?host): the mode setting is still FFA.
    modal.handleLobbyInfo(
      new LobbyInfoEvent(
        {
          gameID: LOBBY,
          clients: [],
          gameConfig: { gameMode: GameMode.Team },
        } as any,
        "host",
      ),
    );
    modal.chooseScenario(chosen(["fr", "it"]));
    expect(emit).not.toHaveBeenCalled();
    expect(toasts[toasts.length - 1]).toContain(
      "scenario_picker.lobby_team_mode",
    );
  });

  it("takes back the lobby's own cap when the scenario is cleared", () => {
    const { modal } = host();
    const info = (lobby: object) =>
      modal.handleLobbyInfo(
        new LobbyInfoEvent(
          { gameID: LOBBY, clients: [], ...lobby } as any,
          "host",
        ),
      );
    // A host back at a scenario lobby reads the scenario's cap first.
    info({ gameConfig: { maxPlayers: 2 }, scenario: SCENARIO });
    expect(modal.playerLimitValue).toBe(2);

    info({ gameConfig: { maxPlayers: 50 } });
    expect(modal.playerLimit).toBe(true);
    expect(modal.playerLimitValue).toBe(50);

    info({ gameConfig: { maxPlayers: 2 }, scenario: SCENARIO });
    info({ gameConfig: {} });
    expect(modal.playerLimit).toBe(false);
    expect(modal.playerLimitValue).toBeUndefined();
  });

  it("refuses a scenario in a team lobby", () => {
    const { modal, emit, toasts } = host();
    modal.gameMode = GameMode.Team;
    modal.chooseScenario(chosen(["fr", "it"]));
    expect(emit).not.toHaveBeenCalled();
    expect(toasts[toasts.length - 1]).toContain(
      "scenario_picker.lobby_team_mode",
    );
  });

  it("lists at the scenario's nations, keeps the scenario once listed, and can queue it", () => {
    const { modal } = host();
    modal.handleLobbyInfo(
      new LobbyInfoEvent(
        {
          gameID: LOBBY,
          clients: [],
          gameConfig: { maxPlayers: 2 },
          scenario: SCENARIO,
        } as any,
        "host",
      ),
    );
    modal.scenarioAllowed = true;
    modal.showListLobbyDialog = true;
    // Detached, so nothing it renders connects or downloads.
    const container = document.createElement("div");
    render(modal.renderBody(), container);
    expect(
      container.querySelector<ListLobbyDialog>("list-lobby-dialog")!
        .scenarioPlayers,
    ).toBe(2);
    expect(
      container.querySelector("lobby-scenario-card")!.onClear,
    ).toBeDefined();

    modal.showListLobbyDialog = false;
    modal.publiclyListed = true;
    modal.queuePriceHard = 100;
    render(modal.renderBody(), container);
    expect(
      container.querySelector("lobby-scenario-card")!.onClear,
    ).toBeUndefined();
    expect(container.querySelector("scenario-picker-panel")).toBeNull();
    // A listed scenario lobby can be paid into the Special queue like any other.
    const queue = document.createElement("div");
    render(modal.renderQueueButton(), queue);
    expect(queue.querySelector("button")).not.toBeNull();
  });

  it("follows the lobby's scenario from lobby info", () => {
    const { modal } = host();
    modal.handleLobbyInfo(
      new LobbyInfoEvent(
        {
          gameID: LOBBY,
          clients: [],
          gameConfig: {},
          scenario: SCENARIO,
        } as any,
        "host",
      ),
    );
    expect(modal.scenario).toEqual(SCENARIO);
    modal.handleLobbyInfo(
      new LobbyInfoEvent(
        { gameID: LOBBY, clients: [], gameConfig: {} } as any,
        "host",
      ),
    );
    expect(modal.scenario).toBeNull();
  });
});

describe("JoinLobbyModal scenario", () => {
  it("shows the lobby's scenario in place of its map and settings", () => {
    const modal = new JoinLobbyModal() as any;
    modal.syncCountdownTimer = vi.fn();
    modal.loadNationCount = vi.fn();
    modal.updateFromLobby({
      gameID: LOBBY,
      clients: [],
      gameConfig: { gameMap: "Custom" },
      scenario: SCENARIO,
    });
    // Detached, so the card isn't connected and downloads nothing.
    const container = document.createElement("div");
    render(modal.renderGameConfig(), container);
    const card = container.querySelector("lobby-scenario-card");
    expect(card).not.toBeNull();
    expect(card!.scenario).toEqual(SCENARIO);
  });
});

describe("scenario lobbies in the lobby browser", () => {
  const listed = (scenario?: typeof SCENARIO): PublicGameInfo => ({
    gameID: LOBBY,
    numClients: 1,
    publicGameType: "hosted",
    custom: true,
    gameConfig: testGameConfig({
      gameMap: CustomGameMap,
      maxPlayers: 3,
      infiniteGold: true,
    }),
    scenario,
  });
  const thumbnail = scenarioThumbnailUrl(SCENARIO.id, SCENARIO.version);

  it("shows the scenario's name and thumbnail in the join list", () => {
    const modal = new JoinLobbyModal() as any;
    const row = document.createElement("div");
    render(modal.renderHostedLobbyRow(listed(SCENARIO)), row);
    expect(row.textContent).toContain("Europe 1939");
    expect(row.querySelector("img")!.getAttribute("src")).toBe(thumbnail);
    // The scenario's snapshot decides the settings, so the lobby's get no
    // chips (the same lobby without one shows its infinite gold).
    expect(row.querySelector(".flex-wrap")).toBeNull();
    render(modal.renderHostedLobbyRow(listed()), row);
    expect(row.querySelector(".flex-wrap")).not.toBeNull();
  });

  it("shows the scenario's name and thumbnail on the browser's card", () => {
    // The Custom map has no manifest to size its art by.
    expect(() =>
      mapAspectRatios.ensure(CustomGameMap, () => undefined),
    ).not.toThrow();
    const modal = new DetailedGameViewModal() as any;
    const card = document.createElement("div");
    render(modal.renderCard(listed(SCENARIO)), card);
    expect(card.textContent).toContain("Europe 1939");
    expect(card.querySelector("img")!.getAttribute("src")).toBe(thumbnail);
  });

  it("hides a thumbnail that fails to load, until another src loads", () => {
    const modal = new DetailedGameViewModal() as any;
    const card = document.createElement("div");
    render(modal.renderCard(listed(SCENARIO)), card);
    const img = card.querySelector("img")!;
    img.dispatchEvent(new Event("error"));
    expect(img.hidden).toBe(true);
    img.dispatchEvent(new Event("load"));
    expect(img.hidden).toBe(false);
  });
});

describe("a queued scenario lobby on the homepage", () => {
  it("shows the scenario's name and thumbnail on the Special card", () => {
    const special: PublicGameInfo = {
      gameID: LOBBY,
      numClients: 1,
      publicGameType: "special",
      custom: true,
      gameConfig: testGameConfig({ gameMap: CustomGameMap, maxPlayers: 3 }),
      scenario: SCENARIO,
    };
    const selector = new GameModeSelector() as any;
    const requestUpdate = vi.spyOn(selector, "requestUpdate");
    const name = vi.mocked(publishedScenarioName);
    name.mockReturnValueOnce(undefined);
    const card = document.createElement("div");

    // The generic label until the name has been fetched.
    render(selector.renderLobbyCard(special, "FFA"), card);
    expect(card.textContent).toContain("scenario_picker.lobby_label");
    expect(card.querySelector("img")!.getAttribute("src")).toBe(
      scenarioThumbnailUrl(SCENARIO.id, SCENARIO.version),
    );

    // The name arrives, and the card renders again with it.
    name.mock.calls[name.mock.calls.length - 1][1]();
    expect(requestUpdate).toHaveBeenCalled();
    render(selector.renderLobbyCard(special, "FFA"), card);
    expect(card.textContent).toContain("Europe 1939");
    expect(card.textContent).not.toContain("scenario_picker.lobby_label");
  });
});
