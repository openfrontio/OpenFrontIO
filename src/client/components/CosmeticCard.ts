import type {
  SeasonBlock,
  Subscription,
} from "@openfront/shared/CosmeticSchemas";
import { html, LitElement, nothing, TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  activeSale,
  isNew,
  ResolvedCosmetic,
  translateCosmetic,
} from "../Cosmetics";
import { isDesktopShell } from "../DesktopShell";
import { sellsOnlyThroughPlay } from "../Payments";
import { serverNow } from "../ServerClock";
import { leavingFootUntil } from "../StoreAvailability";
import { translateText } from "../Utils";
import "./CosmeticInfo";
import {
  cosmeticDisplayName,
  cosmeticRarity,
  cosmeticSelectionLabel,
} from "./CosmeticPresentation";
import { steamExclusiveBand } from "./SteamExclusiveBand";
import "./CosmeticPreview";
import "./CosmeticPreviewBubble";
import "./SaleCountdown";

const COSMETIC_CARD_STYLE_ID = "cosmetic-card-styles";
if (!document.getElementById(COSMETIC_CARD_STYLE_ID)) {
  const style = document.createElement("style");
  style.id = COSMETIC_CARD_STYLE_ID;
  style.textContent = `
    @keyframes cosmetic-card-legendary-pulse {
      0%, 100% { box-shadow: 0 0 15px rgba(251,146,60,0.8), 0 0 30px rgba(251,146,60,0.4); }
      50% { box-shadow: 0 0 25px rgba(251,146,60,0.9), 0 0 45px rgba(251,146,60,0.5); }
    }
    @keyframes cosmetic-card-shimmer {
      0% { left: -60%; }
      100% { left: 160%; }
    }
    @keyframes cosmetic-card-border-sweep {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
    }
    @keyframes cosmetic-card-sparkle-0 {
      0%, 100% { opacity: 0; transform: scale(0.5) rotate(0deg); }
      40%, 60% { opacity: 1; transform: scale(1.2) rotate(20deg); }
    }
    @keyframes cosmetic-card-sparkle-1 {
      0%, 100% { opacity: 0; transform: scale(0.5) rotate(0deg); }
      30%, 55% { opacity: 1; transform: scale(1.1) rotate(-15deg); }
    }
    @keyframes cosmetic-card-sparkle-2 {
      0%, 100% { opacity: 0; transform: scale(0.5) rotate(0deg); }
      45%, 65% { opacity: 1; transform: scale(1.3) rotate(10deg); }
    }
    @keyframes cosmetic-card-sparkle-3 {
      0%, 100% { opacity: 0; transform: scale(0.5) rotate(0deg); }
      35%, 58% { opacity: 1; transform: scale(1) rotate(-20deg); }
    }

    [data-cosmetic-shell][data-cosmetic-rarity="common"] {
      background: linear-gradient(to top, rgba(80,80,80,0.55) 0%, rgba(15,15,20,0.85) 100%);
      border-color: rgba(255,255,255,0.15);
    }
    [data-cosmetic-shell][data-cosmetic-rarity="uncommon"] {
      background: linear-gradient(to top, rgba(30,100,30,0.65) 0%, rgba(15,15,20,0.85) 100%);
      border-color: rgba(74,222,128,0.45);
    }
    [data-cosmetic-shell][data-cosmetic-rarity="rare"] {
      background: linear-gradient(to top, rgba(20,60,160,0.7) 0%, rgba(15,15,20,0.85) 100%);
      border-color: rgba(96,165,250,0.5);
    }
    [data-cosmetic-shell][data-cosmetic-rarity="epic"] {
      background: linear-gradient(to top, rgba(90,20,160,0.75) 0%, rgba(15,15,20,0.85) 100%);
      border-color: rgba(192,132,252,0.6);
    }
    [data-cosmetic-shell][data-cosmetic-rarity="legendary"] {
      background: linear-gradient(to top, rgba(180,80,0,0.75) 0%, rgba(15,15,20,0.85) 100%);
      border-color: rgba(251,146,60,0.65);
    }

    cosmetic-card:hover { position: relative; z-index: 10; }
    cosmetic-card:hover [data-cosmetic-shell][data-cosmetic-rarity="common"] {
      transform: translateY(-4px);
      box-shadow: 0 0 10px rgba(255,255,255,0.5);
    }
    cosmetic-card:hover [data-cosmetic-shell][data-cosmetic-rarity="uncommon"] {
      transform: translateY(-4px);
      box-shadow: 0 0 12px rgba(74,222,128,0.6);
    }
    cosmetic-card:hover [data-cosmetic-shell][data-cosmetic-rarity="rare"] {
      transform: translateY(-4px);
      box-shadow: 0 0 14px rgba(96,165,250,0.7);
    }
    cosmetic-card:hover [data-cosmetic-shell][data-cosmetic-rarity="epic"] {
      transform: translateY(-4px);
      box-shadow: 0 0 14px rgba(192,132,252,0.85);
    }
    cosmetic-card:hover [data-cosmetic-shell][data-cosmetic-rarity="legendary"] {
      transform: translateY(-6px) scale(1.12);
      animation: cosmetic-card-legendary-pulse 1.4s ease-in-out infinite;
    }

    [data-cosmetic-main], [data-cosmetic-action] {
      position: relative;
      z-index: 3;
    }
    [data-cosmetic-shimmer] {
      pointer-events: none;
      position: absolute;
      inset: 0;
      z-index: 2;
      overflow: hidden;
      border-radius: 0.75rem;
      opacity: 0;
    }
    [data-cosmetic-shimmer]::after {
      content: "";
      pointer-events: none;
      position: absolute;
      top: 0;
      left: -60%;
      width: 40%;
      height: 100%;
      background: linear-gradient(90deg, transparent 0%, rgba(192,132,252,0.45) 50%, transparent 100%);
      transform: skewX(-15deg);
    }
    [data-cosmetic-rarity="legendary"] [data-cosmetic-shimmer]::after {
      background: linear-gradient(90deg, transparent 0%, rgba(255,200,80,0.5) 50%, transparent 100%);
    }
    cosmetic-card:hover [data-cosmetic-shimmer] { opacity: 1; }
    cosmetic-card:hover [data-cosmetic-shimmer]::after {
      animation: cosmetic-card-shimmer 0.8s ease-in-out;
    }

    /* A gold conic gradient spinning about the card's centre, clipped to the
       card's rounded box. z-index:-1 puts it above the shell's own background
       but below the card content, so it reads as a full-card overlay sweeping
       around behind the preview and name. */
    [data-cosmetic-border-sweep] {
      pointer-events: none;
      position: absolute;
      inset: -2px;
      z-index: -1;
      display: block;
      border-radius: 0.85rem;
      overflow: hidden;
      opacity: 0;
    }
    [data-cosmetic-border-sweep]::after {
      content: "";
      position: absolute;
      inset: -100%;
      transform-origin: center;
      will-change: transform;
      background: conic-gradient(
        from 0deg,
        transparent 0deg,
        rgba(255,200,80,0) 60deg,
        rgba(255,200,80,0.9) 120deg,
        rgba(255,200,80,1) 180deg,
        rgba(255,200,80,0.9) 240deg,
        rgba(255,200,80,0) 300deg,
        transparent 360deg
      );
    }
    cosmetic-card:hover [data-cosmetic-border-sweep] {
      opacity: 1;
    }
    cosmetic-card:hover [data-cosmetic-border-sweep]::after {
      animation: cosmetic-card-border-sweep 8s linear infinite;
    }

    [data-cosmetic-sparkle] {
      pointer-events: none;
      position: absolute;
      z-index: 11;
      display: block;
      color: rgba(255,220,100,0.9);
      font-size: 10px;
      line-height: 1;
      opacity: 0;
      text-shadow: 0 0 6px rgba(255,200,60,1);
    }
    cosmetic-card:hover [data-cosmetic-sparkle="0"] { animation: cosmetic-card-sparkle-0 1.6s ease-in-out infinite; }
    cosmetic-card:hover [data-cosmetic-sparkle="1"] { animation: cosmetic-card-sparkle-1 1.9s ease-in-out infinite 0.3s; }
    cosmetic-card:hover [data-cosmetic-sparkle="2"] { animation: cosmetic-card-sparkle-2 1.7s ease-in-out infinite 0.7s; }
    cosmetic-card:hover [data-cosmetic-sparkle="3"] { animation: cosmetic-card-sparkle-3 2s ease-in-out infinite 0.1s; }

    /* No prefers-reduced-motion opt-out: these animations are the legendary
       treatment, and suppressing them left the card with a frozen gold wash
       and invisible (opacity: 0) sparkles rather than a calmer effect. */

    /* A flash sale's item: the theme's accent (blue; orange under the
       Halloween theme, which overrides --color-aquarius), pulsing all the
       time (not only on hover), with a light running round the edge. Listed
       after the rarity rules so it wins over a legendary card's hover pulse. */
    @keyframes cosmetic-card-flash-pulse {
      0%, 100% { box-shadow: 0 0 0 2px var(--color-aquarius), 0 0 8px color-mix(in srgb, var(--color-aquarius) 40%, transparent); }
      50% { box-shadow: 0 0 0 2px var(--color-aquarius), 0 0 30px color-mix(in srgb, var(--color-aquarius) 90%, transparent); }
    }
    @keyframes cosmetic-card-flash-spin {
      to { transform: translate(-50%, -50%) rotate(360deg); }
    }
    cosmetic-card [data-cosmetic-shell][data-cosmetic-flash],
    cosmetic-card:hover [data-cosmetic-shell][data-cosmetic-flash] {
      border-color: var(--color-aquarius);
      animation: cosmetic-card-flash-pulse 1.8s ease-in-out infinite;
    }
    [data-cosmetic-flash-ring] {
      pointer-events: none;
      position: absolute;
      inset: -4px;
      z-index: 8;
      border-radius: 15px;
      padding: 3px;
      overflow: hidden;
      -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
      -webkit-mask-composite: xor;
      mask-composite: exclude;
    }
    [data-cosmetic-flash-ring]::after {
      content: "";
      position: absolute;
      left: 50%;
      top: 50%;
      width: 250%;
      aspect-ratio: 1;
      background: conic-gradient(from 0deg, transparent 0 55%, var(--color-aquarius) 72%, #fff 80%, var(--color-aquarius) 88%, transparent 100%);
      transform: translate(-50%, -50%);
      animation: cosmetic-card-flash-spin 2.6s linear infinite;
    }
    /* Unlike the legendary hover, a flash item glows all the time, so it
       calms to a steady outline rather than pulsing and spinning. */
    :where(:root.reduce-motion) cosmetic-card [data-cosmetic-shell][data-cosmetic-flash],
    :where(:root.reduce-motion) cosmetic-card:hover [data-cosmetic-shell][data-cosmetic-flash] {
      animation: none;
      box-shadow: 0 0 0 2px var(--color-aquarius), 0 0 14px color-mix(in srgb, var(--color-aquarius) 60%, transparent);
    }
    :where(:root.reduce-motion) [data-cosmetic-flash-ring] {
      display: none;
    }
  `;
  document.head.appendChild(style);
}

export type CosmeticCardState = "idle" | "focused" | "equipped";

@customElement("cosmetic-card")
export class CosmeticCard extends LitElement {
  @property({ attribute: false })
  resolved!: ResolvedCosmetic;

  @property({ attribute: false })
  variants: readonly ResolvedCosmetic[] = [];

  @property({ type: String })
  activeVariantKey: string | null = null;

  @property({ type: String })
  state: CosmeticCardState = "idle";

  @property({ type: Boolean })
  showSwatches = true;

  @property({ type: Boolean })
  interactive = true;

  /** The name over the artwork; off where the art speaks for itself. */
  @property({ type: Boolean })
  showName = true;

  /** The store's "New" badge; off everywhere else (e.g. the post-game offer). */
  @property({ type: Boolean })
  showNewBadge = false;

  /**
   * The store's "Leaving" foot, on an item that leaves soon (UX§6); off where
   * the surface's header already says when (the Season tab, say).
   */
  @property({ type: Boolean })
  showLeavingFoot = false;

  /** The catalog's running season, which says when season items leave. */
  @property({ attribute: false })
  season: SeasonBlock | null = null;

  /**
   * How this week's swap brought the item in, from the catalog's `arrived`
   * (the Store sets it; UX§3): "back" shows the Back band, "classic" the
   * Classic band. A `classic: true` item shows Classic whatever this says.
   */
  @property({ attribute: false })
  swapBand: "back" | "classic" | null = null;

  @property({ type: String })
  previewSize: "card" | "detail" = "card";

  /**
   * A smaller card for tight spots (the lobby's store row): smaller corner
   * bands at every width and trimmed padding.
   */
  @property({ type: Boolean })
  compact = false;

  /**
   * A shop tile (the tiled Featured tab): the art fills the card, the name and
   * swatches sit over its foot, and the prices stack compactly under it.
   */
  @property({ type: Boolean })
  tile = false;

  @property({ attribute: false })
  onActivate?: (resolved: ResolvedCosmetic) => void;

  @property({ attribute: false })
  onVariantActivate?: (resolved: ResolvedCosmetic) => void;

  @property({ attribute: false })
  actionContent: TemplateResult | typeof nothing = nothing;

  private get activeResolved(): ResolvedCosmetic {
    return (
      this.variants.find((item) => item.key === this.activeVariantKey) ??
      this.resolved
    );
  }

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.addEventListener("mouseenter", this.onHoverStart);
    this.addEventListener("mouseleave", this.onHoverEnd);
  }

  disconnectedCallback() {
    this.removeEventListener("mouseenter", this.onHoverStart);
    this.removeEventListener("mouseleave", this.onHoverEnd);
    this.onHoverEnd();
    super.disconnectedCallback();
  }

  /** Page-wide dim behind a hovered legendary card, shared by all cards. */
  private static backdrop: HTMLDivElement | null = null;

  private static ensureBackdrop(): HTMLDivElement {
    CosmeticCard.backdrop ??= (() => {
      const el = document.createElement("div");
      el.dataset.cosmeticBackdrop = "";
      el.style.cssText = `
        pointer-events: none;
        position: fixed;
        inset: 0;
        background: rgba(0,0,0,0);
        z-index: 9;
        transition: background 0.3s ease;
      `;
      document.body.appendChild(el);
      return el;
    })();
    return CosmeticCard.backdrop;
  }

  private onHoverStart = () => {
    if (cosmeticRarity(this.activeResolved) !== "legendary") return;
    CosmeticCard.ensureBackdrop().style.background = "rgba(0,0,0,0.6)";
  };

  private onHoverEnd = () => {
    if (CosmeticCard.backdrop === null) return;
    CosmeticCard.backdrop.style.background = "rgba(0,0,0,0)";
  };

  updated() {
    this.dataset.cosmeticState = this.state;
  }

  private rarityClass(rarity: string): string {
    switch (rarity) {
      case "uncommon":
        return "border-zinc-300/70";
      case "rare":
        return "border-violet-300/70";
      case "epic":
        return "border-fuchsia-300/70";
      case "legendary":
        return "border-amber-400/70";
      default:
        return "border-white/20";
    }
  }

  private rarityHoverClass(rarity: string): string {
    switch (rarity) {
      case "uncommon":
        return "hover:shadow-[0_14px_30px_rgba(74,222,128,0.22)]";
      case "rare":
        return "hover:shadow-[0_14px_30px_rgba(96,165,250,0.28)]";
      case "epic":
        return "hover:shadow-[0_14px_34px_rgba(232,121,249,0.32)]";
      case "legendary":
        return "hover:shadow-[0_16px_38px_rgba(251,191,36,0.38)]";
      default:
        return "hover:shadow-[0_12px_26px_rgba(255,255,255,0.14)]";
    }
  }

  private renderSwatches() {
    const variants = this.variants.filter(
      (variant) =>
        variant.colorPalette !== null ||
        (variant.type === "pattern" && variant.cosmetic !== null),
    );
    if (!this.interactive || !this.showSwatches || variants.length === 0) {
      return nothing;
    }

    const activeKey = this.activeResolved.key;
    return html`<div
      data-cosmetic-swatches
      class="flex flex-wrap items-center justify-center gap-1 w-full pt-2"
    >
      ${variants.map((variant) => {
        const palette = variant.colorPalette;
        const primary = palette?.primaryColor ?? "#ffffff";
        const secondary = palette?.secondaryColor ?? "#000000";
        const isActive = variant.key === activeKey;
        const label = palette
          ? translateCosmetic("territory_patterns.color_palette", palette.name)
          : translateText("territory_patterns.pattern.default");
        return html`<button
          type="button"
          data-variant-key=${variant.key}
          title=${label}
          aria-label=${label}
          aria-pressed=${isActive ? "true" : "false"}
          class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full p-0 m-0 appearance-none cursor-pointer outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:ring-offset-1 transition-transform duration-150 hover:scale-110"
          @click=${(event: Event) => {
            event.stopPropagation();
            this.onVariantActivate?.(variant);
          }}
        >
          <span
            data-cosmetic-swatch-dot
            aria-hidden="true"
            class="h-5 w-5 rounded-full ${
              isActive ? "scale-110 ring-2 ring-white" : ""
            }"
            style="background-image: linear-gradient(135deg, ${primary} 0 calc(50% - 0.5px), rgba(255,255,255,0.55) calc(50% - 0.5px) calc(50% + 0.5px), ${secondary} calc(50% + 0.5px) 100%);"
          ></span>
        </button>`;
      })}
    </div>`;
  }

  private subscriptionPerks(): Array<{ label: string; info: string }> {
    if (this.activeResolved.type !== "subscription") return [];
    const subscription = this.activeResolved.cosmetic as Subscription;
    // The Steam licence a buyer of this tier must hold already confers these.
    if (subscription.requiresSteamLicence) return [];
    const perks = [
      {
        label: translateText("cosmetics.verified_name"),
        info: translateText("cosmetics.verified_name_info"),
      },
    ];
    if (subscription.canCreatePublicLobbies) {
      perks.push({
        label: translateText("cosmetics.public_lobbies"),
        info: translateText("cosmetics.public_lobbies_info"),
      });
    }
    return perks;
  }

  /**
   * The sale's discount as a band across the artwork's top-right corner,
   * while one runs; the same for a flash sale's item, which the card's glow
   * and timer mark instead. The "?" moved to the top-left to give it the
   * corner (CosmeticInfo); a new item's band shares it (renderNewBadge).
   * With New stacked under it, the pair sits further into the corner so the
   * two together cover less of the artwork.
   */
  private renderSaleRibbon(active: ResolvedCosmetic) {
    if (active.relationship !== "purchasable") return nothing;
    const sale = activeSale(active.cosmetic);
    if (sale === null) return nothing;
    const withNew = this.bandFor(active) !== null;
    const place = this.compact
      ? withNew
        ? "-right-[27px] top-[4px]"
        : "-right-[20px] top-[9px]"
      : withNew
        ? "-right-[26px] top-2 sm:-right-[34px] sm:top-3"
        : "-right-[26px] top-3.5 sm:-right-[34px] sm:top-5";
    return html`<span
      data-cosmetic-sale=${sale.kind === "flash" ? "flash" : "sale"}
      class="pointer-events-none absolute right-0 top-0 z-[5] overflow-hidden rounded-tr-lg ${this.size(
        "h-12 w-12",
        "h-16 w-16 sm:h-[88px] sm:w-[88px]",
      )}"
    >
      <span
        class="absolute ${place} rotate-45 bg-aquarius text-center font-black tabular-nums text-deep-navy shadow-[0_2px_6px_rgba(0,0,0,0.5)] ${this.size(
          "w-20 py-px text-[10px]",
          "w-24 py-0.5 text-xs sm:w-[130px] sm:py-[3px] sm:text-[15px]",
        )}"
        >${translateText("store.sale_percent_off", {
          percent: sale.percentOff,
        })}</span
      >
    </span>`;
  }

  /**
   * "New" on an item added to the store in the last 14 days, while the player
   * can buy it: a gold band in the artwork's top-right corner, so every
   * reason to look at a card reads in one place. On its own it takes the
   * sale band's place; with a sale running the discount keeps that outer
   * band and New runs parallel inside it, a little slimmer. Masters gold, not
   * the sale's blue, so the two read as different things; its dark edge
   * keeps it apart from a legendary card's gold border.
   */
  /**
   * The gold band this card shows, if any (renderNewBadge): Classic on a
   * Classic item (never New or Back), New on a new one, Back on one back
   * this week. None on an item that is leaving, whether or not this card
   * shows its foot (UX§3, "leaving wins").
   */
  private bandFor(active: ResolvedCosmetic): "new" | "back" | "classic" | null {
    if (!this.showNewBadge || active.relationship !== "purchasable") {
      return null;
    }
    if (leavingFootUntil(active.cosmetic, this.season, serverNow()) !== null) {
      return null;
    }
    if (
      this.swapBand === "classic" ||
      (active.cosmetic as { classic?: true } | null)?.classic === true
    ) {
      return "classic";
    }
    if (isNew(active.cosmetic)) return "new";
    return this.swapBand === "back" ? "back" : null;
  }

  /** When this card's "Leaving" foot counts down to, or null for none. */
  private leavingUntil(active: ResolvedCosmetic): string | null {
    if (!this.showLeavingFoot || active.relationship !== "purchasable") {
      return null;
    }
    return leavingFootUntil(active.cosmetic, this.season, serverNow());
  }

  /**
   * The band's text. "New" and "Classic" read as they are; "Back" alone
   * doesn't say what is back, so screen readers get a phrase instead.
   */
  private renderBandLabel(kind: "new" | "back" | "classic") {
    if (kind === "back") {
      return html`<span aria-hidden="true"
          >${translateText("store.back_badge")}</span
        ><span class="sr-only">${translateText("store.back_badge_sr")}</span>`;
    }
    return translateText(
      kind === "classic" ? "store.band_classic" : "store.new_badge",
    );
  }

  private renderNewBadge(active: ResolvedCosmetic) {
    const kind = this.bandFor(active);
    if (kind === null) return nothing;
    // `data-cosmetic-new` stays New's own hook.
    const isNewBand = kind === "new";
    const band =
      "absolute rotate-45 border-y border-deep-navy/60 bg-cyber-yellow text-center font-black uppercase tracking-wide text-deep-navy shadow-[0_2px_6px_rgba(0,0,0,0.5)]";
    if (activeSale(active.cosmetic) === null) {
      return html`<span
        data-cosmetic-band=${kind}
        data-cosmetic-new=${isNewBand ? "outer" : nothing}
        class="pointer-events-none absolute right-0 top-0 z-[5] overflow-hidden rounded-tr-lg ${this.size(
          "h-12 w-12",
          "h-16 w-16 sm:h-[88px] sm:w-[88px]",
        )}"
      >
        <span
          class="${band} ${this.size(
            "-right-[20px] top-[9px] w-20 py-px text-[10px]",
            "-right-[26px] top-3.5 w-24 py-0.5 text-xs sm:-right-[34px] sm:top-5 sm:w-[130px] sm:py-[3px] sm:text-[15px]",
          )}"
          >${this.renderBandLabel(kind)}</span
        >
      </span>`;
    }
    return html`<span
      data-cosmetic-band=${kind}
      data-cosmetic-new=${isNewBand ? "inner" : nothing}
      class="pointer-events-none absolute right-0 top-0 z-[4] overflow-hidden rounded-tr-lg ${this.size(
        "h-[66px] w-[66px]",
        "h-[88px] w-[88px] sm:h-[120px] sm:w-[120px]",
      )}"
    >
      <span
        class="${band} ${this.size(
          "-right-[21px] top-[16px] w-[92px] py-px text-[9px]",
          "-right-[21px] top-[19px] w-[120px] py-px text-[10px] sm:-right-[24px] sm:top-[30px] sm:w-[150px] sm:py-0.5 sm:text-xs",
        )}"
        >${this.renderBandLabel(kind)}</span
      >
    </span>`;
  }

  /** `compact` on a compact card, otherwise `normal`. */
  private size(compact: string, normal: string): string {
    return this.compact ? compact : normal;
  }

  /**
   * Where a foot sits: over the artwork's foot, fading up from it, or on a
   * tile, in a strip beneath its label (so it never covers the name and
   * swatches, and stays when a tile hides its label).
   */
  private footClass(inline: boolean): string {
    return inline
      ? "pointer-events-none bg-black/90 px-2 pb-1.5 pt-1 text-left leading-none"
      : "pointer-events-none absolute inset-x-0 bottom-0 z-[3] rounded-b-lg bg-gradient-to-t from-deep-navy via-deep-navy/90 via-70% to-transparent pb-1.5 pt-6 text-center leading-none";
  }

  /** A flash sale's item: when its deal ends, fading up from the artwork's foot. */
  private renderFlashTimer(active: ResolvedCosmetic, inline = false) {
    const sale = this.flashSale(active);
    if (sale === null) return nothing;
    return html`<div data-cosmetic-flash-timer class=${this.footClass(inline)}>
      <div
        class="mb-0.5 text-[9px] font-black uppercase tracking-[0.14em] text-aquarius [text-shadow:0_1px_2px_rgba(0,0,0,0.9)]"
      >
        ${translateText("store.flash_ends_in")}
      </div>
      <sale-countdown
        class="text-base font-black tabular-nums text-white"
        format="clock"
        .endsAt=${sale.endsAt}
      ></sale-countdown>
    </div>`;
  }

  /**
   * The artwork's foot: a flash sale's timer, or else "Leaving in 2d" on an
   * item about to leave the store. One wording for every leaver: a retired
   * one may still come back, and a swap item is never a "last chance".
   * `inline` puts it in a tile's label rather than over the artwork.
   */
  private renderFoot(active: ResolvedCosmetic, inline = false) {
    if (this.flashSale(active) !== null) {
      return this.renderFlashTimer(active, inline);
    }
    const until = this.leavingUntil(active);
    if (until === null) return nothing;
    return html`<div data-cosmetic-leaving class=${this.footClass(inline)}>
      <div
        aria-hidden="true"
        class="mb-0.5 text-[9px] font-black uppercase tracking-[0.14em] text-white/70 [text-shadow:0_1px_2px_rgba(0,0,0,0.9)]"
      >
        ${translateText("store.leaving_in")}
      </div>
      <sale-countdown
        class="text-base font-black tabular-nums text-white"
        format="short"
        .endsAt=${until}
      ></sale-countdown>
    </div>`;
  }

  /** The running flash sale on this item, if it's one the player can buy. */
  private flashSale(active: ResolvedCosmetic) {
    if (active.relationship !== "purchasable") return null;
    const sale = activeSale(active.cosmetic);
    return sale?.kind === "flash" ? sale : null;
  }

  /** The tile's colour swatches: small dots over the art, five at most. */
  private renderTileSwatches() {
    const variants = this.variants.filter(
      (variant) =>
        variant.colorPalette !== null ||
        (variant.type === "pattern" && variant.cosmetic !== null),
    );
    if (!this.interactive || !this.showSwatches || variants.length < 2) {
      return nothing;
    }
    const activeKey = this.activeResolved.key;
    const shown = variants.slice(0, 5);
    // Phones get a count, not 16px dots on top of the art: the tile itself
    // opens the item, where every colour is a full-size choice.
    const count = html`<span
      data-cosmetic-swatch-count
      class="text-[11px] font-bold text-white/80 sm:hidden"
      >${translateText("store.featured_colors", { count: variants.length })}</span
    >`;
    return html`${count}
      <div data-cosmetic-swatches class="hidden items-center gap-1 sm:flex">
        ${shown.map((variant) => {
          const palette = variant.colorPalette;
          const primary = palette?.primaryColor ?? "#ffffff";
          const secondary = palette?.secondaryColor ?? "#000000";
          const isActive = variant.key === activeKey;
          const label = palette
            ? translateCosmetic(
                "territory_patterns.color_palette",
                palette.name,
              )
            : translateText("territory_patterns.pattern.default");
          return html`<button
            type="button"
            data-variant-key=${variant.key}
            title=${label}
            aria-label=${label}
            aria-pressed=${isActive ? "true" : "false"}
            class="pointer-events-auto h-4 w-4 shrink-0 cursor-pointer rounded-full p-0 ring-1 transition-transform hover:scale-125 ${
              isActive ? "scale-110 ring-2 ring-white" : "ring-black/60"
            }"
            style="background-image: linear-gradient(135deg, ${primary} 0 50%, ${secondary} 50% 100%);"
            @click=${(event: Event) => {
              event.stopPropagation();
              this.onVariantActivate?.(variant);
            }}
          ></button>`;
        })}
        ${
          variants.length > shown.length
            ? html`<span class="text-[10px] font-black text-white/80"
                >+${variants.length - shown.length}</span
              >`
            : nothing
        }
      </div>`;
  }

  /** The rarity's hover effects and the flash ring, shared by both shapes. */
  private renderShellEffects(rarity: string, isFlash: boolean) {
    return html`${
      isFlash
        ? html`<span data-cosmetic-flash-ring aria-hidden="true"></span>`
        : nothing
    }${
      rarity === "epic" || rarity === "legendary"
        ? html`<span data-cosmetic-shimmer aria-hidden="true"></span>`
        : nothing
    }${
      rarity === "legendary"
        ? html`<span data-cosmetic-border-sweep aria-hidden="true"></span>`
        : nothing
    }`;
  }

  private renderTile() {
    const active = this.activeResolved;
    const rarity = cosmeticRarity(active);
    const displayName = cosmeticDisplayName(active);
    const isEquipped = this.state === "equipped";
    const isFlash = this.flashSale(active) !== null;
    const priced = active.cosmetic as {
      artist?: string;
      aiDisclosed?: boolean;
      priceHard?: number;
    } | null;
    const usdValue =
      priced?.priceHard !== undefined && !sellsOnlyThroughPlay()
        ? priced.priceHard / 20
        : undefined;
    // Patterns are drawn whole-tile, so they letterbox in a square: cover
    // crops them to fill it. Images (flags, skins) keep their whole shape.
    // A pack's price is already on its buy button, and the short tile clips
    // the art's copy of it.
    const art = html`<div
      class="absolute inset-0 flex items-center justify-center [&_[data-cosmetic-preview]]:!aspect-auto [&_[data-cosmetic-preview]]:h-full [&_canvas]:!object-cover [&_[data-pack-price]]:hidden"
    >
      <cosmetic-preview .resolved=${active} size="card"></cosmetic-preview>
    </div>`;
    return html`<div
      data-cosmetic-shell
      data-cosmetic-tile
      data-cosmetic-state=${this.state}
      data-cosmetic-rarity=${rarity}
      ?data-cosmetic-flash=${isFlash}
      class="relative flex h-full flex-col overflow-visible rounded-xl border transition-all duration-200 ease-out hover:-translate-y-1 ${this.rarityClass(
        rarity,
      )} ${this.rarityHoverClass(rarity)} ${
        isEquipped
          ? "ring-2 ring-emerald-400/70 shadow-[0_0_24px_rgba(52,211,153,0.45)]"
          : ""
      }"
    >
      ${this.renderShellEffects(rarity, isFlash)}
      <div
        data-cosmetic-tile-art
        class="relative aspect-square w-full shrink-0 overflow-visible"
      >
        <button
          type="button"
          data-cosmetic-main
          aria-label=${displayName}
          class="!absolute inset-0 !z-[1] block overflow-hidden rounded-t-[11px] bg-black/35 p-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-white/60"
          @click=${() => this.interactive && this.onActivate?.(active)}
        >
          ${art}
        </button>
        ${this.renderSaleRibbon(active)} ${this.renderNewBadge(active)}
        ${
          // A currency pack's art is its amount and price; a label would
          // cover them. Otherwise the label and any foot share one bottom
          // strip, so the foot never covers the name and swatches.
          active.type === "pack"
            ? this.renderFoot(active)
            : html`<div
                data-cosmetic-tile-bottom
                class="pointer-events-none absolute inset-x-0 bottom-0 z-[3] flex flex-col"
              >
                <div
                  data-cosmetic-tile-label
                  class="flex flex-col gap-1 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-2 pb-1.5 pt-8"
                >
                  ${this.renderTileSwatches()}
                  ${
                    this.showName
                      ? html`<span
                          data-cosmetic-name
                          class="line-clamp-2 break-words text-left text-sm font-black capitalize leading-tight text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.9)]"
                          >${displayName}</span
                        >`
                      : nothing
                  }
                </div>
                ${this.renderFoot(active, true)}
              </div>`
        }
        ${
          isEquipped
            ? html`<span
                data-cosmetic-equipped="true"
                class="absolute left-1 top-9 z-[4] rounded-full bg-emerald-500 px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-white"
                >✓ ${translateText("inventory.equipped")}</span
              >`
            : nothing
        }
        ${
          this.interactive && active.cosmetic !== null
            ? html`<cosmetic-info
                  .artist=${priced?.artist}
                  .aiDisclosed=${priced?.aiDisclosed}
                  .rarity=${rarity}
                  .colorPalette=${active.colorPalette?.name}
                  .showAdFree=${
                    active.relationship === "purchasable" && !isDesktopShell()
                  }
                  .usdValue=${usdValue}
                  .perks=${this.subscriptionPerks()}
                  .items=${(active.packItems ?? []).map(cosmeticSelectionLabel)}
                ></cosmetic-info>
                <cosmetic-preview-bubble
                  .resolved=${active}
                ></cosmetic-preview-bubble>`
            : nothing
        }
      </div>
      ${
        this.actionContent !== nothing
          ? html`<div
              data-cosmetic-action
              class="relative z-[3] mt-auto w-full rounded-b-[11px] bg-black/45 p-1.5 [&_.purchase-btn-wrap]:mt-0 [&_button]:min-h-9 [&_button]:px-1 [&_button]:py-1 [&_button]:text-sm [&_span.invisible]:min-h-9 [&_span.invisible]:py-1 [&_[data-store-status]]:mt-0 [&_[data-store-status]]:min-h-9"
            >
              ${this.actionContent}
            </div>`
          : nothing
      }
    </div>`;
  }

  render() {
    if (this.tile) return this.renderTile();
    const active = this.activeResolved;
    const rarity = cosmeticRarity(active);
    const displayName = cosmeticDisplayName(active);
    const isFocused = this.state === "focused";
    const isEquipped = this.state === "equipped";
    const isFlash = this.flashSale(active) !== null;
    const shellClass = `${this.rarityClass(rarity)} ${
      isEquipped
        ? "ring-2 ring-emerald-400/70 shadow-[0_0_24px_rgba(52,211,153,0.45)]"
        : ""
    } ${this.rarityHoverClass(rarity)}`;
    const priced = active.cosmetic as {
      artist?: string;
      aiDisclosed?: boolean;
      priceHard?: number;
    } | null;
    // Not in the Android app, where Play prices Plutonium in the player's own
    // currency and no dollar figure may appear.
    const usdValue =
      priced?.priceHard !== undefined && !sellsOnlyThroughPlay()
        ? priced.priceHard / 20
        : undefined;
    // A subscription lists its perks as text, which wraps to more lines than a
    // square box holds once cards are phone-width — let it take the height it
    // needs rather than clipping the last perk.
    const previewShape =
      active.type === "subscription" ? "h-auto" : "aspect-square";
    // The name leads the card, so the equipped badge hangs over the artwork
    // below it rather than over the text. The artwork clips inside its own box
    // so the info tooltip can still overflow the card.
    const content = html`
      <div class="@container relative w-full flex-1 ${previewShape}">
        <div
          class="flex h-full w-full items-center justify-center overflow-hidden rounded-lg bg-white/5 p-2"
        >
          <cosmetic-preview
            .resolved=${active}
            size=${this.previewSize}
          ></cosmetic-preview>
        </div>
        ${this.renderSaleRibbon(active)} ${this.renderFoot(active)}
        ${this.renderNewBadge(active)}
        ${
          isEquipped
            ? html`<span
                data-cosmetic-equipped="true"
                class="absolute bottom-1 left-1 z-[4] rounded-full bg-emerald-500 px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-white shadow-lg shadow-emerald-950/60 ring-1 ring-emerald-200/70"
                >✓ ${translateText("inventory.equipped")}</span
              >`
            : nothing
        }
        ${steamExclusiveBand(active)}
      </div>
    `;
    const name = html`<span
      data-cosmetic-name
      class="w-full capitalize  whitespace-normal break-words ${
        this.compact ? "px-2 pt-2 text-xs" : "px-3 pt-3 text-sm"
      } text-center font-bold leading-tight text-white ${
        this.interactive ? "cursor-pointer" : ""
      }"
      @click=${() => this.interactive && this.onActivate?.(active)}
      >${displayName}</span
    >`;

    const mainPad = this.compact ? "px-2 pb-1 pt-1" : "px-3 pb-3 pt-2";
    return html`<div
      data-cosmetic-shell
      data-cosmetic-state=${this.state}
      data-cosmetic-rarity=${rarity}
      ?data-cosmetic-flash=${isFlash}
      class="relative flex h-full flex-col items-center overflow-visible rounded-xl border transition-all duration-200 ease-out hover:-translate-y-1 ${shellClass}"
    >
      ${
        isFlash
          ? html`<span data-cosmetic-flash-ring aria-hidden="true"></span>`
          : nothing
      }
      ${
        rarity === "epic" || rarity === "legendary"
          ? html`<span data-cosmetic-shimmer aria-hidden="true"></span>`
          : nothing
      }
      ${
        rarity === "legendary"
          ? html`<span data-cosmetic-border-sweep aria-hidden="true"></span>
              <span
                data-cosmetic-sparkle="0"
                aria-hidden="true"
                style="top: 4px; left: 4px"
                >✦</span
              >
              <span
                data-cosmetic-sparkle="1"
                aria-hidden="true"
                style="top: 4px; right: 4px"
                >✦</span
              >
              <span
                data-cosmetic-sparkle="2"
                aria-hidden="true"
                style="bottom: 4px; left: 4px"
                >✦</span
              >
              <span
                data-cosmetic-sparkle="3"
                aria-hidden="true"
                style="bottom: 4px; right: 4px"
                >✦</span
              >`
          : nothing
      }
      ${this.showName ? name : nothing}
      <!-- The info bubble anchors to this wrapper, not the whole card, so it
           lands on the artwork's corner instead of over the name — and stays
           outside the card's own button, which may not nest a control.
           flex-1 down this chain hands any row-stretch slack (a taller
           sibling card, e.g. the custom-amount slider) to the artwork box,
           instead of pooling it as a void between artwork and buttons. -->
      <div class="relative w-full flex-1 flex flex-col">
        ${
          this.interactive
            ? html`<button
                type="button"
                data-cosmetic-main
                aria-label=${displayName}
                aria-pressed=${isEquipped ? "true" : nothing}
                aria-current=${isFocused ? "true" : nothing}
                class="group relative flex flex-1 flex-col items-center gap-2 w-full rounded-xl ${mainPad} cursor-pointer outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:ring-offset-1"
                @click=${() => this.onActivate?.(active)}
              >
                ${content}
              </button>`
            : html`<div
                data-cosmetic-main
                class="group relative flex flex-1 w-full flex-col items-center gap-2 rounded-xl ${mainPad}"
              >
                ${content}
              </div>`
        }
        ${
          this.interactive && active.cosmetic !== null
            ? html`<cosmetic-info
                  .artist=${priced?.artist}
                  .aiDisclosed=${priced?.aiDisclosed}
                  .rarity=${rarity}
                  .colorPalette=${active.colorPalette?.name}
                  .showAdFree=${
                    active.relationship === "purchasable" && !isDesktopShell()
                  }
                  .usdValue=${usdValue}
                  .perks=${this.subscriptionPerks()}
                  .items=${(active.packItems ?? []).map(cosmeticSelectionLabel)}
                ></cosmetic-info>
                <cosmetic-preview-bubble
                  .resolved=${active}
                ></cosmetic-preview-bubble>`
            : nothing
        }
      </div>
      ${this.renderSwatches()}
      ${
        this.actionContent !== nothing
          ? html`<div
              data-cosmetic-action
              class="mt-auto w-full ${
                this.compact ? "px-2 pb-2 pt-1" : "px-3 pb-3 pt-2"
              }"
            >
              ${this.actionContent}
            </div>`
          : nothing
      }
    </div>`;
  }
}
