import type { ColorPalette, Pattern } from "@openfront/shared/CosmeticSchemas";
import { html, LitElement, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { fetchColourSetOffers, purchaseColourSet } from "../Api";
import { currentPublicId } from "../Auth";
import {
  colourSetPrice,
  type ColourSetOfferInfo,
  openColourSetOffer,
} from "../ColourSetOffer";
import {
  cancelledPurchaseKey,
  notAvailableMessage,
  reloadCosmetics,
  translateCosmetic,
} from "../Cosmetics";
import { showInGameAlert } from "../InGameModal";
import {
  onServerClockChange,
  serverClockMovedFrom,
  serverClockOffset,
  serverNow,
} from "../ServerClock";
import { shownPrice } from "../ShownPrice";
import { storePlatform } from "../tracking/StoreTracking";
import { translateText } from "../Utils";
import "./CapIcon";
import { renderPatternPreview } from "./PatternPreview";
import "./PlutoniumIcon";

export type ColourSetOfferOutcome = "bought" | "closed";

/**
 * The colour-set offer's prompt: the pattern's remaining colours, all ticked
 * to start. All of them are 60% off together, any fewer 40% off each (see
 * ColourSetOffer.ts). Shown once after the first colour is bought, and
 * reopened from the Store and Inventory while the offer lasts. It buys
 * through POST /shop/purchase/colour-set and says how that went itself.
 */
@customElement("colour-set-offer-dialog")
export class ColourSetOfferDialog extends LitElement {
  @property({ attribute: false }) offer!: ColourSetOfferInfo;
  @property({ attribute: false }) pattern!: Pattern;
  @property({ attribute: false }) palettes: Record<string, ColorPalette> = {};
  // The account the offer was read for: the purchase is sent only while it
  // is still the signed-in one.
  @property({ attribute: false }) boughtAs!: string;

  @state() private selected = new Set<string>();
  @state() private busy = false;
  // The server's price after a price_changed refusal, for the selection it
  // was quoted for; dropped as soon as the selection changes.
  @state() private quoted: { key: string; amount: number } | null = null;
  // The price on screen at the last render: what Buy sends as
  // expectedAmount, so a price that moved since is refused, not charged.
  private shownAmount = 0;

  onDone: (outcome: ColourSetOfferOutcome) => void = () => {};

  createRenderRoot() {
    return this;
  }

  // Redraws the dialog when its price stops holding: the pattern's window
  // closes (it shows unavailable and Buy disables) or its sale ends.
  private priceEndTimer: ReturnType<typeof setTimeout> | null = null;
  // The server clock offset the deadline was last judged under.
  private priceEndOffset = 0;
  private stopClockWatch: (() => void) | null = null;

  connectedCallback() {
    super.connectedCallback();
    this.selected = new Set(this.offer.remaining);
    // A later API response that really moves the server clock (beyond the
    // Date header's one-second resolution) moves when the deadline falls on
    // the device's clock: redraw (it may have passed, or, on a device clock
    // that ran fast, not yet) and time it again, armed or not.
    this.stopClockWatch = onServerClockChange(() => {
      if (serverClockMovedFrom(this.priceEndOffset)) {
        this.requestUpdate();
        this.schedulePriceEnd();
      }
    });
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.stopClockWatch?.();
    this.stopClockWatch = null;
    this.clearPriceEnd();
  }

  protected updated(changed: PropertyValues) {
    super.updated(changed);
    if (changed.has("pattern")) this.schedulePriceEnd();
  }

  private schedulePriceEnd() {
    this.clearPriceEnd();
    if (!this.isConnected) return;
    const now = serverNow();
    // The offset this was judged under, even when nothing is left to time:
    // a dialog shown unavailable by a fast device clock comes back if a
    // correction says its window hasn't ended yet.
    this.priceEndOffset = serverClockOffset();
    const next = Math.min(
      ...[this.pattern.availableUntil, this.pattern.promotion?.endsAt]
        .map((at) => (at === undefined ? NaN : Date.parse(at)))
        .filter((at) => at > now),
    );
    if (!Number.isFinite(next)) return;
    // setTimeout overflows past ~24.8 days; it re-arms when it fires.
    this.priceEndTimer = setTimeout(
      () => {
        this.priceEndTimer = null;
        this.requestUpdate();
        // A timer that ran early (a new server clock offset) arms again.
        this.schedulePriceEnd();
      },
      Math.min(next - now, 2 ** 31 - 1),
    );
  }

  private clearPriceEnd() {
    if (this.priceEndTimer !== null) clearTimeout(this.priceEndTimer);
    this.priceEndTimer = null;
  }

  private get currency(): "hard" | "soft" {
    return this.offer.currencyType;
  }

  private selectionKey(): string {
    return [...this.selected].sort().join(",");
  }

  /**
   * The price of the selection, or null once the pattern can't be bought
   * (its window closed while the dialog was open): never shown as free.
   */
  private price() {
    const shown = shownPrice(this.pattern, this.currency);
    if (shown === null) return null;
    const saleUnit = shown.price;
    const listUnit = shown.listPrice ?? saleUnit;
    const all = this.offer.remaining.every((p) => this.selected.has(p));
    const p = colourSetPrice(listUnit, saleUnit, this.selected.size, all);
    if (this.quoted !== null && this.quoted.key === this.selectionKey()) {
      return { ...p, amount: this.quoted.amount };
    }
    return p;
  }

  private toggle(palette: string) {
    if (this.busy) return;
    const next = new Set(this.selected);
    if (next.has(palette)) next.delete(palette);
    else next.add(palette);
    this.selected = next;
  }

  private finish(outcome: ColourSetOfferOutcome) {
    this.remove();
    this.onDone(outcome);
  }

  // "No thanks", the backdrop, and a newer prompt replacing this one. Not
  // while a purchase is in flight: the order may already have gone through,
  // and closing would let the caller reload before its outcome is shown.
  dismiss() {
    if (this.busy) return;
    this.finish("closed");
  }

  /** The purchase in flight and its outcome handling, if any. */
  inFlight: Promise<void> | null = null;

  private async buy() {
    if (this.busy || this.selected.size === 0) return;
    if (this.price() === null) {
      // Its window closed since the last render: show it unavailable.
      this.requestUpdate();
      return;
    }
    this.busy = true;
    this.inFlight = this.purchase().finally(() => {
      this.busy = false;
      this.inFlight = null;
    });
    await this.inFlight;
  }

  // After a price_changed refusal: the catalog now, so every selection is
  // priced from it, not only the one the server quoted.
  private async repriceFromCatalog() {
    const fresh = await reloadCosmetics();
    const pattern = fresh?.patterns[this.pattern.name];
    if (pattern !== undefined) this.pattern = pattern;
  }

  private async purchase() {
    const palettes = this.offer.remaining.filter((p) => this.selected.has(p));
    const key = this.selectionKey();
    const boughtAs = this.boughtAs;
    const result = await purchaseColourSet(
      this.pattern.name,
      palettes,
      this.currency,
      { expectedAmount: this.shownAmount, platform: storePlatform() },
      () => currentPublicId() === boughtAs,
    );
    if (result.ok) {
      await showInGameAlert(
        translateText("store.colour_set.success", {
          count: palettes.length,
          name: translateCosmetic(
            "territory_patterns.pattern",
            this.pattern.name,
          ),
        }),
      );
      this.finish("bought");
      return;
    }
    switch (result.code) {
      case "price_changed": {
        // Nothing charged: show the price now and let them decide again.
        // Buy stays locked until the catalog is re-read, which also prices
        // a refusal that came without an amount.
        // No amount: the reloaded catalog prices it, not an earlier quote.
        this.quoted =
          result.amount === undefined ? null : { key, amount: result.amount };
        const reprice = this.repriceFromCatalog();
        await showInGameAlert(translateText("store.price_changed"));
        await reprice;
        return;
      }
      case "not_available": {
        // The pattern can't be bought right now (rotated out, retired, or
        // past its window): nothing charged. The reload shows the store
        // without it.
        const reload = reloadCosmetics();
        await showInGameAlert(
          notAvailableMessage(
            result.refusal,
            translateCosmetic("territory_patterns.pattern", this.pattern.name),
          ),
        );
        await reload;
        this.finish("closed");
        return;
      }
      case "offer_unavailable":
        await showInGameAlert(translateText("store.colour_set.expired"));
        this.finish("closed");
        return;
      case "insufficient_balance":
        await showInGameAlert(translateText("store.colour_set.insufficient"));
        this.finish("closed");
        return;
      case "debt":
        await showInGameAlert(
          translateText("store.pack_debt", { debt: result.debt }),
        );
        this.finish("closed");
        return;
      case "cancelled": {
        // Nothing was sent: the account changed, or isn't known for now.
        // Said the way a single purchase says it. Only another account
        // reloads (the caller's reload shows the store for it); signed out,
        // the prompt closes; otherwise it stays for another try.
        const message = await cancelledPurchaseKey(boughtAs);
        await showInGameAlert(translateText(message));
        if (message === "store.account_changed") this.finish("bought");
        else if (message === "store.login_required") this.finish("closed");
        return;
      }
      case "unconfirmed":
        // No answer in time, and the order may have gone through: the
        // caller's reload shows what the player owns now.
        await showInGameAlert(translateText("store.colour_set.unconfirmed"));
        this.finish("bought");
        return;
      case "already_owned":
        // A retry of an order that went through: the reload shows it owned.
        await showInGameAlert(translateText("store.already_owned"));
        this.finish("bought");
        return;
      default:
        await showInGameAlert(translateText("store.purchase_failed"));
        return;
    }
  }

  render() {
    const price = this.price();
    const { amount, listAmount, percentOff } = price ?? {
      amount: 0,
      listAmount: 0,
      percentOff: 0,
    };
    this.shownAmount = amount;
    const count = this.selected.size;
    const all = this.offer.remaining.every((p) => this.selected.has(p));
    const name = translateCosmetic(
      "territory_patterns.pattern",
      this.pattern.name,
    );
    const icon =
      this.currency === "hard"
        ? html`<plutonium-icon .size=${20}></plutonium-icon>`
        : html`<cap-icon .size=${20}></cap-icon>`;
    return html`
      <div
        class="fixed inset-0 z-[10020] flex items-center justify-center bg-black/80"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.dismiss();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          class="relative mx-4 max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-amber-500/50 bg-surface p-6 shadow-2xl"
        >
          <h2 class="mb-1 text-lg font-bold text-white">
            ${translateText("store.colour_set.title", { name })}
          </h2>
          <p class="mb-4 text-sm text-white/70">
            ${translateText("store.colour_set.subtitle")}
          </p>
          <div class="mb-4 grid grid-cols-3 gap-2">
            ${this.offer.remaining.map(
              (palette) =>
                html`<label
                  class="flex cursor-pointer flex-col items-center gap-1 rounded-xl border p-2 ${
                    this.selected.has(palette)
                      ? "border-amber-400 bg-amber-400/10"
                      : "border-white/10 bg-white/5"
                  }"
                >
                  ${renderPatternPreview(
                    {
                      name: this.pattern.name,
                      patternData: this.pattern.pattern,
                      colorPalette: this.palettes[palette],
                    },
                    64,
                    64,
                  )}
                  <span class="flex items-center gap-1 text-xs text-white">
                    <input
                      type="checkbox"
                      data-offer-colour=${palette}
                      .checked=${this.selected.has(palette)}
                      ?disabled=${this.busy}
                      @change=${() => this.toggle(palette)}
                    />
                    ${translateCosmetic(
                      "territory_patterns.color_palette",
                      palette,
                    )}
                  </span>
                </label>`,
            )}
          </div>
          ${
            price === null
              ? html`<p
                  data-offer-unavailable
                  class="mb-5 text-sm font-bold text-white/70"
                >
                  ${translateText("store.colour_set.unavailable", { name })}
                </p>`
              : html`<p
                    data-offer-label
                    class="mb-1 text-sm font-bold text-amber-300"
                  >
                    ${
                      all
                        ? translateText("store.colour_set.all_off", {
                            count,
                            percent: percentOff,
                          })
                        : translateText("store.colour_set.each_off", {
                            percent: percentOff,
                          })
                    }
                  </p>
                  <p
                    data-offer-price
                    class="mb-5 flex items-center gap-2 text-lg font-black text-white"
                  >
                    ${icon}<span>${amount.toLocaleString()}</span>
                    ${
                      count > 0 && listAmount > amount
                        ? html`<s
                            class="text-sm font-semibold text-white/55 decoration-aquarius decoration-2"
                            ><span class="sr-only"
                              >${translateText("store.sale_was")} </span
                            >${listAmount.toLocaleString()}</s
                          >`
                        : ""
                    }
                  </p>`
          }
          <div class="flex gap-3">
            <button
              data-offer-dismiss
              ?disabled=${this.busy}
              @click=${() => this.dismiss()}
              class="flex-1 rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-white/60 transition-all hover:bg-white/10 hover:text-white/80 disabled:pointer-events-none disabled:opacity-50"
            >
              ${translateText("store.colour_set.no_thanks")}
            </button>
            <button
              data-offer-buy
              ?disabled=${count === 0 || this.busy || price === null}
              @click=${() => void this.buy()}
              class="flex-1 rounded-xl border-0 bg-amber-600 px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-white transition-all hover:bg-amber-700 disabled:pointer-events-none disabled:opacity-50"
            >
              ${translateText("store.colour_set.buy", { count })}
            </button>
          </div>
        </div>
      </div>
    `;
  }
}

const openDialog = () =>
  document.querySelector<ColourSetOfferDialog>("colour-set-offer-dialog");

// Once no prompt has a purchase in flight.
async function idle(): Promise<void> {
  for (let open = openDialog(); open?.inFlight; open = openDialog()) {
    await open.inFlight;
  }
}

// "closed" for the post-purchase caller, which reloads: not while another
// prompt's purchase is in flight, which the reload would cut off.
async function closeWhenIdle(): Promise<"closed"> {
  await idle();
  return "closed";
}

/**
 * Open the prompt for an offer; resolves once it closes. One prompt at a
 * time: one whose purchase is in flight is waited out (its caller may be
 * about to reload), and an idle one is closed, its caller told "closed".
 */
export async function showColourSetOffer(
  offer: ColourSetOfferInfo,
  pattern: Pattern,
  palettes: Record<string, ColorPalette>,
  boughtAs: string,
): Promise<ColourSetOfferOutcome> {
  await idle();
  openDialog()?.dismiss();
  const dialog = document.createElement(
    "colour-set-offer-dialog",
  ) as ColourSetOfferDialog;
  dialog.offer = offer;
  dialog.pattern = pattern;
  dialog.palettes = palettes;
  dialog.boughtAs = boughtAs;
  return new Promise((resolve) => {
    dialog.onDone = resolve;
    document.body.appendChild(dialog);
  });
}

/**
 * Straight after a player's first colour of `pattern`: show the offer if the
 * API opened one in the currency they just paid with. Resolves "closed" at
 * once when there is none, so the purchase flow carries on. `flares` are
 * the colours the player owns (with the one just bought), and `boughtAs` the
 * account that bought it.
 */
export async function offerColourSetAfterPurchase(
  pattern: Pattern,
  currency: "hard" | "soft",
  palettes: Record<string, ColorPalette>,
  flares: readonly string[],
  boughtAs: string,
): Promise<ColourSetOfferOutcome> {
  const offers = await fetchColourSetOffers();
  if (offers === false) return closeWhenIdle();
  const offer = openColourSetOffer(offers, pattern.name, flares);
  if (offer === null || offer.currencyType !== currency) {
    return closeWhenIdle();
  }
  return showColourSetOffer(offer, pattern, palettes, boughtAs);
}
