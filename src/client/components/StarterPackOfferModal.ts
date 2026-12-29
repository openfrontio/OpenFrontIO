import { html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import { type Cleanup, on } from "../Lifecycle";
import type { StarterPackView } from "../StarterPack";
import { translateText } from "../Utils";
import type { PlayerCardView } from "./card/PlayerCardModel";
import "./StarterPackCard";

export type StarterOfferSource = "starter_offer_win" | "starter_offer_home";

/**
 * The starter pack offer, popped out over the page (StarterPackOffer.ts says
 * when). It shows the store's own starter pack card. It never charges:
 * Buy opens the store's Featured tab, where the pack is first and checkout
 * runs as it always does. The close button, Not now, Escape and a click on
 * the backdrop only close it.
 */
@customElement("starter-pack-offer")
export class StarterPackOffer extends LitElement {
  @property({ attribute: false }) view!: StarterPackView;
  @property({ attribute: false }) cardView: PlayerCardView | null = null;
  @property({ attribute: false }) source: StarterOfferSource =
    "starter_offer_home";
  @property({ attribute: false }) onBuy: (hash: string) => void = (hash) => {
    window.location.hash = hash;
  };

  createRenderRoot() {
    return this;
  }

  private stopListening: Cleanup | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this.stopListening = on(document, "keydown", (e) => {
      if (e.key === "Escape") this.close();
    });
  }

  disconnectedCallback(): void {
    this.stopListening?.();
    this.stopListening = null;
    super.disconnectedCallback();
  }

  close(): void {
    this.remove();
  }

  private buy(): void {
    this.close();
    this.onBuy(`modal=store&tab=featured&from=${this.source}`);
  }

  render() {
    const price = this.view.pack.product?.price ?? "";
    return html`<div
      data-offer-backdrop
      class="fixed inset-0 z-[10020] flex items-center justify-center overflow-y-auto bg-black/70 p-3 backdrop-blur-sm"
      @click=${(e: Event) => {
        if (e.target === e.currentTarget) this.close();
      }}
    >
      <div
        data-offer-panel
        role="dialog"
        aria-modal="true"
        aria-label=${translateText("starter_offer.title")}
        class="relative my-auto w-full max-w-3xl rounded-2xl bg-deep-navy/95 pb-3 shadow-2xl"
      >
        <button
          type="button"
          data-offer-close
          aria-label=${translateText("starter_offer.close")}
          class="absolute right-2 top-2 z-10 flex size-9 items-center justify-center rounded-full bg-white/10 text-xl leading-none text-white hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white/60"
          @click=${() => this.close()}
        >
          ✕
        </button>
        <p class="px-5 pr-14 pt-4 text-lg font-black text-white sm:text-xl">
          ${translateText("starter_offer.title")}
        </p>
        <starter-pack-card
          class="block"
          .view=${this.view}
          .cardView=${this.cardView}
          .previewable=${false}
          .actionContent=${html`<div class="flex flex-col gap-2">
            <button
              type="button"
              data-offer-buy
              class="min-h-14 w-full rounded-xl bg-gradient-to-r from-aquarius to-malibu-blue px-4 text-2xl font-black text-white shadow-lg hover:brightness-110 focus-visible:ring-2 focus-visible:ring-white/60"
              @click=${() => this.buy()}
            >
              ${translateText("starter_offer.buy", { price })}
            </button>
            <button
              type="button"
              data-offer-dismiss
              class="w-full rounded-lg py-2 text-sm font-bold text-dawn-blue hover:text-white"
              @click=${() => this.close()}
            >
              ${translateText("starter_offer.not_now")}
            </button>
          </div>`}
        ></starter-pack-card>
      </div>
    </div>`;
  }
}

/** Put the offer on the page. Returns it, already connected. */
export function openStarterPackOffer(opts: {
  view: StarterPackView;
  cardView: PlayerCardView | null;
  source: StarterOfferSource;
  onBuy?: (hash: string) => void;
}): StarterPackOffer {
  document.querySelector("starter-pack-offer")?.remove();
  const el = document.createElement("starter-pack-offer") as StarterPackOffer;
  el.view = opts.view;
  el.cardView = opts.cardView;
  el.source = opts.source;
  if (opts.onBuy) el.onBuy = opts.onBuy;
  document.body.append(el);
  return el;
}
