import { GameType } from "@openfront/engine-api/game/GameTypes";
import { ClientID, Intent } from "@openfront/engine-api/Schemas";
import { hostCheatsEnabled } from "./ConfigPatch";

export interface IntentActor {
  clientID: ClientID; // stamped onto the intent
  isLobbyCreator: boolean;
  isAdmin: boolean; // role-based admin/root (also true for the admin bot)
  isAdminBot: boolean; // the trusted admin-bot HTTP API
  isLeadMod?: boolean; // the "mod" role: may kick, nothing else
}

// Outcome of dispatching an intent. `status` is an HTTP-style code: 200 on
// success. The admin-bot route maps a non-200 straight to its response; the
// websocket path logs it and drops the message.
export interface IntentOutcome {
  status: number;
  error?: string;
}

// The game state the guards read.
export interface IntentGameState {
  isPublic: boolean;
  isListed: boolean;
  isQueued: boolean;
  hasStarted: boolean;
  crowdControl: boolean;
}

// The actor and game-state guards of GameServer.handleIntent, in the order
// it applies them: the first that fails is the outcome; null means the
// intent may go ahead. Pure, so every combination is table-testable. What
// needs the roster (resolving a kick target) or changes the game stays in
// handleIntent.
export function authorizeIntent(
  intent: Intent,
  actor: IntentActor,
  game: IntentGameState,
): IntentOutcome | null {
  // The admin bot only manages private games.
  if (actor.isAdminBot && game.isPublic) {
    return { status: 403, error: "admin bot cannot act on public games" };
  }

  switch (intent.type) {
    case "mark_disconnected":
      return { status: 400, error: "mark_disconnected is server-internal" };

    case "kick_player": {
      const isStaff = actor.isAdmin || actor.isLeadMod === true;
      if (!actor.isLobbyCreator && !isStaff) {
        return {
          status: 403,
          error: "only the lobby creator or a moderator can kick players",
        };
      }
      // A listed lobby recruits strangers from the public browser; letting
      // the host kick them is a griefing vector. Staff keep the power for
      // moderation. The listed flag survives game start on purpose, so a
      // publicly recruited game stays kick-free like a real public game.
      if (game.isListed && !isStaff) {
        return {
          status: 403,
          error: "the host cannot kick players in a publicly listed lobby",
        };
      }
      return null;
    }

    case "update_game_config":
      if (!actor.isLobbyCreator && !actor.isAdminBot) {
        return {
          status: 403,
          error: "only the lobby creator can update game config",
        };
      }
      if (game.isPublic) {
        return { status: 403, error: "cannot update a public game" };
      }
      if (game.hasStarted) {
        return { status: 409, error: "game already started" };
      }
      if (intent.config.gameType === GameType.Public) {
        return { status: 400, error: "cannot change a game to public" };
      }
      // Players joined a listed lobby for the settings it was advertised
      // with, so the host can't change them afterwards. The admin bot still
      // manages the lobbies it lists.
      if (game.isListed && !actor.isAdminBot) {
        return {
          status: 409,
          error: "cannot change the config of a publicly listed lobby",
        };
      }
      // Host cheats give the host an asymmetric advantage over players
      // recruited from the lobby browser. Listing is likewise rejected
      // while cheats are on (Worker's listing endpoint), so a listed
      // lobby can never have them.
      if (game.isListed && hostCheatsEnabled(intent.config.hostCheats)) {
        return {
          status: 409,
          error: "cannot enable host cheats in a publicly listed lobby",
        };
      }
      // Likewise a join whitelist: a listed lobby must stay joinable by
      // anyone who finds it, and listing is permanent, so the whitelist is
      // rejected rather than delisting the lobby.
      if (game.isListed && intent.config.crowdControl === true) {
        return {
          status: 409,
          error: "cannot enable crowd control in a publicly listed lobby",
        };
      }
      if (game.isListed && (intent.config.allowedPublicIds?.length ?? 0) > 0) {
        return {
          status: 409,
          error: "cannot enable a join whitelist in a publicly listed lobby",
        };
      }
      return null;

    case "toggle_game_start_timer":
      if (!actor.isLobbyCreator && !actor.isAdminBot) {
        return { status: 403, error: "only the lobby creator can start" };
      }
      if (game.isPublic) {
        return { status: 403, error: "cannot start a public game" };
      }
      if (game.hasStarted) {
        return { status: 409, error: "game already started" };
      }
      // The public queue's countdown starts a queued lobby.
      if (game.isQueued && !actor.isAdminBot) {
        return { status: 409, error: "cannot start a queued lobby" };
      }
      return null;

    // Never on a public game. Players joined a listed lobby under its
    // scenario, so it can't be set, switched or cleared once listed. The
    // host's entitlement and the player count are checked in handleIntent,
    // which has the roster.
    case "set_lobby_scenario":
      if (!actor.isLobbyCreator) {
        return {
          status: 403,
          error: "only the lobby creator can set a scenario",
        };
      }
      if (game.isPublic) {
        return { status: 403, error: "cannot set a scenario on a public game" };
      }
      if (game.hasStarted) {
        return { status: 409, error: "game already started" };
      }
      if (game.isListed) {
        return {
          status: 409,
          error: "cannot change the scenario of a publicly listed lobby",
        };
      }
      return null;

    // Like set_lobby_scenario: players joined a listed lobby for its map.
    case "set_lobby_map":
      if (!actor.isLobbyCreator) {
        return {
          status: 403,
          error: "only the lobby creator can set a custom map",
        };
      }
      if (game.isPublic) {
        return {
          status: 403,
          error: "cannot set a custom map on a public game",
        };
      }
      if (game.hasStarted) {
        return { status: 409, error: "game already started" };
      }
      if (game.isListed) {
        return {
          status: 409,
          error: "cannot change the custom map of a publicly listed lobby",
        };
      }
      return null;

    case "toggle_pause":
      if (!actor.isLobbyCreator && !actor.isAdminBot) {
        return { status: 403, error: "only the lobby creator can pause" };
      }
      if (game.isListed && !actor.isAdminBot) {
        return {
          status: 403,
          error: "the host cannot pause a publicly listed game",
        };
      }
      // Pausing only makes sense once the game is running.
      if (!game.hasStarted) {
        return { status: 409, error: "game not started" };
      }
      return null;

    case "crowd_control":
      if (actor.isAdminBot) {
        return { status: 400, error: "intent not permitted for admin bot" };
      }
      // Paid viewer effects are an edge only the streamer gets, so only in
      // games every player saw the setting before joining.
      if (!game.crowdControl || game.isPublic || game.isListed) {
        return { status: 403, error: "crowd control is not enabled" };
      }
      return null;

    default:
      // Gameplay intents: websocket players only.
      if (actor.isAdminBot) {
        return { status: 400, error: "intent not permitted for admin bot" };
      }
      return null;
  }
}
