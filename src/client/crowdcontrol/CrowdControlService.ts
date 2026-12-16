import { z } from "zod";

// Both are assigned by Crowd Control. The app is flagged public and signs in
// with PKCE, so neither is a secret.
export const CROWD_CONTROL_APP_ID = "ccaid-01m8vjytr55tjye3z9hagwrfpe";
export const CROWD_CONTROL_GAME_PACK_ID = "x_OpenFront";

const PUBSUB_URL = "wss://pubsub.crowdcontrol.live/";
const OPENAPI_URL = "https://openapi.crowdcontrol.live";
const TOKEN_KEY = "crowdControl.token";
const GROUPS: CrowdControlGroup[] = ["screen", "gameplay"];
const SCOPES = ["profile:read", "session:write", "session:control"];
// The server drops a socket after 10 idle minutes, and after 2 hours whatever
// happens, without always sending a close event. A missed pong or the 2 hour
// mark is treated as a drop.
const PING_INTERVAL_MS = 9 * 60_000;
const PONG_TIMEOUT_MS = 15_000;
const SOCKET_LIFETIME_MS = 115 * 60_000;
const RECONNECT_DELAYS_MS = [1_000, 5_000, 15_000, 60_000];
const SESSION_STOP_RETRIES_MS = [5_000, 30_000];
// The last delay repeats for as long as the game lasts.
const SESSION_START_RETRIES_MS = [5_000, 15_000, 60_000];

export type CrowdControlState =
  | { kind: "unavailable" }
  | { kind: "disconnected"; error?: string }
  | { kind: "connecting" }
  | { kind: "awaiting_auth"; url: string; code: string }
  | { kind: "connected"; name: string };

export interface CrowdControlEffectRequest {
  requestID: string;
  effectID: string;
  durationSec: number | null;
  requester: string | null;
}

export type CrowdControlOutcome =
  | { status: "success" }
  | { status: "timed"; durationMs: number }
  | { status: "failTemporary" | "failPermanent"; message: string };

export interface CrowdControlEffectHandler {
  apply(request: CrowdControlEffectRequest): CrowdControlOutcome;
  // The streamer ended a running timed effect from their dashboard.
  cancel(requestID: string): void;
}

export type TimedStatus = "timedPause" | "timedResume" | "timedEnd";

// Effect groups in docs/crowd-control/menu.json, greyed out in the viewers'
// menu while their effects can't run.
export type CrowdControlGroup = "screen" | "gameplay";

const EventSchema = z.object({
  domain: z.string(),
  type: z.string(),
  payload: z.unknown(),
});
const AuthCodeSchema = z.object({ code: z.string(), url: z.string() });
const AuthErrorSchema = z.object({ message: z.string() });
const SubscriptionResultSchema = z.object({ success: z.string().array() });
const EffectRequestSchema = z.object({
  requestID: z.string(),
  effect: z.object({
    effectID: z.string(),
    duration: z.number().optional(),
  }),
  requester: z.object({ name: z.string() }).optional(),
});
const TimedUpdateSchema = z.object({
  requestID: z.string(),
  status: z.string(),
});
const TokenResponseSchema = z.object({ token: z.string() });
const SessionStartSchema = z.object({ gameSessionID: z.string() });
const JwtPayloadSchema = z.object({
  ccUID: z.string(),
  name: z.string(),
  exp: z.number(),
});
type JwtPayload = z.infer<typeof JwtPayloadSchema>;

export type SocketLike = Pick<
  WebSocket,
  "readyState" | "send" | "close" | "onopen" | "onmessage" | "onclose"
>;

export interface CrowdControlDeps {
  appID: string;
  gamePackID: string;
  openSocket: (url: string) => SocketLike;
  fetch: typeof fetch;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  now: () => number;
}

export class CrowdControlService {
  private current: CrowdControlState;
  private listeners = new Set<(s: CrowdControlState) => void>();
  private handler: CrowdControlEffectHandler | null = null;

  private socket: SocketLike | null = null;
  private token: string | null = null;
  private codeVerifier: string | null = null;
  // Whether the player wants a connection, so a dropped socket comes back.
  private wanted = false;
  // Bumped on every connect and disconnect, so a sign-in that finishes after
  // the player gave up on it is dropped.
  private attempt = 0;
  private reconnectAttempt = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private lifetimeTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  // Whether the player is in a game. A Crowd Control session only runs while
  // they are, so viewers can't buy effects while the streamer is in menus.
  private inGame = false;
  // Bumped on every game, so a session start that lands after the player
  // moved on is stopped rather than kept.
  private game = 0;
  private sessionStarting = false;
  private startFailures = 0;
  private startRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private gameSessionID: string | null = null;
  private available: Record<CrowdControlGroup, boolean> = {
    screen: false,
    gameplay: false,
  };

  constructor(private deps: CrowdControlDeps) {
    this.current =
      deps.appID === "" || deps.gamePackID === ""
        ? { kind: "unavailable" }
        : { kind: "disconnected" };
  }

  state(): CrowdControlState {
    return this.current;
  }

  isConnected(): boolean {
    return this.current.kind === "connected";
  }

  onChange(listener: (s: CrowdControlState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setEffectHandler(handler: CrowdControlEffectHandler | null): void {
    this.handler = handler;
  }

  // Reconnects a streamer who signed in earlier, e.g. after a page reload.
  resume(): void {
    if (this.current.kind !== "disconnected") return;
    if (this.validStoredToken() !== null) this.connect();
  }

  connect(): void {
    if (this.current.kind !== "disconnected") return;
    this.wanted = true;
    this.attempt++;
    this.token = this.validStoredToken();
    this.watchExpiry();
    this.setState({ kind: "connecting" });
    this.openSocket();
  }

  disconnect(): void {
    this.wanted = false;
    this.attempt++;
    this.cancelStartRetry();
    this.stopSession();
    this.token = null;
    this.watchExpiry();
    this.deps.storage.removeItem(TOKEN_KEY);
    this.closeSocket();
    if (this.current.kind !== "unavailable") {
      this.setState({ kind: "disconnected" });
    }
  }

  // Every group starts unavailable until setAvailable says otherwise.
  enterGame(): void {
    this.inGame = true;
    this.game++;
    this.cancelStartRetry();
    this.available = { screen: false, gameplay: false };
    if (this.isConnected()) void this.startSession();
  }

  leaveGame(): void {
    this.inGame = false;
    this.cancelStartRetry();
    this.stopSession();
  }

  setAvailable(group: CrowdControlGroup, available: boolean): void {
    if (this.available[group] === available) return;
    this.available[group] = available;
    if (this.gameSessionID !== null) {
      this.rpc("effectReport", [this.groupReport(group)]);
    }
  }

  reportTimed(
    requestID: string,
    status: TimedStatus,
    timeRemainingMs?: number,
  ): void {
    this.respond(requestID, status, "", timeRemainingMs);
  }

  private setState(next: CrowdControlState): void {
    this.current = next;
    for (const listener of this.listeners) listener(next);
  }

  // Every Crowd Control call needs the token, so once it expires the session
  // can't even be stopped. Sign out while there's still time to stop it.
  private watchExpiry(): void {
    if (this.expiryTimer !== null) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    const payload = this.token === null ? null : decodeJwt(this.token);
    if (payload === null) return;
    const delay = payload.exp * 1000 - 60_000 - this.deps.now();
    this.expiryTimer = setTimeout(
      () => {
        this.disconnect();
        this.setState({ kind: "disconnected", error: "token_expired" });
      },
      Math.max(0, delay),
    );
  }

  private validStoredToken(): string | null {
    const token = this.deps.storage.getItem(TOKEN_KEY);
    if (token === null) return null;
    const payload = decodeJwt(token);
    // Leave a minute of slack so a token doesn't expire mid-handshake.
    if (payload === null || payload.exp * 1000 < this.deps.now() + 60_000) {
      this.deps.storage.removeItem(TOKEN_KEY);
      return null;
    }
    return token;
  }

  private openSocket(): void {
    this.closeSocket();
    const socket = this.deps.openSocket(PUBSUB_URL);
    this.socket = socket;
    socket.onopen = () => {
      this.reconnectAttempt = 0;
      this.pingTimer = setInterval(() => this.ping(socket), PING_INTERVAL_MS);
      this.lifetimeTimer = setTimeout(
        () => this.onSocketLost(socket),
        SOCKET_LIFETIME_MS,
      );
      if (this.token !== null) {
        this.subscribe();
      } else {
        void this.requestAuthCode();
      }
    };
    socket.onmessage = (ev) => {
      if (typeof ev.data === "string") this.onMessage(ev.data);
    };
    socket.onclose = () => this.onSocketLost(socket);
  }

  private ping(socket: SocketLike): void {
    this.send({ action: "ping" });
    this.pongTimer ??= setTimeout(
      () => this.onSocketLost(socket),
      PONG_TIMEOUT_MS,
    );
  }

  private onSocketLost(socket: SocketLike): void {
    if (this.socket !== socket) return;
    this.closeSocket();
    if (!this.wanted) return;
    if (this.token === null) {
      // Mid sign-in: the auth code belonged to that socket.
      this.wanted = false;
      this.attempt++;
      this.setState({ kind: "disconnected", error: "connection_lost" });
      return;
    }
    this.setState({ kind: "connecting" });
    const delay =
      RECONNECT_DELAYS_MS[
        Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)
      ];
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.wanted) this.openSocket();
    }, delay);
  }

  private closeSocket(): void {
    this.stopPing();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  private stopPing(): void {
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    if (this.pongTimer !== null) clearTimeout(this.pongTimer);
    if (this.lifetimeTimer !== null) clearTimeout(this.lifetimeTimer);
    this.pingTimer = null;
    this.pongTimer = null;
    this.lifetimeTimer = null;
  }

  private send(message: unknown): void {
    if (this.socket?.readyState !== 1) return;
    this.socket.send(JSON.stringify(message));
  }

  private async requestAuthCode(): Promise<void> {
    this.codeVerifier = randomBase64Url(32);
    const codeChallenge = await sha256Base64Url(this.codeVerifier);
    this.send({
      action: "generate-auth-code",
      data: {
        appID: this.deps.appID,
        codeChallenge,
        codeChallengeMethod: "S256",
        scopes: SCOPES,
        packs: [this.deps.gamePackID],
      },
    });
  }

  private subscribe(): void {
    const payload = this.token === null ? null : decodeJwt(this.token);
    if (payload === null) return;
    this.send({
      action: "subscribe",
      data: { token: this.token, topics: [`pub/${payload.ccUID}`] },
    });
  }

  private onMessage(raw: string): void {
    if (raw === "pong") {
      if (this.pongTimer !== null) clearTimeout(this.pongTimer);
      this.pongTimer = null;
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    const event = EventSchema.safeParse(parsed);
    if (!event.success) return;
    const { type, payload } = event.data;
    switch (type) {
      case "application-auth-code": {
        const p = AuthCodeSchema.safeParse(payload);
        if (p.success) {
          this.setState({
            kind: "awaiting_auth",
            url: p.data.url,
            code: p.data.code,
          });
        }
        break;
      }
      case "application-auth-code-redeemed": {
        const p = AuthCodeSchema.pick({ code: true }).safeParse(payload);
        if (p.success) void this.redeem(p.data.code);
        break;
      }
      case "application-auth-code-error": {
        const p = AuthErrorSchema.safeParse(payload);
        this.fail(p.success ? p.data.message : "auth_failed");
        break;
      }
      case "subscription-result": {
        const p = SubscriptionResultSchema.safeParse(payload);
        if (p.success && p.data.success.length > 0) {
          const payload = this.token === null ? null : decodeJwt(this.token);
          this.setState({ kind: "connected", name: payload?.name ?? "" });
          // A reconnect mid-game keeps the session it already has, but
          // reports sent while the socket was down were lost.
          if (this.inGame && this.gameSessionID === null) {
            void this.startSession();
          } else if (this.inGame) {
            this.rpc(
              "effectReport",
              GROUPS.map((g) => this.groupReport(g)),
            );
          }
        } else {
          // The token was refused, so the next attempt signs in afresh. Stop
          // the session while there's still a token to stop it with.
          this.stopSession();
          this.deps.storage.removeItem(TOKEN_KEY);
          this.token = null;
          this.watchExpiry();
          this.fail("subscribe_failed");
        }
        break;
      }
      case "effect-request": {
        const p = EffectRequestSchema.safeParse(payload);
        if (p.success) this.onEffectRequest(p.data);
        break;
      }
      case "timed-effect-update": {
        const p = TimedUpdateSchema.safeParse(payload);
        if (p.success && p.data.status === "end") {
          this.handler?.cancel(p.data.requestID);
        }
        break;
      }
    }
  }

  private async redeem(code: string): Promise<void> {
    if (this.codeVerifier === null) return;
    const attempt = this.attempt;
    try {
      const res = await this.deps.fetch(
        `${OPENAPI_URL}/auth/application/token`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            appID: this.deps.appID,
            code,
            codeVerifier: this.codeVerifier,
          }),
        },
      );
      if (!res.ok) throw new Error(`token exchange: ${res.status}`);
      const { token } = TokenResponseSchema.parse(await res.json());
      if (attempt !== this.attempt) return;
      if (decodeJwt(token) === null) throw new Error("unreadable token");
      this.codeVerifier = null;
      this.token = token;
      this.watchExpiry();
      this.deps.storage.setItem(TOKEN_KEY, token);
      this.setState({ kind: "connecting" });
      this.subscribe();
    } catch (e) {
      if (attempt !== this.attempt) return;
      console.warn("Crowd Control sign-in failed", e);
      this.fail("auth_failed");
    }
  }

  private async startSession(): Promise<void> {
    if (!this.inGame || this.sessionStarting) return;
    this.sessionStarting = true;
    const game = this.game;
    const token = this.token;
    const reported = { ...this.available };
    try {
      const res = await this.api("/game-session/start", {
        gamePackID: this.deps.gamePackID,
        effectReportArgs: GROUPS.map((g) => this.groupReport(g)),
      });
      const { gameSessionID } = SessionStartSchema.parse(await res.json());
      if (!this.inGame || game !== this.game || token !== this.token) {
        // The player left, moved on to another game or disconnected while it
        // started.
        this.stopSessionID(gameSessionID, token);
        return;
      }
      this.gameSessionID = gameSessionID;
      this.startFailures = 0;
      const changed = GROUPS.filter((g) => this.available[g] !== reported[g]);
      if (changed.length > 0) {
        this.rpc(
          "effectReport",
          changed.map((g) => this.groupReport(g)),
        );
      }
    } catch (e) {
      console.warn("Crowd Control session start failed", e);
      if (this.inGame && game === this.game && this.isConnected()) {
        const delays = SESSION_START_RETRIES_MS;
        const delay = delays[Math.min(this.startFailures++, delays.length - 1)];
        this.startRetryTimer = setTimeout(() => {
          this.startRetryTimer = null;
          void this.startSession();
        }, delay);
      }
    } finally {
      this.sessionStarting = false;
      if (
        this.inGame &&
        game !== this.game &&
        this.gameSessionID === null &&
        this.isConnected()
      ) {
        void this.startSession();
      }
    }
  }

  private groupReport(group: CrowdControlGroup) {
    return {
      id: crypto.randomUUID(),
      identifierType: "group",
      ids: [group],
      status: this.available[group] ? "menuAvailable" : "menuUnavailable",
      stamp: Math.floor(this.deps.now() / 1000),
    };
  }

  private cancelStartRetry(): void {
    this.startFailures = 0;
    if (this.startRetryTimer === null) return;
    clearTimeout(this.startRetryTimer);
    this.startRetryTimer = null;
  }

  private stopSession(): void {
    const id = this.gameSessionID;
    if (id === null) return;
    this.gameSessionID = null;
    this.stopSessionID(id, this.token);
  }

  // A session left running keeps the viewers' menu open, so a failed stop is
  // retried a couple of times. It takes the session's token, which a
  // disconnect clears before the retries run.
  private stopSessionID(id: string, token: string | null, retry = 0): void {
    if (token === null) return;
    this.api("/game-session/stop", { gameSessionID: id }, token).catch(() => {
      const delay = SESSION_STOP_RETRIES_MS[retry];
      if (delay === undefined) return;
      setTimeout(() => this.stopSessionID(id, token, retry + 1), delay);
    });
  }

  private fail(error: string): void {
    this.wanted = false;
    this.cancelStartRetry();
    this.closeSocket();
    this.setState({ kind: "disconnected", error });
  }

  private async api(
    path: string,
    body: unknown,
    token = this.token,
  ): Promise<Response> {
    const res = await this.deps.fetch(`${OPENAPI_URL}${path}`, {
      method: "POST",
      headers: {
        Authorization: `cc-auth-token ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res;
  }

  private onEffectRequest(p: z.infer<typeof EffectRequestSchema>): void {
    const request: CrowdControlEffectRequest = {
      requestID: p.requestID,
      effectID: p.effect.effectID,
      durationSec: p.effect.duration ?? null,
      requester: p.requester?.name ?? null,
    };
    // Every open tab hears every request. Only the one running the session
    // answers, or a tab with no game would refund what the game tab applied.
    if (this.handler === null || this.gameSessionID === null) return;
    let outcome: CrowdControlOutcome;
    try {
      outcome = this.handler.apply(request);
    } catch (e) {
      console.error("Crowd Control effect failed", e);
      outcome = { status: "failTemporary", message: "Effect failed" };
    }
    switch (outcome.status) {
      case "success":
        this.respond(request.requestID, "success", "");
        break;
      case "timed":
        this.respond(request.requestID, "success", "");
        this.respond(request.requestID, "timedBegin", "", outcome.durationMs);
        break;
      default:
        this.respond(request.requestID, outcome.status, outcome.message);
    }
  }

  private respond(
    requestID: string,
    status: string,
    message: string,
    timeRemaining?: number,
  ): void {
    this.rpc("effectResponse", [
      {
        id: crypto.randomUUID(),
        request: requestID,
        status,
        message,
        stamp: Math.floor(this.deps.now() / 1000),
        ...(timeRemaining === undefined
          ? {}
          : { timeRemaining: Math.max(0, Math.round(timeRemaining)) }),
      },
    ]);
  }

  private rpc(method: string, args: unknown[]): void {
    if (this.token === null) return;
    this.send({
      action: "rpc",
      data: {
        token: this.token,
        call: { type: "call", id: crypto.randomUUID(), method, args },
      },
    });
  }
}

function decodeJwt(token: string): JwtPayload | null {
  const part = token.split(".")[1];
  if (part === undefined) return null;
  try {
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/"));
    const parsed = JwtPayloadSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function randomBase64Url(byteLength: number): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return toBase64Url(new Uint8Array(digest));
}

let instance: CrowdControlService | null = null;

export function crowdControl(): CrowdControlService {
  instance ??= new CrowdControlService({
    appID: CROWD_CONTROL_APP_ID,
    gamePackID: CROWD_CONTROL_GAME_PACK_ID,
    openSocket: (url) => new WebSocket(url),
    fetch: (input, init) => fetch(input, init),
    storage: localStorage,
    now: () => Date.now(),
  });
  return instance;
}
