import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getApiBaseMock, fetchSocialSocketTicketMock } = vi.hoisted(() => ({
  getApiBaseMock: vi.fn(() => "https://api.openfront.io"),
  fetchSocialSocketTicketMock: vi.fn(),
}));

vi.mock("../../src/client/Api", () => ({
  getApiBase: getApiBaseMock,
}));

vi.mock("../../src/client/LobbyInviteApi", () => ({
  fetchSocialSocketTicket: fetchSocialSocketTicketMock,
}));

import {
  buildSocialSocketUrl,
  SocialInboxSocket,
} from "../../src/client/SocialInboxSocket";

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  close(): void {
    this.closed = true;
  }

  triggerOpen(): void {
    this.onopen?.();
  }

  triggerMessage(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
  }

  triggerClose(): void {
    this.onclose?.();
  }
}

describe("SocialInboxSocket", () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    MockWebSocket.instances = [];
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    globalThis.WebSocket = originalWebSocket;
  });

  it("builds wss URL from https API base", () => {
    expect(buildSocialSocketUrl("tk+1")).toBe(
      "wss://api.openfront.io/social/socket?ticket=tk%2B1",
    );
  });

  it("fetches a fresh ticket on connect and reconnect, parses valid frames, and skips unknown types", async () => {
    fetchSocialSocketTicketMock
      .mockResolvedValueOnce({ ticket: "tk-1", expiresAt: 30_000 })
      .mockResolvedValueOnce({ ticket: "tk-2", expiresAt: 60_000 });

    const onSnapshot = vi.fn();
    const onEntryAdded = vi.fn();
    const onEntryRemoved = vi.fn();
    const onConnectionChange = vi.fn();

    const sock = new SocialInboxSocket({
      onSnapshot,
      onEntryAdded,
      onEntryRemoved,
      onConnectionChange,
    });

    sock.connect();
    await vi.advanceTimersByTimeAsync(0);

    expect(MockWebSocket.instances).toHaveLength(1);
    const ws1 = MockWebSocket.instances[0];
    expect(ws1.url).toBe("wss://api.openfront.io/social/socket?ticket=tk-1");

    ws1.triggerOpen();
    expect(sock.isConnected()).toBe(true);
    expect(onConnectionChange).toHaveBeenCalledWith(true);

    // Snapshot with 1 valid entry + 1 unknown future entry
    ws1.triggerMessage({
      type: "snapshot",
      serverTime: 1000,
      entries: [
        {
          id: "inv-1",
          type: "lobby_invite",
          gameID: "AbCd1234",
          createdAt: 500,
          expiresAt: 300_500,
          from: { publicId: "pubA", username: "Alice" },
        },
        {
          id: "unk-1",
          type: "future_type",
          createdAt: 500,
          expiresAt: 300_500,
          from: { publicId: "pubA", username: null },
        },
      ],
    });
    expect(onSnapshot).toHaveBeenCalledWith(
      [
        {
          id: "inv-1",
          type: "lobby_invite",
          gameID: "AbCd1234",
          createdAt: 500,
          expiresAt: 300_500,
          from: { publicId: "pubA", username: "Alice" },
        },
      ],
      1000,
    );

    // Unknown frame type (future presence frame) is ignored
    ws1.triggerMessage({ type: "presence_update", online: ["pubA"] });
    expect(onEntryAdded).not.toHaveBeenCalled();

    // Valid entry_added
    ws1.triggerMessage({
      type: "entry_added",
      serverTime: 2000,
      entry: {
        id: "inv-2",
        type: "lobby_invite",
        gameID: "EfGh5678",
        createdAt: 1500,
        expiresAt: 301_500,
        from: { publicId: "pubB", username: null },
      },
    });
    expect(onEntryAdded).toHaveBeenCalledTimes(1);

    // entry_removed
    ws1.triggerMessage({ type: "entry_removed", id: "inv-1" });
    expect(onEntryRemoved).toHaveBeenCalledWith("inv-1");

    // Close triggers backoff reconnect with a fresh ticket
    ws1.triggerClose();
    expect(sock.isConnected()).toBe(false);
    expect(onConnectionChange).toHaveBeenCalledWith(false);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(MockWebSocket.instances).toHaveLength(2);
    expect(MockWebSocket.instances[1].url).toBe(
      "wss://api.openfront.io/social/socket?ticket=tk-2",
    );

    sock.disconnect();
    expect(MockWebSocket.instances[1].closed).toBe(true);
  });
});
