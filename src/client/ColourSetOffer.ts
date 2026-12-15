import type { ColourSetOffer } from "@openfront/shared/ApiSchemas";
import { fetchColourSetOffers, getUserMe } from "./Api";
import { currentSessionSub } from "./Auth";

// The colour-set offer: after a player buys their first colour of a pattern,
// its other colours are 40% off each, or 60% off when they take every colour
// still unowned, for 24 hours. The API decides who qualifies and what it
// costs; this mirrors its price so the prompt shows what will be charged, and
// the purchase sends it as expectedAmount.

export const PERCENT_EACH = 40;
export const PERCENT_ALL = 60;

export type ColourSetOfferInfo = Omit<ColourSetOffer, "expiresAt"> & {
  expiresAt: number;
};

// As the API's discountedPrice: rounded up, never below 1.
function discounted(list: number, percentOff: number): number {
  return Math.max(1, Math.ceil((list * (100 - percentOff)) / 100));
}

/**
 * What `count` colours cost. `listUnit` is one colour's list price and
 * `saleUnit` its price now (the sale price while a sale is on). Never stacks:
 * the cheaper of the offer on the list total and the sale price wins.
 */
export function colourSetPrice(
  listUnit: number,
  saleUnit: number,
  count: number,
  all: boolean,
): {
  amount: number;
  listAmount: number;
  percentOff: number;
  viaSale: boolean;
} {
  const percentOff = all ? PERCENT_ALL : PERCENT_EACH;
  const listAmount = listUnit * count;
  const offered = discounted(listAmount, percentOff);
  const onSale = saleUnit * count;
  return onSale < offered
    ? { amount: onSale, listAmount, percentOff, viaSale: true }
    : { amount: offered, listAmount, percentOff, viaSale: false };
}

// Whether the player holds no colour of the pattern (a purchase of one would
// be their first). The wildcard owns every pattern.
export function isFirstColourOf(
  flares: readonly string[],
  patternName: string,
): boolean {
  const prefix = `pattern:${patternName}:`;
  return !flares.some((f) => f === "pattern:*" || f.startsWith(prefix));
}

// The pattern's offer, if it is open now and has colours left that the
// player doesn't own. `flares` is their profile's: a second guard against
// the API offering a colour they already hold, which is dropped here.
export function openColourSetOffer(
  offers: readonly ColourSetOffer[],
  patternName: string,
  flares: readonly string[],
  now: number = Date.now(),
): ColourSetOfferInfo | null {
  const offer = offers.find((o) => o.patternName === patternName);
  if (offer === undefined || flares.includes("pattern:*")) return null;
  const remaining = offer.remaining.filter(
    (p) => !flares.includes(`pattern:${patternName}:${p}`),
  );
  if (remaining.length === 0) return null;
  const expiresAt = Date.parse(offer.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;
  return { ...offer, remaining, expiresAt };
}

// The signed-in player's open offers, with the profile they were read for:
// its flares (for openColourSetOffer) and public id (the account a purchase
// from them must still be signed in as).
export type LoadedColourSetOffers = {
  offers: ColourSetOffer[];
  flares: readonly string[];
  publicId: string | null;
};

const NONE: LoadedColourSetOffers = { offers: [], flares: [], publicId: null };

// Read once per session: a purchase reloads the page, and an offer that ends
// is dropped by openColourSetOffer's clock check. Another session (an in-page
// sign-in or account switch) reads its own. Signed out: none, no request for
// them, and nothing kept, so a sign-in without a reload still finds them. A
// read that failed is not kept either: the next badge to load asks again.
let loaded: {
  sub: string | null;
  offers: Promise<LoadedColourSetOffers>;
} | null = null;

export function loadColourSetOffers(): Promise<LoadedColourSetOffers> {
  const sub = currentSessionSub();
  if (loaded !== null && loaded.sub === sub) return loaded.offers;
  // Filled in before the body below can resume, so it can tell whether it
  // is still the cached one.
  const entry = { sub } as NonNullable<typeof loaded>;
  entry.offers = (async () => {
    const userMe = await getUserMe();
    if (userMe === false) {
      if (loaded === entry) loaded = null;
      return NONE;
    }
    const offers = await fetchColourSetOffers();
    // Kept only if it read something, for the session it was asked under.
    if (loaded === entry && (offers === false || currentSessionSub() !== sub)) {
      loaded = null;
    }
    return {
      offers: offers || [],
      flares: userMe.player.flares ?? [],
      publicId: userMe.player.publicId,
    };
  })();
  loaded = entry;
  return entry.offers;
}

/** For tests: forget the offers read so far. */
export function resetColourSetOffers(): void {
  loaded = null;
}
