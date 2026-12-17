import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { analytics } from "../Analytics";
import {
  CTA_BUTTON_SIZE,
  EDITOR_CTA_BUTTON,
  steamLogo,
  STEAM_CTA_BUTTON,
} from "../components/SteamLogo";
import { steamDeluxeUrl, steamStoreUrl } from "../components/SteamWishlist";
import { showInGameConfirm } from "../InGameModal";
import { lastUserMeResponse } from "../UserMeBroadcast";
import { UserSettings } from "../UserSettings";
import { translateText } from "../Utils";
import { ctaMadeKey, splitAroundName, type CtaVariant } from "./MakeYourOwn";
import { currentCtaVariant } from "./MakeYourOwnEnv";
import { leaveToEditor } from "./MakeYourOwnNav";
import { publishedScenarioAuthor, publishedScenarioName } from "./ScenarioName";

// State set by placing the card, which must not place it again.
const SIDE_STATE = new Set(["below", "caretX"]);

export type CtaPlacement = "lobby_map" | "lobby_scenario" | "end_screen";

// Stands for the author's name while the sentence is translated.
const NAME_MARKER = "\uE000";

// Wait before opening on hover, and before closing on leave, so passing the
// pointer over the button doesn't flash the card.
const HOVER_OPEN_MS = 160;
const HOVER_CLOSE_MS = 120;
const GAP_PX = 10;
const EDGE_PX = 8;
// How far the caret stays from the card's corners.
const CARET_INSET_PX = 12;

let nextCardId = 0;

// A focus ring is a keyboard's: a tap that focuses the button must not open
// the card before its click does.
function focusVisible(el: EventTarget | null): boolean {
  try {
    return (el as Element | null)?.matches(":focus-visible") ?? false;
  } catch {
    return true;
  }
}

/**
 * "Want to make your own?": a green button for custom map and scenario lobbies
 * and their end screen. Hovering or focusing it (tapping, on touch) opens a
 * card with who made the map and what the editor's early access means; the
 * button is a link itself, so nobody has to read first. Who sees what is
 * decided by ctaVariant (MakeYourOwn.ts).
 *
 * The card is a popover, so it is in the top layer and no dialog's clipping,
 * scrolling or zoom (the end screen is zoomed with the HUD) can cut it off.
 */
@customElement("make-your-own-cta")
export class MakeYourOwnCta extends LitElement {
  @property({ type: String }) placement: CtaPlacement = "lobby_map";
  /** The published scenario or map played. */
  @property({ type: String }) scenarioId = "";
  /** What was played: names the sentence ("Map made by", "Scenario made by"). */
  @property({ type: String }) kind: "map" | "scenario" = "map";
  /**
   * The author, when the host already has it: null for none. Left undefined,
   * the button asks for it itself.
   */
  @property({ attribute: false }) author: string | null | undefined = undefined;

  @state() private userMe: UserMeResponse | false = false;
  // Whether /users/@me has answered, so the variant is the player's own. State,
  // because a signed-out answer (false) leaves userMe as it was.
  @state() private resolved = false;
  @state() private open = false;
  @state() private below = false;
  @state() private caretX = 0;
  // The caret waits for the card to be placed: until then it has no side.
  @state() private placed = false;

  @query("[data-cta-trigger]") private trigger!: HTMLElement | null;
  @query("[data-cta-card]") private card!: HTMLElement | null;

  private settings = new UserSettings();
  // Opened by a click (web_access): leaving the button doesn't close it.
  private pinned = false;
  private raf = 0;
  private impressionKey: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private cardId = `cta-card-${nextCardId++}`;
  // Without the Popover API the card would sit open on the page: it is never
  // shown instead (the button still works).
  private popoverOk =
    typeof HTMLElement !== "undefined" &&
    "showPopover" in HTMLElement.prototype;
  // CSS anchor positioning places the card where the browser has it; the
  // script below is only for the rest (Firefox, Safari until they ship it).
  private anchored =
    typeof CSS !== "undefined" &&
    CSS.supports?.("position-area", "block-start") === true;
  private get anchorName(): string {
    return `--${this.cardId}`;
  }

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener("userMeResponse", this.onUserMe);
    const last = lastUserMeResponse();
    if (last !== null) {
      this.userMe = last.response;
      this.resolved = true;
    }
  }

  disconnectedCallback() {
    document.removeEventListener("userMeResponse", this.onUserMe);
    this.setOpen(false);
    super.disconnectedCallback();
  }

  private onUserMe = (e: Event) => {
    this.userMe = (e as CustomEvent<UserMeResponse | false>).detail;
    this.resolved = true;
  };

  private variant(): CtaVariant {
    const variant = currentCtaVariant(this.userMe, this.settings);
    // Its only action is opening the card: with no popover there is nothing
    // to offer.
    return variant === "web_access" && !this.popoverOk ? "hidden" : variant;
  }

  private get hoverless(): boolean {
    return window.matchMedia?.("(hover: none)").matches ?? false;
  }

  private track(event: "editor_cta_impression" | "editor_cta_click") {
    analytics().track({
      event,
      placement: this.placement,
      variant: this.variant() as Exclude<CtaVariant, "hidden">,
    });
  }

  willUpdate(changed: Map<string, unknown>) {
    // It went away while open (a setting, a sign-out): let go of the page.
    if (this.open && this.variant() === "hidden") this.setOpen(false);
    // Asked once per scenario, not on every render.
    if (
      changed.has("scenarioId") &&
      this.scenarioId !== "" &&
      this.author === undefined
    ) {
      publishedScenarioName(this.scenarioId, () => this.requestUpdate());
    }
  }

  updated(changed: Map<string, unknown>) {
    this.syncCard(changed);
    // Counted once it is on screen for the player's own variant: not before
    // their account answered, nor inside something hidden.
    if (!this.resolved || this.variant() === "hidden") return;
    if (this.getClientRects().length === 0) return;
    const key = `${this.placement}:${this.scenarioId}`;
    if (this.impressionKey === key) return;
    this.impressionKey = key;
    this.track("editor_cta_impression");
  }

  // --- the card ---

  private setOpen(open: boolean) {
    this.clearTimer();
    if (!open) {
      this.pinned = false;
      this.placed = false;
      cancelAnimationFrame(this.raf);
    }
    // Without the Popover API there is no card to open.
    if (open && !this.popoverOk) return;
    if (this.open === open) return;
    this.open = open;
    if (open) {
      window.addEventListener("keydown", this.onKeyDown, true);
      document.addEventListener("pointerdown", this.onOutsideTap, true);
      window.addEventListener("scroll", this.onReflow, true);
      window.addEventListener("resize", this.onReflow);
    } else {
      window.removeEventListener("keydown", this.onKeyDown, true);
      document.removeEventListener("pointerdown", this.onOutsideTap, true);
      window.removeEventListener("scroll", this.onReflow, true);
      window.removeEventListener("resize", this.onReflow);
    }
  }

  // The page or a dialog scrolled, or the window changed: the card follows
  // its button (and, anchored, may have flipped sides).
  private onReflow = () => {
    if (this.card !== null && this.open) this.place(this.card);
  };

  private clearTimer() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private scheduleOpen(open: boolean) {
    this.clearTimer();
    if (open === this.open || (!open && this.pinned)) return;
    this.timer = setTimeout(
      () => this.setOpen(open),
      open ? HOVER_OPEN_MS : HOVER_CLOSE_MS,
    );
  }

  // A tap elsewhere closes a card a tap opened (there is no mouse to leave).
  private onOutsideTap = (e: PointerEvent) => {
    const target = e.target as Node | null;
    if (target !== null && this.contains(target)) return;
    if (this.card?.contains(target)) return;
    this.setOpen(false);
  };

  // Closing the card comes before closing the modal behind it.
  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !this.open) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    this.setOpen(false);
  };

  private syncCard(changed: Map<string, unknown>) {
    const card = this.card;
    if (card === null || !this.popoverOk) return;
    if (this.anchored)
      this.trigger?.style.setProperty("anchor-name", this.anchorName);
    let shown = false;
    try {
      shown = card.matches(":popover-open");
    } catch {
      // No popover support (jsdom, an old engine): the card stays closed.
      return;
    }
    if (this.open && !shown) {
      card.showPopover?.();
      this.place(card);
    } else if (!this.open && shown) {
      card.hidePopover?.();
    } else if (
      this.open &&
      [...changed.keys()].some((k) => !SIDE_STATE.has(k))
    ) {
      // Not when only the caret moved: placing it is what moved it.
      this.place(card);
    }
  }

  // Above the button, below it where there is no room, kept on screen. With
  // anchor positioning the browser does it (and the caret, in CSS); without,
  // it is worked out here in viewport pixels. An ancestor's CSS zoom (the end
  // screen's) scales what is written to the card, so that is divided by.
  private place(card: HTMLElement) {
    const trigger = this.trigger;
    if (trigger === null) return;
    const zoom = this.zoomOf(card);
    card.style.maxWidth = `min(18rem, ${(window.innerWidth - 2 * EDGE_PX) / zoom}px)`;
    if (this.anchored) {
      this.placeAnchored(card, trigger, zoom);
      return;
    }
    const t = trigger.getBoundingClientRect();
    const c = card.getBoundingClientRect();
    const left = Math.min(
      Math.max(EDGE_PX, t.left + t.width / 2 - c.width / 2),
      window.innerWidth - c.width - EDGE_PX,
    );
    const below = t.top - c.height - GAP_PX < EDGE_PX;
    const top = below ? t.bottom + GAP_PX : t.top - c.height - GAP_PX;
    card.style.left = `${left / zoom}px`;
    card.style.top = `${top / zoom}px`;
    // After this update: set during it, Lit would warn of a change in update.
    const caretX = (t.left + t.width / 2 - left) / zoom;
    queueMicrotask(() => this.setSide(below, caretX, c.width / zoom));
  }

  // The scale an ancestor's CSS zoom puts on the card. Safari before 26.4 has
  // no currentCSSZoom: the HUD's own variable stands in.
  private zoomOf(card: HTMLElement): number {
    return (
      card.currentCSSZoom ??
      (parseFloat(getComputedStyle(card).getPropertyValue("--hud-zoom")) || 1)
    );
  }

  private setSide(below: boolean, caretX: number, cardWidth: number) {
    // Kept off the rounded corners, however far the card was pushed aside.
    const x = Math.min(
      Math.max(caretX, CARET_INSET_PX),
      Math.max(CARET_INSET_PX, cardWidth - CARET_INSET_PX),
    );
    if (below !== this.below) this.below = below;
    if (x !== this.caretX) this.caretX = x;
    if (this.open) this.placed = true;
  }

  private placeAnchored(card: HTMLElement, trigger: HTMLElement, zoom: number) {
    const style = card.style;
    style.inset = "auto";
    style.positionAnchor = this.anchorName;
    style.positionArea = "block-start";
    style.positionTryFallbacks = "flip-block";
    style.marginBlock = `${GAP_PX / zoom}px`;
    style.marginInline = `${EDGE_PX / zoom}px`;
    // Where it landed, for the side and the place the caret points: read, not
    // set. (The caret can't use anchor() itself: the button isn't inside the
    // card.)
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => {
      // Closed or removed meanwhile: the card has no box to read.
      if (!this.open || !this.isConnected) return;
      const t = trigger.getBoundingClientRect();
      const c = card.getBoundingClientRect();
      this.setSide(
        c.top > t.top,
        (t.left + t.width / 2 - c.left) / zoom,
        c.width / zoom,
      );
    });
  }

  // --- actions ---

  private onTriggerClick = (e: Event) => {
    // On touch there is no hover: the first tap opens the card, the next
    // follows the link.
    if (this.hoverless && this.popoverOk && !this.open) {
      e.preventDefault();
      this.setOpen(true);
      return;
    }
    this.track("editor_cta_click");
  };

  private openEditor = async () => {
    // The card is in the top layer: left open it would float above the dialog
    // and keep Escape.
    this.setOpen(false);
    if (this.placement === "end_screen") {
      this.track("editor_cta_click");
      // The game is over: back to the menu with the editor open.
      leaveToEditor();
      return;
    }
    // Opening another page closes the lobby, which leaves it.
    const leave = await showInGameConfirm(
      translateText("make_your_own.leave_confirm"),
    );
    // The lobby may have closed while the dialog was up.
    if (!leave || !this.isConnected) return;
    this.track("editor_cta_click");
    if (window.showPage !== undefined) window.showPage("page-scenario-editor");
    else window.location.hash = "#modal=scenario-editor";
  };

  // --- rendering ---

  private renderMade(): TemplateResult | typeof nothing {
    const author =
      this.author !== undefined
        ? (this.author ?? undefined)
        : publishedScenarioAuthor(this.scenarioId);
    const named = author !== undefined && author.trim() !== "";
    const sentence = translateText(
      ctaMadeKey(this.kind, named ? author : undefined),
      { author: NAME_MARKER },
    );
    const parts = splitAroundName(sentence, NAME_MARKER);
    return html`<div data-cta-made>
      ${
        !named || parts === null
          ? sentence
          : html`${parts[0]}<span class="font-bold text-white">${author}</span
              >${parts[1]}`
      }
    </div>`;
  }

  private renderCardBody(variant: CtaVariant): TemplateResult {
    const detail =
      variant === "open_editor"
        ? html`<div class="font-bold text-white">
            ${translateText("make_your_own.open_editor")}
          </div>`
        : variant === "web_access"
          ? html`<div class="font-bold text-white">
              ${translateText("make_your_own.open_on_steam")}
            </div>`
          : html`<div>
              ${translateText("deluxe_early_access.open_to_owners", {
                features: translateText("make_your_own.feature_editor"),
                count: 1,
              })}
              ${translateText("make_your_own.soon_everyone")}
            </div>`;
    return html`<div class="flex flex-col gap-1.5">
      ${this.renderMade()} ${detail}
    </div>`;
  }

  private cardClass(variant: CtaVariant): string {
    const base =
      "m-0 inset-auto fixed outline-none w-max max-w-72 overflow-visible p-3 text-xs leading-snug text-white/70 animate-hud-rise motion-reduce:animate-none shadow-[var(--shadow-hud-modal)]";
    const steam = variant === "deluxe_store" || variant === "game_store";
    return steam
      ? `${base} rounded-lg border-t border-l border-[#424c5c] border-r border-b border-r-[#1b2029] border-b-[#1b2029] bg-[linear-gradient(130deg,#3b4351,#282e39)]`
      : `${base} rounded-lg border border-white/15 bg-[var(--color-surface)] ${
          variant === "open_editor"
            ? "border-t-2 border-t-[var(--color-aquarius)]"
            : "border-t-2 border-t-[#8ec72e]"
        }`;
  }

  // A square turned to a diamond, filled like the card, its two outer edges
  // bordered, so it reads as the card's own point.
  private renderCaret(variant: CtaVariant): TemplateResult {
    const steam = variant === "deluxe_store" || variant === "game_store";
    // Each colour is the card's own at the edge the caret grows from: a dark
    // bevel below and right, a light one above and left, the accent on top.
    const look = steam
      ? this.below
        ? "bg-[#3b4351] border-[#424c5c]"
        : "bg-[#282e39] border-[#1b2029]"
      : this.below
        ? variant === "open_editor"
          ? "bg-[var(--color-surface)] border-[var(--color-aquarius)]"
          : "bg-[var(--color-surface)] border-[#8ec72e]"
        : "bg-[var(--color-surface)] border-white/15";
    return html`<span
      aria-hidden="true"
      class="absolute size-2.5 rotate-45 ${look} ${
        this.below
          ? "border-t border-l -top-[6px]"
          : "border-b border-r -bottom-[6px]"
      }"
      style="left:${this.caretX - 5}px;${this.placed ? "" : "visibility:hidden"}"
    ></span>`;
  }

  private renderTrigger(variant: CtaVariant): TemplateResult {
    const title = translateText("make_your_own.title");
    const campaign = `make_your_own_${this.placement}`;
    if (variant === "open_editor") {
      return html`<button
        type="button"
        data-cta-trigger
        data-cta-variant=${variant}
        aria-describedby=${this.cardId}
        class="${EDITOR_CTA_BUTTON} ${CTA_BUTTON_SIZE}"
        @click=${() => void this.openEditor()}
      >
        <svg
          class="h-3.5 w-3.5 shrink-0"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25Zm17.7-10.2a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83Z"
          />
        </svg>
        ${title}
      </button>`;
    }
    if (variant === "web_access") {
      return html`<button
        type="button"
        data-cta-trigger
        data-cta-variant=${variant}
        aria-expanded=${this.open}
        aria-controls=${this.cardId}
        class="${STEAM_CTA_BUTTON} ${CTA_BUTTON_SIZE}"
        @click=${() => {
          // A hover already opened it, so the click pins it open (until the
          // next click, Escape, or a tap elsewhere) instead of toggling.
          if (this.pinned) {
            this.setOpen(false);
            return;
          }
          this.track("editor_cta_click");
          this.pinned = true;
          this.setOpen(true);
        }}
      >
        ${steamLogo()}${title}
      </button>`;
    }
    const href =
      variant === "deluxe_store"
        ? steamDeluxeUrl(campaign)
        : steamStoreUrl(campaign);
    return html`<a
      href=${href}
      target="_blank"
      rel="noopener noreferrer"
      data-cta-trigger
      data-cta-variant=${variant}
      aria-describedby=${this.cardId}
      class="${STEAM_CTA_BUTTON} ${CTA_BUTTON_SIZE}"
      @click=${(e: Event) => this.onTriggerClick(e)}
    >
      ${steamLogo()}${title}
    </a>`;
  }

  render() {
    const variant = this.variant();
    if (variant === "hidden") return nothing;
    const storeLink = variant === "deluxe_store" || variant === "game_store";
    const href =
      variant === "deluxe_store"
        ? steamDeluxeUrl(`make_your_own_${this.placement}`)
        : steamStoreUrl(`make_your_own_${this.placement}`);
    return html`<span
      class="inline-block"
      data-make-your-own
      @pointerenter=${(e: PointerEvent) =>
        e.pointerType === "mouse" && this.scheduleOpen(true)}
      @pointerleave=${(e: PointerEvent) =>
        e.pointerType === "mouse" && this.scheduleOpen(false)}
      @focusin=${(e: FocusEvent) => focusVisible(e.target) && this.setOpen(true)}
      @focusout=${(e: FocusEvent) => {
        if (!this.contains(e.relatedTarget as Node | null)) this.setOpen(false);
      }}
    >
      ${this.renderTrigger(variant)}
      <div
        id=${this.cardId}
        popover="manual"
        tabindex="-1"
        ?hidden=${!this.popoverOk}
        role=${storeLink && this.hoverless ? nothing : "tooltip"}
        data-cta-card
        class=${this.cardClass(variant)}
        @pointerenter=${(e: PointerEvent) =>
          e.pointerType === "mouse" && this.scheduleOpen(true)}
        @pointerleave=${(e: PointerEvent) =>
          e.pointerType === "mouse" && this.scheduleOpen(false)}
      >
        ${this.renderCardBody(variant)}
        ${
          // A second way in only where hover can't reach the button itself.
          storeLink && this.hoverless
            ? html`<a
                href=${href}
                target="_blank"
                rel="noopener noreferrer"
                class="${STEAM_CTA_BUTTON} mt-2 flex w-full px-3 py-1.5 text-xs"
                @click=${() => {
                  this.track("editor_cta_click");
                  this.setOpen(false);
                }}
                >${steamLogo()}${translateText("make_your_own.view_on_steam")}</a
              >`
            : nothing
        }
        ${this.renderCaret(variant)}
      </div>
    </span>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "make-your-own-cta": MakeYourOwnCta;
  }
}
