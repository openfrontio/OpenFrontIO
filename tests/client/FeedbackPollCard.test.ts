import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { submitFeedbackAnswer, dismissFeedbackPoll, broadcastFreshUserMe, who } =
  vi.hoisted(() => ({
    submitFeedbackAnswer: vi.fn(),
    dismissFeedbackPoll: vi.fn(async () => true),
    broadcastFreshUserMe: vi.fn(async () => false),
    who: { id: "me" as string | null },
  }));
vi.mock("../../src/client/FeedbackPollApi", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/client/FeedbackPollApi")
  >()),
  submitFeedbackAnswer,
  dismissFeedbackPoll,
}));
vi.mock("../../src/client/Cosmetics", () => ({ broadcastFreshUserMe }));
vi.mock("../../src/client/Auth", () => ({ currentPublicId: () => who.id }));
vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, params?: object) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));

import {
  FeedbackPollCard,
  showFeedbackPollDialog,
} from "../../src/client/components/FeedbackPollCard";

const round = {
  id: "7",
  extraQuestion: null as string | null,
  rewardGames: 10,
};

describe("feedback-poll-card", () => {
  let el: FeedbackPollCard;
  const closed = vi.fn();

  async function mount(over: Partial<typeof round> = {}) {
    el = document.createElement("feedback-poll-card") as FeedbackPollCard;
    el.round = { ...round, ...over };
    el.account = "me";
    el.addEventListener("feedback-closed", closed);
    document.body.appendChild(el);
    await el.updateComplete;
  }
  const q = <T extends HTMLElement>(sel: string) => el.querySelector<T>(sel);
  const submit = () => q<HTMLButtonElement>("[data-feedback-submit]")!;
  async function score(n: number) {
    q(`[data-feedback-score="${n}"]`)!.click();
    await el.updateComplete;
  }
  async function send() {
    submit().click();
    await vi.waitFor(() => expect(submitFeedbackAnswer).toHaveBeenCalled());
    await Promise.resolve();
    await el.updateComplete;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    who.id = "me";
    submitFeedbackAnswer.mockResolvedValue({
      status: "ok",
      booster: "active",
      games: 10,
    });
  });
  afterEach(() =>
    document
      .querySelectorAll("feedback-poll-card, feedback-poll-dialog")
      .forEach((n) => n.remove()),
  );

  it("leads with the reward and needs only a score", async () => {
    await mount();
    expect(el.textContent).toContain(
      'feedback_poll.headline:{"questions":2,"games":10}',
    );
    expect(submit().disabled).toBe(true);
    await score(8);
    expect(submit().disabled).toBe(false);
    expect(q('[data-feedback-score="8"]')!.getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("asks the extra question only when the round has one", async () => {
    await mount();
    expect(q("[data-feedback-extra]")).toBeNull();
    el.remove();
    await mount({ extraQuestion: "How are the new nations?" });
    expect(el.textContent).toContain("How are the new nations?");
    expect(el.textContent).toContain('"questions":3');
    q<HTMLTextAreaElement>("[data-feedback-reason]")!.value = "Fun";
    q<HTMLTextAreaElement>("[data-feedback-extra]")!.value = "Tough";
    await score(9);
    await send();
    expect(submitFeedbackAnswer).toHaveBeenCalledWith({
      roundId: "7",
      score: 9,
      reason: "Fun",
      extraAnswer: "Tough",
    });
  });

  it("thanks the player and refreshes their profile", async () => {
    await mount();
    await score(8);
    await send();
    expect(el.textContent).toContain('feedback_poll.thanks:{"games":10}');
    expect(broadcastFreshUserMe).toHaveBeenCalled();
    expect(submit()).toBeNull();
  });

  it("says the bonus waits when another booster is running", async () => {
    submitFeedbackAnswer.mockResolvedValue({
      status: "ok",
      booster: "queued",
      games: 10,
    });
    await mount();
    await score(8);
    await send();
    expect(el.textContent).toContain(
      'feedback_poll.thanks_queued:{"games":10}',
    );
  });

  it("treats an answer already given as done, not as an error", async () => {
    submitFeedbackAnswer.mockResolvedValue({ status: "already_answered" });
    await mount();
    await score(8);
    await send();
    expect(el.textContent).toContain("feedback_poll.already_answered");
    expect(q("[data-feedback-error]")).toBeNull();
  });

  it("says so when the round has closed", async () => {
    submitFeedbackAnswer.mockResolvedValue({ status: "closed" });
    await mount();
    await score(8);
    await send();
    expect(el.textContent).toContain("feedback_poll.closed");
    expect(submit()).toBeNull();
  });

  it("keeps the answers after a failure, to try again", async () => {
    submitFeedbackAnswer.mockResolvedValue({ status: "error" });
    await mount();
    q<HTMLTextAreaElement>("[data-feedback-reason]")!.value = "Fun";
    await score(8);
    await send();
    expect(q("[data-feedback-error]")).not.toBeNull();
    expect(submit().disabled).toBe(false);
    expect(q<HTMLTextAreaElement>("[data-feedback-reason]")!.value).toBe("Fun");
  });

  it("never sends for, or shows an answer to, another account", async () => {
    await mount();
    await score(8);
    who.id = "other";
    submit().click();
    await el.updateComplete;
    expect(submitFeedbackAnswer).not.toHaveBeenCalled();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("drops an answer that lands after an account switch", async () => {
    submitFeedbackAnswer.mockImplementation(async () => {
      who.id = "other";
      return { status: "ok", booster: "active", games: 10 };
    });
    await mount();
    await score(8);
    await send();
    expect(el.textContent).not.toContain("feedback_poll.thanks");
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("Not now dismisses the round and closes", async () => {
    await mount();
    q("[data-feedback-dismiss]")!.click();
    expect(dismissFeedbackPoll).toHaveBeenCalledWith("7");
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("opens as a dialog, one at a time", async () => {
    showFeedbackPollDialog(round, "me");
    showFeedbackPollDialog(round, "me");
    const dialogs = document.querySelectorAll("feedback-poll-dialog");
    expect(dialogs).toHaveLength(1);
    await (dialogs[0] as unknown as { updateComplete: Promise<void> })
      .updateComplete;
    const card = dialogs[0].querySelector("feedback-poll-card")!;
    card.dispatchEvent(new CustomEvent("feedback-closed"));
    expect(document.querySelector("feedback-poll-dialog")).toBeNull();
  });
});
