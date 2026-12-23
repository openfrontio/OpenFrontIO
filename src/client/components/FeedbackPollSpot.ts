import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { EXPERIMENTS_CHANGED } from "../Experiments";
import { promptPlace } from "../FeedbackPlacement";
import {
  FEEDBACK_POLL_CLOSED,
  FEEDBACK_POLL_RETIRED,
  type FeedbackPrompt,
  feedbackPrompt,
} from "../FeedbackPollApi";
import { lastUserMeResponse } from "../UserMeBroadcast";
import type { FeedbackPollCard } from "./FeedbackPollCard";

/**
 * Where the feedback poll can be asked outside the end screen. Empty unless
 * this is the player's place (FeedbackPlacement) and there is a round to ask
 * about. Once there, the card stays until the player is done with it, so a
 * profile that fails to refresh never takes away what they're writing.
 */
@customElement("feedback-poll-spot")
export class FeedbackPollSpot extends LitElement {
  @property() place: "home" | "lobby" = "home";

  @state() private shown: FeedbackPrompt | null = null;
  // Bumped when the session goes, so a card still loading for it isn't shown.
  private session = 0;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    void this.look();
    document.addEventListener("userMeResponse", this.onUserMe);
    document.addEventListener(EXPERIMENTS_CHANGED, this.onExperimentsChanged);
    document.addEventListener(FEEDBACK_POLL_RETIRED, this.onDoneElsewhere);
    document.addEventListener(FEEDBACK_POLL_CLOSED, this.onDoneElsewhere);
    document.addEventListener("session-cleared", this.onSessionCleared);
  }

  disconnectedCallback() {
    document.removeEventListener("userMeResponse", this.onUserMe);
    document.removeEventListener(
      EXPERIMENTS_CHANGED,
      this.onExperimentsChanged,
    );
    document.removeEventListener(FEEDBACK_POLL_RETIRED, this.onDoneElsewhere);
    document.removeEventListener(FEEDBACK_POLL_CLOSED, this.onDoneElsewhere);
    document.removeEventListener("session-cleared", this.onSessionCleared);
    super.disconnectedCallback();
  }

  private readonly onExperimentsChanged = (): void => {
    void this.look();
  };

  // The card brings in hud/ code, which the homepage must not load up front.
  protected loadCard(): Promise<unknown> {
    return import("./FeedbackPollCard");
  }

  private prompt(): FeedbackPrompt | null {
    return promptPlace() === this.place
      ? feedbackPrompt(lastUserMeResponse()?.response ?? null)
      : null;
  }

  // Only an empty spot looks for something to ask.
  private async look(): Promise<void> {
    if (this.shown !== null || this.prompt() === null) return;
    const session = this.session;
    try {
      await this.loadCard();
    } catch (error) {
      console.warn("Feedback poll failed to load", error);
      return;
    }
    if (session !== this.session || !this.isConnected) return;
    // Answered, or another account's, by now. One already shown stays.
    this.shown ??= this.prompt();
  }

  private readonly onUserMe = (e: Event): void => {
    const me = (e as CustomEvent<UserMeResponse | false>).detail;
    // No profile can be one that couldn't be read; a sign-out is
    // session-cleared.
    if (me !== false && me.player.publicId !== this.shown?.account) {
      this.shown = null;
    }
    void this.look();
  };

  private readonly onSessionCleared = (): void => {
    this.session++;
    this.shown = null;
  };

  // Answered or closed, here or in the account menu's dialog. An answer given
  // here still has its thanks to show.
  private readonly onDoneElsewhere = (): void => {
    if (this.shown === null) return;
    const card = this.querySelector<FeedbackPollCard>("feedback-poll-card");
    if (card?.done) return;
    if (feedbackPrompt(lastUserMeResponse()?.response ?? null) === null) {
      this.shown = null;
    }
  };

  render() {
    if (this.shown === null) return nothing;
    // Keyed: another account never gets this one's card, with its draft.
    return keyed(
      this.shown.account,
      html`<feedback-poll-card
        .round=${this.shown.round}
        .account=${this.shown.account}
        .source=${this.place}
        @feedback-closed=${() => (this.shown = null)}
      ></feedback-poll-card>`,
    );
  }
}
