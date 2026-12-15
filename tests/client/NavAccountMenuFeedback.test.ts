import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  logOut,
  isOnCrazyGames,
  showInGameConfirm,
  copyToClipboard,
  showToast,
  getUserProfile,
  showAuthPrompt,
} = vi.hoisted(() => ({
  getUserProfile: vi.fn(async () => null as { username: string } | null),
  showAuthPrompt: vi.fn(async () => null),
  logOut: vi.fn(async () => {}),
  isOnCrazyGames: vi.fn(() => false),
  showInGameConfirm: vi.fn(async () => true),
  copyToClipboard: vi.fn(async (_text: string) => {}),
  showToast: vi.fn(),
}));
vi.mock("../../src/client/Auth", () => ({ logOut }));
vi.mock("../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: { isOnCrazyGames, getUserProfile, showAuthPrompt },
}));
vi.mock("../../src/client/InGameModal", () => ({ showInGameConfirm }));
vi.mock("../../src/client/Navigation", () => ({
  closeMobileSidebar: vi.fn(),
}));
vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string) => key,
  copyToClipboard,
  showToast,
}));

const { showFeedbackPollDialog } = vi.hoisted(() => ({
  showFeedbackPollDialog: vi.fn(),
}));
vi.mock("../../src/client/components/FeedbackPollCard", () => ({
  showFeedbackPollDialog,
}));

import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { NavAccountMenu } from "../../src/client/components/NavAccountMenu";
import { markFeedbackAnswered } from "../../src/client/FeedbackPollApi";

function userMe(subscribed = false, publicId = "p"): UserMeResponse {
  return {
    user: { email: "player@example.com" },
    player: {
      publicId,
      ...(subscribed ? { subscription: { tier: "plutonium" } } : {}),
    },
  } as unknown as UserMeResponse;
}

const round = { id: "7", extraQuestion: null, rewardGames: 10 };
function withPoll(over: object = {}): UserMeResponse {
  const me = userMe();
  return {
    ...me,
    player: {
      ...me.player,
      feedbackPoll: { round, answered: false, dismissed: false, ...over },
    },
  } as UserMeResponse;
}

function fireUserMe(detail: UserMeResponse | false) {
  document.dispatchEvent(new CustomEvent("userMeResponse", { detail }));
}

describe("nav-account-menu feedback poll", () => {
  let el: NavAccountMenu;

  beforeEach(async () => {
    // The @customElement decorator's define() side-effect doesn't run under the
    // test transform, so register the element explicitly.
    if (!customElements.get("nav-account-menu")) {
      customElements.define("nav-account-menu", NavAccountMenu);
    }
    el = document.createElement("nav-account-menu") as NavAccountMenu;
    document.body.appendChild(el);
    await el.updateComplete;
  });

  afterEach(() => {
    el.remove();
    vi.clearAllMocks();
    isOnCrazyGames.mockReturnValue(false);
    delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
    getUserProfile.mockResolvedValue(null);
    window.showPage = undefined;
  });

  const trigger = () =>
    el.querySelector<HTMLButtonElement>("[data-account-trigger]")!;
  const itemKeys = () =>
    Array.from(document.querySelectorAll("[data-menu-item]")).map((n) =>
      n.getAttribute("data-menu-item"),
    );

  async function click(node: Element) {
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await el.updateComplete;
  }

  const dot = () => el.querySelector("[data-account-feedback-dot]");

  async function signIn(me: UserMeResponse) {
    fireUserMe(me);
    await el.updateComplete;
  }

  it.each([
    ["unanswered", {}],
    ["dismissed on the end screen", { dismissed: true }],
  ])("marks the trigger and heads the menu: %s", async (_why, over) => {
    await signIn(withPoll(over));
    expect(dot()).not.toBeNull();
    expect(trigger().getAttribute("aria-label")).toContain(
      "nav_account_menu.feedback_waiting",
    );
    await click(trigger());
    expect(itemKeys()[0]).toBe("feedback");
  });

  it.each([
    ["answered", withPoll({ answered: true })],
    ["no round", withPoll({ round: null })],
    ["no poll", userMe()],
    ["a guest", { ...withPoll(), user: {} } as UserMeResponse],
  ])("says nothing: %s", async (_why, me) => {
    await signIn(me);
    expect(dot()).toBeNull();
    expect(trigger().getAttribute("aria-label")).not.toContain("feedback");
    await click(trigger());
    expect(itemKeys()).not.toContain("feedback");
  });

  it("shows one dot when Prestige waits too, and names both", async () => {
    const me = withPoll();
    (me.player as { progress?: unknown }).progress = {
      prestige: 0,
      level: 100,
      xpInLevel: 0,
      xpForNext: 0,
      lifetimeXp: 1,
      legend: false,
      canPrestige: true,
    };
    await signIn(me);
    expect(
      el.querySelectorAll(
        "[data-account-prestige-dot], [data-account-feedback-dot]",
      ),
    ).toHaveLength(1);
    const label = trigger().getAttribute("aria-label");
    expect(label).toContain("nav_account_menu.prestige_ready");
    expect(label).toContain("nav_account_menu.feedback_waiting");
    await click(trigger());
    expect(itemKeys().slice(0, 2)).toEqual(["prestige", "feedback"]);
  });

  it("doesn't open over a match that started while it loaded", async () => {
    await signIn(withPoll());
    await click(trigger());
    await click(document.querySelector('[data-menu-item="feedback"]')!);
    document.dispatchEvent(new CustomEvent("game-starting"));
    await new Promise((r) => setTimeout(r, 20));
    expect(showFeedbackPollDialog).not.toHaveBeenCalled();
  });

  it.each([
    ["a sign-out", false as const],
    ["an answer elsewhere", withPoll({ answered: true })],
    [
      "another account",
      { ...withPoll(), player: { ...withPoll().player, publicId: "q" } },
    ],
  ])("doesn't open after %s while it loaded", async (_why, me) => {
    await signIn(withPoll());
    await click(trigger());
    await click(document.querySelector('[data-menu-item="feedback"]')!);
    fireUserMe(me as UserMeResponse | false);
    await new Promise((r) => setTimeout(r, 20));
    expect(showFeedbackPollDialog).not.toHaveBeenCalled();
  });

  it("drops the dot as soon as the round is answered", async () => {
    const me = withPoll({ round: { ...round, id: "8" } });
    await signIn(me);
    expect(dot()).not.toBeNull();
    markFeedbackAnswered("p", "8");
    await el.updateComplete;
    expect(dot()).toBeNull();
  });

  it("opens the poll for the signed-in account", async () => {
    await signIn(withPoll());
    await click(trigger());
    await click(document.querySelector('[data-menu-item="feedback"]')!);
    await vi.waitFor(() =>
      expect(showFeedbackPollDialog).toHaveBeenCalledWith(round, "p"),
    );
  });
});
