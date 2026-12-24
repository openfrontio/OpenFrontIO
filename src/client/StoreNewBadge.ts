import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import type { ReactiveController, ReactiveControllerHost } from "lit";
import { type CardItem, cardStoreItems } from "./components/card/CardItems";
import {
  fetchCosmetics,
  newUntilMs,
  resolveCosmetics,
  type ResolvedCosmetic,
} from "./Cosmetics";
import { getCachedCosmetics } from "./CosmeticsCache";
import { COSMETICS_CHANGED } from "./Experiments";
import { storeGroups } from "./FeaturedPicks";
import { serverNow } from "./ServerClock";
import { availableAt } from "./StoreAvailability";
import { seasonalOf } from "./StoreSeasonal";
import { storePurchasables } from "./StoreSellable";
import { storeItemKey } from "./tracking/StoreTracking";
import { lastUserMeResponse } from "./UserMeBroadcast";

// The red "NEW" over the Store nav link. Unlike Scenarios' (once ever), it
// comes back whenever the store has something the player hasn't seen yet.
// Homepage code: the nav bars use it, so it never imports the Store itself.
//
// What is seen is recorded per appearance, not per item: an item's run as
// new (`<key>@<newUntil>`) or its place in one season's row
// (`<key>@<until>`). Each mark keeps the instant its appearance ends and is
// dropped after it, so the record needs no catalog to stay small, a tab
// holding an older catalog can't erase a newer tab's marks (writes are
// merged), and an item back in a later season, or new again, earns NEW
// again.

/** localStorage: `{ "<key>@<end>": endMs }`, one entry per seen appearance. */
export const STORE_NEW_SEEN_KEY = "store-new-seen";

/**
 * Dispatched on document when the store marks what it shows as seen; the
 * detail is the catalog it marked, so a nav bar holding an older one moves
 * onto it.
 */
export const STORE_NEW_SEEN = "store-new-seen";

/** One appearance that can earn NEW: the mark that sees it, and when it ends. */
interface Appearance {
  mark: string;
  until: number;
}

/** The card items the Card tab sells that are on sale now, by store key. */
function cardItemsOnSale(
  cosmetics: Cosmetics,
  now: number,
): { key: string; item: CardItem }[] {
  return cardStoreItems(cosmetics)
    .filter(({ item }) => availableAt(item, now))
    .map(({ type, item }) => ({ key: `${type}:${item.name}`, item }));
}

/**
 * The appearances among `items` and the card items the Card tab sells
 * (less `ownedCards`): each new item's run as new, and each of the running
 * season's keys among them. Only the item types the store lists as new
 * count (New's skins, flags, crowns, effects and bundles, and the Card
 * tab's items); a currency pack or a subscription never shows as new.
 */
function appearances(
  cosmetics: Cosmetics,
  items: readonly ResolvedCosmetic[],
  ownedCards: ReadonlySet<string>,
  now: number,
): Appearance[] {
  const out: Appearance[] = [];
  const listed = new Set<string>();
  const add = (key: string, cosmetic: unknown) => {
    listed.add(key);
    const until = newUntilMs(cosmetic);
    if (until === null || until <= now) return;
    const newUntil = (cosmetic as { newUntil: string }).newUntil;
    out.push({ mark: `${key}@${newUntil}`, until });
  };
  for (const group of storeGroups(items)) {
    for (const resolved of group) {
      add(storeItemKey(resolved.key), resolved.cosmetic);
    }
  }
  for (const { key, item } of cardItemsOnSale(cosmetics, now)) {
    if (!ownedCards.has(key)) add(key, item);
  }
  const seasonal = seasonalOf(cosmetics, now);
  if (seasonal !== null) {
    const until = Date.parse(seasonal.until);
    for (const key of seasonal.keys) {
      if (listed.has(key))
        out.push({ mark: `${key}@${seasonal.until}`, until });
    }
  }
  return out;
}

/**
 * The rule, in one place: what earns the NEW. Every item the player can buy
 * that the store lists as new (`newUntil` still ahead), card items
 * included, and every key of the running seasonal block the player can buy.
 */
function shownAppearances(
  cosmetics: Cosmetics,
  userMe: UserMeResponse | false,
  now: number,
): { appearances: Appearance[]; windowEnds: number[] } {
  const items = storePurchasables(cosmetics, userMe, null, null).filter(
    (resolved) => availableAt(resolved.cosmetic, now),
  );
  // A card item the player holds (its flare) isn't for sale to them.
  const ownedCards = new Set(
    userMe === false ? [] : (userMe.player.flares ?? []),
  );
  // When an item leaves the store, what counts changes too.
  const windowEnds = [
    ...items.map((resolved) => resolved.cosmetic),
    ...cardItemsOnSale(cosmetics, now).map(({ item }) => item),
  ]
    .map((cosmetic) =>
      Date.parse(
        (cosmetic as { availableUntil?: string } | null)?.availableUntil ?? "",
      ),
    )
    .filter((at) => Number.isFinite(at) && at > now);
  return {
    appearances: appearances(cosmetics, items, ownedCards, now),
    windowEnds,
  };
}

/** The store keys that earn NEW now, seen or not. Sorted. */
export function storeNewKeys(
  cosmetics: Cosmetics | null,
  userMe: UserMeResponse | false,
  now: number,
): string[] {
  if (cosmetics === null) return [];
  const keys = shownAppearances(cosmetics, userMe, now).appearances.map(
    (appearance) => appearance.mark.slice(0, appearance.mark.lastIndexOf("@")),
  );
  return [...new Set(keys)].sort();
}

// ---- The seen record ----

type SeenRecord = ReadonlyMap<string, number>;

/** Seen in this page, when storage wouldn't keep it (blocked or full). */
let seenUnsaved: SeenRecord | null = null;
// Bumped whenever the record may have changed (here or in another tab), so
// reads between changes come from memory.
let seenVersion = 0;
let seenCache: { version: number; seen: SeenRecord } | null = null;

/**
 * The stored record, fresh from storage. The first format (a bare array of
 * keys) said nothing about when each mark ends: its marks are read as
 * ended.
 */
function loadSeen(): Map<string, number> {
  const seen = new Map<string, number>();
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(STORE_NEW_SEEN_KEY) ?? "{}",
    );
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
    ) {
      for (const [mark, until] of Object.entries(parsed)) {
        if (typeof until === "number" && Number.isFinite(until)) {
          seen.set(mark, until);
        }
      }
    }
  } catch {
    // Unreadable: nothing seen.
  }
  return seen;
}

function readSeen(): SeenRecord {
  if (seenUnsaved !== null) return seenUnsaved;
  if (seenCache?.version === seenVersion) return seenCache.seen;
  const seen = loadSeen();
  seenCache = { version: seenVersion, seen };
  return seen;
}

// Another tab opened the store.
window.addEventListener("storage", (event) => {
  if (event.key === STORE_NEW_SEEN_KEY) seenVersion++;
});

// ---- The badge ----

interface BadgeState {
  shown: boolean;
  /** The next instant the answer can change by itself, or Infinity. */
  nextChange: number;
}

// The last answer, kept while its inputs hold and until the next instant
// it can change by itself (an item stops being new or leaves the store, the
// season ends): a nav render doesn't resolve the catalog again.
let stateCache: {
  cosmetics: Cosmetics | null;
  userMe: UserMeResponse | false;
  version: number;
  unsaved: SeenRecord | null;
  state: BadgeState;
} | null = null;

/** Whether the Store link shows NEW, and when that next changes by itself. */
export function storeNewBadgeState(
  cosmetics: Cosmetics | null,
  userMe: UserMeResponse | false,
  now: number = serverNow(),
): BadgeState {
  const cached = stateCache;
  if (
    cached !== null &&
    cached.cosmetics === cosmetics &&
    cached.userMe === userMe &&
    cached.version === seenVersion &&
    cached.unsaved === seenUnsaved &&
    now < cached.state.nextChange
  ) {
    return cached.state;
  }
  let state: BadgeState = { shown: false, nextChange: Infinity };
  if (cosmetics !== null) {
    const seen = readSeen();
    const { appearances: current, windowEnds } = shownAppearances(
      cosmetics,
      userMe,
      now,
    );
    state = {
      shown: current.some(
        (appearance) => (seen.get(appearance.mark) ?? 0) <= now,
      ),
      nextChange: Math.min(
        ...current.map((appearance) => appearance.until),
        ...windowEnds,
      ),
    };
  }
  stateCache = {
    cosmetics,
    userMe,
    version: seenVersion,
    unsaved: seenUnsaved,
    state,
  };
  return state;
}

/** Whether the Store link shows NEW: something in the rule not yet seen. */
export function storeNewBadgeShown(
  cosmetics: Cosmetics | null,
  userMe: UserMeResponse | false,
  now: number = serverNow(),
): boolean {
  return storeNewBadgeState(cosmetics, userMe, now).shown;
}

/**
 * The store opened: every appearance in its catalog is seen, owned items
 * included, so a signed-in open also covers what the same player sees
 * signed out. Merged into what storage holds now (another tab's marks
 * survive), and marks whose appearance has ended are dropped.
 */
export function markStoreNewSeen(
  cosmetics: Cosmetics | null,
  now: number = serverNow(),
): void {
  if (cosmetics === null) return;
  const marks = appearances(
    cosmetics,
    resolveCosmetics(cosmetics, false, null),
    new Set(),
    now,
  );
  const stored = seenUnsaved !== null ? new Map(seenUnsaved) : loadSeen();
  const next = new Map<string, number>();
  for (const [mark, until] of stored) if (until > now) next.set(mark, until);
  let added = false;
  for (const { mark, until } of marks) {
    if (next.get(mark) !== until) added = true;
    next.set(mark, until);
  }
  if (added || next.size !== stored.size) {
    try {
      localStorage.setItem(
        STORE_NEW_SEEN_KEY,
        JSON.stringify(Object.fromEntries(next)),
      );
      seenUnsaved = null;
    } catch {
      // Not kept for next time, but cleared for now.
      seenUnsaved = next;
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
  stateCache = null;
  seenVersion++;
}

// A timer is capped (setTimeout's limit is about 24.8 days); a far deadline
// is re-armed when the capped one fires.
const MAX_TIMER_MS = 86_400_000;

/**
 * Keeps a nav bar's Store NEW current. Reads the latest shared catalog (the
 * homepage fetches it anyway, so no request of its own; the store's own
 * refetches land there too), and re-renders its host when the catalog or
 * the account changes, the store is opened here or in another tab, or an
 * appearance ends.
 */
export class StoreNewBadgeController implements ReactiveController {
  private cosmetics: Cosmetics | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerAt = Infinity;

  constructor(private host: ReactiveControllerHost) {
    host.addController(this);
  }

  hostConnected() {
    void fetchCosmetics().then((cosmetics) => {
      if (cosmetics !== null) this.cosmetics = cosmetics;
      this.refresh();
    });
    document.addEventListener(COSMETICS_CHANGED, this.adopt);
    document.addEventListener(STORE_NEW_SEEN, this.adopt);
    document.addEventListener("userMeResponse", this.refresh);
    window.addEventListener("storage", this.onStorage);
  }

  hostDisconnected() {
    document.removeEventListener(COSMETICS_CHANGED, this.adopt);
    document.removeEventListener(STORE_NEW_SEEN, this.adopt);
    document.removeEventListener("userMeResponse", this.refresh);
    window.removeEventListener("storage", this.onStorage);
    this.clearTimer();
  }

  /** Whether the Store link shows NEW now. Arms the next change's update. */
  shown(): boolean {
    const now = serverNow();
    const state = storeNewBadgeState(
      getCachedCosmetics() ?? this.cosmetics,
      lastUserMeResponse()?.response ?? false,
      now,
    );
    this.arm(state.nextChange, now);
    return state.shown;
  }

  private arm(at: number, now: number) {
    if (at === this.timerAt && this.timer !== null) return;
    this.clearTimer();
    if (!Number.isFinite(at)) return;
    this.timerAt = at;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.timerAt = Infinity;
        this.refresh();
      },
      // Just past the instant, so the answer read then has moved on.
      Math.min(Math.max(at - now, 0) + 1, MAX_TIMER_MS),
    );
  }

  private clearTimer() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.timerAt = Infinity;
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
