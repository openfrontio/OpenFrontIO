import { GameMode } from "@openfront/engine-api/game/GameTypes";
import {
  ID,
  isValidGameID,
  MAX_USERNAME_LENGTH,
} from "@openfront/engine-api/Schemas";
import { adjustForTeams } from "@openfront/engine-lib/game/TeamAssignment";
import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import { GameEnv } from "@openfront/shared/configuration/Env";
import type { PlayerCardRefs } from "@openfront/shared/PlayerCardSchemas";
import { generateID, replacer } from "@openfront/shared/SharedUtil";
import type { StaffRole } from "@openfront/shared/StaffTag";
import {
  ClientMessage,
  ClientPlatformSchema,
  HOSTED_LOBBY_AUTO_START_MS,
  LevelBadge,
  MAX_HOSTED_LOBBIES,
  MAX_HOSTED_LOBBY_PLAYERS,
  MIN_HOSTED_LOBBY_AUTO_START_MS,
  MIN_HOSTED_LOBBY_PLAYERS,
  parseClientAnonymize,
  ScheduledPublicGameTypeSchema,
  ServerErrorMessage,
} from "@openfront/shared/WireSchemas";
import {
  CreateGameInputSchema,
  isPrivateGameInput,
} from "@openfront/shared/WorkerSchemas";
import {
  decodeClientMessage,
  encodeServerMessage,
} from "@openfront/shared/ZbinWire";
import compression from "compression";
import express, { NextFunction, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import http from "http";
import ipAnonymize from "ip-anonymize";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { registerAdminBotRoutes } from "./AdminBotRoutes";
import { analyticsPlatformFromUrl } from "./AnalyticsPlatform";
import { censorPlayer } from "./Censor";
import { Client } from "./Client";
import { gameApiCors } from "./GameApiCors";
import { GameManager } from "./GameManager";
import { registerGamePreviewRoute } from "./GamePreviewRoute";
import { GamePhase, type GameServer } from "./GameServer";
import {
  clientAuth,
  isSteamAuthenticated,
  type JoinVerifyResponse,
  planJoinVerify,
  verifyJoin,
} from "./JoinVerify";
import { getUserMe, userMeFailureClose, verifyClientToken } from "./jwt";
import {
  decoyLevelBadge,
  decoyRandomFor,
  levelBadgeForPlayer,
  levelBadgeFromProgress,
} from "./LevelBadge";
import { boostScheduledLobby } from "./LobbyBoost";
import { registerLobbyInfoRoute } from "./LobbyInfoRoute";
import {
  payForLobbyQueue,
  payForMapBoost,
  queueListedLobby,
} from "./LobbyQueuePayment";
import { logger } from "./Logger";
import { cardForJoin } from "./NameVisibility";
import { registerPlayerProfileRoute } from "./PlayerProfileRoute";
import { resolveVerifiedJoin, staffRoleForJoin } from "./Privilege";

import { loadGatekeeper } from "./Gatekeeper";
import { MapPlaylist } from "./MapPlaylist";
import { setNoStoreHeaders } from "./NoStoreHeaders";
import { PrivilegeRefresher } from "./PrivilegeRefresher";
import { startRankedCheckinLoops } from "./RankedCheckin";
import { rejoinOrClose } from "./Rejoin";
import { ServerEnv } from "./ServerEnv";
import { SingleplayerPresence } from "./SingleplayerPresence";
import {
  needsPreStartStaffRecheck,
  reattachThenRecheckStaff,
} from "./StaffRecheck";
import { applyStaticAssetCacheControl } from "./StaticAssetCache";
import { WorkerLobbyService } from "./WorkerLobbyService";
import { initWorkerMetrics } from "./WorkerMetrics";
import { stripWorkerPrefix } from "./WorkerPathPrefix";

const workerId = ServerEnv.workerId() ?? 0;
const log = logger.child({ comp: `w_${workerId}` });

// The WebSocket server's max payload.
const MAX_WEBSOCKET_PAYLOAD_BYTES = 1024 * 1024;
const playlist = new MapPlaylist();

export function clampApprovedUsername(username: string): string {
  return username.length > MAX_USERNAME_LENGTH
    ? username.slice(0, MAX_USERNAME_LENGTH).trim()
    : username;
}

export function isSocketClosed(
  ws: WebSocket | { readyState: number },
): boolean {
  return (
    ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED
  );
}

export type JoinOutcome =
  | { action: "admit"; username: string; clanTag: string | null }
  | { action: "reject"; reason: string; errorCodes?: string[] };

export function resolveJoinVerdict(
  verdict: JoinVerifyResponse,
  fallback: { username: string; clanTag: string | null },
): JoinOutcome {
  if (verdict.status === "approved") {
    return {
      action: "admit",
      username: clampApprovedUsername(verdict.username),
      clanTag: verdict.clanTag,
    };
  }
  if (verdict.status === "rejected") {
    return {
      action: "reject",
      reason: verdict.reason,
      ...(verdict.errorCodes !== undefined && {
        errorCodes: verdict.errorCodes,
      }),
    };
  }
  return {
    action: "admit",
    username: verdict.identity
      ? clampApprovedUsername(verdict.identity.username)
      : fallback.username,
    clanTag: verdict.identity ? verdict.identity.clanTag : fallback.clanTag,
  };
}

export interface AdmissionTarget {
  markAdmitted(persistentID: string, attemptID?: string): void;
  unmarkAdmitted(persistentID: string, attemptID?: string): void;
  wasAdmitted(persistentID: string): boolean;
  hasEverBeenSeated?(persistentID: string): boolean;
}

export function createAdmissionGuard(
  game: AdmissionTarget | null | undefined,
  persistentId: string,
  isReadmit: boolean,
  attemptId: string = generateID(),
) {
  let admittedThisAttempt = false;

  return {
    markAdmittedIfNeeded(): void {
      if (admittedThisAttempt) return;
      const shouldAdmit = !isReadmit
        ? !game?.wasAdmitted(persistentId)
        : !game?.hasEverBeenSeated?.(persistentId);
      if (shouldAdmit) {
        game?.markAdmitted(persistentId, attemptId);
        admittedThisAttempt = true;
      }
    },
    rollback(): void {
      if (admittedThisAttempt) {
        admittedThisAttempt = false;
        game?.unmarkAdmitted(persistentId, attemptId);
      }
    },
    wasAdmittedThisAttempt: () => admittedThisAttempt,
  };
}

// Toggle whether a private lobby is visible in the public lobby browser.
// Creator-only; listing requires an active subscription (checked fresh
// against the API) and is limited to one listed lobby per creator.
export function registerListingRoute(opts: {
  app: express.Express;
  gm: GameManager;
  lobbyService: WorkerLobbyService;
  log: typeof log;
}) {
  const { app, gm, lobbyService, log } = opts;

  app.post(
    "/api/game/:id/listing",
    async (req: Request<{ id: string }>, res: Response) => {
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith("Bearer ")) {
        return res.status(400).json({ error: "Authorization header required" });
      }
      const token = authHeader.substring("Bearer ".length);
      const auth = await verifyClientToken(token);
      if (auth.type !== "success") {
        return res.status(401).json({ error: "Invalid token" });
      }

      const parsed = z
        .object({
          listed: z.boolean(),
          autoStartMs: z
            .number()
            .int()
            .min(MIN_HOSTED_LOBBY_AUTO_START_MS)
            .max(HOSTED_LOBBY_AUTO_START_MS)
            .optional(),
          maxPlayers: z
            .number()
            .int()
            .min(MIN_HOSTED_LOBBY_PLAYERS)
            .max(MAX_HOSTED_LOBBY_PLAYERS)
            .optional(),
        })
        .safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: z.prettifyError(parsed.error) });
      }
      const { listed, autoStartMs, maxPlayers } = parsed.data;

      const game = gm.game(req.params.id);
      if (game === null) {
        return res.status(404).json({ error: "Game not found" });
      }
      if (!game.isCreator(auth.persistentId)) {
        return res
          .status(403)
          .json({ error: "Only the lobby creator can change its listing" });
      }
      if (game.isPublic() || game.hasStarted()) {
        return res.status(409).json({ error: "Game cannot be listed" });
      }
      // Listing is one-way for the host: players recruited from the lobby
      // browser must not lose the lobby they joined. Only the master delists
      // (duplicate creator / cap overflow).
      if (!listed && game.isListed()) {
        return res.status(409).json({ error: "listing_permanent" });
      }

      if (listed) {
        const preError = getListingEligibilityError(game, maxPlayers);
        if (preError !== null) {
          return res.status(409).json({ error: preError });
        }

        // Dev has no subscription backend; skip the check so the feature is
        // testable locally (same precedent as Turnstile).
        if (ServerEnv.env() !== GameEnv.Dev) {
          const userMe = await getUserMe(token);
          if (userMe.type === "error") {
            log.warn(
              `listing rejected, user me fetch failed: ${userMe.message}`,
              {
                gameID: req.params.id,
              },
            );
            return res.status(403).json({ error: "subscription_required" });
          }
          if (!userMe.response.player.canCreatePublicLobbies) {
            return res.status(403).json({ error: "subscription_required" });
          }
        }

        // Re-verify after the async entitlement check to close the race window
        // where the host could alter lobby settings (e.g. enable host cheats).
        const raceError = getListingEligibilityError(game, maxPlayers);
        if (raceError !== null) {
          return res.status(409).json({ error: raceError });
        }

        const creatorID = game.hashedCreatorID();
        if (
          creatorID !== undefined &&
          lobbyService.creatorHasListedLobby(creatorID, game.id)
        ) {
          return res.status(409).json({ error: "listing_limit_reached" });
        }

        // Cluster-wide cap to prevent listing spam. Approximate here (the
        // broadcast lags by ~1s); the master's cap is the backstop.
        if (lobbyService.hostedLobbyCount() >= MAX_HOSTED_LOBBIES) {
          return res.status(409).json({ error: "listing_full" });
        }
      }

      game.setListed(listed, { autoStartMs, maxPlayers });
      log.info(`lobby listing ${listed ? "enabled" : "disabled"}`, {
        gameID: game.id,
        autoStartMs,
        maxPlayers,
      });
      res.json({ listed });
    },
  );
}

// Worker setup
export async function startWorker() {
  log.info(`Worker starting...`);

  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);

  const app = express();
  app.use(express.json({ limit: "5mb" }));
  const server = http.createServer(app);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WEBSOCKET_PAYLOAD_BYTES,
  });

  const gatekeeper = await loadGatekeeper(log);
  const gm = new GameManager(log, gatekeeper);

  // Initialize lobby service (handles WebSocket upgrade routing)
  const lobbyService = new WorkerLobbyService(server, wss, gm, log);
  const singleplayerPresence = new SingleplayerPresence();

  setTimeout(
    () => {
      // The ranked loop follows the deployment-active flag the master pushes
      // to this worker (OPE-469): a draining, standby or fenced server keeps
      // the games it has but stops offering new matches.
      startRankedCheckinLoops({
        gm,
        playlist,
        workerId,
        log,
        isActive: () => lobbyService.isDeploymentActive(),
      });
    },
    1000 + Math.random() * 2000,
  );

  if (ServerEnv.otelEnabled()) {
    initWorkerMetrics(gm, lobbyService, singleplayerPresence);
  }

  const privilegeRefresher = new PrivilegeRefresher(
    ServerEnv.jwtIssuer() + "/cosmetics.json",
    ServerEnv.apiKey(),
    ServerEnv.jwtIssuer() + "/reserved_clan_tags",
    log,
  );
  void privilegeRefresher.start();

  // Ahead of everything that can reject a request — the worker-prefix check
  // below and the rate limiter further down — so that a 404 or a 429 still
  // carries the CORS headers. Without them the desktop client sees an opaque
  // CORS failure instead of the real status, which hides the actual fault.
  // Matches both URL shapes because it runs before the prefix is stripped,
  // including a prefix naming a different worker.
  app.use(["/api", /^\/w\d+\/api/], gameApiCors);

  app.use(stripWorkerPrefix(workerId));

  app.set("trust proxy", 3);
  app.use(compression());

  app.use(
    express.static(path.join(__dirname, "../../out"), {
      setHeaders: (res) => {
        applyStaticAssetCacheControl(
          res.setHeader.bind(res),
          res.req.originalUrl,
        );
      },
    }),
  );
  app.use(
    "/maps",
    express.static(path.join(__dirname, "../../static/maps"), {
      maxAge: "1y",
      setHeaders: (res, filePath) => {
        if (filePath.endsWith(".webp")) {
          res.setHeader("Content-Type", "image/webp");
        }
      },
    }),
  );
  app.use(
    rateLimit({
      windowMs: 1000, // 1 second
      max: 20, // 20 requests per IP per second
    }),
  );

  app.use("/api", (_req, res, next) => {
    setNoStoreHeaders(res);
    next();
  });

  // Create a new private game. The worker mints an id that belongs to itself
  // and returns it, so callers don't need to know the sharding. nginx (and the
  // vite dev proxy) randomly route here to spread new games across workers.
  app.post("/api/create_game", async (req, res) => {
    // Identify the creator from their token. Never accept persistentID directly.
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      return res
        .status(400)
        .json({ error: "Authorization header required to create a game" });
    }
    const auth = await verifyClientToken(
      authHeader.substring("Bearer ".length),
    );
    if (auth.type !== "success") {
      log.warn(`Invalid creator token: ${auth.message}`);
      return res.status(401).json({ error: "Invalid creator token" });
    }
    const creatorPersistentID = auth.persistentId;

    const parsed = CreateGameInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: z.prettifyError(parsed.error) });
    }
    const gc = parsed.data;
    // Only private games are created here. Public games are scheduled by the
    // master over IPC, and singleplayer games run in the browser, never on a
    // game server. An empty body ({}) parses to undefined and gets
    // createGame's private default.
    if (!isPrivateGameInput(gc)) {
      return res
        .status(400)
        .json({ error: "Only private games can be created via this endpoint" });
    }

    // Reuse-lobby flow: ?previous=<gameID> marks this creation as the successor
    // of a finished private game, so its remaining players get told the new id
    // and can hop over without re-sharing a link. The previous game lives on
    // this same worker (callers hit /wX/api/create_game for it), which is also
    // where the successor is minted. Going through this endpoint (instead of a
    // websocket message) keeps game creation behind its rate limits.
    let previousGame: GameServer | null = null;
    if (req.query.previous !== undefined) {
      const prevId = ID.safeParse(req.query.previous);
      if (!prevId.success) {
        return res.status(400).json({ error: "Invalid previous game id" });
      }
      previousGame = gm.game(prevId.data);
      if (previousGame === null) {
        return res.status(404).json({ error: "Previous game not found" });
      }
      if (!previousGame.isCreator(creatorPersistentID)) {
        return res.status(403).json({
          error: "Only the lobby creator can create a successor lobby",
        });
      }
      // Reusing a lobby is a private-lobby feature: a public game's players
      // never opted into following a host to another game.
      if (previousGame.isPublic()) {
        return res
          .status(403)
          .json({ error: "Public games cannot spawn a successor lobby" });
      }
      // Idempotent: a repeat request (e.g. a double click) reuses the already
      // minted successor instead of creating another one.
      const existingId = previousGame.successorLobby();
      const existing = existingId !== null ? gm.game(existingId) : null;
      if (existingId !== null && existing !== null) {
        previousGame.setSuccessorLobby(existingId); // re-broadcast for late joiners
        return res.json({
          ...existing.gameInfo(),
          workerIndex: workerId,
          workerPath: ServerEnv.workerPath(existingId),
        });
      }
      // A recorded successor that no longer exists (already cleaned up) falls
      // through and gets replaced by a fresh lobby.
    }

    const id = ServerEnv.generateGameIdForWorker(workerId);
    if (id === null) {
      log.warn(`Failed to mint game id on worker ${workerId}`);
      return res.status(500).json({ error: "Could not allocate game id" });
    }

    const game = gm.createGame(id, gc, creatorPersistentID);
    if (game === null) {
      log.warn(`cannot create game, id ${id} already exists`);
      return res.status(409).json({ error: "Game ID already exists" });
    }

    // Tell the previous game about its successor: it remembers the id (for
    // idempotency) and broadcasts it to everyone still connected. Done after
    // creation so a failed creation never broadcasts a dead id.
    previousGame?.setSuccessorLobby(id);

    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
    const clientIP = req.ip || req.socket.remoteAddress || "unknown";
    log.info(
      `Worker ${workerId}: IP ${ipAnonymize(clientIP)} creating private${gc?.gameMode ? ` ${gc.gameMode}` : ""} game with id ${id}, creator: ${creatorPersistentID.substring(0, 8)}...`,
    );
    res.json({
      ...game.gameInfo(),
      workerIndex: workerId,
      workerPath: ServerEnv.workerPath(id),
    });
  });

  registerListingRoute({ app, gm, lobbyService, log });

  // The host of a listed lobby pays (plutonium, charged by the API with the
  // host's token) to put it in the public Special queue, right behind the
  // lobby that's counting down.
  app.post("/api/game/:id/queue", async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      return res.status(400).json({ error: "Authorization header required" });
    }
    const token = authHeader.substring("Bearer ".length);
    const auth = await verifyClientToken(token);
    if (auth.type !== "success") {
      return res.status(401).json({ error: "Invalid token" });
    }

    const game = gm.game(req.params.id);
    if (game === null) {
      return res.status(404).json({ error: "Game not found" });
    }
    const outcome = await queueListedLobby(
      {
        isCreator: (id) => game.isCreator(id),
        isPublic: () => game.isPublic(),
        isListed: () => game.isListed(),
        isQueued: () => game.isQueued(),
        inLobby: () => game.phase() === GamePhase.Lobby && !game.hasStarted(),
        startsAt: () => game.gameInfo().startsAt,
        autoStartAt: () => game.autoStartAt(),
        queueForPublic: () => game.queueForPublic(),
      },
      auth.persistentId,
      // Dev has no payment backend; skip the charge so the feature is
      // testable locally (same precedent as the listing subscription check).
      ServerEnv.env() === GameEnv.Dev
        ? async () => ({ type: "success" })
        : () =>
            payForLobbyQueue(token, game.id, analyticsPlatformFromUrl(req.url)),
    );
    if (outcome.status === 502) {
      log.warn("lobby queue payment failed", { gameID: game.id });
    } else if (outcome.status === 200) {
      log.info("lobby queued for public play", { gameID: game.id });
    }
    res.status(outcome.status).json(outcome.body);
  });

  // A player in a scheduled public lobby pays (plutonium, charged by the API
  // with their token) to move it to the front of its queue, right behind the
  // lobby that's counting down.
  app.post("/api/game/:id/boost", async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      return res.status(400).json({ error: "Authorization header required" });
    }
    const token = authHeader.substring("Bearer ".length);
    const auth = await verifyClientToken(token);
    if (auth.type !== "success") {
      return res.status(401).json({ error: "Invalid token" });
    }

    const game = gm.game(req.params.id);
    if (game === null) {
      return res.status(404).json({ error: "Game not found" });
    }
    const queue = ScheduledPublicGameTypeSchema.safeParse(
      game.gameInfo().publicGameType,
    );
    const outcome = await boostScheduledLobby(
      {
        hasConnectedClient: (id) => game.hasConnectedClient(id),
        isScheduledLobby: () =>
          queue.success &&
          game.isPublic() &&
          game.phase() === GamePhase.Lobby &&
          !game.hasStarted(),
        boostBlockedFor: (id) => game.boostBlockedFor(id),
        boostHeldFor: (id) => game.boostHeldFor(id),
        startsAt: () => game.gameInfo().startsAt,
        wouldMoveUp: () =>
          queue.success && lobbyService.boostWouldMove(game.id, queue.data),
        reserveBoost: (id) => game.reserveBoost(id),
        releaseBoost: () => game.releaseBoost(),
        holdBoostForPayer: () => game.holdBoostForPayer(),
        boost: () => game.boost(),
      },
      auth.persistentId,
      // Dev has no payment backend; skip the charge, like the queue route.
      ServerEnv.env() === GameEnv.Dev
        ? async () => ({ type: "success" })
        : () =>
            payForMapBoost(token, game.id, analyticsPlatformFromUrl(req.url)),
    );
    if (outcome.status === 502) {
      log.warn("map boost payment failed", { gameID: game.id });
    } else if (outcome.status === 200) {
      log.info("public lobby boosted", { gameID: game.id });
    }
    res.status(outcome.status).json(outcome.body);
  });

  // Singleplayer games run in the browser; the client beats here once a
  // minute so the worker can export how many are in progress (see
  // SingleplayerPresence). The id is client-minted and routes here by hash,
  // exactly like the game socket would.
  app.post("/api/singleplayer/:id/heartbeat", (req, res) => {
    const gameID = req.params.id;
    if (!isValidGameID(gameID)) {
      res.status(400).json({ error: "Invalid game ID" });
      return;
    }
    const platform = ClientPlatformSchema.safeParse(req.body?.platform);
    singleplayerPresence.heartbeat(
      gameID,
      platform.success ? platform.data : "unknown",
    );
    res.status(204).end();
  });

  app.get("/api/game/:id/exists", async (req, res) => {
    const lobbyId = req.params.id;
    const game = gm.game(lobbyId);
    res.json({
      exists: game !== null,
      ...(game !== null ? { ended: game.isOver() } : {}),
    });
  });

  registerLobbyInfoRoute({ app, gm, log });

  registerGamePreviewRoute({
    app,
    gm,
    workerId,
    log,
    baseDir: __dirname,
  });

  registerPlayerProfileRoute({ app, log, baseDir: __dirname });

  registerAdminBotRoutes({ app, gm, workerId, log });

  // WebSocket handling
  wss.on("connection", (ws: WebSocket, req) => {
    // Analytics only (it goes into the game record): the platform the client
    // put on the socket URL. Missing or unknown (an older client) is undefined.
    const analyticsPlatform = analyticsPlatformFromUrl(req.url);
    ws.on("message", async (message: Buffer) => {
      const ip = getClientIp(req);

      try {
        // Every frame is zbin (see ZbinWire.ts). Nothing before join carries a
        // dictionary-mapped id, so this decodes without a context.
        let clientMsg: ClientMessage;
        try {
          clientMsg = decodeClientMessage(message, undefined);
        } catch (e) {
          const error = String(e);
          log.warn("Error decoding client message", error);
          ws.send(
            encodeServerMessage(
              {
                type: "error",
                error,
              } satisfies ServerErrorMessage,
              undefined,
            ),
          );
          ws.close(CloseCode.BadRequest, CloseReason.InvalidMessage);
          return;
        }

        if (clientMsg.type === "ping") {
          // Ignore ping
          return;
        } else if (clientMsg.type !== "join" && clientMsg.type !== "rejoin") {
          log.warn(
            `Invalid message before join: ${JSON.stringify(clientMsg, replacer)}`,
          );
          return;
        }

        // Verify this worker should handle this game. Close loudly: the bare
        // return this replaces left the socket open with no reply, so a
        // misrouted client (stale bundle computing a worker index from an old
        // numWorkers) hung forever instead of being told to reload.
        const expectedWorkerId = ServerEnv.workerIndex(clientMsg.gameID);
        if (expectedWorkerId !== workerId) {
          log.warn(
            `Worker mismatch: Game ${clientMsg.gameID} should be on worker ${expectedWorkerId}, but this is worker ${workerId}`,
          );
          ws.close(CloseCode.WrongWorker, CloseReason.WrongWorker);
          return;
        }

        // The sim is deterministic only when every client in a game runs
        // identical code, so a client built from a different commit (e.g. a
        // tab left open across a deploy) would desync the game. Reject it
        // with a typed error the client answers by refreshing. A missing
        // commit means a pre-feature bundle, which is stale by definition.
        // The "desktop" placeholder is exempt: an Electron shell predating
        // OPE-358 injects it no matter how fresh its self-updating bundle is
        // (GameVersion.ts documents the shape as live), so treating it as a
        // mismatch would lock those players out permanently — and the
        // desktop error path is a terminal alert with no retry. The grace
        // dies with the last pre-OPE-358 shell.
        if (
          clientMsg.gitCommit !== ServerEnv.gitCommit() &&
          clientMsg.gitCommit !== "desktop"
        ) {
          log.info("rejecting version-mismatched client", {
            gameID: clientMsg.gameID,
            clientCommit: clientMsg.gitCommit,
          });
          ws.send(
            encodeServerMessage(
              {
                type: "error",
                error: "version_mismatch",
                gitCommit: ServerEnv.gitCommit(),
              } satisfies ServerErrorMessage,
              undefined,
            ),
          );
          // Normal closure: the typed error above is the whole message. The
          // client latches Normal silently, so nothing stacks on the alert; a
          // 4xxx rejection would pop a generic "connection refused" dialog on
          // top of it, and a retryable code makes it reconnect and loop.
          ws.close(CloseCode.Normal, "Version mismatch");
          return;
        }

        // Verify token signature
        const result = await verifyClientToken(clientMsg.token);
        if (result.type === "error") {
          log.warn(`Invalid token: ${result.message}`, {
            gameID: clientMsg.gameID,
          });
          ws.close(CloseCode.InternalError, CloseReason.InvalidToken);
          return;
        }
        if (isSocketClosed(ws)) {
          return;
        }
        const { persistentId, claims } = result;

        if (claims?.role === "banned") {
          ws.close(CloseCode.Banned, CloseReason.Banned);
          return;
        }

        if (clientMsg.type === "rejoin") {
          log.info("rejoining game", {
            gameID: clientMsg.gameID,
            persistentID: persistentId,
          });
          // Same staff recheck as a reconnecting join (reattachThenRecheckStaff).
          void rejoinOrClose(
            gm,
            log,
            workerId,
            ws,
            persistentId,
            clientMsg.gameID,
            clientMsg.lastTurn,
            { token: claims === null ? null : clientMsg.token },
          );
          return;
        }

        // Basic local screen as the fallback identity for the paths
        // join_verify doesn't cover: Dev and API failure (fail-open joins).
        // An approved join_verify overwrites it with the API's display-ready
        // pair below.
        let { username, clanTag } = censorPlayer(
          clientMsg.username,
          clientMsg.clanTag ?? null,
        );

        // Gate the join and screen the display name in one API call: status
        // is the Turnstile verdict, and the response carries the
        // display-ready (username, clanTag) pair, so a banned name is never
        // visible — not even in the lobby. The API handles three modes:
        // - `token`: Turnstile siteverify + name check (first joins with a
        //   token; an approved account join also issues/refreshes a 6h pass).
        // - `pass`: checks for an active 6h Turnstile pass for
        //   `(persistentId, ip)` + name check (signed-in account first joins
        //   that omit a token).
        // - `readmit`: name check alone (Steam-authenticated first joins, and
        //   already-admitted reconnects whose single-use token was already
        //   redeemed).
        // Re-admits only call out when the verdict could matter (pre-start,
        // with a changed identity); otherwise the reconnect proceeds with
        // zero API calls, keeping mass reconnects at game start off the
        // API. Runs before the rejoin attempt so a pre-start identity
        // change on refresh is screened before it is applied.
        let verifySkipped = false;
        const game = gm.game(clientMsg.gameID);
        const isReadmit = game?.wasAdmitted(persistentId) ?? false;
        const admissionGuard = createAdmissionGuard(
          game,
          persistentId,
          isReadmit,
        );
        if (ServerEnv.env() !== GameEnv.Dev) {
          const stored = game?.storedIdentity(persistentId) ?? null;
          const steamAuthed = isSteamAuthenticated(claims);
          const accountAuthed = clientAuth(claims) === "account";
          // SECURITY: the reject/skip/verify split (first joins must
          // present a token, Steam auth, or an eligible account pass; only
          // re-admits may skip) lives in planJoinVerify — see its doc comment.
          // Null-token first joins are sanctioned only for Steam-authenticated
          // joins (mode "readmit": signed provider="steam" claim stands in for
          // the bot check, name check still runs) and account-authenticated
          // joins (mode "pass": API verifies an active 6h pass for
          // persistentId + ip and runs the name check).
          const plan = planJoinVerify({
            isReadmit,
            gameStarted: game?.hasStarted() ?? false,
            turnstileToken: clientMsg.turnstileToken ?? null,
            identityUnchanged:
              stored !== null &&
              stored.username === clientMsg.username &&
              stored.clanTag === (clientMsg.clanTag ?? null),
            steamAuthed,
            accountAuthed,
          });
          if (steamAuthed && !isReadmit) {
            log.info(
              "Steam-authed join: skipping Turnstile siteverify (name check still runs)",
              { persistentID: persistentId, gameID: clientMsg.gameID },
            );
          }
          if (plan.action === "reject") {
            log.warn("Unauthorized: missing Turnstile token", {
              persistentID: persistentId,
              gameID: clientMsg.gameID,
            });
            ws.close(CloseCode.Unauthorized, CloseReason.TurnstileFailed);
            return;
          }
          if (plan.action === "verify") {
            if (plan.mode === "pass") {
              log.info("Account-authed join: verifying 6h Turnstile pass", {
                persistentID: persistentId,
                gameID: clientMsg.gameID,
              });
            }
            const verdict = await verifyJoin(
              ip,
              plan.token,
              clientMsg.username,
              clientMsg.clanTag ?? null,
              persistentId,
              plan.mode,
            );
            if (verdict.status === "approved" || verdict.status === "error") {
              admissionGuard.markAdmittedIfNeeded();
            }
            if (isSocketClosed(ws)) {
              return;
            }
            const resolved = resolveJoinVerdict(verdict, {
              username,
              clanTag,
            });
            if (resolved.action === "reject") {
              log.warn("Unauthorized: Turnstile token rejected", {
                persistentID: persistentId,
                gameID: clientMsg.gameID,
                mode: plan.mode,
                reason: resolved.reason,
                ...(resolved.errorCodes !== undefined && {
                  errorCodes: resolved.errorCodes,
                }),
              });
              ws.close(
                CloseCode.Unauthorized,
                plan.mode === "pass"
                  ? CloseReason.TurnstilePassRequired
                  : CloseReason.TurnstileFailed,
              );
              return;
            }
            username = resolved.username;
            clanTag = resolved.clanTag;

            if (verdict.status === "error") {
              const fields = {
                persistentID: persistentId,
                gameID: clientMsg.gameID,
                reason: verdict.reason,
              };
              if (verdict.degraded) {
                log.warn("join_verify degraded", fields);
              } else {
                log.error("join_verify error", fields);
              }
            }
          } else {
            verifySkipped = true;
          }
        }

        // Try to reconnect an existing client (e.g., page refresh) with the
        // screened identity — before the game starts, a refresh under a new
        // name updates the displayed identity like a fresh join would. When
        // the verify was skipped, no identity update is passed: the stored
        // identity was screened at admission and must not be clobbered by
        // the coarser local fallback.
        // If the pre-start reconnect introduces a new non-null clanTag, defer
        // rejoin until getUserMe + resolveClanTag verify clan ownership.
        const currentGame = gm.game(clientMsg.gameID);
        const needsClanOwnershipCheck = needsPreStartClanOwnershipCheck({
          verifySkipped,
          gameStarted: currentGame?.hasStarted() ?? false,
          stored: currentGame?.storedIdentity(persistentId) ?? null,
          incomingClanTag: clanTag,
        });
        // A staff player's pre-start reconnect also looks the account up, so
        // turning "Show staff tag" off and refreshing hides the tag and the
        // staff trackers. Only staff pay the API call, and it never holds the
        // reconnect: the socket is handed over first, then the lookup runs
        // in the background (reattachThenRecheckStaff).
        const needsStaffRecheck = needsPreStartStaffRecheck({
          startMessageBuilt: currentGame?.startMessageBuilt() ?? false,
          storedWearsStaff:
            currentGame?.storedWearsStaff(persistentId) ?? false,
        });
        if (!needsClanOwnershipCheck) {
          const { reattached } = reattachThenRecheckStaff({
            rejoin: () =>
              gm.rejoinClient(
                ws,
                persistentId,
                clientMsg.gameID,
                0,
                verifySkipped ? undefined : { username, clanTag },
              ),
            game: currentGame,
            persistentID: persistentId,
            needsStaffRecheck,
            token: claims === null ? null : clientMsg.token,
            onError: (error) =>
              log.warn("Staff recheck after reconnect failed", {
                persistentID: persistentId,
                gameID: clientMsg.gameID,
                error: String(error),
              }),
          });
          if (reattached) {
            return;
          }
        }

        let flares: string[] | undefined;
        let publicId: string | undefined;
        let friends: string[] = [];
        let ownedClanTags: string[] = [];
        let trusted = false;
        let warned = false;
        let scenarioEditor = false;
        let levelBadge: LevelBadge | undefined;
        // The real badge, kept so an anonymized join can swap it for a decoy.
        let realLevelBadge: LevelBadge | undefined;
        // The same draw on every join of this player in this game, so a
        // reconnect before the start doesn't change the badge the lobby saw.
        const decoyRandom = decoyRandomFor(clientMsg.gameID, persistentId);
        let cardRefs: PlayerCardRefs | null | undefined;
        // The staff tag, from the account lookup alone (staffRoleForJoin).
        let staffRole: StaffRole | null = null;
        let accountUsername:
          | {
              username?: string | null;
              usernameBase?: string | null;
              usernameStatus?: string;
            }
          | undefined;

        const allowedFlares = ServerEnv.allowedFlares();
        if (claims === null) {
          if (allowedFlares !== undefined) {
            log.warn("Unauthorized: Anonymous user attempted to join game");
            admissionGuard.rollback();
            ws.close(CloseCode.Unauthorized, CloseReason.LoginRequired);
            return;
          }
        } else {
          // Verify token and get player permissions
          const result = await getUserMe(clientMsg.token);
          if (result.type === "error") {
            const { code, reason } = userMeFailureClose(result);
            // Without the account, the staff tag can't be confirmed: hide it.
            if (
              needsClanOwnershipCheck &&
              code !== CloseCode.Unauthorized &&
              !isSocketClosed(ws) &&
              gm.rejoinClient(
                ws,
                persistentId,
                clientMsg.gameID,
                0,
                undefined,
                needsStaffRecheck,
              )
            ) {
              log.warn(
                "Account lookup failed on pre-start clan change; reattached with stored identity",
                {
                  persistentID: persistentId,
                  gameID: clientMsg.gameID,
                },
              );
              return;
            }
            log.warn(`Unauthorized: ${result.message}`, {
              persistentID: persistentId,
              gameID: clientMsg.gameID,
            });
            admissionGuard.rollback();
            ws.close(code, reason);
            return;
          }
          if (isSocketClosed(ws)) {
            return;
          }
          warned = result.response.pendingWarnings.length > 0;
          flares = result.response.player.flares;
          publicId = result.response.player.publicId;
          friends = result.response.player.friends;
          ownedClanTags = result.response.player.clans?.map((c) => c.tag) ?? [];
          accountUsername = result.response.player;
          trusted = result.response.player.trustTier === "trusted";
          scenarioEditor = result.response.player.scenarioEditor === true;
          // Display-only: the roster badge comes from this lookup alone, never
          // from the join message. A made-up one when the player hides their
          // level.
          realLevelBadge = levelBadgeFromProgress(
            result.response.player.progress,
          );
          levelBadge = levelBadgeForPlayer(result.response.player, decoyRandom);
          cardRefs = result.response.player.card;
          staffRole = staffRoleForJoin(result.response.player);

          if (allowedFlares !== undefined) {
            const allowed =
              allowedFlares.length === 0 ||
              allowedFlares.some((f) => flares?.includes(f));
            if (!allowed) {
              log.warn(
                "Forbidden: player without an allowed flare attempted to join game",
              );
              admissionGuard.rollback();
              ws.close(CloseCode.Forbidden, CloseReason.Forbidden);
              return;
            }
          }
        }

        // Enforce clan tag ownership: a player can wear a tag only if they're
        // a member; a real clan they're not in (or an unverifiable tag) is
        // dropped to prevent impersonation. Fictional tags pass through.
        const resolution = privilegeRefresher
          .get()
          .resolveClanTag(clanTag, ownedClanTags);
        if (resolution.dropped) {
          log.warn("Dropped clan tag: player is not a member", {
            persistentID: persistentId,
            gameID: clientMsg.gameID,
            clanTag,
          });
        }
        const resolvedClanTag = resolution.tag;

        if (
          needsClanOwnershipCheck &&
          gm.rejoinClient(
            ws,
            persistentId,
            clientMsg.gameID,
            0,
            { username, clanTag: resolvedClanTag },
            needsStaffRecheck && staffRole === null,
          )
        ) {
          return;
        }

        // After the last rejoin: a player reconnecting to a game they are in
        // keeps their seat. From the lookup rather than the token, which can
        // be 15 minutes old, so acknowledging lets the player straight in.
        if (warned) {
          log.info("Join refused: warning not acknowledged", {
            persistentID: persistentId,
            gameID: clientMsg.gameID,
          });
          admissionGuard.rollback();
          ws.close(CloseCode.WarningPending, CloseReason.WarningPending);
          return;
        }

        const cosmeticResult = privilegeRefresher
          .get()
          .isAllowed(flares ?? [], clientMsg.cosmetics ?? {}, staffRole);

        if (cosmeticResult.type === "forbidden") {
          log.warn(`Forbidden: ${cosmeticResult.reason}`, {
            persistentID: persistentId,
            gameID: clientMsg.gameID,
          });
          admissionGuard.rollback();
          ws.close(CloseCode.Forbidden, CloseReason.CosmeticsForbidden);
          return;
        }

        // Verified intent, not a claim to verify: the check stays only when
        // the account renders bare and the screened join name is that bare
        // name. The name itself is never replaced, so everything shown in the
        // lobby has been through censorPlayer and join_verify. An undefined
        // account is an anonymous persistent-ID join, which
        // resolveVerifiedJoin treats as Dev-only.
        const verifiedOutcome = resolveVerifiedJoin(
          cosmeticResult.cosmetics,
          username,
          accountUsername ?? null,
        );
        if (
          verifiedOutcome === "custom" &&
          clientMsg.cosmetics?.verified === true
        ) {
          log.info(
            "Verified intent not honoured: join name is not the account bare name",
            {
              persistentID: persistentId,
              gameID: clientMsg.gameID,
            },
          );
        }

        const { anonymized, hideClanTagInTeams, hideCard } =
          parseClientAnonymize(clientMsg.cosmetics?.anonymize);
        if (anonymized) {
          // A made-up badge, no higher than the real one, so the roster has
          // no gap to spot (LevelBadge.ts).
          levelBadge =
            realLevelBadge && decoyLevelBadge(realLevelBadge, decoyRandom);
          if (cosmeticResult.cosmetics.verified) {
            delete cosmeticResult.cosmetics.verified;
          }
          // Nothing staff-related beside an anonymous name: neither the tag
          // nor a staff-only card tracker.
          delete cosmeticResult.cosmetics.staff;
        }
        const resolvedCard = privilegeRefresher
          .get()
          .resolveCard(flares ?? [], cardRefs, publicId);

        // Create client and add to game
        const client = new Client(
          generateID(),
          persistentId,
          claims,
          claims?.role ?? null,
          flares,
          ip,
          username,
          resolvedClanTag,
          ws,
          cosmeticResult.cosmetics,
          publicId,
          friends,
          clientMsg.spectator === true,
          trusted,
          clientMsg.platform,
          clientMsg.device,
          levelBadge,
          // The staff trackers go wherever the tag goes: hidden when the
          // player plays anonymised or has turned "Show staff tag" off.
          cardForJoin(resolvedCard, { anonymized, staffRole }),
          scenarioEditor,
          anonymized,
          hideClanTagInTeams,
          hideCard,
          analyticsPlatform,
        );

        const joinResult = gm.joinClient(client, clientMsg.gameID);
        if (joinResult !== "joined" && joinResult !== "redirected") {
          admissionGuard.rollback();
        }

        if (joinResult === "not_found") {
          log.info(`game ${clientMsg.gameID} not found on worker ${workerId}`);
          ws.close(CloseCode.GameNotFound, CloseReason.GameNotFound);
        } else if (joinResult === "kicked") {
          log.warn(`kicked client tried to join game ${clientMsg.gameID}`, {
            gameID: clientMsg.gameID,
            workerId,
          });
          ws.close(CloseCode.GameClosed, CloseReason.CannotJoin);
        } else if (joinResult === "not_allowlisted") {
          log.info(`client not whitelisted for game ${clientMsg.gameID}`, {
            gameID: clientMsg.gameID,
            workerId,
          });
          ws.close(CloseCode.Forbidden, CloseReason.NotAllowlisted);
        } else if (joinResult === "not_trusted") {
          log.info(`untrusted client tried to join game ${clientMsg.gameID}`, {
            gameID: clientMsg.gameID,
            workerId,
          });
          ws.close(CloseCode.Forbidden, CloseReason.NotTrusted);
        } else if (joinResult === "redirected") {
          // Normal, not a rejection code: the game already sent this client
          // where to go, and Normal is the client's silent branch, so no
          // dialog appears while it navigates.
          log.info("client redirected to a pool sibling", {
            gameID: clientMsg.gameID,
            workerId,
          });
          ws.close(CloseCode.Normal, CloseReason.PoolRedirect);
        } else if (joinResult === "ended") {
          log.info(`client tried to join ended game ${clientMsg.gameID}`, {
            gameID: clientMsg.gameID,
            workerId,
          });
          ws.close(CloseCode.GameNotFound, CloseReason.GameEnded);
        } else if (joinResult === "rejected") {
          log.info(`client rejected from game ${clientMsg.gameID}`, {
            gameID: clientMsg.gameID,
            workerId,
          });
          ws.close(CloseCode.LobbyFull, CloseReason.LobbyFull);
        } else if (joinResult === "started") {
          log.info(`client joined game ${clientMsg.gameID} after it started`, {
            gameID: clientMsg.gameID,
            workerId,
          });
          ws.close(CloseCode.GameStarted, CloseReason.GameStarted);
        }

        // Handle other message types
      } catch (error) {
        ws.close(CloseCode.InternalError, CloseReason.InternalError);
        log.warn(
          `error handling websocket message for ${ipAnonymize(ip)}: ${error}`.substring(
            0,
            250,
          ),
        );
      }
    });

    ws.on("error", (error: Error) => {
      if ((error as any).code === "WS_ERR_UNEXPECTED_RSV_1") {
        ws.close(CloseCode.ProtocolError, CloseReason.ProtocolError);
      }
    });
    ws.on("close", () => {
      ws.removeAllListeners();
    });
  });

  // The load balancer will handle routing to this server based on path
  const PORT = ServerEnv.workerPortByIndex(workerId);
  server.listen(PORT, () => {
    log.info(`running on http://localhost:${PORT}`);
    log.info(`Handling requests with path prefix /w${workerId}/`);
    // Signal to the master process that this worker is ready
    lobbyService.sendReady(workerId);
    log.info(`signaled ready state to master`);
  });

  // Global error handler
  app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
    log.error(`Error in ${req.method} ${req.path}:`, err);
    res.status(500).json({ error: "An unexpected error occurred" });
  });

  // Process-level error handlers
  process.on("uncaughtException", (err) => {
    log.error(`uncaught exception:`, err);
  });

  process.on("unhandledRejection", (reason, promise) => {
    log.error(`unhandled rejection at:`, promise, "reason:", reason);
  });
}

function getClientIp(req: http.IncomingMessage): string {
  const cfIp = req.headers["cf-connecting-ip"];
  if (typeof cfIp === "string" && cfIp) return cfIp;
  return req.socket.remoteAddress ?? "unknown";
}

// Checks mutable lobby settings that make a lobby ineligible for public listing.
// Evaluated before and after the async subscription check to prevent TOCTOU races.
export function getListingEligibilityError(
  game: GameServer,
  maxPlayers?: number,
): string | null {
  if (game.isPublic() || game.hasStarted()) {
    return "Game cannot be listed";
  }
  if (game.hasJoinWhitelist()) {
    return "listing_whitelist_enabled";
  }
  if (game.hasHostCheats()) {
    return "listing_host_cheats_enabled";
  }
  if (game.gameConfig.crowdControl === true) {
    return "listing_crowd_control_enabled";
  }
  // A scenario lobby seats exactly its nations, whatever the dialog asks.
  const requested = game.hasScenario() ? undefined : maxPlayers;
  const cap =
    requested ?? (game.isListed() ? undefined : game.gameConfig.maxPlayers);
  if (cap !== undefined) {
    const effectiveCap =
      game.gameConfig.gameMode === GameMode.Team
        ? adjustForTeams(cap, game.gameConfig.playerTeams)
        : cap;
    const currentOrProjected = game.isListed()
      ? game.numPlayers()
      : game.projectedPlayerCountForMaxPlayers(effectiveCap);
    if (effectiveCap <= currentOrProjected) {
      return "listing_max_players_too_low";
    }
    if (effectiveCap > MAX_HOSTED_LOBBY_PLAYERS) {
      return "listing_max_players_too_high";
    }
  }
  return null;
}

// Returns true when a pre-start reconnect introduces a new non-null clanTag
// that must be checked against ownedClanTags via resolveClanTag() before
// rejoinClient() can apply it.
export function needsPreStartClanOwnershipCheck(opts: {
  verifySkipped: boolean;
  gameStarted: boolean;
  stored: { username: string; clanTag: string | null } | null;
  incomingClanTag: string | null;
}): boolean {
  if (opts.verifySkipped || opts.gameStarted || opts.stored === null) {
    return false;
  }
  return (
    opts.incomingClanTag !== null &&
    opts.incomingClanTag !== opts.stored.clanTag
  );
}
