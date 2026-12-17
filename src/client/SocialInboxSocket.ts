import {
  type InboxEntry,
  InboxEntrySchema,
  parseInboxEntries,
} from "@openfront/shared/ApiSchemas";
import { getApiBase } from "./Api";
import { fetchSocialSocketTicket } from "./LobbyInviteApi";

const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

export interface SocialInboxSocketCallbacks {
  onSnapshot: (entries: InboxEntry[], serverTime: number) => void;
  onEntryAdded: (entry: InboxEntry, serverTime: number) => void;
  onEntryRemoved: (id: string) => void;
  onConnectionChange?: (connected: boolean) => void;
  getExpectedSub?: () => string | null;
}

/**
 * Builds the `ws://` or `wss://` URL for `GET /social/socket?ticket=...` from `getApiBase()`.
 */
export function buildSocialSocketUrl(ticket: string): string {
  const apiBase = getApiBase().replace(/\/+$/, "");
  const wsBase = apiBase.replace(/^http(s?):\/\//i, "ws$1://");
  return `${wsBase}/social/socket?ticket=${encodeURIComponent(ticket)}`;
}

/**
 * One-per-tab WebSocket client for `/social/socket`.
 *
 * Fetches a fresh single-use 30s ticket via `POST /social/socket-ticket` on every
 * connect and reconnect. Server -> client JSON frames only; unknown frame types and
 * unknown inbox entry types are silently ignored.
 */
export class SocialInboxSocket {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private backoffMs = INITIAL_BACKOFF_MS;
  private connected = false;
  private active = false;
  private generation = 0;

  constructor(private readonly callbacks: SocialInboxSocketCallbacks) {}

  isConnected(): boolean {
    return this.connected;
  }

  connect(): void {
    if (this.active) return;
    this.active = true;
    this.backoffMs = INITIAL_BACKOFF_MS;
    const gen = ++this.generation;
    void this.openWithFreshTicket(gen);
  }

  disconnect(): void {
    this.active = false;
    this.generation++;
    this.clearReconnectTimer();
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      socket.close();
    }
    this.setConnected(false);
  }

  private setConnected(next: boolean): void {
    if (this.connected === next) return;
    this.connected = next;
    this.callbacks.onConnectionChange?.(next);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(gen: number): void {
    if (!this.active || gen !== this.generation) return;
    this.clearReconnectTimer();
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.active || gen !== this.generation) return;
      void this.openWithFreshTicket(gen);
    }, delay);
  }

  private async openWithFreshTicket(gen: number): Promise<void> {
    const ticketRes = await fetchSocialSocketTicket(
      this.callbacks.getExpectedSub?.(),
    );
    if (!this.active || gen !== this.generation) return;
    if (ticketRes === false) {
      this.scheduleReconnect(gen);
      return;
    }

    let socket: WebSocket;
    try {
      socket = new WebSocket(buildSocialSocketUrl(ticketRes.ticket));
    } catch {
      this.scheduleReconnect(gen);
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (gen !== this.generation || this.ws !== socket) {
        socket.close();
        return;
      }
      this.backoffMs = INITIAL_BACKOFF_MS;
      this.setConnected(true);
    };

    socket.onmessage = (event: MessageEvent) => {
      if (gen !== this.generation || this.ws !== socket) return;
      if (typeof event.data !== "string") return;
      this.handleFrame(event.data);
    };

    socket.onerror = () => {
      // onclose will follow and trigger reconnect with backoff
    };

    socket.onclose = () => {
      if (this.ws === socket) {
        this.ws = null;
      }
      if (gen !== this.generation) return;
      this.setConnected(false);
      this.scheduleReconnect(gen);
    };
  }

  private handleFrame(raw: string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    const frame = msg as Record<string, unknown>;

    if (frame.type === "snapshot") {
      if (
        !Array.isArray(frame.entries) ||
        typeof frame.serverTime !== "number" ||
        !Number.isFinite(frame.serverTime)
      ) {
        return;
      }
      const entries = parseInboxEntries(frame.entries);
      this.callbacks.onSnapshot(entries, frame.serverTime);
      return;
    }

    if (frame.type === "entry_added") {
      if (
        typeof frame.serverTime !== "number" ||
        !Number.isFinite(frame.serverTime)
      ) {
        return;
      }
      const parsed = InboxEntrySchema.safeParse(frame.entry);
      if (parsed.success) {
        this.callbacks.onEntryAdded(parsed.data, frame.serverTime);
      }
      return;
    }

    if (frame.type === "entry_removed") {
      if (typeof frame.id === "string" && frame.id.length > 0) {
        this.callbacks.onEntryRemoved(frame.id);
      }
      return;
    }

    // Unknown frame types (e.g. future presence frames) are intentionally ignored.
  }
}
