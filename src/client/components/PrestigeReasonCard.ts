import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keepPressKeysFromGame } from "../hud/HudKeys";
import {
  markPrestigeReasonAsked,
  PRESTIGE_REASONS,
  type PrestigeReason,
  sendPrestigeReason,
} from "../PrestigeReasonApi";
import { translateText } from "../Utils";

/**
 * "What's stopping you from prestiging?", on the end screen: one tap answers.
 * Fires `prestige-reason-closed` when the player is done with it.
 */
@customElement("prestige-reason-card")
export class PrestigeReasonCard extends LitElement {
  // Who is asked: nothing is sent for another account.
  @property({ attribute: false }) account!: string;

  @state() private sending: PrestigeReason | null = null;
  @state() private failed: "error" | "signed_out" | null = null;
  @state() private thanked = false;

  createRenderRoot() {
    return this;
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("prestige-reason-closed"));
  }

  private async answer(reason: PrestigeReason): Promise<void> {
    if (this.sending !== null) return;
    this.sending = reason;
    this.failed = null;
    const result = await sendPrestigeReason(reason, this.account);
    this.sending = null;
    if (result === "other_account") return this.close();
    if (result !== "done") {
      this.failed = result;
      return;
    }
    markPrestigeReasonAsked(this.account);
    this.thanked = true;
  }

  private dismiss(): void {
    // Even while an answer is sending: it may fail with the card gone.
    markPrestigeReasonAsked(this.account);
    // Answered, or being answered: closing isn't "no answer".
    if (!this.thanked && this.sending === null) {
      void sendPrestigeReason("dismissed", this.account);
    }
    this.close();
  }

  render(): TemplateResult {
    return html`<section
      data-prestige-reason
      @keydown=${keepPressKeysFromGame}
      @keyup=${keepPressKeysFromGame}
      class="my-3 rounded-lg border border-white/10 bg-white/5 p-4 text-left text-white"
    >
      <div class="flex items-start justify-between gap-3">
        ${
          this.thanked
            ? html`<p role="status" class="m-0 text-sm font-medium">
                ${translateText("prestige_reason.thanks")}
              </p>`
            : html`<h2
                id="prestige-reason-title"
                class="m-0 text-base font-medium"
              >
                ${translateText("prestige_reason.title")}
              </h2>`
        }
        <button
          type="button"
          data-prestige-reason-close
          aria-label=${translateText("common.close")}
          class="-mr-2 -mt-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-xl leading-none text-white/60 transition-colors hover:bg-white/10 hover:text-white"
          @click=${() => this.dismiss()}
        >
          ×
        </button>
      </div>
      ${this.thanked ? nothing : this.renderReasons()}
    </section>`;
  }

  private renderReasons(): TemplateResult {
    return html`<div
        role="group"
        aria-labelledby="prestige-reason-title"
        class="mt-3 grid gap-2 sm:grid-cols-2"
      >
        ${PRESTIGE_REASONS.map(
          (reason) =>
            html`<button
              type="button"
              data-prestige-reason-answer=${reason}
              ?disabled=${this.sending !== null}
              class="min-h-10 rounded-md last:sm:col-span-2 border border-white/15 bg-black/20 px-3 py-2 text-left text-sm transition-colors hover:bg-white/10 disabled:cursor-default ${
                this.sending !== null && this.sending !== reason
                  ? "opacity-50"
                  : ""
              }"
              @click=${() => void this.answer(reason)}
            >
              ${translateText(`prestige_reason.${reason}`)}
            </button>`,
        )}
      </div>
      ${
        this.failed === null
          ? nothing
          : html`<p
              role="alert"
              data-prestige-reason-error
              class="m-0 mt-3 text-sm text-red-300"
            >
              ${translateText(
                this.failed === "signed_out"
                  ? "prestige_reason.signed_out"
                  : "prestige_reason.failed",
              )}
            </p>`
      }`;
  }
}
