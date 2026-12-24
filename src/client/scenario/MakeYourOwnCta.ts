import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { steamLogo } from "../components/SteamLogo";
import { steamDeluxeUrl, steamStoreUrl } from "../components/SteamWishlist";
import { usernameText } from "../components/ui/UsernameText";
import { showInGameConfirm } from "../InGameModal";
import { analytics } from "../tracking/Analytics";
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
  "inline-flex items-center gap-1 whitespace-nowrap rounded-sm font-bold underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current cursor-pointer";

// How much of the credit must be on screen to count as seen, as for the
// Deluxe offer.
const SEEN_RATIO = 0.5;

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
   * the credit asks for it itself, and shows once it has the answer.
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
  // The placement and scenario last counted seen, and the one being watched
  // for (on which element): counted once each.
  private impressionKey: string | null = null;
  private watching: { key: string; credit: Element } | null = null;
  private seen: IntersectionObserver | null = null;
  // The leave-the-lobby prompt while it's up: another click doesn't stack a
  // second, and it closes with the lobby.
  private confirming: AbortController | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    const last = lastUserMeResponse();
    if (last !== null) {
      this.userMe = last.response;
      this.resolved = true;
    }
    // Back on the page: watched for again (updated).
    this.requestUpdate();
    document.addEventListener("userMeResponse", this.onUserMe);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("userMeResponse", this.onUserMe);
    this.stopSeen();
    this.confirming?.abort();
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

  private onScenarioLoaded = () => this.requestUpdate();

  // The author as far as known: a name, null for none, or undefined while the
  // scenario is still asked for. A scenario that can't be fetched (removed
  // with its creator's account, or banned) stays undefined: no credit for it.
  private knownAuthor(): string | null | undefined {
    if (this.author !== undefined) return this.author;
    if (this.scenarioId === "") return null;
    // Asks once per scenario; safe on every render.
    const name = publishedScenarioName(this.scenarioId, this.onScenarioLoaded);
    if (name === undefined) return undefined;
    return publishedScenarioAuthor(this.scenarioId) ?? null;
  }

  // Counted once half of it is on screen, for the player's own variant: not
  // before their account answered, nor before the credit has shown, nor
  // while something hides it (an end screen put away to spectate: it counts
  // when it is back).
  updated() {
    const credit = this.querySelector("[data-make-your-own]");
    if (
      !this.link ||
      !this.resolved ||
      this.variant() === "hidden" ||
      credit === null
    ) {
      this.stopSeen();
      return;
    }
    const key = `${this.placement}:${this.scenarioId}`;
    if (this.impressionKey === key) return;
    if (this.watching?.key === key && this.watching.credit === credit) return;
    this.stopSeen();
    if (typeof IntersectionObserver === "undefined") return;
    this.watching = { key, credit };
    this.seen = new IntersectionObserver(
      (entries) => {
        const inView = entries.some(
          (e) =>
            e.intersectionRatio >= SEEN_RATIO &&
            e.boundingClientRect.width > 0 &&
            e.boundingClientRect.height > 0,
        );
        if (!inView) return;
        this.stopSeen();
        this.impressionKey = key;
        this.track("editor_cta_impression");
      },
      { threshold: SEEN_RATIO },
    );
    this.seen.observe(credit);
  }

  private stopSeen() {
    this.seen?.disconnect();
    this.seen = null;
    this.watching = null;
  }

  private openEditor = async () => {
    if (this.placement === "end_screen") {
      this.track("editor_cta_click");
      // The game is over: back to the menu with the editor open.
      leaveToEditor();
      return;
    }
    // Opening another page closes the lobby, which leaves it.
    if (this.confirming !== null) return;
    const asking = new AbortController();
    this.confirming = asking;
    let leave: boolean;
    try {
      leave = await showInGameConfirm(
        translateText("make_your_own.leave_confirm"),
        undefined,
        asking.signal,
      );
    } finally {
      this.confirming = null;
    }
    // The lobby may have closed while the dialog was up.
    if (!leave || !this.isConnected) return;
    this.track("editor_cta_click");
    if (window.showPage !== undefined) window.showPage("page-scenario-editor");
    else window.location.hash = "#modal=scenario-editor";
  };

  // --- rendering ---

  private renderMade(author: string | null): TemplateResult {
    const named = author !== null && author.trim() !== "";
    const sentence = translateText(
      ctaMadeKey(this.kind, named ? author : undefined),
      { author: NAME_MARKER },
    );
    const parts = splitAroundName(sentence, NAME_MARKER);
    return html`<span data-cta-made
      >${
        !named || parts === null
          ? sentence
          : html`${parts[0]}${this.renderName(author)}${parts[1]}`
      }</span
    >`;
  }

  // An account's name as the API gives it, "Name.0042": the name, and its
  // number muted, as account names show elsewhere. A claimed name has none.
  private renderName(author: string): TemplateResult {
    return usernameText(author, "font-bold text-white");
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
    // The editor comes with Deluxe: its page, which offers the game too, for
    // whoever may buy. Who has the editor's access but is on the web plays it
    // on Steam: the game's page, where Steam offers to play it.
    const campaign = `make_your_own_${this.placement}`;
    const href =
      variant === "web_access"
        ? steamStoreUrl(campaign)
        : steamDeluxeUrl(campaign);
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
    // Until the account answers, the variant is a guess: a Deluxe owner in the
    // Steam app would get the store link, not the editor.
    if (!this.resolved) return nothing;
    const variant = this.variant();
    if (variant === "hidden") return nothing;
    const author = this.knownAuthor();
    if (author === undefined) return nothing;
    return html`<p
      class="m-0 text-xs leading-snug text-white/60 text-pretty"
      data-make-your-own
    >
      ${this.renderMade(author)}
      ${this.link ? this.renderLink(variant) : nothing}
    </p>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "make-your-own-cta": MakeYourOwnCta;
  }
}
