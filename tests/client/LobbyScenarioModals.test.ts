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

import { GameMode } from "@openfront/engine-api/game/GameTypes";
import { LobbyInfoEvent } from "@openfront/shared/WireSchemas";
import { HostLobbyModal } from "../../src/client/HostLobbyModal";
import { JoinLobbyModal } from "../../src/client/JoinLobbyModal";
import { SendSetLobbyScenarioEvent } from "../../src/client/LobbyEvents";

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
