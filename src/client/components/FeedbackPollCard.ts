import type {
  FeedbackRound,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { currentPublicId, currentSessionSub } from "../Auth";
import { broadcastFreshUserMe } from "../Cosmetics";
import {
  closeFeedbackPoll,
  dismissFeedbackPoll,
  type FeedbackAnswerResult,
  type FeedbackSource,
  retireFeedbackRound,
  submitFeedbackAnswer,
} from "../FeedbackPollApi";
import { keepPressKeysFromGame } from "../hud/HudKeys";
import { translateText } from "../Utils";

const SCORES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
// The API's limit on each written answer.
const MAX_TEXT = 1000;

type Failure = "error" | "signed_out";
type Outcome = Exclude<
  FeedbackAnswerResult,
  { status: Failure | "other_account" }
>;

/**
 * One feedback round: a 1-10 score, an optional reason and the round's extra
 * question if it has one, for an XP booster. Shown on the end screen, in a
 * dialog from the account menu, and in a feedback-poll-spot. Fires `feedback-closed` when the player is
 * done with it.
 */
@customElement("feedback-poll-card")
export class FeedbackPollCard extends LitElement {
  @property({ attribute: false }) round!: FeedbackRound;
  // The account the round was read for: nothing is sent for another one, and
  // an answer that lands after a switch isn't shown to the new one.
  @property({ attribute: false }) account!: string;

  // Where the card is, sent with the answer.
  @property({ attribute: false }) source: FeedbackSource = "end_screen";

  @state() private score: number | null = null;
  @state() private busy = false;
  @state() private failed: Failure | null = null;
  @state() private outcome: Outcome | null = null;

  /** Answered, or found closed: only the message about it is left. */
  get done(): boolean {
    return this.outcome !== null;
  }

  createRenderRoot() {
    return this;
  }

  // Score keys held down here, whose release is ours too.
  private readonly held = new Set<string>();

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("blur", this.forgetHeld);
  }

  disconnectedCallback() {
    window.removeEventListener("blur", this.forgetHeld);
    super.disconnectedCallback();
  }

  // Once focus is elsewhere, so is the release: one still counted as ours
  // would later swallow the game's.
  private readonly forgetHeld = (): void => this.held.clear();

  private onScoresFocusOut(e: FocusEvent): void {
    const scores = e.currentTarget as HTMLElement;
    if (!scores.contains(e.relatedTarget as Node | null)) this.forgetHeld();
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("feedback-closed"));
  }

  private sameAccount(): boolean {
    // No token for now (a refresh that failed) isn't another account. A token
    // whose account isn't known yet is: this one's came with the round.
    return currentSessionSub() === null || currentPublicId() === this.account;
  }

  private text(name: "reason" | "extra"): string | undefined {
    const field = this.querySelector<HTMLTextAreaElement>(
      `[data-feedback-${name}]`,
    );
    return field?.value.trim();
  }

  private async submit(): Promise<void> {
    if (this.busy || this.score === null) return;
    if (!this.sameAccount()) return this.close();
    this.busy = true;
    this.failed = null;
    const result = await submitFeedbackAnswer(
      {
        roundId: this.round.id,
        score: this.score,
        reason: this.text("reason"),
        extraAnswer: this.text("extra"),
        source: this.source,
      },
      this.account,
    );
    this.busy = false;
    if (result.status === "other_account" || !this.sameAccount()) {
      return this.close();
    }
    if (result.status === "error" || result.status === "signed_out") {
      this.failed = result.status;
      return;
    }
    this.outcome = result;
    retireFeedbackRound(this.account, this.round.id);
    // The menu's dot and the booster displays read /users/@me.
    void broadcastFreshUserMe();
  }

  private dismiss(): void {
    if (this.busy) return;
    if (this.sameAccount()) {
      closeFeedbackPoll(this.account, this.round.id);
      void dismissFeedbackPoll(this.round.id, this.account, this.source);
    }
    this.close();
  }

  // Arrows step the score, digits pick it (0 is 10). Either would otherwise
  // reach the game running behind the end screen.
  private onScoreKey(e: KeyboardEvent): void {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    let next: number;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      next = Math.min(10, (this.score ?? 0) + 1);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      next = Math.max(1, (this.score ?? 2) - 1);
    } else if (/^[0-9]$/.test(e.key)) {
      next = Number(e.key) || 10;
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    // A repeat is of a key pressed before it got here, unless already ours.
    if (!e.repeat) this.held.add(e.code);
    if (this.busy) return;
    this.score = next;
    this.querySelector<HTMLElement>(`[data-feedback-score="${next}"]`)?.focus();
  }

  // The game acts on a digit's release. One that went down elsewhere is the
  // game's own (an arrow panning the map), so that one goes through.
  private onScoreKeyUp(e: KeyboardEvent): void {
    if (this.held.delete(e.code)) e.stopPropagation();
  }

  render(): TemplateResult {
    return html`<section
      data-feedback-poll
      @keydown=${keepPressKeysFromGame}
      @keyup=${keepPressKeysFromGame}
      class="mt-3 rounded-lg border border-white/10 bg-white/5 p-4 text-left text-white"
    >
      ${this.outcome === null ? this.renderForm() : this.renderOutcome(this.outcome)}
    </section>`;
  }

  private renderOutcome(outcome: Outcome): TemplateResult {
    const message =
      outcome.status === "ok"
        ? translateText(
            outcome.booster === "active"
              ? "feedback_poll.thanks"
              : "feedback_poll.thanks_queued",
            { games: outcome.games },
          )
        : translateText(
            outcome.status === "closed"
              ? "feedback_poll.closed"
              : "feedback_poll.already_answered",
          );
    return html`<div class="flex items-center justify-between gap-3">
      <p role="status" class="text-sm font-bold">${message}</p>
      <button
        type="button"
        data-feedback-close
        class="shrink-0 rounded-md px-3 py-1.5 text-sm text-white/70 hover:bg-white/10 hover:text-white"
        @click=${() => this.close()}
      >
        ${translateText("feedback_poll.close")}
      </button>
    </div>`;
  }

  private renderForm(): TemplateResult {
    return html`
      <h2 class="text-base font-bold">
        ${translateText("feedback_poll.headline", {
          questions: this.round.extraQuestion === null ? 2 : 3,
          games: this.round.rewardGames,
        })}
      </h2>
      <p id="feedback-score-label" class="mt-3 text-sm text-white/80">
        ${translateText("feedback_poll.score")}
      </p>
      <div
        role="radiogroup"
        aria-labelledby="feedback-score-label"
        class="mt-2 grid grid-cols-5 gap-1.5 sm:grid-cols-10"
        @keydown=${(e: KeyboardEvent) => this.onScoreKey(e)}
        @keyup=${(e: KeyboardEvent) => this.onScoreKeyUp(e)}
        @focusout=${(e: FocusEvent) => this.onScoresFocusOut(e)}
      >
        ${SCORES.map((n) => {
          const picked = this.score === n;
          return html`<button
            type="button"
            role="radio"
            data-feedback-score=${n}
            aria-checked=${picked ? "true" : "false"}
            tabindex=${picked || (this.score === null && n === 1) ? 0 : -1}
            ?disabled=${this.busy}
            class="h-10 rounded-md border text-sm font-bold tabular-nums transition-colors ${
              picked
                ? "border-malibu-blue bg-malibu-blue text-black"
                : "border-white/15 bg-black/20 hover:bg-white/10"
            }"
            @click=${() => (this.score = n)}
          >
            ${n}
          </button>`;
        })}
      </div>
      <div
        class="mt-1 flex justify-between text-xs text-white/60"
        aria-hidden="true"
      >
        <span>${translateText("feedback_poll.score_low")}</span>
        <span>${translateText("feedback_poll.score_high")}</span>
      </div>
      ${this.renderText("reason", translateText("feedback_poll.reason"))}
      ${
        this.round.extraQuestion === null
          ? nothing
          : this.renderText("extra", this.round.extraQuestion)
      }
      ${
        this.failed !== null
          ? html`<p
              role="alert"
              data-feedback-error
              class="mt-3 text-sm text-red-300"
            >
              ${translateText(
                this.failed === "signed_out"
                  ? "feedback_poll.signed_out"
                  : "feedback_poll.failed",
              )}
            </p>`
          : nothing
      }
      <div class="mt-4 flex justify-end gap-2">
        <button
          type="button"
          data-feedback-dismiss
          ?disabled=${this.busy}
          class="rounded-md px-4 py-2 text-sm text-white/70 hover:bg-white/10 hover:text-white disabled:opacity-50"
          @click=${() => this.dismiss()}
        >
          ${translateText("feedback_poll.not_now")}
        </button>
        <button
          type="button"
          data-feedback-submit
          ?disabled=${this.score === null || this.busy}
          class="rounded-md bg-malibu-blue px-4 py-2 text-sm font-bold text-black hover:bg-malibu-blue/85 disabled:cursor-not-allowed disabled:opacity-50"
          @click=${() => void this.submit()}
        >
          ${translateText(
            this.busy ? "feedback_poll.sending" : "feedback_poll.submit",
          )}
        </button>
      </div>
    `;
  }

  private renderText(name: "reason" | "extra", label: string): TemplateResult {
    return html`<label class="mt-3 block text-sm text-white/80">
      ${label}
      <span class="text-white/50"
        >${translateText("feedback_poll.optional")}</span
      >
      <textarea
        data-feedback-reason=${name === "reason" ? "" : nothing}
        data-feedback-extra=${name === "extra" ? "" : nothing}
        rows="2"
        maxlength=${MAX_TEXT}
        ?disabled=${this.busy}
        class="mt-1 block w-full resize-y rounded-md border border-white/15 bg-black/30 p-2 text-sm text-white focus:border-malibu-blue focus:outline-none"
      ></textarea>
    </label>`;
  }
}

/**
 * The card over the homepage, opened from the account menu. A native modal
 * dialog: the browser keeps focus inside it and gives it back to the account
 * trigger.
 */
@customElement("feedback-poll-dialog")
export class FeedbackPollDialog extends LitElement {
  @property({ attribute: false }) round!: FeedbackRound;
  @property({ attribute: false }) account!: string;

  // Whether the press now ending in a click began outside the card: a text
  // selection dragged out of it ends in a click on the backdrop too.
  private pressedOutside = false;

  createRenderRoot() {
    return this;
  }

  private get dialog(): HTMLDialogElement | null {
    return this.querySelector("dialog");
  }

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener("game-starting", this.close);
    document.addEventListener("session-cleared", this.close);
    document.addEventListener("userMeResponse", this.onUserMe);
    window.addEventListener("keydown", this.onEscape, true);
  }

  disconnectedCallback() {
    document.removeEventListener("game-starting", this.close);
    document.removeEventListener("session-cleared", this.close);
    document.removeEventListener("userMeResponse", this.onUserMe);
    window.removeEventListener("keydown", this.onEscape, true);
    super.disconnectedCallback();
  }

  protected async firstUpdated(): Promise<void> {
    // The browser focuses the first control as the dialog opens, so the card
    // has to be drawn by then.
    await this.querySelector<FeedbackPollCard>("feedback-poll-card")
      ?.updateComplete;
    if (this.isConnected) this.dialog?.showModal();
  }

  readonly close = (): void => {
    this.dialog?.close();
    this.remove();
  };

  // What's written here is its account's: it goes when another signs in. No
  // profile can be one that couldn't be read; a sign-out is session-cleared.
  private readonly onUserMe = (e: Event): void => {
    const me = (e as CustomEvent<UserMeResponse | false>).detail;
    if (me !== false && me.player.publicId !== this.account) this.close();
  };

  // Ahead of the page the dialog is over (the Store, say), which listens on
  // `window` and would close itself instead.
  private readonly onEscape = (e: KeyboardEvent): void => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    this.closeUnlessWritten();
  };

  private closeUnlessWritten(): void {
    const written = [...this.querySelectorAll("textarea")].some(
      (field) => field.value.trim() !== "",
    );
    if (!written) this.close();
  }

  private onClick(e: Event): void {
    const outside = this.pressedOutside && e.target === this.dialog;
    this.pressedOutside = false;
    if (outside) this.closeUnlessWritten();
  }

  render(): TemplateResult {
    return html`<dialog
      aria-label=${translateText("nav_account_menu.feedback")}
      class="m-auto max-h-[90vh] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border-0 bg-surface p-0 backdrop:bg-black/80"
      @pointerdown=${(e: Event) => {
        this.pressedOutside = e.target === this.dialog;
      }}
      @click=${(e: Event) => this.onClick(e)}
      @close=${() => this.remove()}
    >
      <feedback-poll-card
        class="block [&>section]:mt-0"
        .round=${this.round}
        .account=${this.account}
        .source=${"menu"}
        @feedback-closed=${this.close}
      ></feedback-poll-card>
    </dialog>`;
  }
}

export function showFeedbackPollDialog(
  round: FeedbackRound,
  account: string,
): void {
  document.querySelector<FeedbackPollDialog>("feedback-poll-dialog")?.close();
  const dialog = document.createElement(
    "feedback-poll-dialog",
  ) as FeedbackPollDialog;
  dialog.round = round;
  dialog.account = account;
  document.body.appendChild(dialog);
}
