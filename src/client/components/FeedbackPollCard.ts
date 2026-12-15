import type { FeedbackRound } from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { currentPublicId } from "../Auth";
import { broadcastFreshUserMe } from "../Cosmetics";
import {
  dismissFeedbackPoll,
  type FeedbackAnswerResult,
  submitFeedbackAnswer,
} from "../FeedbackPollApi";
import { translateText } from "../Utils";

const SCORES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
// The API's limit on each written answer.
const MAX_TEXT = 1000;

type Outcome = Exclude<FeedbackAnswerResult, { status: "error" }>;

/**
 * One feedback round: a 1-10 score, an optional reason and the round's extra
 * question if it has one, for an XP booster. Shown on the end screen and in
 * a dialog from the account menu. Fires `feedback-closed` when the player is
 * done with it.
 */
@customElement("feedback-poll-card")
export class FeedbackPollCard extends LitElement {
  @property({ attribute: false }) round!: FeedbackRound;
  // The account the round was read for: nothing is sent for another one, and
  // an answer that lands after a switch isn't shown to the new one.
  @property({ attribute: false }) account!: string;

  @state() private score: number | null = null;
  @state() private busy = false;
  @state() private failed = false;
  @state() private outcome: Outcome | null = null;

  createRenderRoot() {
    return this;
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("feedback-closed"));
  }

  private sameAccount(): boolean {
    const now = currentPublicId();
    // Not known for now (a refresh that failed) isn't another account.
    return now === null || now === this.account;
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
    this.failed = false;
    const result = await submitFeedbackAnswer({
      roundId: this.round.id,
      score: this.score,
      reason: this.text("reason"),
      extraAnswer: this.text("extra"),
    });
    this.busy = false;
    if (!this.sameAccount()) return this.close();
    if (result.status === "error") {
      this.failed = true;
      return;
    }
    this.outcome = result;
    // The menu's dot and the booster displays read /users/@me.
    void broadcastFreshUserMe();
  }

  private dismiss(): void {
    if (this.busy) return;
    if (this.sameAccount()) void dismissFeedbackPoll(this.round.id);
    this.close();
  }

  private onScoreKey(e: KeyboardEvent): void {
    const step =
      e.key === "ArrowRight" || e.key === "ArrowUp"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowDown"
          ? -1
          : 0;
    if (step === 0 || this.busy) return;
    e.preventDefault();
    // The end screen sits over a running game, whose keys include arrows.
    e.stopPropagation();
    const next = Math.min(10, Math.max(1, (this.score ?? 0) + step));
    this.score = next;
    this.querySelector<HTMLElement>(`[data-feedback-score="${next}"]`)?.focus();
  }

  render(): TemplateResult {
    return html`<section
      data-feedback-poll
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
        this.failed
          ? html`<p
              role="alert"
              data-feedback-error
              class="mt-3 text-sm text-red-300"
            >
              ${translateText("feedback_poll.failed")}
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

/** The card over the homepage, opened from the account menu. */
@customElement("feedback-poll-dialog")
export class FeedbackPollDialog extends LitElement {
  @property({ attribute: false }) round!: FeedbackRound;
  @property({ attribute: false }) account!: string;

  createRenderRoot() {
    return this;
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") this.remove();
  };

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKeyDown);
  }

  disconnectedCallback() {
    window.removeEventListener("keydown", this.onKeyDown);
    super.disconnectedCallback();
  }

  render(): TemplateResult {
    return html`<div
      class="fixed inset-0 z-[10020] flex items-center justify-center bg-black/80 p-4"
      @click=${(e: Event) => {
        if (e.target === e.currentTarget) this.remove();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label=${translateText("nav_account_menu.feedback")}
        class="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg bg-surface"
      >
        <feedback-poll-card
          class="block [&>section]:mt-0"
          .round=${this.round}
          .account=${this.account}
          @feedback-closed=${() => this.remove()}
        ></feedback-poll-card>
      </div>
    </div>`;
  }
}

export function showFeedbackPollDialog(
  round: FeedbackRound,
  account: string,
): void {
  document.querySelector("feedback-poll-dialog")?.remove();
  const dialog = document.createElement(
    "feedback-poll-dialog",
  ) as FeedbackPollDialog;
  dialog.round = round;
  dialog.account = account;
  document.body.appendChild(dialog);
}
