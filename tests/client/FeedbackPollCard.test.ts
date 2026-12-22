import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { submitFeedbackAnswer, dismissFeedbackPoll, broadcastFreshUserMe, who } =
  vi.hoisted(() => ({
    submitFeedbackAnswer: vi.fn(),
    dismissFeedbackPoll: vi.fn(async () => true),
    broadcastFreshUserMe: vi.fn(async () => false),
    who: { id: "me" as string | null, token: true },
  }));
vi.mock("../../src/client/FeedbackPollApi", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/client/FeedbackPollApi")
  >()),
  submitFeedbackAnswer,
  dismissFeedbackPoll,
}));
vi.mock("../../src/client/Cosmetics", () => ({ broadcastFreshUserMe }));
vi.mock("../../src/client/Auth", () => ({
  currentPublicId: () => who.id,
  currentSessionSub: () => (who.token ? "sub" : null),
}));
vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, params?: object) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));

import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import {
  FeedbackPollCard,
  FeedbackPollDialog,
  showFeedbackPollDialog,
} from "../../src/client/components/FeedbackPollCard";
import {
  closedFeedbackPoll,
  FEEDBACK_POLL_RETIRED,
  openFeedbackPoll,
} from "../../src/client/FeedbackPollApi";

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

  // jsdom has no modal dialogs.
  const showModal = vi.fn(function (this: HTMLDialogElement) {
    this.open = true;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal = showModal;
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    dismissFeedbackPoll.mockResolvedValue(true);
    who.id = "me";
    who.token = true;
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
    expect(submitFeedbackAnswer).toHaveBeenCalledWith(
      {
        roundId: "7",
        score: 9,
        reason: "Fun",
        extraAnswer: "Tough",
        source: "end_screen",
      },
      "me",
    );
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

  it.each([
    ["answered", { status: "ok", booster: "active", games: 10 }, "55"],
    ["closed on the server", { status: "closed" }, "56"],
  ])(
    "stops offering a round %s, even if the profile refresh fails",
    async (_name, result, id) => {
      submitFeedbackAnswer.mockResolvedValue(result);
      const answered = vi.fn();
      document.addEventListener(FEEDBACK_POLL_RETIRED, answered);
      const me = {
        user: {},
        player: {
          publicId: "me",
          feedbackPoll: {
            round: { ...round, id },
            answered: false,
            dismissed: false,
          },
        },
      } as unknown as UserMeResponse;
      expect(openFeedbackPoll(me)).not.toBeNull();
      await mount({ id });
      await score(8);
      await send();
      expect(openFeedbackPoll(me)).toBeNull();
      expect(answered).toHaveBeenCalledTimes(1);
      document.removeEventListener(FEEDBACK_POLL_RETIRED, answered);
    },
  );

  it("closes, sending nothing, when the session is another account's", async () => {
    submitFeedbackAnswer.mockResolvedValue({ status: "other_account" });
    await mount();
    await score(8);
    await send();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(q("[data-feedback-error]")).toBeNull();
  });

  it("asks a signed-out player to sign in, keeping what they wrote", async () => {
    submitFeedbackAnswer.mockResolvedValue({ status: "signed_out" });
    await mount();
    q<HTMLTextAreaElement>("[data-feedback-reason]")!.value = "Fun";
    await score(8);
    await send();
    expect(q("[data-feedback-error]")!.textContent).toContain(
      "feedback_poll.signed_out",
    );
    expect(q<HTMLTextAreaElement>("[data-feedback-reason]")!.value).toBe("Fun");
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

  it("drops it too while the new account is not known yet", async () => {
    submitFeedbackAnswer.mockImplementation(async () => {
      who.id = null;
      return { status: "ok", booster: "active", games: 10 };
    });
    await mount();
    await score(8);
    await send();
    expect(el.textContent).not.toContain("feedback_poll.thanks");
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("still sends after a refresh that failed left no token", async () => {
    who.id = null;
    who.token = false;
    await mount();
    await score(8);
    await send();
    expect(submitFeedbackAnswer).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain("feedback_poll.thanks");
  });

  it("Not now dismisses the round and closes", async () => {
    await mount();
    q("[data-feedback-dismiss]")!.click();
    expect(dismissFeedbackPoll).toHaveBeenCalledWith("7", "me", "end_screen");
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("remembers Not now on this page even if saving it failed", async () => {
    dismissFeedbackPoll.mockResolvedValue(false);
    await mount({ id: "77" });
    expect(closedFeedbackPoll("me", "77")).toBe(false);
    q("[data-feedback-dismiss]")!.click();
    expect(closedFeedbackPoll("me", "77")).toBe(true);
    expect(closedFeedbackPoll("other", "77")).toBe(false);
  });

  it("keeps score keys and button presses from the game", async () => {
    await mount();
    const toGame = vi.fn();
    window.addEventListener("keydown", toGame);
    const press = (sel: string, key: string, code = key) =>
      q(sel)!.dispatchEvent(
        new KeyboardEvent("keydown", { key, code, bubbles: true }),
      );
    press('[data-feedback-score="1"]', "7", "Digit7");
    await el.updateComplete;
    expect(q('[data-feedback-score="7"]')!.getAttribute("aria-checked")).toBe(
      "true",
    );
    press('[data-feedback-score="7"]', "0", "Digit0");
    await el.updateComplete;
    expect(q('[data-feedback-score="10"]')!.getAttribute("aria-checked")).toBe(
      "true",
    );
    press("[data-feedback-dismiss]", " ", "Space");
    // The game builds on a digit's release, so that mustn't reach it either.
    window.addEventListener("keyup", toGame);
    const release = (sel: string, key: string, code: string) =>
      q(sel)!.dispatchEvent(
        new KeyboardEvent("keyup", { key, code, bubbles: true }),
      );
    release('[data-feedback-score="10"]', "7", "Digit7");
    release('[data-feedback-score="10"]', "0", "Digit0");
    expect(toGame).not.toHaveBeenCalled();
    // A key held for the game since before: its release is the game's.
    release('[data-feedback-score="10"]', "ArrowUp", "ArrowUp");
    expect(toGame).toHaveBeenCalledTimes(1);
    toGame.mockClear();
    // Also when it repeats over the scores before that.
    q('[data-feedback-score="10"]')!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowUp",
        code: "ArrowUp",
        repeat: true,
        bubbles: true,
      }),
    );
    release('[data-feedback-score="10"]', "ArrowUp", "ArrowUp");
    expect(toGame).toHaveBeenCalledTimes(1);
    toGame.mockClear();
    window.removeEventListener("keyup", toGame);
    expect(toGame).not.toHaveBeenCalled();
    press("[data-feedback-dismiss]", "Escape");
    expect(toGame).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", toGame);
  });

  it.each([
    [
      "focus leaves the scores",
      (from: HTMLElement) =>
        from.dispatchEvent(
          new FocusEvent("focusout", {
            bubbles: true,
            relatedTarget: q("[data-feedback-submit]"),
          }),
        ),
    ],
    ["the window loses focus", () => window.dispatchEvent(new Event("blur"))],
  ])("forgets a held score key when %s", async (_when, leave) => {
    await mount();
    const key = (type: string) =>
      q('[data-feedback-score="1"]')!.dispatchEvent(
        new KeyboardEvent(type, {
          key: "ArrowUp",
          code: "ArrowUp",
          bubbles: true,
        }),
      );
    const toGame = vi.fn();
    window.addEventListener("keyup", toGame);
    key("keydown");
    leave(q('[data-feedback-score="1"]')!);
    // Released elsewhere, then pressed again for the game.
    key("keyup");
    expect(toGame).toHaveBeenCalledTimes(1);
    window.removeEventListener("keyup", toGame);
  });

  describe("dialog", () => {
    async function open() {
      showFeedbackPollDialog(round, "me");
      const host = document.querySelector(
        "feedback-poll-dialog",
      ) as FeedbackPollDialog;
      await host.updateComplete;
      return { host, dialog: host.querySelector("dialog")! };
    }
    const gone = () => document.querySelector("feedback-poll-dialog") === null;
    const fire = (el: Element, type: string) =>
      el.dispatchEvent(new MouseEvent(type, { bubbles: true }));

    it("opens with the scores there for the browser to focus", async () => {
      let scores = 0;
      showModal.mockImplementationOnce(function (this: HTMLDialogElement) {
        scores = this.querySelectorAll("[data-feedback-score]").length;
      });
      await open();
      await vi.waitFor(() => expect(showModal).toHaveBeenCalled());
      expect(scores).toBe(10);
    });

    it("answers and closes as given from the menu", async () => {
      const { host } = await open();
      const card = host.querySelector<FeedbackPollCard>("feedback-poll-card")!;
      expect(card.source).toBe("menu");
      card.querySelector<HTMLElement>("[data-feedback-dismiss]")!.click();
      expect(dismissFeedbackPoll).toHaveBeenCalledWith("7", "me", "menu");
    });

    it("is modal, so the browser keeps focus inside it", async () => {
      const { dialog } = await open();
      await vi.waitFor(() => expect(dialog.open).toBe(true));
      expect(showModal).toHaveBeenCalledTimes(1);
      expect(dialog.open).toBe(true);
    });

    it("closes when a match starts", async () => {
      await open();
      document.dispatchEvent(new CustomEvent("game-starting"));
      expect(gone()).toBe(true);
    });

    it("takes a draft away with the session it belongs to", async () => {
      const { host } = await open();
      host.querySelector("textarea")!.value = "Mine";
      const profile = (detail: unknown) =>
        document.dispatchEvent(new CustomEvent("userMeResponse", { detail }));
      profile({ player: { publicId: "me" } });
      // A profile that couldn't be read says nothing about the account.
      profile(false);
      expect(gone()).toBe(false);
      profile({ player: { publicId: "other" } });
      expect(gone()).toBe(true);

      const again = await open();
      again.host.querySelector("textarea")!.value = "Mine";
      document.dispatchEvent(new CustomEvent("session-cleared"));
      expect(gone()).toBe(true);
    });

    it("closes on a click outside, not on a drag that ends there", async () => {
      const { host, dialog } = await open();
      fire(host.querySelector("textarea")!, "pointerdown");
      fire(dialog, "click");
      expect(gone()).toBe(false);
      fire(dialog, "pointerdown");
      fire(dialog, "click");
      expect(gone()).toBe(true);
    });

    it("takes Escape from the page behind, wherever focus is", async () => {
      const behind = vi.fn();
      window.addEventListener("keydown", behind);
      const escape = (from: Element) => {
        const e = new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        });
        from.dispatchEvent(e);
        return e;
      };
      const { host } = await open();
      const field = host.querySelector("textarea")!;
      field.value = "A long answer";
      expect(escape(field).defaultPrevented).toBe(true);
      expect(gone()).toBe(false);
      field.value = "";
      escape(document.body);
      expect(gone()).toBe(true);
      expect(behind).not.toHaveBeenCalled();
      // Closed, it leaves the key alone.
      escape(document.body);
      expect(behind).toHaveBeenCalledTimes(1);
      window.removeEventListener("keydown", behind);
    });

    it("never throws away something written on a click outside", async () => {
      const { host, dialog } = await open();
      host.querySelector("textarea")!.value = "A long answer";
      fire(dialog, "pointerdown");
      fire(dialog, "click");
      expect(gone()).toBe(false);
    });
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
