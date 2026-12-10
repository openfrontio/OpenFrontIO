import { CosmeticsSchema } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  notAvailableMessage,
  purchaseCosmetic,
  type ResolvedCosmetic,
} from "../../src/client/Cosmetics";
import {
  noteServerDate,
  resetServerClock,
  serverNow,
} from "../../src/client/ServerClock";
import { shownPrice } from "../../src/client/ShownPrice";
import { swapOf } from "../../src/client/StoreSwap";

// The store catalog's v8 fields (catalog, season, nextChangeAt and the
// per-item availability fields), the server clock read from the API's Date
// header, and the 409 not_available refusal a rotated-out item gets.

vi.mock("../../src/client/Api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Api")>()),
  getUserMe: vi.fn(),
  invalidateUserMe: vi.fn(),
  purchaseWithCurrency: vi.fn(),
}));
vi.mock("../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Auth")>()),
  getAuthHeader: vi.fn(async () => "Bearer p1"),
  logOut: vi.fn(async () => {}),
}));
vi.mock("../../src/client/ApiBase", () => ({
  getApiBase: () => "https://api.test",
  getAudience: () => "localhost",
}));
vi.mock("../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn().mockResolvedValue(true),
  showInGameConfirm: vi.fn().mockResolvedValue(true),
}));

const { getUserMe, purchaseWithCurrency } =
  await import("../../src/client/Api");
const { showInGameAlert } = await import("../../src/client/InGameModal");

const translations = {
  "flags.pirate": "Jolly Roger",
  "store.left_store": "{name} has left the store, so you weren't charged.",
  "store.not_yet_available":
    "{name} isn't in the store yet, so you weren't charged.",
  "store.rotated_out":
    "{name} has rotated out of the store, so you weren't charged.",
  "store.rotated_out_see_new": "Have a look at what's new this week.",
  "store.purchase_failed": "failed",
};

// A catalog as an API before the store catalog serves it.
const oldPayload = {
  patterns: {},
  flags: {
    pirate: {
      name: "pirate",
      url: "/flags/pirate.svg",
      product: null,
      priceHard: 100,
      priceSoft: 400,
      rarity: "rare",
    },
  },
  packs: {
    starter: {
      name: "starter",
      displayName: "Starter Pack",
      description: "",
      priceHard: 250,
      rarity: "common",
      items: [{ type: "flag", name: "pirate" }],
    },
  },
};

// The same catalog as cosmetics.json v8 serves it during a swap week.
const v8Payload = {
  patterns: {},
  flags: {
    // An announced leaver: priced until the swap.
    pirate: {
      name: "pirate",
      affiliateCode: null,
      url: "/flags/x.svg",
      product: null,
      priceHard: 100,
      priceSoft: 400,
      rarity: "rare",
      availability: "rotation",
      availableUntil: "2026-12-14T00:00:00.000Z",
    },
    // Out of the swap's live set: no price.
    anchor: {
      name: "anchor",
      affiliateCode: null,
      url: "/flags/x.svg",
      product: null,
      rarity: "common",
      availability: "rotation",
      retired: true,
    },
    // An old item that joined the swap this week.
    compass: {
      name: "compass",
      affiliateCode: null,
      url: "/flags/x.svg",
      product: null,
      priceHard: 80,
      rarity: "common",
      availability: "rotation",
      classic: true,
    },
    // A limited item, with its own thresholds.
    comet: {
      name: "comet",
      affiliateCode: null,
      url: "/flags/x.svg",
      product: null,
      priceHard: 300,
      rarity: "epic",
      availability: "limited",
      availableUntil: "2026-12-20T00:00:00.000Z",
      leavingSoonFrom: "2026-12-13T00:00:00.000Z",
      lastChanceFrom: "2026-12-17T00:00:00.000Z",
    },
  },
  packs: {
    starter: {
      name: "starter",
      displayName: "Starter Pack",
      description: "",
      priceHard: 250,
      rarity: "common",
      availability: "season",
      availableUntil: "2027-02-01T00:00:00.000Z",
      items: [{ type: "flag", name: "pirate" }],
    },
  },
  catalog: {
    weekKey: "2026-12-07",
    startsAt: "2026-12-07T00:00:00.000Z",
    nextSwapAt: "2026-12-14T00:00:00.000Z",
    leavingAnnouncedAt: "2026-12-11T00:00:00.000Z",
    leaving: [{ key: "flag:pirate", why: "rotating" }],
    arrived: [
      { key: "flag:compass", why: "classic" },
      { key: "flag:comet", why: "new" },
      { key: "flag:sail", why: "back" },
    ],
  },
  season: {
    slug: "season-1",
    name: "Season 1",
    startsAt: "2026-12-01T00:00:00.000Z",
    endsAt: "2027-02-01T00:00:00.000Z",
    leavingSoonFrom: "2027-01-25T00:00:00.000Z",
    lastChanceFrom: "2027-01-29T00:00:00.000Z",
    leavingSoon: ["cosmeticPack:starter"],
  },
  nextChangeAt: "2026-12-11T00:00:00.000Z",
  promotions: [],
};

const pirateFlag: ResolvedCosmetic = {
  type: "flag",
  cosmetic: { name: "pirate", priceHard: 100, priceSoft: 400 },
  colorPalette: null,
  relationship: "purchasable",
  key: "flag:pirate",
} as unknown as ResolvedCosmetic;

let languageFixture: HTMLElement;
const fetchMock = vi.fn();

beforeEach(() => {
  languageFixture = document.createElement("lang-selector");
  Object.assign(languageFixture, {
    translations,
    defaultTranslations: translations,
    currentLang: "en",
  });
  document.body.appendChild(languageFixture);
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  languageFixture.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetServerClock();
  vi.mocked(getUserMe).mockReset();
  vi.mocked(purchaseWithCurrency).mockReset();
  vi.mocked(showInGameAlert).mockClear();
});

describe("cosmetics.json v8", () => {
  it("parses a v8 fixture with catalog; an old payload parses unchanged", () => {
    const old = CosmeticsSchema.safeParse(oldPayload);
    expect(old.success).toBe(true);
    expect(old.data).toEqual(oldPayload);
    expect(old.data?.catalog).toBeUndefined();
    expect(old.data?.season).toBeUndefined();

    const v8 = CosmeticsSchema.safeParse(v8Payload);
    expect(v8.success).toBe(true);
    const data = v8.data!;
    expect(data.catalog).toEqual(v8Payload.catalog);
    expect(data.season).toEqual(v8Payload.season);
    expect(data.nextChangeAt).toBe("2026-12-11T00:00:00.000Z");
    expect(data.flags.pirate).toMatchObject({
      availability: "rotation",
      availableUntil: "2026-12-14T00:00:00.000Z",
    });
    // Out of the swap: kept, with no price.
    expect(data.flags.anchor).toMatchObject({ retired: true });
    expect(data.flags.anchor.priceHard).toBeUndefined();
    expect(data.flags.compass.classic).toBe(true);
    expect(data.flags.comet).toMatchObject({
      leavingSoonFrom: "2026-12-13T00:00:00.000Z",
      lastChanceFrom: "2026-12-17T00:00:00.000Z",
    });
    expect(data.packs?.starter).toMatchObject({
      availability: "season",
      availableUntil: "2027-02-01T00:00:00.000Z",
    });
  });

  it("keeps the catalog block when an arrival or leaving reason is unknown, and the store ignores that entry", () => {
    // A later API may add a reason: the block survives, and the entry
    // this client can't read is skipped.
    const parsed = CosmeticsSchema.safeParse({
      ...v8Payload,
      catalog: {
        ...v8Payload.catalog,
        arrived: [
          { key: "x", why: "odd" },
          { key: "flag:pirate", why: "back" },
        ],
        leaving: [{ key: "y", why: "odd" }],
      },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.catalog?.weekKey).toBe(v8Payload.catalog.weekKey);
    expect(parsed.data?.flags.pirate).toBeDefined();
    const swap = swapOf(parsed.data ?? null)!;
    expect(swap.arrived).toEqual([{ key: "flag:pirate", why: "back" }]);
    expect(swap.leaving).toEqual([]);
  });

  it("a retired or classic flag this client can't read drops the field, not the catalog", () => {
    // A later API might send `false` where today's sends only `true`.
    const parsed = CosmeticsSchema.safeParse({
      ...v8Payload,
      flags: {
        ...v8Payload.flags,
        pirate: { ...v8Payload.flags.pirate, retired: false, classic: false },
      },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.flags.pirate.retired).toBeUndefined();
    expect(parsed.data?.flags.pirate.classic).toBeUndefined();
    expect(parsed.data?.flags.anchor.retired).toBe(true);
    expect(parsed.data?.flags.compass.classic).toBe(true);
  });

  it("a malformed availability field drops that field, not the item or the catalog", () => {
    const parsed = CosmeticsSchema.safeParse({
      ...v8Payload,
      flags: {
        ...v8Payload.flags,
        pirate: {
          ...v8Payload.flags.pirate,
          availability: null,
          availableUntil: null,
        },
        comet: {
          ...v8Payload.flags.comet,
          leavingSoonFrom: 5,
          lastChanceFrom: null,
        },
      },
      packs: {
        ...v8Payload.packs,
        starter: {
          ...v8Payload.packs.starter,
          availability: 7,
          availableUntil: null,
          leavingSoonFrom: null,
          lastChanceFrom: false,
        },
      },
      nextChangeAt: null,
    });
    expect(parsed.success).toBe(true);
    const data = parsed.data!;
    expect(data.nextChangeAt).toBeUndefined();
    // The item stays, priced as before, without the field it couldn't read.
    expect(data.flags.pirate.priceHard).toBe(100);
    expect(data.flags.pirate.availability).toBeUndefined();
    expect(data.flags.pirate.availableUntil).toBeUndefined();
    expect(data.flags.comet.leavingSoonFrom).toBeUndefined();
    expect(data.flags.comet.lastChanceFrom).toBeUndefined();
    expect(data.packs?.starter.priceHard).toBe(
      v8Payload.packs.starter.priceHard,
    );
    expect(data.packs?.starter.availability).toBeUndefined();
    expect(data.packs?.starter.availableUntil).toBeUndefined();
    expect(data.packs?.starter.leavingSoonFrom).toBeUndefined();
    expect(data.packs?.starter.lastChanceFrom).toBeUndefined();
    // The rest of the catalog is untouched.
    expect(data.catalog).toEqual(v8Payload.catalog);
    expect(data.flags.anchor.retired).toBe(true);
  });
});

describe("serverNow", () => {
  it("follows the latest API response's Date header", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
    expect(serverNow()).toBe(Date.parse("2026-12-10T12:00:00.000Z"));

    // The device clock is 5 minutes slow.
    noteServerDate(
      new Response(null, {
        headers: { Date: "Thu, 10 Dec 2026 12:05:00 GMT" },
      }),
    );
    expect(serverNow()).toBe(Date.parse("2026-12-10T12:05:00.000Z"));
    vi.advanceTimersByTime(1000);
    expect(serverNow()).toBe(Date.parse("2026-12-10T12:05:01.000Z"));
  });

  it("ignores a missing, invalid or cached Date header", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
    noteServerDate(new Response(null));
    noteServerDate(new Response(null, { headers: { Date: "not a date" } }));
    // A cached copy's Date is when it was first served.
    noteServerDate(
      new Response(null, {
        headers: { Date: "Thu, 10 Dec 2026 11:00:00 GMT", Age: "3600" },
      }),
    );
    expect(serverNow()).toBe(Date.parse("2026-12-10T12:00:00.000Z"));
  });

  it("corrects a device clock off by days or years", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
    // The device thinks it's two days ago.
    noteServerDate(
      new Response(null, {
        headers: { Date: "Sat, 12 Dec 2026 12:00:00 GMT" },
      }),
    );
    expect(serverNow()).toBe(Date.parse("2026-12-12T12:00:00.000Z"));
    // A dead clock battery: back in 1970.
    vi.setSystemTime(0);
    noteServerDate(
      new Response(null, {
        headers: { Date: "Thu, 10 Dec 2026 12:00:00 GMT" },
      }),
    );
    expect(serverNow()).toBe(Date.parse("2026-12-10T12:00:00.000Z"));
  });

  it("ignores a Date header that is nonsense, keeping the last good one", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
    noteServerDate(
      new Response(null, {
        headers: { Date: "Thu, 10 Dec 2026 12:05:00 GMT" },
      }),
    );
    for (const date of [
      "Thu, 01 Jan 1970 00:00:00 GMT",
      "Wed, 01 Jan 2003 00:00:00 GMT",
      "Fri, 01 Jan 2100 00:00:00 GMT",
    ]) {
      noteServerDate(new Response(null, { headers: { Date: date } }));
      expect(serverNow()).toBe(Date.parse("2026-12-10T12:05:00.000Z"));
    }
  });
});

describe("ShownPrice and availableUntil", () => {
  it("ShownPrice null when availableUntil <= serverNow", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T23:58:00.000Z"));
    const leaver = {
      priceHard: 100,
      availableUntil: "2026-12-14T00:00:00.000Z",
    };
    expect(shownPrice(leaver, "hard")).toEqual({
      price: 100,
      listPrice: null,
      saleLabel: null,
    });
    // The device clock says 23:58, the server says the swap has passed.
    noteServerDate(
      new Response(null, {
        headers: { Date: "Mon, 14 Dec 2026 00:00:00 GMT" },
      }),
    );
    expect(shownPrice(leaver, "hard")).toBeNull();
    // Explicit instants follow the same rule.
    expect(
      shownPrice(leaver, "hard", Date.parse("2026-12-13T00:00:00.000Z")),
    ).not.toBeNull();
    expect(
      shownPrice(leaver, "hard", Date.parse("2026-12-14T00:00:00.000Z")),
    ).toBeNull();
  });
});

describe("409 not_available", () => {
  it("409 not_available rotated_out shows the rotated-out message", async () => {
    // The API answers the refusal...
    const { purchaseWithCurrency: realPurchase } = await vi.importActual<
      typeof import("../../src/client/Api")
    >("../../src/client/Api");
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: "Conflict",
          reason: "not_available",
          code: "rotated_out",
          availability: "rotation",
        }),
        { status: 409 },
      ),
    );
    expect(await realPurchase("flag", "pirate", "hard")).toEqual({
      ok: false,
      code: "not_available",
      refusal: "rotated_out",
    });

    // ...and the store says so, refetching the catalog first.
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response("{}", { status: 503 }));
    vi.mocked(getUserMe).mockResolvedValue({
      player: { currency: { hard: 500, soft: 0 }, flares: [] },
    } as never);
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "not_available",
      refusal: "rotated_out",
    });
    vi.mocked(showInGameAlert).mockImplementation(async () => {
      // The reload is already on its way while the alert shows.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/cosmetics.json"),
        expect.anything(),
      );
      return true;
    });

    await purchaseCosmetic(pirateFlag, "hard", {
      kind: "tab",
      tab: "flags",
    } as never);

    expect(showInGameAlert).toHaveBeenCalledWith(
      "Jolly Roger has rotated out of the store, so you weren't charged. " +
        "Have a look at what's new this week.",
    );
  });

  it("each refusal code has its message; the second sentence only in the Store", () => {
    expect(notAvailableMessage("rotated_out", "Comet")).toBe(
      "Comet has rotated out of the store, so you weren't charged.",
    );
    expect(
      notAvailableMessage("rotated_out", "Comet", {
        kind: "inventory",
      } as never),
    ).toBe("Comet has rotated out of the store, so you weren't charged.");
    expect(
      notAvailableMessage("rotated_out", "Comet", { kind: "flash" }),
    ).toContain("Have a look at what's new this week.");
    for (const code of ["retired", "season_over", "window_closed", "odd"]) {
      expect(notAvailableMessage(code, "Comet")).toBe(
        "Comet has left the store, so you weren't charged.",
      );
    }
    expect(notAvailableMessage("not_yet_available", "Comet")).toBe(
      "Comet isn't in the store yet, so you weren't charged.",
    );
  });

  it("a 409 not_available with a code this client can't read is still not_available", async () => {
    const { purchaseWithCurrency: realPurchase } = await vi.importActual<
      typeof import("../../src/client/Api")
    >("../../src/client/Api");
    for (const body of [
      { reason: "not_available", code: null },
      { reason: "not_available", code: 3, availability: null },
    ]) {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Conflict", ...body }), {
          status: 409,
        }),
      );
      expect(await realPurchase("flag", "pirate", "hard")).toEqual({
        ok: false,
        code: "not_available",
        refusal: "",
      });
    }
    // An empty refusal is told as "has left the store".
    expect(notAvailableMessage("", "Comet")).toBe(
      "Comet has left the store, so you weren't charged.",
    );
  });

  it("a 409 without reason not_available is still already_owned", async () => {
    const { purchaseWithCurrency: realPurchase } = await vi.importActual<
      typeof import("../../src/client/Api")
    >("../../src/client/Api");
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Already owned" }), {
        status: 409,
      }),
    );
    expect(await realPurchase("flag", "pirate", "hard")).toEqual({
      ok: false,
      code: "already_owned",
    });
  });
});
