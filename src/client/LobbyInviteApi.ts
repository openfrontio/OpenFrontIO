import {
  type InboxEntry,
  type LobbyInviteSendStatus,
  parseInboxEntries,
  SendLobbyInvitesResponseSchema,
  SocialInboxRawResponseSchema,
  type SocialSocketTicketResponse,
  SocialSocketTicketResponseSchema,
} from "@openfront/shared/ApiSchemas";
import { getApiBase } from "./Api";
import { getAuthHeader } from "./Auth";
import { ClientEnv } from "./ClientEnv";
import { ensureServerList } from "./ServerList";

export function decodeJwtSub(authHeader: string): string | null {
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7)
    : authHeader;
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(
      base64.length + ((4 - (base64.length % 4)) % 4),
      "=",
    );
    const payload = JSON.parse(atob(padded)) as { sub?: unknown };
    return typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}

/**
 * Feature flag gating the `/social` lobby invite UI and inbox socket until
 * the backend `/social` API is live.
 */
export const SOCIAL_LOBBY_INVITES_ENABLED = false;

let socialLobbyInvitesOverride: boolean | null = null;

export function isSocialLobbyInvitesEnabled(): boolean {
  return socialLobbyInvitesOverride ?? SOCIAL_LOBBY_INVITES_ENABLED;
}

export function setSocialLobbyInvitesEnabledForTest(
  enabled: boolean | null,
): void {
  socialLobbyInvitesOverride = enabled;
}

class AccountCredentialMismatchError extends Error {
  constructor() {
    super("Social credential does not match active profile");
  }
}

async function socialFetch(
  path: string,
  options?: RequestInit,
  expectedSub?: string | null,
): Promise<Response> {
  const authHeader = await getAuthHeader();
  if (expectedSub) {
    const actualSub = decodeJwtSub(authHeader);
    if (actualSub !== expectedSub) {
      throw new AccountCredentialMismatchError();
    }
  }
  return fetch(`${getApiBase()}${path}`, {
    ...options,
    headers: {
      Accept: "application/json",
      ...options?.headers,
      Authorization: authHeader,
    },
  });
}

function parseRetryAfterSeconds(res: Response): number {
  const header = res.headers?.get?.("Retry-After");
  if (header) {
    const parsed = Number.parseInt(header, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
    const asDate = Date.parse(header);
    if (Number.isFinite(asDate)) {
      const diff = Math.ceil((asDate - Date.now()) / 1000);
      if (diff > 0) return diff;
    }
  }
  return 30;
}

export type SendLobbyInvitesBatchResult =
  | {
      ok: true;
      results: Array<{ publicId: string; status: LobbyInviteSendStatus }>;
      serverTime: number;
    }
  | {
      ok: false;
      retryAfterSeconds?: number;
      retryAfterMs?: number;
    };

/**
 * Sends private lobby invitations to 1–50 target `publicId`s via `POST /social/lobby-invites`.
 */
export async function sendLobbyInvites(
  gameID: string,
  targets: string[],
): Promise<SendLobbyInvitesBatchResult> {
  if (!gameID || targets.length === 0) {
    return { ok: false };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await socialFetch("/social/lobby-invites", {
      signal: controller.signal,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ gameID, targets }),
    });
    if (res.status === 429) {
      const retryAfterSeconds = parseRetryAfterSeconds(res);
      return {
        ok: false,
        retryAfterSeconds,
        retryAfterMs: retryAfterSeconds * 1000,
      };
    }
    if (!res.ok) {
      return { ok: false };
    }
    const parsed = SendLobbyInvitesResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn("sendLobbyInvites: zod failed", parsed.error);
      return { ok: false };
    }
    return {
      ok: true,
      results: parsed.data.results,
      serverTime: parsed.data.serverTime,
    };
  } catch (err) {
    console.error("sendLobbyInvites failed:", err);
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

export type SendLobbyInviteResult = {
  ok: boolean;
  status?: LobbyInviteSendStatus;
  retryAfterSeconds?: number;
  retryAfterMs?: number;
};

/**
 * Sends a single lobby invite via `POST /social/lobby-invites`.
 * Both `"sent"` and `"already_sent"` resolve as `{ ok: true }` so the UI shows "Invited".
 */
export async function sendLobbyInvite(
  gameID: string,
  targetPublicId: string,
): Promise<SendLobbyInviteResult> {
  const batch = await sendLobbyInvites(gameID, [targetPublicId]);
  if (!batch.ok) {
    return {
      ok: false,
      retryAfterSeconds: batch.retryAfterSeconds,
      retryAfterMs: batch.retryAfterMs,
    };
  }
  const entry = batch.results.find((r) => r.publicId === targetPublicId);
  if (!entry) {
    return { ok: false };
  }
  if (entry.status === "sent" || entry.status === "already_sent") {
    return { ok: true, status: entry.status };
  }
  return { ok: false, status: entry.status };
}

export type FetchSocialInboxResult = {
  entries: InboxEntry[];
  serverTime: number;
};

/**
 * Fetches live inbox entries via `GET /social/inbox`.
 * Each entry is parsed individually so unknown future types are skipped without dropping valid ones.
 */
export async function fetchSocialInbox(
  expectedSub?: string | null,
): Promise<FetchSocialInboxResult | false> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await socialFetch(
      "/social/inbox",
      {
        signal: controller.signal,
      },
      expectedSub,
    );
    if (!res.ok) return false;
    const raw = SocialInboxRawResponseSchema.safeParse(await res.json());
    if (!raw.success) {
      console.warn("fetchSocialInbox: zod failed", raw.error);
      return false;
    }
    return {
      entries: parseInboxEntries(raw.data.entries),
      serverTime: raw.data.serverTime,
    };
  } catch (err) {
    console.warn("fetchSocialInbox failed:", err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Dismisses an inbox entry via `DELETE /social/inbox/:id` (204 idempotent).
 */
export async function dismissInboxEntry(
  id: string,
  expectedSub?: string | null,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await socialFetch(
      `/social/inbox/${encodeURIComponent(id)}`,
      {
        signal: controller.signal,
        method: "DELETE",
      },
      expectedSub,
    );
    return res.status === 204 || res.ok;
  } catch (err) {
    console.warn("dismissInboxEntry failed:", err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Requests a single-use 30s WebSocket ticket via `POST /social/socket-ticket`.
 */
export async function fetchSocialSocketTicket(
  expectedSub?: string | null,
): Promise<SocialSocketTicketResponse | false> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await socialFetch(
      "/social/socket-ticket",
      {
        signal: controller.signal,
        method: "POST",
      },
      expectedSub,
    );
    if (!res.ok) return false;
    const parsed = SocialSocketTicketResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn("fetchSocialSocketTicket: zod failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch (err) {
    console.warn("fetchSocialSocketTicket failed:", err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export interface LobbyInviteDetails {
  gameMode?: string;
  map?: string;
  playerCount?: number;
  maxPlayers?: number;
}

export type FetchLobbyInviteDetailsResult =
  | { status: "active"; details: LobbyInviteDetails }
  | { status: "gone" }
  | { status: "error" };

const LOBBY_DETAILS_TIMEOUT_MS = 5_000;

/**
 * Fetches live lobby metadata (mode, map, player count) from the lobby's own game server
 * via `GET /api/game/:gameID` using `ClientEnv.gameHttpBase` + `ClientEnv.gameWorkerPath`.
 * Returns `{ status: "gone" }` if the lobby returns 404 or has already started.
 */
export async function fetchLobbyInviteDetails(
  gameID: string,
  signal?: AbortSignal,
): Promise<FetchLobbyInviteDetailsResult> {
  if (signal?.aborted) {
    return { status: "error" };
  }
  const timeoutController = new AbortController();
  const onCallerAbort = () => timeoutController.abort();
  signal?.addEventListener("abort", onCallerAbort, { once: true });
  const timer = setTimeout(
    () => timeoutController.abort(),
    LOBBY_DETAILS_TIMEOUT_MS,
  );
  try {
    await ensureServerList().catch(() => {});
    if (ClientEnv.gameLetterUnknown(gameID)) {
      return { status: "error" };
    }
    const workerPath = ClientEnv.gameWorkerPath(gameID);
    const prefix = workerPath ? `/${workerPath}` : "";
    const url = `${ClientEnv.gameHttpBase(gameID)}${prefix}/api/game/${encodeURIComponent(gameID)}`;
    const res = await fetch(url, {
      signal: timeoutController.signal,
      headers: { Accept: "application/json" },
    });
    if (res.status === 404) {
      return { status: "gone" };
    }
    if (!res.ok) {
      return { status: "error" };
    }
    const json = (await res.json()) as {
      started?: unknown;
      startsAt?: unknown;
      serverTime?: unknown;
      clients?: Array<{ spectator?: unknown }>;
      gameConfig?: {
        gameMode?: unknown;
        gameMap?: unknown;
        maxPlayers?: unknown;
      };
    } | null;
    if (!json || typeof json !== "object") {
      return { status: "error" };
    }
    if (json.started === true) {
      return { status: "gone" };
    }
    if (
      typeof json.startsAt === "number" &&
      typeof json.serverTime === "number" &&
      json.startsAt <= json.serverTime
    ) {
      return { status: "gone" };
    }
    const playerCount = Array.isArray(json.clients)
      ? json.clients.filter((c) => c?.spectator !== true).length
      : undefined;
    return {
      status: "active",
      details: {
        gameMode:
          typeof json.gameConfig?.gameMode === "string"
            ? json.gameConfig.gameMode
            : undefined,
        map:
          typeof json.gameConfig?.gameMap === "string"
            ? json.gameConfig.gameMap
            : undefined,
        playerCount,
        maxPlayers:
          typeof json.gameConfig?.maxPlayers === "number"
            ? json.gameConfig.maxPlayers
            : undefined,
      },
    };
  } catch (err) {
    console.warn("fetchLobbyInviteDetails failed:", err);
    return { status: "error" };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCallerAbort);
  }
}
