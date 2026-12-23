import { assetUrl } from "@openfront/shared/AssetUrls";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { analytics } from "../../Analytics";
import { all, on, whileConnected } from "../../Lifecycle";
import { lastUserMeResponse } from "../../UserMeBroadcast";
import { translateText } from "../../Utils";
import { hideFloatingTooltip, showFloatingTooltip } from "../FloatingTooltip";
import "../OfIcon";
import { steamLogo } from "../SteamLogo";
import { steamDeluxeUrl } from "../SteamWishlist";

/**
 * An alpha feature Deluxe owners get first. The offer is the same for each:
 * swapping the scenario editor for the next one is a new one of these.
 */
export interface DeluxeAlphaFeature {
  /** Art shown flush left behind the card, as an asset path (images/...). */
  previewSrc: string;
  /** The badge over the art; "Alpha" when left out. */
  badgeKey?: string;
  /** The pitch on the card and the drawer. */
  bodyKey: string;
  /** The shorter pitch on the end screen. */
  compactBodyKey: string;
}

export const SCENARIO_EDITOR_FEATURE: DeluxeAlphaFeature = {
  // A stand-in until a cropped screenshot of the editor replaces it.
  previewSrc: "images/DeluxeEditorPreview.svg",
  bodyKey: "deluxe_offer.editor_body",
  compactBodyKey: "deluxe_offer.editor_body_compact",
};

/**
 * What the Deluxe Edition gives, as its store page lists it: the copy's
 * numbers. Days of early access; then boosters, each multiplying XP for a
 * number of matches or Caps for a number of wins.
 */
export const DELUXE_TERMS = {
  days: 30,
  count: 5,
  multiplier: 2,
  matches: 3,
  wins: 3,
} as const;

/** card: the scenario detail. drawer: under a modal's header. compact: the end screen. */
export type DeluxeOfferVariant = "card" | "drawer" | "compact";

/**
 * Where an offer is, for analytics. end_promo: the end screen's promo turn;
 * end_screen: the end screen of a map or scenario a player made.
 */
export type DeluxePlacement =
  | "scenario_offer"
  | "scenario_header"
  | "end_promo"
  | "end_screen";

/** Who sees it: a player who owns the game, or one who may not. */
export type DeluxeAudience = "deluxe_store" | "game_store";

/** How much of the offer must be on screen to count as seen. */
const SEEN_RATIO = 0.5;

interface Bonus {
  tone: "xp" | "caps" | "cosmetics";
  icon: string;
  titleKey: string;
  detailKey: string;
  tipKey: string;
}

const BONUSES: readonly Bonus[] = [
  {
    tone: "xp",
    icon: "images/XpBoostIcon.svg",
    titleKey: "deluxe_offer.xp_title",
    detailKey: "deluxe_offer.boosters",
    tipKey: "deluxe_offer.xp_tip",
  },
  {
    tone: "caps",
    icon: "images/BottleCapIcon.svg",
    titleKey: "deluxe_offer.caps_title",
    detailKey: "deluxe_offer.boosters",
    tipKey: "deluxe_offer.caps_tip",
  },
  {
    tone: "cosmetics",
    icon: "images/CrownIcon.svg",
    titleKey: "deluxe_offer.cosmetics_title",
    detailKey: "deluxe_offer.cosmetics_detail",
    tipKey: "deluxe_offer.cosmetics_tip",
  },
];

/**
 * The OpenFront Deluxe offer: an alpha feature's art, what Deluxe gives, its
 * extras (each with a tooltip), and a link to its Steam store page. Its look
 * is in styles/components/deluxe-offer.css.
 *
 * It counts itself seen (editor_cta_impression) once, the first time it is
 * on screen once the player's account has answered (its audience is theirs
 * then), and counts a click on its link.
 */
@customElement("deluxe-offer")
export class DeluxeOffer extends LitElement {
  @property({ type: String }) variant: DeluxeOfferVariant = "card";
  @property({ attribute: false }) feature: DeluxeAlphaFeature =
    SCENARIO_EDITOR_FEATURE;
  /** The UTM campaign of its store link. */
  @property({ type: String }) campaign = "deluxe_offer";
  @property({ type: String }) placement: DeluxePlacement = "scenario_offer";
  @property({ type: String }) audience: DeluxeAudience = "deluxe_store";
  /** Under the Steam button: the Steam app's "I've bought Deluxe". */
  @property({ attribute: false }) actions: TemplateResult | typeof nothing =
    nothing;
  /** A line across the bottom: what the purchase check found. */
  @property({ attribute: false }) notice: TemplateResult | null = null;
  @property({ attribute: false }) onStoreClick: (() => void) | null = null;
  /** Given, a close button shows in the corner. */
  @property({ attribute: false }) onClose: (() => void) | null = null;

  private seen: IntersectionObserver | null = null;
  private counted = false;

  constructor() {
    super();
    whileConnected(this, () => {
      this.watchSeen();
      return all(
        // A fresh observer reports what's on screen now: an offer already in
        // view while the account was asked for is counted once it answers.
        on(document, "userMeResponse", () => {
          this.stopSeen();
          this.watchSeen();
        }),
        () => this.stopSeen(),
      );
    });
  }

  createRenderRoot() {
    return this;
  }

  // Seen means half of it on screen: not while a closed drawer clips it to
  // nothing, nor while the end screen holding it is hidden. A box with no
  // size counts as wholly in view wherever it is, so it never counts.
  private watchSeen() {
    if (this.counted || typeof IntersectionObserver === "undefined") return;
    this.seen = new IntersectionObserver(
      (entries) => {
        const inView = entries.some(
          (e) =>
            e.intersectionRatio >= SEEN_RATIO &&
            e.boundingClientRect.width > 0 &&
            e.boundingClientRect.height > 0,
        );
        // Before the account answers, the audience is a guess.
        if (!inView || lastUserMeResponse() === null) return;
        this.counted = true;
        this.stopSeen();
        this.track("editor_cta_impression");
      },
      { threshold: SEEN_RATIO },
    );
    this.seen.observe(this);
  }

  private stopSeen() {
    this.seen?.disconnect();
    this.seen = null;
  }

  private track(event: "editor_cta_impression" | "editor_cta_click") {
    analytics().track({
      event,
      placement: this.placement,
      variant: this.audience,
    });
  }

  private onStoreLink = () => {
    this.track("editor_cta_click");
    this.onStoreClick?.();
  };

  render() {
    const closable = this.onClose !== null;
    return html`<section
      class="deluxe-offer deluxe-offer--${this.variant} ${
        closable ? "deluxe-offer--closable" : ""
      }"
      aria-label=${translateText("deluxe_offer.title")}
      data-deluxe-offer=${this.variant}
    >
      ${this.renderArt()}
      <div class="deluxe-offer__content">
        <div class="deluxe-offer__pitch">
          ${this.renderTitle()} ${this.renderCopy()} ${this.renderBonuses()}
        </div>
        <div class="deluxe-offer__actions">
          ${this.renderCta()} ${this.actions}
        </div>
        ${
          this.notice === null
            ? nothing
            : html`<div class="deluxe-offer__notice">${this.notice}</div>`
        }
      </div>
      ${closable ? this.renderClose() : nothing}
    </section>`;
  }

  private renderArt(): TemplateResult {
    return html`<div class="deluxe-offer__art" aria-hidden="true">
        <img
          src=${assetUrl(this.feature.previewSrc)}
          alt=""
          draggable="false"
        />
      </div>
      <span class="deluxe-offer__badge"
        >${translateText(this.feature.badgeKey ?? "scenario_browser.alpha")}</span
      >`;
  }

  // The row three times: a glow under it and a glint over it, both shown only
  // where the shine crossing it is.
  private renderTitle(): TemplateResult {
    const title = translateText("deluxe_offer.title");
    const row = (text: TemplateResult) =>
      html`<span class="deluxe-wing"></span>${text}<span
          class="deluxe-wing deluxe-wing--end"
        ></span>`;
    const copy = html`<span class="deluxe-title__text">${title}</span>`;
    return html`<div class="deluxe-title">
      <div class="deluxe-title__layer deluxe-title__glow" aria-hidden="true">
        ${row(copy)}
      </div>
      ${row(html`<h3 class="deluxe-title__text">${title}</h3>`)}
      <div class="deluxe-title__layer deluxe-title__glint" aria-hidden="true">
        ${row(copy)}
      </div>
    </div>`;
  }

  private renderCopy(): TemplateResult {
    const key =
      this.variant === "compact"
        ? this.feature.compactBodyKey
        : this.feature.bodyKey;
    return html`<p class="deluxe-offer__copy">
      ${translateText(key, DELUXE_TERMS)}
    </p>`;
  }

  private renderBonuses(): TemplateResult {
    const items = BONUSES.map((bonus, i) => {
      const slash =
        i === 0
          ? nothing
          : html`<span
              class="deluxe-bonuses__slash"
              aria-hidden="true"
            ></span>`;
      return html`${slash}${this.renderBonus(bonus)}`;
    });
    return html`<div class="deluxe-bonuses" data-deluxe-bonuses>${items}</div>`;
  }

  // Its tooltip floats in the top layer (FloatingTooltip), so no dialog clips
  // it; a screen reader reads the same words from inside.
  private renderBonus(bonus: Bonus): TemplateResult {
    const tip = translateText(bonus.tipKey, DELUXE_TERMS);
    const show = (e: Event) =>
      showFloatingTooltip(e.currentTarget as HTMLElement, html`${tip}`, {
        align: "center",
      });
    return html`<div
      class="deluxe-bonus"
      tabindex="0"
      data-deluxe-bonus=${bonus.tone}
      @pointerenter=${show}
      @pointerleave=${hideFloatingTooltip}
      @focus=${show}
      @blur=${hideFloatingTooltip}
    >
      <span class="deluxe-token deluxe-tone-${bonus.tone}" aria-hidden="true">
        <img src=${assetUrl(bonus.icon)} alt="" draggable="false" />
      </span>
      <span class="text-xs leading-snug">
        <span
          class="deluxe-bonus__title deluxe-tone-${bonus.tone} block font-bold"
          >${translateText(bonus.titleKey, DELUXE_TERMS)}</span
        >
        <span class="block font-semibold text-white"
          >${translateText(bonus.detailKey, DELUXE_TERMS)}</span
        >
        <span class="sr-only">${tip}</span>
      </span>
    </div>`;
  }

  private renderCta(): TemplateResult {
    const logo = this.variant === "compact" ? "size-3.5" : "size-4";
    return html`<span class="deluxe-cta">
      <a
        class="deluxe-cta__button"
        href=${steamDeluxeUrl(this.campaign)}
        target="_blank"
        rel="noopener noreferrer"
        data-deluxe-store
        @click=${this.onStoreLink}
        >${steamLogo(logo)}${translateText("scenario_browser.get_dlc")}</a
      >
    </span>`;
  }

  private renderClose(): TemplateResult {
    return html`<button
      type="button"
      class="deluxe-offer__close"
      aria-label=${translateText("common.close")}
      data-deluxe-close
      @click=${() => this.onClose?.()}
    >
      <of-icon name="close" .size=${12}></of-icon>
    </button>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "deluxe-offer": DeluxeOffer;
  }
}
