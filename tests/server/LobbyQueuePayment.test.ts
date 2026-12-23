import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  payForLobbyQueue,
  payForMapBoost,
} from "../../src/server/LobbyQueuePayment";
import { ServerEnv } from "../../src/server/ServerEnv";

describe("lobby fee charges", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.spyOn(ServerEnv, "jwtIssuer").mockReturnValue("https://api.test");
    vi.spyOn(ServerEnv, "apiKey").mockReturnValue("key");
    fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("passes the player's platform on to the API", async () => {
    await expect(payForLobbyQueue("tok", "g1", "ios")).resolves.toEqual({
      type: "success",
    });
    await payForMapBoost("tok", "g1", "steam");
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "https://api.test/users/@me/lobby_queue?client_platform=ios",
      "https://api.test/users/@me/map_boost?client_platform=steam",
    ]);
  });

  it("sends no platform when the client gave none", async () => {
    await payForLobbyQueue("tok", "g1");
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://api.test/users/@me/lobby_queue",
    );
  });
});
