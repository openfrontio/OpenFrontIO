import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  header: "Bearer t",
  id: "me" as string | null,
}));
vi.mock("../../src/client/ApiBase", () => ({
  getApiBase: () => "https://api.test",
}));
vi.mock("../../src/client/Auth", () => ({
  getAuthHeader: async () => auth.header,
  currentPublicId: () => auth.id,
}));
vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string) => key,
}));

import type {
  GameXpResponse,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import "../../src/client/components/PrestigeReasonCard";
import type { PrestigeReasonCard } from "../../src/client/components/PrestigeReasonCard";
import {
  PRESTIGE_REASONS,
  prestigeReasonPrompt,
} from "../../src/client/PrestigeReasonApi";

const me = (publicId = "me", askPrestigeReason?: boolean) =>
  ({ player: { publicId, askPrestigeReason } }) as unknown as UserMeResponse;
const xp = (before: object = {}, after: object = {}) =>
  ({
    eligible: true,
    before: { prestige: 0, level: 100, ...before },
    after: { prestige: 0, level: 100, canPrestige: true, ...after },
  }) as unknown as GameXpResponse;

const fetchMock = vi.fn();
beforeEach(() => {
  auth.header = "Bearer t";
  auth.id = "me";
  localStorage.clear();
  fetchMock.mockReset().mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("prestigeReasonPrompt", () => {
  it("asks a player the API names, who was at level 100 before", () => {
    expect(prestigeReasonPrompt(me("a", true), xp())).toBe("a");
  });

  it.each([
    ["the API doesn't say so", me("a", false), xp()],
    ["an API without the question", me("a"), xp()],
    ["level 100 reached in this game", me("a", true), xp({ level: 99 })],
    ["prestiged since", me("a", true), xp({}, { prestige: 1 })],
    ["can't prestige", me("a", true), xp({}, { canPrestige: false })],
    [
      "a game that earned no XP",
      me("a", true),
      { eligible: false } as unknown as GameXpResponse,
    ],
  ])("stays away: %s", (_why, who, game) => {
    expect(prestigeReasonPrompt(who, game)).toBeNull();
  });
});

describe("prestige-reason-card", () => {
  let el: PrestigeReasonCard;
  const closed = vi.fn();
  const q = (sel: string) => el.querySelector<HTMLElement>(sel);
  const tap = async (sel: string) => {
    q(sel)!.click();
    await new Promise((done) => setTimeout(done));
    await el.updateComplete;
  };
  const sent = () =>
    fetchMock.mock.calls.map(([url, init]) => [
      url,
      JSON.parse((init as RequestInit).body as string),
    ]);

  // Each test its own account: asking is remembered for the page.
  let accounts = 0;
  beforeEach(async () => {
    closed.mockReset();
    auth.id = `card${++accounts}`;
    el = document.createElement("prestige-reason-card") as PrestigeReasonCard;
    el.account = auth.id;
    el.addEventListener("prestige-reason-closed", closed);
    document.body.appendChild(el);
    await el.updateComplete;
  });
  const askedAgain = () =>
    prestigeReasonPrompt(me(el.account, true), xp()) !== null;

  it("offers every reason, and one tap sends it", async () => {
    expect(
      [...el.querySelectorAll("[data-prestige-reason-answer]")].map((b) =>
        b.getAttribute("data-prestige-reason-answer"),
      ),
    ).toEqual([...PRESTIGE_REASONS]);
    await tap('[data-prestige-reason-answer="reset"]');
    expect(sent()).toEqual([
      ["https://api.test/users/@me/prestige_survey", { answer: "reset" }],
    ]);
    expect(q("[role=status]")!.textContent).toContain("prestige_reason.thanks");
    expect(askedAgain()).toBe(false);
    // Closing the thanks sends nothing more.
    await tap("[data-prestige-reason-close]");
    expect(closed).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("closing it is recorded, and it isn't asked again", async () => {
    await tap("[data-prestige-reason-close]");
    await vi.waitFor(() =>
      expect(sent()).toEqual([
        ["https://api.test/users/@me/prestige_survey", { answer: "dismissed" }],
      ]),
    );
    expect(closed).toHaveBeenCalledTimes(1);
    expect(askedAgain()).toBe(false);
  });

  it("closed while an answer is sending: not asked again, even if it fails", async () => {
    let fail!: (reason: Error) => void;
    fetchMock.mockReturnValueOnce(
      new Promise((_done, reject) => (fail = reject)),
    );
    await tap('[data-prestige-reason-answer="reset"]');
    await tap("[data-prestige-reason-close]");
    expect(closed).toHaveBeenCalledTimes(1);
    fail(new Error("offline"));
    await new Promise((done) => setTimeout(done));
    // The answer stands: no "dismissed" beside it.
    expect(sent().map(([, body]) => body)).toEqual([{ answer: "reset" }]);
    expect(askedAgain()).toBe(false);
  });

  it("a failure can be tried again", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 500 }));
    await tap('[data-prestige-reason-answer="later"]');
    expect(q("[role=alert]")!.textContent).toContain("prestige_reason.failed");
    expect(askedAgain()).toBe(true);
    await tap('[data-prestige-reason-answer="later"]');
    expect(q("[role=status]")).not.toBeNull();
  });

  it("no longer eligible has nothing to retry", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 409 }));
    await tap('[data-prestige-reason-answer="later"]');
    expect(q("[role=status]")).not.toBeNull();
  });

  it("says when the player is signed out", async () => {
    auth.header = "";
    await tap('[data-prestige-reason-answer="later"]');
    expect(q("[role=alert]")!.textContent).toContain(
      "prestige_reason.signed_out",
    );
  });

  it("sends nothing for another account", async () => {
    auth.id = "someone-else";
    await tap('[data-prestige-reason-answer="later"]');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
