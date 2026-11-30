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

  it("marks received tiers; pending ones show Processing, not Donate", async () => {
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
    expect(tierEl("pattern")?.querySelector(".jj-pack-pending")).not.toBe(null);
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
});
