import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import type { LevelBadge } from "@openfront/shared/LevelBadgeWire";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { ResolvedCosmetic } from "../Cosmetics";
import { priceStringToCents } from "../Payments";
import type { StarterPackView } from "../StarterPack";
import { stripeInlineAvailable } from "../StripeInline";
import { translateText } from "../Utils";
import "./card/PlayerCard";
import {
  buildPlayerCardView,
  type PlayerCardView,
} from "./card/PlayerCardModel";
// For the rarity colours of [data-cosmetic-shell], which the tiles use.
import "./CosmeticCard";
import { cosmeticDisplayName, cosmeticRarity } from "./CosmeticPresentation";
import "./CosmeticPreview";
import { isPreviewableCosmetic } from "./CosmeticPreviewBubble";
import "./PlutoniumIcon";

/** The pack's card background and title: one of each goes on the player card. */
function cardItems(view: StarterPackView) {
  const first = (type: ResolvedCosmetic["type"]) =>
    view.items.find((item) => item.type === type);
  return { background: first("cardBackground"), title: first("cardTitle") };
}

/** The viewer's own player card wearing the pack's background and title. */
export function starterPackCardView(
  view: StarterPackView,
  cosmetics: Cosmetics | null,
  username: string,
  badge: LevelBadge | null,
): PlayerCardView {
  const { background, title } = cardItems(view);
  return buildPlayerCardView(
    {
      username,
      clanTag: null,
      badge,
      card: {
        background: background?.cosmetic?.name,
        title: title?.cosmetic?.name,
        trackers: [],
      },
    },
    cosmetics,
  );
}

/**
 * The starter pack in the store: the player's card with the pack's background
 * and title on it, a tile for each other item and the Plutonium, and the buy
 * area. The Store supplies the buy button (or the "Already own" status).
 * Activating a tile raises `open-cosmetic-preview`, as a store card does.
 */
@customElement("starter-pack-card")
export class StarterPackCard extends LitElement {
  @property({ attribute: false }) view!: StarterPackView;

  @property({ attribute: false }) cardView: PlayerCardView | null = null;

  @property({ attribute: false })
  actionContent: TemplateResult | typeof nothing = nothing;

  /**
   * Whether a tile opens its preview. The store listens for the preview event;
   * the pop-out offer (StarterPackOfferModal) has no preview to open, so it
   * shows plain tiles rather than buttons that do nothing.
   */
  @property({ attribute: false }) previewable = true;

  createRenderRoot() {
    return this;
  }

  private openPreview(item: ResolvedCosmetic): void {
    this.dispatchEvent(
      new CustomEvent("open-cosmetic-preview", {
        bubbles: true,
        composed: true,
        detail: item,
      }),
    );
  }

  /**
   * One tile: a square of artwork with the name under it. Not a
   * cosmetic-card, whose info badge, preview button and sale, New and timer
   * marks would cover art this small and compete with the pack's own discount.
   * Every artwork is the same square at the top, so the names line up.
   */
  private renderTile(
    art: TemplateResult,
    label: string,
    item?: ResolvedCosmetic,
  ): TemplateResult {
    const content = html`<div
        data-starter-art
        aria-hidden="true"
        class="flex aspect-square w-full shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white/5 p-1.5"
      >
        ${art}
      </div>
      <span
        data-starter-label
        class="w-full px-1 py-2 text-center text-sm font-bold capitalize leading-tight text-white"
        >${label}</span
      >`;
    const shell =
      "flex h-full min-w-0 flex-col items-center justify-start rounded-xl border p-2";
    const rarity = item ? cosmeticRarity(item) : "common";
    // An item with no in-game preview is a plain tile, not a button that
    // does nothing.
    return item && this.previewable && isPreviewableCosmetic(item)
      ? html`<button
          type="button"
          data-starter-tile=${item.key}
          data-cosmetic-shell
          data-cosmetic-rarity=${rarity}
          class="${shell} cursor-pointer outline-none transition-transform duration-200 hover:-translate-y-1 focus-visible:ring-2 focus-visible:ring-white/60"
          @click=${() => this.openPreview(item)}
        >
          ${content}
        </button>`
      : html`<div
          data-starter-tile=${item?.key ?? "plutonium"}
          data-cosmetic-shell
          data-cosmetic-rarity=${rarity}
          class=${shell}
        >
          ${content}
        </div>`;
  }

  private renderItem(item: ResolvedCosmetic): TemplateResult {
    // The name without its colour, which the artwork shows.
    return this.renderTile(
      html`<cosmetic-preview .resolved=${item} size="card"></cosmetic-preview>`,
      cosmeticDisplayName(item),
      item,
    );
  }

  private renderPlutonium(): TemplateResult {
    return this.renderTile(
      html`<plutonium-icon .size=${56}></plutonium-icon>`,
      translateText("store.starter_pack_plutonium", {
        amount: this.view.pack.amount.toLocaleString(),
      }),
    );
  }

  /**
   * The price, where the buy button doesn't carry it: paying in the page, the
   * button says "Pay with card" instead. A price that can't be read as
   * dollars is sold by redirect, with the price on the button.
   */
  private priceBesideButton(): string | null {
    const price = this.view.pack.product?.price;
    return price !== undefined &&
      this.view.state === "buyable" &&
      stripeInlineAvailable() &&
      priceStringToCents(price) !== null
      ? price
      : null;
  }

  private renderBuyArea(): TemplateResult {
    // A blocked pack has no price, so nothing for a discount to be off.
    const buyable = this.view.state === "buyable";
    const percent = this.view.pack.percentOff;
    const price = this.priceBesideButton();
    return html`<div
      data-starter-buy
      class="flex min-w-0 flex-col gap-3 sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:self-center"
    >
      ${
        buyable && percent !== undefined
          ? // One paragraph: the discount is never read without what it is
            // compared with.
            html`<p data-starter-discount class="text-sm text-dawn-blue">
              <span class="block text-4xl font-black leading-tight text-white"
                >${translateText("store.starter_pack_percent_off", {
                  percent,
                })}</span
              >
              ${translateText("store.starter_pack_compared")}
            </p>`
          : nothing
      }
      ${
        price !== null
          ? html`<span
              data-pack-price
              class="text-3xl font-black leading-none text-white"
              >${price}</span
            >`
          : nothing
      }
      <div
        data-starter-action
        class="w-full [&_.purchase-sparkle-btn]:min-h-14 [&_.purchase-sparkle-btn]:text-2xl [&_.purchase-btn-wrap]:mt-0"
      >
        ${this.actionContent}
      </div>
      ${
        buyable
          ? html`<p class="text-sm text-dawn-blue">
              ${translateText("store.starter_pack_once")}
            </p>`
          : nothing
      }
    </div>`;
  }

  render() {
    const { pack, items } = this.view;
    const { background, title } = cardItems(this.view);
    const tiles = items.filter((item) => item !== background && item !== title);
    // In reading order the buy area follows the player card, which is also
    // where a phone shows it; from sm up it is the second column.
    return html`<section
      aria-label=${pack.displayName}
      class="mx-3 mt-3 grid grid-cols-1 gap-4 rounded-xl border border-aquarius/50 bg-gradient-to-br from-deep-navy via-deep-navy to-malibu-blue/50 p-4 shadow-[0_0_28px_rgba(63,169,245,0.25)] sm:grid-cols-[minmax(0,1fr)_minmax(11rem,15rem)] sm:gap-x-6 sm:p-5"
    >
      <div class="flex min-w-0 flex-col gap-1">
        <span
          class="text-xs font-black uppercase tracking-widest text-aquarius sm:text-sm"
          >${translateText("store.starter_pack")}</span
        >
        <h3 class="text-xl font-black leading-tight text-white sm:text-2xl">
          ${pack.displayName}
        </h3>
        ${
          background || title
            ? html`<player-card
                class="mt-2 block w-full"
                .view=${this.cardView}
              ></player-card>`
            : nothing
        }
      </div>
      ${this.renderBuyArea()}
      <div
        data-starter-items
        class="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4"
      >
        ${tiles.map((item) => this.renderItem(item))} ${this.renderPlutonium()}
      </div>
    </section>`;
  }
}
