import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { analytics } from "../Analytics";
import { steamDeluxeUrl, steamStoreUrl } from "../components/SteamWishlist";
import { isDesktopShell, isIosAppShell, isSteamShell } from "../DesktopShell";
import { gamePortal } from "../GamePortal";
import { promotionsHidden } from "../Promotions";
import { lastUserMeResponse } from "../UserMeBroadcast";
import { UserSettings } from "../UserSettings";
import { translateText } from "../Utils";
import {
  ctaMadeKey,
  ctaVariant,
  splitAroundName,
  type CtaVariant,
} from "./MakeYourOwn";
import { publishedScenarioAuthor, publishedScenarioName } from "./ScenarioName";

export type CtaPlacement = "lobby_map" | "lobby_scenario" | "end_screen";

// Stands for the author's name while the sentence is translated.
const NAME_MARKER = "\uE000";

// One impression per placement and scenario per page load: the lobby
// re-renders often and the end screen stays mounted between games.
const seen = new Set<string>();

const EDITOR_HASH = "#modal=scenario-editor";

/**
 * "Want to make your own?": a green Steam-style button for custom map and
 * scenario lobbies and their end screen. Hovering or focusing it (tapping,
 * on touch) opens a card above it with who made the map, the editor's early
 * access, and a "View on Steam" button; the button itself is a link too, so
 * a player who clicks straight away isn't made to read first. Who sees what
 * is decided by ctaVariant (MakeYourOwn.ts).
 */
@customElement("make-your-own-cta")
export class MakeYourOwnCta extends LitElement {
  @property({ type: String }) placement: CtaPlacement = "lobby_map";
  /** The published scenario or map played, to name its author. */
  @property({ type: String }) scenarioId = "";
  /** What was played: names the sentence ("Map made by", "Scenario made by"). */
  @property({ type: String }) kind: "map" | "scenario" = "map";
  /** Which edge of the button the card lines up with. */
  @property({ type: String }) align: "left" | "right" = "left";

  @state() private userMe: UserMeResponse | false = false;
  @state() private open = false;

  private settings = new UserSettings();

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener("userMeResponse", this.onUserMe);
    const last = lastUserMeResponse();
    if (last !== null) this.userMe = last.response;
  }

  disconnectedCallback() {
    document.removeEventListener("userMeResponse", this.onUserMe);
    super.disconnectedCallback();
  }

  private onUserMe = (e: Event) => {
    this.userMe = (e as CustomEvent<UserMeResponse | false>).detail;
  };

  private variant(): CtaVariant {
    return ctaVariant(
      {
        onPortal: gamePortal.isOnGamePortal(),
        inMobileApp: isIosAppShell() || (isDesktopShell() && !isSteamShell()),
        inSteamApp: isSteamShell(),
        promotionsOff: promotionsHidden(this.settings),
      },
      this.userMe,
    );
  }

  private track(event: "editor_cta_impression" | "editor_cta_click") {
    analytics().track({
      event,
      placement: this.placement,
      variant: this.variant(),
    });
  }

  updated() {
    if (this.variant() === "hidden") return;
    const key = `${this.placement}:${this.scenarioId}`;
    if (seen.has(key)) return;
    seen.add(key);
    this.track("editor_cta_impression");
  }

  private get hoverless(): boolean {
    return window.matchMedia?.("(hover: none)").matches ?? false;
  }

  // On touch there is no hover: the first tap opens the card, the next
  // follows the link.
  private onTap = (e: Event, follows: boolean) => {
    if (this.hoverless && !this.open) {
      e.preventDefault();
      this.open = true;
      return;
    }
    if (follows) this.track("editor_cta_click");
  };

  private openEditor = () => {
    this.track("editor_cta_click");
    if (this.placement === "end_screen") {
      // The game is over: back to the menu with the editor open.
      history.replaceState(null, "", window.location.pathname + EDITOR_HASH);
      window.location.reload();
      return;
    }
    // Opening another page closes the lobby, which leaves it.
    if (!window.confirm(translateText("make_your_own.leave_confirm"))) return;
    window.location.hash = EDITOR_HASH;
  };

  private renderMade(author: string | undefined, kind: "map" | "scenario") {
    const sentence = translateText(ctaMadeKey(kind, author), {
      author: NAME_MARKER,
    });
    const parts = splitAroundName(sentence, NAME_MARKER);
    return html`<span>
      ${
        parts === null || author === undefined
          ? sentence
          : html`${parts[0]}<span class="font-bold text-white">${author}</span
              >${parts[1]}`
      }
      ${translateText("deluxe_early_access.open_to_owners", {
        features: translateText("make_your_own.feature_editor"),
        count: 1,
      })}
      ${translateText("make_your_own.soon_everyone")}
    </span>`;
  }

  private logo() {
    return html`<svg
      class="h-3.5 w-3.5 shrink-0 pointer-events-none"
      viewBox="0 0 91.05 91.21"
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        d="M45.45,0C21.49,0,1.87,18.47,0,41.95l24.44,10.11c2.07-1.42,4.57-2.24,7.27-2.24,.24,0,.48,0,.72,.02l10.87-15.76c0-.07,0-.15,0-.22,0-9.48,7.72-17.2,17.2-17.2s17.2,7.72,17.2,17.2-7.72,17.2-17.2,17.2c-.13,0-.26,0-.39,0l-15.5,11.06c0,.2,.01,.41,.01,.61,0,7.12-5.79,12.91-12.91,12.91-6.25,0-11.47-4.46-12.66-10.37L1.57,58.03c5.41,19.14,23,33.18,43.88,33.18,25.19,0,45.6-20.42,45.6-45.6S70.63,0,45.45,0Z"
      />
    </svg>`;
  }

  render() {
    const variant = this.variant();
    if (variant === "hidden") return nothing;

    if (this.scenarioId !== "") {
      publishedScenarioName(this.scenarioId, () => this.requestUpdate());
    }
    const author =
      this.scenarioId === ""
        ? undefined
        : publishedScenarioAuthor(this.scenarioId);
    const kind = this.kind;
    const campaign = `make_your_own_${this.placement}`;
    const buttonClass =
      "inline-flex items-center gap-1.5 rounded-sm bg-[linear-gradient(to_bottom,#8ec72e,#4c7a17)] px-3 py-1.5 text-xs font-bold whitespace-nowrap text-white shadow-md transition-[filter] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-white";
    const title = translateText("make_your_own.title");

    let main: TemplateResult;
    let card: TemplateResult | typeof nothing = nothing;
    if (variant === "open_editor") {
      main = html`<button
        type="button"
        class=${buttonClass}
        data-cta-variant=${variant}
        @click=${this.openEditor}
      >
        ${this.logo()}${title}
      </button>`;
      card = html`<div class="font-bold text-white">
        ${translateText("make_your_own.open_editor")}
      </div>`;
    } else if (variant === "web_access") {
      main = html`<button
        type="button"
        class=${buttonClass}
        data-cta-variant=${variant}
        aria-expanded=${this.open}
        @click=${() => (this.open = !this.open)}
      >
        ${this.logo()}${title}
      </button>`;
      card = html`<div class="font-bold text-white">
        ${translateText("make_your_own.open_on_steam")}
      </div>`;
    } else {
      const href =
        variant === "deluxe_store"
          ? steamDeluxeUrl(campaign)
          : steamStoreUrl(campaign);
      main = html`<a
        href=${href}
        target="_blank"
        rel="noopener noreferrer"
        class=${buttonClass}
        data-cta-variant=${variant}
        @click=${(e: Event) => this.onTap(e, true)}
      >
        ${this.logo()}${title}
      </a>`;
      card = html`<div class="flex flex-col gap-2">
        <div>${this.renderMade(author, kind)}</div>
        <a
          href=${href}
          target="_blank"
          rel="noopener noreferrer"
          class="${buttonClass} justify-center"
          @click=${() => this.track("editor_cta_click")}
          >${translateText("make_your_own.view_on_steam")}</a
        >
      </div>`;
    }

    return html`<div
      class="group relative inline-block"
      data-make-your-own
      @mouseleave=${() => (this.open = false)}
      @focusout=${(e: FocusEvent) => {
        if (!this.contains(e.relatedTarget as Node | null)) this.open = false;
      }}
    >
      ${main}
      <div
        role="tooltip"
        class="${
          this.open
            ? "block"
            : "hidden group-hover:block group-focus-within:block"
        } absolute bottom-full ${
          this.align === "right" ? "right-0" : "left-0"
        } z-30 w-72 max-w-[calc(100vw-2rem)] pb-2"
      >
        <div
          class="rounded-lg border border-white/15 bg-slate-900/95 p-3 text-xs leading-snug text-white/70 shadow-xl"
        >
          ${card}
        </div>
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "make-your-own-cta": MakeYourOwnCta;
  }
}
