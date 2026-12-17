import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getApiBaseMock, getAuthHeaderMock, ensureServerListMock } = vi.hoisted(
  () => ({
    getApiBaseMock: vi.fn(() => "https://api.openfront.io"),
    getAuthHeaderMock: vi.fn(async () => "Bearer test-jwt"),
    ensureServerListMock: vi.fn(async () => undefined),
  }),
);

vi.mock("../../src/client/Api", () => ({
  getApiBase: getApiBaseMock,
}));

vi.mock("../../src/client/Auth", () => ({
  getAuthHeader: getAuthHeaderMock,
}));

vi.mock("../../src/client/ServerList", () => ({
  ensureServerList: ensureServerListMock,
}));

import { ClientEnv } from "../../src/client/ClientEnv";
import {
  dismissInboxEntry,
  fetchLobbyInviteDetails,
  fetchSocialInbox,
  fetchSocialSocketTicket,
  isSocialLobbyInvitesEnabled,
  sendLobbyInvite,
  setSocialLobbyInvitesEnabledForTest,
} from "../../src/client/LobbyInviteApi";

describe("LobbyInviteApi (/social v1)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    setSocialLobbyInvitesEnabledForTest(null);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    setSocialLobbyInvitesEnabledForTest(null);
  });

  it("defaults the feature flag to disabled", () => {
    expect(isSocialLobbyInvitesEnabled()).toBe(false);
    setSocialLobbyInvitesEnabledForTest(true);
    expect(isSocialLobbyInvitesEnabled()).toBe(true);
  });

  it("sendLobbyInvite treats sent and already_sent as ok and not_eligible as failure", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [{ publicId: "pubBob01", status: "sent" }],
            serverTime: 1000,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [{ publicId: "pubBob01", status: "already_sent" }],
            serverTime: 1001,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [{ publicId: "pubEve01", status: "not_eligible" }],
            serverTime: 1002,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const sent = await sendLobbyInvite("AbCd1234", "pubBob01");
    expect(sent).toEqual({ ok: true, status: "sent" });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.openfront.io/social/lobby-invites",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ gameID: "AbCd1234", targets: ["pubBob01"] }),
      }),
    );

    const already = await sendLobbyInvite("AbCd1234", "pubBob01");
    expect(already).toEqual({ ok: true, status: "already_sent" });

    const ineligible = await sendLobbyInvite("AbCd1234", "pubEve01");
    expect(ineligible).toEqual({ ok: false, status: "not_eligible" });
  });

  it("sendLobbyInvite parses Retry-After on 429", async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response("", {
        status: 429,
        headers: { "Retry-After": "12" },
      }),
    ) as unknown as typeof fetch;

    const res = await sendLobbyInvite("AbCd1234", "pubBob01");
    expect(res).toEqual({
      ok: false,
      retryAfterSeconds: 12,
      retryAfterMs: 12_000,
    });
  });

  it("fetchSocialInbox parses each entry individually and skips unknown/invalid entries", async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          entries: [
            {
              id: "inv-1",
              type: "lobby_invite",
              gameID: "AbCd1234",
              createdAt: 1000,
              expiresAt: 301_000,
              from: { publicId: "pubAlice", username: "Alice.1234" },
            },
            {
              id: "future-1",
              type: "clan_announcement",
              createdAt: 1000,
              expiresAt: 301_000,
              from: { publicId: "pubAlice", username: null },
            },
            { id: "broken", type: "lobby_invite", gameID: "bad id!" },
          ],
          serverTime: 2000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    const res = await fetchSocialInbox();
    expect(res).toEqual({
      entries: [
        {
          id: "inv-1",
          type: "lobby_invite",
          gameID: "AbCd1234",
          createdAt: 1000,
          expiresAt: 301_000,
          from: { publicId: "pubAlice", username: "Alice.1234" },
        },
      ],
      serverTime: 2000,
    });
  });

  it("dismissInboxEntry calls DELETE /social/inbox/:id and accepts 204", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const ok = await dismissInboxEntry("inv-1");
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.openfront.io/social/inbox/inv-1",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("fetchSocialSocketTicket calls POST /social/socket-ticket", async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ ticket: "tk-123", expiresAt: 50_000 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    const res = await fetchSocialSocketTicket();
    expect(res).toEqual({ ticket: "tk-123", expiresAt: 50_000 });
  });

  it("fetchLobbyInviteDetails extracts mode/map/players and flags 404 or started lobbies as gone", async () => {
    vi.spyOn(ClientEnv, "gameLetterUnknown").mockReturnValue(false);
    vi.spyOn(ClientEnv, "gameHttpBase").mockReturnValue(
      "https://s1.openfront.io",
    );
    vi.spyOn(ClientEnv, "gameWorkerPath").mockReturnValue("w2");

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            gameID: "AbCd1234",
            serverTime: 10_000,
            clients: [
              { clientID: "c1" },
              { clientID: "c2" },
              { clientID: "c3", spectator: true },
            ],
            gameConfig: {
              gameMode: "Team",
              gameMap: "World",
              maxPlayers: 8,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(new Response("Not found", { status: 404 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            gameID: "AbCd1234",
            startsAt: 9_000,
            serverTime: 10_000,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const active = await fetchLobbyInviteDetails("AbCd1234");
    expect(active).toEqual({
      status: "active",
      details: {
        gameMode: "Team",
        map: "World",
        playerCount: 2,
        maxPlayers: 8,
      },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://s1.openfront.io/w2/api/game/AbCd1234",
      expect.objectContaining({ headers: { Accept: "application/json" } }),
    );

    expect(await fetchLobbyInviteDetails("AbCd1234")).toEqual({
      status: "gone",
    });
    expect(await fetchLobbyInviteDetails("AbCd1234")).toEqual({
      status: "gone",
    });
  });

  it("treats started private lobbies as gone even without startsAt", async () => {
    vi.spyOn(ClientEnv, "gameLetterUnknown").mockReturnValue(false);
    vi.spyOn(ClientEnv, "gameHttpBase").mockReturnValue(
      "https://s1.openfront.io",
    );
    vi.spyOn(ClientEnv, "gameWorkerPath").mockReturnValue("w2");
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          gameID: "AbCd1234",
          started: true,
          serverTime: 10_000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    expect(await fetchLobbyInviteDetails("AbCd1234")).toEqual({
      status: "gone",
    });
  });

  it("returns error without fetching when game letter is unknown", async () => {
    vi.spyOn(ClientEnv, "gameLetterUnknown").mockReturnValue(true);
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    expect(await fetchLobbyInviteDetails("zAbCd123")).toEqual({
      status: "error",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects social inbox and socket ticket requests when credential sub mismatches active profile", async () => {
    const userBHeader = `Bearer header.${btoa(JSON.stringify({ sub: "user-b" }))}.sig`;
    getAuthHeaderMock.mockResolvedValueOnce(userBHeader);
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    expect(await fetchSocialInbox("user-a")).toBe(false);
    getAuthHeaderMock.mockResolvedValueOnce(userBHeader);
    expect(await fetchSocialSocketTicket("user-a")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
