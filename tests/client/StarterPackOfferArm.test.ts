import { beforeEach, describe, expect, test, vi } from "vitest";

// The real `arm` dep on the real Experiments module: asking for the offer's
// group late in a session must never cost the player their other groups.

const session = vi.hoisted(() => ({
  sub: "account-a" as string | null,
  expired: false,
  refreshes: true,
  steam: false,
  userAuthCalls: 0,
}));

vi.mock("../../src/client/ApiBase", () => ({
  getApiBase: () => "https://api.test",
  getAudience: () => "openfront.io",
}));

// The parts of Auth that matter here: the peeked header is empty once the
// token has expired, and only userAuth refreshes it.
vi.mock("../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Auth")>()),
  currentSessionSub: () => session.sub,
  peekAuthHeader: () =>
    session.sub === null || session.expired ? "" : "Bearer token",
  userAuth: async () => {
    session.userAuthCalls++;
    if (session.expired) {
      // A refresh that fails drops the token.
      if (!session.refreshes) session.sub = null;
      session.expired = false;
    }
    return session.sub === null
      ? false
      : { jwt: "token", claims: { sub: session.sub } };
  },
}));

vi.mock("../../src/client/DesktopShell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/DesktopShell")>()),
  isSteamShell: () => session.steam,
}));

const Experiments = await import("../../src/client/Experiments");
const { STARTER_OFFER_TEST, starterOfferDeps } =
  await import("../../src/client/StarterPackOfferTrigger");

const groups = {
  assignments: [
    {
      key: STARTER_OFFER_TEST,
      surface: "ui",
      variant: "treatment",
      counted: true,
      params: {},
    },
    {
      key: "daily_deal_depth_1",
      surface: "flash_sale_depth",
      variant: "deeper",
      counted: true,
      params: { percentOffShift: 10 },
    },
  ],
  catalogCohort: "daily_deal_depth_1.deeper",
};

let changed = vi.fn();

beforeEach(async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(groups))),
  );
  session.sub = "account-a";
  session.expired = false;
  session.refreshes = true;
  session.steam = false;
  await Experiments.loadExperiments();
  document.removeEventListener(Experiments.EXPERIMENTS_CHANGED, changed);
  changed = vi.fn();
  session.userAuthCalls = 0;
  document.addEventListener(Experiments.EXPERIMENTS_CHANGED, changed);
});

function expectGroupsKept() {
  expect(changed).not.toHaveBeenCalled();
  expect(Experiments.experimentsState()?.account).toBe("account-a");
  expect(Experiments.catalogCohort()).toBe("daily_deal_depth_1.deeper");
}

describe("the offer's arm", () => {
  test("is read from the groups already loaded", async () => {
    expect(await starterOfferDeps().arm()).toBe("treatment");
    expectGroupsKept();
  });

  test("an expired token is refreshed, and every group is kept", async () => {
    session.expired = true;
    expect(await starterOfferDeps().arm()).toBe("treatment");
    expectGroupsKept();
  });

  test("a refresh that fails keeps every group, and gives no arm", async () => {
    session.expired = true;
    session.refreshes = false;
    expect(await starterOfferDeps().arm()).toBeNull();
    expectGroupsKept();
    // Asked again, now with no token at all.
    expect(await starterOfferDeps().arm()).toBeNull();
    expectGroupsKept();
  });

  test("on Steam there is no arm, and the token is never refreshed", async () => {
    session.steam = true;
    session.expired = true;
    session.refreshes = false;
    expect(await starterOfferDeps().arm()).toBeNull();
    expect(session.userAuthCalls).toBe(0);
    expect(session.sub).toBe("account-a");
    expectGroupsKept();
  });
});
