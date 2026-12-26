import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Auth")>()),
  getAuthHeader: vi.fn(async () => "Bearer test"),
  logOut: vi.fn(async () => true),
}));

const tracked = vi.hoisted(() => [] as unknown[]);
vi.mock("../../src/client/tracking/Analytics", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/client/tracking/Analytics")
  >()),
  analytics: () => ({ track: (e: unknown) => tracked.push(e) }),
}));

import {
  purchaseCosmeticPack,
  purchaseWithCurrency,
} from "../../src/client/Api";
import { ClientEnv } from "../../src/client/ClientEnv";

let fetchMock: ReturnType<typeof vi.fn>;

function respond(status: number, body: unknown) {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

// Planted in the server body so the assertion tests the actual rule — that no
// part of the body is logged — rather than the spelling of one warn call.
const CANARY = "CANARY-7f3a";

function expectNoConsoleCallContains(needle: string) {
  for (const spy of [console.error, console.warn]) {
    for (const call of vi.mocked(spy).mock.calls) {
      for (const arg of call) {
        expect(String(arg)).not.toContain(needle);
        expect(String(JSON.stringify(arg))).not.toContain(needle);
      }
    }
  }
}

beforeEach(() => {
  (window as any).BOOTSTRAP_CONFIG = {
    gameEnv: "prod",
    numWorkers: 1,
    turnstileSiteKey: "x",
    jwtAudience: "openfront.io",
    instanceId: "test",
    gitCommit: "test",
    serverHost: "main.openfront.dev",
  };
  ClientEnv.reset();
  tracked.length = 0;
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (window as any).BOOTSTRAP_CONFIG;
  ClientEnv.reset();
});

describe("purchaseCosmeticPack", () => {
  it("posts the pack slug with the user token and returns the grant", async () => {
    respond(200, {
      packName: "starter",
      currencyType: "hard",
      amount: "250",
      flareNames: ["pattern:camo", "flag:pirate"],
    });

    const result = await purchaseCosmeticPack("starter");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/shop\/purchase\/pack\?client_platform=web$/);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer test",
    );
    expect(JSON.parse(String(init.body))).toEqual({ packName: "starter" });
    expect(result).toEqual({
      ok: true,
      data: {
        packName: "starter",
        currencyType: "hard",
        amount: "250",
        flareNames: ["pattern:camo", "flag:pirate"],
      },
    });
  });

  it("sends the placement when given and omits the key otherwise", async () => {
    const ok = {
      packName: "starter",
      currencyType: "hard",
      amount: "250",
      flareNames: [],
    };
    respond(200, ok);
    await purchaseCosmeticPack("starter", { kind: "flash" });
    expect(
      JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)),
    ).toEqual({ packName: "starter", placement: { kind: "flash" } });

    respond(200, ok);
    await purchaseCosmeticPack("starter");
    const body = JSON.parse(
      String((fetchMock.mock.calls[1][1] as RequestInit).body),
    );
    expect("placement" in body).toBe(false);
  });

  it("purchaseWithCurrency sends the placement when given and omits the key otherwise", async () => {
    respond(200, { cosmeticType: "pattern" });
    await purchaseWithCurrency("pattern", "stripes", "hard", undefined, {
      kind: "post_game",
    });
    const first = JSON.parse(
      String((fetchMock.mock.calls[0][1] as RequestInit).body),
    );
    expect(first.placement).toEqual({ kind: "post_game" });

    respond(200, { cosmeticType: "pattern" });
    await purchaseWithCurrency("pattern", "stripes", "hard");
    const second = JSON.parse(
      String((fetchMock.mock.calls[1][1] as RequestInit).body),
    );
    expect("placement" in second).toBe(false);
  });

  it("maps the player-facing 400 reasons", async () => {
    respond(400, { error: "Bad request", reason: "Insufficient balance" });
    expect(await purchaseCosmeticPack("starter")).toEqual({
      ok: false,
      code: "insufficient_balance",
    });

    respond(400, { reason: "insufficient_balance_debt", debt: "300" });
    expect(await purchaseCosmeticPack("starter")).toEqual({
      ok: false,
      code: "debt",
      debt: "300",
    });

    for (const reason of [
      "Pack not found",
      "Pack is not for sale",
      "Pack not available for hard currency",
      "Pack has no items",
      "Pack item is missing its color palette",
    ]) {
      respond(400, { error: "Bad request", reason });
      expect(await purchaseCosmeticPack("starter")).toEqual({
        ok: false,
        code: "unavailable",
      });
    }

    // A malformed body is a client bug, not a player error.
    respond(400, {
      error: "Bad request",
      reason: "Invalid request body",
      canary: CANARY,
    });
    expect(await purchaseCosmeticPack("starter")).toEqual({
      ok: false,
      code: "failed",
    });
    // The rule is that no part of the server body reaches a log line, so the
    // canary is what is asserted on, not the current wording of the warning.
    expectNoConsoleCallContains(CANARY);
    expect(console.error).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.warn).mock.calls[0]).toHaveLength(1);
  });

  // The amount IS the message ("your balance is X in debt"), so a debt we
  // cannot state is worse than a generic failure — it would render a blank,
  // or "[object Object]", at the player. Same rule as the single-cosmetic
  // path, which is the point of the shared parser.
  it.each([
    ["missing", {}],
    ["empty", { debt: "" }],
    ["not a number", { debt: "lots" }],
    ["an object", { debt: { amount: 300 } }],
    ["negative", { debt: "-300" }],
    ["a number", { debt: 300 }],
    ["a one-element array", { debt: ["300"] }],
  ])(
    "falls back to a generic failure when the amount is %s",
    async (_label, extra) => {
      respond(400, {
        reason: "insufficient_balance_debt",
        canary: CANARY,
        ...extra,
      });
      expect(await purchaseCosmeticPack("starter")).toEqual({
        ok: false,
        code: "failed",
      });
      expectNoConsoleCallContains(CANARY);
      expect(console.error).not.toHaveBeenCalled();
      expect(console.warn).toHaveBeenCalledTimes(1);
      expect(vi.mocked(console.warn).mock.calls[0]).toHaveLength(1);
    },
  );

  it("reports which items are already owned on 409", async () => {
    respond(409, {
      error: "Conflict",
      message: "Already owned",
      ownedFlareNames: ["flag:pirate"],
    });
    expect(await purchaseCosmeticPack("starter")).toEqual({
      ok: false,
      code: "already_owned",
      ownedFlareNames: ["flag:pirate"],
    });
  });

  it("reports a not_available 409 as not available, not already owned", async () => {
    respond(409, {
      error: "Conflict",
      reason: "not_available",
      code: "season_over",
      availability: "season",
    });
    expect(await purchaseCosmeticPack("starter")).toEqual({
      ok: false,
      code: "not_available",
      refusal: "season_over",
    });
    respond(409, { error: "Conflict", reason: "not_available", code: null });
    expect(await purchaseCosmeticPack("starter")).toEqual({
      ok: false,
      code: "not_available",
      refusal: "",
    });
  });

  it("fails closed on server errors, bad payloads, and network errors", async () => {
    respond(500, { reason: "Pack item is missing its flare" });
    expect(await purchaseCosmeticPack("starter")).toEqual({
      ok: false,
      code: "failed",
    });

    respond(200, { packName: "starter" });
    expect(await purchaseCosmeticPack("starter")).toEqual({
      ok: false,
      code: "failed",
    });

    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect(await purchaseCosmeticPack("starter")).toEqual({
      ok: false,
      code: "failed",
    });
  });
});

// POST /shop/purchase — the single-cosmetic sibling of the pack endpoint
// above, routed through the same spend helper, so it surfaces the same two
// balance reasons. It used to ignore the body entirely and answer with a bare
// boolean.
describe("purchaseWithCurrency", () => {
  it("posts the cosmetic and reports success", async () => {
    respond(200, {
      flareName: "flag:pirate",
      currencyType: "hard",
      amount: "100",
    });

    const result = await purchaseWithCurrency("flag", "pirate", "hard");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/shop\/purchase\?client_platform=web$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      cosmeticType: "flag",
      cosmeticName: "pirate",
      currencyType: "hard",
    });
    // What was charged, so the caller can tell a changed price from the
    // one it showed.
    expect(result).toEqual({ ok: true, amount: 100 });
  });

  it("still reports success when the body carries no amount", async () => {
    respond(200, {});

    expect(await purchaseWithCurrency("flag", "pirate", "hard")).toEqual({
      ok: true,
      amount: undefined,
    });
  });

  it("reports the debt and its amount", async () => {
    respond(400, { reason: "insufficient_balance_debt", debt: "150" });
    expect(await purchaseWithCurrency("flag", "pirate", "hard")).toEqual({
      ok: false,
      code: "debt",
      debt: "150",
    });
  });

  // The amount IS the message ("your balance is X in debt"), so a debt we
  // cannot state is worse than a generic failure — it would render a blank,
  // or "[object Object]", at the player.
  it.each([
    ["missing", {}],
    ["empty", { debt: "" }],
    ["not a number", { debt: "lots" }],
    ["an object", { debt: { amount: 150 } }],
    ["negative", { debt: "-150" }],
    // String() would launder both of these into a valid-looking "150".
    ["a number", { debt: 150 }],
    ["a one-element array", { debt: ["150"] }],
  ])(
    "falls back to a generic failure when the amount is %s",
    async (_l, extra) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      respond(400, { reason: "insufficient_balance_debt", ...extra });
      expect(await purchaseWithCurrency("flag", "pirate", "hard")).toEqual({
        ok: false,
        code: "failed",
      });
    },
  );

  // A retry after a success whose response was lost gets this. Folding it
  // into the generic failure told the player to try again, forever, while the
  // store still showed the item as purchasable.
  it("reports a 409 as already owned, silently and without retrying", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = new Response(
      JSON.stringify({ error: "Conflict", message: "CANARY-a1b2" }),
      { status: 409, headers: { "content-type": "application/json" } },
    );
    fetchMock.mockResolvedValueOnce(response);

    expect(await purchaseWithCurrency("flag", "pirate", "hard")).toEqual({
      ok: false,
      code: "already_owned",
    });
    // The body is read only to tell this from a price_changed refusal, and
    // none of it reaches a log line. Not an error condition: on main this
    // fell into the !response.ok branch and logged the status.
    expect(console.error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expectNoConsoleCallContains("CANARY-a1b2");
    // One request: guards against a retry loop creeping back in.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("distinguishes being short from being in debt", async () => {
    respond(400, { reason: "Insufficient balance" });
    expect(await purchaseWithCurrency("flag", "pirate", "soft")).toEqual({
      ok: false,
      code: "insufficient_balance",
    });
  });

  // The result must not carry the server's reason onward: everything that
  // reads this object is one step from rendering what it finds.
  it("does not pass an unrecognised reason back to the caller", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    respond(400, { reason: "some_future_machine_key" });

    const result = await purchaseWithCurrency("flag", "pirate", "hard");

    expect(result).toEqual({ ok: false, code: "failed" });
    expect(result).not.toHaveProperty("reason");
    expect(Object.values(result)).not.toContain("some_future_machine_key");
    // One argument: the body is deliberately not logged, because an
    // unrecognised reason is exactly the case where we don't know what is in it.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toHaveLength(1);
  });

  it("fails closed on an unrecognised 400, a 500 and a network error", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    respond(400, { reason: "Invalid request body" });
    expect(await purchaseWithCurrency("flag", "pirate", "hard")).toEqual({
      ok: false,
      code: "failed",
    });

    fetchMock.mockResolvedValueOnce(
      new Response("<html>gateway</html>", { status: 400 }),
    );
    expect(await purchaseWithCurrency("flag", "pirate", "hard")).toEqual({
      ok: false,
      code: "failed",
    });

    respond(500, {});
    expect(await purchaseWithCurrency("flag", "pirate", "hard")).toEqual({
      ok: false,
      code: "failed",
    });

    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect(await purchaseWithCurrency("flag", "pirate", "hard")).toEqual({
      ok: false,
      code: "failed",
    });
  });
});

describe("checkout analytics", () => {
  const placement = { kind: "tab", tab: "cosmetics" } as const;

  it("tracks an item under the catalog key it is given, a palette under its pattern", async () => {
    respond(200, { amount: "300" });
    await purchaseWithCurrency(
      "effect",
      "spectrum",
      "hard",
      undefined,
      undefined,
      undefined,
      undefined,
      "effect:transportShipTrail:spectrum",
    );
    respond(200, { amount: "300" });
    await purchaseWithCurrency(
      "pattern",
      "stripes",
      "hard",
      "red",
      undefined,
      undefined,
      undefined,
      "pattern:stripes:red",
    );
    expect(
      tracked.flatMap((e) =>
        (e as { event: string }).event === "checkout_start"
          ? [(e as { item: string }).item]
          : [],
      ),
    ).toEqual(["effect:transportShipTrail:spectrum", "pattern:stripes"]);
  });

  it("tracks a currency purchase's start and how it ended", async () => {
    respond(200, { amount: "300" });
    await purchaseWithCurrency("flag", "pirate", "soft", undefined, placement, {
      expectedAmount: 300,
    });
    respond(500, {});
    await purchaseCosmeticPack("starter", placement);
    expect(tracked).toEqual([
      {
        event: "checkout_start",
        item: "flag:pirate",
        placement,
        price: 300,
        currency: "caps",
      },
      { event: "checkout_end", outcome: "paid" },
      {
        event: "checkout_start",
        item: "cosmeticPack:starter",
        placement,
        currency: "plutonium",
      },
      { event: "checkout_end", outcome: "failed" },
    ]);
  });
});
