import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { analytics } from "../Analytics";
import { steamLogo } from "../components/SteamLogo";
import { steamDeluxeUrl, steamStoreUrl } from "../components/SteamWishlist";
import { showInGameConfirm } from "../InGameModal";
import { on, whileConnected } from "../Lifecycle";
import { lastUserMeResponse } from "../UserMeBroadcast";
import { UserSettings } from "../UserSettings";
import { translateText } from "../Utils";
import { ctaMadeKey, splitAroundName, type CtaVariant } from "./MakeYourOwn";
import { currentCtaVariant } from "./MakeYourOwnEnv";
import { leaveToEditor } from "./MakeYourOwnNav";
import { publishedScenarioAuthor, publishedScenarioName } from "./ScenarioName";

export type CtaPlacement = "lobby_map" | "lobby_scenario" | "end_screen";

// Stands for the author's name while the sentence is translated.
const NAME_MARKER = "";

const LINK_CLASS =
  "inline-flex items-center gap-1 whitespace-nowrap font-bold underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none cursor-pointer";

/**
 * The credit for a custom map or scenario, in its lobby and on its end
 * screen: "Map made by X in the scenario editor." and a "Make your own" link
 * after it, set in the page's own small type. Who gets which link is decided
 * by ctaVariant (MakeYourOwn.ts): the editor itself where it runs, else
 * OpenFront or its Deluxe Edition on Steam.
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
   * the credit asks for it itself.
   */
  @property({ attribute: false }) author: string | null | undefined = undefined;
  /**
   * Off, the credit alone: something beside it (the end screen's Deluxe offer)
   * already links to the store, and counts itself.
   */
  @property({ type: Boolean }) link = true;

  @state() private userMe: UserMeResponse | false = false;
  // Whether /users/@me has answered, so the variant is the player's own. State,
  // because a signed-out answer (false) leaves userMe as it was.
  @state() private resolved = false;

  private settings = new UserSettings();
  private impressionKey: string | null = null;

  createRenderRoot() {
    return this;
  }

  constructor() {
    super();
    whileConnected(this, () => {
      const last = lastUserMeResponse();
      if (last !== null) {
        this.userMe = last.response;
        this.resolved = true;
      }
      return on(document, "userMeResponse", this.onUserMe);
    });
  }

  private onUserMe = (e: Event) => {
    this.userMe = (e as CustomEvent<UserMeResponse | false>).detail;
    this.resolved = true;
  };

  private variant(): CtaVariant {
    return currentCtaVariant(this.userMe, this.settings);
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

  updated() {
    // Counted once it is on screen for the player's own variant: not before
    // their account answered, nor inside something hidden.
    if (!this.link || !this.resolved || this.variant() === "hidden") return;
    if (this.getClientRects().length === 0) return;
    const key = `${this.placement}:${this.scenarioId}`;
    if (this.impressionKey === key) return;
    this.impressionKey = key;
    this.track("editor_cta_impression");
  }

  private openEditor = async () => {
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

  private renderMade(): TemplateResult {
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
    return html`<span data-cta-made
      >${
        !named || parts === null
          ? sentence
          : html`${parts[0]}<span class="font-bold text-white">${author}</span
              >${parts[1]}`
      }</span
    >`;
  }

  private renderLink(variant: CtaVariant): TemplateResult {
    const label = html`${translateText("make_your_own.link")}<span
        aria-hidden="true"
        >›</span
      >`;
    if (variant === "open_editor") {
      return html`<button
        type="button"
        data-cta-trigger
        data-cta-variant=${variant}
        class="${LINK_CLASS} text-[var(--color-aquarius)]"
        @click=${() => void this.openEditor()}
      >
        <svg
          class="size-3.5 shrink-0"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25Zm17.7-10.2a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83Z"
          />
        </svg>
        ${label}
      </button>`;
    }
    // Who has the editor's access but is on the web plays it on Steam: the
    // game's page, where Steam offers to play it.
    const campaign = `make_your_own_${this.placement}`;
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
      title=${
        variant === "web_access"
          ? translateText("make_your_own.open_on_steam")
          : nothing
      }
      class="${LINK_CLASS} text-steam-green"
      @click=${() => this.track("editor_cta_click")}
    >
      ${steamLogo()}${label}
    </a>`;
  }

  render() {
    const variant = this.variant();
    if (variant === "hidden") return nothing;
    return html`<p
      class="m-0 text-xs leading-snug text-white/60 text-pretty"
      data-make-your-own
    >
      ${this.renderMade()} ${this.link ? this.renderLink(variant) : nothing}
    </p>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "make-your-own-cta": MakeYourOwnCta;
  }
}
