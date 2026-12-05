import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../src/client/Auth", () => ({
  getPlayToken: async () => "tok",
}));
vi.mock("../../src/client/ClientEnv", () => ({
  ClientEnv: {
    gameHttpBase: () => "https://jeu.example.fr",
    gameWorkerPath: () => "w1",
  },
}));

import {
  shareLobbyOnDiscord,
  storedHostName,
} from "../../src/client/DiscordShare";

function answer(status: number, body?: unknown) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }));
}

describe("shareLobbyOnDiscord", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  test("posts to the lobby's worker with the token and the host name", async () => {
    localStorage.setItem("username", "Max");
    const fetchMock = answer(204);
    vi.stubGlobal("fetch", fetchMock);

    expect(await shareLobbyOnDiscord("abcd1234")).toEqual({ ok: true });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, any];
    expect(url).toBe("https://jeu.example.fr/w1/api/game/abcd1234/discord");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer tok");
    expect(JSON.parse(init.body)).toEqual({ hostName: "Max" });
  });

  test.each([
    ["discord_not_configured", "not_configured"],
    ["discord_wait", "wait"],
    ["discord_lobby_closed", "closed"],
    ["discord_failed", "failed"],
    ["something_else", "failed"],
  ])("maps the server error %s to %s", async (error, reason) => {
    vi.stubGlobal("fetch", answer(409, { error }));
    expect(await shareLobbyOnDiscord("abcd1234")).toEqual({
      ok: false,
      reason,
    });
  });

  test("a network failure is a plain failure, not a throw", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    expect(await shareLobbyOnDiscord("abcd1234")).toEqual({
      ok: false,
      reason: "failed",
    });
  });

  test("the host name is empty when none was typed", () => {
    expect(storedHostName()).toBe("");
  });
});
