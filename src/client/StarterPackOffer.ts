import type { StarterPackView } from "./StarterPack";

// The starter pack offer that pops out on its own (OPE-1091): once after a
// player's first single-player win, and on the homepage during their first
// few games. The store shows the pack anyway; this only decides when to put
// it in front of a new player, and remembers on this device that it did.
//
// Storage is per device, so a player on a new device can see it again; the
// pack itself still refuses anyone who owns an item (starterPackView), which
// is the check that matters. A session that showed one never shows another,
// even when storage can't be written.

export type OfferTrigger = "win" | "home";

export interface OfferMemory {
  winShown: boolean;
  homeShows: number;
  lastHomeAt: number;
}

export const STARTER_OFFER_KEY = "starterPackOffer";

/** The home offer's games-played window, inclusive. */
export const HOME_OFFER_MIN_GAMES = 2;
export const HOME_OFFER_MAX_GAMES = 5;
/** How many times the home offer may ever show on one device. */
export const HOME_OFFER_MAX_SHOWS = 2;
export const HOME_OFFER_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** How long the win screen shows on its own before the offer opens. */
export const WIN_OFFER_DELAY_MS = 1500;

const NEVER: OfferMemory = { winShown: false, homeShows: 0, lastHomeAt: 0 };

let shownThisSession = false;

type Reader = Pick<Storage, "getItem">;
type ReadWriter = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): ReadWriter | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** What this device remembers. Anything unreadable reads as never shown. */
export function readOfferMemory(
  storage: Reader | null = defaultStorage(),
): OfferMemory {
  let raw: unknown;
  try {
    const text = storage?.getItem(STARTER_OFFER_KEY) ?? null;
    if (text === null) return { ...NEVER };
    raw = JSON.parse(text);
  } catch {
    return { ...NEVER };
  }
  if (typeof raw !== "object" || raw === null) return { ...NEVER };
  const r = raw as Record<string, unknown>;
  const count = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
  return {
    winShown: r.winShown === true,
    homeShows: count(r.homeShows),
    lastHomeAt: count(r.lastHomeAt),
  };
}

/** Note that the offer opened. Never throws. */
export function recordOfferShown(
  trigger: OfferTrigger,
  now: number,
  storage: ReadWriter | null = defaultStorage(),
): void {
  shownThisSession = true;
  const memory = readOfferMemory(storage);
  const next: OfferMemory =
    trigger === "win"
      ? { ...memory, winShown: true }
      : { ...memory, homeShows: memory.homeShows + 1, lastHomeAt: now };
  try {
    storage?.setItem(STARTER_OFFER_KEY, JSON.stringify(next));
  } catch {
    // Full or blocked storage: the session flag still stops a repeat.
  }
}

export function offerShownThisSession(): boolean {
  return shownThisSession;
}

export function resetOfferSessionForTest(): void {
  shownThisSession = false;
}

/** Whether the trigger is owed now, before asking whether it can be bought. */
export function starterOfferDue(
  trigger: OfferTrigger,
  p: {
    memory: OfferMemory;
    now: number;
    gamesPlayed: number;
    isSingleplayerWin: boolean;
  },
): boolean {
  if (shownThisSession) return false;
  if (trigger === "win") return p.isSingleplayerWin && !p.memory.winShown;
  return (
    p.gamesPlayed >= HOME_OFFER_MIN_GAMES &&
    p.gamesPlayed <= HOME_OFFER_MAX_GAMES &&
    p.memory.homeShows < HOME_OFFER_MAX_SHOWS &&
    p.now - p.memory.lastHomeAt >= HOME_OFFER_INTERVAL_MS
  );
}

/**
 * Whether this player may be shown the offer at all: the pack can be bought
 * now, and nothing rules a promotion out. Steam players can turn store
 * promotions off (Promotions.ts); iframes and game portals get no shopping.
 */
export function starterOfferEligible(p: {
  view: StarterPackView | null;
  promotionsHidden: boolean;
  inIframe: boolean;
  onGamePortal: boolean;
}): p is typeof p & { view: StarterPackView } {
  return (
    p.view?.state === "buyable" &&
    !p.promotionsHidden &&
    !p.inIframe &&
    !p.onGamePortal
  );
}
