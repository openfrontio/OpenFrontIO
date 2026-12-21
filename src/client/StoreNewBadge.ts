import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import type { ReactiveControllerHost } from "lit";
import { fetchCosmetics, isNew } from "./Cosmetics";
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

/** localStorage: a JSON array of the store keys seen when the store last opened. */
export const STORE_NEW_SEEN_KEY = "store-new-seen";

/** Dispatched on document when the store marks what it shows as seen. */
export const STORE_NEW_SEEN = "store-new-seen";

/**
 * The rule, in one place: what can earn the NEW. Every item the player can
 * buy that is new (`newUntil` still ahead), and every key of the running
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

/** Seen in this page, when storage wouldn't keep it (blocked or full). */
let seenUnsaved: ReadonlySet<string> | null = null;

function readSeen(): ReadonlySet<string> {
  if (seenUnsaved !== null) return seenUnsaved;
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(STORE_NEW_SEEN_KEY) ?? "[]",
    );
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((key): key is string => typeof key === "string")
        : [],
    );
  } catch {
    return new Set();
  }
}

/** Whether the Store link shows NEW: something in the rule not yet seen. */
export function storeNewBadgeShown(
  cosmetics: Cosmetics | null,
  userMe: UserMeResponse | false,
  now: number = serverNow(),
): boolean {
  const seen = readSeen();
  return storeNewKeys(cosmetics, userMe, now).some((key) => !seen.has(key));
}

/**
 * The store opened: everything the rule picks now is seen. Only those keys
 * are kept, so the list never grows past what is current; an item that
 * becomes new or seasonal again later shows NEW again.
 */
export function markStoreNewSeen(
  cosmetics: Cosmetics | null,
  userMe: UserMeResponse | false,
  now: number = serverNow(),
): void {
  if (cosmetics === null) return;
  const keys = storeNewKeys(cosmetics, userMe, now);
  const seen = readSeen();
  if (keys.length === seen.size && keys.every((key) => seen.has(key))) return;
  try {
    localStorage.setItem(STORE_NEW_SEEN_KEY, JSON.stringify(keys));
    seenUnsaved = null;
  } catch {
    // Not kept for next time, but cleared for now.
    seenUnsaved = new Set(keys);
  }
  document.dispatchEvent(new Event(STORE_NEW_SEEN));
}

/** Tests only: forget what this page saw without storage. */
export function resetStoreNewSeenForTest(): void {
  seenUnsaved = null;
}

/**
 * Keeps a nav bar's Store NEW current: reads the cached catalog (the
 * homepage fetches it anyway, so no request of its own), and re-renders its
 * host when the catalog or the account changes, or the store is opened here
 * or in another tab.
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
        on(document, COSMETICS_CHANGED, this.onCosmeticsChanged),
        on(document, STORE_NEW_SEEN, this.refresh),
        on(document, "userMeResponse", this.refresh),
        on(window, "storage", this.onStorage),
      );
    });
  }

  /** Whether the Store link shows NEW now. */
  shown(): boolean {
    return storeNewBadgeShown(
      this.cosmetics,
      lastUserMeResponse()?.response ?? false,
    );
  }

  private refresh = () => this.host.requestUpdate();

  private onCosmeticsChanged = (event: Event) => {
    this.cosmetics = (event as CustomEvent<Cosmetics>).detail ?? this.cosmetics;
    this.refresh();
  };

  private onStorage = (event: StorageEvent) => {
    if (event.key === STORE_NEW_SEEN_KEY) this.refresh();
  };
}
