import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { promptPlace, submitFeedbackAnswer } = vi.hoisted(() => ({
  promptPlace: vi.fn(() => "home"),
  submitFeedbackAnswer: vi.fn(),
}));
vi.mock("../../src/client/FeedbackPlacement", () => ({ promptPlace }));
vi.mock("../../src/client/FeedbackPollApi", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/client/FeedbackPollApi")
  >()),
  submitFeedbackAnswer,
  dismissFeedbackPoll: vi.fn(async () => true),
}));
vi.mock("../../src/client/Cosmetics", () => ({
  broadcastFreshUserMe: vi.fn(async () => false),
}));
vi.mock("../../src/client/Auth", () => ({
  currentPublicId: () => "me",
  currentSessionSub: () => "sub",
}));
vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string) => key,
}));

import type { FeedbackPollCard } from "../../src/client/components/FeedbackPollCard";
import "../../src/client/components/FeedbackPollCard";
import "../../src/client/components/FeedbackPollSpot";
import type { FeedbackPollSpot } from "../../src/client/components/FeedbackPollSpot";
import { EXPERIMENTS_CHANGED } from "../../src/client/Experiments";
import {
  closeFeedbackPoll,
  retireFeedbackRound,
} from "../../src/client/FeedbackPollApi";

// Each test its own round: a closed one is remembered for the page.
let rounds = 0;
let round = { id: "", extraQuestion: null, rewardGames: 10 };
const me = (publicId = "me") =>
  ({
    user: {},
    player: {
      publicId,
      feedbackPoll: { round, answered: false, dismissed: false },
    },
  }) as unknown as UserMeResponse;
const profile = (detail: UserMeResponse | false) =>
  document.dispatchEvent(new CustomEvent("userMeResponse", { detail }));

describe("feedback-poll-spot", () => {
  let el: FeedbackPollSpot;
  const card = () => el.querySelector<FeedbackPollCard>("feedback-poll-card");
  const settle = async () => {
    await new Promise((done) => setTimeout(done));
    await el.updateComplete;
    await card()?.updateComplete;
  };
  async function mount(place: "home" | "lobby" = "home") {
    el = document.createElement("feedback-poll-spot") as FeedbackPollSpot;
    el.setAttribute("place", place);
    document.body.appendChild(el);
    await settle();
  }
  async function shown() {
    await mount();
    profile(me());
    await settle();
    expect(card()).not.toBeNull();
    card()!.querySelector("textarea")!.value = "Half written";
  }

  beforeEach(() => {
    round = { ...round, id: String(++rounds) };
    promptPlace.mockReset().mockReturnValue("home");
    profile(false);
  });
  afterEach(() => {
    el.remove();
    vi.restoreAllMocks();
  });

  it("asks in its own place only, and says where", async () => {
    promptPlace.mockReturnValue("lobby");
    profile(me());
    await mount("home");
    expect(card()).toBeNull();
    el.remove();
    await mount("lobby");
    expect(card()!.source).toBe("lobby");
    expect(card()!.account).toBe("me");
    expect(card()!.round.id).toBe(round.id);
  });

  it("asks once the groups arrive, if they come last", async () => {
    promptPlace.mockReturnValue("end_screen");
    await mount();
    profile(me());
    await settle();
    expect(card()).toBeNull();
    promptPlace.mockReturnValue("home");
    document.dispatchEvent(new CustomEvent(EXPERIMENTS_CHANGED));
    await settle();
    expect(card()).not.toBeNull();
  });

  it("keeps what's being written through a failed or repeated profile", async () => {
    await shown();
    const before = card();
    profile(false);
    await settle();
    profile(me());
    await settle();
    promptPlace.mockReturnValue("end_screen");
    document.dispatchEvent(new CustomEvent(EXPERIMENTS_CHANGED));
    await settle();
    expect(card()).toBe(before);
    expect(card()!.querySelector("textarea")!.value).toBe("Half written");
  });

  it.each([
    [
      "the session ends",
      () => document.dispatchEvent(new CustomEvent("session-cleared")),
    ],
    [
      "another account signs in with nothing to answer",
      () =>
        profile({
          user: {},
          player: { publicId: "other" },
        } as unknown as UserMeResponse),
    ],
    [
      "the card closes",
      () => card()!.dispatchEvent(new CustomEvent("feedback-closed")),
    ],
    [
      "the round is answered in the menu's dialog",
      () => retireFeedbackRound("me", round.id),
    ],
    [
      "the round is closed in the menu's dialog",
      () => closeFeedbackPoll("me", round.id),
    ],
  ])("goes when %s", async (_when, act) => {
    await shown();
    act();
    await settle();
    expect(card()).toBeNull();
  });

  it("starts afresh for another account", async () => {
    await shown();
    profile(me("other"));
    await settle();
    expect(card()!.account).toBe("other");
    expect(card()!.querySelector("textarea")!.value).toBe("");
  });

  it("stays to say thanks for an answer given here", async () => {
    submitFeedbackAnswer.mockResolvedValue({
      status: "ok",
      booster: "active",
      games: 10,
    });
    await shown();
    card()!.querySelector<HTMLElement>('[data-feedback-score="8"]')!.click();
    await settle();
    card()!.querySelector<HTMLElement>("[data-feedback-submit]")!.click();
    await settle();
    expect(card()!.textContent).toContain("feedback_poll.thanks");
    expect(submitFeedbackAnswer.mock.calls[0][0].source).toBe("home");
    card()!.querySelector<HTMLElement>("[data-feedback-close]")!.click();
    await settle();
    expect(card()).toBeNull();
  });

  it("shows nothing for a session that ended while the card loaded", async () => {
    await mount();
    let loaded = () => {};
    Object.assign(el, {
      loadCard: () => new Promise<void>((done) => (loaded = done)),
    });
    profile(me());
    document.dispatchEvent(new CustomEvent("session-cleared"));
    loaded();
    await settle();
    expect(card()).toBeNull();
  });

  it("shows nothing when the card fails to load", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await mount();
    Object.assign(el, {
      loadCard: () => Promise.reject(new Error("offline")),
    });
    profile(me());
    await settle();
    expect(card()).toBeNull();
    expect(warn).toHaveBeenCalled();
  });
});
