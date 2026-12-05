import type { ColourSetOffer } from "@openfront/shared/ApiSchemas";
import { fetchColourSetOffers, getUserMe } from "./Api";

// The colour-set offer: after a player buys their first colour of a pattern,
// its other colours are 40% off each, or 60% off when they take every colour
// still unowned, for 24 hours. The API (infra lib/ColourSetOffer.ts) decides
// who qualifies and what it costs; this mirrors its price so the prompt shows
// what will be charged, and the purchase sends it as expectedAmount.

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

// The pattern's offer, if it is open now and has colours left.
export function openColourSetOffer(
  offers: readonly ColourSetOffer[],
  patternName: string,
  now: number = Date.now(),
): ColourSetOfferInfo | null {
  const offer = offers.find((o) => o.patternName === patternName);
  if (offer === undefined || offer.remaining.length === 0) return null;
  const expiresAt = Date.parse(offer.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;
  return { ...offer, expiresAt };
}

// The signed-in player's open offers, read once per page: a purchase reloads
// the page, and an offer that ends is dropped by openColourSetOffer's clock
// check. Signed out (or a failed read): none, and no request for them.
let loaded: Promise<ColourSetOffer[]> | null = null;

export function loadColourSetOffers(): Promise<ColourSetOffer[]> {
  loaded ??= (async () => {
    if ((await getUserMe()) === false) return [];
    return (await fetchColourSetOffers()) || [];
  })();
  return loaded;
}

/** For tests: forget the offers read so far. */
export function resetColourSetOffers(): void {
  loaded = null;
}
