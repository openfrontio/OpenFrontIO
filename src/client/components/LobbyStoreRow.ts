import type { StorePlacement } from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getUserMe } from "../Api";
import { currentPublicId } from "../Auth";
import {
  fetchCosmetics,
  groupCosmeticVariants,
  purchaseCosmeticInPlace,
  type PurchaseResult,
  type ResolvedCosmetic,
  resolveCosmetics,
} from "../Cosmetics";
import { COSMETICS_CHANGED } from "../Experiments";
import { featuredSections } from "../FeaturedPicks";
import { showInGameAlert } from "../InGameModal";
import { all, on, whileConnected } from "../Lifecycle";
import { serverNow } from "../ServerClock";
import { type PricedItem, shownPrice } from "../ShownPrice";
import { availableAt } from "../StoreAvailability";
import { StoreTracker } from "../tracking/StoreTracking";
import { translateText } from "../Utils";
import {
  cosmeticDisplayName,
  cosmeticSelectionLabel,
} from "./CosmeticPresentation";
import "./CosmeticCard";
import { isPreviewableCosmetic } from "./CosmeticPreviewBubble";
import "./CosmeticPreviewModal";
import "./inventory/InventoryBuyDialog";
import "./PurchaseButton";

// The join lobby's store row: the treatment arm of the lobby_store ui test
// (infra docs/ui-experiments.md), and of the home_store test in the homepage's
// Streaming Now slot (HomeStoreSlot, layout "home", placed as home_store). Everything the player can buy in place, the
// store's Featured picks first (the flash deal, then new, then on sale), as
// many as fit up to five, with arrows to cycle through the rest. A card opens
// the item's in-game preview over the lobby with its buy button (a flag or
// crown, which has none, its buy dialog), bought in place; every event and
// purchase placed as join_lobby (or the placement it is given).

const ROW_MAX = 5;
// Pixel widths that size the row: a card, the gap between cards, and the two
// arrows with their gaps.
const CARD = 83;
const GAP = 8;
const ARROWS = 72;
// What purchaseCosmeticInPlace buys. Bundles and currency packs check out
// through their own flows, which belong in the store.
const ROW_TYPES = new Set<ResolvedCosmetic["type"]>([
  "pattern",
  "skin",
  "flag",
  "crown",
  "effect",
]);

/** The row's items: every one the player can buy in place, a skin's
 * palettes as one, the Featured picks first. */
export function lobbyStorePicks(
  items: readonly ResolvedCosmetic[],
): ResolvedCosmetic[] {
  // An item whose window has closed is gone, as in the store's lists.
  const now = serverNow();
  const sellable = items.filter(
    (r) =>
      r.relationship === "purchasable" &&
      ROW_TYPES.has(r.type) &&
      availableAt(r.cosmetic, now),
  );
  const { deal, new: fresh, sale } = featuredSections(sellable, Infinity);
  const featured = [...(deal ? [deal] : []), ...fresh, ...sale];
  const shown = new Set(featured.flatMap((group) => group.map((r) => r.key)));
  const skins = (r: ResolvedCosmetic) =>
    r.type === "pattern" || r.type === "skin";
  const rest = [
    ...groupCosmeticVariants(sellable.filter(skins)),
    ...sellable.filter((r) => !skins(r)).map((r) => [r]),
  ].filter((group) => !group.some((r) => shown.has(r.key)));
  return [...featured, ...rest].map((group) => group[0]);
}

@customElement("lobby-store-row")
export class LobbyStoreRow extends LitElement {
  /** Where its events and purchases are placed. */
  @property({ attribute: false }) placement: StorePlacement = {
    kind: "join_lobby",
  };
  /** "home": a bubble filling the homepage's Streaming Now slot. */
  @property() layout: "lobby" | "home" = "lobby";
  @state() private picks: ResolvedCosmetic[] = [];
  /** How many cards fit across, at most ROW_MAX. */
  @state() private perRow = ROW_MAX;
  /** Where the shown row starts in picks; the arrows move it a row. */
  @state() private start = 0;
  /** The flag or crown whose buy dialog is open. */
  @state() private viewing: ResolvedCosmetic | null = null;
  /** The item open in the full-screen in-game preview. */
  @state() private previewing: ResolvedCosmetic | null = null;
  // The account signed in when the preview or dialog opened. Its buy is sent
  // only as this account (purchaseCosmeticInPlace's signedInAs): a sign-in
  // while it is open must not charge an account it never showed. Null (no
  // account known then) refuses the buy.
  private openedAs: string | null = null;

  private tracker: StoreTracker | null = null;
  private loadSeq = 0;
  private resize: ResizeObserver | null = null;
  private measured: Element | null = null;

  createRenderRoot() {
    return this;
  }

  constructor() {
    super();
    whileConnected(this, () =>
      all(
        on(document, COSMETICS_CHANGED, this.onChanged),
        on(document, "userMeResponse", this.onChanged),
      ),
    );
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.tracker = new StoreTracker();
    void this.load();
  }

  disconnectedCallback(): void {
    this.tracker?.flush();
    this.tracker?.dispose();
    this.tracker = null;
    this.resize?.disconnect();
    this.resize = null;
    this.measured = null;
    super.disconnectedCallback();
  }

  // A refetched catalog (new prices) or a new profile (a purchase owns the
  // item now) picks again.
  private onChanged = (): void => {
    void this.load();
  };

  private async load(): Promise<void> {
    const seq = ++this.loadSeq;
    try {
      const [cosmetics, me] = await Promise.all([
        fetchCosmetics(),
        getUserMe(),
      ]);
      if (seq !== this.loadSeq) return;
      this.picks = lobbyStorePicks(resolveCosmetics(cosmetics, me, null));
      // A shorter list (an item bought): stay in range.
      if (this.start >= this.picks.length) this.start = 0;
    } catch {
      // The lobby never breaks for the store: no row.
      if (seq === this.loadSeq) this.picks = [];
    }
  }

  protected updated(): void {
    this.watchWidth();
    const tracker = this.tracker;
    if (tracker === null || typeof IntersectionObserver === "undefined") return;
    tracker.releaseDetached();
    for (const el of this.querySelectorAll<HTMLElement>(
      "[data-lobby-store-item][data-cosmetic-key]",
    )) {
      tracker.observe(el, el.dataset.cosmeticKey!, this.placement);
    }
  }

  private trackClick(resolved: ResolvedCosmetic): void {
    try {
      this.tracker?.click(resolved.key, this.placement);
    } catch {
      // Analytics must never break the click.
    }
  }

  // The section is measured, not the host: a custom element is inline.
  private watchWidth(): void {
    const section = this.querySelector("[data-lobby-store]");
    if (section === this.measured || typeof ResizeObserver === "undefined")
      return;
    this.resize ??= new ResizeObserver(([entry]) =>
      this.fit(entry.contentRect.width),
    );
    this.resize.disconnect();
    this.measured = section;
    if (section) this.resize.observe(section);
  }

  private fit(width: number): void {
    const fits = Math.floor((width - ARROWS + GAP) / (CARD + GAP));
    this.perRow = Math.max(1, Math.min(ROW_MAX, fits));
  }

  /** The perRow picks from start, wrapping round to the first. */
  private visible(): ResolvedCosmetic[] {
    const n = this.picks.length;
    return Array.from(
      { length: Math.min(this.perRow, n) },
      (_, i) => this.picks[(this.start + i) % n],
    );
  }

  private step(by: number): void {
    const n = this.picks.length;
    this.start = (((this.start + by) % n) + n) % n;
  }

  private renderArrow(by: number) {
    if (this.picks.length <= this.perRow) return nothing;
    const next = by > 0;
    return html`<button
      type="button"
      ?data-lobby-store-next=${next}
      ?data-lobby-store-previous=${!next}
      aria-label=${translateText(
        next
          ? "public_lobby.store_row_next"
          : "public_lobby.store_row_previous",
      )}
      class="flex h-11 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-2xl font-bold text-white/60 hover:bg-white/10 hover:text-white"
      @click=${() => this.step(by)}
    >
      ${next ? "›" : "‹"}
    </button>`;
  }

  private open(resolved: ResolvedCosmetic): void {
    this.trackClick(resolved);
    this.openedAs = currentPublicId();
    if (isPreviewableCosmetic(resolved)) this.previewing = resolved;
    else this.viewing = resolved;
  }

  // Buys in place (purchaseCosmeticInPlace): purchaseCosmetic reloads the
  // page, which would take the player out of the lobby. Owned: the preview or
  // dialog closes, and the fresh profile it broadcasts picks again, so the item
  // leaves the row. A shortfall goes back to the button's box.
  private async buy(
    resolved: ResolvedCosmetic,
    method: "hard" | "soft",
    shownAmount?: number,
  ): Promise<PurchaseResult> {
    const outcome = await purchaseCosmeticInPlace(
      resolved,
      method,
      this.placement,
      undefined,
      this.openedAs,
      // What the confirm box showed: the server refuses to charge more.
      shownAmount,
    );
    switch (outcome.kind) {
      case "owned":
        this.viewing = null;
        this.previewing = null;
        if (outcome.notice) await showInGameAlert(outcome.notice);
        return;
      case "insufficient":
        return outcome.info;
      case "unreachable":
        await showInGameAlert(translateText("win_modal.server_unreachable"));
        return;
      case "unconfirmed":
        await showInGameAlert(translateText("win_modal.purchase_unconfirmed"));
        return;
      case "signed_out":
      case "failed":
        await showInGameAlert(
          translateText("win_modal.purchase_failed_not_charged"),
        );
        return;
      default:
        return;
    }
  }

  private renderDialog() {
    const viewing = this.viewing;
    if (viewing === null) return nothing;
    return html`<inventory-buy-dialog
      .resolved=${viewing}
      .onPurchase=${(method: "hard" | "soft", shown?: number) =>
        this.buy(viewing, method, shown)}
      .onClose=${() => (this.viewing = null)}
    ></inventory-buy-dialog>`;
  }

  private renderPreview() {
    const previewing = this.previewing;
    if (previewing === null) return nothing;
    return html`<cosmetic-preview-modal
      .resolved=${previewing}
      .action=${this.renderBuy(previewing)}
      @close-preview=${() => (this.previewing = null)}
    ></cosmetic-preview-modal>`;
  }

  // The buy dialog's button: the same shownPrice values, bought in place.
  private renderBuy(resolved: ResolvedCosmetic) {
    const priced = resolved.cosmetic as PricedItem | null;
    if (priced === null) return undefined;
    const hard = shownPrice(priced, "hard");
    const soft = shownPrice(priced, "soft");
    return html`<purchase-button
      .priceHard=${hard?.price ?? null}
      .priceSoft=${soft?.price ?? null}
      .listPriceHard=${hard?.listPrice ?? null}
      .listPriceSoft=${soft?.listPrice ?? null}
      .promotion=${priced.promotion ?? null}
      .rarity=${resolved.cosmetic?.rarity ?? "common"}
      .itemName=${cosmeticSelectionLabel(resolved)}
      .busyKey=${resolved.key}
      .onPurchaseHard=${
        hard ? (shown?: number) => this.buy(resolved, "hard", shown) : undefined
      }
      .onPurchaseSoft=${
        soft ? (shown?: number) => this.buy(resolved, "soft", shown) : undefined
      }
    ></purchase-button>`;
  }

  render() {
    if (this.picks.length === 0) return nothing;
    const shown = this.visible();
    // At home it is the Streaming Now bubble's twin. .streaming-live lets the
    // play-page strip switch to its 2-column grid, as Streaming Now does.
    const home = this.layout === "home";
    return html`
      <section
        data-lobby-store
        class=${
          home
            ? "streaming-live flex h-full flex-col justify-center rounded-xl bg-surface px-3 py-2"
            : "mt-6 pb-6"
        }
      >
        <h3
          class=${
            home
              ? "mb-2 text-xs font-bold uppercase tracking-wider text-white/70"
              : "mb-3 text-center text-[10px] font-bold uppercase tracking-widest text-white/40"
          }
        >
          ${translateText("public_lobby.store_row_title")}
        </h3>
        <div class="flex items-center justify-center gap-1">
          ${this.renderArrow(-this.perRow)}
          <div
            class="grid gap-2"
            style="grid-template-columns: repeat(${shown.length}, ${CARD}px)"
          >
            ${shown.map(
              (resolved) => html`
                <button
                  type="button"
                  data-lobby-store-item
                  data-cosmetic-key=${resolved.key}
                  aria-label=${cosmeticDisplayName(resolved)}
                  class="block h-full min-w-0 cursor-pointer rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                  @click=${() => this.open(resolved)}
                >
                  <cosmetic-card
                    class="block h-full"
                    showNewBadge
                    compact
                    .showName=${false}
                    .showSwatches=${false}
                    .interactive=${false}
                    .resolved=${resolved}
                  ></cosmetic-card>
                </button>
              `,
            )}
          </div>
          ${this.renderArrow(this.perRow)}
        </div>
        ${this.renderDialog()} ${this.renderPreview()}
      </section>
    `;
  }
}
