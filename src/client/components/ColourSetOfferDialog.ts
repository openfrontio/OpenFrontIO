import type { ColorPalette, Pattern } from "@openfront/shared/CosmeticSchemas";
import { html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { fetchColourSetOffers, purchaseColourSet } from "../Api";
import {
  colourSetPrice,
  type ColourSetOfferInfo,
  openColourSetOffer,
} from "../ColourSetOffer";
import { translateCosmetic } from "../Cosmetics";
import { showInGameAlert } from "../InGameModal";
import { shownPrice } from "../ShownPrice";
import { storePlatform } from "../StoreTracking";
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

  @state() private selected = new Set<string>();
  @state() private busy = false;
  // The server's price after a price_changed refusal, for the selection it
  // was quoted for; dropped as soon as the selection changes.
  @state() private quoted: { key: string; amount: number } | null = null;

  onDone: (outcome: ColourSetOfferOutcome) => void = () => {};

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.selected = new Set(this.offer.remaining);
  }

  private get currency(): "hard" | "soft" {
    return this.offer.currencyType;
  }

  private selectionKey(): string {
    return [...this.selected].sort().join(",");
  }

  private price() {
    const shown = shownPrice(this.pattern, this.currency);
    const saleUnit = shown?.price ?? 0;
    const listUnit = shown?.listPrice ?? saleUnit;
    const all = this.offer.remaining.every((p) => this.selected.has(p));
    const p = colourSetPrice(listUnit, saleUnit, this.selected.size, all);
    if (this.quoted !== null && this.quoted.key === this.selectionKey()) {
      return { ...p, amount: this.quoted.amount };
    }
    return p;
  }

  private toggle(palette: string) {
    const next = new Set(this.selected);
    if (next.has(palette)) next.delete(palette);
    else next.add(palette);
    this.selected = next;
  }

  private finish(outcome: ColourSetOfferOutcome) {
    this.remove();
    this.onDone(outcome);
  }

  private async buy() {
    if (this.busy || this.selected.size === 0) return;
    this.busy = true;
    const palettes = this.offer.remaining.filter((p) => this.selected.has(p));
    const { amount } = this.price();
    const result = await purchaseColourSet(
      this.pattern.name,
      palettes,
      this.currency,
      { expectedAmount: amount, platform: storePlatform() },
    );
    this.busy = false;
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
      case "price_changed":
        // Nothing charged: show the price now and let them decide again.
        if (result.amount !== undefined) {
          this.quoted = { key: this.selectionKey(), amount: result.amount };
        }
        await showInGameAlert(translateText("store.price_changed"));
        return;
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
    const { amount, listAmount, percentOff } = this.price();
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
          if (e.target === e.currentTarget) this.finish("closed");
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          class="relative mx-4 w-full max-w-md rounded-2xl border border-amber-500/50 bg-surface p-6 shadow-2xl"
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
          <p data-offer-label class="mb-1 text-sm font-bold text-amber-300">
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
          </p>
          <div class="flex gap-3">
            <button
              data-offer-dismiss
              @click=${() => this.finish("closed")}
              class="flex-1 rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-white/60 transition-all hover:bg-white/10 hover:text-white/80"
            >
              ${translateText("store.colour_set.no_thanks")}
            </button>
            <button
              data-offer-buy
              ?disabled=${count === 0 || this.busy}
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

/** Open the prompt for an offer; resolves once it closes. */
export function showColourSetOffer(
  offer: ColourSetOfferInfo,
  pattern: Pattern,
  palettes: Record<string, ColorPalette>,
): Promise<ColourSetOfferOutcome> {
  document.querySelector("colour-set-offer-dialog")?.remove();
  const dialog = document.createElement(
    "colour-set-offer-dialog",
  ) as ColourSetOfferDialog;
  dialog.offer = offer;
  dialog.pattern = pattern;
  dialog.palettes = palettes;
  return new Promise((resolve) => {
    dialog.onDone = resolve;
    document.body.appendChild(dialog);
  });
}

/**
 * Straight after a player's first colour of `pattern`: show the offer if the
 * API opened one in the currency they just paid with. Resolves "closed" at
 * once when there is none, so the purchase flow carries on.
 */
export async function offerColourSetAfterPurchase(
  pattern: Pattern,
  currency: "hard" | "soft",
  palettes: Record<string, ColorPalette>,
): Promise<ColourSetOfferOutcome> {
  const offers = await fetchColourSetOffers();
  if (offers === false) return "closed";
  const offer = openColourSetOffer(offers, pattern.name);
  if (offer === null || offer.currencyType !== currency) return "closed";
  return showColourSetOffer(offer, pattern, palettes);
}
