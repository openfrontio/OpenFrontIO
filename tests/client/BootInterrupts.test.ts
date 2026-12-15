import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { beforeEach, describe, expect, it } from "vitest";
import {
  BOOT_INTERRUPT_KEYS,
  bootInterruptsAllowed,
  CLAIM_PROMPT_INTERVAL_MS,
  CLAIM_PROMPT_MAX_ACCOUNTS,
  CLAIM_PROMPT_MAX_SHOWS,
  claimPromptDue,
  claimPromptShown,
  claimPromptStringsReady,
  isCleanHomepage,
  joinOwnsInFlightFlag,
  nextBootInterrupt,
  parseClaimPromptStore,
  renewalPushedDueThisLaunch,
  renewalPushedOf,
  renewalPushedStringsReady,
  giftEndingStringsReady,
  promotionsPromptDueThisLaunch,
  reportThanksDueThisLaunch,
  resetPromotionsPromptForTest,
  reportThanksStringsReady,
  resetRenewalPushedForTest,
  resetReportThanksForTest,
  runBootInterrupt,
  steamGrantStringsReady,
  USERNAME_FORM_HASH,
  type BootInterrupt,
  type BootInterruptInputs,
  type BootInterruptPorts,
  type ClaimPromptStore,
} from "../../src/client/BootInterrupts";
import type { ResolvedCosmetic } from "../../src/client/Cosmetics";
import type {
  DesktopUpdateState,
  DesktopUpdateStatus,
} from "../../src/client/DesktopShell";
import type { SteamGrantStore } from "../../src/client/SteamGrantNotices";
import { STEAM_PLUS_WELCOME_NOTICE } from "../../src/client/SteamNotices";
import {
  resetSteamSkinDropForTest,
  steamSkinDropDueThisLaunch,
  type SteamSkinDropAnswer,
} from "../../src/client/SteamSkinDrop";

const ME = "player-public-id";

// Plain values in, one answer out — so the ordering is testable without a DOM,
// which is the whole reason it was extracted from Main.
function boot(
  overrides: Partial<BootInterruptInputs> = {},
): BootInterruptInputs {
  return {
    cleanHomepage: true,
    usernameStatus: "premium",
    username: "Alice",
    usernameBase: "Alice",
    lapseNoticeDue: false,
    grantWelcomeDue: false,
    grantEndedDue: false,
    grantStringsReady: true,
    steamNotice: null,
    steamNoticeStringsReady: true,
    rewardCount: 0,
    claimPromptDue: true,
    claimStringsReady: true,
    reportThanksDue: false,
    reportThanksStringsReady: true,
    steamSkinDropDue: false,
    steamSkinDropStringsReady: true,
    promotionsPromptDue: false,
    promotionsPromptStringsReady: true,
    giftEndingDue: false,
    giftEndingStringsReady: true,
    renewalPushedDue: false,
    renewalPushedStringsReady: true,
    ...overrides,
  };
}

describe("nextBootInterrupt", () => {
  it("does nothing when nothing is pending", () => {
    expect(nextBootInterrupt(boot())).toBeNull();
  });

  // The deep-link rule, and the reason it is checked before anything else: the
  // player asked for a join URL or a specific modal, and an overlay on top of
  // it is a bug rather than a nudge.
  it("never interrupts anything but a clean homepage", () => {
    const everythingAtOnce = boot({
      cleanHomepage: false,
      username: null,
      usernameBase: "TEMPORARY1234",
      lapseNoticeDue: true,
      rewardCount: 4,
    });
    expect(nextBootInterrupt(everythingAtOnce)).toBeNull();
  });

  it("puts the TEMPORARY#### rename first", () => {
    expect(
      nextBootInterrupt(
        boot({
          username: "TEMPORARY1234",
          usernameBase: "TEMPORARY1234",
          lapseNoticeDue: true,
          rewardCount: 3,
        }),
      ),
    ).toBe("username-temporary");
  });

  it("prompts an entitled player who has never claimed a name", () => {
    for (const usernameStatus of ["premium", "indefinite"]) {
      expect(
        nextBootInterrupt(
          boot({ usernameStatus, username: null, usernameBase: null }),
        ),
      ).toBe("username-claim");
    }
  });

  it("does not prompt an unentitled player, whatever their name state", () => {
    for (const usernameStatus of ["unclaimed", "claimed", undefined]) {
      expect(
        nextBootInterrupt(
          boot({ usernameStatus, username: null, usernameBase: null }),
        ),
      ).toBeNull();
    }
  });

  // The population OPE-225 created. They asked, the bare name was held, and
  // they were told so at the time — re-prompting would be asking them to spend
  // a second rename on the same answer.
  it("does not prompt a player who claimed and fell back to a suffix", () => {
    expect(
      nextBootInterrupt(
        boot({ username: "Alice.2222", usernameBase: "Alice" }),
      ),
    ).toBeNull();
  });

  // Rewards is the one thing here with nothing at stake — it survives to the
  // next load unchanged — so it yields to all three.
  it("lets the claim prompt beat the rewards popup", () => {
    expect(
      nextBootInterrupt(
        boot({ username: null, usernameBase: null, rewardCount: 2 }),
      ),
    ).toBe("username-claim");
  });

  it("lets the lapse notice beat the rewards popup", () => {
    expect(
      nextBootInterrupt(boot({ lapseNoticeDue: true, rewardCount: 2 })),
    ).toBe("lapse-notice");
  });

  it("shows rewards when it is the only thing pending", () => {
    expect(nextBootInterrupt(boot({ rewardCount: 1 }))).toBe("rewards");
  });

  // The grant that makes someone a day-0 subscriber also mints the signup-bonus
  // rewards, so this exact pair is the ordinary first boot rather than a corner
  // case — and it is the collision the sequencer was built for.
  it("resolves the day-0 buyer's collision to the claim prompt", () => {
    expect(
      nextBootInterrupt(
        boot({
          usernameStatus: "premium",
          username: null,
          usernameBase: null,
          rewardCount: 3,
        }),
      ),
    ).toBe("username-claim");
  });

  // Decay does not promote the next contender past its own gate — it just
  // stops this one, and whatever is genuinely pending takes the boot.
  it("falls through to rewards once the claim prompt is spent", () => {
    expect(
      nextBootInterrupt(
        boot({
          username: null,
          usernameBase: null,
          claimPromptDue: false,
          rewardCount: 2,
        }),
      ),
    ).toBe("rewards");
  });
});

describe("claim prompt decay", () => {
  const now = Date.UTC(2026, 8, 9, 12, 0, 0);
  const store = (shows: number, lastShownAt: number): ClaimPromptStore => ({
    [ME]: { shows, lastShownAt },
  });

  it("fires for an account that has never seen it", () => {
    expect(claimPromptDue({}, now, ME)).toBe(true);
  });

  it("stays quiet inside the interval", () => {
    expect(claimPromptDue(store(1, now - 1000), now, ME)).toBe(false);
  });

  it("fires again once the interval has passed", () => {
    expect(
      claimPromptDue(store(1, now - CLAIM_PROMPT_INTERVAL_MS), now, ME),
    ).toBe(true);
  });

  it("stops for good after the allowance", () => {
    expect(
      claimPromptDue(
        store(CLAIM_PROMPT_MAX_SHOWS, now - CLAIM_PROMPT_INTERVAL_MS * 365),
        now,
        ME,
      ),
    ).toBe(false);
  });

  // A clock correction, or a profile copied from a machine set to the future.
  // Treating a negative elapsed time as "long enough ago" would hand back the
  // entire allowance to a player whose clock is simply wrong.
  it("treats a backwards clock as not yet, rather than long ago", () => {
    expect(claimPromptDue(store(1, now + 86_400_000), now, ME)).toBe(false);
  });

  // The whole allowance, walked end to end: three showings a day apart, then
  // silence forever.
  it("spends exactly the allowance and then stops", () => {
    let current: ClaimPromptStore = {};
    let clock = now;
    let shown = 0;
    for (let boot = 0; boot < 20; boot++) {
      if (claimPromptDue(current, clock, ME)) {
        current = claimPromptShown(current, clock, ME);
        shown++;
      }
      clock += CLAIM_PROMPT_INTERVAL_MS;
    }
    expect(shown).toBe(CLAIM_PROMPT_MAX_SHOWS);
    expect(current[ME]).toEqual({
      shows: CLAIM_PROMPT_MAX_SHOWS,
      lastShownAt:
        now + CLAIM_PROMPT_INTERVAL_MS * (CLAIM_PROMPT_MAX_SHOWS - 1),
    });
  });

  it("does not spend the allowance on one sitting", () => {
    let current: ClaimPromptStore = {};
    let shown = 0;
    // Five launches in an evening.
    for (let boot = 0; boot < 5; boot++) {
      if (claimPromptDue(current, now + boot * 60_000, ME)) {
        current = claimPromptShown(current, now + boot * 60_000, ME);
        shown++;
      }
    }
    expect(shown).toBe(1);
  });
});

describe("claim prompt decay is per account, not per device", () => {
  const now = Date.UTC(2026, 8, 9, 12, 0, 0);
  const OTHER = "someone-else";

  it("gives a different account its own allowance", () => {
    const spent: ClaimPromptStore = {
      [OTHER]: { shows: CLAIM_PROMPT_MAX_SHOWS, lastShownAt: now - 1000 },
    };
    expect(claimPromptDue(spent, now, OTHER)).toBe(false);
    expect(claimPromptDue(spent, now, ME)).toBe(true);
  });

  it("carries every other account's record through untouched", () => {
    const theirs: ClaimPromptStore = {
      [OTHER]: { shows: 2, lastShownAt: now - 1000 },
    };
    expect(claimPromptShown(theirs, now, ME)).toEqual({
      [OTHER]: { shows: 2, lastShownAt: now - 1000 },
      [ME]: { shows: 1, lastShownAt: now },
    });
  });

  // The eviction bug. With a single unkeyed slot each account overwrote the
  // other's record on every boot, so `shows` never passed one and BOTH were
  // prompted forever — the exact opposite of a decay rule.
  it("honours each cap independently when two accounts alternate", () => {
    let current: ClaimPromptStore = {};
    let clock = now;
    const shown: Record<string, number> = { [ME]: 0, [OTHER]: 0 };
    // 40 boots, alternating sign-ins, a day apart so the interval never gates.
    for (let boot = 0; boot < 40; boot++) {
      const who = boot % 2 === 0 ? ME : OTHER;
      if (claimPromptDue(current, clock, who)) {
        current = claimPromptShown(current, clock, who);
        shown[who]++;
      }
      clock += CLAIM_PROMPT_INTERVAL_MS;
    }
    expect(shown[ME]).toBe(CLAIM_PROMPT_MAX_SHOWS);
    expect(shown[OTHER]).toBe(CLAIM_PROMPT_MAX_SHOWS);
    expect(current[ME].shows).toBe(CLAIM_PROMPT_MAX_SHOWS);
    expect(current[OTHER].shows).toBe(CLAIM_PROMPT_MAX_SHOWS);
  });

  // A clock corrected backwards, or a profile copied from a machine set ahead,
  // leaves other accounts stamped in the future. Sorting everything by
  // lastShownAt and keeping the top N would then prune the record just
  // written, so `shows` could never accumulate and the prompt would repeat
  // forever — for the one account actually using the machine.
  it("never prunes the account it just recorded, even against future stamps", () => {
    const now = Date.UTC(2026, 8, 9, 12, 0, 0);
    const future: ClaimPromptStore = {};
    for (let i = 0; i < CLAIM_PROMPT_MAX_ACCOUNTS; i++) {
      future[`ahead-${i}`] = { shows: 1, lastShownAt: now + 86_400_000 * 365 };
    }
    let current = claimPromptShown(future, now, ME);
    expect(Object.keys(current).length).toBe(CLAIM_PROMPT_MAX_ACCOUNTS);
    expect(current[ME]).toEqual({ shows: 1, lastShownAt: now });

    // And the count keeps accumulating across boots rather than resetting.
    current = claimPromptShown(current, now + CLAIM_PROMPT_INTERVAL_MS, ME);
    expect(current[ME].shows).toBe(2);
  });

  // Storage is shared by every account that ever signs in here, so the map is
  // bounded. The account being recorded is never the one dropped.
  it("prunes the least recently prompted account past the cap", () => {
    let current: ClaimPromptStore = {};
    let clock = now;
    for (let i = 0; i < CLAIM_PROMPT_MAX_ACCOUNTS + 3; i++) {
      current = claimPromptShown(current, clock, `account-${i}`);
      clock += 1000;
    }
    const ids = Object.keys(current);
    expect(ids.length).toBe(CLAIM_PROMPT_MAX_ACCOUNTS);
    expect(ids).toContain(`account-${CLAIM_PROMPT_MAX_ACCOUNTS + 2}`);
    expect(ids).not.toContain("account-0");
  });
});

describe("parseClaimPromptStore", () => {
  it("round-trips what claimPromptShown writes", () => {
    const written = claimPromptShown({}, 1_757_000_000_000, ME);
    expect(parseClaimPromptStore(JSON.stringify(written))).toEqual(written);
  });

  // Corrupt storage costs the player at most one extra prompt. Reading it as
  // "already spent" would cost them the only notice they get that they are
  // paying for something they never claimed.
  it("reads anything unusable as never shown", () => {
    for (const raw of [
      null,
      "",
      "not json",
      "null",
      "42",
      '"a string"',
      "[]",
      "{}",
      '{"p1":{"shows":"3","lastShownAt":1}}',
      '{"p1":{"shows":3}}',
      '{"p1":{"shows":3,"lastShownAt":null}}',
      '{"p1":null}',
      '{"":{"shows":3,"lastShownAt":1}}',
      // The pre-map shape, which carried publicId inside the record.
      '{"publicId":"p1","shows":3,"lastShownAt":1}',
    ]) {
      expect(
        claimPromptDue(parseClaimPromptStore(raw), Date.now(), "p1"),
        String(raw),
      ).toBe(true);
    }
  });

  // One bad entry must not discard the good ones alongside it.
  it("keeps the usable entries beside a malformed one", () => {
    const parsed = parseClaimPromptStore(
      '{"good":{"shows":3,"lastShownAt":1},"bad":{"shows":"x"}}',
    );
    expect(parsed).toEqual({ good: { shows: 3, lastShownAt: 1 } });
  });
});

describe("isCleanHomepage", () => {
  // The blocking case. The desktop shell serves the renderer from
  // app://openfront/index.html, so a bare pathname === "/" test is never true
  // there and every interrupt below it is unreachable on Steam — including
  // the TEMPORARY#### prompt and the rewards popup, which have both been dead
  // in the Steam build for exactly this reason.
  it("accepts the desktop shell's index.html", () => {
    expect(isCleanHomepage({ pathname: "/index.html", hash: "" }, true)).toBe(
      true,
    );
  });

  // On the web "/index.html" is a real, reachable URL that is not the
  // homepage, so widening the rule there would put an overlay somewhere it
  // has never appeared.
  it("does not accept index.html on the web", () => {
    expect(isCleanHomepage({ pathname: "/index.html", hash: "" }, false)).toBe(
      false,
    );
  });

  it("accepts the plain homepage either way", () => {
    for (const desktop of [true, false]) {
      expect(isCleanHomepage({ pathname: "/", hash: "" }, desktop)).toBe(true);
    }
  });

  it("refuses any deep link, shell or not", () => {
    for (const desktop of [true, false]) {
      for (const location of [
        { pathname: "/", hash: "#modal=account" },
        { pathname: "/index.html", hash: "#purchase-completed" },
        { pathname: "/w0/game/abc123", hash: "" },
        { pathname: "/join/abc123", hash: "" },
        { pathname: "/streamer-mode", hash: "" },
      ]) {
        expect(
          isCleanHomepage(location, desktop),
          `${location.pathname}${location.hash} desktop=${desktop}`,
        ).toBe(false);
      }
    }
  });
});

describe("runBootInterrupt", () => {
  const now = 1_757_000_000_000;

  function ports(overrides: Partial<BootInterruptPorts> = {}) {
    const calls = {
      confirmed: [] as string[],
      alerted: [] as string[],
      navigated: [] as string[],
      stored: [] as ClaimPromptStore[],
      grantStored: [] as SteamGrantStore[],
      rewardsOpened: 0,
    };
    const base: BootInterruptPorts = {
      // Stands in for a loaded language file: every key resolves to something
      // that is not the key.
      translate: (key) => `t(${key})`,
      confirm: async (body) => {
        calls.confirmed.push(body);
        return true;
      },
      alert: async (body) => {
        calls.alerted.push(body);
      },
      tierName: (tier) => `name(${tier})`,
      navigate: (hash) => calls.navigated.push(hash),
      openRewards: () => calls.rewardsOpened++,
      storeClaimPrompt: (store) => calls.stored.push(store),
      updateSteamGrant: (update) =>
        calls.grantStored.push(update(context.grantStore)),
      markNoticeSeen: () => {},
      markMessageSeen: () => {},
      openSteamSkinDrop: async () => "dismiss",
      equipCosmetic: () => {},
      markPromotionsPromptSeen: () => {},
      setHidePromotions: () => {},
      now: () => now,
      ...overrides,
    };
    return { base, calls };
  }

  const context = {
    claimStore: {},
    grantStore: {},
    publicId: ME,
    steamNotice: null,
    steamSkinDrop: null,
  };

  async function run(
    interrupt: BootInterrupt | null,
    overrides: Partial<BootInterruptPorts> = {},
  ) {
    const { base, calls } = ports(overrides);
    await runBootInterrupt(interrupt, context, base);
    return calls;
  }

  it("sends an accepting player to the username form", async () => {
    for (const interrupt of ["username-temporary", "username-claim"] as const) {
      const calls = await run(interrupt);
      expect(calls.navigated, interrupt).toEqual([USERNAME_FORM_HASH]);
    }
  });

  it("goes nowhere when the player declines", async () => {
    for (const interrupt of ["username-temporary", "username-claim"] as const) {
      const calls = await run(interrupt, { confirm: async () => false });
      expect(calls.navigated, interrupt).toEqual([]);
    }
  });

  // Recorded whichever way they answer: declining is an answer, and re-asking
  // someone who said no is the nagging the decay rule exists to prevent.
  it("records the claim prompt on accept and on decline", async () => {
    for (const answer of [true, false]) {
      const calls = await run("username-claim", {
        confirm: async () => answer,
      });
      expect(calls.stored, String(answer)).toEqual([
        { [ME]: { shows: 1, lastShownAt: now } },
      ]);
    }
  });

  it("records nothing for the other interrupts", async () => {
    for (const interrupt of [
      "username-temporary",
      "lapse-notice",
      "rewards",
      null,
    ] as const) {
      const calls = await run(interrupt);
      expect(calls.stored, String(interrupt)).toEqual([]);
    }
  });

  it("opens the rewards popup, and only for rewards", async () => {
    expect((await run("rewards")).rewardsOpened).toBe(1);
    for (const interrupt of [
      "username-temporary",
      "username-claim",
      "lapse-notice",
      null,
    ] as const) {
      expect((await run(interrupt)).rewardsOpened, String(interrupt)).toBe(0);
    }
  });

  // <username-input> owns that alert and has already shown it. Naming it here
  // is what stops anything else opening on the same boot.
  it("does nothing at all for the lapse notice", async () => {
    const calls = await run("lapse-notice");
    expect(calls).toEqual({
      confirmed: [],
      alerted: [],
      navigated: [],
      stored: [],
      grantStored: [],
      rewardsOpened: 0,
    });
  });

  it("does nothing at all when there is no interrupt", async () => {
    const calls = await run(null);
    expect(calls).toEqual({
      confirmed: [],
      alerted: [],
      navigated: [],
      stored: [],
      grantStored: [],
      rewardsOpened: 0,
    });
  });
});

describe("bootInterruptsAllowed", () => {
  const home = { pathname: "/", hash: "" };
  const idle = { joinInFlight: false, lobbyHandle: null };

  it("allows an idle clean homepage", () => {
    expect(bootInterruptsAllowed(home, false, idle, null)).toBe(true);
    expect(
      bootInterruptsAllowed(
        { pathname: "/index.html", hash: "" },
        true,
        idle,
        null,
      ),
    ).toBe(true);
  });

  // The window `lobbyHandle` does not cover. A public-lobby join awaits
  // userAuth(), whenSeeded(), cosmetics and a Turnstile token before the
  // handle is assigned, and rewrites the URL only once the handshake resolves
  // — so a /users/@me landing in it sees "/", an empty hash and a null handle,
  // and the confirm opens over a game the player has already committed to.
  it("refuses a join that has not reached a handle yet", () => {
    expect(
      bootInterruptsAllowed(
        home,
        false,
        { joinInFlight: true, lobbyHandle: null },
        null,
      ),
    ).toBe(false);
  });

  it("refuses once a lobby handle exists", () => {
    expect(
      bootInterruptsAllowed(
        home,
        false,
        { joinInFlight: false, lobbyHandle: {} },
        null,
      ),
    ).toBe(false);
  });

  it("holds while a desktop update is downloading or staged", () => {
    const update = (status: DesktopUpdateStatus): DesktopUpdateState => ({
      status,
      bytes: 0,
      total: 0,
    });
    for (const status of ["downloading", "staged"] as const) {
      expect(
        bootInterruptsAllowed(home, true, idle, update(status)),
        status,
      ).toBe(false);
    }
    // `blocked` waits on a Steam depot update and can last for days.
    for (const status of [
      "checking",
      "current",
      "blocked",
      "failed",
    ] as const) {
      expect(
        bootInterruptsAllowed(home, true, idle, update(status)),
        status,
      ).toBe(true);
    }
  });

  // Each part is necessary on its own: no single one of the three can carry
  // the gate, which is why they are composed here rather than in Main.
  it("refuses when any one part says no", () => {
    for (const [label, location, desktop, lobby] of [
      ["deep link", { pathname: "/", hash: "#modal=account" }, false, idle],
      ["web index.html", { pathname: "/index.html", hash: "" }, false, idle],
      ["joining", home, false, { joinInFlight: true, lobbyHandle: null }],
      ["in lobby", home, false, { joinInFlight: false, lobbyHandle: {} }],
    ] as const) {
      expect(bootInterruptsAllowed(location, desktop, lobby, null), label).toBe(
        false,
      );
    }
  });
});

// A join can fail before it ever reaches a lobby handle — getTurnstileToken()
// throwing is the live example — and the only thing that runs then is the
// `join-lobby` catch. Nothing else clears the flag, so without this every boot
// interrupt is silenced for the rest of the session.
describe("a join that fails before reaching a handle", () => {
  const home = { pathname: "/", hash: "" };

  it("re-enables the interrupts it suppressed", () => {
    // The join commits and sets the flag.
    let joinInFlight = true;
    expect(
      bootInterruptsAllowed(
        home,
        false,
        { joinInFlight, lobbyHandle: null },
        null,
      ),
    ).toBe(false);

    // It rejects. Same event, so it still owns the flag.
    const joinEvent = 1234;
    if (joinOwnsInFlightFlag(joinEvent, joinEvent)) joinInFlight = false;

    expect(
      bootInterruptsAllowed(
        home,
        false,
        { joinInFlight, lobbyHandle: null },
        null,
      ),
    ).toBe(true);
  });

  // handleJoinLobby awaits userAuth(), cosmetics and a Turnstile token before
  // assigning a handle, so a second join can start while the first is still
  // unwinding. The older join must not re-open the interrupts over it —
  // whichever way it ends.
  it("does not clear the flag a newer join is relying on", () => {
    let joinInFlight = true;
    const supersededJoin = 1234;
    const currentJoin = 5678;
    if (joinOwnsInFlightFlag(currentJoin, supersededJoin)) joinInFlight = false;

    expect(joinInFlight).toBe(true);
    expect(
      bootInterruptsAllowed(
        home,
        false,
        { joinInFlight, lobbyHandle: null },
        null,
      ),
    ).toBe(false);
  });

  // The same hazard on the SUCCESS path, which is the likelier one: click
  // lobby A, then lobby B before A's handshake resolves. A's awaits settle
  // first, A reaches the superseded branch, and B is still awaiting cosmetics
  // and a Turnstile token with no handle yet. If A cleared the flag there, a
  // /users/@me landing in that window would open the confirm over B.
  it("does not clear the flag when a superseded join completes", () => {
    const joinA = 1000;
    const joinB = 2000;

    // A commits and sets the flag.
    let joinInFlight = true;
    let mostRecentJoinEvent = joinA;
    expect(
      bootInterruptsAllowed(
        home,
        false,
        { joinInFlight, lobbyHandle: null },
        null,
      ),
    ).toBe(false);

    // While A is still the current join, A does own the flag.
    expect(joinOwnsInFlightFlag(mostRecentJoinEvent, joinA)).toBe(true);

    // B commits before A's handshake resolves. It sets the flag after A did,
    // so from here the flag is B's.
    mostRecentJoinEvent = joinB;

    // A's awaits settle and it reaches the superseded branch. Not the owner,
    // so it leaves the flag alone — B is still awaiting cosmetics and a
    // Turnstile token with no handle yet.
    if (joinOwnsInFlightFlag(mostRecentJoinEvent, joinA)) joinInFlight = false;
    expect(joinInFlight).toBe(true);
    expect(
      bootInterruptsAllowed(
        home,
        false,
        { joinInFlight, lobbyHandle: null },
        null,
      ),
    ).toBe(false);

    // B then reaches its own handle and clears it.
    if (joinOwnsInFlightFlag(mostRecentJoinEvent, joinB)) joinInFlight = false;
    expect(joinInFlight).toBe(false);
  });
});

describe("claimPromptStringsReady", () => {
  const loaded = (key: string) => `t(${key})`;

  it("is ready when every string resolves", () => {
    expect(claimPromptStringsReady(loaded)).toBe(true);
  });

  // Any one of the three echoing its key is enough: a dialog with a real body
  // and a raw key for a button is no better than one raw all through.
  it("is not ready when any one string still echoes its key", () => {
    for (const key of [
      BOOT_INTERRUPT_KEYS.claimBody,
      BOOT_INTERRUPT_KEYS.claimHeading,
      BOOT_INTERRUPT_KEYS.claimConfirm,
    ]) {
      expect(
        claimPromptStringsReady((k: string) => (k === key ? k : `t(${k})`)),
        key,
      ).toBe(false);
    }
  });

  // The keys the other interrupts use are none of its business.
  it("ignores the strings it does not own", () => {
    expect(
      claimPromptStringsReady((k: string) =>
        k === BOOT_INTERRUPT_KEYS.temporaryBody ? k : `t(${k})`,
      ),
    ).toBe(true);
  });
});

// The gap: bailing inside runBootInterrupt consumed the boot, so an entitled
// non-English player holding unclaimed rewards saw neither the prompt nor the
// rewards popup that main would have opened. Readiness is a precondition on
// the interrupt, so failing it lets the next-ranked one take the boot.
describe("an unready claim prompt yields the boot rather than eating it", () => {
  const unready = (key: string) =>
    (
      [
        BOOT_INTERRUPT_KEYS.claimBody,
        BOOT_INTERRUPT_KEYS.claimHeading,
        BOOT_INTERRUPT_KEYS.claimConfirm,
      ] as string[]
    ).includes(key)
      ? key
      : `t(${key})`;

  const inputs = {
    cleanHomepage: true,
    usernameStatus: "premium",
    username: null,
    usernameBase: null,
    lapseNoticeDue: false,
    grantWelcomeDue: false,
    grantEndedDue: false,
    grantStringsReady: false,
    steamNotice: null,
    steamNoticeStringsReady: false,
    rewardCount: 2,
    claimPromptDue: true,
    claimStringsReady: claimPromptStringsReady(unready),
    reportThanksDue: false,
    reportThanksStringsReady: false,
    steamSkinDropDue: false,
    steamSkinDropStringsReady: true,
    promotionsPromptDue: false,
    promotionsPromptStringsReady: true,
    giftEndingDue: false,
    giftEndingStringsReady: false,
    renewalPushedDue: false,
    renewalPushedStringsReady: false,
  };

  it("does not choose the claim prompt", () => {
    expect(inputs.claimStringsReady).toBe(false);
    expect(nextBootInterrupt(inputs)).toBe("rewards");
  });

  it("opens rewards and writes no claim record", async () => {
    const calls = {
      confirmed: [] as string[],
      navigated: [] as string[],
      stored: [] as ClaimPromptStore[],
      rewardsOpened: 0,
    };
    await runBootInterrupt(
      nextBootInterrupt(inputs),
      {
        claimStore: {},
        grantStore: {},
        publicId: ME,
        steamNotice: null,
        steamSkinDrop: null,
      },
      {
        translate: unready,
        confirm: async (body) => {
          calls.confirmed.push(body);
          return true;
        },
        alert: async () => {},
        tierName: (tier) => tier,
        navigate: (hash) => calls.navigated.push(hash),
        openRewards: () => calls.rewardsOpened++,
        storeClaimPrompt: (store) => calls.stored.push(store),
        updateSteamGrant: () => {},
        markNoticeSeen: () => {},
        markMessageSeen: () => {},
        openSteamSkinDrop: async () => "dismiss",
        equipCosmetic: () => {},
        markPromotionsPromptSeen: () => {},
        setHidePromotions: () => {},
        now: () => 1_757_000_000_000,
      },
    );
    expect(calls.rewardsOpened).toBe(1);
    expect(calls.stored).toEqual([]);
    expect(calls.confirmed).toEqual([]);
    expect(calls.navigated).toEqual([]);
  });

  // With nothing else pending the boot is simply quiet, and the allowance is
  // still intact for the next launch.
  it("stays quiet, and unspent, when rewards are not waiting either", async () => {
    const alone = { ...inputs, rewardCount: 0 };
    expect(nextBootInterrupt(alone)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The Steam grant notices
// ---------------------------------------------------------------------------

describe("the Steam grant notices in the ordering", () => {
  // The buyer has not been told the month is a one-off, and every later
  // prompt reads as a subscription they never agreed to. The welcome goes
  // ahead of the claim prompt aimed at the same day-0 buyer.
  it("welcomes a new grant holder before asking them to claim a name", () => {
    expect(
      nextBootInterrupt(
        boot({
          grantWelcomeDue: true,
          username: null,
          usernameBase: null,
          rewardCount: 3,
        }),
      ),
    ).toBe("grant-welcome");
  });

  it("still puts the TEMPORARY#### rename ahead of the welcome", () => {
    expect(
      nextBootInterrupt(
        boot({
          grantWelcomeDue: true,
          username: "TEMPORARY1234",
          usernameBase: "TEMPORARY1234",
        }),
      ),
    ).toBe("username-temporary");
  });

  // The lapse notice has already spoken by the time the ordering is asked, and
  // for a former grant holder it carries the sign-off itself.
  it("lets a lapse notice that spoke stand in for the sign-off", () => {
    expect(
      nextBootInterrupt(boot({ grantEndedDue: true, lapseNoticeDue: true })),
    ).toBe("lapse-notice");
  });

  it("signs off an ended grant ahead of the rewards popup", () => {
    expect(
      nextBootInterrupt(boot({ grantEndedDue: true, rewardCount: 2 })),
    ).toBe("grant-ended");
  });

  // Same rule as the claim prompt: a key echoed back must not spend the only
  // explanation the buyer gets, and must not cost the boot either.
  it("falls through when the grant strings have not landed", () => {
    expect(
      nextBootInterrupt(
        boot({
          grantWelcomeDue: true,
          grantStringsReady: false,
          rewardCount: 1,
        }),
      ),
    ).toBe("rewards");
    expect(
      nextBootInterrupt(
        boot({ grantEndedDue: true, grantStringsReady: false, rewardCount: 1 }),
      ),
    ).toBe("rewards");
  });
});

describe("running the Steam grant notices", () => {
  const now = 1_757_000_000_000;
  const record = {
    periodEnd: "2026-10-15T00:00:00.000Z",
    tier: "warlord",
    steam: true,
    welcomed: false,
    endedShown: false,
    endingShown: false,
    besidePaid: false,
    seenAt: now,
  };
  const grantStore = { [ME]: record };

  function ports() {
    const calls = {
      alerted: [] as { body: string; heading: string }[],
      grantStored: [] as SteamGrantStore[],
      params: [] as (Record<string, string | number> | undefined)[],
      rewardsOpened: 0,
    };
    const base: BootInterruptPorts = {
      translate: (key, params) => {
        calls.params.push(params);
        return `t(${key})`;
      },
      confirm: async () => true,
      alert: async (body, heading) => {
        calls.alerted.push({ body, heading });
      },
      tierName: (tier) => `name(${tier})`,
      navigate: () => {},
      openRewards: () => calls.rewardsOpened++,
      storeClaimPrompt: () => {},
      updateSteamGrant: (update) => calls.grantStored.push(update(grantStore)),
      markNoticeSeen: () => {},
      markMessageSeen: () => {},
      openSteamSkinDrop: async () => "dismiss",
      equipCosmetic: () => {},
      markPromotionsPromptSeen: () => {},
      setHidePromotions: () => {},
      now: () => now,
    };
    return { base, calls };
  }

  it("welcomes with the tier's display name and the end date", async () => {
    const { base, calls } = ports();
    await runBootInterrupt(
      "grant-welcome",
      {
        claimStore: {},
        grantStore,
        publicId: ME,
        steamNotice: null,
        steamSkinDrop: null,
      },
      base,
    );
    expect(calls.alerted).toEqual([
      {
        body: `t(${BOOT_INTERRUPT_KEYS.grantWelcomeBody})`,
        heading: `t(${BOOT_INTERRUPT_KEYS.grantWelcomeHeading})`,
      },
    ]);
    const bodyParams = calls.params[0];
    expect(bodyParams?.tier).toBe("name(warlord)");
    expect(bodyParams?.date).toBe(
      new Date(record.periodEnd).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      }),
    );
  });

  it("records the welcome once dismissed", async () => {
    const { base, calls } = ports();
    await runBootInterrupt(
      "grant-welcome",
      {
        claimStore: {},
        grantStore,
        publicId: ME,
        steamNotice: null,
        steamSkinDrop: null,
      },
      base,
    );
    expect(calls.grantStored).toEqual([
      { [ME]: { ...record, welcomed: true } },
    ]);
  });

  it("signs off naming the tier, and records that too", async () => {
    const { base, calls } = ports();
    await runBootInterrupt(
      "grant-ended",
      {
        claimStore: {},
        grantStore,
        publicId: ME,
        steamNotice: null,
        steamSkinDrop: null,
      },
      base,
    );
    expect(calls.alerted).toEqual([
      {
        body: `t(${BOOT_INTERRUPT_KEYS.grantEndedBody})`,
        heading: `t(${BOOT_INTERRUPT_KEYS.grantEndedHeading})`,
      },
    ]);
    expect(calls.params[0]?.tier).toBe("name(warlord)");
    expect(calls.grantStored).toEqual([
      { [ME]: { ...record, endedShown: true } },
    ]);
  });

  it("does nothing without a record to speak from", async () => {
    const { base, calls } = ports();
    for (const interrupt of ["grant-welcome", "grant-ended"] as const) {
      await runBootInterrupt(
        interrupt,
        {
          claimStore: {},
          grantStore: {},
          publicId: ME,
          steamNotice: null,
          steamSkinDrop: null,
        },
        base,
      );
    }
    expect(calls.alerted).toEqual([]);
    expect(calls.grantStored).toEqual([]);
  });

  it("opens no rewards and touches no claim record", async () => {
    const { base, calls } = ports();
    const claimStored: ClaimPromptStore[] = [];
    base.storeClaimPrompt = (store) => claimStored.push(store);
    for (const interrupt of ["grant-welcome", "grant-ended"] as const) {
      await runBootInterrupt(
        interrupt,
        {
          claimStore: {},
          grantStore,
          publicId: ME,
          steamNotice: null,
          steamSkinDrop: null,
        },
        base,
      );
    }
    expect(calls.rewardsOpened).toBe(0);
    expect(claimStored).toEqual([]);
  });
});

// The grant bodies are ICU messages with {tier} and {date}; probing them
// without values made translateText log a format error on every boot.
describe("steamGrantStringsReady", () => {
  it("probes with the params the bodies take", () => {
    const probed: Record<string, string>[] = [];
    const ready = steamGrantStringsReady((key, params) => {
      probed.push(params);
      return `translated ${key}`;
    });
    expect(ready).toBe(true);
    for (const params of probed) {
      expect(params).toEqual({ tier: "", date: "", paidTier: "", amount: "" });
    }
  });

  it("is not ready while a key echoes back", () => {
    expect(steamGrantStringsReady((key) => key)).toBe(false);
  });
});

// An update Reload, a crash or a quit can tear the page down under an open
// dialog. The grant notices are owed once, so recording one on opening would
// lose it for good.
describe("an interrupt the player never answered", () => {
  const now = 1_757_000_000_000;
  const grantRecord = {
    periodEnd: "2026-10-15T00:00:00.000Z",
    tier: "warlord",
    steam: true,
    welcomed: false,
    endedShown: false,
    endingShown: false,
    besidePaid: false,
    seenAt: now,
  };
  const context = {
    claimStore: {},
    grantStore: { [ME]: grantRecord },
    publicId: ME,
    steamNotice: null,
    steamSkinDrop: null,
  };

  function deferred() {
    let settle!: () => void;
    const promise = new Promise<void>((resolve) => (settle = resolve));
    return { promise, settle };
  }

  function ports() {
    const open = deferred();
    const calls = {
      opened: 0,
      claimStored: [] as ClaimPromptStore[],
      grantStored: [] as SteamGrantStore[],
      navigated: [] as string[],
    };
    const base: BootInterruptPorts = {
      translate: (key) => `t(${key})`,
      confirm: async () => {
        calls.opened++;
        await open.promise;
        return true;
      },
      alert: async () => {
        calls.opened++;
        await open.promise;
      },
      tierName: (tier) => tier,
      navigate: (hash) => calls.navigated.push(hash),
      openRewards: () => {},
      storeClaimPrompt: (store) => calls.claimStored.push(store),
      updateSteamGrant: (update) =>
        calls.grantStored.push(update(context.grantStore)),
      markNoticeSeen: () => {},
      markMessageSeen: () => {},
      openSteamSkinDrop: async () => "dismiss",
      equipCosmetic: () => {},
      markPromotionsPromptSeen: () => {},
      setHidePromotions: () => {},
      now: () => now,
    };
    return { base, calls, settle: open.settle };
  }

  it("records nothing while the dialog is still open", async () => {
    for (const interrupt of [
      "username-claim",
      "grant-welcome",
      "grant-ended",
    ] as const) {
      const { base, calls, settle } = ports();
      const running = runBootInterrupt(interrupt, context, base);
      await Promise.resolve();
      expect(calls.opened, interrupt).toBe(1);
      expect(calls.claimStored, interrupt).toEqual([]);
      expect(calls.grantStored, interrupt).toEqual([]);
      settle();
      await running;
      expect(
        calls.claimStored.length + calls.grantStored.length,
        interrupt,
      ).toBe(1);
    }
  });

  it("leaves the promotions prompt unseen while its dialog is open", async () => {
    const { base, calls, settle } = ports();
    const marked: string[] = [];
    base.markPromotionsPromptSeen = () => marked.push("seen");
    base.setHidePromotions = (hide) => marked.push(`hide ${hide}`);
    const running = runBootInterrupt("promotions-prompt", context, base);
    await Promise.resolve();
    expect(calls.opened).toBe(1);
    expect(marked).toEqual([]);
    settle();
    await running;
    expect(marked).toEqual(["seen", "hide true"]);
  });

  // The lapse notice marks the sign-off shown from inside a re-run's dispatch,
  // and a new grant period resets the record. Neither may be undone by a
  // write that lands after the dialog.
  it("applies its record to the store as it is when the dialog closes", async () => {
    const { base, settle } = ports();
    let stored: SteamGrantStore = { [ME]: grantRecord };
    base.updateSteamGrant = (update) => {
      stored = update(stored);
    };
    const running = runBootInterrupt("grant-welcome", context, base);
    stored = { [ME]: { ...grantRecord, endedShown: true } };
    settle();
    await running;
    expect(stored).toEqual({
      [ME]: { ...grantRecord, welcomed: true, endedShown: true },
    });
  });

  it("leaves a grant that replaced the one shown still unanswered", async () => {
    for (const interrupt of ["grant-welcome", "grant-ended"] as const) {
      const { base, settle } = ports();
      const replacement = {
        ...grantRecord,
        periodEnd: "2026-11-15T00:00:00.000Z",
      };
      let stored: SteamGrantStore = { [ME]: grantRecord };
      base.updateSteamGrant = (update) => {
        stored = update(stored);
      };
      const running = runBootInterrupt(interrupt, context, base);
      stored = { [ME]: replacement };
      settle();
      await running;
      expect(stored, interrupt).toEqual({ [ME]: replacement });
    }
  });

  it("does not stack a second copy when onUserMe re-runs", async () => {
    const { base, calls, settle } = ports();
    const first = runBootInterrupt("username-claim", context, base);
    await runBootInterrupt("username-claim", context, base);
    expect(calls.opened).toBe(1);
    settle();
    await first;
    expect(calls.claimStored).toHaveLength(1);
    expect(calls.navigated).toEqual([USERNAME_FORM_HASH]);
  });

  it("blocks nothing for an interrupt that opens no dialog", async () => {
    const { base, calls, settle } = ports();
    const nothing = runBootInterrupt(null, context, base);
    const claim = runBootInterrupt("username-claim", context, base);
    expect(calls.opened).toBe(1);
    settle();
    await Promise.all([nothing, claim]);
  });

  it("runs again once the open dialog has settled", async () => {
    const { base, calls, settle } = ports();
    settle();
    await runBootInterrupt("username-claim", context, base);
    await runBootInterrupt("username-claim", context, base);
    expect(calls.opened).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// The report thank-you
// ---------------------------------------------------------------------------

describe("the report thank-you in the ordering", () => {
  it("shows when one is pending and nothing else is", () => {
    expect(nextBootInterrupt(boot({ reportThanksDue: true }))).toBe(
      "report-thanks",
    );
  });

  // Lowest priority: it is a thank-you, and it keeps until the next login.
  it("yields to every other interrupt", () => {
    expect(
      nextBootInterrupt(boot({ reportThanksDue: true, rewardCount: 1 })),
    ).toBe("rewards");
    expect(
      nextBootInterrupt(boot({ reportThanksDue: true, lapseNoticeDue: true })),
    ).toBe("lapse-notice");
  });

  it("never interrupts a deep link", () => {
    expect(
      nextBootInterrupt(boot({ reportThanksDue: true, cleanHomepage: false })),
    ).toBeNull();
  });

  // It is shown once and then marked seen on the server, so an echoed key
  // would spend it on a string nobody can read.
  it("waits for its strings", () => {
    expect(
      nextBootInterrupt(
        boot({ reportThanksDue: true, reportThanksStringsReady: false }),
      ),
    ).toBeNull();
    expect(reportThanksStringsReady((key) => key)).toBe(false);
    expect(reportThanksStringsReady((key) => `t(${key})`)).toBe(true);
  });
});

describe("running the report thank-you", () => {
  beforeEach(() => resetReportThanksForTest());

  // /users/@me is re-read within a launch (session recovery, a portal sign-in)
  // and the seen POST is fire and forget, so a re-read can still carry the
  // message the player just closed. One showing per launch.
  it("is due once per launch, however often /users/@me is re-read", async () => {
    expect(reportThanksDueThisLaunch(["report_thanks"], ME)).toBe(true);
    await runBootInterrupt(
      "report-thanks",
      {
        claimStore: {},
        grantStore: {},
        publicId: ME,
        steamNotice: null,
        steamSkinDrop: null,
      },
      {
        translate: (key) => `t(${key})`,
        confirm: async () => true,
        alert: async () => {},
        tierName: (tier) => tier,
        navigate: () => {},
        openRewards: () => {},
        storeClaimPrompt: () => {},
        updateSteamGrant: () => {},
        markNoticeSeen: () => {},
        markMessageSeen: () => {},
        openSteamSkinDrop: async () => "dismiss",
        equipCosmetic: () => {},
        markPromotionsPromptSeen: () => {},
        setHidePromotions: () => {},
        now: () => 1_757_000_000_000,
      },
    );
    expect(reportThanksDueThisLaunch(["report_thanks"], ME)).toBe(false);
    // A portal sign-in to another account, without a reload, still owes it.
    expect(reportThanksDueThisLaunch(["report_thanks"], "other-account")).toBe(
      true,
    );
  });

  it("is not due without a pending report_thanks", () => {
    expect(reportThanksDueThisLaunch([], ME)).toBe(false);
    expect(reportThanksDueThisLaunch(["something_else"], ME)).toBe(false);
  });

  it("shows the thank-you, then marks it seen", async () => {
    const events: string[] = [];
    await runBootInterrupt(
      "report-thanks",
      {
        claimStore: {},
        grantStore: {},
        publicId: ME,
        steamNotice: null,
        steamSkinDrop: null,
      },
      {
        translate: (key) => `t(${key})`,
        confirm: async () => true,
        alert: async (body, heading) => {
          events.push(`alert ${heading}: ${body}`);
        },
        tierName: (tier) => tier,
        navigate: () => {},
        openRewards: () => {},
        storeClaimPrompt: () => {},
        updateSteamGrant: () => {},
        markNoticeSeen: () => {},
        markMessageSeen: (kind) => events.push(`seen ${kind}`),
        openSteamSkinDrop: async () => "dismiss",
        equipCosmetic: () => {},
        markPromotionsPromptSeen: () => {},
        setHidePromotions: () => {},
        now: () => 1_757_000_000_000,
      },
    );
    expect(events).toEqual([
      `alert t(${BOOT_INTERRUPT_KEYS.reportThanksHeading}): t(${BOOT_INTERRUPT_KEYS.reportThanksBody})`,
      "seen report_thanks",
    ]);
  });
});

// ---------------------------------------------------------------------------
// steam-skin-drop
// ---------------------------------------------------------------------------

describe("steam-skin-drop", () => {
  const resolved: ResolvedCosmetic = {
    type: "skin",
    cosmetic: null,
    colorPalette: null,
    relationship: "blocked",
    key: "skin:mountain",
  };
  const NOTICE = "steam_skin:mountain";
  const dropContext = {
    claimStore: {},
    grantStore: {},
    publicId: ME,
    steamNotice: null,
    steamSkinDrop: { notice: NOTICE, resolved },
  };

  function dropPorts(answer: Promise<SteamSkinDropAnswer>) {
    const events: string[] = [];
    const base: BootInterruptPorts = {
      translate: (key) => `t(${key})`,
      confirm: async () => true,
      alert: async () => {},
      tierName: (tier) => tier,
      navigate: (hash) => events.push(`navigate ${hash}`),
      openRewards: () => {},
      storeClaimPrompt: () => {},
      updateSteamGrant: () => {},
      markNoticeSeen: (notice) => events.push(`seen ${notice}`),
      markMessageSeen: () => {},
      openSteamSkinDrop: (r) => {
        events.push(`open ${r.key}`);
        return answer;
      },
      equipCosmetic: (r) => events.push(`equip ${r.key}`),
      markPromotionsPromptSeen: () => {},
      setHidePromotions: () => {},
      now: () => 0,
    };
    return { base, events };
  }

  beforeEach(resetSteamSkinDropForTest);

  it("ranks below grant-ended and above rewards", () => {
    const due = { steamSkinDropDue: true, rewardCount: 2 };
    expect(nextBootInterrupt(boot(due))).toBe("steam-skin-drop");
    expect(nextBootInterrupt(boot({ ...due, grantEndedDue: true }))).toBe(
      "grant-ended",
    );
    expect(nextBootInterrupt(boot({ ...due, lapseNoticeDue: true }))).toBe(
      "lapse-notice",
    );
  });

  it("ranks above the promotions prompt, which keeps for the next launch", () => {
    const due = { steamSkinDropDue: true, promotionsPromptDue: true };
    expect(nextBootInterrupt(boot(due))).toBe("steam-skin-drop");
    expect(nextBootInterrupt(boot({ ...due, steamSkinDropDue: false }))).toBe(
      "promotions-prompt",
    );
  });

  it("is not chosen when strings are not ready, and rewards takes the boot", () => {
    expect(
      nextBootInterrupt(
        boot({
          steamSkinDropDue: true,
          steamSkinDropStringsReady: false,
          rewardCount: 1,
        }),
      ),
    ).toBe("rewards");
  });

  it("is not chosen on an unclean homepage", () => {
    expect(
      nextBootInterrupt(boot({ cleanHomepage: false, steamSkinDropDue: true })),
    ).toBeNull();
  });

  it("claim marks the notice seen and navigates to modal=inventory", async () => {
    const { base, events } = dropPorts(Promise.resolve("claim"));
    await runBootInterrupt("steam-skin-drop", dropContext, base);
    expect(events).toEqual([
      "open skin:mountain",
      `seen ${NOTICE}`,
      "navigate modal=inventory",
    ]);
  });

  it("equip marks seen and equips, with no navigation", async () => {
    const { base, events } = dropPorts(Promise.resolve("equip"));
    await runBootInterrupt("steam-skin-drop", dropContext, base);
    expect(events).toEqual([
      "open skin:mountain",
      `seen ${NOTICE}`,
      "equip skin:mountain",
    ]);
  });

  it("dismiss marks seen only", async () => {
    const { base, events } = dropPorts(Promise.resolve("dismiss"));
    await runBootInterrupt("steam-skin-drop", dropContext, base);
    expect(events).toEqual(["open skin:mountain", `seen ${NOTICE}`]);
  });

  it("abandoned marks nothing seen, and does not navigate or equip", async () => {
    const { base, events } = dropPorts(Promise.resolve("abandoned"));
    await runBootInterrupt("steam-skin-drop", dropContext, base);
    expect(events).toEqual(["open skin:mountain"]);
  });

  it("nothing is marked seen until the popup answers", async () => {
    let answer!: (a: SteamSkinDropAnswer) => void;
    const { base, events } = dropPorts(
      new Promise<SteamSkinDropAnswer>((resolve) => (answer = resolve)),
    );
    const running = runBootInterrupt("steam-skin-drop", dropContext, base);
    await Promise.resolve();
    expect(events).toEqual(["open skin:mountain"]);
    expect(steamSkinDropDueThisLaunch(ME, NOTICE)).toBe(false);
    answer("dismiss");
    await running;
    expect(events).toEqual(["open skin:mountain", `seen ${NOTICE}`]);
  });

  it("a re-run while the popup is open does not open a second one", async () => {
    let answer!: (a: SteamSkinDropAnswer) => void;
    const { base, events } = dropPorts(
      new Promise<SteamSkinDropAnswer>((resolve) => (answer = resolve)),
    );
    const first = runBootInterrupt("steam-skin-drop", dropContext, base);
    await runBootInterrupt("steam-skin-drop", dropContext, base);
    expect(events).toEqual(["open skin:mountain"]);
    answer("claim");
    await first;
    expect(events.filter((e) => e.startsWith("open"))).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// A paid subscription and a grant at once
// ---------------------------------------------------------------------------

function quietPorts(overrides: Partial<BootInterruptPorts> = {}) {
  const calls = {
    alerted: [] as { body: string; heading: string }[],
    params: [] as (Record<string, string | number> | undefined)[],
    seen: [] as string[],
    grantStored: [] as SteamGrantStore[],
  };
  const ports: BootInterruptPorts = {
    translate: (key, params) => {
      calls.params.push(params);
      return `t(${key})`;
    },
    confirm: async () => true,
    alert: async (body, heading) => {
      calls.alerted.push({ body, heading });
    },
    tierName: (tier) => `name(${tier})`,
    navigate: () => {},
    openRewards: () => {},
    storeClaimPrompt: () => {},
    updateSteamGrant: () => {},
    markNoticeSeen: () => {},
    markMessageSeen: (kind) => calls.seen.push(kind),
    openSteamSkinDrop: async () => "abandoned",
    equipCosmetic: () => {},
    markPromotionsPromptSeen: () => {},
    setHidePromotions: () => {},
    now: () => 1_757_000_000_000,
    ...overrides,
  };
  return { ports, calls };
}

const fmt = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });

describe("the payer's notices in the ordering", () => {
  it("ranks the renewal notice after the grant welcome and before the claim prompt", () => {
    expect(
      nextBootInterrupt(
        boot({ renewalPushedDue: true, username: null, usernameBase: null }),
      ),
    ).toBe("renewal-pushed");
    expect(
      nextBootInterrupt(
        boot({ renewalPushedDue: true, grantWelcomeDue: true }),
      ),
    ).toBe("grant-welcome");
  });

  it("ranks the ending-soon notice ahead of rewards", () => {
    expect(
      nextBootInterrupt(boot({ giftEndingDue: true, rewardCount: 2 })),
    ).toBe("gift-ending");
    expect(
      nextBootInterrupt(boot({ giftEndingDue: true, lapseNoticeDue: true })),
    ).toBe("lapse-notice");
  });

  it("waits for their strings", () => {
    expect(
      nextBootInterrupt(
        boot({ renewalPushedDue: true, renewalPushedStringsReady: false }),
      ),
    ).toBeNull();
    expect(
      nextBootInterrupt(
        boot({ giftEndingDue: true, giftEndingStringsReady: false }),
      ),
    ).toBeNull();
    expect(renewalPushedStringsReady((key) => key)).toBe(false);
    expect(giftEndingStringsReady((key) => key)).toBe(false);
  });

  it("are ready once every string resolves", () => {
    const translated = (key: string) => `text:${key}`;
    expect(renewalPushedStringsReady(translated)).toBe(true);
    expect(giftEndingStringsReady(translated)).toBe(true);
  });
});

describe("the welcome for a grant beside a paid subscription", () => {
  const record = {
    periodEnd: "2026-12-23T00:00:00.000Z",
    tier: "sovereign",
    steam: true,
    welcomed: false,
    endedShown: false,
    endingShown: false,
    besidePaid: false,
    seenAt: 0,
  };
  const paid = {
    tier: "steam_plus",
    nextPayment: new Date("2026-11-23T00:00:00.000Z"),
    renews: true,
  };
  const context = (p: typeof paid) => ({
    claimStore: {},
    grantStore: { [ME]: record },
    publicId: ME,
    steamNotice: null,
    paid: p,
  });

  it("does not tell a payer that nothing is billed", async () => {
    const { ports, calls } = quietPorts({ dailyPlutonium: () => 25 });
    await runBootInterrupt("grant-welcome", context(paid), ports);
    expect(calls.alerted[0].body).toBe(
      `t(${BOOT_INTERRUPT_KEYS.grantStackedBody}) t(${BOOT_INTERRUPT_KEYS.grantStackedRenews})`,
    );
    expect(calls.params[0]).toEqual({
      tier: "name(sovereign)",
      date: fmt(record.periodEnd),
      paidTier: "name(steam_plus)",
      amount: 25,
    });
    expect(calls.params[1]).toEqual({
      paidTier: "name(steam_plus)",
      date: fmt("2026-11-23T00:00:00.000Z"),
    });
  });

  it("marks the standalone Steam Plus welcome seen", async () => {
    const notices: string[] = [];
    const { ports } = quietPorts({
      dailyPlutonium: () => 25,
      markNoticeSeen: (n) => notices.push(n),
    });
    await runBootInterrupt("grant-welcome", context(paid), ports);
    expect(notices).toEqual([STEAM_PLUS_WELCOME_NOTICE]);
  });

  it("drops the plutonium clause when the catalog has no amount", async () => {
    const { ports, calls } = quietPorts({ dailyPlutonium: () => null });
    await runBootInterrupt("grant-welcome", context(paid), ports);
    expect(calls.alerted[0].body).toContain(
      `t(${BOOT_INTERRUPT_KEYS.grantStackedBodyNoAmount})`,
    );
  });

  it("does not say it renews once it is set to cancel", async () => {
    const { ports, calls } = quietPorts({ dailyPlutonium: () => 25 });
    await runBootInterrupt(
      "grant-welcome",
      context({ ...paid, renews: false }),
      ports,
    );
    expect(calls.alerted[0].body).toBe(
      `t(${BOOT_INTERRUPT_KEYS.grantStackedBody})`,
    );
  });
});

describe("the ending-soon notice", () => {
  const record = {
    periodEnd: "2026-12-23T00:00:00.000Z",
    tier: "sovereign",
    steam: true,
    welcomed: true,
    endedShown: false,
    endingShown: false,
    besidePaid: false,
    seenAt: 0,
  };

  async function run(
    steam: boolean,
    paid: { tier: string; nextPayment: Date | null; renews: boolean } | null,
  ) {
    const grantStore = { [ME]: { ...record, steam } };
    const stored: SteamGrantStore[] = [];
    const { ports, calls } = quietPorts({
      updateSteamGrant: (update) => stored.push(update(grantStore)),
    });
    let key = "";
    const translate = ports.translate;
    ports.translate = (k, params) => {
      if (k !== BOOT_INTERRUPT_KEYS.giftEndingHeading) key = k;
      return translate(k, params);
    };
    await runBootInterrupt(
      "gift-ending",
      { claimStore: {}, grantStore, publicId: ME, steamNotice: null, paid },
      ports,
    );
    return { key, stored, calls };
  }

  const paid = { tier: "steam_plus", nextPayment: null, renews: true };

  it("names the paid tier they go back to", async () => {
    const { key, calls } = await run(true, paid);
    expect(key).toBe(BOOT_INTERRUPT_KEYS.giftEndingSteamPaid);
    expect(calls.params[0]).toEqual({
      tier: "name(sovereign)",
      date: fmt(record.periodEnd),
      paidTier: "name(steam_plus)",
    });
  });

  it("asks a player with nothing else to subscribe", async () => {
    expect((await run(true, null)).key).toBe(
      BOOT_INTERRUPT_KEYS.giftEndingSteamUnpaid,
    );
  });

  it("does not call an admin comp a month", async () => {
    expect((await run(false, paid)).key).toBe(
      BOOT_INTERRUPT_KEYS.giftEndingOtherPaid,
    );
    expect((await run(false, null)).key).toBe(
      BOOT_INTERRUPT_KEYS.giftEndingOtherUnpaid,
    );
  });

  it("records itself shown", async () => {
    const { stored } = await run(true, null);
    expect(stored[0][ME].endingShown).toBe(true);
  });

  it("does not promise a paid tier that ends before the gift", async () => {
    const ending = (date: string) => ({
      tier: "steam_plus",
      nextPayment: new Date(date),
      renews: false,
    });
    expect((await run(true, ending("2026-12-01T00:00:00.000Z"))).key).toBe(
      BOOT_INTERRUPT_KEYS.giftEndingSteamUnpaid,
    );
    expect((await run(true, ending("2027-01-10T00:00:00.000Z"))).key).toBe(
      BOOT_INTERRUPT_KEYS.giftEndingSteamPaid,
    );
  });
});

describe("the renewal notice", () => {
  beforeEach(() => resetRenewalPushedForTest());

  function userMe(
    renewalPushedBy: string | null,
    pendingMessages = ["renewal_pushed"],
    cancelAtPeriodEnd = false,
  ): UserMeResponse {
    const row = {
      tier: "steam_plus",
      status: "active",
      cancelAtPeriodEnd,
      currentPeriodEnd: new Date("2026-12-23T00:00:00.000Z"),
      provider: "steam",
      renewalPushedBy,
    };
    return {
      pendingMessages,
      player: { publicId: ME, subscription: row, subscriptions: [row] },
    } as unknown as UserMeResponse;
  }

  it("is due only with the message and a pushed paid row", () => {
    expect(renewalPushedDueThisLaunch(userMe("dlc"))).toBe(true);
    expect(renewalPushedDueThisLaunch(userMe("dlc", []))).toBe(false);
    expect(renewalPushedDueThisLaunch(userMe(null))).toBe(false);
    expect(renewalPushedDueThisLaunch(userMe("something_new"))).toBe(false);
  });

  for (const [by, key] of [
    ["dlc", BOOT_INTERRUPT_KEYS.renewalPushedDlc],
    ["base", BOOT_INTERRUPT_KEYS.renewalPushedBase],
    ["gift", BOOT_INTERRUPT_KEYS.renewalPushedGift],
  ] as const) {
    it(`says why the payment moved (${by}), then marks it seen`, async () => {
      const { ports, calls } = quietPorts();
      await runBootInterrupt(
        "renewal-pushed",
        {
          claimStore: {},
          grantStore: {},
          publicId: ME,
          steamNotice: null,
          renewalPushed: renewalPushedOf(userMe(by)),
        },
        ports,
      );
      expect(calls.alerted).toEqual([
        {
          body: `t(${key}) t(${BOOT_INTERRUPT_KEYS.renewalPushedNextPayment})`,
          heading: `t(${BOOT_INTERRUPT_KEYS.renewalPushedHeading})`,
        },
      ]);
      expect(calls.params[0]).toEqual({
        tier: "name(steam_plus)",
        date: fmt("2026-12-23T00:00:00.000Z"),
      });
      expect(calls.seen).toEqual(["renewal_pushed"]);
      expect(renewalPushedDueThisLaunch(userMe(by))).toBe(false);
    });
  }

  it("calls the date an end, not a payment, once it is set to cancel", async () => {
    const { ports, calls } = quietPorts();
    await runBootInterrupt(
      "renewal-pushed",
      {
        claimStore: {},
        grantStore: {},
        publicId: ME,
        steamNotice: null,
        renewalPushed: renewalPushedOf(userMe("gift", undefined, true)),
      },
      ports,
    );
    expect(calls.alerted[0].body).toBe(
      `t(${BOOT_INTERRUPT_KEYS.renewalPushedGift}) t(${BOOT_INTERRUPT_KEYS.renewalPushedRunsUntil})`,
    );
  });
});

// ---------------------------------------------------------------------------
// "Hide OpenFront promotions?" — the one-time Steam prompt
// ---------------------------------------------------------------------------

describe("promotions prompt", () => {
  const steamBoot = (overrides: Partial<BootInterruptInputs> = {}) =>
    boot({
      // Nothing else wants this boot.
      claimPromptDue: false,
      promotionsPromptDue: true,
      ...overrides,
    });

  it("takes a boot nothing else wants", () => {
    expect(nextBootInterrupt(steamBoot())).toBe("promotions-prompt");
  });

  it("goes ahead of rewards, which would otherwise starve it", () => {
    expect(nextBootInterrupt(steamBoot({ rewardCount: 2 }))).toBe(
      "promotions-prompt",
    );
  });

  it("yields to anything with more riding on it", () => {
    expect(nextBootInterrupt(steamBoot({ lapseNoticeDue: true }))).toBe(
      "lapse-notice",
    );
    expect(
      nextBootInterrupt(
        steamBoot({ grantEndedDue: true, grantStringsReady: true }),
      ),
    ).toBe("grant-ended");
  });

  it("never over a deep link, and never without its strings", () => {
    expect(nextBootInterrupt(steamBoot({ cleanHomepage: false }))).toBeNull();
    expect(
      nextBootInterrupt(
        steamBoot({ promotionsPromptStringsReady: false, rewardCount: 1 }),
      ),
    ).toBe("rewards");
  });

  function promoPorts(answer: boolean) {
    const events: string[] = [];
    const { ports } = quietPorts({
      confirm: async (body, heading, confirmText, cancelText) => {
        events.push(`confirm ${body}|${heading}|${confirmText}|${cancelText}`);
        return answer;
      },
      markPromotionsPromptSeen: () => events.push("seen"),
      setHidePromotions: (hide) => events.push(`hide ${hide}`),
    });
    return { ports, events };
  }
  const context = {
    claimStore: {},
    grantStore: {},
    publicId: "me",
    steamNotice: null,
    renewalPushed: null,
  };

  it("asks, records itself once answered, then hides on yes", async () => {
    const { ports, events } = promoPorts(true);
    await runBootInterrupt("promotions-prompt", context, ports);
    expect(events).toEqual([
      "confirm t(promotions_prompt.body)|t(promotions_prompt.heading)|" +
        "t(promotions_prompt.hide)|t(promotions_prompt.keep)",
      "seen",
      "hide true",
    ]);
  });

  it("waits for the next launch once another interrupt had this one", async () => {
    resetPromotionsPromptForTest();
    expect(promotionsPromptDueThisLaunch(true)).toBe(true);
    // Its own showing doesn't count against it.
    await runBootInterrupt(
      "promotions-prompt",
      context,
      promoPorts(false).ports,
    );
    expect(promotionsPromptDueThisLaunch(true)).toBe(true);
    // Another dialog does: a later /users/@me re-read must not offer it.
    await runBootInterrupt("rewards", context, quietPorts().ports);
    expect(promotionsPromptDueThisLaunch(true)).toBe(false);
    expect(promotionsPromptDueThisLaunch(false)).toBe(false);
    resetPromotionsPromptForTest();
  });

  it("a no is still an answer: recorded, nothing changed", async () => {
    const { ports, events } = promoPorts(false);
    await runBootInterrupt("promotions-prompt", context, ports);
    expect(events).toEqual([expect.stringMatching(/^confirm /), "seen"]);
  });
});
