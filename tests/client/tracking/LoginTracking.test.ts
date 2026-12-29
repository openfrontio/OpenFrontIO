import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalyticsEvent } from "../../../src/client/tracking/Analytics";

const auth = vi.hoisted(() => ({ publicId: null as string | null }));
const portal = vi.hoisted(() => ({ on: false }));

vi.mock("../../../src/client/Auth", () => ({
  currentPublicId: () => auth.publicId,
}));
vi.mock("../../../src/client/GamePortal", () => ({
  gamePortal: { isOnGamePortal: () => portal.on },
}));

import {
  forgetLoginTrigger,
  loginBody,
  loginFailReason,
  noteEmailBind,
  noteEmailLoginSucceeded,
  noteLoginSucceeded,
  noteLoginTrigger,
  openSignIn,
  resetLoginPromptsForTest,
  resolveLoginReturn,
  trackEmailLoginFail,
  trackGuestSignedIn,
  trackLoginFail,
  trackLoginPrompt,
  trackLoginStart,
} from "../../../src/client/tracking/LoginTracking";

function fakeEvents() {
  const track = vi.fn<(e: AnalyticsEvent) => void>();
  return { track, tracked: () => track.mock.calls.map((c) => c[0]) };
}

// The attempt_id of the login_start in these events.
function startedId(events: AnalyticsEvent[]): string {
  const start = events.find((e) => e.event === "login_start");
  if (start?.event !== "login_start") throw new Error("no login_start");
  return start.attempt_id;
}

function setHash(hash: string) {
  history.replaceState(null, "", `/${hash}`);
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  resetLoginPromptsForTest();
  auth.publicId = null;
  portal.on = false;
  setHash("");
});

afterEach(() => {
  vi.useRealTimers();
  delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
});

describe("trackLoginPrompt", () => {
  it("reports each prompt once per page view", () => {
    const ev = fakeEvents();
    trackLoginPrompt("account", ev);
    trackLoginPrompt("account", ev);
    trackLoginPrompt("store", ev);
    expect(ev.tracked()).toEqual([
      { event: "login_prompt_shown", trigger: "account" },
      { event: "login_prompt_shown", trigger: "store" },
    ]);
  });

  it("reports nothing on a game portal or in the Steam shell", () => {
    const ev = fakeEvents();
    portal.on = true;
    trackLoginPrompt("account", ev);
    trackLoginStart("discord", ev);
    portal.on = false;
    (window as { openfrontDesktop?: unknown }).openfrontDesktop = {
      steam: {},
    };
    trackLoginPrompt("account", ev);
    trackLoginStart("discord", ev);
    expect(ev.tracked()).toEqual([]);
  });
});

describe("trackLoginStart", () => {
  it("says what sent the player, defaulting to the account page", () => {
    const ev = fakeEvents();
    trackLoginStart("google", ev);
    noteLoginTrigger("end_game");
    trackLoginStart("discord", ev);
    forgetLoginTrigger();
    trackLoginStart("steam", ev);
    expect(ev.tracked().map((e) => "trigger" in e && e.trigger)).toEqual([
      "account",
      "end_game",
      "account",
    ]);
  });

  it("keeps the trigger when opening closes an open account page", () => {
    const ev = fakeEvents();
    // showPage closes the visible account page, whose onClose forgets it.
    window.showPage = () => forgetLoginTrigger();
    try {
      openSignIn("top_bar");
    } finally {
      delete (window as { showPage?: unknown }).showPage;
    }
    trackLoginStart("google", ev);
    expect(ev.tracked()[0]).toMatchObject({ trigger: "top_bar" });
  });

  it("starts each attempt with a fresh id", () => {
    const ev = fakeEvents();
    trackLoginStart("google", ev);
    trackLoginStart("google", ev);
    const [a, b] = ev.tracked().map((e) => startedId([e]));
    expect(ev.tracked()[0]).toMatchObject({ method: "google" });
    expect(a).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(a).not.toBe(b);
  });
});

describe("resolveLoginReturn", () => {
  it("sends the end once, with the hide flush if the page closes first", () => {
    const ev = fakeEvents();
    const hide: (() => void)[] = [];
    const tracker = {
      track: ev.track,
      onHide: (fn: () => void) => {
        hide.push(fn);
        return () => {};
      },
    };
    trackLoginStart("discord", ev);
    setHash("#login=cancel");
    const send = resolveLoginReturn(tracker);
    expect(hide).toHaveLength(1);
    hide[0]();
    send();
    expect(ev.tracked().slice(1)).toEqual([
      expect.objectContaining({ event: "login_fail", reason: "cancelled" }),
    ]);
    hide[0]();
    expect(ev.tracked()).toHaveLength(2);
  });

  it("strips the hash at once, and sends the end only when asked", () => {
    const ev = fakeEvents();
    trackLoginStart("google", ev);
    setHash("#modal=account&new_account=true");
    const send = resolveLoginReturn(ev);
    expect(window.location.hash).toBe("#modal=account");
    expect(ev.tracked()).toHaveLength(1);
    send();
    expect(ev.tracked()[1]).toMatchObject({ event: "login_complete" });
  });

  it("ends a cancelled redirect as cancelled", () => {
    const ev = fakeEvents();
    trackLoginStart("discord", ev);
    setHash("#modal=account&login=cancel");
    resolveLoginReturn(ev)();
    expect(ev.tracked()[1]).toEqual({
      event: "login_fail",
      method: "discord",
      reason: "cancelled",
      attempt_id: startedId(ev.tracked()),
    });
    expect(window.location.hash).toBe("#modal=account&login=cancel");
  });

  it("keeps the callback's own reasons, and maps an unknown one to error", () => {
    for (const [login, reason] of [
      ["email_exists", "email_exists"],
      ["deleted", "deleted"],
      ["no_account", "no_account"],
      ["error", "error"],
      ["something_new", "error"],
    ]) {
      const ev = fakeEvents();
      trackLoginStart("google", ev);
      setHash(`#login=${login}`);
      resolveLoginReturn(ev)();
      expect(ev.tracked()[1]).toMatchObject({ event: "login_fail", reason });
    }
  });

  it("completes a redirect and strips new_account from the hash", () => {
    const ev = fakeEvents();
    auth.publicId = "Abc_123-xyz";
    trackLoginStart("steam", ev);
    setHash("#modal=account&new_account=true");
    resolveLoginReturn(ev)();
    expect(ev.tracked()[1]).toEqual({
      event: "login_complete",
      method: "steam",
      new_account: true,
      previous_public_id: "Abc_123-xyz",
      attempt_id: startedId(ev.tracked()),
    });
    expect(window.location.hash).toBe("#modal=account");
  });

  it("leaves an empty hash empty after stripping", () => {
    const ev = fakeEvents();
    trackLoginStart("google", ev);
    setHash("#new_account=false");
    resolveLoginReturn(ev)();
    expect(ev.tracked()[1]).toMatchObject({
      event: "login_complete",
      new_account: false,
    });
    expect(window.location.hash).toBe("");
    expect(window.location.href.endsWith("#")).toBe(false);
  });

  it("completes an in-place sign-in noted before the reload", () => {
    const ev = fakeEvents();
    trackLoginStart("apple", ev);
    noteLoginSucceeded({ jwt: "x", new_account: false });
    resolveLoginReturn(ev)();
    expect(ev.tracked()[1]).toEqual({
      event: "login_complete",
      method: "apple",
      new_account: false,
      attempt_id: startedId(ev.tracked()),
    });
  });

  it("leaves out new_account when the API didn't say", () => {
    const ev = fakeEvents();
    trackLoginStart("google", ev);
    noteLoginSucceeded({ jwt: "x" });
    resolveLoginReturn(ev)();
    expect(ev.tracked()[1]).toEqual({
      event: "login_complete",
      method: "google",
      attempt_id: startedId(ev.tracked()),
    });
  });

  it("lets an abandoned attempt's start stand alone, and ends it only once", () => {
    const ev = fakeEvents();
    trackLoginStart("discord", ev);
    resolveLoginReturn(ev)();
    setHash("#new_account=true");
    resolveLoginReturn(ev)();
    expect(ev.tracked()).toHaveLength(1);
  });

  it("ignores a stale attempt", () => {
    vi.useFakeTimers();
    const ev = fakeEvents();
    trackLoginStart("discord", ev);
    vi.advanceTimersByTime(31 * 60_000);
    setHash("#new_account=true");
    resolveLoginReturn(ev)();
    expect(ev.tracked()).toHaveLength(1);
  });

  it("ignores a tampered attempt", () => {
    const ev = fakeEvents();
    sessionStorage.setItem(
      "login-attempt",
      JSON.stringify({ attempt_id: "has spaces", method: "discord", at: 1 }),
    );
    setHash("#new_account=true");
    resolveLoginReturn(ev)();
    sessionStorage.setItem("login-attempt", "{not json");
    resolveLoginReturn(ev)();
    expect(ev.tracked()).toEqual([]);
  });
});

describe("trackGuestSignedIn", () => {
  it("records the guest a portal player signed in from", () => {
    const ev = fakeEvents();
    portal.on = true;
    trackGuestSignedIn("GuestPub1", "crazygames", ev);
    expect(ev.tracked()).toEqual([
      {
        event: "guest_signed_in",
        guest_public_id: "GuestPub1",
        method: "crazygames",
      },
    ]);
  });

  it("sends nothing for an id the API would refuse", () => {
    const ev = fakeEvents();
    trackGuestSignedIn("not a public id", "poki", ev);
    expect(ev.tracked()).toEqual([]);
  });
});

describe("trackLoginFail", () => {
  it("ends the attempt in place", () => {
    const ev = fakeEvents();
    trackLoginStart("google", ev);
    trackLoginFail("cancelled", ev);
    trackLoginFail("error", ev);
    expect(ev.tracked().slice(1)).toEqual([
      {
        event: "login_fail",
        method: "google",
        reason: "cancelled",
        attempt_id: startedId(ev.tracked()),
      },
    ]);
  });
});

describe("email sign-in", () => {
  it("completes the magic link in another tab under the same attempt", () => {
    const ev = fakeEvents();
    trackLoginStart("email", ev);
    // The link opens in a new tab: its sessionStorage is empty.
    sessionStorage.clear();
    noteEmailLoginSucceeded({ jwt: "x", new_account: true });
    resolveLoginReturn(ev)();
    expect(ev.tracked()[1]).toEqual({
      event: "login_complete",
      method: "email",
      new_account: true,
      attempt_id: startedId(ev.tracked()),
    });
    expect(localStorage.getItem("login-attempt-email")).toBeNull();
  });

  it("completes a link with no attempt here, without an id", () => {
    const ev = fakeEvents();
    noteEmailLoginSucceeded({ jwt: "x", new_account: false });
    resolveLoginReturn(ev)();
    expect(ev.tracked()).toEqual([
      { event: "login_complete", method: "email", new_account: false },
    ]);
  });

  it("ends only its own send's attempt when sending fails", () => {
    const ev = fakeEvents();
    const first = trackLoginStart("email", ev);
    const second = trackLoginStart("email", ev);
    trackEmailLoginFail(first, ev);
    expect(ev.tracked()[2]).toEqual({
      event: "login_fail",
      method: "email",
      reason: "error",
      attempt_id: first,
    });
    // The second send's link still completes under its own attempt.
    noteEmailLoginSucceeded({ new_account: false });
    resolveLoginReturn(ev)();
    expect(ev.tracked()[3]).toMatchObject({
      event: "login_complete",
      attempt_id: second,
    });
  });

  it("sends nothing for a link that adds an email to the account", () => {
    const ev = fakeEvents();
    auth.publicId = "Abc123";
    noteEmailBind();
    noteEmailLoginSucceeded({ jwt: "x", new_account: false });
    resolveLoginReturn(ev)();
    noteEmailBind();
    trackEmailLoginFail(undefined, ev);
    expect(ev.tracked()).toEqual([]);
    expect(localStorage.getItem("login-attempt-email")).toBeNull();
  });

  it("fails a refused link", () => {
    const ev = fakeEvents();
    trackLoginStart("email", ev);
    trackEmailLoginFail(undefined, ev);
    expect(ev.tracked()[1]).toEqual({
      event: "login_fail",
      method: "email",
      reason: "error",
      attempt_id: startedId(ev.tracked()),
    });
  });
});

describe("loginBody", () => {
  it("reads the body, and gives up on one that stalls", async () => {
    await expect(
      loginBody(new Response(JSON.stringify({ new_account: true }))),
    ).resolves.toEqual({ new_account: true });
    await expect(loginBody(new Response("not json"))).resolves.toBeNull();
    vi.useFakeTimers();
    // Headers in, body never: json() never settles.
    const stalled = { json: () => new Promise(() => {}) } as Response;
    const read = loginBody(stalled);
    await vi.advanceTimersByTimeAsync(2000);
    await expect(read).resolves.toBeNull();
  });
});

describe("loginFailReason", () => {
  it("reads the JSON login routes' refusals", () => {
    expect(loginFailReason(409, { reason: "email_exists" })).toBe(
      "email_exists",
    );
    expect(loginFailReason(401, { reason: "deleted" })).toBe("deleted");
    expect(loginFailReason(401, { reason: "email_exists" })).toBe("error");
    expect(loginFailReason(500, null)).toBe("error");
  });
});

describe("never breaks a sign-in", () => {
  it("swallows a throwing tracker and unavailable storage", () => {
    const track = vi.fn(() => {
      throw new Error("boom");
    });
    expect(() => trackLoginPrompt("account", { track })).not.toThrow();
    expect(() => trackLoginStart("discord", { track })).not.toThrow();
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("denied");
      });
    try {
      expect(() => trackLoginStart("discord", { track })).not.toThrow();
      expect(() => trackLoginFail("error", { track })).not.toThrow();
      expect(() => noteLoginSucceeded({})).not.toThrow();
      expect(() => noteEmailLoginSucceeded({})).not.toThrow();
      expect(() => trackEmailLoginFail(undefined, { track })).not.toThrow();
      expect(() => resolveLoginReturn({ track })()).not.toThrow();
    } finally {
      getItem.mockRestore();
    }
  });
});
