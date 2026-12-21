import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import type { ReactiveControllerHost } from "lit";
import { fetchCosmetics, isNew, resolveCosmetics } from "./Cosmetics";
import { getCachedCosmetics } from "./CosmeticsCache";
import { COSMETICS_CHANGED } from "./Experiments";
import { all, on, whileConnected } from "./Lifecycle";
import { serverNow } from "./ServerClock";
import { availableAt } from "./StoreAvailability";
import { seasonalOf } from "./StoreSeasonal";
import { storePurchasables } from "./StoreSellable";
import { storeItemKey } from "./StoreTracking";
import { lastUserMeResponse } from "./UserMeBroadcast";

// The red "NEW" over the Store nav link. Unlike Scenarios' (once ever), it
// comes back whenever the store has something the player hasn't seen yet.
// Homepage code: the nav bars use it, so it never imports the Store itself.

/** localStorage: a JSON array of the new and seasonal store keys seen so far. */
export const STORE_NEW_SEEN_KEY = "store-new-seen";

/**
 * Dispatched on document when the store marks what it shows as seen; the
 * detail is the catalog it marked, so a nav bar holding an older one moves
 * onto it.
 */
export const STORE_NEW_SEEN = "store-new-seen";

/**
 * The rule, in one place: what earns the NEW. Every item the player can buy
 * that is new (`newUntil` still ahead), and every key of the running
 * seasonal block the player can buy. Store keys, sorted.
 */
export function storeNewKeys(
  cosmetics: Cosmetics | null,
  userMe: UserMeResponse | false,
  now: number,
): string[] {
  if (cosmetics === null) return [];
  const items = storePurchasables(cosmetics, userMe, null, null).filter(
    (resolved) => availableAt(resolved.cosmetic, now),
  );
  const keys = new Set<string>();
  for (const resolved of items) {
    if (isNew(resolved.cosmetic, now)) keys.add(storeItemKey(resolved.key));
  }
  const seasonal = seasonalOf(cosmetics, now);
  if (seasonal !== null) {
    const listed = new Set(items.map((resolved) => storeItemKey(resolved.key)));
    for (const key of seasonal.keys) if (listed.has(key)) keys.add(key);
  }
  return [...keys].sort();
}

/**
 * Every key the rule could pick from this catalog for anyone: new or
 * seasonal, owned or not. What opening the store marks seen, so a signed-in
 * open also covers what the same player sees signed out.
 */
function candidateKeys(cosmetics: Cosmetics, now: number): Set<string> {
  const keys = new Set<string>();
  for (const resolved of resolveCosmetics(cosmetics, false, null)) {
    if (isNew(resolved.cosmetic, now)) keys.add(storeItemKey(resolved.key));
  }
  for (const key of seasonalOf(cosmetics, now)?.keys ?? []) keys.add(key);
  return keys;
}

/** Seen in this page, when storage wouldn't keep it (blocked or full). */
let seenUnsaved: ReadonlySet<string> | null = null;
// Bumped whenever the seen set may have changed (here or in another tab),
// so reads between changes come from memory.
let seenVersion = 0;
let seenCache: { version: number; seen: ReadonlySet<string> } | null = null;

function readSeen(): ReadonlySet<string> {
  if (seenUnsaved !== null) return seenUnsaved;
  if (seenCache?.version === seenVersion) return seenCache.seen;
  let seen: ReadonlySet<string>;
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(STORE_NEW_SEEN_KEY) ?? "[]",
    );
    seen = new Set(
      Array.isArray(parsed)
        ? parsed.filter((key): key is string => typeof key === "string")
        : [],
    );
  } catch {
    seen = new Set();
  }
  seenCache = { version: seenVersion, seen };
  return seen;
}

// Another tab opened the store.
window.addEventListener("storage", (event) => {
  if (event.key === STORE_NEW_SEEN_KEY) seenVersion++;
});

// The last answer, kept while its inputs hold: a nav render doesn't
// resolve the catalog again. The clock enters by the minute, for items
// whose newUntil passes.
let shownCache: {
  cosmetics: Cosmetics | null;
  userMe: UserMeResponse | false;
  version: number;
  minute: number;
  shown: boolean;
} | null = null;

/** Whether the Store link shows NEW: something in the rule not yet seen. */
export function storeNewBadgeShown(
  cosmetics: Cosmetics | null,
  userMe: UserMeResponse | false,
  now: number = serverNow(),
): boolean {
  const minute = Math.floor(now / 60_000);
  const cached = shownCache;
  if (
    cached !== null &&
    cached.cosmetics === cosmetics &&
    cached.userMe === userMe &&
    cached.version === seenVersion &&
    cached.minute === minute &&
    seenUnsaved === null
  ) {
    return cached.shown;
  }
  const seen = readSeen();
  const shown = storeNewKeys(cosmetics, userMe, now).some(
    (key) => !seen.has(key),
  );
  shownCache = { cosmetics, userMe, version: seenVersion, minute, shown };
  return shown;
}

/**
 * The store opened: every new or seasonal key of its catalog is seen, for
 * this account and any other view of it. The seen set only keeps keys the
 * catalog still has as new or seasonal, so it never grows past what is
 * current; an item that becomes new or seasonal again later shows NEW again.
 */
export function markStoreNewSeen(
  cosmetics: Cosmetics | null,
  now: number = serverNow(),
): void {
  if (cosmetics === null) return;
  const candidates = candidateKeys(cosmetics, now);
  const seen = readSeen();
  // What is still current of the old set, plus everything current now.
  const next = [
    ...new Set([
      ...[...seen].filter((key) => candidates.has(key)),
      ...candidates,
    ]),
  ].sort();
  const same = next.length === seen.size && next.every((key) => seen.has(key));
  if (!same) {
    try {
      localStorage.setItem(STORE_NEW_SEEN_KEY, JSON.stringify(next));
      seenUnsaved = null;
    } catch {
      // Not kept for next time, but cleared for now.
      seenUnsaved = new Set(next);
    }
    seenVersion++;
  }
  document.dispatchEvent(
    new CustomEvent<Cosmetics>(STORE_NEW_SEEN, { detail: cosmetics }),
  );
}

/** Tests only: forget what this page saw and computed. */
export function resetStoreNewSeenForTest(): void {
  seenUnsaved = null;
  seenCache = null;
  shownCache = null;
  seenVersion++;
}

/**
 * Keeps a nav bar's Store NEW current. Reads the latest shared catalog (the
 * homepage fetches it anyway, so no request of its own; the store's own
 * refetches land there too), and re-renders its host when the catalog or
 * the account changes, or the store is opened here or in another tab.
 */
export class StoreNewBadgeController {
  private cosmetics: Cosmetics | null = null;

  constructor(private host: ReactiveControllerHost) {
    whileConnected(host, () => {
      void fetchCosmetics().then((cosmetics) => {
        if (cosmetics !== null) this.cosmetics = cosmetics;
        this.refresh();
      });
      return all(
        on(document, COSMETICS_CHANGED, this.adopt),
        on(document, STORE_NEW_SEEN, this.adopt),
        on(document, "userMeResponse", this.refresh),
        on(window, "storage", this.onStorage),
      );
    });
  }

  /** Whether the Store link shows NEW now. */
  shown(): boolean {
    return storeNewBadgeShown(
      getCachedCosmetics() ?? this.cosmetics,
      lastUserMeResponse()?.response ?? false,
    );
  }

  private refresh = () => this.host.requestUpdate();

  /** A newer catalog: the one just announced, or the one the store marked. */
  private adopt = (event: Event) => {
    this.cosmetics = (event as CustomEvent<Cosmetics>).detail ?? this.cosmetics;
    this.refresh();
  };

  private onStorage = (event: StorageEvent) => {
    if (event.key === STORE_NEW_SEEN_KEY) this.refresh();
  };
}
