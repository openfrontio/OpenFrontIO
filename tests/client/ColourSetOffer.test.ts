import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/ClientEnv", () => ({
  ClientEnv: { jwtAudience: () => "localhost" },
}));
vi.mock("../../src/client/Auth", () => ({
  getAuthHeader: vi.fn(async () => "Bearer test-token"),
  getPlayToken: vi.fn(async () => null),
  logOut: vi.fn(async () => {}),
  userAuth: vi.fn(async () => false),
}));

import { ColourSetOffersResponseSchema } from "@openfront/shared/ApiSchemas";
import { fetchColourSetOffers, purchaseColourSet } from "../../src/client/Api";
import { logOut } from "../../src/client/Auth";
import {
  colourSetPrice,
  isFirstColourOf,
  openColourSetOffer,
} from "../../src/client/ColourSetOffer";

const offer = {
  patternName: "stripes",
  currencyType: "hard" as const,
  expiresAt: "2026-12-03T12:00:00.000Z",
  remaining: ["Blue", "Cyan"],
};

describe("colourSetPrice", () => {
  it("40% each for some colours", () => {
    expect(colourSetPrice(100, 100, 2, false)).toEqual({
      amount: 120,
      listAmount: 200,
      percentOff: 40,
      viaSale: false,
    });
  });

  it("60% for all of them", () => {
    expect(colourSetPrice(100, 100, 2, true).amount).toBe(80);
    expect(colourSetPrice(100, 100, 2, true).percentOff).toBe(60);
  });

  it("rounds up like the server", () => {
    // ceil(202 × 0.4) = 81
    expect(colourSetPrice(101, 101, 2, true).amount).toBe(81);
  });

  it("a deeper sale wins and never stacks", () => {
    expect(colourSetPrice(100, 30, 2, false)).toEqual({
      amount: 60,
      listAmount: 200,
      percentOff: 40,
      viaSale: true,
    });
    expect(colourSetPrice(100, 75, 2, false).amount).toBe(120);
  });

  it("never below 1", () => {
    expect(colourSetPrice(1, 1, 1, true).amount).toBe(1);
  });
});

describe("isFirstColourOf", () => {
  it("true with no colour of the pattern", () => {
    expect(isFirstColourOf(["pattern:camo:Red", "flag:x"], "stripes")).toBe(
      true,
    );
  });
  it("false with a colour, or the wildcard", () => {
    expect(isFirstColourOf(["pattern:stripes:Blue"], "stripes")).toBe(false);
    expect(isFirstColourOf(["pattern:*"], "stripes")).toBe(false);
  });
});

describe("openColourSetOffer", () => {
  const before = Date.parse("2026-12-03T11:00:00Z");
  const after = Date.parse("2026-12-03T12:00:01Z");
  it("finds the pattern's open offer", () => {
    expect(openColourSetOffer([offer], "stripes", [], before)).toEqual({
      ...offer,
      expiresAt: Date.parse(offer.expiresAt),
    });
  });
  it("null once expired, for other patterns, or with nothing left", () => {
    expect(openColourSetOffer([offer], "stripes", [], after)).toBeNull();
    expect(openColourSetOffer([offer], "camo", [], before)).toBeNull();
    expect(
      openColourSetOffer([{ ...offer, remaining: [] }], "stripes", [], before),
    ).toBeNull();
  });
  it("drops colours the player already owns", () => {
    expect(
      openColourSetOffer(
        [offer],
        "stripes",
        ["pattern:stripes:Cyan", "pattern:camo:Blue"],
        before,
      )?.remaining,
    ).toEqual(["Blue"]);
  });
  it("null when the player owns every colour left, or the wildcard", () => {
    expect(
      openColourSetOffer(
        [offer],
        "stripes",
        ["pattern:stripes:Blue", "pattern:stripes:Cyan"],
        before,
      ),
    ).toBeNull();
    expect(
      openColourSetOffer([offer], "stripes", ["pattern:*"], before),
    ).toBeNull();
  });
});

describe("ColourSetOffersResponseSchema", () => {
  it("parses the endpoint's body", () => {
    expect(ColourSetOffersResponseSchema.parse({ offers: [offer] })).toEqual({
      offers: [offer],
    });
  });
});

const res = (body: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    json: async () => body,
  }) as Response;

describe("Api colour-set calls", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("fetchColourSetOffers returns the offers", async () => {
    fetchMock.mockResolvedValue(res({ offers: [offer] }));
    expect(await fetchColourSetOffers()).toEqual([offer]);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(
      /\/shop\/colour-set-offers$/,
    );
  });

  it("fetchColourSetOffers is false on failure", async () => {
    fetchMock.mockResolvedValue(res({}, 500));
    expect(await fetchColourSetOffers()).toBe(false);
  });

  it("purchaseColourSet sends the order and returns the charge", async () => {
    fetchMock.mockResolvedValue(
      res({
        patternName: "stripes",
        currencyType: "hard",
        amount: "120",
        listAmount: "200",
        percentOff: 40,
        flareNames: ["pattern:stripes:Blue", "pattern:stripes:Cyan"],
      }),
    );
    const result = await purchaseColourSet(
      "stripes",
      ["Blue", "Cyan"],
      "hard",
      {
        expectedAmount: 120,
      },
    );
    expect(result).toEqual({ ok: true, amount: 120 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(
      /\/shop\/purchase\/colour-set\?client_platform=web$/,
    );
    expect(JSON.parse(init.body)).toEqual({
      patternName: "stripes",
      colorPaletteNames: ["Blue", "Cyan"],
      currencyType: "hard",
      expectedAmount: 120,
    });
  });

  it("maps the refusals", async () => {
    fetchMock.mockResolvedValueOnce(res({ reason: "offer_unavailable" }, 403));
    expect(await purchaseColourSet("stripes", ["Blue"], "hard")).toEqual({
      ok: false,
      code: "offer_unavailable",
    });
    fetchMock.mockResolvedValueOnce(
      res({ reason: "price_changed", amount: "60" }, 409),
    );
    expect(await purchaseColourSet("stripes", ["Blue"], "hard")).toEqual({
      ok: false,
      code: "price_changed",
      amount: 60,
    });
    fetchMock.mockResolvedValueOnce(
      res(
        { message: "Already owned", ownedFlareNames: ["pattern:stripes:Blue"] },
        409,
      ),
    );
    expect(await purchaseColourSet("stripes", ["Blue"], "hard")).toEqual({
      ok: false,
      code: "already_owned",
      ownedFlareNames: ["pattern:stripes:Blue"],
    });
    fetchMock.mockResolvedValueOnce(
      res(
        { code: "insufficient_balance", reason: "Insufficient balance" },
        400,
      ),
    );
    expect(await purchaseColourSet("stripes", ["Blue"], "hard")).toEqual({
      ok: false,
      code: "insufficient_balance",
    });
  });

  it("maps a not_available refusal, and one whose code it can't read", async () => {
    fetchMock.mockResolvedValueOnce(
      res(
        {
          error: "Conflict",
          reason: "not_available",
          code: "rotated_out",
          availability: "rotation",
        },
        409,
      ),
    );
    expect(await purchaseColourSet("stripes", ["Blue"], "hard")).toEqual({
      ok: false,
      code: "not_available",
      refusal: "rotated_out",
    });
    fetchMock.mockResolvedValueOnce(
      res({ error: "Conflict", reason: "not_available", code: null }, 409),
    );
    expect(await purchaseColourSet("stripes", ["Blue"], "hard")).toEqual({
      ok: false,
      code: "not_available",
      refusal: "",
    });
  });

  it("purchaseColourSet sends nothing once another account is signed in", async () => {
    const result = await purchaseColourSet(
      "stripes",
      ["Blue"],
      "hard",
      undefined,
      () => false,
    );
    expect(result).toEqual({ ok: false, code: "cancelled" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("both calls carry a deadline", async () => {
    fetchMock.mockResolvedValue(res({ offers: [] }));
    await fetchColourSetOffers();
    await purchaseColourSet("stripes", ["Blue"], "hard");
    for (const [, init] of fetchMock.mock.calls) {
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("a purchase past its deadline is unconfirmed, an offers read false", async () => {
    const timeout = () =>
      Promise.reject(new DOMException("timed out", "TimeoutError"));
    fetchMock.mockImplementation(timeout);
    expect(await purchaseColourSet("stripes", ["Blue"], "hard")).toEqual({
      ok: false,
      code: "unconfirmed",
    });
    expect(await fetchColourSetOffers()).toBe(false);
  });

  it("a 401 for a replaced session doesn't log the new one out", async () => {
    vi.mocked(logOut).mockClear();
    let current = true;
    fetchMock.mockImplementation(async () => {
      current = false;
      return res({}, 401);
    });
    expect(
      await purchaseColourSet(
        "stripes",
        ["Blue"],
        "hard",
        undefined,
        () => current,
      ),
    ).toEqual({ ok: false, code: "cancelled" });
    expect(logOut).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(res({}, 401));
    await purchaseColourSet("stripes", ["Blue"], "hard");
    expect(logOut).toHaveBeenCalledTimes(1);
  });
});
