import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import type { LevelBadge } from "@openfront/shared/LevelBadgeWire";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { ResolvedCosmetic } from "../Cosmetics";
import type { StarterPackView } from "../StarterPack";
import { translateText } from "../Utils";
import "./card/PlayerCard";
import {
  buildPlayerCardView,
  type PlayerCardView,
} from "./card/PlayerCardModel";
import "./CosmeticCard";
import { cosmeticSelectionLabel } from "./CosmeticPresentation";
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

  private renderItem(item: ResolvedCosmetic): TemplateResult {
    // The name goes in the action slot, which puts it under the artwork. An
    // item with no in-game preview is a plain tile, not a button that does
    // nothing.
    return html`<cosmetic-card
      class="block h-full min-w-0"
      .resolved=${item}
      .interactive=${isPreviewableCosmetic(item)}
      .showName=${false}
      .onActivate=${(active: ResolvedCosmetic) => this.openPreview(active)}
      .actionContent=${html`<span
        class="block break-words text-center text-sm font-bold capitalize leading-tight text-white"
        >${cosmeticSelectionLabel(item)}</span
      >`}
    ></cosmetic-card>`;
  }

  private renderPlutonium(): TemplateResult {
    // The same shell as the item tiles beside it.
    return html`<div
      data-starter-plutonium
      data-cosmetic-shell
      data-cosmetic-rarity="common"
      class="flex h-full min-w-0 flex-col rounded-xl border"
    >
      <div class="w-full flex-1 px-3 pb-3 pt-2">
        <div
          aria-hidden="true"
          class="flex aspect-square w-full items-center justify-center overflow-hidden rounded-lg bg-white/5"
        >
          <plutonium-icon .size=${56}></plutonium-icon>
        </div>
      </div>
      <span
        class="px-3 pb-3 pt-2 text-center text-sm font-bold leading-tight text-white"
        >${translateText("store.starter_pack_plutonium", {
          amount: this.view.pack.amount.toLocaleString(),
        })}</span
      >
    </div>`;
  }

  private renderBuyArea(): TemplateResult {
    // A blocked pack has no price, so nothing for a discount to be off.
    const buyable = this.view.state === "buyable";
    const percent = this.view.pack.percentOff;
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
      <div
        class="w-full [&_button]:min-h-14 [&_button]:text-2xl [&_.purchase-btn-wrap]:mt-0"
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
