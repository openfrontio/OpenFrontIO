import { UserMeResponseSchema } from "@openfront/shared/ApiSchemas";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/ApiBase", () => ({
  getApiBase: () => "https://api.test",
}));
const auth = vi.hoisted(() => ({
  header: "Bearer t",
  id: "me" as string | null,
}));
vi.mock("../../src/client/Auth", () => ({
  getAuthHeader: async () => auth.header,
  currentPublicId: () => auth.id,
}));
vi.mock("../../src/client/GameVersion", () => ({
  currentGameVersion: () => "v0.38.0",
}));

import {
  closedFeedbackPoll,
  closeFeedbackPoll,
  dismissFeedbackPoll,
  FEEDBACK_POLL_CLOSED,
  feedbackPrompt,
  openFeedbackPoll,
  submitFeedbackAnswer,
} from "../../src/client/FeedbackPollApi";

const round = { id: "7", extraQuestion: null, rewardGames: 10 };
const me = (feedbackPoll?: unknown) =>
  UserMeResponseSchema.parse({
    user: {},
    player: {
      publicId: "me",
      adfree: false,
      unlimitedRanked: false,
      canCreatePublicLobbies: false,
      achievements: { singleplayerMap: [] },
      friends: [],
      subscription: null,
      feedbackPoll,
    },
  });

describe("openFeedbackPoll", () => {
  it("is the open round until it is answered", () => {
    const poll = { round, answered: false, dismissed: true };
    expect(openFeedbackPoll(me(poll))).toEqual(round);
    expect(openFeedbackPoll(me({ ...poll, answered: true }))).toBeNull();
    expect(openFeedbackPoll(me({ ...poll, round: null }))).toBeNull();
    expect(openFeedbackPoll(false)).toBeNull();
  });

  it("a missing or malformed poll never fails the profile", () => {
    expect(openFeedbackPoll(me())).toBeNull();
    expect(openFeedbackPoll(me({ round: 3 }))).toBeNull();
  });
});

describe("feedbackPrompt", () => {
  const poll = { round, answered: false, dismissed: false };
  it("is the round to ask about, until it's answered or closed", () => {
    expect(feedbackPrompt(me(poll))).toEqual({ round, account: "me" });
    expect(feedbackPrompt(me({ ...poll, answered: true }))).toBeNull();
    expect(feedbackPrompt(me({ ...poll, dismissed: true }))).toBeNull();
    expect(feedbackPrompt(me({ ...poll, round: null }))).toBeNull();
    expect(feedbackPrompt(false)).toBeNull();
    const closed = vi.fn();
    document.addEventListener(FEEDBACK_POLL_CLOSED, closed, { once: true });
    closeFeedbackPoll("me", "60");
    expect(closed).toHaveBeenCalledTimes(1);
    expect(
      feedbackPrompt(me({ ...poll, round: { ...round, id: "60" } })),
    ).toBeNull();
  });
});

describe("closeFeedbackPoll", () => {
  // A reload: the page's own memory is gone.
  async function reloaded() {
    vi.resetModules();
    return await import("../../src/client/FeedbackPollApi");
  }

  it("outlives a reload, for that account and round only", async () => {
    closeFeedbackPoll("me", "70");
    const { closedFeedbackPoll } = await reloaded();
    expect(closedFeedbackPoll("me", "70")).toBe(true);
    expect(closedFeedbackPoll("me", "71")).toBe(false);
    expect(closedFeedbackPoll("other", "70")).toBe(false);
  });

  it("still holds on the page when storage is refused", () => {
    const refuse = () => {
      throw new Error("denied");
    };
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(refuse);
    closeFeedbackPoll("me", "72");
    expect(closedFeedbackPoll("me", "72")).toBe(true);
    expect(closedFeedbackPoll("me", "73")).toBe(false);
    vi.restoreAllMocks();
  });
});

describe("submitFeedbackAnswer", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = {
    roundId: "7",
    score: 8,
    reason: "Fun",
    source: "home" as const,
  };
  const reply = (status: number, body: object) => {
    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(JSON.stringify(body), { status }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  it("sends the game version with the answer", async () => {
    const fetchMock = reply(200, {
      booster: "queued",
      games: 10,
      boosters: [],
    });
    expect(await submitFeedbackAnswer(answer, "me")).toEqual({
      status: "ok",
      booster: "queued",
      games: 10,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.test/users/@me/feedback_poll/answer");
    expect(JSON.parse(String(init.body))).toEqual({
      ...answer,
      gameVersion: "v0.38.0",
    });
  });

  it("says where the player closed it", async () => {
    const fetchMock = reply(200, {});
    expect(await dismissFeedbackPoll("7", "me", "lobby")).toBe(true);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({
      roundId: "7",
      source: "lobby",
    });
  });

  it.each([
    ["another account", "other"],
    // Another tab's sign-in can arrive with this very token refresh.
    ["an account not known yet", null],
  ])("sends nothing once the token is %s's", async (_name, id) => {
    const fetchMock = reply(200, {});
    auth.id = id;
    expect(await submitFeedbackAnswer(answer, "me")).toEqual({
      status: "other_account",
    });
    expect(await dismissFeedbackPoll("7", "me", "home")).toBe(false);
    auth.id = "me";
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends nothing with no token", async () => {
    const fetchMock = reply(200, {});
    auth.header = "";
    expect(await submitFeedbackAnswer(answer, "me")).toEqual({
      status: "signed_out",
    });
    auth.header = "Bearer t";
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads a 403 as closed only when the API says why", async () => {
    reply(403, { reason: "no_account" });
    expect((await submitFeedbackAnswer(answer, "me")).status).toBe("closed");
    // Cloudflare's own block (a word in the reason, say): they can reword it.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>Blocked</html>", { status: 403 })),
    );
    expect((await submitFeedbackAnswer(answer, "me")).status).toBe("error");
  });

  it("reads a 404 as closed only when the API says the round is", async () => {
    reply(404, { reason: "round_closed" });
    expect((await submitFeedbackAnswer(answer, "me")).status).toBe("closed");
    // No such route for now (an API rollback), or polls switched off.
    reply(404, {});
    expect((await submitFeedbackAnswer(answer, "me")).status).toBe("error");
  });

  it.each([
    [409, "already_answered"],
    [500, "error"],
    [401, "signed_out"],
  ])("reads %i as %s", async (status, expected) => {
    reply(status, {});
    expect(await submitFeedbackAnswer(answer, "me")).toEqual({
      status: expected,
    });
  });
});
