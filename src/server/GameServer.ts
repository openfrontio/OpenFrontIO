import {
  CustomGameMap,
  GameMapSize,
  Duos,
  GameMode,
  GameType,
  HumansVsNations,
  PlayerInfo,
  PlayerType,
  Quads,
  RankedType,
  Team,
  Trios,
} from "@openfront/engine-api/game/GameTypes";
import { maps } from "@openfront/engine-api/game/Maps.gen";
import {
  AllPlayersStats,
  ClientID,
  GameConfig,
  GameConfigPatch,
  GameID,
  Intent,
  LobbyScenario,
  ScenarioStart,
  StampedIntent,
  TeamCountConfig,
  Tribe,
  Turn,
  Winner,
} from "@openfront/engine-api/Schemas";
import { nationCountForGame } from "@openfront/engine-lib/game/NationCount";
import {
  adjustForTeams,
  assignTeams,
  getMaxTeamSize,
  resolveTeamsList,
} from "@openfront/engine-lib/game/TeamAssignment";
import { isAdminRole } from "@openfront/shared/ApiSchemas";
import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import { GameEnv } from "@openfront/shared/configuration/Env";
import { createPartialGameRecord } from "@openfront/shared/SharedUtil";
import {
  ClientMessage,
  ClientReportMessage,
  ClientSendLiveStatsMessage,
  ClientSendWinnerMessage,
  GameInfo,
  LobbyAccent,
  PartialGameRecord,
  PlayerLiveStats,
  PlayerRecord,
  PlayerReport,
  PublicGameType,
  ServerDesyncSchema,
  ServerErrorMessage,
  ServerLobbyInfoMessage,
  ServerNewLobbyMessage,
  ServerPongMessage,
  ServerPrestartMessageSchema,
  ServerRedirectMessage,
  ServerStartGameMessage,
  ServerTurnMessage,
  WireGameStartInfo,
  WireGameStartInfoSchema,
} from "@openfront/shared/WireSchemas";
import {
  createGameWireContext,
  encodeServerMessage,
} from "@openfront/shared/ZbinWire";
import { ZbContext } from "@openfront/zbin";
import { createHash, randomBytes, randomInt } from "crypto";
import ipAnonymize from "ip-anonymize";
import { Logger } from "winston";
import WebSocket from "ws";
import { z } from "zod";
import { archive, finalizeGameRecord } from "./Archive";
import { Client, SpectatorReason } from "./Client";
import { applyGameConfigPatch, hostCheatsEnabled } from "./ConfigPatch";
import { LiveStatsVote, voteKey, WinnerVote } from "./Consensus";
import { fetchCustomTribes } from "./CustomTribes";
import { DesyncDetector } from "./DesyncDetector";
import { Gatekeeper, MatchGatekeeper, noopGatekeeper } from "./Gatekeeper";
import {
  authorizeIntent,
  IntentActor,
  IntentOutcome,
} from "./IntentAuthorization";
import { ListingState } from "./ListingState";
import { BOOST_HOLD_MS } from "./LobbyBoost";
import {
  friendsLookup,
  NameVisibility,
  withoutPublicId,
} from "./NameVisibility";
import { poolTargetFor } from "./PoolRouting";
import { Roster } from "./Roster";
import { ServerEnv } from "./ServerEnv";
import { SocketIngress } from "./SocketIngress";
import {
  LONE_VOTER_REPLAY_CAP,
  replayWinnerInChild,
  winnerReplayMetrics,
  type WinnerReplayer,
} from "./WinnerReplay";

// Outcome of GameServer.joinClient. The worker maps each to a close code.
// A non-spectator join landing this soon after start() is someone who meant
// to play and missed it; after this they are taken to have come to watch.
const LATE_JOIN_GRACE_MS = 5_000;

export type JoinResult =
  | "joined"
  | "kicked"
  | "rejected"
  | "ended"
  | "not_allowlisted"
  | "not_trusted"
  | "started"
  // Not a refusal: the client was told which sibling lobby to go to instead.
  | "redirected";

export enum GamePhase {
  Lobby = "LOBBY",
  Active = "ACTIVE",
  Finished = "FINISHED",
}

// Identity + authority for an intent, supplied by whoever dispatched it: a
// per-connection websocket client, or the trusted admin-bot HTTP API.
export function hashPersistentID(persistentID: string): string {
  return createHash("sha256").update(persistentID).digest("hex");
}

// `pool` carries sibling lobby ids, which are join secrets. Strip it from every
// config that leaves the server — the client start message + game
// record, and the unauthenticated gameInfo route — in one place, so a new
// export site can't forget.
function configWithoutPool(config: GameConfig): GameConfig {
  const copy = { ...config };
  delete copy.pool;
  return copy;
}

// Sibling lobby IDs and account publicId lists are server-internal secrets.
// Strip them from every config that leaves the server to clients or public
// routes (the start message, archived game record, lobby broadcast, and /api/game/:id).
function sanitizeConfigForWire(config: GameConfig): GameConfig {
  const copy = configWithoutPool(config);
  delete copy.allowedPublicIds;
  delete copy.nameRevealPublicIds;
  return copy;
}

const KICK_REASON_DUPLICATE_SESSION = "kick_reason.duplicate_session";
const KICK_REASON_LOBBY_CREATOR = "kick_reason.lobby_creator";
const KICK_REASON_ADMIN = "kick_reason.admin";
const KICK_REASON_HOST_LEFT = "kick_reason.host_left";
const KICK_REASON_MATCH_CANCELLED = "kick_reason.match_cancelled";

interface SeatEntry {
  client: Client;
  clanTag: string | null;
  teamIndex: number | undefined;
  canJoinPool: boolean;
  spectator: boolean;
  spectatorReason: SpectatorReason;
}

export interface GameServerOptions {
  id: string;
  log: Logger;
  createdAt: number;
  gameConfig: GameConfig;
  creatorPersistentID?: string;
  startsAt?: number;
  publicGameType?: PublicGameType;
  // Matchmade team split from the matchmaking assignment: publicIds per
  // team. At start each client is stamped with its team's index.
  matchmakingTeams?: string[][];
  // Clan wars: the clan each matchmade team plays for, in team order.
  matchmakingClanTags?: string[];
}

// Everything a GameServer reaches outside itself for. Production takes the
// defaults; tests substitute the pieces they need to observe or control
// (the archive upload, the tribe fetch, the environment) without mocking
// modules. env and turnIntervalMs are thunks so the value is read when it
// is used, not when the game is created.
export interface GameServerDeps {
  // Hand a finished game's record on for upload. The default stamps the
  // deployment (finalizeGameRecord) first; a test receives the record as the
  // game built it.
  archive: (record: PartialGameRecord) => Promise<void>;
  // Replays the game to settle a disputed winner vote (see settleWinner).
  replayWinner: WinnerReplayer;
  // Replays waiting or running on this worker, against LONE_VOTER_REPLAY_CAP.
  replayPending: () => number;
  fetchTribes: typeof fetchCustomTribes;
  env: () => GameEnv;
  turnIntervalMs: () => number;
  gatekeeper: Gatekeeper;
  // This game's opaque grouping token (see mintGroupToken). Injectable only
  // so a test can pin a value it can assert on; production always takes the
  // random default.
  mintGroupToken: () => string;
}

// 16 URL-safe characters of CSPRNG output — 12 bytes is exactly 16 base64url
// characters, so there is no padding to strip and no truncation to reason
// about. Deliberately NOT a hash or any other function of the game id: the id
// is a private lobby's join secret, and anything derived from it hands a
// holder of the token a head start on the id.
function mintGroupToken(): string {
  return randomBytes(12).toString("base64url");
}

function defaultGameServerDeps(): GameServerDeps {
  return {
    archive: (record) => archive(finalizeGameRecord(record)),
    replayWinner: replayWinnerInChild,
    replayPending: () => winnerReplayMetrics.pending,
    fetchTribes: fetchCustomTribes,
    env: () => ServerEnv.env(),
    turnIntervalMs: () => ServerEnv.turnIntervalMs(),
    gatekeeper: noopGatekeeper,
    mintGroupToken,
  };
}

export class GameServer {
  // Compares the per-turn state hashes clients report; a disagreeing client
  // is told once and its votes are ignored from then on.
  private readonly desync = new DesyncDetector();

  // Socket listeners and the decode / validate / rate-limit / spectator-block
  // pipeline every frame goes through before handleClientMessage.
  private readonly ingress: SocketIngress;

  private maxGameDuration = 3 * 60 * 60 * 1000; // 3 hours

  private disconnectedTimeout = 1 * 30 * 1000; // 30 seconds

  // Backstop for reaping a started game nobody is connected to. The usual
  // reap (see phase()) also needs the game-wide ping clock to go quiet; this
  // one goes on the roster being empty and nothing else.
  private emptyGameTimeout = 10 * 60 * 1000; // 10 minutes
  private emptySince: number | null = null;

  private turns: Turn[] = [];
  private intents: StampedIntent[] = [];
  // Who joined, who is connected, and the per-account reconnect, admission
  // and kick flags (see Roster.ts). The join policy stays here.
  private readonly clients = new Roster();
  private nextSeatOrder = 1;
  private static readonly SEAT_ORDER_GRACE_MS = 3_000;
  private readonly disconnectSeatOrder = new Map<
    string,
    {
      seatOrder: number;
      expiresAt: number;
      spectatorReason: Client["spectatorReason"];
      clanTag: string | null;
    }
  >();
  // The lobby -> prestart -> started progression. `ended` is orthogonal to
  // it: a lobby can end without ever starting (host left, match cancelled),
  // and a started game is still a started game once it has ended — end()
  // archives on that, and the socket close events that follow end() still
  // go through hasStarted() in handleClientDisconnect.
  private stage: "lobby" | "prestart" | "started" = "lobby";
  // Set when the delayed start found an empty roster (see deferStart).
  private startDeferred = false;
  private ended = false;
  private paused = false;
  private _startTime: number | null = null;
  private hasReachedMaxPlayerCount: boolean = false;

  private endTurnIntervalID: ReturnType<typeof setInterval> | undefined;

  private lastPingUpdate = 0;

  // Note: This can be undefined if accessed before the game starts.
  private gameStartInfo!: WireGameStartInfo;
  // Wire-only copy of gameStartInfo sent to clients. Strips friends everywhere,
  // strips clan tags for disableClanTags/anonymizeNames or per-player anonymize
  // rules, and strips card/card.publicId for anonymized players. Archive uses
  // the original gameStartInfo.
  private wireGameStartInfo!: WireGameStartInfo;

  // clientID dictionary for the binary wire, seeded from gameStartInfo.players
  // at start (clients seed theirs from the same array in the start message).
  // Undefined until the game starts, which is also the last moment either peer
  // can send a dictionary-encoded field.
  private zbinCtx: ZbContext | undefined;

  private log: Logger;

  // Purchased bot tribe names drawn for this game, set when the prestart
  // fetch lands (undefined until then / on fetch failure / non-public games).
  private tribes?: Tribe[];

  // The end-of-game winner vote and the running live-stats vote: both
  // IP-weighted majorities among the players (see Consensus.ts).
  private readonly winnerVote = new WinnerVote();
  private readonly liveStatsVote = new LiveStatsVote();

  // Player reports filed this game, keyed "<reportedBy>:<reported>" so each
  // pair counts once. Never in the turn log (who reported whom is staff-only);
  // emitted as info.reports of the archived record (see handleReport).
  private readonly reports = new Map<string, PlayerReport>();

  // This private lobby's presence in the public lobby browser (see
  // ListingState.ts).
  private readonly listing = new ListingState();

  // The scenario this private lobby starts from (set_lobby_scenario), and
  // the map and cap it had before, which clearing the scenario restores.
  private scenario?: {
    lobby: LobbyScenario;
    previous: Pick<GameConfig, "gameMap" | "gameMapSize" | "maxPlayers">;
  };

  // A pool member other than the entry is never listed, so it has no listing
  // deadline of its own and takes the entry's; otherwise nothing starts it.
  private poolAutoStartAt?: number;

  private lobbyInfoIntervalId: ReturnType<typeof setInterval> | null = null;

  private visibleAt?: number;

  // The successor lobby this game has already spawned, if any. Kept so a
  // repeated create_game?previous= call (e.g. a double click) reuses the same
  // id instead of minting another lobby.
  private successorLobbyId: GameID | null = null;

  // This match's security hooks (see Gatekeeper.ts).
  private readonly gatekeeper: MatchGatekeeper;

  // Opaque per-game grouping token, minted once here and sent to every
  // participant (see mintGroupToken and the GroupToken comment in Schemas).
  // Private, and it stays private: nothing reads it back off the wire, no
  // route returns it, and it must never reach a log line or an error message
  // — a token in a log is a token in whatever the log is shipped to.
  private readonly groupToken: string;

  public readonly id: string;
  public readonly createdAt: number;
  public gameConfig: GameConfig;
  private creatorPersistentID?: string;
  private startsAt?: number;
  private publicGameType?: PublicGameType;
  // Scheduled public lobbies only: when a player paid to boost the lobby to
  // the front of its queue, and who (shown to the lobby).
  private boostedAt?: number;
  private boostedBy?: ClientID;
  // The player whose boost charge is in flight, or ended without a known
  // outcome. The client id is taken up front: the payer may disconnect
  // before the charge returns.
  private boostReservation?: {
    persistentId: string;
    clientID?: ClientID;
    inFlight: boolean;
    // Set when the charge ended without a known outcome: until then only
    // this player may boost.
    heldUntil?: number;
  };
  // Matchmade team split from the matchmaking assignment: publicIds per
  // team. At start each client is stamped with its team's index.
  private matchmakingTeams?: string[][];
  private matchmakingClanTags?: string[];
  // Team indices resolved at start() for non-matchmade Team games; kept
  // separate from matchmakingTeams so lobby views never reveal teams early.
  private startTeamIndices?: Map<ClientID, number>;
  private readonly deps: GameServerDeps;
  // Who may see whose real identity (anonymizeNames / pinned teams / admin
  // clan-tag reveal); shapes the per-viewer lobby roster and start message.
  private readonly names: NameVisibility;

  constructor(opts: GameServerOptions, deps: Partial<GameServerDeps> = {}) {
    this.id = opts.id;
    this.createdAt = opts.createdAt;
    this.gameConfig = opts.gameConfig;
    this.creatorPersistentID = opts.creatorPersistentID;
    this.startsAt = opts.startsAt;
    this.publicGameType = opts.publicGameType;
    this.matchmakingTeams = opts.matchmakingTeams;
    this.matchmakingClanTags = opts.matchmakingClanTags;
    this.deps = { ...defaultGameServerDeps(), ...deps };
    this.groupToken = this.deps.mintGroupToken();
    this.gatekeeper = this.deps.gatekeeper.matchOpened({ gameID: opts.id });
    this.names = new NameVisibility({
      gameID: opts.id,
      config: () => this.gameConfig,
      clients: () => this.clients.all(),
      teamIndex: (c) => this.teamIndex(c),
    });
    this.log = opts.log.child({ gameID: opts.id });
    this.ingress = new SocketIngress(
      this.log,
      {
        zbinCtx: () => this.zbinCtx,
        serverTick: () => this.turns.length,
        onMessage: (client, msg) => this.handleClientMessage(client, msg),
        onClose: (client) => this.handleClientDisconnect(client),
        kick: (clientID, reasonKey) => this.kickClient(clientID, reasonKey),
      },
      undefined,
      this.gatekeeper,
    );
    if (opts.startsAt !== undefined && this.isPublic()) {
      this.visibleAt = Date.now();
    }
  }

  private get lobbyCreatorID(): ClientID | undefined {
    return this.creatorPersistentID
      ? this.clients.byPersistentId(this.creatorPersistentID)?.clientID
      : undefined;
  }

  public updateGameConfig(gameConfig: GameConfigPatch): void {
    const prevBlocked = this.snapshotClanOverflowBlocked();
    applyGameConfigPatch(this.gameConfig, this.withinScenario(gameConfig));
    if (!this.ended && !this.hasStarted()) {
      this.reconcileClanOverflow({ prevBlocked });
    }
    // A lowered cap (the admin bot can set one) may already be met; without
    // this the lobby would wait for the next join to notice it is full.
    this.markFullIfAutoStarting();
  }

  // While a scenario is set, it decides the map and the teams, and the lobby
  // seats exactly its nations. The host's client sends its whole config on
  // every change, so those keys are dropped rather than the patch refused.
  private withinScenario(patch: GameConfigPatch): GameConfigPatch {
    if (this.scenario === undefined) return patch;
    // applyGameConfigPatch leaves an undefined key alone.
    return {
      ...patch,
      gameMap: undefined,
      gameMapSize: undefined,
      gameMode: undefined,
      playerTeams: undefined,
      maxPlayers: undefined,
    };
  }

  private setScenario(
    client: Client | undefined,
    scenario: LobbyScenario,
  ): IntentOutcome {
    if (client?.scenarioEditor !== true) {
      return {
        status: 403,
        error: "hosting a scenario needs the scenario editor",
      };
    }
    // Every player takes a nation, so a lobby can't hold more players.
    if (this.playerCount() > scenario.nations.length) {
      return { status: 409, error: "more players than scenario nations" };
    }
    // The scenario's nations are the sides; lobby teams don't apply.
    if (this.gameConfig.gameMode === GameMode.Team) {
      return { status: 409, error: "a scenario lobby can't be a team game" };
    }
    this.scenario = {
      lobby: scenario,
      // Switching scenarios keeps what the lobby had before the first.
      previous: this.scenario?.previous ?? {
        gameMap: this.gameConfig.gameMap,
        gameMapSize: this.gameConfig.gameMapSize,
        maxPlayers: this.gameConfig.maxPlayers,
      },
    };
    // The map comes from the bundle, which every bundle has at Normal size.
    this.gameConfig.gameMap = CustomGameMap;
    this.gameConfig.gameMapSize = GameMapSize.Normal;
    this.gameConfig.maxPlayers = scenario.nations.length;
    return { status: 200 };
  }

  private clearScenario(): void {
    if (this.scenario === undefined) return;
    Object.assign(this.gameConfig, this.scenario.previous);
    this.scenario = undefined;
  }

  public hasScenario(): boolean {
    return this.scenario !== undefined;
  }

  // Filling up starts host-less games (public, matchmade, admin bot) and
  // listed lobbies. An unlisted lobby's player limit only turns players
  // away: its host still starts it.
  private markFullIfAutoStarting(): void {
    if (
      (this.creatorPersistentID === undefined || this.isListed()) &&
      this.playerCount() >= (this.gameConfig.maxPlayers ?? Infinity)
    ) {
      this.hasReachedMaxPlayerCount = true;
    }
  }

  // Dispatch a control/gameplay intent from either a websocket client or the
  // trusted admin-bot HTTP API. `actor` carries the authority; the guards are
  // authorizeIntent, the per-intent actions live here. Returns an HTTP-style
  // outcome the caller maps (the bot route -> response, the websocket path ->
  // a log).
  public handleIntent(intent: Intent, actor: IntentActor): IntentOutcome {
    const serverTick = this.turns.length;
    const stamped: StampedIntent = { ...intent, clientID: actor.clientID };
    const finish = (
      outcome: IntentOutcome,
      acceptedReasonCode?: string,
    ): IntentOutcome => {
      if (!actor.isAdminBot) {
        const client = this.clients.get(actor.clientID);
        if (client !== undefined) {
          const accepted = outcome.status === 200;
          this.gatekeeper.intentObserved({
            client,
            intent: stamped,
            intentType: stamped.type,
            outcome: accepted ? "accepted" : "rejected",
            turn: serverTick,
            reasonCode: accepted ? acceptedReasonCode : String(outcome.status),
          });
        }
      }
      return outcome;
    };

    const denied = authorizeIntent(intent, actor, {
      isPublic: this.isPublic(),
      isListed: this.isListed(),
      isQueued: this.listing.isQueued(),
      hasStarted: this.hasStarted(),
    });
    if (denied !== null) {
      return finish(denied);
    }

    switch (stamped.type) {
      case "kick_player": {
        // Resolve the target to a clientID: an explicit clientID, or an account
        // publicId matched against everyone who ever joined (a superset of the
        // connected that retains disconnected players), so a disconnected
        // account can still be kicked — its persistentID is banned, blocking
        // rejoin/reconnect.
        let target = stamped.targetClientID;
        if (target === undefined && stamped.targetPublicID !== undefined) {
          target = [...this.clients.all().values()].find(
            (c) => c.publicId === stamped.targetPublicID,
          )?.clientID;
        }
        if (target === undefined) {
          return finish({ status: 404, error: "no matching player to kick" });
        }
        if (stamped.clientID === target) {
          return finish({ status: 400, error: "cannot kick yourself" });
        }
        const reason =
          actor.isAdmin && !actor.isLobbyCreator
            ? KICK_REASON_ADMIN
            : KICK_REASON_LOBBY_CREATOR;
        this.log.info("player kicked", {
          kicker: stamped.clientID,
          target,
          isAdmin: actor.isAdmin,
          isAdminBot: actor.isAdminBot,
          gameID: this.id,
        });
        this.kickClient(target, reason);
        return finish({ status: 200 });
      }

      case "update_game_config": {
        this.updateGameConfig(stamped.config);
        return finish({ status: 200 });
      }

      case "toggle_game_start_timer": {
        if (this.startsAt) {
          this.startsAt = undefined;
        } else {
          this.setStartsAt(
            Date.now() + (this.gameConfig.startDelay ?? 0) * 1000,
          );
        }
        return finish({ status: 200 });
      }

      // Lobby state, never a turn: the engine has no execution for it.
      case "set_lobby_scenario": {
        const prevBlocked = this.snapshotClanOverflowBlocked();
        let outcome: IntentOutcome;
        if (stamped.scenario === null) {
          this.clearScenario();
          outcome = { status: 200 };
        } else {
          outcome = this.setScenario(
            this.clients.get(actor.clientID),
            stamped.scenario,
          );
        }
        if (outcome.status === 200 && !this.ended && !this.hasStarted()) {
          this.reconcileClanOverflow({ prevBlocked });
          this.markFullIfAutoStarting();
        }
        return finish(outcome);
      }

      case "toggle_pause": {
        const outcome = finish({ status: 200 });
        // Pausing: flush the intent into a turn before isPaused short-circuits
        // endTurn(). Unpausing: clear the flag first so the next turn runs.
        if (stamped.paused) {
          this.addIntent(stamped);
          this.endTurn();
          this.paused = true;
        } else {
          this.paused = false;
          this.addIntent(stamped);
          this.endTurn();
        }
        return outcome;
      }

      default: {
        // Gameplay intents, into the turn queue.
        // While paused the intent is accepted at ingress but not queued into a
        // turn; tag it so the gatekeeper can tell it apart from a queued intent.
        const paused = this.paused;
        const outcome = finish({ status: 200 }, paused ? "paused" : undefined);
        if (!paused) this.addIntent(stamped);
        return outcome;
      }
    }
  }

  private isKicked(clientID: ClientID): boolean {
    const persistentID = this.clients.get(clientID)?.persistentID;
    return persistentID !== undefined && this.clients.isKicked(persistentID);
  }

  // Get existing clientID for this persistentID, or null if new player
  public getClientIdForPersistentId(persistentID: string): ClientID | null {
    if (this.clients.isKicked(persistentID)) return null;
    return this.clients.byPersistentId(persistentID)?.clientID ?? null;
  }

  // Whether this persistentID has already been admitted (passed Turnstile and
  // other join authorization) for this game. Used to skip the single-use
  // Turnstile re-check when an already-admitted player reconnects. Kicked
  // players are excluded so a kick still forces them back through the gate.
  public wasAdmitted(persistentID: string): boolean {
    return this.clients.wasAdmitted(persistentID);
  }

  public markAdmitted(persistentID: string, attemptID?: string): void {
    this.clients.markAdmitted(persistentID, attemptID);
  }

  public unmarkAdmitted(persistentID: string, attemptID?: string): void {
    this.clients.unmarkAdmitted(persistentID, attemptID);
  }

  public hasEverBeenSeated(persistentID: string): boolean {
    return this.clients.hasEverBeenSeated(persistentID);
  }

  // Screened identity stored for this player's client record, or null if
  // the record (or its reconnect mapping) is gone. Lets the join path skip
  // re-screening a reconnect whose submitted identity is unchanged.
  public storedIdentity(
    persistentID: string,
  ): { username: string; clanTag: string | null } | null {
    const clientID = this.getClientIdForPersistentId(persistentID);
    if (clientID === null) return null;
    const client = this.clients.get(clientID);
    if (client === undefined) return null;
    return { username: client.username, clanTag: client.clanTag };
  }

  public joinClient(client: Client): JoinResult {
    // e.g. the host left an unstarted lobby and GameManager hasn't pruned
    // it yet. Distinct from "rejected" so the worker does not tell a player
    // arriving after the end that the lobby is full.
    if (this.ended) {
      return "ended";
    }
    if (this.clients.isKicked(client.persistentID)) {
      return "kicked";
    }

    // OFM: if an allowlist is set, only those publicIds may join. Re-checked on
    // every join attempt. Admins/root bypass it so moderation can reach any
    // private lobby; a kick still applies (checked above).
    if (!this.passesAllowlist(client)) {
      this.log.warn("client not on allowlist, rejecting", {
        clientID: client.clientID,
      });
      return "not_allowlisted";
    }

    if (!this.passesTrustGate(client)) {
      this.log.warn("client not trusted, rejecting", {
        clientID: client.clientID,
      });
      return "not_trusted";
    }

    // Being routed is not a refusal, so it must not consume the "full" or
    // "started" answer that belongs to the lobby they end up on.
    const redirect = this.poolRedirectFor(client);
    if (redirect !== null) {
      this.log.info("assigning client to pool sibling", {
        clientID: client.clientID,
        target: redirect,
      });
      client.ws.send(
        encodeServerMessage(
          {
            type: "redirect",
            gameID: redirect,
          } satisfies ServerRedirectMessage,
          this.zbinCtx,
        ),
      );
      return "redirected";
    }

    // gameStartInfo.players is frozen at start, so a late arrival could never
    // spawn. An admitted player reconnecting through the join path keeps
    // their seat. A player whose join lands just after the start meant to
    // play (a last-second click on the lobby), so they are told they missed
    // it rather than dropped into a game they cannot play. Anyone later
    // came to watch (a shared link) and joins as a spectator.
    if (this.stage === "started") {
      if (this.rejoinClient(client.ws, client.persistentID, 0)) {
        return "joined";
      }
      if (
        !client.spectator &&
        Date.now() - (this._startTime ?? 0) < LATE_JOIN_GRACE_MS
      ) {
        this.log.info("cannot add client, game just started", {
          clientID: client.clientID,
        });
        client.ws.send(
          encodeServerMessage(
            {
              type: "error",
              error: "game-started",
            } satisfies ServerErrorMessage,
            this.zbinCtx,
          ),
        );
        return "started";
      }
      client.spectator = true;
      client.spectatorReason = "voluntary";
    }

    const now = Date.now();
    const savedSeatOrder = this.disconnectSeatOrder.get(client.persistentID);
    const hasUnexpiredSavedSeatOrder =
      savedSeatOrder !== undefined && now <= savedSeatOrder.expiresAt;
    const hasValidSavedSeatOrder =
      !this.hasStarted() && hasUnexpiredSavedSeatOrder;
    // A clan-overflow spectator's client still has lobbyConfig.spectator = false,
    // so a refresh/blip sends spectator:false. Re-admit them as a clan_overflow
    // spectator before the maxPlayers check (including during prestart) so a full
    // lobby doesn't reject them, without reopening seat assignment.
    const restoredOverflowSpectator =
      !client.spectator &&
      this.stage !== "started" &&
      hasUnexpiredSavedSeatOrder &&
      savedSeatOrder.spectatorReason === "clan_overflow";
    if (restoredOverflowSpectator) {
      client.spectator = true;
      client.spectatorReason = "clan_overflow";
    }

    // Spectators take no slot: they never spawn, so a full lobby is still
    // watchable and a caster can never displace a player.
    if (
      !client.spectator &&
      this.gameConfig.maxPlayers &&
      this.playerCount() >= this.gameConfig.maxPlayers
    ) {
      this.log.debug(`cannot add client, game full`, {
        clientID: client.clientID,
      });

      client.ws.send(
        encodeServerMessage(
          {
            type: "error",
            error: "full-lobby",
          } satisfies ServerErrorMessage,
          this.zbinCtx,
        ),
      );
      return "rejected";
    }

    this.log.info("client joining game", {
      clientID: client.clientID,
      persistentID: client.persistentID,
      clientIP: ipAnonymize(client.ip),
    });

    // Skipped in dev: local testing (multi-tab, the matchmaking e2e) is
    // inherently same-IP.
    if (
      this.deps.env() !== GameEnv.Dev &&
      this.gameConfig.gameType === GameType.Public &&
      this.clients
        .active()
        .filter((c) => c.ip === client.ip && c.clientID !== client.clientID)
        .length >= 3
    ) {
      this.log.warn("cannot add client, already have 3 ips", {
        clientID: client.clientID,
        clientIP: ipAnonymize(client.ip),
      });
      return "rejected";
    }

    if (this.deps.env() === GameEnv.Prod) {
      // Prevent multiple clients from using the same account in prod
      const conflicting = this.clients
        .active()
        .find(
          (c) =>
            c.persistentID === client.persistentID &&
            c.clientID !== client.clientID,
        );
      if (conflicting !== undefined) {
        this.log.warn("client ids do not match", {
          clientID: client.clientID,
          clientIP: ipAnonymize(client.ip),
          clientPersistentID: client.persistentID,
          existingIP: ipAnonymize(conflicting.ip),
          existingPersistentID: conflicting.persistentID,
        });
        // Evict the conflicting socket without permanently banning the persistentID
        if (conflicting.ws.readyState === WebSocket.OPEN) {
          conflicting.ws.send(
            encodeServerMessage(
              {
                type: "error",
                error: KICK_REASON_DUPLICATE_SESSION,
              } satisfies ServerErrorMessage,
              this.zbinCtx,
            ),
          );
        }
        conflicting.ws.removeAllListeners();
        conflicting.ws.close(CloseCode.Normal, KICK_REASON_DUPLICATE_SESSION);
        this.clients.markLeft(conflicting);
      }
    }

    // Client connection accepted. Added before reconcileClanOverflow and
    // markClientDisconnected so both see the roster entry, and reconciled
    // before markClientDisconnected and markFullIfAutoStarting so overflow
    // spectators skip mark_disconnected intents and don't inflate
    // playerCount() toward maxPlayers.
    this.disconnectSeatOrder.delete(client.persistentID);
    this.pruneExpiredDisconnectSeatOrders(now);
    const usedSavedSeatOrder =
      hasValidSavedSeatOrder &&
      savedSeatOrder.clanTag === client.clanTag &&
      (!client.spectator || restoredOverflowSpectator);
    client.seatOrder = usedSavedSeatOrder
      ? savedSeatOrder.seatOrder
      : this.nextSeatOrder++;
    this.clients.add(client);
    client.lastPing = now;
    const overflowChanged = !this.hasStarted()
      ? this.reconcileClanOverflow({
          broadcast: false,
          newcomer: usedSavedSeatOrder ? undefined : client,
        })
      : this.stage === "prestart" && this.demoteNewJoinerDuringPrestart(client);
    this.markClientDisconnected(client.clientID, false);
    this.gatekeeper.clientJoined(client);
    this.ingress.attach(client);
    const broadcasted = this.startLobbyInfoBroadcast();
    if (overflowChanged && !broadcasted) {
      if (client.spectator) {
        this.sendLobbyInfoTo(client);
      } else {
        this.broadcastLobbyInfo();
      }
    }

    this.markFullIfAutoStarting();

    // A spectator arriving mid-game missed the start message.
    if (this.stage === "started") {
      this.sendStartGameMsg(client.ws, 0);
    }

    return "joined";
  }

  // Attempt to reconnect a client by persistentID. Returns true if successful.
  // WebSocket is always updated. Identity updates — already screened by the
  // caller (join_verify, or the local fallback censor) — are applied only
  // before the game has started.
  public rejoinClient(
    ws: WebSocket,
    persistentID: string,
    lastTurn: number = 0,
    identityUpdate?: { username: string; clanTag: string | null },
  ): boolean {
    // As in joinClient: an ended game may still be in GameManager until its
    // next tick, and the roster still holds the reconnect mapping.
    if (this.ended) return false;
    const clientID = this.getClientIdForPersistentId(persistentID);
    if (!clientID) return false;
    const client = this.clients.get(clientID);
    if (!client) return false;

    const max = this.gameConfig.maxPlayers;
    if (
      !this.hasStarted() &&
      !client.spectator &&
      !this.clients.isConnected(client) &&
      max !== undefined &&
      this.playerCount() >= max
    ) {
      this.clients.forgetReconnect(client);
      return false;
    }

    this.log.info("client rejoining", { clientID, lastTurn });
    this.disconnectSeatOrder.delete(persistentID);
    const prevBlocked = this.snapshotClanOverflowBlocked();
    // Also closes the old WebSocket, to prevent resource leaks.
    this.clients.reconnect(client, ws);
    let clanTagChanged = false;
    if (identityUpdate && !this.hasStarted()) {
      // A pre-start identity change to a different name means the player
      // switched to a custom name, so the check is dropped. The server only
      // resolves the check from the account at first join
      // (resolveVerifiedJoin); this rejoin path never re-derives it.
      if (
        identityUpdate.username !== client.username &&
        client.cosmetics?.verified
      ) {
        delete client.cosmetics.verified;
      }
      clanTagChanged = identityUpdate.clanTag !== client.clanTag;
      client.username = identityUpdate.username;
      client.clanTag = identityUpdate.clanTag;
    }
    const now = Date.now();
    if (
      !this.hasStarted() &&
      (clanTagChanged ||
        (client.prunedAt !== undefined &&
          now - client.prunedAt > GameServer.SEAT_ORDER_GRACE_MS))
    ) {
      client.seatOrder = this.nextSeatOrder++;
    }
    client.prunedAt = undefined;
    client.lastPing = now;
    const overflowChanged =
      !this.hasStarted() &&
      this.reconcileClanOverflow({
        broadcast: false,
        prevBlocked,
        newcomer: clanTagChanged ? client : undefined,
      });
    this.markClientDisconnected(client.clientID, false);

    this.ingress.attach(client);
    const broadcasted = this.startLobbyInfoBroadcast();
    if (overflowChanged && !broadcasted) {
      this.broadcastLobbyInfo();
    }
    if (this.stage !== "started") {
      this.markFullIfAutoStarting();
    }

    if (this.stage === "started") {
      this.sendStartGameMsg(client.ws, lastTurn);
    }
    return true;
  }

  // A validated message from a connected client, after SocketIngress has
  // applied the rate limit and the spectator block.
  private handleClientMessage(client: Client, clientMsg: ClientMessage) {
    // Nothing from a socket that is no longer on the roster reaches the game.
    // Dropping a client (a kick, the stale-ping prune, a close) leaves its
    // listener attached and the socket able to deliver frames — close() is a
    // handshake, and the prune only calls it on an OPEN socket at all — so
    // without this a kicked player could still land intents and votes, and a
    // ghost's pings could hold the empty-game reap off forever.
    if (!this.clients.isConnected(client)) {
      return;
    }
    switch (clientMsg.type) {
      case "rejoin": {
        // Client is already connected, no auth required, send start game message if game has started
        if (this.stage === "started") {
          this.sendStartGameMsg(client.ws, clientMsg.lastTurn);
        }
        break;
      }
      case "intent": {
        // Server stamps clientID from the authenticated connection.
        const outcome = this.handleIntent(clientMsg.intent, {
          clientID: client.clientID,
          isLobbyCreator: client.clientID === this.lobbyCreatorID,
          isAdmin: isAdminRole(client.role),
          isAdminBot: false,
        });
        if (outcome.status !== 200) {
          this.log.warn(`intent rejected`, {
            type: clientMsg.intent.type,
            clientID: client.clientID,
            gameID: this.id,
            reason: outcome.error,
          });
        }
        break;
      }
      case "ping": {
        // Only a roster member reaches here, so this is also the game-wide
        // "someone is still out there" clock the empty-game reap waits on.
        this.lastPingUpdate = Date.now();
        client.lastPing = Date.now();
        client.ws.send(
          encodeServerMessage(
            {
              type: "pong",
              sentAt: clientMsg.sentAt,
            } satisfies ServerPongMessage,
            this.zbinCtx,
          ),
        );
        break;
      }
      case "hash": {
        client.hashes.set(clientMsg.turnNumber, clientMsg.hash);
        break;
      }
      case "spectate": {
        this.setSpectator(client, clientMsg.spectator);
        break;
      }
      case "winner": {
        this.handleWinner(client, clientMsg);
        break;
      }
      case "live_stats": {
        this.handleLiveStats(client, clientMsg);
        break;
      }
      case "report": {
        this.handleReport(client, clientMsg);
        break;
      }
      default: {
        this.log.warn(`Unknown message type: ${(clientMsg as any).type}`, {
          clientID: client.clientID,
        });
        break;
      }
    }
  }

  private handleClientDisconnect(client: Client) {
    this.clients.markLeft(client);
    this.checkWinnerAfterElectorateShrink();
    this.startBoostGrace(client);

    // hasStarted() includes prestart: during the lobby -> game transition
    // clients reconnect, and a host socket closing then must not tear the
    // starting game down.
    if (this.hasStarted()) {
      return;
    }
    const now = Date.now();
    this.pruneExpiredDisconnectSeatOrders(now);
    if (client.spectatorReason !== "voluntary" && client.seatOrder > 0) {
      const expiresAt =
        (client.prunedAt ?? now) + GameServer.SEAT_ORDER_GRACE_MS;
      if (expiresAt > now) {
        this.disconnectSeatOrder.set(client.persistentID, {
          seatOrder: client.seatOrder,
          expiresAt,
          spectatorReason: client.spectatorReason,
          clanTag: client.clanTag,
        });
      }
    }
    // Remove persistentId if the game has not started to prevent going over max players
    this.clients.forgetReconnect(client);
    // Close lobby when host leaves before game starts: without a host it can
    // never start. phase() reports Finished once ended, so GameManager's next
    // tick prunes it. A listed lobby carries on without its host: it starts
    // on its listing deadline (or the queue's countdown), and the players who
    // joined it from the lobby browser keep their game.
    if (
      !this.isPublic() &&
      !this.isListed() &&
      client.persistentID === this.creatorPersistentID
    ) {
      this.log.info("Host left, closing lobby", {
        gameID: this.id,
      });
      this.ended = true;
      for (const c of [...this.clients.active()]) {
        this.kickClient(c.clientID, KICK_REASON_HOST_LEFT);
      }
      return;
    }
    if (!this.ended) {
      this.reconcileClanOverflow();
      this.markFullIfAutoStarting();
    }
  }

  public setStartsAt(startsAt: number) {
    this.startsAt = startsAt;
    // Record when the lobby first became visible to players, used to measure lobby fill time.
    if (this.isPublic()) {
      this.visibleAt ??= Date.now();
    }
  }

  public numClients(): number {
    return this.clients.active().length;
  }

  public activeClients(): readonly Client[] {
    return this.clients.active();
  }

  public numDesyncedClients(): number {
    return this.desync.count();
  }

  // Matchmade ranked games (1v1/2v2/clan wars) must start with full
  // attendance: the roster freezes at start(), so a game missing a player
  // would run short-handed only to be voided by the sim (2v2, clan wars) or
  // hand out a walkover the absent player never contested (1v1). Called at
  // the start deadline; cancels the game and returns true when too few
  // matched players connected.
  public cancelShortHandedMatch(): boolean {
    // Explicitly 1v1/2v2/clan wars only — a future ranked type must opt
    // in rather than inherit pre-start cancellation.
    const rankedType = this.gameConfig.rankedType;
    let expected: number | undefined;
    if (
      rankedType === RankedType.OneVOne ||
      rankedType === RankedType.TwoVTwo ||
      rankedType === RankedType.ClanWars
    ) {
      expected = this.gameConfig.maxPlayers;
    } else {
      return false;
    }
    if (expected === undefined || this.playerCount() >= expected) {
      return false;
    }
    this.log.info("cancelling matchmade game, missing players at deadline", {
      gameID: this.id,
      connected: this.playerCount(),
      expected,
    });
    // phase() reports Finished once ended, so GameManager's next tick prunes.
    this.ended = true;
    for (const c of [...this.clients.active()]) {
      this.kickClient(c.clientID, KICK_REASON_MATCH_CANCELLED);
    }
    return true;
  }

  // Nobody was connected when the delayed start came due. An empty roster at
  // that moment is not proof the game is abandoned: handleClientDisconnect
  // drops a client the instant its socket closes, blip or not, and the client
  // is normally reconnecting already. Ending the game there would be
  // permanent and silent — rejoinClient refuses an ended game, the worker
  // closes that socket with 1002, and the client treats 1002 as terminal
  // rather than retrying. So hold the start instead of cancelling it.
  public deferStart(): void {
    if (this.stage !== "prestart") {
      return;
    }
    this.log.info("deferring start, no clients connected", {
      gameID: this.id,
    });
    this.startDeferred = true;
  }

  // Runs a held start once someone is connected again. Nobody comes back ->
  // the game stays empty and phase() reaps it on the usual rules, so a truly
  // abandoned game still never reaches start(). Returns whether it started.
  public resumeDeferredStart(): boolean {
    if (!this.startDeferred || this.ended || this.numClients() === 0) {
      return false;
    }
    this.startDeferred = false;
    this.start();
    return true;
  }

  public prestart() {
    if (this.ended || this.hasStarted()) {
      return;
    }
    this.stage = "prestart";
    this.fetchTribes();

    const prestartMsg = ServerPrestartMessageSchema.safeParse({
      type: "prestart",
      gameMap: this.gameConfig.gameMap,
      gameMapSize: this.gameConfig.gameMapSize,
    });

    if (!prestartMsg.success) {
      this.log.error("error creating prestart message", {
        error: z.prettifyError(prestartMsg.error).substring(0, 250),
      });
      return;
    }

    const msg = encodeServerMessage(prestartMsg.data, this.zbinCtx);
    this.clients.active().forEach((c) => {
      this.log.info("sending prestart message", {
        clientID: c.clientID,
        persistentID: c.persistentID,
      });
      if (c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(msg);
      }
    });
  }

  // Public games draw purchased bot tribe names from the API at prestart —
  // its 1.5s timeout fits the 2s prestart->start gap, so the pool is
  // normally in hand when start() builds the game start info. Best effort:
  // on timeout/error the game starts with organic bot names.
  private fetchTribes(): void {
    if (!this.isPublic() || this.gameConfig.bots === 0) {
      return;
    }
    // Logged-in humans only — guests can't own tribe names.
    const players = this.clients
      .active()
      .flatMap((c) =>
        c.publicId !== undefined
          ? [{ clientId: c.clientID, publicId: c.publicId }]
          : [],
      );
    this.deps
      .fetchTribes(players)
      .then((tribes) => {
        // One tribe per bot: with fewer bots than tribes, drop from the
        // tail (the global-pool slice).
        const used = tribes.slice(0, this.gameConfig.bots);
        if (used.length > 0) {
          this.tribes = used;
        }
      })
      .catch((error) => {
        this.log.warn(`failed to fetch custom tribes: ${error}`);
      });
  }

  private startLobbyInfoBroadcast(): boolean {
    if (this.stage === "started" || this.ended) {
      return false;
    }
    if (this.lobbyInfoIntervalId !== null) {
      return false;
    }
    this.broadcastLobbyInfo();
    this.lobbyInfoIntervalId = setInterval(() => {
      if (
        this.stage === "started" ||
        this.ended ||
        this.clients.active().length === 0
      ) {
        this.stopLobbyInfoBroadcast();
        return;
      }
      this.broadcastLobbyInfo();
    }, 1000);
    return true;
  }

  private stopLobbyInfoBroadcast() {
    if (this.lobbyInfoIntervalId === null) {
      return;
    }
    clearInterval(this.lobbyInfoIntervalId);
    this.lobbyInfoIntervalId = null;
  }

  private sendLobbyInfoToClient(
    c: Client,
    friendsFor: (client: Client) => ClientID[] | undefined,
    shared: GameInfo | null,
  ) {
    if (c.ws.readyState !== WebSocket.OPEN) return;
    const canSeeMyFriends =
      !this.gameConfig.anonymizeNames ||
      this.names.viewerSeesAllNames(c.clientID);
    const rawFriends = canSeeMyFriends ? friendsFor(c) : undefined;
    const visibleFriends = rawFriends?.filter(
      (id) => !this.clients.get(id)?.anonymized,
    );
    const myFriends =
      visibleFriends && visibleFriends.length > 0 ? visibleFriends : undefined;
    const clanOverflowBlocked = this.isClanOverflowBlocked(c) || undefined;
    c.ws.send(
      encodeServerMessage(
        {
          type: "lobby_info",
          lobby: shared ?? this.gameInfo(c.clientID, friendsFor),
          myClientID: c.clientID,
          ...(myFriends !== undefined ? { myFriends } : {}),
          // Same value for every recipient, including spectators: the
          // point of the token is that one game is one group.
          groupToken: this.groupToken,
          ...(clanOverflowBlocked !== undefined ? { clanOverflowBlocked } : {}),
        } satisfies ServerLobbyInfoMessage,
        this.zbinCtx,
      ),
    );
  }

  private sendLobbyInfoTo(client: Client) {
    const active = this.clients.active();
    const friendsFor = friendsLookup(active);
    this.sendLobbyInfoToClient(client, friendsFor, null);
  }

  private broadcastLobbyInfo() {
    const active = this.clients.active();
    const friendsFor = friendsLookup(active);
    // Off: same payload for everyone (build once). On: per-recipient.
    const shared = this.gameConfig.anonymizeNames
      ? null
      : this.gameInfo(undefined, friendsFor);
    active.forEach((c) => this.sendLobbyInfoToClient(c, friendsFor, shared));
  }

  // The worker created a successor lobby for this game (the host asked to
  // reuse the private lobby via create_game?previous=). Remember it so repeat
  // requests reuse the same lobby, and tell everyone still connected its id so
  // they can hop over without re-sharing a link.
  public setSuccessorLobby(gameID: GameID) {
    this.successorLobbyId = gameID;
    this.log.info("successor lobby created", {
      gameID: this.id,
      successorID: gameID,
    });
    this.broadcastNewLobby(gameID);
  }

  public successorLobby(): GameID | null {
    return this.successorLobbyId;
  }

  private broadcastNewLobby(gameID: GameID) {
    const msg = encodeServerMessage(
      {
        type: "new_lobby",
        gameID,
      } satisfies ServerNewLobbyMessage,
      this.zbinCtx,
    );
    this.clients.active().forEach((c) => {
      if (c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(msg);
      }
    });
  }

  public start() {
    if (this.stage === "started" || this.ended) {
      return;
    }
    this.stage = "started";
    this._startTime = Date.now();
    // Set last ping to start so we don't immediately stop the game
    // if no client connects/pings.
    this.lastPingUpdate = Date.now();

    this.reconcileClanOverflow({ broadcast: false, demoteOnly: true });
    this.convertScenarioOverflowToSpectators();

    const friendsFor = friendsLookup(this.clients.active());
    const players = this.clients.players();

    let scenario: ScenarioStart | undefined;
    if (this.scenario !== undefined) {
      const { nations, ...version } = this.scenario.lobby;
      // Each player gets a random nation, drawn here so no client picks.
      const shuffled = [...nations];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      scenario = {
        ...version,
        assignments: players.map((c, i) => ({
          clientID: c.clientID,
          nationID: shuffled[i],
        })),
      };
    }
    const startTeamIndices = this.resolveTeamIndices(friendsFor, {
      omitKickedClans: true,
    });

    // allowedPublicIds / nameRevealPublicIds hold account publicIds and are
    // enforced server-side against this.gameConfig (joinClient / seesReal).
    // Keep them out of gameStartInfo: its config goes to every client in the
    // start message and into the publicly downloadable game record.
    const config = sanitizeConfigForWire(this.gameConfig);

    const result = WireGameStartInfoSchema.safeParse({
      gameID: this.id,
      lobbyCreatedAt: this.createdAt,
      visibleAt: this.visibleAt,
      config,
      players: players.map((c) => ({
        username: c.username,
        clanTag: this.startClanTag(c),
        clientID: c.clientID,
        cosmetics: c.cosmetics,
        isLobbyCreator: this.lobbyCreatorID === c.clientID,
        friends: friendsFor(c),
        teamIndex:
          this.matchmakingTeamIndex(c) ?? startTeamIndices?.get(c.clientID),
        card: c.card,
      })),
      tribes: this.tribes,
      scenario,
    });
    if (!result.success) {
      const error = z.prettifyError(result.error);
      this.log.error("Error parsing game start info", { message: error });
      return;
    }
    this.gameStartInfo = result.data satisfies WireGameStartInfo;
    this.startTeamIndices = startTeamIndices;
    const blankWireClanTags =
      (this.gameConfig.disableClanTags ?? false) ||
      (this.gameConfig.anonymizeNames ?? false);
    this.wireGameStartInfo = {
      ...this.gameStartInfo,
      listed: this.listing.isListed(),
      players: this.gameStartInfo.players.map((p) => {
        const client = this.clients.get(p.clientID);
        const canStripTeamClanTag =
          p.teamIndex !== undefined ||
          this.gameConfig.playerTeams === HumansVsNations;
        const stripClanTag =
          blankWireClanTags ||
          (client?.anonymized === true &&
            (this.gameConfig.gameMode === GameMode.FFA ||
              (client.hideClanTagInTeams && canStripTeamClanTag)));
        const wireCard = client?.hideCard
          ? undefined
          : client?.anonymized
            ? withoutPublicId(p.card)
            : p.card;
        return {
          ...p,
          clanTag: stripClanTag ? null : p.clanTag,
          card: wireCard,
          friends: undefined,
        };
      }),
    };
    // Seed the dictionary from the same players array, in the same order,
    // every client receives in the start message.
    this.zbinCtx = createGameWireContext(this.gameStartInfo.players);

    this.endTurnIntervalID = setInterval(
      () => this.endTurn(),
      this.deps.turnIntervalMs(),
    );
    this.clients.active().forEach((c) => {
      this.log.info("sending start message", {
        clientID: c.clientID,
        persistentID: c.persistentID,
      });
      this.sendStartGameMsg(c.ws, 0);
    });
  }

  private pruneExpiredDisconnectSeatOrders(now: number): void {
    for (const [pid, entry] of this.disconnectSeatOrder) {
      if (now > entry.expiresAt) {
        this.disconnectSeatOrder.delete(pid);
      }
    }
  }

  // Connected clients who will actually play (plus disconnected non-spectator
  // reconnectable clients during prestart so seats stay frozen). Spectators are
  // excluded everywhere a "player" is meant: the lobby cap, and gameStartInfo.
  private playerCount(): number {
    return (
      this.clients.players().length +
      (this.stage === "prestart"
        ? this.clients.reconnectableNonSpectatorCount()
        : 0)
    );
  }

  private clanOverflowApplies(): boolean {
    return (
      this.gameConfig.gameMode === GameMode.Team &&
      this.gameConfig.playerTeams !== undefined &&
      this.gameConfig.playerTeams !== HumansVsNations &&
      this.gameConfig.rankedType === undefined &&
      this.gameConfig.disableClanTags !== true
    );
  }

  private seatedPlayersForCap(): Client[] {
    const playing = this.clients.players();
    if (this.stage !== "prestart") return playing;
    return [...playing, ...this.clients.reconnectableNonSpectators()];
  }

  private demoteNewJoinerDuringPrestart(client: Client): boolean {
    if (
      client.spectator ||
      !this.clanOverflowApplies() ||
      !this.startClanTag(client)
    ) {
      return false;
    }
    const playerTeams = this.gameConfig.playerTeams;
    if (playerTeams === undefined) return false;
    const seated = [...this.clients.players()].sort(
      (a, b) => a.seatOrder - b.seatOrder,
    );
    const entries = this.buildSeatEntries(seated);
    this.demoteClanOverflowOn(entries, playerTeams, client);
    if (!entries.some((e) => e.spectator)) return false;
    client.spectator = true;
    client.spectatorReason = "clan_overflow";
    this.log.info("Converted clan overflow player to spectator", {
      clientID: client.clientID,
      clanTag: client.clanTag,
    });
    return true;
  }

  private isClanBlockedAtMaxPlayers(
    client: Client,
    tag: string,
    max: number,
  ): boolean {
    const playerTeams = this.gameConfig.playerTeams!;
    const resolved = this.resolveNumTeamsAndMaxSize(
      playerTeams,
      max + this.resolveDefaultNationCount(max),
    );
    if (resolved === null) return false;
    const seated = this.seatedPlayersForCap();
    let seatedClanCount = 0;
    for (const c of seated) {
      const pin = this.matchmakingTeamIndex(c);
      const isPinned = pin !== undefined && pin >= 0 && pin < resolved.numTeams;
      if (!isPinned && this.startClanTag(c) === tag) {
        seatedClanCount++;
      }
    }
    if (seatedClanCount === 0) return false;
    if (seatedClanCount >= resolved.maxTeamSize) return true;
    const combined = [...seated, client].sort(
      (a, b) => a.seatOrder - b.seatOrder,
    );
    const entries = this.buildSeatEntries(combined);
    const clientEntry = entries.find((e) => e.client === client);
    if (clientEntry) clientEntry.spectator = false;
    const kicks = this.findClanOverflowKicksWithBounds(
      entries,
      resolved.numTeams,
      resolved.maxTeamSize,
    );
    return kicks.some((e) => e.client === client || e.clanTag === tag);
  }

  private isClanOverflowBlocked(client: Client): boolean {
    if (!client.spectator || client.spectatorReason !== "clan_overflow") {
      return false;
    }
    if (!this.canJoinSeatPool(client) || !this.clanOverflowApplies()) {
      return false;
    }
    const tag = this.startClanTag(client);
    if (!tag) return false;
    const pin = this.matchmakingTeamIndex(client);
    const max = this.gameConfig.maxPlayers;
    const atCap = max !== undefined && this.playerCount() >= max;
    const effectivePlayers = atCap ? max : this.playerCount();
    const resolved = this.resolveNumTeamsAndMaxSize(
      this.gameConfig.playerTeams!,
      effectivePlayers + this.resolveDefaultNationCount(effectivePlayers),
    );
    if (
      pin !== undefined &&
      resolved !== null &&
      pin >= 0 &&
      pin < resolved.numTeams
    ) {
      return false;
    }
    if (!atCap) {
      return true;
    }
    return this.isClanBlockedAtMaxPlayers(client, tag, max);
  }

  private snapshotClanOverflowBlocked(): Map<ClientID, boolean> {
    return new Map(
      this.clients
        .active()
        .map((c) => [c.clientID, this.isClanOverflowBlocked(c)]),
    );
  }

  private canJoinSeatPool(client: Client): boolean {
    return (
      this.passesAllowlist(client) &&
      this.passesTrustGate(client) &&
      this.poolTargetForClient(client) === null
    );
  }

  private canSeatClient(client: Client): boolean {
    if (!this.canJoinSeatPool(client)) return false;
    const max = this.gameConfig.maxPlayers;
    return max === undefined || this.playerCount() < max;
  }

  private buildSeatEntries(clients: readonly Client[]): SeatEntry[] {
    const disableTags = this.gameConfig.disableClanTags === true;
    return clients.map((c) => ({
      client: c,
      clanTag: disableTags ? null : this.startClanTag(c),
      teamIndex: this.matchmakingTeamIndex(c),
      canJoinPool: this.canJoinSeatPool(c),
      spectator: c.spectator,
      spectatorReason: c.spectatorReason,
    }));
  }

  private countSeated(entries: readonly SeatEntry[]): number {
    let count = 0;
    for (const e of entries) {
      if (!e.spectator) count++;
    }
    return count;
  }

  private demoteClanOverflowOn(
    entries: SeatEntry[],
    playerTeams: TeamCountConfig,
    newcomer?: Client,
  ): void {
    let kicked = this.findClanOverflowKicksForEntries(entries, playerTeams);
    if (kicked.length > 0 && newcomer !== undefined) {
      const playingCount = entries.filter((e) => !e.spectator).length;
      const resolved = this.resolveNumTeamsAndMaxSize(
        playerTeams,
        playingCount,
      );
      const numTeams = resolved?.numTeams ?? 0;
      const newcomerEntry = entries.find(
        (e) =>
          e.client === newcomer &&
          !e.spectator &&
          e.clanTag !== null &&
          !(
            e.teamIndex !== undefined &&
            e.teamIndex >= 0 &&
            e.teamIndex < numTeams
          ),
      );
      if (newcomerEntry !== undefined) {
        newcomerEntry.spectator = true;
        newcomerEntry.spectatorReason = "clan_overflow";
        if (
          this.findClanOverflowKicksForEntries(entries, playerTeams).length ===
          0
        ) {
          return;
        }
        newcomerEntry.spectator = false;
        newcomerEntry.spectatorReason = null;
      }
    }
    while (kicked.length > 0) {
      for (const entry of kicked) {
        entry.spectator = true;
        entry.spectatorReason = "clan_overflow";
      }
      kicked = this.findClanOverflowKicksForEntries(entries, playerTeams);
    }
  }

  private dropOneBatchCandidateOn(
    seatedCandidates: SeatEntry[],
    kicks: SeatEntry[],
  ): void {
    const kickSet = new Set(kicks);
    let dropIdx = -1;
    for (let i = seatedCandidates.length - 1; i >= 0; i--) {
      if (kickSet.has(seatedCandidates[i])) {
        dropIdx = i;
        break;
      }
    }
    if (dropIdx === -1) {
      const kickedTags = new Set<string>();
      for (const k of kicks) {
        if (k.clanTag) kickedTags.add(k.clanTag);
      }
      if (kickedTags.size > 0) {
        for (let i = seatedCandidates.length - 1; i >= 0; i--) {
          const tag = seatedCandidates[i].clanTag;
          if (tag && kickedTags.has(tag)) {
            dropIdx = i;
            break;
          }
        }
      }
    }
    if (dropIdx === -1) {
      dropIdx = seatedCandidates.length - 1;
    }
    const [dropped] = seatedCandidates.splice(dropIdx, 1);
    dropped.spectator = true;
  }

  private promoteClanOverflowBatchOn(
    entries: SeatEntry[],
    playerTeams: TeamCountConfig,
    maxPlayers: number | undefined,
  ): void {
    const availableSlots =
      maxPlayers !== undefined
        ? maxPlayers - this.countSeated(entries)
        : Infinity;
    if (availableSlots <= 0) return;

    let perClanCap: number | undefined;
    if (playerTeams === Duos) {
      perClanCap = 2;
    } else if (playerTeams === Trios) {
      perClanCap = 3;
    } else if (playerTeams === Quads) {
      perClanCap = 4;
    } else if (maxPlayers !== undefined) {
      const resolvedAtMax = this.resolveNumTeamsAndMaxSize(
        playerTeams,
        maxPlayers + this.resolveDefaultNationCount(maxPlayers),
      );
      perClanCap = resolvedAtMax?.maxTeamSize;
    }
    const seatedClanCounts = new Map<string, number>();
    if (perClanCap !== undefined) {
      for (const e of entries) {
        if (!e.spectator && e.teamIndex === undefined && e.clanTag) {
          seatedClanCounts.set(
            e.clanTag,
            (seatedClanCounts.get(e.clanTag) ?? 0) + 1,
          );
        }
      }
    }

    const admittedPerClan = new Map<string, number>();
    const seatedCandidates: SeatEntry[] = [];
    for (const e of entries) {
      if (seatedCandidates.length >= availableSlots) break;
      if (
        !e.spectator ||
        e.spectatorReason !== "clan_overflow" ||
        !e.canJoinPool
      ) {
        continue;
      }
      if (perClanCap !== undefined && e.teamIndex === undefined && e.clanTag) {
        const cap = Math.max(
          0,
          perClanCap - (seatedClanCounts.get(e.clanTag) ?? 0),
        );
        const admitted = admittedPerClan.get(e.clanTag) ?? 0;
        if (admitted >= cap) continue;
        admittedPerClan.set(e.clanTag, admitted + 1);
      }
      seatedCandidates.push(e);
    }
    if (seatedCandidates.length < 2) return;

    for (const e of seatedCandidates) e.spectator = false;
    while (seatedCandidates.length > 0) {
      const kicks = this.findClanOverflowKicksForEntries(entries, playerTeams);
      if (kicks.length > 0) {
        this.dropOneBatchCandidateOn(seatedCandidates, kicks);
      } else if (
        maxPlayers !== undefined &&
        this.countSeated(entries) > maxPlayers
      ) {
        seatedCandidates.pop()!.spectator = true;
      } else {
        break;
      }
    }
    for (const e of seatedCandidates) e.spectatorReason = null;
  }

  private tryPromoteClanOverflowOn(
    entries: SeatEntry[],
    playerTeams: TeamCountConfig | undefined,
    maxPlayers: number | undefined,
  ): boolean {
    const seatedCount = this.countSeated(entries);
    if (maxPlayers !== undefined && seatedCount >= maxPlayers) {
      return false;
    }
    const failedTags = new Set<string>();
    for (const candidate of entries) {
      if (
        !candidate.spectator ||
        candidate.spectatorReason !== "clan_overflow" ||
        !candidate.canJoinPool
      ) {
        continue;
      }
      if (playerTeams === undefined) {
        candidate.spectator = false;
        candidate.spectatorReason = null;
        return true;
      }
      if (
        candidate.teamIndex === undefined &&
        candidate.clanTag !== null &&
        failedTags.has(candidate.clanTag)
      ) {
        continue;
      }
      candidate.spectator = false;
      if (
        this.findClanOverflowKicksForEntries(entries, playerTeams).length === 0
      ) {
        candidate.spectatorReason = null;
        return true;
      }
      candidate.spectator = true;
      if (candidate.teamIndex === undefined && candidate.clanTag !== null) {
        failedTags.add(candidate.clanTag);
      }
    }
    return false;
  }

  private runClanOverflowReconcile(
    entries: SeatEntry[],
    playerTeams: TeamCountConfig | undefined,
    maxPlayers: number | undefined,
    demoteOnly: boolean = false,
    newcomer?: Client,
  ): void {
    if (playerTeams !== undefined) {
      this.demoteClanOverflowOn(entries, playerTeams, newcomer);
      if (demoteOnly) return;
      this.promoteClanOverflowBatchOn(entries, playerTeams, maxPlayers);
    }
    if (demoteOnly) return;
    while (this.tryPromoteClanOverflowOn(entries, playerTeams, maxPlayers)) {
      // Re-scan from earliest clan_overflow spectator until fixed point.
    }
  }

  private applyClanOverflowDiff(
    active: readonly Client[],
    initialSpectator: Map<ClientID, boolean>,
    prevBlocked: Map<ClientID, boolean>,
  ): boolean {
    const demotedIDs = new Set<ClientID>();
    let changed = false;
    for (const c of active) {
      const spectatorDiff =
        c.spectator !== (initialSpectator.get(c.clientID) ?? false);
      const blockedDiff =
        this.isClanOverflowBlocked(c) !==
        (prevBlocked.get(c.clientID) ?? false);
      if (spectatorDiff || blockedDiff) changed = true;
      if (spectatorDiff && c.spectator) {
        demotedIDs.add(c.clientID);
        this.log.info("Converted clan overflow player to spectator", {
          clientID: c.clientID,
          clanTag: c.clanTag,
        });
      }
    }
    if (demotedIDs.size > 0) {
      this.intents = this.intents.filter((i) => !demotedIDs.has(i.clientID));
    }
    return changed;
  }

  private reconcileClanOverflow(
    opts: {
      broadcast?: boolean;
      prevBlocked?: Map<ClientID, boolean>;
      demoteOnly?: boolean;
      newcomer?: Client;
    } = {},
  ): boolean {
    const active = this.clients.active();
    const initialSpectator = new Map(
      active.map((c) => [c.clientID, c.spectator]),
    );
    const prevBlocked = opts.prevBlocked ?? this.snapshotClanOverflowBlocked();
    const playerTeams = this.clanOverflowApplies()
      ? this.gameConfig.playerTeams
      : undefined;

    const sorted = [...active].sort((a, b) => a.seatOrder - b.seatOrder);
    const entries = this.buildSeatEntries(sorted);
    this.runClanOverflowReconcile(
      entries,
      playerTeams,
      this.gameConfig.maxPlayers,
      opts.demoteOnly ?? false,
      opts.newcomer,
    );
    for (const e of entries) {
      e.client.spectator = e.spectator;
      e.client.spectatorReason = e.spectatorReason;
    }

    const changed = this.applyClanOverflowDiff(
      active,
      initialSpectator,
      prevBlocked,
    );
    if (changed && opts.broadcast !== false) this.broadcastLobbyInfo();
    return changed;
  }

  public projectedPlayerCountForMaxPlayers(maxPlayers?: number): number {
    if (maxPlayers === undefined || this.ended || this.hasStarted()) {
      return this.playerCount();
    }
    const playerTeams = this.clanOverflowApplies()
      ? this.gameConfig.playerTeams
      : undefined;
    const sorted = [...this.clients.active()].sort(
      (a, b) => a.seatOrder - b.seatOrder,
    );
    const entries = this.buildSeatEntries(sorted);
    this.runClanOverflowReconcile(entries, playerTeams, maxPlayers);
    return this.countSeated(entries);
  }

  // Every player takes a nation, so a scenario game seats at most one player
  // per nation. The lobby cap keeps the roster within that, but a prestart
  // rejoin skips the cap, so whoever is over it watches instead. The host is
  // always seated; the rest in roster order.
  private convertScenarioOverflowToSpectators(): void {
    if (this.scenario === undefined) return;
    const seats = this.scenario.lobby.nations.length;
    const players = this.clients.players();
    if (players.length <= seats) return;
    const host = this.lobbyCreatorID;
    const ordered = [
      ...players.filter((c) => c.clientID === host),
      ...players.filter((c) => c.clientID !== host),
    ];
    const converted = new Set<ClientID>();
    for (const client of ordered.slice(seats)) {
      client.spectator = true;
      converted.add(client.clientID);
      this.log.info("Converted scenario overflow player to spectator", {
        clientID: client.clientID,
      });
    }
    this.intents = this.intents.filter((i) => !converted.has(i.clientID));
  }

  private resolveDefaultNationCount(
    numHumans: number = this.clients.players().length,
  ): number {
    const mapInfo = maps.find((m) => m.type === this.gameConfig.gameMap);
    return nationCountForGame(
      this.gameConfig,
      mapInfo?.defaultNationCount ?? 0,
      numHumans,
    );
  }

  private toTeamPlayerInfo(c: Client, friends: ClientID[]): PlayerInfo {
    return new PlayerInfo(
      c.username,
      PlayerType.Human,
      c.clientID,
      c.clientID,
      false,
      this.gameConfig.disableClanTags ? null : this.startClanTag(c),
      friends,
      this.matchmakingTeamIndex(c) ?? null,
    );
  }

  private resolveTeamIndices(
    friendsFor: (client: Client) => ClientID[] | undefined,
    opts: { omitKickedClans?: boolean } = {},
  ): Map<ClientID, number> | undefined {
    const playerTeams = this.gameConfig.playerTeams;
    if (
      this.gameConfig.gameMode !== GameMode.Team ||
      playerTeams === undefined ||
      playerTeams === HumansVsNations
    ) {
      return undefined;
    }
    const playingClients = this.clients.players();
    if (playingClients.length === 0) {
      return undefined;
    }
    const totalPlayers =
      playingClients.length +
      this.resolveDefaultNationCount(playingClients.length);
    let teams: Team[];
    try {
      teams = resolveTeamsList(playerTeams, totalPlayers);
    } catch {
      return undefined;
    }
    const playerInfos = playingClients.map((c) =>
      this.toTeamPlayerInfo(c, friendsFor(c) ?? []),
    );
    const isDuosTriosQuads =
      playerTeams === Duos || playerTeams === Trios || playerTeams === Quads;
    const assignment = assignTeams(
      playerInfos,
      teams,
      isDuosTriosQuads,
      getMaxTeamSize(totalPlayers, teams.length),
    );
    return this.indexAssignedTeams(
      assignment,
      teams,
      opts.omitKickedClans ?? false,
    );
  }

  private indexAssignedTeams(
    assignment: Map<PlayerInfo, Team | "kicked">,
    teams: Team[],
    omitKickedClans: boolean,
  ): Map<ClientID, number> {
    const teamToIndex = new Map<Team, number>();
    teams.forEach((team, idx) => teamToIndex.set(team, idx));
    const kickedClans = new Set<string>();
    if (omitKickedClans) {
      for (const [info, team] of assignment.entries()) {
        if (team === "kicked" && info.clanTag) kickedClans.add(info.clanTag);
      }
    }
    const indices = new Map<ClientID, number>();
    for (const [info, team] of assignment.entries()) {
      if (team === "kicked" || info.clientID === null) continue;
      if (info.clanTag && kickedClans.has(info.clanTag)) continue;
      const idx = teamToIndex.get(team);
      if (idx !== undefined) {
        indices.set(info.clientID, idx);
      }
    }
    return indices;
  }

  private resolveNumTeamsAndMaxSize(
    playerTeams: TeamCountConfig,
    totalPlayers: number,
  ): { numTeams: number; maxTeamSize: number } | null {
    if (playerTeams === HumansVsNations) {
      return null;
    }
    let numTeams: number;
    if (typeof playerTeams === "number") {
      numTeams = playerTeams;
    } else {
      const divisor =
        playerTeams === Duos
          ? 2
          : playerTeams === Trios
            ? 3
            : playerTeams === Quads
              ? 4
              : 0;
      if (divisor === 0) {
        return null;
      }
      numTeams = Math.max(2, Math.ceil(totalPlayers / divisor));
    }
    if (numTeams < 2) {
      return null;
    }
    return {
      numTeams,
      maxTeamSize: getMaxTeamSize(totalPlayers, numTeams),
    };
  }

  private findClanOverflowKicksWithBounds(
    playingSorted: readonly SeatEntry[],
    numTeams: number,
    maxTeamSize: number,
  ): SeatEntry[] {
    const teamSizes = new Array<number>(numTeams).fill(0);
    const clanGroups = new Map<string, SeatEntry[]>();
    for (const entry of playingSorted) {
      if (entry.spectator) continue;
      const idx = entry.teamIndex;
      if (idx !== undefined && idx >= 0 && idx < numTeams) {
        teamSizes[idx]++;
      } else if (entry.clanTag) {
        let group = clanGroups.get(entry.clanTag);
        if (group === undefined) {
          group = [];
          clanGroups.set(entry.clanTag, group);
        }
        group.push(entry);
      }
    }
    if (clanGroups.size === 0) {
      return [];
    }
    const sortedClans = Array.from(clanGroups.values()).sort(
      (a, b) => b.length - a.length,
    );
    const kicked: SeatEntry[] = [];
    for (const clan of sortedClans) {
      let minIdx = 0;
      let minSize = teamSizes[0];
      for (let i = 1; i < numTeams; i++) {
        if (teamSizes[i] < minSize) {
          minSize = teamSizes[i];
          minIdx = i;
        }
      }
      for (const member of clan) {
        if (minSize < maxTeamSize) {
          minSize++;
        } else {
          kicked.push(member);
        }
      }
      teamSizes[minIdx] = minSize;
    }
    return kicked;
  }

  private findClanOverflowKicksForEntries(
    entriesSorted: readonly SeatEntry[],
    playerTeams: TeamCountConfig,
  ): SeatEntry[] {
    let playingCount = 0;
    for (const e of entriesSorted) {
      if (!e.spectator) playingCount++;
    }
    if (playingCount === 0) {
      return [];
    }
    const nationCount = this.resolveDefaultNationCount(playingCount);
    const totalPlayers = playingCount + nationCount;
    const resolved = this.resolveNumTeamsAndMaxSize(playerTeams, totalPlayers);
    if (resolved === null) {
      return [];
    }
    return this.findClanOverflowKicksWithBounds(
      entriesSorted,
      resolved.numTeams,
      resolved.maxTeamSize,
    );
  }

  // ONE definition of who the allowlist admits, shared by every path that can
  // put someone in (or seat someone into) this game — joinClient and the lobby
  // Play/Spectate toggle. Admins bypass it so moderation can reach any lobby.
  private passesAllowlist(client: Client): boolean {
    const allowed = this.gameConfig.allowedPublicIds;
    if (allowed === undefined || allowed.length === 0) return true;
    if (isAdminRole(client.role)) return true;
    return client.publicId !== undefined && allowed.includes(client.publicId);
  }

  // Trusted-only lobbies (GameConfig.trusted) admit only accounts the API
  // reported as trusted at join time. Shared by joinClient and the seat toggle
  // for the same reason as passesAllowlist; admins bypass it the same way.
  private passesTrustGate(client: Client): boolean {
    if (this.gameConfig.trusted !== true) return true;
    if (isAdminRole(client.role)) return true;
    return client.trusted;
  }

  // ONE definition of which member a client belongs to, shared by every path
  // that can seat someone here — joinClient and the Play/Spectate toggle — the
  // same way passesAllowlist is. Null means seat them here.
  //
  // Naming a publicId in allowedPublicIds pins them to this member on purpose,
  // so it overrides the hash.
  private poolTargetForClient(client: Client): GameID | null {
    const pool = this.gameConfig.pool;
    if (pool === undefined) return null;
    if (isAdminRole(client.role)) return null;
    if (
      client.publicId !== undefined &&
      this.gameConfig.allowedPublicIds?.includes(client.publicId) === true
    ) {
      return null;
    }
    return poolTargetFor(
      pool,
      client.publicId ?? hashPersistentID(client.persistentID),
      this.id,
    );
  }

  // The join-path view. Both extra guards belong here and NOT in
  // poolTargetForClient: a client that is already in this game is a known
  // client, and a spectator that later asks for a seat is too, so sharing
  // either one would make the seat toggle a way past the pool.
  //
  // Already here: a mid-game drop reconnects as a fresh join, and routing it
  // out would take the player out of the game they are playing. (A reconnect
  // that arrives as a rejoin never reaches any of this — rejoinClient hands
  // an existing client a new socket and seats nobody.)
  //
  // Spectator: they take no seat on the way in, so a caster can watch whichever
  // member they asked for.
  private poolRedirectFor(client: Client): GameID | null {
    if (this.getClientIdForPersistentId(client.persistentID) !== null) {
      return null;
    }
    if (client.spectator) return null;
    return this.poolTargetForClient(client);
  }

  // Switch a client between playing and watching from the lobby screen. Seating
  // is refused once the game has started (the player list is frozen), when the
  // lobby is full, when the allowlist does not name them, or when the pool puts
  // them on another member — the toggle must not be a way past any of them. The
  // allowlist can gain entries AFTER people are in the lobby
  // (update_game_config replaces it), so someone admitted before it was set is
  // not proof they may hold a seat now.
  private setSpectator(client: Client, spectator: boolean): void {
    if (this.hasStarted() || this.ended) return;
    if (spectator) {
      if (client.spectator) {
        if (client.spectatorReason === "clan_overflow") {
          client.spectatorReason = "voluntary";
          this.broadcastLobbyInfo();
        }
        return;
      }
      const prevBlocked = this.snapshotClanOverflowBlocked();
      client.spectator = true;
      client.spectatorReason = "voluntary";
      this.intents = this.intents.filter((i) => i.clientID !== client.clientID);
      this.reconcileClanOverflow({ broadcast: false, prevBlocked });
      this.markFullIfAutoStarting();
      // The lobby list is derived from this flag, so everyone's view of who is
      // playing has to be refreshed rather than waiting out the next tick.
      this.broadcastLobbyInfo();
      return;
    }

    if (!client.spectator) return;
    if (this.isClanOverflowBlocked(client)) return;
    if (!this.canSeatClient(client)) return;

    const prevBlocked = this.snapshotClanOverflowBlocked();
    const wasVoluntary = client.spectatorReason === "voluntary";
    if (wasVoluntary) {
      client.seatOrder = this.nextSeatOrder++;
    }
    client.spectator = false;
    client.spectatorReason = null;
    this.reconcileClanOverflow({
      broadcast: false,
      prevBlocked,
      newcomer: wasVoluntary ? client : undefined,
    });
    this.markFullIfAutoStarting();
    // The lobby list is derived from this flag, so everyone's view of who is
    // playing has to be refreshed rather than waiting out the next tick.
    this.broadcastLobbyInfo();
  }

  // Pin a publicId to a team slot after the lobby exists, so a lobby that fills
  // over time can still seat late joiners with their partners.
  // matchmakingTeamIndex resolves against this array live and is only read when
  // gameStartInfo is built at start, so nothing needs recomputing.
  public addMatchmakingPin(
    publicId: string,
    teamIndex: number,
  ):
    | { ok: true; teams: string[][] }
    | { ok: false; status: number; error: string } {
    if (this.matchmakingTeams === undefined) {
      return { ok: false, status: 400, error: "game_not_matchmade" };
    }
    if (this.hasStarted()) {
      return { ok: false, status: 409, error: "game_already_started" };
    }
    if (
      !Number.isInteger(teamIndex) ||
      teamIndex < 0 ||
      teamIndex >= this.matchmakingTeams.length
    ) {
      return { ok: false, status: 400, error: "team_index_out_of_range" };
    }
    const existing = this.matchmakingTeams.findIndex((team) =>
      team.includes(publicId),
    );
    // Idempotent, so a caller retrying after a dropped response converges.
    if (existing === teamIndex) {
      return { ok: true, teams: this.matchmakingTeams };
    }
    if (existing !== -1) {
      return { ok: false, status: 409, error: "player_already_pinned" };
    }
    const prevBlocked = this.snapshotClanOverflowBlocked();
    this.matchmakingTeams[teamIndex].push(publicId);
    if (!this.ended) {
      this.reconcileClanOverflow({ prevBlocked });
      this.markFullIfAutoStarting();
    }
    return { ok: true, teams: this.matchmakingTeams };
  }

  // Resolves a client to its matchmade team slot (index into
  // matchmakingTeams), or undefined when the game isn't matchmade / the
  // client isn't in the assignment.
  private matchmakingTeamIndex(c: Client): number | undefined {
    const publicId = c.publicId;
    if (this.matchmakingTeams === undefined || publicId === undefined) {
      return undefined;
    }
    const idx = this.matchmakingTeams.findIndex((team) =>
      team.includes(publicId),
    );
    return idx === -1 ? undefined : idx;
  }

  private teamIndex(c: Client): number | undefined {
    return (
      this.matchmakingTeamIndex(c) ?? this.startTeamIndices?.get(c.clientID)
    );
  }

  // The clan tag a player starts with. In clan wars it is their team's clan
  // from the assignment, whatever tag they joined with: the API rates the
  // clans by the tags in the game record.
  private startClanTag(c: Client): string | null {
    const team = this.matchmakingTeamIndex(c);
    const matchmade =
      team === undefined ? undefined : this.matchmakingClanTags?.[team];
    return matchmade ?? c.clanTag ?? null;
  }

  private addIntent(intent: StampedIntent) {
    this.intents.push(intent);
  }

  private sendStartGameMsg(ws: WebSocket, lastTurn: number) {
    // Find which client this websocket belongs to
    const client = this.clients.active().find((c) => c.ws === ws);
    if (!client) {
      this.log.warn("Could not find client for websocket in sendStartGameMsg");
      return;
    }

    this.log.info(`Sending start message to client`, {
      clientID: client.clientID,
      lobbyCreatorID: this.lobbyCreatorID,
      isLobbyCreator: this.lobbyCreatorID === client.clientID,
    });

    try {
      if (ws.readyState !== WebSocket.OPEN) {
        this.log.warn(`WebSocket not open, skipping start message`, {
          clientID: client.clientID,
          readyState: ws.readyState,
        });
        return;
      }
      ws.send(
        encodeServerMessage(
          {
            type: "start",
            turns: this.turns.slice(lastTurn),
            gameStartInfo: this.names.startInfoFor(
              client.clientID,
              isAdminRole(client.role),
              this.gameStartInfo,
              this.wireGameStartInfo,
            ),
            lobbyCreatedAt: this.createdAt,
            myClientID: client.clientID,
            // Repeated here for the late joiner, who connects after the
            // lobby broadcasts stopped and would otherwise never see it.
            groupToken: this.groupToken,
          } satisfies ServerStartGameMessage,
          this.zbinCtx,
        ),
      );
    } catch (error) {
      this.log.error(`error sending start message for game ${this.id}`, {
        clientID: client.clientID,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private endTurn() {
    // Skip turn execution if game is paused
    if (this.paused) {
      return;
    }

    const pastTurn: Turn = {
      turnNumber: this.turns.length,
      intents: this.intents,
    };
    this.turns.push(pastTurn);
    this.intents = [];
    this.gatekeeper.turnCommitted(
      pastTurn.turnNumber,
      pastTurn.intents.length,
      pastTurn.intents,
    );

    this.handleSynchronization();
    this.checkDisconnectedStatus();

    const msg = encodeServerMessage(
      {
        type: "turn",
        turn: pastTurn,
      } satisfies ServerTurnMessage,
      this.zbinCtx,
    );
    this.clients.active().forEach((c) => {
      if (c.ws.readyState === c.ws.OPEN) {
        c.ws.send(msg);
      }
    });
  }

  async end() {
    this.ended = true;
    // Close all WebSocket connections
    if (this.endTurnIntervalID) {
      clearInterval(this.endTurnIntervalID);
      this.endTurnIntervalID = undefined;
    }
    this.clients.closeAll(CloseReason.GameEnded);
    // The lobby broadcast would stop itself on its next tick; do not leave a
    // timer holding an ended game until then.
    this.stopLobbyInfoBroadcast();
    // Only a started game has a record to archive: gameStartInfo is built by
    // start(), so a game that ends during prestart has nothing to upload.
    if (this.stage !== "started") {
      this.log.info(`game not started, not archiving game`);
      this.gatekeeper.matchEnded(this.turns.length);
      return;
    }
    this.log.info(`ending game with ${this.turns.length} turns`);
    try {
      if (this.clients.all().size === 0) {
        this.log.info("no clients joined, not archiving game", {
          gameID: this.id,
        });
      } else if (this.winnerVote.winner() !== null) {
        this.log.info("winner already settled, record sent or pending replay", {
          gameID: this.id,
        });
      } else {
        // Not awaited: the upload handles its own failures (Archive.ts), and
        // waiting would only hold up GameManager's prune of this game.
        this.settleWinner();
      }
    } catch (error) {
      let errorDetails;
      if (error instanceof Error) {
        errorDetails = {
          message: error.message,
          stack: error.stack,
        };
      } else if (Array.isArray(error)) {
        errorDetails = error; // Now we'll actually see the array contents
      } else {
        try {
          errorDetails = JSON.stringify(error, null, 2);
        } catch (e) {
          errorDetails = String(error);
        }
      }

      this.log.error("Error archiving game record details:", {
        gameId: this.id,
        errorType: typeof error,
        error: errorDetails,
      });
    }
    this.gatekeeper.matchEnded(this.turns.length);
  }

  // Drops the clients that have not pinged for 60s. GameManager calls this
  // once per tick, just before phase(); it is the one lifecycle step with a
  // side effect, and keeping it out of phase() lets the lobby browser read
  // the phase as often as it likes without closing anyone's socket.
  public pruneStaleClients(): void {
    if (this.ended) {
      return;
    }
    const now = Date.now();
    const stale = this.clients.pruneStale(now, 60_000);
    for (const client of stale) {
      client.prunedAt = now;
      this.startBoostGrace(client);
      this.log.info("no pings received, terminating connection", {
        clientID: client.clientID,
        persistentID: client.persistentID,
      });
      if (client.ws.readyState === WebSocket.OPEN) {
        // Not a normal close: the roster keeps the reconnect mapping, so a client
        // whose pings were lost on a stuck link is meant to come back.
        client.ws.close(CloseCode.TryAgainLater, CloseReason.NoHeartbeat);
      }
    }
    // On an abrupt network drop the ws 'close' event can lag far behind this
    // ping prune, so re-check the winner vote here too.
    if (stale.length > 0) {
      this.checkWinnerAfterElectorateShrink();
      if (!this.hasStarted() && !this.ended) {
        this.reconcileClanOverflow();
        this.markFullIfAutoStarting();
      }
    }
    // Since when has nobody been connected? Tracked here rather than in
    // phase() so phase() stays a pure read, and so emptiness accrues on the
    // tick loop instead of on however often the lobby browser asks.
    this.emptySince =
      this.clients.active().length === 0
        ? (this.emptySince ?? Date.now())
        : null;
  }

  // The 3 hour cap every game ends at, however it is going. Exposed so
  // GameManager can log the timeout once, where it prunes the game.
  pastMaxDuration(): boolean {
    return Date.now() > this.createdAt + this.maxGameDuration;
  }

  // A pure read of the lifecycle; pruneStaleClients() is the side effect.
  // It does not log: every caller (lobby listings, the tick loop, the HTTP
  // handlers) reads it, so a log here repeats per call.
  phase(): GamePhase {
    // An ended game (e.g. an unstarted lobby whose host left) must report
    // Finished: GameManager prunes on Finished, and a ghost that kept
    // reporting Lobby would stay advertised in the lobby browser and hold
    // the creator's one-listing quota until the max-duration cutoff.
    if (this.ended) {
      return GamePhase.Finished;
    }
    if (this.pastMaxDuration()) {
      return GamePhase.Finished;
    }
    const now = Date.now();

    const lessThanLifetime = this.startsAt ? Date.now() < this.startsAt : true;
    if (
      lessThanLifetime &&
      !this.hasStarted() &&
      !this.hasReachedMaxPlayerCount
    ) {
      return GamePhase.Lobby;
    }

    // Anyone still on the roster keeps the game running. Everything below is
    // about reaping a game nobody is connected to.
    if (this.clients.active().length > 0) {
      return GamePhase.Active;
    }

    // Grace period before an empty game is reaped, measured from whenever it
    // committed to starting. startsAt is not always set: a lobby that
    // auto-starts by filling to maxPlayers, and admin bot games, never get one
    // — and `undefined + 30_000` is NaN, so every comparison against it is
    // false. Those games could never be reaped and lived on (still ticking
    // turns, with nobody connected) until the maxGameDuration cutoff above.
    const warmupFrom = this.startsAt ?? this._startTime ?? this.createdAt;
    const warmupOver = now > warmupFrom + 30 * 1000;
    const noRecentPings = now > this.lastPingUpdate + 20 * 1000;
    if (warmupOver && noRecentPings) {
      return GamePhase.Finished;
    }

    // Backstop: an empty game whose ping clock never goes quiet. Only a client
    // on the roster refreshes lastPingUpdate now, but a game that manages to
    // keep that clock warm with nobody connected must still not outlive the
    // players by hours — sustained emptiness is enough on its own.
    if (
      this.hasStarted() &&
      this.emptySince !== null &&
      now > this.emptySince + this.emptyGameTimeout
    ) {
      this.log.warn("game had no connected clients past timeout, ending", {
        gameID: this.id,
      });
      return GamePhase.Finished;
    }

    return GamePhase.Active;
  }

  hasStarted(): boolean {
    return this.stage !== "lobby";
  }

  hasEnded(): boolean {
    return this.ended;
  }

  isPaused(): boolean {
    return this.paused;
  }

  // Omitting viewer (e.g. the HTTP /api/game/:id and link-preview routes)
  // anonymizes all names when the option is on.
  public gameInfo(
    viewer?: ClientID,
    friendsFor?: (client: Client) => ClientID[] | undefined,
  ): GameInfo {
    // Goes out over the unauthenticated /api/game/:id route and the per-second
    // lobby_info broadcast, so strip secrets (see sanitizeConfigForWire).
    const gameConfig = sanitizeConfigForWire(this.gameConfig);
    const active = this.clients.active();
    const previewTeams =
      this.stage !== "started" && !this.gameConfig.anonymizeNames
        ? this.resolveTeamIndices(friendsFor ?? friendsLookup(active))
        : undefined;
    return {
      gameID: this.id,
      clients: this.names.lobbyClients(viewer, active, previewTeams),
      lobbyCreatorClientID: this.lobbyCreatorID,
      gameConfig,
      startsAt: this.startsAt,
      serverTime: Date.now(),
      publicGameType: this.publicGameType,
      listed: this.isPublic() ? undefined : this.listing.isListed(),
      autoStartAt: this.autoStartAt(),
      label: this.listing.lobbyLabel(),
      accent: this.listing.lobbyAccent(),
      featured: this.listing.isFeatured() ? true : undefined,
      queued: this.listing.isQueued() ? true : undefined,
      boostedBy: this.boostedBy,
      scenario: this.scenario && {
        id: this.scenario.lobby.id,
        version: this.scenario.lobby.version,
        hash: this.scenario.lobby.hash,
      },
    };
  }

  public isPublic(): boolean {
    return this.gameConfig.gameType === GameType.Public;
  }

  public isListed(): boolean {
    return this.listing.isListed();
  }

  public getVisibleAt(): number | undefined {
    return this.visibleAt;
  }

  /** Who joined, and the account behind each one.
   *
   *  The public game record is PII-stripped, so a clientID can only be tied back
   *  to an account by whoever ran the lobby. Without this a host can see that 96
   *  people played and identify none of them. Restricted to lobbies the admin bot
   *  created — never a public or matchmade game.
   *
   *  Everyone who joined, not only the connected: someone who joined and left
   *  still appears in the record the host has to reconcile against. */
  public roster(): {
    clientID: ClientID;
    publicId: string | undefined;
    username: string;
  }[] {
    return [...this.clients.all().values()].map((c) => ({
      clientID: c.clientID,
      publicId: c.publicId,
      username: c.username,
    }));
  }

  // `options` are the host's picks from the listing dialog: how long until
  // the lobby auto-starts, and the player cap that starts it early once
  // filled.
  public setListed(
    listed: boolean,
    options: { autoStartMs?: number; maxPlayers?: number } = {},
  ): void {
    const wasListed = this.listing.isListed();
    this.listing.setListed(listed, options.autoStartMs);
    // Only on the transition: relisting must not change the cap players
    // joined under.
    if (listed && !wasListed) {
      this.visibleAt ??= Date.now();
      // A scenario lobby seats exactly its nations, whatever the dialog asked.
      const raw =
        this.scenario?.lobby.nations.length ??
        options.maxPlayers ??
        this.gameConfig.maxPlayers;
      if (raw !== undefined) {
        const max =
          this.gameConfig.gameMode === GameMode.Team
            ? adjustForTeams(raw, this.gameConfig.playerTeams)
            : raw;
        const prevBlocked = this.snapshotClanOverflowBlocked();
        this.gameConfig.maxPlayers = max;
        if (!this.ended && !this.hasStarted()) {
          this.reconcileClanOverflow({ prevBlocked });
        }
        if (this.playerCount() >= max) {
          this.hasReachedMaxPlayerCount = true;
        }
      }
    }
  }

  public isQueued(): boolean {
    return this.listing.isQueued();
  }

  public queuedAt(): number | undefined {
    return this.listing.queuedAtTime();
  }

  // The host paid to put this listed lobby in the public Special queue. The
  // worker then reports it as a Special lobby and the queue's countdown
  // starts it; the listing deadline no longer applies.
  public queueForPublic(): void {
    this.listing.queue();
  }

  // Whether this account holds a connection to the game right now.
  public hasConnectedClient(persistentId: string): boolean {
    const client = this.clients.byPersistentId(persistentId);
    return client !== undefined && this.clients.isConnected(client);
  }

  // Boosted, a boost's charge is in flight, or another player's charge ended
  // without a known outcome: this player may not pay for the lobby. That
  // last hold lasts while its payer is connected, and for BOOST_HOLD_MS
  // after they drop (a reload shouldn't lose it); then someone else may
  // boost.
  public boostBlockedFor(persistentId: string): boolean {
    if (this.boostedAt !== undefined) return true;
    const reservation = this.boostReservation;
    if (reservation === undefined) return false;
    if (reservation.inFlight) return true;
    return (
      reservation.persistentId !== persistentId &&
      (this.hasConnectedClient(reservation.persistentId) ||
        Date.now() < (reservation.heldUntil ?? 0))
    );
  }

  public boostHeldFor(persistentId: string): boolean {
    const reservation = this.boostReservation;
    return (
      reservation !== undefined &&
      !reservation.inFlight &&
      reservation.persistentId === persistentId
    );
  }

  public boostedAtTime(): number | undefined {
    return this.boostedAt;
  }

  public reserveBoost(persistentId: string): void {
    this.boostReservation = {
      persistentId,
      clientID: this.clients.byPersistentId(persistentId)?.clientID,
      inFlight: true,
    };
  }

  public releaseBoost(): void {
    this.boostReservation = undefined;
  }

  // A payer who drops with a boost charge unresolved gets BOOST_HOLD_MS to
  // come back and retry it. Called wherever a client stops counting as
  // connected: the ping prune can run long before the socket's close event.
  private startBoostGrace(client: Client): void {
    const reservation = this.boostReservation;
    if (reservation?.persistentId === client.persistentID) {
      reservation.heldUntil = Date.now() + BOOST_HOLD_MS;
    }
  }

  public holdBoostForPayer(): void {
    if (!this.boostReservation) return;
    this.boostReservation.inFlight = false;
    this.boostReservation.heldUntil = Date.now() + BOOST_HOLD_MS;
  }

  // The player holding the reservation paid to move this scheduled public
  // lobby to the front of its queue. The worker reports boostedAt to the
  // master as the lobby's queuedAt, which puts it right behind the lobby
  // that's counting down.
  public boost(): void {
    if (this.boostedAt !== undefined) return;
    this.boostedAt = Date.now();
    this.boostedBy = this.boostReservation?.clientID;
    this.boostReservation = undefined;
  }

  // Players (not spectators) currently seated in the lobby.
  public numPlayers(): number {
    return this.playerCount();
  }

  public autoStartAt(): number | undefined {
    return this.listing.autoStartAt() ?? this.poolAutoStartAt;
  }

  // Only create_pool calls this.
  public setPoolAutoStartAt(deadline: number): void {
    this.poolAutoStartAt = deadline;
  }

  public isFeatured(): boolean {
    return this.listing.isFeatured();
  }

  public lobbyLabel(): string | undefined {
    return this.listing.lobbyLabel();
  }

  public lobbyAccent(): LobbyAccent | undefined {
    return this.listing.lobbyAccent();
  }

  // Only create_game calls this.
  public setFeatured(opts: { label?: string; accent?: LobbyAccent }): void {
    this.listing.setFeatured(opts);
  }

  // Called from GameManager's tick while in the Lobby phase: once the
  // listed (or pool) deadline passes, arm the normal start countdown (same path as
  // the host's Start button). Cancelling the countdown re-arms it on the
  // next tick, so the only way out is to unlist.
  public maybeAutoStartListed(): void {
    if (this.hasStarted() || this.startsAt !== undefined) {
      return;
    }
    const deadline = this.autoStartAt();
    if (deadline === undefined || Date.now() < deadline) {
      return;
    }
    this.log.info("listed lobby reached auto-start deadline, starting", {
      gameID: this.id,
    });
    this.setStartsAt(Date.now() + (this.gameConfig.startDelay ?? 0) * 1000);
  }

  // Whether joining is restricted to an allowlist of publicIds. A lobby with
  // a join whitelist must not be publicly listed (it would advertise a lobby
  // that rejects every joiner).
  public hasJoinWhitelist(): boolean {
    return (this.gameConfig.allowedPublicIds?.length ?? 0) > 0;
  }

  // Whether any host-only cheat is actually granted. A lobby with host
  // cheats must not be publicly listed.
  public hasHostCheats(): boolean {
    return hostCheatsEnabled(this.gameConfig.hostCheats);
  }

  public isCreator(persistentId: string): boolean {
    return (
      this.creatorPersistentID !== undefined &&
      this.creatorPersistentID === persistentId
    );
  }

  // Hash of the creator's persistentID, safe to share between master and
  // workers (never sent to browsers) for the one-listed-lobby-per-creator
  // check. The raw persistentID must not leave this class.
  public hashedCreatorID(): string | undefined {
    return this.creatorPersistentID === undefined
      ? undefined
      : hashPersistentID(this.creatorPersistentID);
  }

  public kickClient(
    clientID: ClientID,
    reasonKey: string = KICK_REASON_DUPLICATE_SESSION,
  ): void {
    const client = this.clients.get(clientID);
    if (!client) {
      this.log.warn(`cannot kick client, not found in game`, {
        clientID,
        reasonKey,
      });
      return;
    }
    this.disconnectSeatOrder.delete(client.persistentID);

    // The persistentID is banned whether or not the client is still
    // connected; every connected session holding it is told and cut off.
    // An already-banned persistentID is not proof that nothing holds it: a
    // duplicate session admitted alongside this record must still go.
    const alreadyKicked = this.isKicked(clientID);
    const dropped = this.clients.kick(client);
    if (dropped.length === 0) {
      this.log.warn(
        alreadyKicked
          ? `cannot kick client, already kicked`
          : `cannot kick client, not found in game`,
        { clientID, reasonKey },
      );
      return;
    }
    for (const c of dropped) {
      this.log.info("Kicking client from game", {
        clientID: c.clientID,
        persistentID: c.persistentID,
        reasonKey,
      });
      if (c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(
          encodeServerMessage(
            {
              type: "error",
              error: reasonKey,
            } satisfies ServerErrorMessage,
            this.zbinCtx,
          ),
        );
        c.ws.close(CloseCode.Normal, reasonKey);
      }
    }
    if (!this.hasStarted() && !this.ended) {
      this.reconcileClanOverflow();
      this.markFullIfAutoStarting();
    }
  }

  private checkDisconnectedStatus() {
    if (this.turns.length % 5 !== 0) {
      return;
    }

    const now = Date.now();
    for (const [clientID, client] of this.clients.all()) {
      const isDisconnected = this.isClientDisconnected(clientID);
      if (!isDisconnected && now - client.lastPing > this.disconnectedTimeout) {
        this.markClientDisconnected(clientID, true);
      } else if (
        isDisconnected &&
        now - client.lastPing < this.disconnectedTimeout
      ) {
        this.markClientDisconnected(clientID, false);
      }
    }
  }

  public isClientDisconnected(clientID: string): boolean {
    return this.clients.isDisconnected(clientID);
  }

  private markClientDisconnected(clientID: string, isDisconnected: boolean) {
    this.clients.setDisconnected(clientID, isDisconnected);
    // Connection status is tracked for every client, but only a player's reaches
    // the simulation: a spectator has no entry in gameStartInfo.players, so an
    // intent naming them refers to nobody — and it is kept in the archived turn
    // log, where readers take mark_disconnected as a player having dropped.
    if (this.clients.get(clientID)?.spectator) return;
    this.addIntent({
      type: "mark_disconnected",
      clientID: clientID,
      isDisconnected: isDisconnected,
    });
  }

  // Archives the game once its winner is settled. Normally the vote settles
  // it, but a vote is only as good as its voters: when they disagree -- some
  // client named a different winner or sent different stats, or the game
  // ended with no majority -- the server replays the game itself and
  // archives what the simulation says. A vote decided by a single IP is
  // replayed too: nobody else confirmed its stats. It is common, though, so
  // when the worker already has LONE_VOTER_REPLAY_CAP replays waiting or
  // running it is archived unconfirmed instead of queued. The record waits for
  // the replay; if the replay fails, the vote's result (if any) goes out
  // instead.
  //
  // The record's statsAgreed says whether its winner and stats were checked:
  // by at least two IPs sending the same ones, or by the replay.
  private settleWinner() {
    const voted = this.winnerVote.winner();
    const candidates = this.winnerVote.candidates();
    const backers = this.winnerVote.backers();
    const votedAgreed = voted !== null && backers >= 2;
    if (candidates === 0 || (candidates === 1 && votedAgreed)) {
      this.archiveGame(voted, votedAgreed);
      return;
    }
    // A scenario game starts from a bundle the server never downloads, so
    // it can't be replayed here. The vote stands, checked only if two IPs
    // agreed.
    if (this.gameStartInfo.scenario !== undefined) {
      this.log.info("scenario game, archiving the vote without a replay", {
        gameID: this.id,
        voted: voted?.winner,
        candidates,
        backers,
      });
      this.archiveGame(voted, votedAgreed);
      return;
    }
    const reason =
      candidates > 1
        ? "disputed"
        : voted !== null
          ? "lone voter"
          : "no majority";
    const pending = this.deps.replayPending();
    if (reason === "lone voter" && pending >= LONE_VOTER_REPLAY_CAP) {
      winnerReplayMetrics.outcomes.skipped++;
      this.log.warn(
        "winner replay queue full, archiving the lone vote unconfirmed",
        {
          gameID: this.id,
          voted: voted?.winner,
          pending,
          cap: LONE_VOTER_REPLAY_CAP,
        },
      );
      this.archiveGame(voted, false);
      return;
    }
    // The record as of now; the game may run on while the replay does.
    const turns = this.turns.slice();
    const endTime = Date.now();
    // A lone voter is the common case (the loser leaves without voting) and
    // its replay almost always agrees, so it logs at info; the replay result
    // still warns when it overturns the vote.
    this.log[reason === "lone voter" ? "info" : "warn"](
      {
        disputed: "winner vote disputed, replaying game",
        "lone voter": "winner vote decided by one IP, replaying game",
        "no majority": "winner vote has no majority, replaying game",
      }[reason],
      {
        gameID: this.id,
        voted: voted?.winner,
        candidates,
        backers,
        turns: turns.length,
      },
    );
    // Set once a record is handed over, so the .catch below falls back to the
    // vote only when nothing was archived.
    let archived = false;
    this.deps
      .replayWinner(this.wireGameStartInfo, turns)
      .then((replayed) => {
        if (replayed === null) {
          winnerReplayMetrics.outcomes.failed++;
          this.log.warn("winner replay failed, archiving the vote", {
            gameID: this.id,
            reason,
            voted: voted?.winner,
            backers,
            statsAgreed: votedAgreed,
          });
          archived = true;
          this.archiveGame(voted, votedAgreed, turns, endTime);
          return;
        }
        const replayedKey = voteKey(replayed);
        const agrees =
          voted === null
            ? replayed.winner === undefined
            : voteKey(voted) === replayedKey;
        const outcome = agrees ? "agreed" : "overturned";
        winnerReplayMetrics.outcomes[outcome]++;
        this.log[agrees ? "info" : "warn"]("winner replay result", {
          gameID: this.id,
          reason,
          voted: voted?.winner,
          replayed: replayed.winner,
          winTick: replayed.tick,
          agrees,
        });
        // A vote is the client's own simulation's result, so an honest,
        // in-sync client votes what the replay found, winner and stats
        // (desynced clients' votes were dropped). One line per voter who
        // didn't, departed ones included, so they can be counted per player:
        // likely cheaters.
        for (const client of this.clients.all().values()) {
          const vote = client.reportedVote;
          if (vote === null || vote.key === replayedKey) {
            continue;
          }
          this.log.warn("wrong winner vote", {
            gameID: this.id,
            publicID: client.publicId,
            clientID: client.clientID,
            voted: vote.winner,
            replayed: replayed.winner,
            // The winner was right, only the stats differed.
            wrongStats:
              JSON.stringify(vote.winner ?? null) ===
              JSON.stringify(replayed.winner ?? null),
            outcome,
          });
        }
        archived = true;
        this.archiveGame(replayed, true, turns, endTime);
      })
      .catch((error) => {
        this.log.error(`error archiving replayed game: ${error}`, {
          gameID: this.id,
          reason,
        });
        // A replay that threw is a failed replay: the vote's result goes out,
        // as when the replay answers null.
        if (archived) return;
        winnerReplayMetrics.outcomes.failed++;
        this.archiveGame(voted, votedAgreed, turns, endTime);
      });
  }

  private archiveGame(
    winner: { winner?: Winner; allPlayersStats: AllPlayersStats } | null,
    // See GameEndInfoSchema.statsAgreed and settleWinner.
    statsAgreed: boolean,
    turns: Turn[] = this.turns,
    endTime: number = Date.now(),
  ) {
    this.log.info("archiving game", {
      gameID: this.id,
      winner: winner?.winner,
      statsAgreed,
    });

    // Players must stay in the same order as the game start info.
    const playerRecords: PlayerRecord[] = this.gameStartInfo.players.map(
      (player) => {
        const stats = winner?.allPlayersStats[player.clientID];
        if (stats === undefined) {
          this.log.debug(
            `Unable to find stats for clientID ${player.clientID}`,
          );
        }
        return {
          clientID: player.clientID,
          username: player.username,
          clanTag: player.clanTag,
          persistentID: this.clients.get(player.clientID)?.persistentID ?? "",
          stats,
          cosmetics: player.cosmetics,
          // Simulation inputs: teamIndex pins teams (both matchmade and
          // start-resolved), isLobbyCreator gates host cheats. Friends are
          // omitted so public game records never expose third-party friendships;
          // replays reconstruct teams from teamIndex.
          teamIndex: player.teamIndex,
          isLobbyCreator: player.isLobbyCreator,
        } satisfies PlayerRecord;
      },
    );
    void this.deps.archive(
      createPartialGameRecord(
        this.id,
        this.gameStartInfo.config,
        playerRecords,
        turns,
        this._startTime ?? 0,
        endTime,
        winner?.winner,
        this.createdAt,
        this.visibleAt,
        this.gameStartInfo.tribes,
        [...this.reports.values()],
        this.publicGameType,
        statsAgreed,
        this.gameStartInfo.scenario,
      ),
    );
  }

  // A player reporting another. The API resolves both clientIDs through this
  // game's player sessions and drops anything else, so only a started game's
  // players are accepted here. One report per (reporter, reported) pair: the
  // API dedupes per account anyway, and it bounds what one player can file
  // at the number of other players — no separate rate limit needed. Rejects
  // are dropped without a log line: the message is not rate limited, so a
  // logged reject would let one client flood the logs.
  //
  // The record is archived once, when the winner vote resolves (or at
  // end() if it never does), and reports only travel with it — so anything
  // filed after that has nowhere to go and is refused rather than kept.
  private handleReport(client: Client, clientMsg: ClientReportMessage) {
    const { reported, reason } = clientMsg;
    if (
      this.stage !== "started" ||
      this.ended ||
      this.winnerVote.winner() !== null ||
      reported === client.clientID ||
      !this.gameStartInfo.players.some((p) => p.clientID === reported)
    ) {
      return;
    }
    const key = `${client.clientID}:${reported}`;
    if (this.reports.has(key)) return;
    this.reports.set(key, { reportedBy: client.clientID, reported, reason });
    this.log.info("player reported", {
      clientID: client.clientID,
      reported,
      reason,
      gameID: this.id,
    });
  }

  private handleSynchronization() {
    const check = this.desync.check(this.turns.length, this.clients.active());
    if (check === null) {
      return;
    }
    const { turn, mostCommonHash, outOfSyncClients } = check;

    if (outOfSyncClients.length === 0) {
      this.turns[turn].hash = mostCommonHash;
      return;
    }

    const serverDesync = ServerDesyncSchema.safeParse({
      type: "desync",
      turn,
      correctHash: mostCommonHash,
      clientsWithCorrectHash:
        this.clients.active().length - outOfSyncClients.length,
      totalActiveClients: this.clients.active().length,
    });
    if (!serverDesync.success) {
      this.log.warn("failed to create desync message", {
        gameID: this.id,
        error: serverDesync.error,
      });
      return;
    }

    const desyncMsg = encodeServerMessage(serverDesync.data, this.zbinCtx);
    for (const c of this.desync.record(outOfSyncClients)) {
      this.log.info("sending desync to client", {
        gameID: this.id,
        clientID: c.clientID,
        persistentID: c.persistentID,
      });
      if (c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(desyncMsg);
      }
    }
  }

  private handleWinner(client: Client, clientMsg: ClientSendWinnerMessage) {
    // Only a running game has a winner to vote on, and the replay that
    // settles a vote needs the start info start() builds.
    if (
      this.stage !== "started" ||
      this.ended ||
      this.desync.isDesynced(client.clientID) ||
      this.isKicked(client.clientID) ||
      this.winnerVote.winner() !== null ||
      client.reportedVote !== null
    ) {
      return;
    }

    const activeUniqueIPs = this.clients.votingUniqueIPs();
    const { key: winnerKey, votes } = this.winnerVote.cast(
      clientMsg,
      client.ip,
    );
    client.reportedVote = { winner: clientMsg.winner, key: winnerKey };

    this.log.info(
      `received winner vote ${clientMsg.winner}, ${votes}/${activeUniqueIPs} votes for this winner`,
      {
        clientID: client.clientID,
      },
    );

    const result = this.winnerVote.tally(activeUniqueIPs);
    if (result === null) {
      return;
    }

    // Vote succeeded
    this.log.info(
      `Winner determined by ${result.votes}/${activeUniqueIPs} active IPs`,
      {
        winnerKey,
      },
    );
    this.settleWinner();
  }

  // Votes are otherwise only tallied when one arrives (handleWinner), so a
  // vote stuck short of a majority would never resolve once the rest of the
  // electorate is gone. In a 1v1 the loser often disconnects within a second
  // of being eliminated — before their own client simulates the win tick and
  // votes — leaving the winner's vote wedged at 1 of 2 and the game archived
  // winnerless (e.g. game s5bcKtj8). Re-tally whenever the electorate
  // shrinks, counting only votes from still-active IPs (see resultAmong).
  private checkWinnerAfterElectorateShrink() {
    if (this.winnerVote.winner() !== null || this.ended) {
      return;
    }
    const activeIPs = new Set(this.clients.active().map((c) => c.ip));
    const result = this.winnerVote.tallyAmong(activeIPs);
    if (result === null) {
      return;
    }
    this.log.info(
      `Winner determined by ${result.votes}/${activeIPs.size} active IPs after electorate shrank`,
    );
    this.settleWinner();
  }

  // Clients each send a live stats snapshot every ~10s tagged with the turn it
  // was taken at. In-sync clients produce an identical snapshot for a given
  // turn, so we reach majority consensus (same IP-weighted vote as the winner)
  // and keep the latest agreed snapshot for the admin bot to read.
  private handleLiveStats(
    client: Client,
    clientMsg: ClientSendLiveStatsMessage,
  ) {
    if (
      this.desync.isDesynced(client.clientID) ||
      this.isKicked(client.clientID)
    ) {
      return;
    }
    this.liveStatsVote.cast(
      client.clientID,
      client.ip,
      clientMsg.stats,
      this.clients.votingUniqueIPs(),
    );
  }

  // Latest majority-agreed live stats snapshot, with players enriched with
  // server-authoritative info the clients don't vote on: the username and
  // current connection status. null until the first consensus.
  public liveStats(): {
    turn: number;
    // The winner's clientID once the game is decided (player win), else null.
    // Server-side (from the winner vote), so the live board can seat the winner
    // without waiting for the post-game record.
    winner: string | null;
    players: (PlayerLiveStats & {
      username: string | null;
      publicID: string | null;
      connected: boolean;
    })[];
  } | null {
    const latest = this.liveStatsVote.latest();
    if (latest === null) {
      return null;
    }
    const w = this.winnerVote.winner()?.winner;
    return {
      turn: latest.turn,
      winner: w?.[0] === "player" ? w[1] : null,
      players: latest.players.map((p) => {
        const client = this.clients.get(p.clientID);
        return {
          ...p,
          username: client?.username ?? null,
          publicID: client?.publicId ?? null,
          connected: !this.isClientDisconnected(p.clientID),
        };
      }),
    };
  }
}
