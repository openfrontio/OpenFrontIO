import {
  GameConfigPatch,
  LobbyScenario,
  SetLobbyMapIntent,
} from "@openfront/engine-api/Schemas";
import { GameEvent } from "@openfront/shared/EventBus";

// Sent from the lobby screens, which load before the game client: here, not
// in Transport, so emitting them doesn't pull the connection into the
// homepage's bundle.

export class SendKickPlayerIntentEvent implements GameEvent {
  constructor(public readonly target: string) {}
}

export class SendUpdateGameConfigIntentEvent implements GameEvent {
  constructor(public readonly config: GameConfigPatch) {}
}

export class SendToggleGameStartTimer implements GameEvent {
  constructor() {}
}

// Switch between playing and watching from the lobby screen.
export class SendSpectateEvent implements GameEvent {
  constructor(public readonly spectator: boolean) {}
}

// Host only: the scenario the lobby starts from, or null to clear it.
export class SendSetLobbyScenarioEvent implements GameEvent {
  constructor(public readonly scenario: LobbyScenario | null) {}
}

// Host only: the published map the lobby plays on, or null to clear it.
export class SendSetLobbyMapEvent implements GameEvent {
  constructor(public readonly customMap: SetLobbyMapIntent["customMap"]) {}
}

// The server refused a kick: the target outranks the lead mod who sent it.
export class KickRefusedEvent implements GameEvent {
  constructor(public readonly target: string) {}
}
