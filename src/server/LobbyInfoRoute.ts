import type express from "express";
import type { Request, Response } from "express";
import { timingSafeEqualStr } from "./AdminBotRoutes";
import type { GameManager } from "./GameManager";
import { verifyClientToken } from "./jwt";
import type { logger } from "./Logger";
import { ServerEnv } from "./ServerEnv";

/**
 * GET /api/game/:id — a game's settings, whether a private lobby is listed,
 * and (for a private lobby that shows names) its host. Never the roster.
 *
 * Two callers read it, and the route answers only them:
 *  - the site Worker, building a link preview, which sends the shared
 *    LOBBY_PREVIEW_KEY (see ServerEnv.lobbyPreviewKey);
 *  - someone already in the game, player or spectator (the in-game host panel
 *    asks whether the lobby is listed), who sends their play token and must
 *    have joined this game. The answer has no roster, so this is not a seat
 *    check.
 *
 * Anyone else gets 401. While LOBBY_PREVIEW_KEY is unset the check is off and
 * every caller gets the same trimmed answer, so a deployment can ship this
 * before its Worker sends the key.
 */
export function registerLobbyInfoRoute(opts: {
  app: express.Express;
  gm: GameManager;
  log: typeof logger;
}) {
  const { app, gm, log } = opts;

  app.get(
    "/api/game/:id",
    async (req: Request<{ id: string }>, res: Response) => {
      const game = gm.game(req.params.id);
      if (game === null) {
        log.info(`lobby ${req.params.id} not found`);
        return res.status(404).json({ error: "Game not found" });
      }

      const key = ServerEnv.lobbyPreviewKey();
      if (key !== undefined && !hasPreviewKey(req, key)) {
        const persistentId = await persistentIdFromToken(req);
        if (
          persistentId === null ||
          game.storedIdentity(persistentId) === null
        ) {
          return res.status(401).json({ error: "Unauthorized" });
        }
      }

      res.json(game.previewInfo());
    },
  );

  app.get(
    "/api/game/:id/exists",
    async (req: Request<{ id: string }>, res: Response) => {
      const game = gm.game(req.params.id);
      let archived = game?.hasArchived() ?? false;
      if (archived && game !== null) {
        const persistentId = await persistentIdFromToken(req);
        if (
          persistentId !== null &&
          game.storedIdentity(persistentId) !== null
        ) {
          // A player or spectator already on the roster (e.g. reloading during
          // "Keep Playing") should rejoin their live game instead of being
          // routed to the replay frozen at the win.
          archived = false;
        }
      }
      res.json({
        exists: game !== null,
        ...(archived ? { archived: true } : {}),
      });
    },
  );
}

function hasPreviewKey(req: Request, key: string): boolean {
  const provided = req.headers[ServerEnv.lobbyPreviewHeader()];
  return typeof provided === "string" && timingSafeEqualStr(provided, key);
}

// The persistentId behind a valid play token, or null.
async function persistentIdFromToken(req: Request): Promise<string | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) return null;
  const auth = await verifyClientToken(authHeader.substring("Bearer ".length));
  return auth.type === "success" ? auth.persistentId : null;
}
