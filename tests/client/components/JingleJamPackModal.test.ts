import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `header` "" means no session; `uncertain` then says the API couldn't be reached to
// check. `active` is whether the session that made a request is still the current one
// when its answer arrives.
const auth = vi.hoisted(() => ({
  header: "Bearer test",
  uncertain: false,
  active: true,
  logOut: vi.fn(async () => true),
}));
vi.mock("../../../src/client/Auth", () => ({
  userAuth: async () =>
    auth.header === ""
      ? false
      : { jwt: auth.header.slice("Bearer ".length), claims: { sub: "me" } },
  isSessionActive: (sub: string) => sub === "me" && auth.active,
  sessionUncertain: () => auth.uncertain,
  logOut: auth.logOut,
}));
vi.mock("../../../src/client/ApiBase", () => ({
  getApiBase: () => "https://api.example",
}));
const broadcastFreshUserMe = vi.hoisted(() => vi.fn(async () => false));
vi.mock("../../../src/client/Cosmetics", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  broadcastFreshUserMe,
}));
vi.mock("../../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, string>) =>
    params ? `${key} ${JSON.stringify(params)}` : key,
}));

import type { JingleJamPackTier } from "@openfront/shared/ApiSchemas";
import { JingleJamPackModal } from "../../../src/client/JingleJamPackModal";
import {
  isTiltifyDonateUrl,
  tierSets,
} from "../../../src/client/JingleJamRelay";

const tiers: JingleJamPackTier[] = [
  { id: "bundle", amountPence: 1_000 },
  { id: "pattern", amountPence: 500 },
  { id: "title", amountPence: 500 },
];
const DONATE = "https://donate.tiltify.com/abc?relay=xyz";

type Reply = { status: number; body?: unknown };
// Answers by route: GET rewards/@me and POST relay.
function api(
  rewards: Reply,
  relay: Reply = { status: 200, body: { url: DONATE } },
) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const r = url.endsWith("/jinglejam/relay") ? relay : rewards;
    expect(init?.headers).toMatchObject({ Authorization: "Bearer test" });
    return new Response(JSON.stringify(r.body ?? {}), {
      status: r.status,
      headers: { "Content-Type": "application/json" },
    });
  });
}
const none = { status: 200, body: { granted: [], pending: [] } };

describe("tierSets", () => {
  const e = (...tiers: string[]) => tiers.map((tier) => ({ tier, at: "x" }));

  it("the bundle includes the pattern and the title", () => {
    const { received } = tierSets({ granted: e("bundle"), pending: [] });
    expect(received).toEqual(new Set(["bundle", "pattern", "title"]));
  });

  it("both halves on their own count as the bundle", () => {
    const { received } = tierSets({
      granted: e("pattern", "title"),
      pending: [],
    });
    expect(received.has("bundle")).toBe(true);
  });

  it("skips tiers it doesn't know, and a received tier isn't pending", () => {
    const { received, pending } = tierSets({
      granted: e("hat", "title"),
      pending: e("title", "pattern"),
    });
    expect(received).toEqual(new Set(["title"]));
    // Title received and pattern on its way: the bundle is covered too.
    expect(pending).toEqual(new Set(["pattern", "bundle"]));
  });

  it("a pending bundle covers both halves", () => {
    const { received, pending } = tierSets({
      granted: [],
      pending: e("bundle"),
    });
    expect(received.size).toBe(0);
    expect(pending).toEqual(new Set(["bundle", "pattern", "title"]));
  });
});

describe("isTiltifyDonateUrl", () => {
  it("accepts Tiltify's https pages only", () => {
    expect(isTiltifyDonateUrl(DONATE)).toBe(true);
    expect(isTiltifyDonateUrl("https://tiltify.com/@openfront")).toBe(true);
    expect(isTiltifyDonateUrl("http://donate.tiltify.com/abc")).toBe(false);
    expect(isTiltifyDonateUrl("https://tiltify.com.evil.example/")).toBe(false);
    expect(isTiltifyDonateUrl("https://eviltiltify.com/")).toBe(false);
    expect(isTiltifyDonateUrl("nope")).toBe(false);
  });
});

describe("<jj-pack-modal>", () => {
  let el: JingleJamPackModal;
  let tab: {
    opener: unknown;
    closed: boolean;
    close: () => void;
    location: { href: string };
  };

  beforeEach(async () => {
    auth.header = "Bearer test";
    auth.uncertain = false;
    auth.active = true;
    tab = {
      opener: window,
      closed: false,
      close: vi.fn(() => {
        tab.closed = true;
      }),
      location: { href: "" },
    };
    vi.spyOn(window, "open").mockImplementation(() => tab as unknown as Window);
    if (!customElements.get("jj-pack-modal")) {
      customElements.define("jj-pack-modal", JingleJamPackModal);
    }
    el = document.createElement("jj-pack-modal") as JingleJamPackModal;
    document.body.appendChild(el);
    await el.updateComplete;
  });

  afterEach(() => {
    el.close();
    el.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    auth.logOut.mockClear();
  });

  const listState = () =>
    el.querySelector(".jj-pack-tiers")?.getAttribute("data-state");
  const tierEl = (id: string) =>
    el.querySelector(`.jj-pack-tier[data-tier="${id}"]`);
  const donateBtn = (id: string) =>
    tierEl(id)?.querySelector(".jj-pack-donate") as HTMLButtonElement | null;

  async function open(fetchMock: ReturnType<typeof api>) {
    vi.stubGlobal("fetch", fetchMock);
    el.open({ tiers });
    await vi.waitFor(() => expect(listState()).not.toBe("loading"));
    await el.updateComplete;
  }

  it("lists the tiers in order, each with its Donate amount, and the note", async () => {
    await open(api(none));
    expect(listState()).toBe("ok");
    expect(
      [...el.querySelectorAll(".jj-pack-tier")].map((t) =>
        t.getAttribute("data-tier"),
      ),
    ).toEqual(["pattern", "title", "bundle"]);
    expect(donateBtn("pattern")?.textContent).toContain('"amount":"£5"');
    expect(donateBtn("bundle")?.textContent).toContain('"amount":"£10"');
    expect(el.textContent).toContain("jingle_jam.pack_note");
    expect(el.querySelector(".jj-pack-received")).toBe(null);
  });

  it("shows the contract's charity statement before anyone pays", async () => {
    await open(api(none));
    expect(el.querySelector(".jj-pack-statement")?.textContent?.trim()).toBe(
      "jingle_jam.charity_statement",
    );
  });

  it("Donate opens a tab at once and sends it to the relay link", async () => {
    const fetchMock = api(none);
    await open(fetchMock);
    donateBtn("title")!.click();
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(tab.opener).toBe(null);
    await vi.waitFor(() => expect(tab.location.href).toBe(DONATE));
    const relayCall = fetchMock.mock.calls.find(([u]) =>
      u.endsWith("/jinglejam/relay"),
    );
    expect(relayCall?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ tier: "title" }),
    });
  });

  it("a blocked tab gets a plain link instead", async () => {
    vi.mocked(window.open).mockReturnValue(null);
    await open(api(none));
    donateBtn("pattern")!.click();
    await vi.waitFor(() =>
      expect(el.querySelector(".jj-pack-blocked a")?.getAttribute("href")).toBe(
        DONATE,
      ),
    );
  });

  it("on Steam, opens the Tiltify link itself once the API answers", async () => {
    window.openfrontDesktop = { steam: {} };
    try {
      vi.mocked(window.open).mockReturnValue(null);
      await open(api(none));
      donateBtn("pattern")!.click();
      await vi.waitFor(() =>
        expect(window.open).toHaveBeenCalledWith(
          DONATE,
          "_blank",
          "noopener,noreferrer",
        ),
      );
      expect(window.open).toHaveBeenCalledTimes(1);
      await el.updateComplete;
      expect(el.querySelector(".jj-pack-blocked")).toBe(null);
      expect(el.querySelector(`a[href="${DONATE}"]`)).not.toBe(null);
    } finally {
      delete window.openfrontDesktop;
    }
  });

  it("marks received tiers; pending ones say Tiltify is confirming, not Donate", async () => {
    await open(
      api({
        status: 200,
        body: {
          granted: [{ tier: "title", at: "2026-12-02T10:00:00Z" }],
          pending: [{ tier: "pattern", at: "2026-12-02T10:05:00Z" }],
        },
      }),
    );
    expect(tierEl("title")?.querySelector(".jj-pack-received")).not.toBe(null);
    expect(donateBtn("title")).toBe(null);
    expect(
      tierEl("pattern")?.querySelector(".jj-pack-pending")?.textContent,
    ).toContain("jingle_jam.pack_confirming");
    expect(donateBtn("pattern")).toBe(null);
    expect(tierEl("bundle")?.querySelector(".jj-pack-pending")).not.toBe(null);
  });

  it("with one half owned, the bundle says so", async () => {
    await open(
      api({ status: 200, body: { granted: [{ tier: "pattern", at: "x" }] } }),
    );
    expect(donateBtn("bundle")).not.toBe(null);
    expect(tierEl("bundle")?.querySelector(".jj-pack-partial")).not.toBe(null);
    expect(tierEl("title")?.querySelector(".jj-pack-partial")).toBe(null);
  });

  it("each Donate names its tier for screen readers", async () => {
    await open(api(none));
    expect(donateBtn("pattern")?.getAttribute("aria-label")).toContain(
      "jingle_jam.pack_tier_pattern",
    );
    expect(donateBtn("title")?.getAttribute("aria-label")).toContain(
      "jingle_jam.pack_tier_title",
    );
  });

  it("Donate waits until it knows what the player has", async () => {
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((r) => (answer = r))),
    );
    el.open({ tiers });
    await el.updateComplete;
    expect(listState()).toBe("loading");
    expect(donateBtn("pattern")?.disabled).toBe(true);
    answer(new Response(JSON.stringify({ granted: [], pending: [] })));
    await vi.waitFor(() => expect(donateBtn("pattern")?.disabled).toBe(false));
  });

  it("a Donate answered after the modal reopened doesn't touch the new one", async () => {
    let answer: (r: Response) => void = () => {};
    const fetchMock = vi.fn((url: string) =>
      url.endsWith("/jinglejam/relay")
        ? new Promise<Response>((r) => (answer = r))
        : Promise.resolve(
            new Response(JSON.stringify({ granted: [], pending: [] })),
          ),
    );
    vi.stubGlobal("fetch", fetchMock);
    el.open({ tiers });
    await vi.waitFor(() => expect(listState()).toBe("ok"));
    donateBtn("bundle")!.click();
    await vi.waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u]) => u.endsWith("/jinglejam/relay")),
      ).toBe(true),
    );
    el.close();
    el.open({ tiers });
    await vi.waitFor(() => expect(listState()).toBe("ok"));
    answer(new Response("{}", { status: 502 }));
    await vi.waitFor(() => expect(tab.close).toHaveBeenCalled());
    await el.updateComplete;
    expect(el.querySelector(".jj-pack-notice")).toBe(null);
    expect(donateBtn("pattern")?.disabled).toBe(false);
  });

  it("signed out in a lobby: no Sign in button, which would leave the lobby", async () => {
    const lobby = document.createElement("join-lobby-modal") as HTMLElement & {
      isOpen?: () => boolean;
    };
    lobby.isOpen = () => true;
    document.body.appendChild(lobby);
    try {
      auth.header = "";
      await open(api(none));
      expect(listState()).toBe("signed_out");
      expect(el.textContent).toContain("jingle_jam.pack_sign_in_lobby");
      expect(el.querySelector(".jj-pack-sign-in")).toBe(null);
    } finally {
      lobby.remove();
    }
  });

  it("signed out: asks to sign in, Donate is off, and no call is made", async () => {
    auth.header = "";
    const fetchMock = api(none);
    await open(fetchMock);
    expect(listState()).toBe("signed_out");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(donateBtn("pattern")?.disabled).toBe(true);
    const showPage = vi.fn();
    window.showPage = showPage;
    (el.querySelector(".jj-pack-sign-in") as HTMLButtonElement).click();
    expect(showPage).toHaveBeenCalledWith("page-account");
    expect(el.isOpen()).toBe(false);
  });

  it("a relay 401 isn't undone by a re-check still in flight", async () => {
    let rewardsAnswer: (r: Response) => void = () => {};
    let calls = 0;
    const fetchMock = vi.fn((url: string) => {
      if (url.endsWith("/jinglejam/relay")) {
        return Promise.resolve(new Response("{}", { status: 401 }));
      }
      calls++;
      // The first lookup answers at once; the focus re-check waits.
      return calls === 1
        ? Promise.resolve(
            new Response(JSON.stringify({ granted: [], pending: [] })),
          )
        : new Promise<Response>((r) => (rewardsAnswer = r));
    });
    vi.stubGlobal("fetch", fetchMock);
    el.open({ tiers });
    await vi.waitFor(() => expect(listState()).toBe("ok"));
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(calls).toBe(2));
    donateBtn("pattern")!.click();
    await vi.waitFor(() => expect(listState()).toBe("signed_out"));
    rewardsAnswer(new Response(JSON.stringify({ granted: [], pending: [] })));
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(listState()).toBe("signed_out");
    expect(donateBtn("pattern")?.disabled).toBe(true);
  });

  it("shows a tier's price to the penny", async () => {
    vi.stubGlobal("fetch", api(none));
    el.open({ tiers: [{ id: "pattern", amountPence: 550 }] });
    await vi.waitFor(() => expect(listState()).toBe("ok"));
    expect(donateBtn("pattern")?.textContent).toContain('"amount":"£5.50"');
  });

  it("a 401 for a session already replaced doesn't sign out the new one", async () => {
    await open(api(none, { status: 401 }));
    // Signed out and back in while these were in flight.
    auth.active = false;
    donateBtn("pattern")!.click();
    await vi.waitFor(() => expect(listState()).toBe("signed_out"));
    vi.stubGlobal("fetch", api({ status: 401 }));
    el.close();
    el.open({ tiers });
    await vi.waitFor(() => expect(listState()).toBe("signed_out"));
    expect(auth.logOut).not.toHaveBeenCalled();
  });

  it("a request that never answers gives up, and Donate still works", async () => {
    const timers: AbortController[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const c = new AbortController();
      timers.push(c);
      return c.signal;
    });
    // Never answers until aborted, like a dead connection.
    const hang = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("timed out", "TimeoutError")),
          ),
        ),
    );
    vi.stubGlobal("fetch", hang);
    el.open({ tiers });
    await vi.waitFor(() => expect(hang).toHaveBeenCalledTimes(1));
    await el.updateComplete;
    expect(listState()).toBe("loading");
    timers.forEach((c) => c.abort());
    await vi.waitFor(() => expect(listState()).toBe("error"));
    expect(donateBtn("pattern")?.disabled).toBe(false);

    donateBtn("pattern")!.click();
    await vi.waitFor(() => expect(hang).toHaveBeenCalledTimes(2));
    timers.forEach((c) => c.abort());
    await vi.waitFor(() =>
      expect(el.textContent).toContain("jingle_jam.pack_error_failed"),
    );
    expect(tab.close).toHaveBeenCalled();
    expect(donateBtn("pattern")?.disabled).toBe(false);
  });

  it("a 401 signs out and asks to sign in", async () => {
    await open(api({ status: 401 }));
    expect(listState()).toBe("signed_out");
    expect(auth.logOut).toHaveBeenCalled();
  });

  it("API unreachable: says it couldn't check, not that they're signed out", async () => {
    auth.header = "";
    auth.uncertain = true;
    const fetchMock = api(none);
    await open(fetchMock);
    expect(listState()).toBe("error");
    expect(el.querySelector(".jj-pack-sign-in")).toBe(null);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("can't load what you have: says so, but Donate still works", async () => {
    await open(api({ status: 500 }));
    expect(listState()).toBe("error");
    expect(el.textContent).toContain("jingle_jam.pack_status_error");
    expect(donateBtn("pattern")?.disabled).toBe(false);
  });

  it.each([
    [409, "jingle_jam.pack_error_unavailable"],
    [502, "jingle_jam.pack_error_tiltify"],
    [500, "jingle_jam.pack_error_failed"],
  ])("relay %i: closes the tab and says why", async (status, key) => {
    await open(api(none, { status }));
    donateBtn("bundle")!.click();
    await vi.waitFor(() => expect(el.textContent).toContain(key));
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.href).toBe("");
    expect(donateBtn("bundle")?.disabled).toBe(false);
  });

  it.each([
    [{ reason: "too_many_links" }, "jingle_jam.pack_error_too_many"],
    // The per-IP limit: a minute's wait, not an hour's.
    [{ error: "rate limited" }, "jingle_jam.pack_error_failed"],
  ])("relay 429 %j: says %s", async (body, key) => {
    await open(api(none, { status: 429, body }));
    donateBtn("bundle")!.click();
    await vi.waitFor(() => expect(el.textContent).toContain(key));
    expect(tab.close).toHaveBeenCalled();
  });

  it("a lookup in flight when the account changes doesn't show its tiers", async () => {
    let oldAnswer: (r: Response) => void = () => {};
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        calls++;
        if (calls === 1) return new Promise<Response>((r) => (oldAnswer = r));
        return Promise.resolve(
          new Response(JSON.stringify({ granted: [], pending: [] })),
        );
      }),
    );
    el.open({ tiers });
    await vi.waitFor(() => expect(calls).toBe(1));
    document.dispatchEvent(new Event("session-reauth"));
    await vi.waitFor(() => expect(listState()).toBe("ok"));
    oldAnswer(
      new Response(
        JSON.stringify({ granted: [{ tier: "bundle", at: "x" }], pending: [] }),
      ),
    );
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(tierEl("bundle")?.querySelector(".jj-pack-received")).toBe(null);
    expect(donateBtn("bundle")).not.toBe(null);
  });

  it("a blocked-popup Donate in flight when the session ends shows no link", async () => {
    let relayAnswer: (r: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        url.endsWith("/jinglejam/relay")
          ? new Promise<Response>((r) => (relayAnswer = r))
          : Promise.resolve(
              new Response(JSON.stringify({ granted: [], pending: [] })),
            ),
      ),
    );
    vi.spyOn(window, "open").mockImplementation(() => null);
    el.open({ tiers });
    await vi.waitFor(() => expect(listState()).toBe("ok"));
    donateBtn("bundle")!.click();
    await vi.waitFor(() => expect(donateBtn("bundle")?.disabled).toBe(true));
    window.dispatchEvent(new Event("session-cleared"));
    relayAnswer(new Response(JSON.stringify({ url: DONATE })));
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(el.querySelector(`a[href="${DONATE}"]`)).toBe(null);
    expect(el.textContent).not.toContain(DONATE);
  });

  it("a Donate answered after the session changed closes its tab unused", async () => {
    let relayAnswer: (r: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        url.endsWith("/jinglejam/relay")
          ? new Promise<Response>((r) => (relayAnswer = r))
          : Promise.resolve(
              new Response(JSON.stringify({ granted: [], pending: [] })),
            ),
      ),
    );
    el.open({ tiers });
    await vi.waitFor(() => expect(listState()).toBe("ok"));
    donateBtn("bundle")!.click();
    await vi.waitFor(() => expect(donateBtn("bundle")?.disabled).toBe(true));
    window.dispatchEvent(new Event("session-cleared"));
    relayAnswer(new Response(JSON.stringify({ url: DONATE })));
    await vi.waitFor(() => expect(tab.close).toHaveBeenCalled());
    expect(tab.location.href).toBe("");
  });

  it("a Donate error doesn't outlive the session it was for", async () => {
    await open(api(none, { status: 409 }));
    donateBtn("bundle")!.click();
    await vi.waitFor(() =>
      expect(el.textContent).toContain("jingle_jam.pack_error_unavailable"),
    );
    window.dispatchEvent(new Event("session-cleared"));
    await vi.waitFor(() => expect(listState()).toBe("ok"));
    expect(el.textContent).not.toContain("jingle_jam.pack_error_unavailable");
  });

  it("signed out, then signed in with the modal open: loads what they have", async () => {
    auth.header = "";
    await open(api(none));
    expect(listState()).toBe("signed_out");
    auth.header = "Bearer test";
    document.dispatchEvent(new Event("session-reauth"));
    await vi.waitFor(() => expect(listState()).toBe("ok"));
    expect(donateBtn("pattern")?.disabled).toBe(false);
  });

  it("relay 401: closes the tab and asks to sign in", async () => {
    await open(api(none, { status: 401 }));
    donateBtn("bundle")!.click();
    await vi.waitFor(() => expect(listState()).toBe("signed_out"));
    expect(tab.close).toHaveBeenCalled();
  });

  it("never opens a link that isn't Tiltify's", async () => {
    await open(
      api(none, { status: 200, body: { url: "https://evil.example/pay" } }),
    );
    donateBtn("pattern")!.click();
    await vi.waitFor(() =>
      expect(el.textContent).toContain("jingle_jam.pack_error_failed"),
    );
    expect(tab.location.href).toBe("");
  });

  it("a failed re-check keeps what the last one showed, so no Donate comes back", async () => {
    await open(
      api({
        status: 200,
        body: {
          granted: [{ tier: "title", at: "x" }],
          pending: [{ tier: "pattern", at: "x" }],
        },
      }),
    );
    const failing = api({ status: 500 });
    vi.stubGlobal("fetch", failing);
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(failing).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(listState()).toBe("ok");
    expect(tierEl("title")?.querySelector(".jj-pack-received")).not.toBe(null);
    expect(tierEl("pattern")?.querySelector(".jj-pack-pending")).not.toBe(null);
    expect(tierEl("bundle")?.querySelector(".jj-pack-pending")).not.toBe(null);
    for (const id of ["title", "pattern", "bundle"]) {
      expect(donateBtn(id)).toBe(null);
    }
    expect(el.querySelector(".jj-pack-notice")).toBe(null);
  });

  it("checks again when the player comes back to the tab", async () => {
    const fetchMock = api(none);
    await open(fetchMock);
    vi.stubGlobal(
      "fetch",
      api({ status: 200, body: { granted: [{ tier: "bundle", at: "x" }] } }),
    );
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() =>
      expect(tierEl("bundle")?.querySelector(".jj-pack-received")).not.toBe(
        null,
      ),
    );
  });

  describe("after Donate", () => {
    // Swapped mid-test to say what the API reports next.
    let rewards: Reply;
    let rewardCalls: () => number;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
      rewards = none;
      const fetchMock = vi.fn(async (url: string) => {
        const r = url.endsWith("/jinglejam/relay")
          ? { status: 200, body: { url: DONATE } }
          : rewards;
        return new Response(JSON.stringify(r.body ?? {}), { status: r.status });
      });
      rewardCalls = () =>
        fetchMock.mock.calls.filter(([u]) => u.endsWith("/rewards/@me")).length;
      vi.stubGlobal("fetch", fetchMock);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const waitingEl = (id: string) =>
      tierEl(id)?.querySelector(".jj-pack-waiting");
    const thanks = () => el.querySelector(".jj-pack-thanks");

    // Not vi.waitFor: under fake timers it advances them, which would fire a poll.
    async function until(check: () => void) {
      for (let i = 0; ; i++) {
        try {
          check();
          return;
        } catch (e) {
          if (i > 50) throw e;
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    }

    async function settle() {
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
      await el.updateComplete;
    }

    async function openAndDonate(tier: string) {
      el.open({ tiers });
      await until(() => expect(listState()).toBe("ok"));
      await el.updateComplete;
      donateBtn(tier)!.click();
      await until(() => expect(waitingEl(tier)).toBeTruthy());
    }

    async function tick(ms: number) {
      await vi.advanceTimersByTimeAsync(ms);
      await settle();
    }

    it("the tier waits for the donation, with Tiltify one click away", async () => {
      await openAndDonate("title");
      expect(tab.location.href).toBe(DONATE);
      expect(donateBtn("title")).toBe(null);
      expect(waitingEl("title")?.textContent).toContain(
        "jingle_jam.pack_waiting",
      );
      expect(waitingEl("title")?.closest("[aria-live='polite']")).not.toBe(
        null,
      );
      const again = tierEl("title")?.querySelector(
        ".jj-pack-reopen",
      ) as HTMLAnchorElement;
      expect(again.getAttribute("href")).toBe(DONATE);
      expect(again.target).toBe("_blank");
      expect(again.rel).toBe("noopener noreferrer");
      expect(donateBtn("pattern")?.disabled).toBe(false);
    });

    it("a blocked tab waits too", async () => {
      vi.mocked(window.open).mockReturnValue(null);
      await openAndDonate("pattern");
      expect(el.querySelector(".jj-pack-blocked a")?.getAttribute("href")).toBe(
        DONATE,
      );
    });

    it("checks every 15 seconds, and only while something is waiting", async () => {
      el.open({ tiers });
      await until(() => expect(listState()).toBe("ok"));
      await tick(60_000);
      expect(rewardCalls()).toBe(1);
      await el.updateComplete;
      donateBtn("title")!.click();
      await until(() => expect(waitingEl("title")).toBeTruthy());
      await tick(14_999);
      expect(rewardCalls()).toBe(1);
      await tick(1);
      expect(rewardCalls()).toBe(2);
      await tick(15_000);
      expect(rewardCalls()).toBe(3);
    });

    it("stops checking when the window closes", async () => {
      await openAndDonate("title");
      el.close();
      await tick(60_000);
      expect(rewardCalls()).toBe(1);
    });

    it("a session change drops the wait and stops checking", async () => {
      await openAndDonate("title");
      window.dispatchEvent(new Event("session-cleared"));
      await until(() => expect(listState()).toBe("ok"));
      await settle();
      expect(waitingEl("title")).toBe(null);
      expect(donateBtn("title")?.disabled).toBe(false);
      const calls = rewardCalls();
      await tick(60_000);
      expect(rewardCalls()).toBe(calls);
    });

    it("gives up after 30 minutes and offers Donate again", async () => {
      await openAndDonate("title");
      await tick(30 * 60_000 - 15_000);
      expect(waitingEl("title")).toBeTruthy();
      await tick(15_000);
      expect(waitingEl("title")).toBe(null);
      expect(donateBtn("title")?.disabled).toBe(false);
      const calls = rewardCalls();
      await tick(60_000);
      expect(rewardCalls()).toBe(calls);
    });

    it("Cancel brings Donate back and stops checking", async () => {
      await openAndDonate("title");
      tierEl("title")!.querySelector<HTMLElement>(".jj-pack-cancel")!.click();
      await el.updateComplete;
      expect(waitingEl("title")).toBe(null);
      expect(donateBtn("title")?.disabled).toBe(false);
      await tick(60_000);
      expect(rewardCalls()).toBe(1);
    });

    it("once Tiltify reports it, says it's confirming and keeps checking", async () => {
      await openAndDonate("title");
      rewards = {
        status: 200,
        body: { pending: [{ tier: "title", at: "x" }] },
      };
      await tick(15_000);
      expect(
        tierEl("title")?.querySelector(".jj-pack-pending")?.textContent,
      ).toContain("jingle_jam.pack_confirming");
      expect(waitingEl("title")).toBe(null);
      const calls = rewardCalls();
      await tick(15_000);
      expect(rewardCalls()).toBe(calls + 1);
    });

    it.each([
      ["pattern", "jingle_jam.pack_thanks_pattern"],
      ["title", "jingle_jam.pack_thanks_title"],
      ["bundle", "jingle_jam.pack_thanks_bundle"],
    ])(
      "a %s that arrives says thank you, then Done goes back",
      async (tier, key) => {
        await openAndDonate(tier);
        rewards = { status: 200, body: { pending: [{ tier, at: "x" }] } };
        await tick(15_000);
        expect(thanks()).toBe(null);
        rewards = { status: 200, body: { granted: [{ tier, at: "x" }] } };
        await tick(15_000);
        expect(thanks()?.getAttribute("data-tier")).toBe(tier);
        expect(thanks()?.textContent).toContain(key);
        const calls = rewardCalls();
        await tick(60_000);
        expect(rewardCalls()).toBe(calls);
        (el.querySelector(".jj-pack-done") as HTMLButtonElement).click();
        await el.updateComplete;
        expect(thanks()).toBe(null);
        expect(tierEl(tier)?.querySelector(".jj-pack-received")).not.toBe(null);
      },
    );

    it("refreshes the profile once a grant lands, so the Inventory shows it", async () => {
      broadcastFreshUserMe.mockClear();
      await openAndDonate("bundle");
      rewards = {
        status: 200,
        body: { pending: [{ tier: "bundle", at: "x" }] },
      };
      await tick(15_000);
      expect(broadcastFreshUserMe).not.toHaveBeenCalled();
      rewards = {
        status: 200,
        body: { granted: [{ tier: "bundle", at: "x" }] },
      };
      await tick(15_000);
      expect(broadcastFreshUserMe).toHaveBeenCalledTimes(1);
    });

    it("thanks only for what was donated here, not what was already received", async () => {
      rewards = {
        status: 200,
        body: { granted: [{ tier: "title", at: "x" }] },
      };
      await openAndDonate("pattern");
      window.dispatchEvent(new Event("focus"));
      await settle();
      expect(thanks()).toBe(null);
      // Both halves now: the bundle counts as received too, but only the pattern
      // was donated for.
      rewards = {
        status: 200,
        body: {
          granted: [
            { tier: "title", at: "x" },
            { tier: "pattern", at: "x" },
          ],
        },
      };
      window.dispatchEvent(new Event("focus"));
      await until(() => expect(thanks()).not.toBe(null));
      expect(thanks()?.getAttribute("data-tier")).toBe("pattern");
    });

    it("no thank-you when it couldn't tell what the player had before Donate", async () => {
      rewards = { status: 500 };
      el.open({ tiers });
      await until(() => expect(listState()).toBe("error"));
      await el.updateComplete;
      donateBtn("title")!.click();
      await until(() => expect(waitingEl("title")).toBeTruthy());
      rewards = {
        status: 200,
        body: { granted: [{ tier: "title", at: "x" }] },
      };
      await tick(15_000);
      expect(thanks()).toBe(null);
      expect(waitingEl("title")).toBe(null);
      expect(tierEl("title")?.querySelector(".jj-pack-received")).not.toBe(
        null,
      );
    });

    it("a lookup landing during the relay call doesn't make the tier known", async () => {
      let relayAnswer: (r: Response) => void = () => {};
      let granted = false;
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string) => {
          if (url.endsWith("/jinglejam/relay")) {
            return new Promise<Response>((r) => (relayAnswer = r));
          }
          return Promise.resolve(
            granted
              ? new Response(
                  JSON.stringify({ granted: [{ tier: "title", at: "x" }] }),
                )
              : new Response("{}", { status: 500 }),
          );
        }),
      );
      el.open({ tiers });
      await until(() => expect(listState()).toBe("error"));
      await el.updateComplete;
      donateBtn("title")!.click();
      granted = true;
      window.dispatchEvent(new Event("focus"));
      await until(() => expect(listState()).toBe("ok"));
      relayAnswer(new Response(JSON.stringify({ url: DONATE })));
      await until(() => expect(tab.location.href).toBe(DONATE));
      await tick(15_000);
      expect(thanks()).toBe(null);
    });

    it("two grants that land in separate checks are thanked together", async () => {
      await openAndDonate("pattern");
      donateBtn("title")!.click();
      await until(() => expect(waitingEl("title")).toBeTruthy());
      rewards = {
        status: 200,
        body: { granted: [{ tier: "pattern", at: "x" }] },
      };
      await tick(15_000);
      expect(thanks()?.getAttribute("data-tier")).toBe("pattern");
      rewards = {
        status: 200,
        body: {
          granted: [
            { tier: "pattern", at: "x" },
            { tier: "title", at: "x" },
          ],
        },
      };
      await tick(15_000);
      expect(thanks()?.getAttribute("data-tier")).toBe("bundle");
    });

    it("Open inventory closes this window and shows the inventory", async () => {
      await openAndDonate("pattern");
      rewards = {
        status: 200,
        body: { granted: [{ tier: "pattern", at: "x" }] },
      };
      await tick(15_000);
      const showPage = vi.fn();
      window.showPage = showPage;
      (
        el.querySelector(".jj-pack-open-inventory") as HTMLButtonElement
      ).click();
      expect(el.isOpen()).toBe(false);
      expect(showPage).toHaveBeenCalledWith("page-inventory");
    });

    it("reopening the window starts with nothing waiting", async () => {
      await openAndDonate("pattern");
      el.close();
      el.open({ tiers });
      await until(() => expect(listState()).toBe("ok"));
      await settle();
      expect(waitingEl("pattern")).toBe(null);
      expect(donateBtn("pattern")?.disabled).toBe(false);
    });
  });
});
