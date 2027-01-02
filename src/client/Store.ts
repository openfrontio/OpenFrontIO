import {
  type ExperimentAssignment,
  paidSubscriptionOf,
  StorePlacement,
  StorePlacementFeaturedSection,
  StorePlacementFeaturedSectionSchema,
  StorePlacementSubTab,
  StorePlacementTab,
  StorePlacementTabSchema,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import {
  CosmeticPack,
  Cosmetics,
  Pattern,
  Product,
  type SeasonalSeason,
  type SeasonBlock,
  Subscription,
} from "@openfront/shared/CosmeticSchemas";
import type { LevelBadge } from "@openfront/shared/LevelBadgeWire";
import type { LitElement, PropertyValues, TemplateResult } from "lit";
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { CATALOG_END_JITTER_MS, CatalogEndRefetch } from "./CatalogEndRefetch";
import { BaseModal } from "./components/BaseModal";
import { cardStoreItems, isCardItemType } from "./components/card/CardItems";
import "./components/card/CardStoreGrid";
import type { CardStoreGrid } from "./components/card/CardStoreGrid";
import "./components/ColourSetOfferBadge";
import "./components/CosmeticCard";
import type { CosmeticCard } from "./components/CosmeticCard";
import {
  cosmeticDisplayName,
  cosmeticRarity,
  cosmeticSelectionLabel,
} from "./components/CosmeticPresentation";
import { isPreviewableCosmetic } from "./components/CosmeticPreviewBubble";
import "./components/CosmeticPreviewModal";
import "./components/CurrencyDisplay";
import "./components/CustomCurrencyCard";
import "./components/EffectsGrid";
import type { InlineCheckout } from "./components/InlineCheckout";
import "./components/NotLoggedInWarning";
import "./components/PackContentsDialog";
import { ProgressiveList } from "./components/ProgressiveList";
import "./components/SaleCountdown";
import { alignPurchaseRows } from "./components/PurchaseButton";
import {
  flashSaleItemName,
  runningSales,
  saleCoversEverything,
  salesPlayerCanBuy,
  visibleBannerSales,
} from "./components/SaleBanner";
import {
  type StarterPackCard,
  starterPackCardView,
} from "./components/StarterPackCard";
import "./components/TribesPanel";
import { modalHeader } from "./components/ui/ModalHeader";
import {
  activeSale,
  announceCatalog,
  newUntilMs,
  fetchCosmetics,
  cosmeticsCacheIsStale,
  getCachedCosmetics,
  invalidateCosmetics,
  refreshStaleCosmetics,
  findPackItem,
  groupCosmeticVariants,
  isStarterPack,
  ownedPackItems,
  purchaseCosmetic,
  resolveCosmetics,
  ResolvedCosmetic,
} from "./Cosmetics";
import { isIosAppShell } from "./DesktopShell";
import { matchesStoreItem } from "./EquippedCosmetics";
import {
  COSMETICS_CHANGED,
  exposureWatcher,
  recordExposure,
  uiAssignment,
} from "./Experiments";
import {
  featuredSections,
  type FeaturedSections,
  flashGroup,
  type Group,
  groupIsNew,
  newOrSaleGroups,
  saleFirst,
  type TodayLists,
} from "./FeaturedPicks";
import { all, on, whileConnected } from "./Lifecycle";
import { modalRouter } from "./ModalRouter";
import {
  fetchPlayPrices,
  priceStringToCents,
  reportPendingSteamAuthorizations,
  sellsOnlyThroughPlay,
} from "./Payments";
import { PURCHASE_REFUSED } from "./PurchaseRefused";
import {
  serverClockMovedFrom,
  serverClockOffset,
  serverNow,
} from "./ServerClock";
import { type PricedItem, shownPrice } from "./ShownPrice";
import { starterPackView, type StarterPackView } from "./StarterPack";
import {
  availableAt,
  catalogInstants,
  isSeasonItem,
  lastChanceUntil,
  seasonEnded,
  seasonPeriodKey,
  seasonRunning,
} from "./StoreAvailability";
import { markStoreNewSeen } from "./StoreNewBadge";
import {
  seasonalGroups,
  seasonalHeadingKey,
  seasonalOf,
} from "./StoreSeasonal";
import {
  playPrice,
  playProductIds,
  sellable,
  storePurchasables,
} from "./StoreSellable";
import {
  inNewView,
  isFreshNew,
  leaversMayReturn,
  leavingGroups,
  newViewGroups,
  swapBand,
  swapEnded,
  swapOf,
  swapPeriodKey,
  swapSignature,
} from "./StoreSwap";
import {
  CUSTOM_AMOUNT_ITEM_KEY,
  StoreTracker,
  storeOpenSource,
} from "./tracking/StoreTracking";
import { lastUserMeResponse } from "./UserMeBroadcast";
import type { UsernameInput } from "./UsernameInput";
import { translateText } from "./Utils";

// Matches the API's formatting of `product.price`, so a tier priced from its
// own cents reads the same as one priced from its Stripe listing.
const usdFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

function formatUsdCents(cents: number): string {
  return usdFormatter.format(cents / 100);
}

/** The ui test whose treatment shows Featured as tiles (infra docs/ui-experiments.md). */
const FEATURED_LAYOUT_TEST = "store_featured_layout";
/** Daily picks shown on the tiled Featured tab. */
const DAILY_PICKS = 4;
/** Columns in the tiled New row from lg up (phones scroll the rest). */
const NEW_COLUMNS = 3;
/** The tiled On sale row: one desktop row of four (New's twins aside). */
const SALE_TILES = 4;
/** Below this many rows, the plain Featured layout adds Daily picks. */
const FEATURED_FULL_ROWS = 2;

/** The keys of every item in some groups. */
/** Featured's sections as the store draws them: with the running season. */
type StoreFeaturedSections = FeaturedSections & {
  season: SeasonalSeason | null;
  seasonalAll: Group[];
};

function keysIn(groups: readonly Group[]): Set<string> {
  return new Set(groups.flatMap((group) => group.map((item) => item.key)));
}

/** When the day's picks change: the next UTC midnight. */
function nextUtcMidnight(): string {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
  ).toISOString();
}

/** An item's place in a day's picks: FNV-1a of the date and its key. */
export function dailyRank(day: string, key: string): number {
  let hash = 2166136261;
  for (const ch of `${day}:${key}`) {
    hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
  }
  return hash >>> 0;
}

// The store's tabs are the placement schema's, plus Featured: a tab the store
// analytics API would reject cannot be added here without failing typecheck.
// Featured is placed by its own kind and section, never as a tab.
type StoreTab = StorePlacementTab | "featured";

/** A tab that is placed as `{ kind: "tab" }`; Featured is not one. */
function isStoreTab(key: string): key is StorePlacementTab {
  return (StorePlacementTabSchema.options as readonly string[]).includes(key);
}

function isFeaturedSection(
  key: string | undefined,
): key is StorePlacementFeaturedSection {
  return (
    key !== undefined &&
    (StorePlacementFeaturedSectionSchema.options as readonly string[]).includes(
      key,
    )
  );
}

// The flash deal's card wherever the store shows it, for the store experiment
// exposure: the On sale tab's hero, or Featured's deal hero (which is placed
// as featured/deal, not flash, so it carries a marker of its own). Not the
// deal slot's owned strip or rollover placeholder, which show no price.
const FLASH_EXPOSURE_SELECTOR = "[data-store-flash], [data-featured-deal-hero]";

// The colour-set badge in a flash hero, under its buy button. Hidden while
// it renders nothing (no open offer), so it adds no gap.
const HERO_BADGE_CLASS = "block w-full max-w-xs empty:hidden";

// How many cards a Featured row holds: one row at every width, 2 cards on
// phones, 3 from Tailwind's sm and 4 from its xl. Without matchMedia, 4.
const FEATURED_ROW_SM = "(min-width: 40rem)";
const FEATURED_ROW_XL = "(min-width: 80rem)";

function featuredRowLength(): number {
  if (typeof window.matchMedia !== "function") return 4;
  if (window.matchMedia(FEATURED_ROW_XL).matches) return 4;
  return window.matchMedia(FEATURED_ROW_SM).matches ? 3 : 2;
}

/** The local time of a deal's end, as GameHistoryDates formats times. */
function localTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** A season's or last chance's end, in local time: "Mon, 1 Feb, 01:00". */
function localDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** The next swap's local day and time, for the swap clock: "Mon 01:00". */
function localSwapTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// "new" and "sale" list every new or discounted skin, flag, crown, effect and
// bundle; each tab shows only while something is new or on sale. "leaving"
// lists the swap's announced leavers, and is decided once per open (UX§2.3).
const COSMETICS_SUB_TABS = [
  "new",
  "sale",
  "leaving",
  "patterns",
  "flags",
  "crowns",
  "card",
] as const satisfies readonly StorePlacementSubTab[];
type CosmeticsSubTab = (typeof COSMETICS_SUB_TABS)[number];

/** Sub-tab holding the catalog item a store deep link points at. */
export function subTabForItem(itemKey: string): CosmeticsSubTab {
  if (itemKey.startsWith("crown:")) return "crowns";
  if (itemKey.startsWith("flag:")) return "flags";
  const type = itemKey.split(":")[0];
  // Held-back taunts aren't card item types here: their links open the
  // default.
  if (isCardItemType(type)) return "card";
  return "patterns";
}

interface StoreBrowserOptions {
  emptyTranslationKey: string;
  userHasSubscription?: boolean;
  trailingContent?: TemplateResult;
  gridClass?: string;
  cardClass?: string;
  previewSize?: "card" | "detail";
  emptyClass?: string;
  /** Off where a header already says when the items leave. */
  leavingFoot?: boolean;
}

// After a sale ends, how often and how many times the store refetches while
// the API's one-minute-cached catalog still lists it (8 x 15s = 2 minutes).
const SALE_END_RETRY_MS = 15_000;
const SALE_END_RETRIES = 8;

/** Whether the catalog still lists a sale whose end time has passed. */
function hasEndedSale(cosmetics: Cosmetics | null): boolean {
  const now = serverNow();
  return (cosmetics?.promotions ?? []).some(
    (sale) => new Date(sale.endsAt).getTime() <= now,
  );
}

export { saleCoversEverything };

@customElement("store-modal")
export class StoreModal extends BaseModal {
  protected routerName = "store";
  private cosmetics: Cosmetics | null = null;
  // In the Android app: Play's price for each product it sells, by product id.
  // Null when Play could not be asked, which lists no pack for real money.
  private playPrices: ReadonlyMap<string, string> | null = null;
  private affiliateCode: string | null = null;
  private userMeResponse: UserMeResponse | false = false;
  // `userMeResponse` starts at `false`, which is also what "no session" looks
  // like, so a tab that renders a sign-in prompt on `false` would show it to a
  // logged-in player for the whole window before Main's first userMeResponse
  // broadcast (a Steam ticket exchange on desktop). This distinguishes the
  // two: nothing is asserted about the session until it has actually settled.
  // Reactive on its own, unlike `userMeResponse`, so a settled no-session
  // result never waits on a slow catalog before it may say so.
  @state() private authSettled = false;
  private cosmeticsSubTab: CosmeticsSubTab = "patterns";

  /** The viewer's level badge, for the Card tab's large preview. */
  private cardBadge(): LevelBadge | null {
    const progress =
      this.userMeResponse === false
        ? null
        : this.userMeResponse.player.progress;
    return progress
      ? {
          level: progress.level,
          prestige: progress.prestige,
          legend: progress.legend,
        }
      : null;
  }
  // Item the URL asked for (`#modal=store&item=<key>`). Held until its group
  // is visible, then inspected so the store opens on that item.
  private requestedItem: string | null = null;
  private inspected: ResolvedCosmetic | null = null;
  private previewingCosmetic: ResolvedCosmetic | null = null;
  /**
   * The open preview came from the starter pack, so it offers no purchase:
   * buying one of the pack's items on its own would block the pack, which is
   * sold once and only to a player who owns none of them.
   */
  private previewFromStarterPack = false;
  private visibleGroups: readonly (readonly ResolvedCosmetic[])[] = [];
  /** The bundle whose contents dialog is open, if any. */
  private openedPack: ResolvedCosmetic | null = null;
  private readonly pages = new ProgressiveList(this);
  /**
   * Whether this open shows the Featured tab. Decided once, as the store
   * opens, so the tab row never changes under the player while it is open.
   * Hidden before the first open, so an inline store mounts on Packs.
   */
  private featuredVisible = false;
  /** Cards per Featured row at the current width; see featuredRowLength. */
  private featuredRowLength = 4;
  /** Set as the store opens; the first onOpen of that open consumes it. */
  private firstOnOpen = false;
  /**
   * The flash slot rolling over to its next item while Featured shows it:
   * the slot keeps the height it had (null if it wasn't rendered) and shows a
   * placeholder until the next deal arrives or the sale-end refetch stops.
   */
  private dealRollover: { height: number | null } | null = null;
  /** The flash promotion whose hero or strip Featured last rendered. */
  private shownFlashPromotionId: string | null = null;
  /** The New row Featured last selected, to drop items that stop being new. */
  private featuredNewGroups: readonly Group[] = [];
  /**
   * The player's arm in the store_featured_layout ui test, read as the store
   * opens so the layout never changes while it's open. Null (signed out,
   * Steam, not in the test, groups not loaded yet) shows control and sends no
   * exposure.
   */
  private featuredLayoutArm: ExperimentAssignment | null = null;
  /** Whether this open already sent the layout test's exposure. */
  private featuredLayoutExposed = false;
  /** An exposure request is in flight; don't send another meanwhile. */
  private featuredLayoutExposing = false;
  /** Redraws at UTC midnight, when Daily picks change. */
  private dailyPicksTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Whether this open shows the Season tab, and the Last chance tab; decided
   * once as the store opens, like Featured (UX§2.3). Never both: from the
   * season's lastChanceFrom, Last chance takes Season's place.
   */
  private seasonVisible = false;
  private lastChanceVisible = false;
  /**
   * Whether this open's Season and Last chance tabs were decided from a
   * catalog. A cold open (none in hand) decides once its first fetch lands.
   */
  private seasonDecided = false;
  /** A cold open's Season or Last chance link, held until that decision. */
  private wantedSeasonTab: "season" | "last_chance" | null = null;
  /** The tab that open landed on; the link moves it only from there. */
  private wantedSeasonFrom: string | null = null;
  /** onOpen calls still waiting for their catalog before deciding. */
  private openSettling = 0;
  /** The season in hand as this open began, to tell it ended while open. */
  private seasonAtOpen: SeasonBlock | null = null;
  /** Fires at the next season, window or catalog change; see scheduleCatalogEnd. */
  private catalogEndTimer: ReturnType<typeof setTimeout> | null = null;
  /** When catalogEndTimer is due (server clock). */
  private catalogEndAt = 0;
  /** The server clock offset catalogEndTimer was timed with. */
  private catalogEndOffset = 0;
  /** The season surface's height as it ended, which its placeholder keeps. */
  private seasonPlaceholderHeight: number | null = null;
  /** The swap surface's height as the swap came, which its placeholder keeps. */
  private swapPlaceholderHeight: number | null = null;
  /**
   * Whether this open shows Cosmetics → Leaving soon (UX§2.3): decided once,
   * from the open's first settled catalog, and kept for the whole open.
   */
  private leavingVisible = false;
  private leavingDecided = false;
  /**
   * The swap period this open saw while its swap was still ahead. When that
   * swap passes, the refetch keeps its jitter even if a render (rather than
   * the end timer) is first to notice, so open stores don't all ask at
   * 00:00:00. Cleared on close.
   */
  private swapSeenAhead: string | null = null;
  /** The same for the season's end. */
  private seasonSeenAhead: string | null = null;
  /** The refetch once part of the catalog has ended (UX§5.1). */
  private readonly catalogRefetch = new CatalogEndRefetch({
    load: async () => {
      invalidateCosmetics();
      const before = swapSignature(this.cosmetics);
      const fresh = await this.loadCatalog();
      // The lobby row and the banner show the shared catalog too: move them
      // (and an open bundle dialog) onto the new one. Not for a fetch that
      // failed or that a newer one overtook, nor for one that still brings
      // the old catalog (the API's cache): nothing changed for them.
      if (
        fresh !== null &&
        fresh === getCachedCosmetics() &&
        (this.catalogUpToDate() || swapSignature(fresh) !== before)
      ) {
        announceCatalog(fresh);
      }
      return fresh;
    },
    done: () => this.catalogUpToDate(),
    redraw: () => this.redrawForCatalogChange(),
    signature: () => swapSignature(this.cosmetics),
  });

  protected modalConfig() {
    if (this.affiliateCode) {
      // Affiliate mode: hide tabs, show only items associated with the code.
      return { showScrollToTop: true };
    }
    return {
      showScrollToTop: true,
      tabs: [
        ...(this.featuredVisible
          ? [
              {
                key: "featured" as const,
                label: translateText("store.featured"),
              },
            ]
          : []),
        ...(this.seasonVisible
          ? [
              {
                key: "season" as const,
                label: translateText("store.season_tab"),
              },
            ]
          : []),
        ...(this.lastChanceVisible
          ? [
              {
                key: "last_chance" as const,
                label: translateText("store.last_chance"),
              },
            ]
          : []),
        { key: "packs", label: translateText("store.packs") },
        { key: "subscriptions", label: translateText("store.subscriptions") },
        { key: "bundles", label: translateText("store.bundles") },
        { key: "cosmetics", label: translateText("store.cosmetics") },
        { key: "effects", label: translateText("store.effects") },
        { key: "tribes", label: translateText("store.tribes") },
      ] satisfies { key: StoreTab; label: string }[],
    };
  }

  /**
   * On a fresh open, seed the catalog from the module cache and decide
   * whether Featured shows, before BaseModal reads the tabs.
   */
  public open(args?: Record<string, unknown>): void {
    if (!this.isModalOpen) {
      // The shared cache is at least as new as the store's own copy, which
      // nothing updates while the store is closed.
      this.cosmetics = getCachedCosmetics() ?? this.cosmetics;
      this.featuredRowLength = featuredRowLength();
      // Today's Last chance section follows the Last chance tab.
      this.decideSeasonTabs();
      // With no catalog in hand, or a stale one onOpen will replace (a
      // season that started since it was cached), onOpen decides again once
      // its fetch lands, as Featured does below.
      this.seasonDecided = this.cosmetics !== null && !cosmeticsCacheIsStale();
      this.wantedSeasonTab = null;
      this.leavingVisible = false;
      this.leavingDecided = false;
      // Decide only from a catalog onOpen won't replace. With none in hand,
      // or one that is stale or still lists an ended sale (a deal may have
      // rolled over), Featured shows and waits for the refetch.
      this.featuredVisible =
        this.cosmetics === null ||
        cosmeticsCacheIsStale() ||
        hasEndedSale(this.cosmetics) ||
        this.featuredHasContent();
      this.firstOnOpen = true;
      this.featuredLayoutArm = uiAssignment(FEATURED_LAYOUT_TEST);
      this.featuredLayoutExposed = false;
    }
    // A Season link during the season's last chance opens Last chance.
    if (
      args?.tab === "season" &&
      !this.seasonVisible &&
      this.lastChanceVisible
    ) {
      args = { ...args, tab: "last_chance" };
    }
    super.open(args);
  }

  constructor() {
    super();
    whileConnected(this, () =>
      all(
        on(document, "userMeResponse", this.onUserMeEvent),
        on(document, PURCHASE_REFUSED, this.onPurchaseRefused),
        on(document, COSMETICS_CHANGED, this.onCosmeticsChanged),
        on(this, "open-cosmetic-preview", this.onOpenCosmeticPreview),
        ...(typeof window.matchMedia === "function"
          ? [FEATURED_ROW_SM, FEATURED_ROW_XL].map((query) =>
              on(window.matchMedia(query), "change", this.onRowLengthChange),
            )
          : []),
      ),
    );
  }

  /**
   * Season shows while the season runs (from its start to its
   * lastChanceFrom) and has an item the player can buy or owns. Last chance
   * shows otherwise, while something purchasable is in its last-chance
   * window. A cold open (no catalog in hand) shows neither.
   */
  private decideSeasonTabs(): void {
    const season = this.cosmetics?.season ?? null;
    this.seasonAtOpen = season;
    this.seasonVisible =
      this.cosmetics !== null &&
      seasonRunning(season, serverNow()) &&
      this.seasonItems().length > 0;
    this.lastChanceVisible =
      this.cosmetics !== null &&
      !this.seasonVisible &&
      this.lastChanceGroups("all").length > 0;
  }

  connectedCallback() {
    super.connectedCallback();
    // The store loads on demand, usually after Main's broadcast went out.
    const last = lastUserMeResponse();
    if (last !== null) void this.onUserMe(last.response);
    // Rows re-wrap on resize, so which currencies share a row changes with it.
    if (typeof ResizeObserver !== "undefined") {
      this.rowObserver ??= new ResizeObserver(() => alignPurchaseRows(this));
      this.rowObserver.observe(this);
    }
  }

  /** A Featured row holds as many cards as fit, so a resize re-picks them. */
  private onRowLengthChange = () => {
    const length = featuredRowLength();
    if (length === this.featuredRowLength) return;
    this.featuredRowLength = length;
    if (this.isModalOpen && this.activeTab === "featured") {
      this.selectVisible(this.groupsForTab(this.activeTab));
      this.requestUpdate();
    }
  };

  disconnectedCallback() {
    this.rowObserver?.disconnect();
    this.tracker?.dispose();
    this.tracker = null;
    if (this.alignFrame !== null) cancelAnimationFrame(this.alignFrame);
    this.alignFrame = null;
    // A store removed while open never gets onClose; don't let a days-long
    // timeout hold on to it, or a sale end start a rollover and refetch on
    // the detached element.
    this.clearNewEnd();
    this.clearDailyPicksRollover();
    if (this.saleEndTimer !== null) clearTimeout(this.saleEndTimer);
    this.saleEndTimer = null;
    if (this.saleRetryTimer !== null) clearTimeout(this.saleRetryTimer);
    this.saleRetryTimer = null;
    this.saleRefetchGeneration++;
    this.clearCatalogEnd();
    this.catalogRefetch.reset();
    // With the refetch cancelled nothing would clear the deal placeholder, so
    // a store reattached while open would hold it for good.
    this.dealRollover = null;
    this.shownFlashPromotionId = null;
    // Neither field is reactive: redraw so a reattached store doesn't keep
    // the placeholder's markup.
    this.requestUpdate();
    super.disconnectedCallback();
  }

  protected updated(changed: PropertyValues) {
    super.updated(changed);
    this.observeProducts();
    this.observeFlashExposure();
    this.recordFeaturedLayoutExposure();
    this.scheduleDailyPicksRollover();
    // The cards are nested components, so their purchase buttons only exist
    // (and only have positions) after their own updates commit — a frame later.
    alignPurchaseRows(this);
    if (typeof requestAnimationFrame === "undefined") return;
    this.alignFrame ??= requestAnimationFrame(() => {
      this.alignFrame = null;
      alignPurchaseRows(this);
    });
  }

  /** Whether this open shows Featured as tiles (the layout test's treatment). */
  private showsTiledFeatured(): boolean {
    return (
      this.featuredLayoutArm !== null &&
      this.featuredLayoutArm.variant !== "control"
    );
  }

  /**
   * The layout test's exposure, in every arm (control too, or there's nothing
   * to compare with), once Featured is on screen with something in it. The
   * server keeps the first; Experiments.ts dedupes per page and account.
   */
  private recordFeaturedLayoutExposure(): void {
    const arm = this.featuredLayoutArm;
    if (arm === null || this.featuredLayoutExposed) return;
    if (this.featuredLayoutExposing) return;
    if (!this.isModalOpen || this.activeTab !== "featured") return;
    if (this.querySelector("[data-featured]") === null) return;
    // recordExposure reads the assignment again. After a portal re-auth it can
    // be another account's arm than the layout on screen: record nothing then.
    if (uiAssignment(FEATURED_LAYOUT_TEST)?.variant !== arm.variant) return;
    this.featuredLayoutExposing = true;
    void recordExposure(FEATURED_LAYOUT_TEST, "ui").then((sent) => {
      this.featuredLayoutExposing = false;
      // Not sent (mid re-auth, say): the next update tries again.
      if (sent && arm === this.featuredLayoutArm) {
        this.featuredLayoutExposed = true;
      }
    });
  }

  /**
   * Daily picks change at UTC midnight: redraw then, so a store left open
   * moves on to the next day's picks and its countdown.
   */
  private scheduleDailyPicksRollover(): void {
    if (this.dailyPicksTimer !== null) return;
    // Both layouts can show Daily picks (the plain one on a quiet week).
    if (!this.isModalOpen) return;
    const ms = Date.parse(nextUtcMidnight()) - Date.now() + 1000;
    this.dailyPicksTimer = setTimeout(() => {
      this.dailyPicksTimer = null;
      this.requestUpdate();
    }, ms);
  }

  private clearDailyPicksRollover(): void {
    if (this.dailyPicksTimer !== null) clearTimeout(this.dailyPicksTimer);
    this.dailyPicksTimer = null;
  }

  /**
   * The catalog was refetched (the player's store experiment group landed or
   * changed, or a purchase met a changed price): show it. The open store
   * keeps the object it rendered, so this is what moves it on. Analytics are
   * untouched: no new page view, so no impression is counted twice.
   */
  private onCosmeticsChanged = (event: Event) => {
    const apply = () => {
      this.selectVisible(this.groupsForTab(this.activeTab));
      this.refreshOpenedPack();
      this.requestUpdate();
    };
    // The store's own refetch announced the catalog it already shows.
    if ((event as CustomEvent<Cosmetics>).detail === this.cosmetics) {
      apply();
      return;
    }
    void this.loadCatalog().then(apply);
  };

  /**
   * An open bundle dialog shows (and buys at) the price of the catalog it was
   * opened from: move it onto the catalog now shown, or close it if the
   * bundle is no longer there.
   */
  private refreshOpenedPack(): void {
    const opened = this.openedPack;
    if (opened === null) return;
    const fresh = resolveCosmetics(
      this.cosmetics,
      this.userMeResponse,
      this.affiliateCode,
    ).find(
      (resolved) =>
        resolved.type === "cosmeticPack" && resolved.key === opened.key,
    );
    if (fresh === undefined) this.closePack();
    else this.openedPack = fresh;
  }

  private onUserMeEvent = (event: Event) => {
    const customEvent = event as CustomEvent<UserMeResponse | false>;
    void this.onUserMe(customEvent.detail);
  };

  /** A starter pack refused as used is hidden from the next render on. */
  private onPurchaseRefused = () => this.requestUpdate();

  private onOpenCosmeticPreview = (event: Event) => {
    const customEvent = event as CustomEvent<ResolvedCosmetic>;
    const target = event.target as Element | null;
    // A preview from inside a bundle's contents is not a click on a store
    // card: the item has no card on that tab, and counting it would also hide
    // a real click on the item's own card later in the visit.
    const starter = target?.closest?.<StarterPackCard>("starter-pack-card");
    if (starter) {
      // Likewise an item in the starter pack, but there the pack is the card
      // on show, so it is the pack's click.
      this.trackClick(starter.view.resolved, starter);
    } else if (!target?.closest?.("pack-contents-dialog")) {
      this.trackClick(customEvent.detail, target);
    }
    this.previewFromStarterPack = Boolean(starter);
    this.previewingCosmetic = customEvent.detail;
    this.requestUpdate();
  };

  private rowObserver: ResizeObserver | null = null;
  /** Fires when the soonest running sale ends, to refetch its prices. */
  private saleEndTimer: ReturnType<typeof setTimeout> | null = null;
  /** When saleEndTimer is due. */
  private saleEndAt = 0;
  /** Fires when the soonest new item stops being new, to drop its badge. */
  private newEndTimer: ReturnType<typeof setTimeout> | null = null;
  /** When newEndTimer is due. */
  private newEndAt = 0;
  /** The server clock offset newEndTimer was timed with. */
  private newEndOffset = 0;
  /** Retries that refetch while the API's cached catalog still has the sale. */
  private saleRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped on close, so a sale-end refetch still in flight then is dropped. */
  private saleRefetchGeneration = 0;
  /** Bumped by every catalog fetch, so only the newest one's answer is kept. */
  private catalogRequest = 0;
  /** The latest catalogRequest that has finished, whatever it got. */
  private settledCatalogRequest = 0;
  /** The newest catalog fetch, for catalogSettled. */
  private catalogLoad: Promise<unknown> = Promise.resolve();
  private alignFrame: number | null = null;

  async onUserMe(userMeResponse: UserMeResponse | false) {
    this.userMeResponse = userMeResponse;
    this.authSettled = true;
    // Show the new account (the balance in the header) now, not after the
    // catalog: in the Android app that fetch also waits on Play's prices.
    this.requestUpdate();
    await this.loadCatalog();
    this.selectVisible(this.groupsForTab(this.activeTab));
    await this.refresh();
  }

  private renderHeader(): TemplateResult {
    const currency =
      this.userMeResponse === false
        ? undefined
        : this.userMeResponse.player.currency;
    return modalHeader({
      title: translateText("store.title"),
      onBack: () => this.close(),
      ariaLabel: translateText("common.back"),
      rightContent: html`<div class="flex items-center gap-4">
        ${
          currency
            ? html`<currency-display
                .hard=${currency.hard}
                .soft=${currency.soft}
              ></currency-display>`
            : ""
        }
        <not-logged-in-warning></not-logged-in-warning>
      </div>`,
    });
  }

  /**
   * Everything the player can buy here. Cached on its inputs (see
   * listedPurchasables): a render reads it several times (sub-tabs, grid, New
   * timer). Only availability depends on the clock; cards judge sales and
   * New against it themselves.
   */
  private resolvedPurchasables(): ResolvedCosmetic[] {
    // An item whose window has closed leaves every list at once, whatever
    // the catalog in hand still says (UX§5.1's item rule).
    const items = this.listedPurchasables();
    const now = serverNow();
    return items.every((resolved) => availableAt(resolved.cosmetic, now))
      ? items
      : items.filter((resolved) => availableAt(resolved.cosmetic, now));
  }

  /** The catalog's purchasables, ended windows included; cached. */
  private listedPurchasables(): ResolvedCosmetic[] {
    const inputs = [
      this.cosmetics,
      this.userMeResponse,
      this.affiliateCode,
      this.playPrices,
    ] as const;
    const cached = this.purchasablesCache;
    if (cached && cached.inputs.every((input, i) => input === inputs[i])) {
      return cached.items;
    }
    const items = this.resolvePurchasables();
    this.purchasablesCache = { inputs, items };
    return items;
  }

  private purchasablesCache: {
    inputs: readonly unknown[];
    items: ResolvedCosmetic[];
  } | null = null;

  private resolvePurchasables(): ResolvedCosmetic[] {
    return storePurchasables(
      this.cosmetics,
      this.userMeResponse,
      this.affiliateCode,
      this.playPrices,
    );
  }

  private sellable(resolved: ResolvedCosmetic): boolean {
    return sellable(resolved, this.playPrices);
  }

  private playPrice(resolved: ResolvedCosmetic): string | null {
    return playPrice(resolved, this.playPrices);
  }

  private cosmeticsGroups(
    tab: CosmeticsSubTab,
  ): readonly (readonly ResolvedCosmetic[])[] {
    const items = this.resolvedPurchasables();
    if (tab === "sale") return newOrSaleGroups(items, tab);
    if (tab === "new") return newViewGroups(items, this.swap(), serverNow());
    if (tab === "leaving") return leavingGroups(items, this.swap());
    const skins = groupCosmeticVariants(
      items.filter(
        (resolved) => resolved.type === "pattern" || resolved.type === "skin",
      ),
    );
    const flags = items
      .filter((resolved) => resolved.type === "flag")
      .map((r) => [r]);
    const crowns = items
      .filter((resolved) => resolved.type === "crown")
      .map((r) => [r]);
    // The Card sub-tab draws its own grid (<card-store-grid>).
    if (tab === "card") return [];
    return saleFirst(
      tab === "flags" ? flags : tab === "crowns" ? crowns : skins,
    );
  }

  /** The weekly swap block in hand, or null (no swap UI at all then). */
  private swap() {
    return swapOf(this.cosmetics);
  }

  /** Whether the swap in hand has passed: its surfaces show the placeholder. */
  private swapSurfacesEnded(): boolean {
    return swapEnded(this.swap(), serverNow());
  }

  /**
   * The Featured tab's sections, from the catalog, the player and the clock,
   * with the running calendar season (its row's title) and every one of its
   * cards (New skips them all, the tiled layout's included).
   */
  private featuredSections(): StoreFeaturedSections {
    const items = this.resolvedPurchasables();
    const block = this.seasonal();
    const seasonalAll = seasonalGroups(items, block);
    return {
      ...featuredSections(
        items,
        this.featuredRowLength,
        this.todayLists(),
        seasonalAll,
      ),
      season: block?.season ?? null,
      seasonalAll,
    };
  }

  /** The calendar season's block while it runs, or null (no row). */
  private seasonal() {
    return seasonalOf(this.cosmetics, serverNow());
  }

  /**
   * Today's swap and Last chance lists (UX§4.1): the merged New view and
   * the announced leavers while a swap block is in hand (none once it has
   * passed, while the placeholder shows), and the Last chance items while
   * that tab shows. Undefined with none of these: Featured as before.
   */
  private todayLists(): TodayLists | undefined {
    const swap = this.swap();
    if (swap === null && !this.lastChanceVisible) return undefined;
    const items = this.resolvedPurchasables();
    const ended = this.swapSurfacesEnded();
    return {
      new:
        swap === null
          ? newOrSaleGroups(items, "new")
          : ended
            ? []
            : newViewGroups(items, swap, serverNow()),
      leaving: swap === null || ended ? [] : leavingGroups(items, swap),
      lastChance: this.lastChanceVisible ? this.lastChanceGroups("all") : [],
    };
  }

  /**
   * The starter pack to show, or null. Resolves the whole catalog, so a
   * render calls it once. An owned one has nothing to show.
   */
  private starterPack(): StarterPackView | null {
    const view = starterPackView(
      this.cosmetics,
      this.userMeResponse,
      this.affiliateCode,
    );
    return view?.state === "owned" ? null : view;
  }

  /** The starter pack for Featured, which shows it only while it can be bought. */
  private featuredStarterPack(): StarterPackView | null {
    const view = this.starterPack();
    return view?.state === "buyable" ? view : null;
  }

  /** Something to buy on Featured. The owned-deal strip doesn't count. */
  private featuredHasContent(): boolean {
    const sections = this.featuredSections();
    return (
      this.featuredStarterPack() !== null ||
      sections.deal !== undefined ||
      sections.new.length > 0 ||
      sections.seasonal.length > 0 ||
      sections.leaving.length > 0 ||
      sections.lastChance.length > 0 ||
      sections.sale.length > 0
    );
  }

  /**
   * The running flash sale's item when the player already owns it, for the
   * strip that says when the next deal comes. Read from the player's owned
   * items, never inferred from the deal being absent: an affiliate-only item
   * or one Play can't sell is absent too.
   */
  private ownedFlashDeal(): {
    name: string;
    endsAt: string;
    promotionId: string;
  } | null {
    if (this.userMeResponse === false) return null;
    for (const resolved of resolveCosmetics(
      this.cosmetics,
      this.userMeResponse,
      null,
    )) {
      if (resolved.relationship !== "owned") continue;
      const sale = activeSale(resolved.cosmetic);
      if (sale?.kind !== "flash") continue;
      const promotionId = (resolved.cosmetic as { promotion?: { id: string } })
        .promotion?.id;
      if (promotionId === undefined) continue;
      const name = flashSaleItemName(this.cosmetics, promotionId);
      if (name === null) continue;
      return { name, endsAt: sale.endsAt, promotionId };
    }
    return null;
  }

  private groupsForTab(tab: string): readonly (readonly ResolvedCosmetic[])[] {
    if (this.affiliateCode) {
      return groupCosmeticVariants(
        this.resolvedPurchasables().filter((resolved) => {
          const c = resolved.cosmetic;
          return (
            c !== null &&
            "affiliateCode" in c &&
            c.affiliateCode === this.affiliateCode
          );
        }),
      );
    }
    if (tab === "cosmetics") {
      const groups = this.cosmeticsGroups(this.cosmeticsSubTab);
      // The swap has passed: New and Leaving soon show the placeholder,
      // with no cards, until the new week arrives.
      if (
        (this.cosmeticsSubTab === "new" ||
          this.cosmeticsSubTab === "leaving") &&
        this.swapSurfacesEnded()
      ) {
        return [];
      }
      // The sale ended, the last item stopped being new, or the catalog
      // dropped it, while its tab was open. Not while the latest catalog
      // fetch is pending: a `sub=new` or `sub=sale` link opens the store
      // before it arrives, and a refreshed catalog may have what the cached
      // one lacked. Leaving soon never falls back: it says it is empty.
      if (
        groups.length === 0 &&
        (this.cosmeticsSubTab === "sale" || this.cosmeticsSubTab === "new") &&
        this.cosmetics !== null &&
        this.settledCatalogRequest === this.catalogRequest
      ) {
        this.cosmeticsSubTab = "patterns";
        // Patterns is what's shown now, so a later pick of it isn't a change.
        this.noteTab();
        return this.cosmeticsGroups("patterns");
      }
      return groups;
    }
    if (tab === "featured") {
      const sections = this.featuredSections();
      this.featuredNewGroups = sections.new;
      return [
        ...(sections.deal ? [sections.deal] : []),
        ...sections.new,
        ...sections.seasonal,
        ...sections.leaving,
        ...sections.lastChance,
        ...sections.sale,
      ];
    }
    if (tab === "season") {
      return [...this.lastChanceGroups("limited"), ...this.seasonTabGroups()];
    }
    if (tab === "last_chance") return this.lastChanceGroups("all");
    if (tab === "effects") {
      return this.resolvedPurchasables()
        .filter((resolved) => resolved.type === "effect")
        .map((resolved) => [resolved]);
    }
    if (tab === "packs") {
      return this.resolvedPurchasables()
        .filter((resolved) => resolved.type === "pack")
        .map((resolved) => [resolved]);
    }
    if (tab === "bundles") {
      // Owned and partially owned bundles stay listed (as a status, not a
      // buy button) so the player can see why one isn't for sale to them.
      // One on sale leaves once its window closes, like every other offer.
      const now = serverNow();
      return resolveCosmetics(
        this.cosmetics,
        this.userMeResponse,
        this.affiliateCode,
      )
        .filter(
          (resolved) =>
            resolved.type === "cosmeticPack" &&
            (resolved.relationship === "purchasable"
              ? availableAt(resolved.cosmetic, now)
              : resolved.relationship !== "blocked" ||
                this.ownedPackItemNames(resolved).length > 0),
        )
        .map((resolved) => [resolved]);
    }
    if (tab === "subscriptions") {
      return resolveCosmetics(
        this.cosmetics,
        this.userMeResponse,
        this.affiliateCode,
      )
        .filter(
          (resolved) =>
            resolved.type === "subscription" &&
            ((resolved.relationship === "purchasable" &&
              this.sellable(resolved) &&
              availableAt(resolved.cosmetic, serverNow())) ||
              resolved.relationship === "owned"),
        )
        .map((resolved) => [resolved]);
    }
    return [];
  }

  /**
   * The running season's items the player can buy, then those they own
   * (UX§7.1: owned items stay listed, marked Owned).
   */
  private seasonItems(): ResolvedCosmetic[] {
    const season = this.cosmetics?.season;
    if (!season) return [];
    const buyable = this.resolvedPurchasables().filter((resolved) =>
      isSeasonItem(resolved.cosmetic, season),
    );
    const owned =
      this.userMeResponse === false
        ? []
        : resolveCosmetics(
            this.cosmetics,
            this.userMeResponse,
            this.affiliateCode,
          ).filter(
            (resolved) =>
              resolved.relationship === "owned" &&
              isSeasonItem(resolved.cosmetic, season),
          );
    return [...buyable, ...owned];
  }

  /** The Season tab's grid: purchasable groups first, then owned ones. */
  private seasonTabGroups(): Group[] {
    const groups = groupCosmeticVariants(this.seasonItems());
    const buyable = (group: readonly ResolvedCosmetic[]) =>
      group.some((resolved) => resolved.relationship === "purchasable");
    return [
      ...groups.filter((group) => buyable(group)),
      ...groups.filter((group) => !buyable(group)),
    ];
  }

  /**
   * What the player can buy in its last-chance window: season items from
   * the season's lastChanceFrom, limited items from their own. `limited`
   * keeps only the limited ones (the Season tab's Last chance section).
   */
  private lastChanceGroups(which: "all" | "limited"): Group[] {
    const season = this.cosmetics?.season;
    const now = serverNow();
    return groupCosmeticVariants(
      this.resolvedPurchasables().filter(
        (resolved) =>
          lastChanceUntil(resolved.cosmetic, season, now) !== null &&
          (which === "all" ||
            (resolved.cosmetic as { availability?: string } | null)
              ?.availability === "limited"),
      ),
    );
  }

  private inspect(resolved: ResolvedCosmetic): void {
    this.inspected = resolved;
    this.requestUpdate();
  }

  // Activating a bundle also opens its contents: the card only has room to
  // tile a few items, so the dialog is where each one is shown with its name.
  private activate(resolved: ResolvedCosmetic): void {
    this.trackClick(resolved, this.productFor(resolved));
    if (resolved.type === "cosmeticPack") this.openedPack = resolved;
    if (isPreviewableCosmetic(resolved)) {
      this.previewFromStarterPack = false;
      this.previewingCosmetic = resolved;
    }
    this.inspect(resolved);
  }

  // Store analytics. The tracker is made on the first open and kept.
  private tracker: StoreTracker | null = null;
  // This opening's entry point, counted once per opening. The router opens a
  // store URL in two calls in one task (showPage's open() with no args, then
  // open(args)), so the source waits for the task to end and the call with
  // args wins. Cleared on close.
  private openSource: ReturnType<typeof storeOpenSource> | null = null;
  private openCounted = false;

  /**
   * Where a card sits in the store; purchases are placed the same way.
   * Undefined before a tab is active, or for anything on Featured outside
   * its sections: no placement is sent then.
   */
  private placementFor(el: Element): StorePlacement | undefined {
    const section = el.closest<HTMLElement>("[data-featured-section]")?.dataset
      .featuredSection;
    if (isFeaturedSection(section)) return { kind: "featured", section };
    if (el.closest("[data-store-flash]")) return { kind: "flash" };
    if (this.affiliateCode) return { kind: "affiliate" };
    const tab = this.activeTab;
    if (!isStoreTab(tab)) return undefined;
    if (tab === "cosmetics") {
      return { kind: "tab", tab, subTab: this.cosmeticsSubTab };
    }
    return { kind: "tab", tab };
  }

  // Cards are tracked under their item key; the tracker folds a pattern's
  // palette keys into the pattern card's key (`pattern:<name>`), so
  // data-cosmetic-key stays the palette key the store selects by.
  private observeProducts(): void {
    if (this.tracker === null || typeof IntersectionObserver === "undefined") {
      return;
    }
    // One prune per update, not one per card.
    this.tracker.releaseDetached();
    for (const el of this.querySelectorAll<HTMLElement>(
      "[data-store-product][data-cosmetic-key]",
    )) {
      const key = el.dataset.cosmeticKey;
      const placement = this.placementFor(el);
      if (key && placement) this.tracker.observe(el, key, placement);
    }
  }

  /**
   * The flash deal's card, for the store experiment exposure (Experiments.ts),
   * which has its own trigger apart from the analytics above. Only purchasable
   * items reach the hero, so the card always shows a price.
   */
  private observeFlashExposure(): void {
    const flash = this.querySelector(FLASH_EXPOSURE_SELECTOR);
    if (flash !== null && this.isModalOpen) {
      // Only once the card shows the catalog now in use: in the Android app
      // this.cosmetics is swapped in after Play's prices arrive, which can
      // be after the new group's catalog (and its generation) landed.
      exposureWatcher.observe(
        flash,
        "store_flash",
        () =>
          this.cosmetics !== null && this.cosmetics === getCachedCosmetics(),
      );
    }
  }

  /** The tile showing this item, or one of its variants. */
  private productFor(resolved: ResolvedCosmetic): Element | null {
    // The tiled Featured tab can hold a second copy that only shows at the
    // other width (a phone-only New tile, its desktop-only On sale twin):
    // the copy on screen is the one the player used.
    let first: HTMLElement | null = null;
    for (const el of this.querySelectorAll<HTMLElement>(
      "[data-store-product][data-cosmetic-key]",
    )) {
      const card = el as Partial<CosmeticCard>;
      if (
        el.dataset.cosmeticKey === resolved.key ||
        card.resolved?.key === resolved.key ||
        card.variants?.some((variant) => variant.key === resolved.key)
      ) {
        if (el.getClientRects().length > 0) return el;
        first ??= el;
      }
    }
    return first;
  }

  /** The custom amount card's placement, read when it is bought. */
  private readonly customAmountPlacement = (): StorePlacement | undefined =>
    this.placementFor(this.querySelector("custom-currency-card") ?? this);

  private readonly trackCustomAmountClick = (): void => {
    try {
      const placement = this.customAmountPlacement();
      if (placement) this.tracker?.click(CUSTOM_AMOUNT_ITEM_KEY, placement);
    } catch {
      // Analytics must never break the click.
    }
  };

  private trackClick(resolved: ResolvedCosmetic, el: Element | null): void {
    try {
      const placement = this.placementFor(el ?? this);
      if (placement) this.tracker?.click(resolved.key, placement);
    } catch {
      // Analytics must never break the click.
    }
  }

  private closePack(): void {
    this.openedPack = null;
    this.requestUpdate();
  }

  private reconcileInspection(
    groups: readonly (readonly ResolvedCosmetic[])[],
  ): void {
    const visible = groups.flat();
    const wanted = this.requestedItem;
    if (wanted !== null) {
      const match = visible.find((item) => matchesStoreItem(item.key, wanted));
      // The catalog loads after open, so keep the request until its item shows.
      if (match !== undefined) {
        this.requestedItem = null;
        this.inspected = match;
        return;
      }
    }
    const current = visible.find((item) => item.key === this.inspected?.key);
    this.inspected = current ?? groups[0]?.[0] ?? null;
  }

  private selectVisible(
    groups: readonly (readonly ResolvedCosmetic[])[],
  ): void {
    this.visibleGroups = groups;
    this.reconcileInspection(groups);
  }

  protected onTabEnter(key: string): void {
    this.selectVisible(this.groupsForTab(key));
    this.noteTab();
    this.requestUpdate();
  }

  // Set while the open itself moves to the tab it lands on (see land).
  private landing = false;

  // The tab shown, for shop_tab (see StoreTracker.tab).
  private noteTab(): void {
    const tab = this.activeTab;
    if (tab === "") return;
    this.tracker?.tab(
      tab,
      tab === "cosmetics" ? this.cosmeticsSubTab : undefined,
      this.landing,
    );
  }

  /**
   * Runs `move`, the open's own choice of tab once its catalog has settled,
   * as part of the open: not counted as the player changing tabs. A tab the
   * player picks while the catalog is still on its way is counted.
   */
  private land(move: () => void): void {
    this.landing = true;
    try {
      move();
    } finally {
      this.landing = false;
    }
  }

  /**
   * The sub-tabs to show: "New" only while something is new, "On sale" only
   * while something is discounted.
   */
  private visibleCosmeticsSubTabs(): CosmeticsSubTab[] {
    const hasNew = this.cosmeticsGroups("new").length > 0;
    const hasSale = this.cosmeticsGroups("sale").length > 0;
    const hasCard = cardStoreItems(this.cosmetics).length > 0;
    return COSMETICS_SUB_TABS.filter((tab) =>
      // Leaving soon shows only as this open decided (or while a
      // `sub=leaving` is held for the open's catalog to settle).
      tab === "leaving"
        ? this.leavingVisible ||
          (!this.leavingDecided && this.cosmeticsSubTab === "leaving")
        : // The selected one stays while groupsForTab holds it for a
          // pending catalog fetch, so the bar still shows where the
          // player is. New stays through the swap's placeholder too.
          tab === this.cosmeticsSubTab ||
          ((tab !== "new" || hasNew || this.swapSurfacesEnded()) &&
            (tab !== "sale" || hasSale) &&
            (tab !== "card" || hasCard)),
    );
  }

  private setCosmeticsSubTab(tab: CosmeticsSubTab): void {
    this.cosmeticsSubTab = tab;
    this.selectVisible(this.cosmeticsGroups(tab));
    this.noteTab();
    this.requestUpdate();
  }

  /** Display names of the bundle's items the player already owns. */
  private ownedPackItemNames(resolved: ResolvedCosmetic): string[] {
    return ownedPackItems(
      resolved.cosmetic as CosmeticPack,
      this.userMeResponse,
    ).map((item) => {
      const found = findPackItem(item, resolved.packItems ?? []);
      return found ? cosmeticSelectionLabel(found) : item.name;
    });
  }

  // Same box as a purchase button (w-full, min-h-11, text-base) so an owned
  // tier or bundle reads as a peer of its neighbours' buy action instead of
  // a small tag tucked to one side of the card.
  private renderStatus(text: string, muted = false): TemplateResult {
    return html`<span
      data-store-status
      class="mt-2 flex min-h-11 w-full items-center justify-center rounded-lg border px-2 py-1.5 text-center font-bold ${
        muted
          ? "border-white/15 bg-white/5 text-xs text-white/60"
          : "border-emerald-500/40 bg-emerald-500/15 text-base text-emerald-300"
      }"
      >${text}</span
    >`;
  }

  private renderCardAction(
    active: ResolvedCosmetic,
    userHasSubscription: boolean,
  ): TemplateResult {
    if (active.type === "subscription" && active.relationship === "owned") {
      return this.renderStatus(translateText("store.subscribed"));
    }
    // An owned item the Season tab still lists.
    if (
      active.relationship === "owned" &&
      active.type !== "cosmeticPack" &&
      active.type !== "subscription"
    ) {
      return this.renderStatus(translateText("store.pack_owned"));
    }
    if (active.type === "cosmeticPack") {
      if (active.relationship === "owned") {
        return this.renderStatus(translateText("store.pack_owned"));
      }
      if (active.relationship === "blocked") {
        return this.renderStatus(
          translateText("store.pack_partially_owned", {
            items: this.ownedPackItemNames(active).join(", "),
          }),
          true,
        );
      }
    }
    return this.renderPurchaseAction(active, userHasSubscription);
  }

  // A pattern's colour-set offer, while one is open (the badge renders
  // nothing otherwise).
  private renderColourSetBadge(
    active: ResolvedCosmetic,
    cls = "",
  ): TemplateResult | typeof nothing {
    if (active.type !== "pattern" || active.cosmetic === null) return nothing;
    return html`<colour-set-offer-badge
      class=${cls}
      .pattern=${active.cosmetic as Pattern}
      .palettes=${this.cosmetics?.colorPalettes ?? {}}
    ></colour-set-offer-badge>`;
  }

  private renderCosmeticCards(
    groups: readonly (readonly ResolvedCosmetic[])[] = this.visibleGroups,
    userHasSubscription = false,
    cardClass = "block h-full min-w-0",
    previewSize: "card" | "detail" = "card",
    withAction = true,
    tile = false,
    leavingFoot = true,
  ): TemplateResult {
    const season = this.cosmetics?.season ?? null;
    // Once the swap has passed, this week's Back and Classic bands are
    // stale: none until the new week lands.
    const swap = this.swapSurfacesEnded() ? null : this.swap();
    return html`${groups.map((group) => {
      const focused = group.find((item) => item.key === this.inspected?.key);
      const active = focused ?? group[0];
      const action = withAction
        ? html`${this.renderCardAction(active, userHasSubscription)}${this.renderColourSetBadge(active)}`
        : nothing;
      return html`<cosmetic-card
        data-store-product
        data-cosmetic-key=${group[0].key}
        class=${cardClass}
        previewSize=${previewSize}
        showNewBadge
        ?showLeavingFoot=${leavingFoot}
        .season=${season}
        .swapBand=${swapBand(swap, group)}
        ?tile=${tile}
        .resolved=${group[0]}
        .variants=${
          group.length > 1 ||
          group[0].type === "pattern" ||
          group[0].type === "skin"
            ? group
            : []
        }
        .activeVariantKey=${active.key}
        .actionContent=${action}
        state=${focused ? "focused" : "idle"}
        .onActivate=${(resolved: ResolvedCosmetic) => this.activate(resolved)}
        .onVariantActivate=${(resolved: ResolvedCosmetic) =>
          this.inspect(resolved)}
      ></cosmetic-card>`;
    })}`;
  }

  private renderPurchaseAction(
    resolved: ResolvedCosmetic,
    userHasSubscription: boolean,
  ): TemplateResult {
    const priced = resolved.cosmetic as {
      name?: string;
      product?: Product | null;
      priceHard?: number;
      priceSoft?: number;
      listPriceHard?: number;
      listPriceSoft?: number;
      promotion?: PricedItem["promotion"];
      rarity?: string;
    } | null;
    const isPurchasable = resolved.relationship === "purchasable";
    // In the Android app the only real-money price is Play's own, in the
    // player's currency, and the only real-money button is a Play purchase.
    const playOnly = sellsOnlyThroughPlay();
    const playPrice = isPurchasable ? this.playPrice(resolved) : null;
    // Only packs and subscriptions still check out in USD; cosmetics are
    // currency-only (their catalog product is always null now, but a cached
    // cosmetics.json may still carry one — never render a dollar button).
    const product =
      isPurchasable &&
      !playOnly &&
      (resolved.type === "pack" || resolved.type === "subscription")
        ? (priced?.product ?? null)
        : null;
    // A tier with no Stripe listing (sold only on Steam) has no `product`;
    // its price is the tier's own, in cents.
    const subscriptionDollarPrice =
      isPurchasable &&
      !playOnly &&
      resolved.type === "subscription" &&
      product === null
        ? formatUsdCents((resolved.cosmetic as Subscription).priceMonthly)
        : "";
    const dollarPrice = playPrice ?? subscriptionDollarPrice;
    // The price as the server charges it now: once the item's own sale has
    // ended that is its list price, whatever the catalog in hand says.
    // Read through the same shownPrice as the Inventory; the button also
    // gets the promotion, so it switches to the list price when the sale
    // ends while the Store is open.
    const hard = isPurchasable && priced ? shownPrice(priced, "hard") : null;
    const soft = isPurchasable && priced ? shownPrice(priced, "soft") : null;
    // Resolved when clicked, from the card holding the button, so a purchase
    // from the flash hero is placed as flash.
    // Analytics must never break a purchase: a throw means no placement.
    const placement = (): StorePlacement | undefined => {
      try {
        return this.placementFor(this.productFor(resolved) ?? this);
      } catch {
        return undefined;
      }
    };
    // With the price the confirm box showed (the button's own, which turns
    // to the list price when a sale ends while the Store is open), else the
    // one rendered here: the server refuses to charge more.
    const purchase = (method: "dollar" | "hard" | "soft", shown?: number) =>
      purchaseCosmetic(
        resolved,
        method,
        placement(),
        method === "hard"
          ? (shown ?? hard?.price)
          : method === "soft"
            ? (shown ?? soft?.price)
            : undefined,
      );
    // Currency packs check out inline (wallet button / in-page card form)
    // when the display price parses; anything else — including subscriptions,
    // which are recurring and not a PaymentIntent — keeps the redirect flow,
    // which is also what an unparseable price degrades to.
    const amountCents =
      resolved.type === "pack" && product !== null && priced?.name !== undefined
        ? priceStringToCents(product.price)
        : null;
    const inlineCheckout =
      amountCents !== null
        ? {
            request: {
              kind: "currency_pack" as const,
              packName: priced!.name!,
            },
            amountCents,
            successMessageKey: isStarterPack(resolved)
              ? "store.starter_pack_purchase_success"
              : "store.currency_pack_purchase_success",
            placement,
          }
        : null;
    // Reserved currency lines are assigned per visual row by
    // alignPurchaseRows() once the grid has laid out.
    return html`<purchase-button
      .product=${product}
      .dollarPrice=${dollarPrice}
      .inlineCheckout=${inlineCheckout}
      .priceHard=${hard?.price ?? null}
      .priceSoft=${soft?.price ?? null}
      .listPriceHard=${hard?.listPrice ?? null}
      .listPriceSoft=${soft?.listPrice ?? null}
      .promotion=${priced?.promotion ?? null}
      .rarity=${priced?.rarity ?? "common"}
      .itemName=${cosmeticSelectionLabel(resolved)}
      .dollarLabelKey=${
        resolved.type === "subscription" && userHasSubscription
          ? "store.switch_button"
          : ""
      }
      .priceSuffix=${
        resolved.type === "subscription"
          ? translateText("store.price_per_month")
          : ""
      }
      .onPurchaseDollar=${
        product || dollarPrice ? () => purchase("dollar") : undefined
      }
      .onPurchaseHard=${
        hard !== null ? (shown?: number) => purchase("hard", shown) : undefined
      }
      .onPurchaseSoft=${
        soft !== null ? (shown?: number) => purchase("soft", shown) : undefined
      }
    ></purchase-button>`;
  }

  private renderBrowserLayout(
    cards: TemplateResult,
    gridClass = "grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4",
  ): TemplateResult {
    return html`<div data-store-browser class="grid grid-cols-1 gap-4 p-3">
      <div data-store-grid class=${gridClass}>${cards}</div>
    </div>`;
  }

  private renderBrowser(
    groups: readonly (readonly ResolvedCosmetic[])[],
    options: StoreBrowserOptions,
  ): TemplateResult {
    const page = this.pages.page(
      "store-grid",
      `${this.affiliateCode ?? ""}:${this.activeTab}:${this.cosmeticsSubTab}`,
      groups,
    );
    const cards =
      groups.length === 0
        ? options.trailingContent
          ? html``
          : html`<div
              class=${`${options.emptyClass ?? "col-span-full"} py-8 text-center text-sm font-bold uppercase tracking-wider text-white/40`}
            >
              ${translateText(options.emptyTranslationKey)}
            </div>`
        : this.renderCosmeticCards(
            page.items,
            options.userHasSubscription,
            options.cardClass,
            options.previewSize,
            true,
            false,
            options.leavingFoot ?? true,
          );
    return this.renderBrowserLayout(
      html`${cards}${page.more}${options.trailingContent ?? ""}`,
      options.gridClass,
    );
  }

  // Skins / Flags / Crowns grouped under one top-level tab; a sub-tab bar
  // (styled like effects-grid's) picks which grid shows.
  private renderCosmeticsPanel(): TemplateResult {
    const subTabs = this.visibleCosmeticsSubTabs();
    const flash =
      this.cosmeticsSubTab === "sale"
        ? flashGroup(this.visibleGroups)
        : undefined;
    const emptyKey =
      this.cosmeticsSubTab === "flags"
        ? "store.no_flags"
        : this.cosmeticsSubTab === "crowns"
          ? "store.no_crowns"
          : this.cosmeticsSubTab === "new"
            ? "store.no_new_items"
            : this.cosmeticsSubTab === "sale"
              ? "store.no_sale_items"
              : this.cosmeticsSubTab === "leaving"
                ? "store.leaving_empty"
                : "store.no_skins";
    return html`
      <div
        class="flex flex-nowrap items-center gap-6 overflow-x-auto border-b border-white/10 px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>button:first-of-type]:ms-auto [&>button:last-of-type]:me-auto"
      >
        ${subTabs.map((tab) => {
          const active = this.cosmeticsSubTab === tab;
          return html`<button
            data-store-subtab=${tab}
            class="-mb-px flex items-center gap-1.5 shrink-0 whitespace-nowrap border-b-2 px-4 py-3 text-sm font-bold uppercase tracking-wider transition-colors ${
              active
                ? "border-malibu-blue text-aquarius"
                : "border-transparent text-white/40 hover:text-white/70"
            }"
            @click=${() => this.setCosmeticsSubTab(tab)}
          >
            ${
              tab === "sale"
                ? html`<span
                    class="h-2 w-2 rounded-full bg-aquarius shadow-[0_0_6px_var(--color-aquarius)]"
                    aria-hidden="true"
                  ></span>`
                : nothing
            }${translateText(
              tab === "sale"
                ? "store.on_sale"
                : tab === "new"
                  ? "store.new_tab"
                  : tab === "leaving"
                    ? "store.leaving_soon"
                    : `store.${tab}`,
            )}
          </button>`;
        })}
      </div>
      ${
        this.cosmeticsSubTab === "card"
          ? html`<card-store-grid
              .cosmetics=${this.cosmetics}
              .flares=${
                this.userMeResponse === false
                  ? []
                  : (this.userMeResponse.player.flares ?? [])
              }
              .tracker=${this.tracker ?? null}
              .requestedItem=${this.requestedItem}
              .username=${
                this.userMeResponse === false
                  ? ""
                  : (this.userMeResponse.player.username ?? "")
              }
              .badge=${this.cardBadge()}
              @requested-item-shown=${() => (this.requestedItem = null)}
            ></card-store-grid>`
          : flash
            ? html`${this.renderFlashHero(flash)}
              ${(() => {
                // With the flash item the only thing on sale, the hero is the
                // whole tab: no "No skins available" under it.
                const rest = this.visibleGroups.filter(
                  (group) => group !== flash,
                );
                return rest.length > 0
                  ? this.renderBrowser(rest, { emptyTranslationKey: emptyKey })
                  : nothing;
              })()}`
            : this.swap() !== null &&
                (this.cosmeticsSubTab === "new" ||
                  this.cosmeticsSubTab === "leaving")
              ? this.renderSwapView(this.cosmeticsSubTab, emptyKey)
              : this.renderBrowser(this.visibleGroups, {
                  emptyTranslationKey: emptyKey,
                })
      }
      ${this.renderPackDialog()}
    `;
  }

  /**
   * Cosmetics → New or Leaving soon while a swap block is in hand (UX§3,
   * §7): the header strip with the swap clock, then the cards, or the
   * placeholder (then the section error) once the swap has passed.
   * Leaving soon's cards have no foot: the strip says when.
   */
  private renderSwapView(
    view: "new" | "leaving",
    emptyKey: string,
  ): TemplateResult {
    const ended = this.swapSurfacesEnded();
    return html`${this.renderSwapStrip(view, !ended)}${this.renderSwapBody(() =>
      this.renderBrowser(this.visibleGroups, {
        emptyTranslationKey: emptyKey,
        leavingFoot: view !== "leaving",
      }),
    )}`;
  }

  /**
   * A swap surface's body: its content, or once the swap in hand has passed,
   * the placeholder while the refetch for its week runs, then the section
   * error if that gave up (UX§5.1-5.2). Never the stale cards.
   */
  private renderSwapBody(content: () => TemplateResult): TemplateResult {
    const swap = this.swap();
    if (swap !== null && this.swapSurfacesEnded()) {
      const period = swapPeriodKey(swap);
      return this.catalogRefetch.state(period) === "finished"
        ? this.renderSurfaceError(() => this.catalogRefetch.retry(period))
        : this.renderSurfacePlaceholder(
            translateText("store.swap_loading"),
            this.swapPlaceholderHeight,
          );
    }
    return html`<div data-store-swap-body>${content()}</div>`;
  }

  /**
   * The New or Leaving soon header (UX§3, §7): its title and intro, Leaving
   * soon's "may come back" line when every leaver listed is rotating, and
   * the swap clock (none while the placeholder shows).
   */
  private renderSwapStrip(
    view: "new" | "leaving",
    withClock: boolean,
  ): TemplateResult {
    const leaving = view === "leaving";
    const mayReturn =
      leaving && leaversMayReturn(this.swap(), this.visibleGroups);
    return html`<div
      data-store-surface-strip
      data-store-swap-strip=${view}
      tabindex="-1"
      class="mx-3 mt-3 flex flex-col gap-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm outline-none sm:flex-row sm:items-center sm:gap-3"
    >
      <div class="min-w-0 sm:flex-1">
        <h2 class="break-words text-base font-black text-white">
          ${translateText(leaving ? "store.leaving_soon" : "store.new_this_week")}
        </h2>
        <p class="text-xs font-semibold text-dawn-blue">
          ${translateText(
            leaving ? "store.leaving_soon_intro" : "store.new_this_week_intro",
          )}
        </p>
        ${
          mayReturn
            ? html`<p
                data-store-leaving-may-return
                class="text-xs font-semibold text-dawn-blue"
              >
                ${translateText("store.leaving_may_return")}
              </p>`
            : nothing
        }
      </div>
      ${withClock ? this.renderSwapClock() : nothing}
    </div>`;
  }

  /**
   * The swap clock (UX§5.4): "Next swap in 2d 4h", then the swap's local day
   * and time. Nothing without a swap block.
   */
  private renderSwapClock(cls = ""): TemplateResult | typeof nothing {
    const swap = this.swap();
    if (swap === null) return nothing;
    return html`<span
      data-store-swap-clock
      class="flex flex-wrap items-baseline gap-x-2 text-xs font-bold uppercase tracking-wider text-dawn-blue ${cls}"
    >
      ${translateText("store.next_swap_in")}
      <sale-countdown
        class="text-base font-black normal-case tracking-normal tabular-nums text-white"
        format="duration"
        .endsAt=${swap.nextSwapAt}
      ></sale-countdown>
      <span class="font-semibold normal-case"
        >${translateText("store.next_swap_at", {
          when: localSwapTime(swap.nextSwapAt),
        })}</span
      >
    </span>`;
  }

  /**
   * The flash sale's item, leading the On sale tab: its card beside what the
   * sale is and a clock to the next item. On Featured it is the deal section:
   * a compact row on phones, a fixed minimum height (so a rollover placeholder
   * of the same height keeps the rows below in place) and the local time the
   * next deal starts. Only the On sale tab's hero is placed as `flash`.
   */
  private renderFlashHero(
    group: readonly ResolvedCosmetic[],
    featured = false,
  ): TemplateResult {
    const sale = group
      .map((resolved) => activeSale(resolved.cosmetic))
      .find((found) => found !== null);
    if (!sale) return html``;
    // The variant the player is looking at: the hero's buy button pays for it.
    const active =
      group.find((item) => item.key === this.inspected?.key) ?? group[0];
    const title = translateText("store.flash_sale_hero_title", {
      name: cosmeticSelectionLabel(group[0]),
      percent: sale.percentOff,
    });
    const card = this.renderCosmeticCards(
      [group],
      false,
      undefined,
      "card",
      false,
    );
    const countdown = (size: string) =>
      html`<span
        class="flex items-baseline gap-2 rounded-lg bg-black/30 px-3 py-2 text-xs font-bold uppercase tracking-wider text-dawn-blue"
      >
        ${translateText("store.flash_ends_in")}
        <sale-countdown
          class="${size} font-black normal-case tracking-normal tabular-nums text-white"
          format="clock"
          .endsAt=${sale.endsAt}
        ></sale-countdown>
      </span>`;
    if (featured) {
      return html`<section
        data-featured-section="deal"
        data-featured-deal-hero
        class="mx-3 mt-3 flex min-h-56 flex-row items-center gap-4 rounded-xl border border-aquarius/50 bg-gradient-to-br from-deep-navy via-deep-navy to-malibu-blue/50 p-4 shadow-[0_0_28px_rgba(63,169,245,0.25)] sm:min-h-72 sm:items-stretch"
      >
        <div class="w-32 shrink-0 sm:w-52">${card}</div>
        <div
          class="flex min-w-0 flex-1 flex-col items-start justify-center gap-2 sm:gap-3"
        >
          <span
            class="text-xs font-black uppercase tracking-widest text-aquarius sm:text-sm"
          >
            ${translateText("store.flash_sale")}
          </span>
          <span class="text-lg font-black leading-tight text-white sm:text-2xl"
            >${title}</span
          >
          <span class="hidden max-w-sm text-sm text-dawn-blue sm:block"
            >${translateText("store.flash_sale_hero_body")}</span
          >
          <div
            data-store-flash-buy
            class="w-full max-w-xs [&_button]:min-h-11 [&_button]:text-lg sm:[&_button]:min-h-14 sm:[&_button]:text-2xl [&_s]:text-sm [&_s]:text-white/75 sm:[&_s]:text-base"
          >
            ${this.renderCardAction(active, false)}
          </div>
          ${this.renderColourSetBadge(active, HERO_BADGE_CLASS)}
          ${countdown("text-xl sm:text-2xl")}
          <span data-featured-deal-at class="text-xs text-dawn-blue"
            >${translateText("store.featured_next_deal_at", {
              time: localTime(sale.endsAt),
            })}</span
          >
        </div>
      </section>`;
    }
    return html`<section
      data-store-flash
      class="mx-3 mt-3 flex flex-col items-center gap-4 rounded-xl border border-aquarius/50 bg-gradient-to-br from-deep-navy via-deep-navy to-malibu-blue/50 p-4 shadow-[0_0_28px_rgba(63,169,245,0.25)] sm:flex-row sm:items-stretch"
    >
      <div class="w-44 shrink-0 sm:w-52">${card}</div>
      <div
        class="flex flex-1 flex-col items-center justify-center gap-3 text-center sm:items-start sm:text-left"
      >
        <span
          class="flex items-center gap-1.5 text-sm font-black uppercase tracking-widest text-aquarius"
        >
          ${translateText("store.flash_sale")}
        </span>
        <span class="text-2xl font-black leading-tight text-white"
          >${title}</span
        >
        <span class="max-w-sm text-sm text-dawn-blue"
          >${translateText("store.flash_sale_hero_body")}</span
        >
        <!-- The price, and the way to pay it, beside the offer at full size
             rather than small on the card: the card above carries none. -->
        <div
          data-store-flash-buy
          class="w-full max-w-xs [&_button]:min-h-14 [&_button]:text-2xl [&_s]:text-base [&_s]:text-white/75"
        >
          ${this.renderCardAction(active, false)}
        </div>
        <!-- Beside the buy button, not on the card, which has no action. -->
        ${this.renderColourSetBadge(active, HERO_BADGE_CLASS)}
        ${countdown("text-2xl")}
      </div>
    </section>`;
  }

  /** The starter pack's card: `featured` places it in its Featured section. */
  private renderStarterPack(
    view: StarterPackView | null,
    featured: boolean,
  ): TemplateResult | typeof nothing {
    if (view === null) return nothing;
    const account =
      this.userMeResponse === false
        ? undefined
        : this.userMeResponse.player.username;
    // Without an account name, the one the player typed on the homepage.
    const typed = document.querySelector<UsernameInput>("username-input");
    // Keyed by what is sold and to whom: if either changes, an open card form
    // closes with the old card instead of going on to charge for another pack,
    // or to retry a payment that was started for another account.
    const card = html`<starter-pack-card
      data-store-product
      data-cosmetic-key=${view.resolved.key}
      data-featured-section=${featured ? "starter" : nothing}
      class="block"
      .view=${view}
      .cardView=${starterPackCardView(
        view,
        this.cosmetics,
        account ?? typed?.getUsername?.() ?? "",
        this.cardBadge(),
      )}
      .actionContent=${
        view.state === "blocked"
          ? this.renderStatus(
              translateText("store.pack_partially_owned", {
                // Without colours, as on the tiles. The set's items can
                // share a name: say it once.
                items: [
                  ...new Set(view.ownedItems.map(cosmeticDisplayName)),
                ].join(", "),
              }),
              true,
            )
          : this.renderPurchaseAction(view.resolved, false)
      }
    ></starter-pack-card>`;
    const buyer =
      this.userMeResponse === false ? "" : this.userMeResponse.player.publicId;
    return html`${keyed(`${buyer}:${view.pack.name}`, card)}`;
  }

  /** The Featured tab: loading, error, empty, or its sections in order. */
  private renderFeatured(): TemplateResult {
    if (this.cosmetics === null) {
      const failed =
        this.catalogRequest > 0 &&
        this.settledCatalogRequest === this.catalogRequest;
      return failed ? this.renderFeaturedError() : this.renderFeaturedLoading();
    }
    const sections = this.featuredSections();
    const starter = this.featuredStarterPack();
    const deal = this.renderFeaturedDeal(sections.deal);
    // The swap has passed: New this week holds the placeholder meanwhile.
    const swapEnded = this.swap() !== null && this.swapSurfacesEnded();
    if (
      starter === null &&
      deal === nothing &&
      !swapEnded &&
      sections.new.length === 0 &&
      sections.seasonal.length === 0 &&
      sections.leaving.length === 0 &&
      sections.lastChance.length === 0 &&
      sections.sale.length === 0
    ) {
      // A stale catalog with nothing to feature: the refetch (or a sale-end
      // retry) may bring something, so wait for it before saying so.
      if (
        this.catalogRequest !== this.settledCatalogRequest ||
        this.saleRetryTimer !== null
      ) {
        return this.renderFeaturedLoading();
      }
      return html`<div
        data-featured-empty
        class="py-8 text-center text-sm font-bold uppercase tracking-wider text-white/40"
      >
        ${translateText("store.featured_empty")}
      </div>`;
    }
    const starterCard = this.renderStarterPack(starter, true);
    if (this.showsTiledFeatured()) {
      return this.renderTiledFeatured(sections, starter, starterCard);
    }
    return html`<div data-featured class="pb-3">
        ${starterCard} ${deal} ${this.renderFeaturedNew(sections.new)}
        ${this.renderFeaturedRow(
          "seasonal",
          sections.seasonal,
          sections.season,
        )}
        ${this.renderFeaturedRow("leaving", sections.leaving)}
        ${this.renderFeaturedRow("last_chance", sections.lastChance)}
        ${this.renderFeaturedRow("sale", sections.sale)}
        ${this.renderFeaturedPicks(sections, starter, swapEnded)}
      </div>
      ${this.renderPackDialog()}`;
  }

  /**
   * Daily picks under the other rows, while Featured has fewer than
   * FEATURED_FULL_ROWS of them (a quiet week: no deal, sale, season or swap rows),
   * so the tab never stands near empty. One row at this width.
   */
  private renderFeaturedPicks(
    sections: FeaturedSections,
    starter: StarterPackView | null,
    swapEnded: boolean,
  ): TemplateResult | typeof nothing {
    const rows = [
      starter !== null,
      sections.deal !== undefined,
      sections.new.length > 0 || swapEnded,
      sections.seasonal.length > 0,
      sections.leaving.length > 0,
      sections.lastChance.length > 0,
      sections.sale.length > 0,
    ].filter(Boolean).length;
    if (rows >= FEATURED_FULL_ROWS) return nothing;
    const shown = keysIn([
      starter?.items ?? [],
      ...(sections.deal ? [sections.deal] : []),
      ...sections.new,
      ...sections.seasonal,
      ...sections.leaving,
      ...sections.lastChance,
      ...sections.sale,
    ]);
    const picks = this.dailyPicks(shown, this.featuredRowLength);
    if (picks.length === 0) return nothing;
    const headingId = "store-featured-picks-heading";
    return html`<div data-featured-section="picks">
      <div
        class="mx-3 mt-4 flex items-center gap-3 border-b border-white/10 pb-2"
      >
        <h3
          id=${headingId}
          class="text-sm font-black uppercase tracking-wider text-white/70"
        >
          ${translateText("store.featured_daily_picks")}
        </h3>
        <sale-countdown
          data-featured-picks-countdown
          class="rounded-full border border-malibu-blue/50 bg-deep-navy px-2.5 py-0.5 text-xs font-bold normal-case tracking-normal text-dawn-blue"
          format="ends-in"
          .endsAt=${nextUtcMidnight()}
        ></sale-countdown>
      </div>
      <div
        data-featured-grid
        class="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 xl:grid-cols-4"
      >
        ${picks.map((group) =>
          this.renderCosmeticCards(
            [group],
            false,
            "block h-full min-w-0",
            "card",
            true,
          ),
        )}
      </div>
    </div>`;
  }

  /**
   * Today's New row: "New this week" while a swap block is in hand (placed
   * as `arrived`), holding the placeholder once the swap has passed.
   */
  private renderFeaturedNew(
    groups: readonly Group[],
  ): TemplateResult | typeof nothing {
    if (this.swap() !== null && this.swapSurfacesEnded()) {
      return html`<div data-featured-section="arrived">
        ${this.renderFeaturedHeading("arrived")}
        ${this.renderSwapBody(() => html``)}
      </div>`;
    }
    return this.renderFeaturedRow("new", groups);
  }

  /** The deal slot: the hero, the owned strip, the rollover placeholder or nothing. */
  private renderFeaturedDeal(
    deal: Group | undefined,
  ): TemplateResult | typeof nothing {
    const owned = deal === undefined ? this.ownedFlashDeal() : null;
    if (deal === undefined && owned === null && this.dealRollover !== null) {
      const height = this.dealRollover.height;
      return html`<div
        data-featured-section="deal"
        data-featured-rollover
        style=${height !== null ? `height: ${height}px` : nothing}
        class="mx-3 mt-3 flex flex-col items-center justify-center rounded-xl bg-white/5 ${
          height === null ? "min-h-56 sm:min-h-72" : ""
        }"
      >
        <div
          class="h-28 w-full max-w-md animate-pulse rounded-lg bg-white/5"
        ></div>
        <p
          class="mt-3 text-sm font-bold uppercase tracking-wider text-white/40"
        >
          ${translateText("store.featured_next_deal_loading")}
        </p>
      </div>`;
    }
    if (deal !== undefined) {
      this.shownFlashPromotionId =
        deal
          .map(
            (item) =>
              (item.cosmetic as { promotion?: { id: string } } | null)
                ?.promotion?.id,
          )
          .find((id) => id !== undefined) ?? null;
      return this.renderFlashHero(deal, true);
    }
    if (owned !== null) {
      this.shownFlashPromotionId = owned.promotionId;
      return html`<div
        data-featured-section="deal"
        data-featured-deal-owned
        class="mx-3 mt-3 flex flex-col gap-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm sm:flex-row sm:items-center sm:gap-3"
      >
        <span class="min-w-0 font-semibold text-dawn-blue sm:flex-1"
          >${translateText("store.featured_deal_owned", {
            name: owned.name,
          })}</span
        >
        <span
          class="flex flex-wrap items-baseline gap-x-2 text-xs font-bold uppercase tracking-wider text-dawn-blue"
        >
          ${translateText("store.featured_next_deal_in")}
          <sale-countdown
            class="text-base font-black normal-case tracking-normal tabular-nums text-white"
            format="clock"
            .endsAt=${owned.endsAt}
          ></sale-countdown>
          <span data-featured-deal-at class="font-semibold normal-case"
            >${translateText("store.featured_next_deal_at", {
              time: localTime(owned.endsAt),
            })}</span
          >
        </span>
      </div>`;
    }
    return nothing;
  }

  /**
   * Where Today's New row is placed: `arrived` while a swap block is in hand
   * (New this week, UX§13), else `new` as before.
   */
  private featuredNewSection(): "new" | "arrived" {
    return this.swap() !== null ? "arrived" : "new";
  }

  /**
   * A Today row's heading (UX§4.2): its title, the swap clock on Leaving
   * soon (its own line below sm), and "See all" where it leads somewhere
   * this open shows. The swap's sections and Last chance title in an h2.
   */
  private renderFeaturedHeading(
    section:
      | "new"
      | "arrived"
      | "seasonal"
      | "leaving"
      | "last_chance"
      | "sale",
    season: SeasonalSeason | null = null,
  ): TemplateResult {
    const headingId = `store-featured-${section}-heading`;
    const title = translateText(
      season
        ? seasonalHeadingKey(season)
        : section === "new"
          ? "store.new_tab"
          : section === "arrived"
            ? "store.new_this_week"
            : section === "leaving"
              ? "store.leaving_soon"
              : section === "last_chance"
                ? "store.last_chance"
                : "store.on_sale",
    );
    const titleClass =
      "text-sm font-black uppercase tracking-wider text-white/70";
    // The season's row has no list of its own to lead to.
    const seeAll: (() => void) | null =
      section === "seasonal"
        ? null
        : section === "leaving"
          ? this.leavingVisible
            ? () => this.openCosmeticsSubTab("leaving")
            : null
          : section === "last_chance"
            ? () => this.setActiveTab("last_chance")
            : () =>
                this.openCosmeticsSubTab(section === "sale" ? "sale" : "new");
    // New and On sale keep the heading row they had before the swap.
    const plain = section === "new" || section === "sale";
    return html`<div
      class=${
        plain
          ? "mx-3 mt-4 flex items-center justify-between gap-3 border-b border-white/10 pb-2"
          : "mx-3 mt-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-white/10 pb-2"
      }
    >
      ${
        // Every Today section title is an h3, as New and On sale always were.
        // New this week's takes focus when its row turns into the swap
        // placeholder (UX§12b).
        html`<h3
          id=${headingId}
          tabindex=${section === "arrived" ? "-1" : nothing}
          class="${titleClass} outline-none"
        >
          ${title}
        </h3>`
      }
      ${
        seeAll !== null
          ? html`<button
              data-featured-see-all=${section}
              aria-describedby=${headingId}
              class="rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-black uppercase tracking-wider text-white transition-colors hover:bg-white/10 sm:order-last"
              @click=${seeAll}
            >
              ${translateText("store.see_all")}
            </button>`
          : nothing
      }
      ${
        section === "leaving"
          ? this.renderSwapClock("w-full sm:w-auto sm:flex-1 sm:justify-end")
          : nothing
      }
    </div>`;
  }

  /**
   * A Today row: a heading, "See all", and one row of cards. The New row is
   * New this week while a swap block is in hand. Leaving soon's cards have
   * no foot (its heading has the clock); Last chance's keep theirs.
   */
  private renderFeaturedRow(
    section: "new" | "seasonal" | "leaving" | "last_chance" | "sale",
    groups: readonly Group[],
    season: SeasonalSeason | null = null,
  ): TemplateResult | typeof nothing {
    if (groups.length === 0) return nothing;
    const placed = section === "new" ? this.featuredNewSection() : section;
    // featuredSections keeps only what fits one row at this width.
    const cardClass = "block h-full min-w-0";
    const grid = html`<div
      data-featured-grid
      class="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 xl:grid-cols-4"
    >
      ${groups.map((group) =>
        this.renderCosmeticCards(
          [group],
          false,
          cardClass,
          "card",
          true,
          false,
          section !== "leaving",
        ),
      )}
    </div>`;
    // New this week is a swap surface: its body is what the placeholder
    // measures and takes focus from.
    return html`<div data-featured-section=${placed}>
      ${this.renderFeaturedHeading(placed, season)}
      ${
        placed === "arrived"
          ? html`<div data-store-swap-body>${grid}</div>`
          : grid
      }
    </div>`;
  }

  // ---- The store_featured_layout ui test's treatment: Featured as tiles ----

  /**
   * The day's picks: skins and flags the player can buy that aren't new and
   * aren't already on Featured (`exclude`, the starter pack's items
   * included while its card shows), ordered by a hash of the UTC date so everyone
   * sees the same ones and they change at midnight UTC. At least one is
   * priced in Caps when any candidate is, so a player who doesn't spend money
   * has something to look at too.
   */
  private dailyPicks(exclude: Set<string>, count: number): Group[] {
    const pool = [
      ...this.cosmeticsGroups("patterns"),
      ...this.cosmeticsGroups("flags"),
    ].filter(
      (group) =>
        group[0].relationship === "purchasable" &&
        !groupIsNew(group) &&
        !group.some((item) => exclude.has(item.key)),
    );
    const day = new Date().toISOString().slice(0, 10);
    const ordered = [...pool].sort(
      (a, b) => dailyRank(day, a[0].key) - dailyRank(day, b[0].key),
    );
    const picks = ordered.slice(0, count);
    const inCaps = (group: Group) =>
      group[0].cosmetic !== null &&
      shownPrice(group[0].cosmetic as PricedItem, "soft") !== null;
    if (picks.length === count && !picks.some(inCaps)) {
      const caps = ordered.slice(count).find(inCaps);
      if (caps !== undefined) picks[count - 1] = caps;
    }
    return picks;
  }

  /** Plutonium packs for sale, cheapest first. */
  private plutoniumPacks(): Group[] {
    const cents = (group: Group) => {
      const price = (group[0].cosmetic as { product?: Product | null } | null)
        ?.product?.price;
      return price ? (priceStringToCents(price) ?? 0) : 0;
    };
    return [...this.groupsForTab("packs")]
      .filter((group) => group[0].relationship === "purchasable")
      .sort((a, b) => cents(a) - cents(b));
  }

  /** A tiled section's heading, with "See all" or when it next changes. */
  private renderTiledHeading(
    label: string,
    endsAt: string | null,
    seeAll?: "new" | "sale",
  ): TemplateResult {
    return html`<div
      class="mx-3 mt-5 flex items-center justify-between gap-3 border-b border-white/10 pb-2"
    >
      <h3
        class="flex items-center gap-3 text-base font-black uppercase tracking-wider text-white"
      >
        ${label}
        ${
          endsAt
            ? html`<sale-countdown
                data-featured-picks-countdown
                class="rounded-full border border-malibu-blue/50 bg-deep-navy px-2.5 py-0.5 text-xs font-bold normal-case tracking-normal text-dawn-blue"
                format="ends-in"
                .endsAt=${endsAt}
              ></sale-countdown>`
            : nothing
        }
      </h3>
      ${
        seeAll
          ? html`<button
              data-featured-see-all=${seeAll}
              class="rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-black uppercase tracking-wider text-white transition-colors hover:bg-white/10"
              @click=${() => this.openCosmeticsSubTab(seeAll)}
            >
              ${translateText("store.see_all")}
            </button>`
          : nothing
      }
    </div>`;
  }

  /**
   * The newest pattern as a banner across the top, for when no flash deal is
   * running: the same shape as the deal hero, without the clock. Its tile
   * drops the name and swatches, which the title beside it already carries.
   */
  private renderJustAddedHero(group: Group): TemplateResult {
    const active =
      group.find((item) => item.key === this.inspected?.key) ?? group[0];
    const rarity = cosmeticRarity(active);
    const artist = (active.cosmetic as { artist?: string } | null)?.artist;
    const card = this.renderCosmeticCards(
      [group],
      false,
      "block h-full min-w-0 [&_[data-cosmetic-tile-label]]:hidden",
      "card",
      false,
      true,
    );
    return html`<section
      data-featured-section=${this.featuredNewSection()}
      data-featured-just-added
      class="mx-3 mt-3 flex flex-col gap-4 rounded-xl border border-cyber-yellow/40 bg-gradient-to-br from-deep-navy via-deep-navy to-amber-500/25 p-4 sm:flex-row sm:items-center"
    >
      <div class="mx-auto w-48 shrink-0 sm:mx-0 sm:w-60">${card}</div>
      <div class="flex min-w-0 flex-1 flex-col items-start gap-2 sm:gap-3">
        <span
          class="text-xs font-black uppercase tracking-widest text-cyber-yellow sm:text-sm"
          >${translateText("store.featured_just_added")}</span
        >
        <span class="text-2xl font-black leading-tight text-white sm:text-4xl"
          >${cosmeticSelectionLabel(group[0])}</span
        >
        <span class="text-sm text-dawn-blue"
          >${translateText(`cosmetics.${rarity}`)}${
            artist
              ? html` · ${translateText("cosmetics.artist_label")} ${artist}`
              : nothing
          }</span
        >
        <div
          class="w-full max-w-xs [&_button]:min-h-12 [&_button]:text-xl sm:[&_button]:min-h-14 sm:[&_button]:text-2xl"
        >
          ${this.renderCardAction(active, false)}
        </div>
      </div>
    </section>`;
  }

  /**
   * The treatment's Featured tab: the starter pack, the deal (or the newest
   * pattern), Daily picks, New, On sale, then Plutonium packs. Every card but
   * the starter pack's is a tile. On phones Daily picks and New scroll
   * sideways; from lg up they're grids.
   */
  private renderTiledFeatured(
    sections: StoreFeaturedSections,
    starter: StarterPackView | null,
    starterCard: TemplateResult | typeof nothing,
  ): TemplateResult {
    // Every new item, not one row's worth: the New row scrolls on phones.
    const dealKeys = keysIn(sections.deal ? [sections.deal] : []);
    const touches = (group: Group, keys: Set<string>) =>
      group.some((item) => keys.has(item.key));
    // Leaving soon as on the control layout. Last chance is picked here, not
    // taken from the control layout (which leaves out what its own, shorter
    // New row shows): an item in it is shown there and kept out of this
    // New, so it shows once at every width.
    // The season's row as on the control layout. It keeps an item that is
    // new too: New below skips every seasonal item, shown in the row or not.
    const seasonalKeys = keysIn(sections.seasonal);
    const allSeasonalKeys = keysIn(sections.seasonalAll);
    const leavingKeys = keysIn(sections.leaving);
    const lastChance = (this.todayLists()?.lastChance ?? [])
      .filter(
        (group) =>
          !touches(group, dealKeys) &&
          !touches(group, seasonalKeys) &&
          !touches(group, leavingKeys),
      )
      .slice(0, this.featuredRowLength);
    const lastChanceKeys = keysIn(lastChance);
    // New this week (the merged view) while a swap block is in hand.
    const allNew = (
      this.todayLists()?.new ??
      newOrSaleGroups(this.resolvedPurchasables(), "new")
    ).filter(
      (group) =>
        !touches(group, dealKeys) &&
        !touches(group, allSeasonalKeys) &&
        !touches(group, lastChanceKeys),
    );
    const swapRows = [...sections.seasonal, ...sections.leaving, ...lastChance];
    // While an ended deal's placeholder holds the banner slot (until the
    // refetch brings the next deal), it keeps the slot's height and no new
    // item is taken out of New to fill it.
    const rollingOver =
      sections.deal === undefined && this.dealRollover !== null;
    // The banner wants strong art: the deal, else the newest pattern.
    // "Just added" leads only with a genuinely new item, never a Back or
    // Classic arrival.
    const now = serverNow();
    const justAdded = allNew.filter((group) =>
      isFreshNew(this.swap(), group, now),
    );
    const lead = rollingOver
      ? undefined
      : (sections.deal ??
        justAdded.find((group) => group[0].type === "pattern") ??
        justAdded[0]);
    const fresh = allNew.filter((group) => group !== lead).slice(0, 6);
    this.featuredNewGroups = fresh;
    const hero =
      sections.deal !== undefined || rollingOver || lead === undefined
        ? this.renderFeaturedDeal(sections.deal)
        : this.renderJustAddedHero(lead);
    // From lg up New is one row of three columns, and a bundle takes two:
    // the items that fill it, in order. Phones scroll through them all.
    const onDesktop: Group[] = [];
    let columns = 0;
    for (const group of fresh) {
      columns += group[0].type === "cosmeticPack" ? 2 : 1;
      if (columns > NEW_COLUMNS) break;
      onDesktop.push(group);
    }
    // On sale is built here, not from sections.sale: featuredSections() takes
    // the control layout's New row out of it, which isn't this New row. Each
    // item appears once at each width, and a new item New shows only on
    // phones stays under On sale from lg up.
    const shown = keysIn([...(lead ? [lead] : []), ...fresh, ...swapRows]);
    const shownOnDesktop = keysIn([
      ...(lead ? [lead] : []),
      ...onDesktop,
      ...swapRows,
    ]);
    const allSale = newOrSaleGroups(this.resolvedPurchasables(), "sale").filter(
      (group) => !touches(group, dealKeys),
    );
    const sale = allSale
      .filter((group) => !touches(group, shown))
      .slice(0, SALE_TILES);
    const saleOnDesktop = allSale.filter(
      (group) => touches(group, shown) && !touches(group, shownOnDesktop),
    );
    const picks = this.dailyPicks(
      new Set([...shown, ...keysIn([...sale, starter?.items ?? []])]),
      DAILY_PICKS,
    );
    const packs = this.plutoniumPacks();
    // About two and a half tiles in view on phones, so the cut-off one says
    // there's more; a grid from lg up. scroll-px keeps the gutter when a
    // snapped row is scrolled.
    const rowTile =
      "block h-full min-w-0 w-[42%] shrink-0 snap-start sm:w-[28%] lg:w-auto";
    // A bundle shows its contents side by side, so it takes two columns.
    const wideTile =
      "block h-full min-w-0 w-[84%] shrink-0 snap-start sm:w-[56%] lg:col-span-2 lg:w-auto [&_[data-cosmetic-tile-art]]:aspect-[2/1]";
    const row = (cols: string) =>
      `flex snap-x scroll-px-3 gap-2 overflow-x-auto p-3 [scrollbar-width:none] lg:grid ${cols} lg:overflow-visible`;
    const tiles = (groups: readonly Group[]) =>
      groups.map((group) =>
        this.renderCosmeticCards(
          [group],
          false,
          group[0].type === "cosmeticPack" ? wideTile : rowTile,
          "card",
          true,
          true,
        ),
      );
    return html`<div data-featured data-featured-layout="tiles" class="pb-3">
        ${starterCard} ${hero}
        ${
          picks.length > 0
            ? html`<div data-featured-section="picks">
                ${this.renderTiledHeading(
                  translateText("store.featured_daily_picks"),
                  nextUtcMidnight(),
                )}
                <div class=${row("lg:grid-cols-4")}>${tiles(picks)}</div>
              </div>`
            : nothing
        }
        ${
          this.swap() !== null && this.swapSurfacesEnded()
            ? this.renderFeaturedNew([])
            : nothing
        }
        ${
          fresh.length > 0
            ? html`<div data-featured-section=${this.featuredNewSection()}>
                ${this.renderTiledHeading(
                  translateText(
                    this.swap() !== null
                      ? "store.new_this_week"
                      : "store.new_tab",
                  ),
                  null,
                  "new",
                )}
                ${(() => {
                  const grid = html`<div class=${row("lg:grid-cols-3")}>
                    ${tiles(onDesktop)}
                    ${fresh
                      .slice(onDesktop.length)
                      .map(
                        (group) =>
                          html`<div class="contents lg:hidden">
                            ${tiles([group])}
                          </div>`,
                      )}
                  </div>`;
                  // New this week is a swap surface, as on the control
                  // layout: its body is what the placeholder measures and
                  // takes focus from.
                  return this.swap() !== null
                    ? html`<div data-store-swap-body>${grid}</div>`
                    : grid;
                })()}
              </div>`
            : nothing
        }
        ${this.renderFeaturedRow(
          "seasonal",
          sections.seasonal,
          sections.season,
        )}
        ${this.renderFeaturedRow("leaving", sections.leaving)}
        ${this.renderFeaturedRow("last_chance", lastChance)}
        ${
          sale.length + saleOnDesktop.length > 0
            ? html`<div
                data-featured-section="sale"
                class=${sale.length === 0 ? "hidden lg:block" : ""}
              >
                ${this.renderTiledHeading(
                  translateText("store.on_sale"),
                  null,
                  "sale",
                )}
                <div class=${row("lg:grid-cols-4")}>
                  ${tiles(sale)}
                  ${saleOnDesktop.map(
                    (group) =>
                      html`<div
                        data-featured-desktop-only
                        class="hidden lg:contents"
                      >
                        ${tiles([group])}
                      </div>`,
                  )}
                </div>
              </div>`
            : nothing
        }
        ${
          packs.length > 0
            ? html`<div data-featured-section="packs">
                ${this.renderTiledHeading(
                  translateText("store.featured_plutonium"),
                  null,
                )}
                <div
                  class="flex snap-x scroll-px-3 gap-2 overflow-x-auto p-3 [scrollbar-width:thin]"
                >
                  ${packs.map((group) =>
                    this.renderCosmeticCards(
                      [group],
                      false,
                      "block h-full w-32 min-w-0 shrink-0 snap-start sm:w-36",
                      "card",
                      true,
                      true,
                    ),
                  )}
                </div>
              </div>`
            : nothing
        }
      </div>
      ${this.renderPackDialog()}`;
  }

  private renderFeaturedLoading(): TemplateResult {
    const square = (i: number) =>
      i === 2 ? "hidden sm:block" : i === 3 ? "hidden xl:block" : "";
    return html`<div data-featured-loading aria-busy="true">
      <span class="sr-only">${translateText("common.loading")}</span>
      <div
        class="mx-3 mt-3 min-h-56 animate-pulse rounded-xl bg-white/5 sm:min-h-72"
      ></div>
      <div class="mx-3 mt-4 h-6 w-32 animate-pulse rounded bg-white/5"></div>
      <div class="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 xl:grid-cols-4">
        ${[0, 1, 2, 3].map(
          (i) =>
            html`<div
              class="${square(i)} aspect-square animate-pulse rounded-xl bg-white/5"
            ></div>`,
        )}
      </div>
    </div>`;
  }

  private renderFeaturedError(): TemplateResult {
    return html`<div
      data-featured-error
      class="flex flex-col items-center gap-4 p-8 text-center text-red-300"
    >
      <p>${translateText("store.load_failed")}</p>
      <button
        data-featured-retry
        class="rounded-lg bg-blue-600 px-4 py-2 font-bold text-white"
        @click=${() => void this.retryCatalog()}
      >
        ${translateText("store.retry")}
      </button>
    </div>`;
  }

  /** Featured's Retry: the skeleton shows while the fetch runs. */
  private async retryCatalog(): Promise<void> {
    const loading = this.loadCatalog();
    this.requestUpdate();
    await loading;
    this.selectVisible(this.groupsForTab(this.activeTab));
    this.requestUpdate();
  }

  private renderEffectGrid(): TemplateResult {
    // A sub-tab per effectType (Boat Trail / Nuke Trail); each tab opens that
    // type's grid. Tabs are always present, even when a type has nothing to buy.
    return html`<effects-grid
      mode="purchase"
      tabbed
      .cosmetics=${this.cosmetics}
      .userMeResponse=${this.userMeResponse}
      .affiliateCode=${this.affiliateCode}
      .focusedKey=${this.inspected?.key ?? null}
      .onPurchaseFocus=${(item: ResolvedCosmetic) => this.activate(item)}
      .swapBandFor=${(item: ResolvedCosmetic) =>
        this.swapSurfacesEnded() ? null : swapBand(this.swap(), [item])}
      .renderPurchaseAction=${(item: ResolvedCosmetic) =>
        this.renderPurchaseAction(item, false)}
      .onVisiblePurchaseItemsChange=${(items: readonly ResolvedCosmetic[]) => {
        this.selectVisible(items.map((item) => [item]));
        this.requestUpdate();
      }}
    ></effects-grid>`;
  }

  private renderPackGrid(): TemplateResult {
    // The custom-amount card is always purchasable (priced inline server-side,
    // no catalog entry), and follows the fixed packs at the end of the grid.
    // On BOTH rails: the Steam rail sells custom amounts since OPE-337, so
    // there is no longer a rail on which this card is a dead button. Not in
    // the Android app, though, where Play sells only its fixed packs; there a
    // Play that could not price them says so instead. The iOS app takes the
    // same branch (it sells nothing yet), so it names iOS, not Google Play.
    const playOnly = sellsOnlyThroughPlay();
    const grid = this.renderBrowser(this.visibleGroups, {
      emptyTranslationKey: "store.no_packs",
      trailingContent: !playOnly
        ? html`<custom-currency-card
            data-store-product
            data-cosmetic-key=${CUSTOM_AMOUNT_ITEM_KEY}
            class="block w-[calc(50%-0.5rem)] max-w-48 shrink-0 sm:w-48"
            .placement=${this.customAmountPlacement}
            .onActivate=${this.trackCustomAmountClick}
          ></custom-currency-card>`
        : this.cosmetics !== null && this.playPrices === null
          ? html`<div
              data-store-play-unavailable
              class="w-full py-8 text-center text-sm font-bold uppercase tracking-wider text-white/40"
            >
              ${translateText(
                isIosAppShell()
                  ? "store.ios_unavailable"
                  : "store.play_unavailable",
              )}
            </div>`
          : undefined,
      gridClass:
        "flex flex-wrap items-stretch justify-center content-start gap-4 p-4 sm:p-8",
      cardClass: "block w-[calc(50%-0.5rem)] max-w-48 shrink-0 sm:w-48",
      emptyClass:
        "w-full py-8 text-center text-sm font-bold uppercase tracking-wider text-white/40",
    });
    return html`${this.renderStarterPack(this.starterPack(), false)}${grid}`;
  }

  private renderBundleGrid(): TemplateResult {
    return html`${this.renderBrowser(this.visibleGroups, {
      emptyTranslationKey: "store.no_bundles",
    })}${this.renderPackDialog()}`;
  }

  /**
   * The contents of the bundle a player opened, from Bundles or from
   * Cosmetics → New / On sale, which list bundles too.
   */
  private renderPackDialog(): TemplateResult | string {
    // The dialog is portaled above the modal's stacking context, so a preview
    // opened from one of its items would render underneath it. Yield to the
    // preview; the dialog comes back when it closes.
    if (!this.openedPack || this.previewingCosmetic) return "";
    return html`<pack-contents-dialog
      .pack=${this.openedPack}
      .actionContent=${this.renderCardAction(this.openedPack, false)}
      @close=${() => this.closePack()}
    ></pack-contents-dialog>`;
  }

  private renderSubscriptionGrid(): TemplateResult {
    // Drives the "Switch" label on the other tiers' buy buttons. A granted
    // player is deliberately NOT counted (OPE-440): they have nothing to
    // switch from — nobody is billing them — so every tier, theirs included,
    // is a first purchase and reads as a plain price.
    const userHasSubscription =
      this.userMeResponse !== false &&
      paidSubscriptionOf(this.userMeResponse.player) !== null;
    // The Steam store lists one tier; a lone card in the narrow tile column
    // reads as a cramped list, so it gets a wider card and a larger preview.
    const lone = this.visibleGroups.length === 1;
    return this.renderBrowser(this.visibleGroups, {
      emptyTranslationKey: "store.no_subscriptions",
      userHasSubscription,
      gridClass:
        "flex flex-wrap items-stretch justify-center content-start gap-4 p-4 sm:p-8",
      cardClass: lone
        ? "block w-full max-w-xs shrink-0"
        : "block w-[calc(50%-0.5rem)] max-w-48 shrink-0 sm:w-48",
      previewSize: lone ? "detail" : "card",
      emptyClass:
        "w-full py-8 text-center text-sm font-bold uppercase tracking-wider text-white/40",
    });
  }

  /** One line per running sale, under the header. */
  private renderSaleBanner(): TemplateResult | string {
    const sales = runningSales(this.cosmetics);
    this.scheduleSaleEnd(sales);
    this.scheduleNewEnd();
    const shown = visibleBannerSales(
      salesPlayerCanBuy(sales, this.cosmetics, this.resolvedPurchasables()),
    );
    if (shown.length === 0) return "";
    return html`<sale-banner
      class="block px-3 pt-2"
      .sales=${shown}
      .cosmetics=${this.cosmetics}
      @open-sale=${() => this.openCosmeticsSubTab("sale")}
    ></sale-banner>`;
  }

  /**
   * Cosmetics → On sale or New: from the flash sale's banner line, or from a
   * Featured row's "See all".
   */
  private openCosmeticsSubTab(sub: "sale" | "new" | "leaving"): void {
    this.cosmeticsSubTab = sub;
    if (this.activeTab === "cosmetics") {
      this.setCosmeticsSubTab(sub);
    } else {
      this.setActiveTab("cosmetics");
    }
  }

  /**
   * When the soonest running sale ends, refetch the catalog so its items go
   * back to list price and its banner drops, even if the player never touches
   * the open store. Rescheduled on every render; cleared on close.
   */
  private scheduleSaleEnd(sales: readonly { endsAt: string }[]): void {
    const now = serverNow();
    // A redraw after the sale ended, before its timer ran (or after the
    // clock jumped), sees no running sale: refetch now rather than lose it.
    const overdue = this.saleEndTimer !== null && this.saleEndAt <= now;
    if (this.saleEndTimer !== null) clearTimeout(this.saleEndTimer);
    this.saleEndTimer = null;
    if (!this.isModalOpen) return;
    if (!overdue && sales.length === 0) return;
    const nextEnd = overdue
      ? now
      : Math.min(...sales.map((s) => new Date(s.endsAt).getTime()));
    this.saleEndAt = nextEnd;
    // setTimeout overflows past ~24.8 days; a later end is rescheduled by a
    // later render.
    const delay = Math.min(Math.max(nextEnd - now, 0), 2 ** 31 - 1);
    this.saleEndTimer = setTimeout(() => {
      this.saleEndTimer = null;
      this.beginDealRollover();
      void this.refetchAfterSaleEnd(0);
    }, delay);
  }

  /**
   * The flash deal Featured showed has just ended: hold its slot, at the
   * height it had, until the next deal arrives or the refetch gives up.
   */
  private beginDealRollover(): void {
    if (!this.isModalOpen || this.affiliateCode !== null) return;
    const now = serverNow();
    const ended = (this.cosmetics?.promotions ?? []).some(
      (sale) =>
        sale.kind === "flash" &&
        new Date(sale.endsAt).getTime() <= now &&
        sale.id === this.shownFlashPromotionId,
    );
    if (!ended) return;
    const slot = this.querySelector('[data-featured-section="deal"]');
    this.dealRollover = {
      height: slot ? slot.getBoundingClientRect().height : null,
    };
    this.requestUpdate();
  }

  private endDealRollover(): void {
    if (this.dealRollover === null) return;
    this.dealRollover = null;
    // The ended deal is done with: a later sale ending (one the API still
    // serves) must not start the placeholder again. The next render sets
    // this to the deal it draws, if any.
    this.shownFlashPromotionId = null;
    this.requestUpdate();
  }

  /**
   * When the soonest new item stops being new, drop its badge, and the New
   * tab with its last item. No refetch: the catalog's newUntil already says
   * when. Rescheduled on every render; cleared on close.
   */
  private scheduleNewEnd(): void {
    const now = serverNow();
    // Something on screen has already stopped being new: the deadline passed
    // before its timer ran (or the clock jumped), or before the first render.
    // Judged by the merged view's own test (UX§3), so a Back or Classic card,
    // which isn't new, never counts as overdue: no zero-delay loop.
    const swap = this.swap();
    const left = (group: Group) => !inNewView(swap, group, now);
    const overdue =
      (this.newEndTimer !== null && this.newEndAt <= now) ||
      (this.activeTab === "cosmetics" &&
        this.cosmeticsSubTab === "new" &&
        this.affiliateCode === null &&
        this.visibleGroups.some(left)) ||
      (this.activeTab === "featured" &&
        this.affiliateCode === null &&
        this.featuredNewGroups.some(left));
    if (!this.isModalOpen) {
      this.clearNewEnd();
      return;
    }
    const ends = this.resolvedPurchasables().flatMap((resolved) => {
      const at = newUntilMs(resolved.cosmetic);
      return at !== null && at > now ? [at] : [];
    });
    if (!overdue && ends.length === 0) {
      this.clearNewEnd();
      return;
    }
    // setTimeout overflows past ~24.8 days; newUntil is at most 14 days out.
    const delay = overdue ? 0 : Math.min(Math.min(...ends) - now, 2 ** 31 - 1);
    // Most redraws don't move the deadline: keep the timer already set.
    if (
      !overdue &&
      this.newEndTimer !== null &&
      this.newEndAt === now + delay &&
      !serverClockMovedFrom(this.newEndOffset)
    ) {
      return;
    }
    this.clearNewEnd();
    this.newEndAt = now + delay;
    this.newEndOffset = serverClockOffset();
    this.newEndTimer = setTimeout(() => {
      this.newEndTimer = null;
      // Only Cosmetics → New and Featured change which cards they list; other
      // tabs (an Effects category, say) keep their own selection and redraw.
      if (
        (this.activeTab === "cosmetics" || this.activeTab === "featured") &&
        this.affiliateCode === null
      ) {
        this.selectVisible(this.groupsForTab(this.activeTab));
      }
      // The cards' own properties haven't changed, so ask them to redraw.
      for (const card of this.querySelectorAll<CosmeticCard>("cosmetic-card")) {
        card.requestUpdate();
      }
      this.requestUpdate();
    }, delay);
  }

  private clearNewEnd(): void {
    if (this.newEndTimer !== null) clearTimeout(this.newEndTimer);
    this.newEndTimer = null;
  }

  /**
   * At the next instant the catalog changes by itself (a season's end or
   * thresholds, an item's window, nextChangeAt), redraw, and refetch unless
   * the change only moves what is shown (leavingSoonFrom, lastChanceFrom).
   * Only future instants are timed, so nothing fires at zero delay; an
   * armed instant a render finds already passed is handled first.
   * Rescheduled on every render; cleared on close. The affiliate page has
   * no season or swap surfaces: it only redraws as its items' windows end.
   */
  private scheduleCatalogEnd(): void {
    if (!this.isModalOpen || this.cosmetics === null) {
      this.clearCatalogEnd();
      return;
    }
    // The armed instant has already passed (the device slept, or a new
    // server clock offset moved it behind us) but its timer hasn't run:
    // handle it now, before re-arming would drop it and leave an ended
    // item's Buy on screen.
    if (this.catalogEndTimer !== null && this.catalogEndAt <= serverNow()) {
      this.clearCatalogEnd();
      this.onCatalogEnd();
      // Its own redraw lands mid-render: rebuild once this one commits.
      this.redrawAfterRender();
    }
    const affiliate = this.affiliateCode !== null;
    if (!affiliate) this.startOverdueRefetch();
    const now = serverNow();
    const { redraw, refetch } = catalogInstants(
      affiliate ? null : this.cosmetics.season,
      [
        ...this.listedPurchasables().map((resolved) => resolved.cosmetic),
        // Not a listed purchasable: it has its own catalog section.
        ...(affiliate ? [] : Object.values(this.cosmetics.starterPacks ?? {})),
      ],
      affiliate ? undefined : this.cosmetics.nextChangeAt,
    );
    // The swap: its surfaces end, and the catalog moves to the next week.
    const nextSwap = affiliate
      ? NaN
      : Date.parse(this.swap()?.nextSwapAt ?? "");
    if (Number.isFinite(nextSwap)) refetch.push(nextSwap);
    // The calendar season's row goes when its season ends: display only, so
    // a redraw is enough.
    const seasonalUntil = affiliate
      ? NaN
      : Date.parse(this.cosmetics.seasonal?.until ?? "");
    if (Number.isFinite(seasonalUntil)) redraw.push(seasonalUntil);
    const next = Math.min(...[...redraw, ...refetch].filter((at) => at > now));
    if (!Number.isFinite(next)) {
      this.clearCatalogEnd();
      return;
    }
    // Most redraws don't move it: keep the timer already set.
    // A new server clock offset (a later API response) moves when the same
    // instant falls on the device's clock: time it again. Within the Date
    // header's one-second resolution it hasn't really moved.
    if (
      this.catalogEndTimer !== null &&
      this.catalogEndAt === next &&
      !serverClockMovedFrom(this.catalogEndOffset)
    ) {
      return;
    }
    this.clearCatalogEnd();
    this.catalogEndAt = next;
    this.catalogEndOffset = serverClockOffset();
    // setTimeout overflows past ~24.8 days; a later render reschedules.
    const delay = Math.min(next - now, 2 ** 31 - 1);
    this.catalogEndTimer = setTimeout(() => {
      this.catalogEndTimer = null;
      this.onCatalogEnd();
    }, delay);
  }

  private clearCatalogEnd(): void {
    if (this.catalogEndTimer !== null) clearTimeout(this.catalogEndTimer);
    this.catalogEndTimer = null;
  }

  /** The catalog-change timer fired: see scheduleCatalogEnd. */
  private onCatalogEnd(): void {
    if (!this.isModalOpen) return;
    if (this.affiliateCode !== null) {
      this.redrawForCatalogChange();
      return;
    }
    // A timer that ran well after its instant (a throttled tab, a sleeping
    // device) is overdue: fetch at once, as a render noticing first would.
    const onTime = serverNow() - this.catalogEndAt < CATALOG_END_JITTER_MS;
    const season = this.cosmetics?.season;
    const ended = season && seasonEnded(season, serverNow()) ? season : null;
    if (ended !== null) this.prepareSeasonPlaceholder();
    const swap = this.swap();
    const swapDone = swap !== null && this.swapSurfacesEnded() ? swap : null;
    if (swapDone !== null) this.prepareSwapPlaceholder();
    this.redrawForCatalogChange();
    if (!this.catalogUpToDate()) {
      this.catalogRefetch.start(
        [
          ...(ended !== null ? [seasonPeriodKey(ended)] : []),
          ...(swapDone !== null ? [swapPeriodKey(swapDone)] : []),
        ],
        onTime,
      );
    }
  }

  /**
   * The swap surface on screen is turning into its placeholder: it keeps
   * the surface's height, and focus in its cards moves to its strip or
   * heading (UX§5.2, §12b).
   */
  private prepareSwapPlaceholder(): void {
    const body = this.querySelector("[data-store-swap-body]");
    if (body !== null) {
      this.swapPlaceholderHeight = body.getBoundingClientRect().height || null;
    }
    // The tiled Today's Just added hero leads New this week, and the swap
    // takes it too (a deal hero stays): focus in it moves on as well, even
    // when it held the only new item and New's grid has no body.
    const hero = this.querySelector("[data-featured-just-added]");
    const focused = [body, hero].some(
      (surface) => surface?.contains(document.activeElement) ?? false,
    );
    if (!focused) return;
    // After the render that draws the placeholder, not one already done.
    this.requestUpdate();
    void this.updateComplete.then(() =>
      this.querySelector<HTMLElement>(
        "[data-store-surface-strip], [data-featured-section='arrived'] h3",
      )?.focus(),
    );
  }

  /**
   * The season surface is turning into its placeholder (at its end timer,
   * or overdue): the placeholder keeps the surface's height, so nothing
   * below jumps, and focus in the cards, lost with them, moves to the strip
   * (UX§5.2, §12b).
   */
  private prepareSeasonPlaceholder(): void {
    const body = this.querySelector("[data-store-season-body]");
    if (body === null) return;
    this.seasonPlaceholderHeight = body.getBoundingClientRect().height || null;
    if (!body.contains(document.activeElement)) return;
    // After the render that draws the placeholder, not one already done.
    this.requestUpdate();
    void this.updateComplete.then(() =>
      this.querySelector<HTMLElement>("[data-store-surface-strip]")?.focus(),
    );
  }

  /**
   * An ended season still in hand with no refetch started for its period
   * (the store opened after it ended, the clock jumped, or a render came
   * before the end timer): refetch now, with no jitter (UX§5.1, Overdue).
   */
  private startOverdueRefetch(): void {
    if (!this.isModalOpen || this.affiliateCode !== null) return;
    const season = this.cosmetics?.season;
    if (season) {
      const period = seasonPeriodKey(season);
      const now = serverNow();
      if (!seasonEnded(season, now)) {
        this.seasonSeenAhead = period;
      } else if (this.catalogRefetch.state(period) === "none") {
        this.prepareSeasonPlaceholder();
        // As for the swap below: seen coming and only just ended, jitter.
        const onTime =
          this.seasonSeenAhead === period &&
          now - Date.parse(season.endsAt) < CATALOG_END_JITTER_MS;
        this.catalogRefetch.start([period], onTime);
        this.redrawAfterRender();
      }
    }
    // Likewise the swap, keyed by its weekKey: a loop that finished for
    // another period (a sale end, a season) never stands in for it.
    const swap = this.swap();
    if (swap === null) return;
    const period = swapPeriodKey(swap);
    const now = serverNow();
    const swapAt = Date.parse(swap.nextSwapAt);
    if (!swapEnded(swap, now)) {
      this.swapSeenAhead = period;
      return;
    }
    if (this.catalogRefetch.state(period) === "none") {
      this.prepareSwapPlaceholder();
      // Seen coming, and only just passed: the swap's own moment, which
      // every open store shares, so jitter. Opened after it, or a clock
      // jump or throttled tab well past it: at once (Overdue).
      const onTime =
        this.swapSeenAhead === period && now - swapAt < CATALOG_END_JITTER_MS;
      this.catalogRefetch.start([period], onTime);
      this.redrawAfterRender();
    }
  }

  /**
   * A render noticed an end before its timer did: the lists it drew still
   * hold what ended (a leaver's Buy button on Skins), so rebuild them as the
   * timer would, once this render has committed. The refetch keeps its
   * jitter; removing what ended doesn't wait for it.
   */
  private redrawAfterRender(): void {
    void this.updateComplete.then(() => {
      if (this.isModalOpen) this.redrawForCatalogChange();
    });
  }

  /**
   * The refetch's "done" test: no ended season, no purchasable item past its
   * availableUntil (a starter pack included), and no nextChangeAt passed in
   * the catalog in hand.
   */
  private catalogUpToDate(): boolean {
    const cosmetics = this.cosmetics;
    if (cosmetics === null) return false;
    const now = serverNow();
    if (seasonEnded(cosmetics.season, now)) return false;
    if (swapEnded(swapOf(cosmetics), now)) return false;
    if (
      this.listedPurchasables().some(
        (resolved) => !availableAt(resolved.cosmetic, now),
      )
    ) {
      return false;
    }
    if (
      this.affiliateCode === null &&
      Object.values(cosmetics.starterPacks ?? {}).some(
        (pack) => !availableAt(pack, now),
      )
    ) {
      return false;
    }
    const next = Date.parse(cosmetics.nextChangeAt ?? "");
    return !(Number.isFinite(next) && next <= now);
  }

  /** Shows what a catalog change (or the clock crossing a threshold) changed. */
  private redrawForCatalogChange(): void {
    if (this.activeTab !== "effects") {
      this.selectVisible(this.groupsForTab(this.activeTab));
    }
    // The cards' own properties may not have changed: ask them to redraw
    // (a "Leaving" foot that starts now, say).
    for (const card of this.querySelectorAll<CosmeticCard>("cosmetic-card")) {
      card.requestUpdate();
    }
    // Effects filters its own list: an item that just closed leaves it too.
    for (const grid of this.querySelectorAll<LitElement>("effects-grid")) {
      grid.requestUpdate();
    }
    this.requestUpdate();
  }

  /**
   * Fetches the catalog and shows it, unless a newer fetch started meanwhile
   * (sign-in, reopening, a sale ending): an older answer landing last would
   * otherwise replace a newer catalog. A failed fetch keeps the catalog
   * already shown rather than emptying the store; the purchase endpoint
   * charges the live price either way. Returns what this fetch got.
   */
  private loadCatalog(): Promise<Cosmetics | null> {
    const request = ++this.catalogRequest;
    const load = (async () => {
      try {
        return await this.fetchCatalog(request);
      } finally {
        // An older fetch landing after a newer one started settles nothing.
        if (request === this.catalogRequest) {
          this.settledCatalogRequest = request;
        }
      }
    })();
    this.catalogLoad = load;
    return load;
  }

  /**
   * Resolves once the newest catalog fetch has settled. An open whose own
   * fetch was overtaken (a router's second open call starting another)
   * decides its one-time tabs from the newest answer, not from the catalog
   * in hand while that one is still on its way.
   */
  private async catalogSettled(): Promise<void> {
    while (this.settledCatalogRequest !== this.catalogRequest) {
      await this.catalogLoad.catch(() => undefined);
    }
  }

  private async fetchCatalog(request: number): Promise<Cosmetics | null> {
    const fresh = await fetchCosmetics();
    // In the Android app, Play prices the packs it sells, in the player's
    // own currency.
    const playPrices = sellsOnlyThroughPlay()
      ? await fetchPlayPrices(playProductIds(fresh ?? this.cosmetics))
      : null;
    if (request === this.catalogRequest) {
      this.cosmetics = fresh ?? this.cosmetics;
      this.playPrices = playPrices;
      // A catalog that lands while the store is up is seen as it shows.
      if (fresh !== null && this.isOpen() && this.affiliateCode === null) {
        markStoreNewSeen(fresh);
      }
      // A cold open whose own fetch failed decides its Season and Last
      // chance tabs on the first one that succeeds (a sign-in's, say).
      // While onOpen is still settling, it decides itself.
      if (fresh !== null && !this.seasonDecided && this.openSettling === 0) {
        this.land(() => this.decideColdSeasonTabs());
        this.requestUpdate();
      }
      // The next deal is here: the hero (or the owned strip) comes back.
      if (
        this.dealRollover !== null &&
        (this.featuredSections().deal !== undefined ||
          this.ownedFlashDeal() !== null)
      ) {
        this.endDealRollover();
      }
    }
    return fresh;
  }

  /**
   * Refetches the catalog after a sale ends. The API serves cosmetics.json
   * from a one-minute cache, so the first answer may still carry the ended
   * sale's prices; while it does, try again, for up to two minutes.
   */
  private async refetchAfterSaleEnd(attempt: number): Promise<void> {
    const generation = this.saleRefetchGeneration;
    invalidateCosmetics();
    const fresh = await this.loadCatalog();
    // Closed (and maybe reopened) since: that open's own fetch wins. The
    // deal placeholder is left alone: onClose cleared this open's, and one
    // the new open has set is that open's to clear.
    if (!this.isModalOpen || generation !== this.saleRefetchGeneration) return;
    this.selectVisible(this.groupsForTab(this.activeTab));
    this.requestUpdate();
    if (
      (fresh === null || hasEndedSale(this.cosmetics)) &&
      attempt < SALE_END_RETRIES
    ) {
      if (this.saleRetryTimer !== null) clearTimeout(this.saleRetryTimer);
      this.saleRetryTimer = setTimeout(() => {
        this.saleRetryTimer = null;
        void this.refetchAfterSaleEnd(attempt + 1);
      }, SALE_END_RETRY_MS);
    } else {
      // No more retries, whatever the catalog holds: the slot shows the hero,
      // the owned strip, or nothing (a next item the player can neither buy
      // nor own), never the placeholder for good.
      this.endDealRollover();
    }
  }

  /**
   * The previewed item's buy button, from the item as the catalog and profile
   * in hand resolve it: the preview keeps the item it opened on, so a refresh
   * (a new price, a purchase elsewhere) reaches the button only through this.
   * None once the item is owned or no longer sold.
   */
  private renderPreviewAction(key: string): TemplateResult | undefined {
    const items = this.resolvedPurchasables();
    const current =
      items.find((item) => item.key === key) ??
      items
        .flatMap((item) => item.packItems ?? [])
        .find(
          (item) => item.key === key && item.relationship === "purchasable",
        );
    // Previewable items are never subscriptions, so the "Switch" label never
    // applies.
    return current ? this.renderPurchaseAction(current, false) : undefined;
  }

  protected renderHeaderSlot() {
    return html`${this.renderHeader()} ${this.renderSaleBanner()}
    ${
      this.previewingCosmetic
        ? html`<cosmetic-preview-modal
            .resolved=${this.previewingCosmetic}
            .action=${
              this.previewFromStarterPack
                ? undefined
                : this.renderPreviewAction(this.previewingCosmetic.key)
            }
            @close-preview=${() => {
              this.previewingCosmetic = null;
              this.requestUpdate();
            }}
            @top-up=${() => {
              // "Get Plutonium" goes to Packs, which the preview would cover.
              this.previewingCosmetic = null;
              this.requestUpdate();
            }}
          ></cosmetic-preview-modal>`
        : ""
    }`;
  }

  protected renderBody(key: string): TemplateResult {
    this.scheduleCatalogEnd();
    if (this.affiliateCode) {
      return this.renderAffiliateGrid();
    }
    switch (key as StoreTab) {
      case "season":
      case "last_chance":
        return this.renderSeasonSurface(key as "season" | "last_chance");
      case "featured":
        // Never sat on while hidden (onOpen moves it to Packs); a fallback.
        return this.featuredVisible
          ? this.renderFeatured()
          : this.renderPackGrid();
      case "cosmetics":
        return this.renderCosmeticsPanel();
      case "bundles":
        return this.renderBundleGrid();
      case "effects":
        return this.renderEffectGrid();
      case "subscriptions":
        return this.renderSubscriptionGrid();
      case "tribes":
        return this.renderTribeGrid();
      case "packs":
      default:
        return this.renderPackGrid();
    }
  }

  /**
   * The Season tab or the Last chance tab (UX§7.1): a header strip, then the
   * cards. Once the season in hand has ended, a placeholder while the
   * refetch runs, then the section error if it gave up; once the season is
   * gone, `store.season_over`.
   */
  private renderSeasonSurface(tab: "season" | "last_chance"): TemplateResult {
    const lastChance = tab === "last_chance";
    const season = this.cosmetics?.season ?? null;
    const now = serverNow();
    if (season !== null && seasonEnded(season, now)) {
      const period = seasonPeriodKey(season);
      const body =
        this.catalogRefetch.state(period) === "finished"
          ? this.renderSurfaceError(() => this.catalogRefetch.retry(period))
          : this.renderSurfacePlaceholder(
              translateText("store.season_updating"),
              this.seasonPlaceholderHeight,
            );
      // Only the season's own content gives way: a limited item still in
      // its last chance stays on sale above the placeholder (or the error),
      // each card with its own deadline.
      const limited = this.lastChanceGroups("limited");
      return html`${this.renderSeasonStrip(tab, null)}${
        limited.length > 0
          ? html`<div data-store-last-chance-limited>
              ${this.renderSeasonGrid(limited, true)}
            </div>`
          : nothing
      }${body}`;
    }
    const opened = this.seasonAtOpen;
    const over =
      opened !== null &&
      season?.slug !== opened.slug &&
      Date.parse(opened.endsAt) <= now;
    // Season over: on the Season tab, while no next season has started (a
    // refetch that brings the next one shows it); on Last chance, only once
    // nothing is left in it (limited items may still be).
    const seasonOver = lastChance
      ? over && this.lastChanceGroups("all").length === 0
      : season === null || (over && Date.parse(season.startsAt) > now);
    if (seasonOver) {
      return html`${this.renderSeasonStrip(tab, null)}${this.renderSurfaceLine(
        translateText("store.season_over"),
      )}`;
    }
    if (lastChance) {
      const groups = this.lastChanceGroups("all");
      // One shared deadline goes in the header; mixed ones on each card.
      const deadlines = new Set(
        groups.map((group) => lastChanceUntil(group[0].cosmetic, season, now)),
      );
      const shared = deadlines.size === 1 ? [...deadlines][0] : null;
      return html`${this.renderSeasonStrip(tab, shared, deadlines.size > 1)}
        <div data-store-season-body>
          ${
            groups.length === 0
              ? this.renderSurfaceLine(translateText("store.last_chance_empty"))
              : this.renderSeasonGrid(groups, shared === null)
          }
        </div>
        ${this.renderPackDialog()}`;
    }
    const limited = this.lastChanceGroups("limited");
    const seasonGroups = this.seasonTabGroups();
    const allOwned =
      seasonGroups.length > 0 &&
      seasonGroups.every((group) =>
        group.every((resolved) => resolved.relationship === "owned"),
      );
    return html`${this.renderSeasonStrip(tab, season!.endsAt)}
      <div data-store-season-body>
        ${
          limited.length > 0
            ? html`<div data-store-last-chance-section>
                <div class="mx-3 mt-4 border-b border-white/10 pb-2">
                  <h2
                    class="text-sm font-black uppercase tracking-wider text-white/70"
                  >
                    ${translateText("store.last_chance")}
                  </h2>
                </div>
                ${this.renderSeasonGrid(limited, true)}
              </div>`
            : nothing
        }
        ${
          allOwned
            ? this.renderSurfaceLine(translateText("store.season_all_owned"))
            : nothing
        }
        ${
          seasonGroups.length > 0
            ? this.renderSeasonGrid(seasonGroups, false)
            : limited.length === 0
              ? this.renderSurfaceLine(translateText("store.last_chance_empty"))
              : nothing
        }
      </div>
      ${this.renderPackDialog()}`;
  }

  /**
   * The Season or Last chance header: its title, intro, and when it ends
   * (an `ends-in` clock and the local time), or the mixed-deadlines line.
   * `endsAt` null shows no clock (the placeholder, or no single deadline).
   */
  private renderSeasonStrip(
    tab: "season" | "last_chance",
    endsAt: string | null,
    mixed = false,
  ): TemplateResult {
    const lastChance = tab === "last_chance";
    const title = lastChance
      ? translateText("store.last_chance")
      : (this.cosmetics?.season?.name ?? this.seasonAtOpen?.name ?? "");
    return html`<div
      data-store-surface-strip
      data-store-season-header=${tab}
      tabindex="-1"
      class="mx-3 mt-3 flex flex-col gap-1 rounded-xl border ${
        lastChance ? "border-white/30" : "border-white/10"
      } bg-white/5 px-3 py-2 text-sm outline-none sm:flex-row sm:items-center sm:gap-3"
    >
      <div class="min-w-0 sm:flex-1">
        <h2 class="break-words text-base font-black text-white">${title}</h2>
        <p class="font-semibold text-dawn-blue">
          ${translateText(
            lastChance ? "store.last_chance_intro" : "store.season_intro",
          )}
        </p>
      </div>
      ${
        mixed
          ? html`<span
              data-store-last-chance-mixed
              class="text-xs font-bold uppercase tracking-wider text-dawn-blue"
              >${translateText("store.last_chance_mixed")}</span
            >`
          : endsAt !== null
            ? html`<span
                class="flex flex-wrap items-baseline gap-x-2 text-xs font-bold uppercase tracking-wider text-dawn-blue"
              >
                <sale-countdown
                  class="text-base font-black normal-case tracking-normal tabular-nums text-white"
                  format="ends-in"
                  .endsAt=${endsAt}
                ></sale-countdown>
                <span class="font-semibold normal-case"
                  >${translateText("store.season_leaves_at", {
                    date: localDateTime(endsAt),
                  })}</span
                >
              </span>`
            : nothing
      }
    </div>`;
  }

  /** A Season or Last chance grid; `foot` keeps each card's "Leaving" foot. */
  private renderSeasonGrid(
    groups: readonly Group[],
    foot: boolean,
  ): TemplateResult {
    return html`<div
      data-store-grid
      class="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
    >
      ${this.renderCosmeticCards(
        groups,
        false,
        "block h-full min-w-0",
        "card",
        true,
        false,
        foot,
      )}
    </div>`;
  }

  /** A muted line in place of a surface's cards. */
  private renderSurfaceLine(text: string): TemplateResult {
    return html`<div
      data-store-surface-line
      class="py-8 text-center text-sm font-bold uppercase tracking-wider text-white/40"
    >
      ${text}
    </div>`;
  }

  /**
   * An ended surface while its refetch runs (UX§5.2): the pulse block is
   * busy, and the line beside it (never inside) is the polite status.
   */
  private renderSurfacePlaceholder(
    line: string,
    height: number | null,
  ): TemplateResult {
    return html`<div
      data-store-surface-placeholder
      style=${height !== null ? `height: ${height}px` : nothing}
      class="mx-3 mt-3 flex flex-col items-center justify-center gap-3 rounded-xl bg-white/5 p-4 ${
        height === null ? "min-h-56" : ""
      }"
    >
      <div
        aria-busy="true"
        class="h-28 w-full max-w-md animate-pulse rounded-lg bg-white/5"
      ></div>
      <p
        role="status"
        class="text-sm font-bold uppercase tracking-wider text-white/40"
      >
        ${line}
      </p>
    </div>`;
  }

  /** The refetch gave up with the ended period still in the catalog. */
  private renderSurfaceError(retry: () => void): TemplateResult {
    return html`<div
      data-store-surface-error
      role="alert"
      class="flex flex-col items-center gap-4 p-8 text-center text-red-300"
    >
      <p>${translateText("store.load_failed")}</p>
      <button
        data-store-surface-retry
        class="rounded-lg bg-blue-600 px-4 py-2 font-bold text-white"
        @click=${() => {
          retry();
          this.requestUpdate();
        }}
      >
        ${translateText("store.retry")}
      </button>
    </div>`;
  }

  private renderTribeGrid(): TemplateResult {
    // The panel's `false` branch is a sign-in prompt, i.e. a logged-out
    // state; hold it back until the session is known (see authSettled).
    if (!this.authSettled) return html``;
    return html`<tribes-panel
      .userMeResponse=${this.userMeResponse}
    ></tribes-panel>`;
  }

  private renderAffiliateGrid(): TemplateResult {
    return this.renderBrowser(this.visibleGroups, {
      emptyTranslationKey: "store.no_affiliate_items",
    });
  }

  protected async onOpen(args?: Record<string, unknown>) {
    this.tracker ??= new StoreTracker();
    this.tracker.beginPageView();
    this.noteOpenSource(args);
    // Drain any Steam overlay approval parked before this UI existed. The
    // main process's "something arrived" nudge is contentless, so one that
    // fired with no window listening is heard by nobody and sits parked until
    // something drains it -- which makes this required on every open, not an
    // optimisation.
    void reportPendingSteamAuthorizations();
    const affiliate =
      typeof args?.affiliateCode === "string" ? args.affiliateCode : null;
    this.affiliateCode = affiliate;
    this.requestedItem = typeof args?.item === "string" ? args.item : null;
    if (this.requestedItem !== null) {
      this.cosmeticsSubTab = subTabForItem(this.requestedItem);
    }
    // `sub=sale` (the home screen's sale banner) opens Cosmetics → On sale,
    // `sub=new` Cosmetics → New; groupsForTab falls back to Skins if nothing
    // is on sale or new by now.
    if (args?.sub === "sale" || args?.sub === "new") {
      this.cosmeticsSubTab = args.sub;
    }
    // `sub=leaving` is held while the open's catalog settles, then kept only
    // if this open shows Leaving soon (below).
    const wantsLeaving = args?.sub === "leaving";
    if (wantsLeaving) this.cosmeticsSubTab = "leaving";
    // `sub=card`: the Inventory's Player card tab ("More … in the Store").
    if (args?.sub === "card") this.cosmeticsSubTab = "card";
    // The Inventory's "Get more flags in the Store" and the like.
    if (
      args?.sub === "patterns" ||
      args?.sub === "flags" ||
      args?.sub === "crowns"
    ) {
      this.cosmeticsSubTab = args.sub;
    }
    // A Season or Last chance link this cold open can't land on yet (the
    // router's second open call may carry it while the first one's fetch is
    // still on its way).
    if (
      !this.seasonDecided &&
      (args?.tab === "season" || args?.tab === "last_chance")
    ) {
      this.wantedSeasonTab = args.tab;
    }
    this.chooseOpeningTab(args, affiliate);
    this.noteTab();
    if (this.wantedSeasonTab !== null) this.wantedSeasonFrom = this.activeTab;
    // Not awaited when there's nothing to wait for: the open stays
    // synchronous then.
    const settling = this.settleOpeningCatalog();
    if (settling !== null) {
      this.openSettling++;
      try {
        await settling;
      } finally {
        this.openSettling--;
      }
    }
    // A cold open decides its Season and Last chance tabs now, and a
    // `tab=season` or `tab=last_chance` link lands on the one it shows.
    this.land(() => this.decideColdSeasonTabs());
    // A catalog still carrying a sale that has ended (the store was closed
    // while the sale-end refetch was retrying, then reopened within the
    // stale window) would show its prices with no banner: refetch it. Started
    // before the render, so Featured shows loading rather than its empty line.
    if (hasEndedSale(this.cosmetics)) void this.refetchAfterSaleEnd(0);
    // Likewise a season that ended while the store was closed.
    this.startOverdueRefetch();
    this.land(() => this.decideLeavingTab(wantsLeaving));
    this.selectVisible(this.groupsForTab(this.activeTab));
    // What is new or seasonal now has been seen: the nav's NEW goes. Not if
    // the store was closed while its catalog settled, nor on an affiliate
    // page, which shows only that creator's items.
    if (this.isOpen() && this.affiliateCode === null) {
      markStoreNewSeen(this.cosmetics);
    }
    await this.refresh();
  }

  /**
   * The open's catalog. Prices change when a sale starts or ends, so a
   * catalog fetched more than a minute ago is refetched rather than shown
   * with stale prices. In the Android app, Play is asked again if it could
   * not price the packs. Then waits for any newer fetch that overtook this
   * one (or was on its way while this open didn't fetch). Null when there
   * is nothing to wait for.
   */
  private settleOpeningCatalog(): Promise<void> | null {
    const load =
      refreshStaleCosmetics() ||
      this.cosmetics === null ||
      (sellsOnlyThroughPlay() && this.playPrices === null)
        ? this.loadCatalog()
        : null;
    if (load === null && this.settledCatalogRequest === this.catalogRequest) {
      return null;
    }
    return (async () => {
      if (load !== null) await load;
      if (this.settledCatalogRequest !== this.catalogRequest) {
        await this.catalogSettled();
      }
    })();
  }

  /**
   * A cold open (no catalog in hand as it began, or only a stale one) decides
   * its Season and Last chance tabs from its first settled catalog, once, as decideLeavingTab
   * does Leaving soon. A Season or Last chance link the open couldn't land on
   * then goes to whichever of the two it shows.
   */
  private decideColdSeasonTabs(): void {
    if (this.seasonDecided || !this.isModalOpen || this.cosmetics === null) {
      return;
    }
    this.seasonDecided = true;
    this.decideSeasonTabs();
    const wanted = this.wantedSeasonTab;
    this.wantedSeasonTab = null;
    // Only if the player hasn't moved on from where the open landed.
    if (
      this.affiliateCode === null &&
      wanted !== null &&
      this.activeTab === this.wantedSeasonFrom
    ) {
      if (wanted === "season" && this.seasonVisible) {
        this.setActiveTab("season");
      } else if (this.lastChanceVisible) {
        this.setActiveTab("last_chance");
      }
    }
    // A stale catalog's Season or Last chance tab the fresh one no longer
    // shows: never sit on it. After the link, so this move isn't mistaken for
    // the player's.
    if (
      (this.activeTab === "season" && !this.seasonVisible) ||
      (this.activeTab === "last_chance" && !this.lastChanceVisible)
    ) {
      this.setActiveTab(this.featuredVisible ? "featured" : "packs");
    }
  }

  /**
   * Leaving soon joins this open only if the open's first settled catalog
   * has a buyable announced leaver, and then stays for the whole open
   * (UX§2.3). A `sub=leaving` it doesn't show lands as untargeted (Today).
   */
  private decideLeavingTab(wantsLeaving: boolean): void {
    if (!this.leavingDecided && this.isModalOpen) {
      this.leavingDecided = true;
      this.leavingVisible =
        this.affiliateCode === null &&
        !this.swapSurfacesEnded() &&
        leavingGroups(this.resolvedPurchasables(), this.swap()).length > 0;
    }
    if (this.cosmeticsSubTab === "leaving" && !this.leavingVisible) {
      this.cosmeticsSubTab = "patterns";
      if (wantsLeaving && this.activeTab === "cosmetics") {
        this.setActiveTab(this.featuredVisible ? "featured" : "packs");
      }
      // Patterns is what's shown now, so a later pick of it isn't a change.
      this.noteTab();
    }
  }

  /**
   * Which tab an open lands on, set before onOpen's first await so BaseModal
   * enters it once. A valid `tab` is BaseModal's to apply. `sub` or `item`
   * without one opens Cosmetics. Anything else is untargeted: its first
   * onOpen lands on Featured, or on Packs while Featured is hidden; a router
   * call that follows on the already-open store changes nothing.
   */
  private chooseOpeningTab(
    args: Record<string, unknown> | undefined,
    affiliate: string | null,
  ): void {
    const first = this.firstOnOpen;
    this.firstOnOpen = false;
    if (affiliate === null) {
      const tabs = this.modalConfig().tabs ?? [];
      const validTab =
        typeof args?.tab === "string" && tabs.some((t) => t.key === args.tab);
      const targetsItem =
        typeof args?.sub === "string" || typeof args?.item === "string";
      if (!validTab && targetsItem) {
        if (first) this.activeTab = "cosmetics";
        else this.setActiveTab("cosmetics");
      } else if (!validTab && first) {
        this.activeTab = this.featuredVisible ? "featured" : "packs";
      }
    }
    // Never sit on a Featured tab this open doesn't show.
    if (this.activeTab === "featured" && !this.featuredVisible) {
      this.activeTab = "packs";
    }
    // Nor on a Season or Last chance tab it doesn't show.
    if (
      (this.activeTab === "season" && !this.seasonVisible) ||
      (this.activeTab === "last_chance" && !this.lastChanceVisible)
    ) {
      this.activeTab = this.featuredVisible ? "featured" : "packs";
    }
  }

  /** Records this opening's entry point once; see openSource. */
  private noteOpenSource(args?: Record<string, unknown>): void {
    if (this.openCounted) {
      // A route into the store already open (the "not enough Plutonium"
      // dialog sending a Buy here to Packs) is the same visit: count nothing,
      // but its `from` mustn't stay in the URL either. In a microtask, after
      // the router has finished applying the route.
      if (args?.from !== undefined) queueMicrotask(() => this.dropFromParam());
      return;
    }
    try {
      const pending = this.openSource !== null;
      // A later call in the same task that carries args says more.
      if (!pending || args !== undefined) {
        this.openSource = storeOpenSource(args);
      }
      if (pending) return;
      queueMicrotask(() => {
        if (this.openSource === null || this.openCounted) return;
        this.openCounted = true;
        this.tracker?.open(this.openSource);
        this.dropFromParam();
      });
    } catch {
      // Analytics must never break the store.
    }
  }

  /**
   * Takes the entry point out of the URL once its open is counted, so a
   * reload, a Back or a copied link isn't counted again under it (it's
   * "link").
   */
  private dropFromParam(): void {
    try {
      modalRouter.syncArgs(this.routerName, { from: "" });
    } catch {
      // Analytics must never break the store.
    }
  }

  protected onClose(): void {
    this.openSource = null;
    this.openCounted = false;
    this.tracker?.close();
    // The store hides rather than disconnects: stop the flash card's exposure
    // clock now, before the observer reports it hidden. Reopening re-observes.
    const flash = this.querySelector(FLASH_EXPOSURE_SELECTOR);
    if (flash !== null) exposureWatcher.unobserve(flash);
    this.dealRollover = null;
    this.shownFlashPromotionId = null;
    if (this.saleEndTimer !== null) clearTimeout(this.saleEndTimer);
    this.saleEndTimer = null;
    this.clearNewEnd();
    this.clearDailyPicksRollover();
    if (this.saleRetryTimer !== null) clearTimeout(this.saleRetryTimer);
    this.saleRetryTimer = null;
    this.saleRefetchGeneration++;
    this.clearCatalogEnd();
    this.catalogRefetch.reset();
    this.seasonPlaceholderHeight = null;
    this.swapPlaceholderHeight = null;
    this.swapSeenAhead = null;
    this.seasonSeenAhead = null;
    // The store hides via CSS (inline modal), so the tiles never disconnect
    // and an open card-payment modal — portaled to <body> — would float over
    // the play page after Escape closes the store. Close it explicitly.
    for (const inline of this.querySelectorAll<InlineCheckout>(
      "inline-checkout",
    )) {
      inline.closeCardModal();
    }
    // Likewise the Card sub-tab's large preview: left open, its Tab trap
    // would hold keyboard focus on a hidden page.
    this.querySelector<CardStoreGrid>("card-store-grid")?.closePreview();
    this.affiliateCode = null;
    this.openedPack = null;
    this.previewingCosmetic = null;
    this.pages.reset();
    this.requestedItem = null;
    this.selectVisible(this.groupsForTab(this.activeTab));
  }

  public async refresh() {
    this.requestUpdate();
  }
}
