import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { analytics } from "../Analytics";
import {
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
import { homeHrefForEditor } from "./MakeYourOwnNav";
import { publishedScenarioAuthor, publishedScenarioName } from "./ScenarioName";

export type CtaPlacement = "lobby_map" | "lobby_scenario" | "end_screen";

// Stands for the author's name while the sentence is translated.
const NAME_MARKER = "\uE000";

// Wait before opening on hover, and before closing on leave, so passing the
// pointer over the button doesn't flash the card.
const HOVER_OPEN_MS = 160;
const HOVER_CLOSE_MS = 120;
const GAP_PX = 10;
const EDGE_PX = 8;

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
  @state() private open = false;
  @state() private below = false;
  @state() private caretX = 0;

  @query("[data-cta-trigger]") private trigger!: HTMLElement | null;
  @query("[data-cta-card]") private card!: HTMLElement | null;

  private settings = new UserSettings();
  // Whether /users/@me has answered, so the variant is the player's own.
  private resolved = false;
  private impressionKey: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private cardId = `cta-card-${Math.random().toString(36).slice(2, 8)}`;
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
    window.removeEventListener("keydown", this.onKeyDown, true);
    document.removeEventListener("pointerdown", this.onOutsideTap, true);
    this.clearTimer();
    super.disconnectedCallback();
  }

  private onUserMe = (e: Event) => {
    this.userMe = (e as CustomEvent<UserMeResponse | false>).detail;
    this.resolved = true;
  };

  private variant(): CtaVariant {
    return currentCtaVariant(this.userMe, this.settings);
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
    if (this.open === open) return;
    this.open = open;
    if (open) {
      window.addEventListener("keydown", this.onKeyDown, true);
      document.addEventListener("pointerdown", this.onOutsideTap, true);
    } else {
      window.removeEventListener("keydown", this.onKeyDown, true);
      document.removeEventListener("pointerdown", this.onOutsideTap, true);
    }
  }

  private clearTimer() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private scheduleOpen(open: boolean) {
    this.clearTimer();
    if (open === this.open) return;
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
    if (card === null) return;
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
    } else if (this.open && changed.size > 0) {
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
    const zoom = card.currentCSSZoom ?? 1;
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
    const caretX = (t.left + t.width / 2 - left) / zoom;
    if (below !== this.below) this.below = below;
    if (caretX !== this.caretX) this.caretX = caretX;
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
    requestAnimationFrame(() => {
      const t = trigger.getBoundingClientRect();
      const c = card.getBoundingClientRect();
      const below = c.top > t.top;
      const caretX = (t.left + t.width / 2 - c.left) / zoom;
      if (below !== this.below) this.below = below;
      if (caretX !== this.caretX) this.caretX = caretX;
    });
  }

  // --- actions ---

  private onTriggerClick = (e: Event) => {
    // On touch there is no hover: the first tap opens the card, the next
    // follows the link.
    if (this.hoverless && !this.open) {
      e.preventDefault();
      this.setOpen(true);
      return;
    }
    this.track("editor_cta_click");
  };

  private openEditor = async () => {
    if (this.placement === "end_screen") {
      this.track("editor_cta_click");
      // The game is over: back to the menu with the editor open.
      window.location.href = homeHrefForEditor();
      return;
    }
    // Opening another page closes the lobby, which leaves it.
    const leave = await showInGameConfirm(
      translateText("make_your_own.leave_confirm"),
    );
    if (!leave) return;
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
      "m-0 inset-auto fixed w-max max-w-72 overflow-visible p-3 text-xs leading-snug text-white/70 animate-hud-rise motion-reduce:animate-none shadow-[var(--shadow-hud-modal)]";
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
    const fill = steam
      ? this.below
        ? "bg-[#3b4351]"
        : "bg-[#282e39]"
      : "bg-[var(--color-surface)]";
    const edge = steam ? "border-[#424c5c]" : "border-white/15";
    return html`<span
      aria-hidden="true"
      class="absolute size-2.5 rotate-45 ${fill} ${edge} ${
        this.below
          ? "border-t border-l -top-[6px]"
          : "border-b border-r -bottom-[6px]"
      }"
      style="left:${this.caretX - 5}px"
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
        class=${EDITOR_CTA_BUTTON}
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
        class=${STEAM_CTA_BUTTON}
        @click=${() => {
          // Pins it open: a hover already opened it, so a toggle would close it.
          this.track("editor_cta_click");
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
      class=${STEAM_CTA_BUTTON}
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
      @focusin=${() => this.setOpen(true)}
      @focusout=${(e: FocusEvent) => {
        if (!this.contains(e.relatedTarget as Node | null)) this.setOpen(false);
      }}
    >
      ${this.renderTrigger(variant)}
      <div
        id=${this.cardId}
        popover="manual"
        role="tooltip"
        data-cta-card
        class=${this.cardClass(variant)}
        @pointerenter=${() => this.scheduleOpen(true)}
        @pointerleave=${() => this.scheduleOpen(false)}
      >
        ${this.renderCardBody(variant)}
        ${
          // A second way in only where hover can't reach the button itself.
          storeLink && this.hoverless
            ? html`<a
                href=${href}
                target="_blank"
                rel="noopener noreferrer"
                class="${STEAM_CTA_BUTTON} mt-2 flex w-full"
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
