import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { assetUrl } from "@openfront/shared/AssetUrls";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { currentCtaVariant } from "../../scenario/MakeYourOwnEnv";
import { analytics } from "../../tracking/Analytics";
import { lastUserMeResponse, whenUserMeKnown } from "../../UserMeBroadcast";
import { UserSettings } from "../../UserSettings";
import { translateText } from "../../Utils";
import {
  floatingTooltipAnchor,
  hideFloatingTooltip,
  hideFloatingTooltipSoon,
  showFloatingTooltip,
} from "../FloatingTooltip";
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
  previewSrc: "images/DeluxeEditorPreview.webp",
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

// Each offer's tooltips need ids of their own: two offers can be on a page.
let offerSeq = 0;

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
 * on screen once the player's account has answered, and counts a click on
 * its link: both for the kind of player the account says, which it reads
 * itself at the time, so no host has to hand it over first. A click before
 * the account answers is counted once it does.
 */
@customElement("deluxe-offer")
export class DeluxeOffer extends LitElement {
  @property({ type: String }) variant: DeluxeOfferVariant = "card";
  @property({ attribute: false }) feature: DeluxeAlphaFeature =
    SCENARIO_EDITOR_FEATURE;
  /** The UTM campaign of its store link. */
  @property({ type: String }) campaign = "deluxe_offer";
  @property({ type: String }) placement: DeluxePlacement = "scenario_offer";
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
  private settings = new UserSettings();
  private readonly tipIds = `deluxe-tip-${++offerSeq}`;
  // How the last press on a bonus was made: a mouse's click leaves the
  // hover's tooltip be, a tap's or a key's toggles it.
  private pressedWith = "";

  connectedCallback() {
    super.connectedCallback();
    this.watchSeen();
    document.addEventListener("userMeResponse", this.onUserMe);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("userMeResponse", this.onUserMe);
    this.stopSeen();
  }

  // A fresh observer reports what's on screen now: an offer already in view
  // while the account was asked for is counted once it answers.
  private onUserMe = () => {
    this.stopSeen();
    this.watchSeen();
  };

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
    const placement = this.placement;
    whenUserMeKnown((me) => {
      // Not for a player the offer isn't for (seen or clicked before their
      // account said they have the editor): their host takes it away.
      const variant = offerAudience(me, this.settings);
      if (variant === null) return;
      analytics().track({ event, placement, variant });
    });
  }

  private onStoreLink = () => {
    this.track("editor_cta_click");
    this.onStoreClick?.();
  };

  render() {
    const closable = this.onClose !== null;
    // The drawer's is a group, not a region: the scenario's own offer can be
    // open under it, and two regions alike would be one too many.
    return html`<section
      class="deluxe-offer deluxe-offer--${this.variant} ${
        closable ? "deluxe-offer--closable" : ""
      }"
      role=${this.variant === "drawer" ? "group" : "region"}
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

  // A toggletip: its tooltip floats in the top layer (FloatingTooltip), so no
  // dialog clips it. A mouse shows it on hover, and may move onto it; a tap,
  // or Enter, toggles it (a tap doesn't always focus, nor a second one blur);
  // a keyboard's focus shows it too. A screen reader reads the same words as
  // the button's description.
  private renderBonus(bonus: Bonus): TemplateResult {
    const tip = translateText(bonus.tipKey, DELUXE_TERMS);
    const tipId = `${this.tipIds}-${bonus.tone}`;
    const show = (el: HTMLElement) =>
      showFloatingTooltip(el, html`${tip}`, {
        align: "center",
        hoverable: true,
      });
    const byMouse = (e: PointerEvent) => e.pointerType === "mouse";
    return html`<button
      type="button"
      class="deluxe-bonus"
      aria-describedby=${tipId}
      data-deluxe-bonus=${bonus.tone}
      @pointerenter=${(e: PointerEvent) => {
        if (byMouse(e)) show(e.currentTarget as HTMLElement);
      }}
      @pointerleave=${(e: PointerEvent) => {
        if (byMouse(e)) hideFloatingTooltipSoon();
      }}
      @pointerdown=${(e: PointerEvent) => (this.pressedWith = e.pointerType)}
      @focus=${(e: FocusEvent) => {
        const el = e.currentTarget as HTMLElement;
        if (focusVisible(el)) show(el);
      }}
      @blur=${(e: FocusEvent) => {
        // Its own tooltip only: focus leaving for the next bonus mustn't
        // hide the one its hover just showed.
        if (floatingTooltipAnchor() === e.currentTarget) hideFloatingTooltip();
      }}
      @click=${(e: MouseEvent) => {
        const el = e.currentTarget as HTMLElement;
        // A key's click (Enter, Space) has no press count.
        const byKey = e.detail === 0;
        if (!byKey && this.pressedWith === "mouse") return;
        if (floatingTooltipAnchor() === el) hideFloatingTooltip();
        else show(el);
      }}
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
        <span id=${tipId} hidden>${tip}</span>
      </span>
    </button>`;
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

/**
 * For an offer's analytics: whether the player owns the game, as their
 * account says; null for one it isn't offered to (who has the editor, or
 * where purchases are hidden).
 */
export function offerAudience(
  userMe: UserMeResponse | false,
  settings: UserSettings,
): DeluxeAudience | null {
  const variant = currentCtaVariant(userMe, settings);
  return variant === "game_store" || variant === "deluxe_store"
    ? variant
    : null;
}

// Focused the way that shows where focus is: by key, not by a press.
function focusVisible(el: HTMLElement): boolean {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "deluxe-offer": DeluxeOffer;
  }
}
