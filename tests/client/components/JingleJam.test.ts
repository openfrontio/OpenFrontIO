import {
  JingleJamFeed,
  JingleJamFeedSchema,
} from "@openfront/shared/ApiSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import jingleJamFallback from "../../../resources/jinglejam.json";
import en from "../../../resources/lang/en.json";
import {
  acceptJingleJam,
  formatGbp,
  formatPackGbp,
  jingleJamFeed,
  jingleJamAllowedHere,
  jingleJamPacksAllowedHere,
  matchPercent,
  packTiersOf,
} from "../../../src/client/JingleJamFeed";

const getJingleJam = vi.fn<() => Promise<JingleJamFeed>>();
vi.mock("../../../src/client/Api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/client/Api")>()),
  getJingleJam: () => getJingleJam(),
}));

// The pack modal's chunk "loads" at once, and the menu can be marked torn down.
const menu = vi.hoisted(() => ({ tornDown: false }));
vi.mock("../../../src/client/MenuChrome", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/client/MenuChrome")>()),
  menuChromeIsTornDown: () => menu.tornDown,
}));
vi.mock("../../../src/client/LazyModals", () => ({
  whenModalLoaded: (_tag: string, open: () => void) => open(),
}));

// Off in the code between events; on here, so the banner stays tested for the next one.
const flag = vi.hoisted(() => ({ on: true }));
vi.mock("../../../src/client/JingleJamFlag", () => ({
  get JINGLE_JAM_ENABLED() {
    return flag.on;
  },
}));

const portal = vi.hoisted(() => ({ on: false }));
vi.mock("../../../src/client/GamePortal", async (importOriginal) => {
  const mod =
    await importOriginal<typeof import("../../../src/client/GamePortal")>();
  return {
    ...mod,
    gamePortal: new Proxy(mod.gamePortal, {
      get: (target, prop) =>
        prop === "isOnGamePortal"
          ? () => portal.on
          : Reflect.get(target, prop, target),
    }),
  };
});

const startedAt = "2026-12-03T18:00:00Z";
const stream = (channel: string, viewers: number) => ({
  platform: "twitch" as const,
  channel,
  displayName: channel,
  viewers,
  url: `https://www.twitch.tv/${channel}`,
  startedAt,
});
const totals = {
  raisedPence: 2_020_800,
  tiltifyPence: 1_410_400,
  packPence: 0,
  matchPence: 610_400,
  matchCapPence: 1_000_000,
  approx: false,
};
const feed = (over: Partial<JingleJamFeed>): JingleJamFeed =>
  JingleJamFeedSchema.parse({
    mode: "live",
    updatedAt: new Date().toISOString(),
    donateUrl: "https://donate.example/gosh",
    ...over,
  });

describe("JingleJamFeedSchema", () => {
  it("reads a live feed", () => {
    const f = feed({ totals, liveStreams: [stream("a", 1)] });
    expect(f.totals?.raisedPence).toBe(2_020_800);
    expect(f.rewards).toEqual([]);
  });

  it("falls back to the default copy for a preset it doesn't know", () => {
    expect(feed({ copy: "brand_new" as never }).copy).toBe("default");
  });

  it("rejects fractional pence and a non-https Donate link", () => {
    expect(
      JingleJamFeedSchema.safeParse({
        mode: "live",
        updatedAt: startedAt,
        totals: { ...totals, raisedPence: 10.5 },
      }).success,
    ).toBe(false);
    expect(
      JingleJamFeedSchema.safeParse({
        mode: "live",
        updatedAt: startedAt,
        donateUrl: "http://donate.example",
      }).success,
    ).toBe(false);
  });

  it("bundles an off fallback", () => {
    expect(JingleJamFeedSchema.parse(jingleJamFallback).mode).toBe("off");
  });
});

describe("JingleJamFeedSchema packRewards", () => {
  const base = { mode: "live", updatedAt: startedAt };

  it("is optional, so an older API still parses", () => {
    expect(JingleJamFeedSchema.parse(base).packRewards).toBeUndefined();
  });

  it("reads the tiers", () => {
    const f = JingleJamFeedSchema.parse({
      ...base,
      packRewards: {
        tiers: [
          { id: "pattern", amountPence: 500 },
          { id: "bundle", amountPence: 1_000 },
        ],
      },
    });
    expect(f.packRewards?.tiers.map((t) => t.id)).toEqual([
      "pattern",
      "bundle",
    ]);
  });

  it("drops a block it can't read, never the whole feed", () => {
    for (const packRewards of [
      { tiers: [{ id: "hat", amountPence: 500 }] },
      { tiers: [{ id: "pattern", amountPence: 5.5 }] },
      { tiers: [] },
      "yes",
    ]) {
      const r = JingleJamFeedSchema.safeParse({ ...base, packRewards });
      expect(r.success).toBe(true);
      expect(r.data?.packRewards).toBeUndefined();
      expect(r.data?.mode).toBe("live");
    }
  });
});

describe("money helpers", () => {
  it("formats whole pounds", () => {
    expect(formatGbp(2_020_800)).toBe("£20,208");
    expect(formatGbp(1_000_000)).toBe("£10,000");
    expect(formatGbp(149)).toBe("£1");
  });

  it("prices a pack tier to the penny, never rounded", () => {
    expect(formatPackGbp(500)).toBe("£5");
    expect(formatPackGbp(1_000)).toBe("£10");
    expect(formatPackGbp(550)).toBe("£5.50");
    expect(formatPackGbp(1_005)).toBe("£10.05");
  });

  it("clamps the match bar and survives a zero cap", () => {
    expect(matchPercent(610_400, 1_000_000)).toBeCloseTo(61.04);
    expect(matchPercent(2_000_000, 1_000_000)).toBe(100);
    expect(matchPercent(5, 0)).toBe(0);
  });
});

describe("acceptJingleJam (stale feeds)", () => {
  const now = Date.parse("2026-12-03T20:00:00Z");
  const at = (minsAgo: number) =>
    new Date(now - minsAgo * 60_000).toISOString();
  const live = (minsAgo: number) =>
    feed({
      updatedAt: at(minsAgo),
      totals,
      pinned: stream("p", 1),
      liveStreams: [stream("a", 1)],
    });

  it("passes a fresh feed through", () => {
    const f = live(2);
    expect(acceptJingleJam(f, now)).toBe(f);
  });

  it("drops the streams after 15 minutes but keeps the total", () => {
    const f = acceptJingleJam(live(20), now);
    expect(f.mode).toBe("live");
    expect(f.totals?.raisedPence).toBe(2_020_800);
    expect(f.liveStreams).toEqual([]);
    expect(f.pinned).toBeUndefined();
  });

  it("drops a live total after an hour, leaving the static banner", () => {
    const f = acceptJingleJam(live(90), now);
    expect(f.mode).toBe("static");
    expect(f.totals).toBeUndefined();
    expect(f.donateUrl).toBe("https://donate.example/gosh");
  });

  it("goes by the server's clock when the feed carries servedAt", () => {
    // Healthy feed (read a minute before it was served) on a player clock two hours
    // ahead: the total and streams must stay.
    const healthy = feed({
      updatedAt: at(121),
      servedAt: at(120),
      totals,
      liveStreams: [stream("a", 1)],
    });
    const f = acceptJingleJam(healthy, now);
    expect(f.mode).toBe("live");
    expect(f.totals?.raisedPence).toBe(2_020_800);
    expect(f.liveStreams).toHaveLength(1);
  });

  it("a held feed keeps ageing when it is checked again later", () => {
    const received = {
      ...feed({
        updatedAt: at(1),
        servedAt: at(0),
        totals,
        liveStreams: [stream("a", 1)],
      }),
      receivedAt: now,
    };
    expect(acceptJingleJam(received, now).mode).toBe("live");
    const later = acceptJingleJam(received, now + 2 * 60 * 60_000);
    expect(later.mode).toBe("static");
    expect(later.totals).toBeUndefined();
    expect(later.liveStreams).toEqual([]);
  });

  it("a slow player clock can't keep a feed the server says is stale", () => {
    const stale = feed({
      updatedAt: at(0),
      servedAt: new Date(now + 90 * 60_000).toISOString(),
      totals,
    });
    expect(acceptJingleJam(stale, now).mode).toBe("static");
  });

  it("leaves an ended feed alone, however old", () => {
    const f = feed({ mode: "ended", updatedAt: at(60 * 24 * 3), totals });
    expect(acceptJingleJam(f, now)).toBe(f);
  });
});

type Lit = HTMLElement & { updateComplete: Promise<boolean> };

describe("jj-banner and jj-tracker", () => {
  beforeEach(async () => {
    portal.on = false;
    flag.on = true;
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    await import("../../../src/client/components/JingleJamBanner");
    await import("../../../src/client/components/JingleJamTracker");
  });

  afterEach(() => {
    document.body.innerHTML = "";
    localStorage.removeItem("jingleJam.minimised");
    jingleJamFeed.reset();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  async function mount(tag: "jj-banner" | "jj-tracker", f: JingleJamFeed) {
    getJingleJam.mockResolvedValue(f);
    const el = document.createElement(tag) as Lit;
    document.body.appendChild(el);
    await el.updateComplete;
    if (!portal.on && flag.on) {
      await vi.waitFor(() => expect(getJingleJam).toHaveBeenCalled());
    }
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    return el;
  }

  it("renders nothing, and takes no space, while off", async () => {
    const el = await mount("jj-banner", feed({ mode: "off" }));
    expect(el.style.display).toBe("none");
    expect(el.textContent?.trim()).toBe("");
  });

  it("shows nothing and asks the API nothing while the flag is off", async () => {
    flag.on = false;
    const packRewards = {
      tiers: [{ id: "bundle" as const, amountPence: 1_000 }],
    };
    for (const tag of ["jj-banner", "jj-tracker"] as const) {
      for (const mode of ["live", "ended"] as const) {
        const el = await mount(tag, feed({ mode, totals, packRewards }));
        expect(el.style.display).toBe("none");
        expect(el.textContent?.trim()).toBe("");
      }
    }
    expect(packTiersOf(feed({ totals, packRewards }))).toBe(null);
    expect(getJingleJam).not.toHaveBeenCalled();
  });

  it("shows the total, match bar and Donate while live", async () => {
    const el = await mount("jj-banner", feed({ totals }));
    expect(el.textContent).toContain("£20,208");
    expect(el.querySelector('a[href="https://donate.example/gosh"]')).not.toBe(
      null,
    );
    expect(el.querySelector('[style*="width:61.0%"]')).not.toBe(null);
  });

  describe("minimising", () => {
    const packRewards = {
      tiers: [{ id: "bundle" as const, amountPence: 1_000 }],
    };
    const fold = (el: HTMLElement) =>
      el.querySelector<HTMLButtonElement>("button.jj-fold")!;

    it("folds to one line with the total, the match and Donate", async () => {
      const el = await mount("jj-banner", feed({ totals, packRewards }));
      expect(fold(el).getAttribute("aria-expanded")).toBe("true");
      fold(el).click();
      await (el as Lit).updateComplete;
      const bar = el.querySelector(".jj-minimised");
      expect(bar).not.toBe(null);
      expect(bar?.textContent).toContain("£20,208");
      expect(bar?.textContent).toContain("jingle_jam.matched_short");
      expect(el.querySelector("a.jj-donate")).not.toBe(null);
      // The pack stays with its statement in the full banner.
      expect(el.querySelector(".jj-pack")).toBe(null);
      expect(el.querySelector(".jj-pack-statement")).toBe(null);
      expect(fold(el).getAttribute("aria-expanded")).toBe("false");
    });

    it("stays folded on the next visit, until opened again", async () => {
      const first = await mount("jj-banner", feed({ totals }));
      fold(first).click();
      first.remove();
      jingleJamFeed.reset();
      const el = await mount("jj-banner", feed({ totals }));
      expect(el.querySelector(".jj-minimised")).not.toBe(null);
      fold(el).click();
      await (el as Lit).updateComplete;
      expect(el.querySelector(".jj-minimised")).toBe(null);
      expect(localStorage.getItem("jingleJam.minimised")).toBe(null);
    });

    it("says thanks without Donate once the event has ended", async () => {
      localStorage.setItem("jingleJam.minimised", "1");
      const el = await mount("jj-banner", feed({ mode: "ended", totals }));
      expect(el.querySelector(".jj-minimised")?.textContent).toContain(
        "jingle_jam.thanks_short",
      );
      expect(el.querySelector("a.jj-donate")).toBe(null);
    });

    it("keeps the approx. label on an estimated total", async () => {
      localStorage.setItem("jingleJam.minimised", "1");
      const approx = { ...totals, approx: true };
      const live = await mount("jj-banner", feed({ totals: approx }));
      const liveText = live.querySelector(".jj-minimised")?.textContent ?? "";
      expect(liveText).toContain("jingle_jam.approx");
      expect(liveText).toContain("£20,208");
      live.remove();
      jingleJamFeed.reset();
      const ended = await mount(
        "jj-banner",
        feed({ mode: "ended", totals: approx }),
      );
      const endedText = ended.querySelector(".jj-minimised")?.textContent ?? "";
      // An estimate never appears as an exact figure: the plain thank-you instead.
      expect(endedText).not.toContain("jingle_jam.thanks_short");
      expect(endedText).toContain("jingle_jam.thanks");
    });
  });

  it("never shows a £ figure without a total", async () => {
    const el = await mount("jj-banner", feed({ mode: "static" }));
    expect(el.textContent).not.toContain("£");
    expect(el.textContent).toContain("jingle_jam.static_line");
    expect(el.querySelector("a[href^='https://donate']")).not.toBe(null);
  });

  it("puts the pinned stream first and marks it featured", async () => {
    const el = await mount(
      "jj-banner",
      feed({
        totals,
        pinned: stream("punish_lewis", 10),
        liveStreams: [stream("big", 900), stream("small", 5)],
      }),
    );
    const cards = [...el.querySelectorAll("a.jj-stream")];
    expect(cards.map((a) => a.getAttribute("href"))).toEqual([
      "https://www.twitch.tv/punish_lewis",
      "https://www.twitch.tv/big",
      "https://www.twitch.tv/small",
    ]);
    expect(cards[0].textContent).toContain("jingle_jam.featured");
    expect(cards[1].textContent).not.toContain("jingle_jam.featured");
  });

  it("shows at most six stream cards", async () => {
    const el = await mount(
      "jj-banner",
      feed({
        totals,
        liveStreams: Array.from({ length: 9 }, (_, i) => stream(`s${i}`, i)),
      }),
    );
    expect(el.querySelectorAll("a.jj-stream")).toHaveLength(6);
  });

  it("thanks everyone once ended, with no Donate and no streams", async () => {
    const el = await mount(
      "jj-banner",
      feed({ mode: "ended", totals, liveStreams: [stream("a", 1)] }),
    );
    expect(el.textContent).toContain("jingle_jam.thanks");
    expect(el.querySelector("a[href^='https://donate']")).toBe(null);
    expect(el.querySelectorAll("a.jj-stream")).toHaveLength(0);
  });

  it("shows the punishment menu only when the feed has rewards", async () => {
    const el = await mount(
      "jj-banner",
      feed({
        totals,
        rewards: [{ name: "Only warships", amountPence: 2_500 }],
      }),
    );
    expect(el.textContent).toContain("jingle_jam.punishment_menu");
    expect(el.textContent).toContain("Only warships");
  });

  it("isn't shown on a game portal, and doesn't fetch there", async () => {
    portal.on = true;
    const el = await mount("jj-banner", feed({ totals }));
    expect(el.style.display).toBe("none");
    expect(getJingleJam).not.toHaveBeenCalled();
  });

  it("lobby tracker: total and Donate while live", async () => {
    const el = await mount("jj-tracker", feed({ totals }));
    expect(el.textContent).toContain("£20,208");
    expect(el.querySelector("a[href^='https://donate']")).not.toBe(null);
  });

  it("shows the day's message on phones too, under the match caption", async () => {
    const el = await mount("jj-banner", feed({ totals, copy: "punish_today" }));
    const phone = el.querySelector(".jj-copy-phone");
    expect(phone?.textContent).toContain("jingle_jam.copy_punish_today");
    expect(el.textContent).toContain("jingle_jam.match_caption_short");
  });

  it('with a zero match cap, shows no match bar and never "£0"', async () => {
    const el = await mount(
      "jj-banner",
      feed({ totals: { ...totals, matchPence: 0, matchCapPence: 0 } }),
    );
    expect(el.textContent).not.toContain("£0");
    expect(el.textContent).not.toContain("jingle_jam.match");
    expect(el.querySelector('[style*="width:"]')).toBe(null);
    expect(el.textContent).toContain("jingle_jam.copy_default_nocap");
  });

  it("ended with no total says it has finished, not that it's running", async () => {
    const el = await mount("jj-banner", feed({ mode: "ended" }));
    expect(el.textContent).toContain("jingle_jam.ended_line");
    expect(el.textContent).not.toContain("jingle_jam.static_line");
    expect(el.textContent).not.toContain("£");
  });

  it("lobby tracker: no match bar with a zero cap", async () => {
    const el = await mount(
      "jj-tracker",
      feed({ totals: { ...totals, matchPence: 0, matchCapPence: 0 } }),
    );
    expect(el.textContent).toContain("£20,208");
    expect(el.textContent).not.toContain("jingle_jam.matched_short");
  });

  it("shows the Jingle Jam logo and GOSH's logo with the registered-charity line, in the banner and tracker", async () => {
    for (const tag of ["jj-banner", "jj-tracker"] as const) {
      const el = await mount(tag, feed({ totals }));
      const logos = [...el.querySelectorAll("img")].map((img) => [
        img.getAttribute("src") ?? "",
        img.getAttribute("alt"),
      ]);
      expect(logos).toHaveLength(2);
      expect(logos[0][0]).toContain("images/jinglejam/jingle-jam-red.png");
      expect(logos[0][1]).toBe("jingle_jam.event_logo_alt");
      expect(logos[1][0]).toContain(
        "images/jinglejam/gosh-in-aid-of-white-out.png",
      );
      expect(logos[1][1]).toBe("jingle_jam.logo_alt");
      expect(el.textContent).toContain("jingle_jam.charity_line");
      el.remove();
      jingleJamFeed.reset();
    }
  });

  it("lobby tracker: no Donate once ended", async () => {
    const el = await mount("jj-tracker", feed({ mode: "ended", totals }));
    expect(el.textContent).toContain("jingle_jam.thanks_short");
    expect(el.querySelector("a")).toBe(null);
  });

  describe("Get the GOSH pack button", () => {
    const packRewards = {
      tiers: [
        { id: "pattern" as const, amountPence: 500 },
        { id: "title" as const, amountPence: 500 },
        { id: "bundle" as const, amountPence: 1_000 },
      ],
    };

    afterEach(() => {
      delete (window as { Capacitor?: unknown }).Capacitor;
      delete window.openfrontDesktop;
    });

    it("sits beside Donate in the banner and the tracker while live", async () => {
      for (const tag of ["jj-banner", "jj-tracker"] as const) {
        const el = await mount(tag, feed({ totals, packRewards }));
        const pack = el.querySelector("button.jj-pack");
        expect(pack, tag).not.toBe(null);
        expect(pack?.parentElement?.querySelector("a.jj-donate"), tag).not.toBe(
          null,
        );
        el.remove();
        jingleJamFeed.reset();
      }
    });

    it("opens the pack modal with the tiers, unless a game has started", async () => {
      const { openPackModal } =
        await import("../../../src/client/components/JingleJamBanner");
      const modal = document.createElement("jj-pack-modal") as HTMLElement & {
        open: (args: unknown) => void;
      };
      modal.open = vi.fn();
      document.body.appendChild(modal);
      openPackModal(packRewards.tiers);
      expect(modal.open).toHaveBeenCalledWith({ tiers: packRewards.tiers });
      menu.tornDown = true;
      try {
        openPackModal(packRewards.tiers);
        expect(modal.open).toHaveBeenCalledTimes(1);
      } finally {
        menu.tornDown = false;
      }
    });

    it("carries the contract's charity statement wherever the pack button is", async () => {
      for (const tag of ["jj-banner", "jj-tracker"] as const) {
        const withPack = await mount(tag, feed({ totals, packRewards }));
        expect(
          withPack.querySelector(".jj-pack-statement")?.textContent?.trim(),
          tag,
        ).toBe("jingle_jam.charity_statement");
        withPack.remove();
        jingleJamFeed.reset();
        const without = await mount(tag, feed({ totals }));
        expect(without.querySelector(".jj-pack-statement"), tag).toBe(null);
        without.remove();
        jingleJamFeed.reset();
      }
    });

    it("words the statement and the pack exactly as the GOSH Charity contract does", () => {
      const jj = (en as { jingle_jam: Record<string, string> }).jingle_jam;
      expect(jj.charity_statement).toBe(
        "100% of the revenue received by OpenFront from sales of the GOSH Charity in-game items (£4.99 each) and GOSH Charity pack (£9.99) within OpenFront will be donated to Great Ormond Street Hospital Children’s Charity (Registered charity no. 1160024).",
      );
      expect(jj.pack_button).toBe("Get the GOSH Charity pack");
      expect(jj.pack_title).toBe("Get the GOSH Charity pack");
    });

    it("isn't there without packRewards in the feed", async () => {
      const el = await mount("jj-banner", feed({ totals }));
      expect(el.querySelector("a.jj-donate")).not.toBe(null);
      expect(el.querySelector(".jj-pack")).toBe(null);
    });

    it("shows while the event runs, with or without a total, and not once ended", async () => {
      for (const [mode, shown] of [
        ["live", true],
        ["static", true],
        ["ended", false],
      ] as const) {
        const el = await mount(
          "jj-banner",
          feed({ mode, totals, packRewards }),
        );
        expect(el.querySelector(".jj-pack") !== null, mode).toBe(shown);
        el.remove();
        jingleJamFeed.reset();
      }
    });

    it("isn't offered in the iOS app, though the banner is", async () => {
      (window as { Capacitor?: unknown }).Capacitor = {};
      const el = await mount("jj-banner", feed({ totals, packRewards }));
      expect(el.querySelector("a.jj-donate")).not.toBe(null);
      expect(el.querySelector(".jj-pack")).toBe(null);
    });

    it("isn't offered in the Android app", async () => {
      window.openfrontDesktop = {};
      expect(jingleJamPacksAllowedHere()).toBe(false);
      expect(packTiersOf(feed({ totals, packRewards }))).toBe(null);
    });

    it("shows the banner, Donate and the pack on Steam", async () => {
      window.openfrontDesktop = { steam: {} };
      expect(jingleJamAllowedHere()).toBe(true);
      expect(jingleJamPacksAllowedHere()).toBe(true);
      const el = await mount("jj-banner", feed({ totals, packRewards }));
      expect(el.style.display).not.toBe("none");
      expect(el.querySelector("a.jj-donate")).not.toBe(null);
      expect(el.querySelector(".jj-pack")).not.toBe(null);
      expect(el.querySelector(".jj-pack-statement")).not.toBe(null);
    });

    it("hides the whole event in the Android app", () => {
      window.openfrontDesktop = {};
      expect(jingleJamAllowedHere()).toBe(false);
    });

    it("isn't offered on a game portal", () => {
      portal.on = true;
      expect(packTiersOf(feed({ totals, packRewards }))).toBe(null);
    });
  });

  it("stops polling once the game starts", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await mount("jj-tracker", feed({ totals }));
      const calls = getJingleJam.mock.calls.length;
      document.dispatchEvent(new Event("game-starting"));
      await vi.advanceTimersByTimeAsync(180_000);
      expect(getJingleJam.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });
});
