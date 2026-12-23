import { GameMode, GameType } from "@openfront/engine-api/game/GameTypes";
import type { GameConfig } from "@openfront/engine-api/Schemas";
import { CloseReason } from "@openfront/shared/CloseCodes";
import { analytics, type EventTracker } from "./Analytics";

type Cleanup = () => void;

// Lobby and game analytics (OPE-1078): one lobby_join when the server lets
// the player into a lobby, one lobby_exit when they leave it, and one
// game_leave when they leave the game it started. They show where players
// drop between opening the game and finishing a match.
//
// Only a lobby the server admitted counts: a join it refused sends nothing.
// A spectator or a replay sends nothing. Each event goes once, so a page that
// reconnects or repeats a message never sends a second one; a reload that
// rejoins the same game is a new page and starts over.

export type LobbyKind =
  | "public"
  | "private"
  | "singleplayer"
  | "ranked"
  | "casual";
export type LobbyExitOutcome =
  | "started"
  | "left"
  | "kicked"
  | "error"
  | "spectating";
export type GameLeaveOutcome = "finished" | "quit" | "disconnected";

// As player_games reads the config. casual is an unrated matchmaking match.
export function lobbyKind(config: GameConfig): LobbyKind {
  if (config.gameType === GameType.Singleplayer) return "singleplayer";
  if (config.rankedType !== undefined) return "ranked";
  if (config.matchmade === true) return "casual";
  if (config.gameType === GameType.Private) return "private";
  return "public";
}

// The server's error messages that put the player out of the lobby.
function isKick(error: string): boolean {
  return (
    error.startsWith("kick_reason.") ||
    error === CloseReason.HostClosedLobby ||
    error === CloseReason.HostEndedMatch
  );
}

type Events = Pick<EventTracker, "track" | "flush">;

export interface PlayTrackingDeps {
  events?: Events;
  now?: () => number;
  // A replay: track nothing.
  skip?: boolean;
}

export class PlayTracking {
  private state: "waiting" | "lobby" | "game" | "done";
  private since = 0;
  private stopListening: Cleanup = () => {};
  // A load failed. Another start can still recover it, so this only decides
  // the outcome if the player leaves the lobby.
  private loadFailed = false;
  private readonly injected: Events | undefined;
  private readonly now: () => number;

  constructor(
    private readonly gameID: string,
    // True once the connection to the game is gone for good.
    private readonly disconnected: () => boolean,
    deps: PlayTrackingDeps = {},
  ) {
    this.injected = deps.events;
    // Monotonic, so a clock change can't skew the seconds.
    this.now = deps.now ?? (() => performance.now());
    this.state = deps.skip === true ? "done" : "waiting";
  }

  // The server let the player in. The first message with a config counts,
  // unless the server seated them as a spectator.
  joined(config: GameConfig | undefined, spectating: boolean): void {
    this.safely(() => {
      if (this.state !== "waiting" || config === undefined || spectating)
        return;
      this.state = "lobby";
      this.since = this.now();
      this.events().track({
        event: "lobby_join",
        kind: lobbyKind(config),
        mode: config.gameMode === GameMode.Team ? "team" : "ffa",
      });
      // A closed tab is leaving. The tracker's own pagehide flush ran before
      // this listener, so flush again.
      const onPageHide = () => {
        this.left();
        this.safely(() => this.events().flush());
      };
      window.addEventListener("pagehide", onPageHide);
      this.stopListening = () =>
        window.removeEventListener("pagehide", onPageHide);
    });
  }

  // The game starts with the player as a spectator (switched in the lobby,
  // or moved by the server): there is no game to track.
  spectating(): void {
    this.safely(() => {
      if (this.state === "lobby") this.endLobby("spectating");
    });
  }

  // The game is running on this page.
  started(): void {
    this.safely(() => {
      if (this.state !== "lobby") return;
      this.exitLobby("started");
      this.state = "game";
      this.since = this.now();
    });
  }

  // The server sent an error before the game started.
  refused(error: string): void {
    this.safely(() => {
      if (this.state === "lobby")
        this.endLobby(isKick(error) ? "kicked" : "error");
    });
  }

  // The game failed to load or start.
  failed(): void {
    this.loadFailed = true;
  }

  // The game ended with a winner. An end screen left open is not leaving.
  finished(): void {
    this.safely(() => {
      if (this.state === "game") this.endGame("finished");
    });
  }

  // The player left the lobby or the game, or closed the page.
  left(): void {
    this.safely(() => {
      const lost = this.disconnected();
      if (this.state === "lobby")
        this.endLobby(lost || this.loadFailed ? "error" : "left");
      else if (this.state === "game")
        this.endGame(lost ? "disconnected" : "quit");
    });
  }

  // The page's tracker, made on first use: inside safely(), so even that can't
  // break the game.
  private events(): Events {
    return this.injected ?? analytics();
  }

  private seconds(): number {
    return Math.max(0, Math.round((this.now() - this.since) / 1000));
  }

  private exitLobby(outcome: LobbyExitOutcome): void {
    this.events().track({
      event: "lobby_exit",
      seconds: this.seconds(),
      outcome,
    });
  }

  private endLobby(outcome: LobbyExitOutcome): void {
    this.done();
    this.exitLobby(outcome);
  }

  private endGame(outcome: GameLeaveOutcome): void {
    this.done();
    this.events().track({
      event: "game_leave",
      seconds: this.seconds(),
      outcome,
      game_id: this.gameID,
    });
  }

  private done(): void {
    this.state = "done";
    const stop = this.stopListening;
    this.stopListening = () => {};
    stop();
  }

  // Analytics must never break the game.
  private safely(fn: () => void): void {
    try {
      fn();
    } catch {
      // Dropped.
    }
  }
}
