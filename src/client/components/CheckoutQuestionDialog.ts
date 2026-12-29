import { html, LitElement } from "lit";
import { customElement } from "lit/decorators.js";
import {
  CHECKOUT_ANSWERS,
  type CheckoutAnswer,
} from "../tracking/CheckoutTracking";
import { translateText } from "../Utils";
import { trapTab } from "./ConfirmDialog";

/**
 * What a player sees after a cancelled Steam purchase, now and then in place
 * of the plain "Purchase cancelled" alert: the same line, and one optional
 * question about what stopped them. One press answers it and closes; Close,
 * the backdrop and Escape skip it.
 */
@customElement("checkout-question-dialog")
export class CheckoutQuestionDialog extends LitElement {
  onDone: (answer: CheckoutAnswer | "skipped") => void = () => {};
  // Whether the press began on the backdrop: one dragged out of the panel
  // still clicks the backdrop, and isn't a skip.
  private pressedBackdrop = false;

  createRenderRoot() {
    return this;
  }

  firstUpdated() {
    // On the dialog, not an answer: an Enter still held from the purchase
    // must not pick one.
    this.querySelector<HTMLElement>("[role=dialog]")?.focus();
  }

  private finish(answer: CheckoutAnswer | "skipped") {
    const done = this.onDone;
    this.onDone = () => {};
    this.remove();
    done(answer);
  }

  private onKeydown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      // This dialog's, not the store's underneath.
      e.preventDefault();
      e.stopPropagation();
      this.finish("skipped");
      return;
    }
    // Back from the dialog itself, where focus starts: to the last button, not
    // out to the page behind.
    if (
      e.key === "Tab" &&
      e.shiftKey &&
      (e.target as Element).getAttribute("role") === "dialog"
    ) {
      e.preventDefault();
      this.querySelector<HTMLElement>("[data-checkout-skip]")?.focus();
      return;
    }
    trapTab(e, e.currentTarget as HTMLElement);
  };

  render() {
    return html`
      <div
        class="fixed inset-0 z-[10020] flex items-center justify-center bg-black/80"
        @mousedown=${(e: Event) => {
          this.pressedBackdrop = e.target === e.currentTarget;
        }}
        @click=${(e: Event) => {
          const pressed = this.pressedBackdrop;
          this.pressedBackdrop = false;
          if (pressed && e.target === e.currentTarget) this.finish("skipped");
        }}
        @keydown=${this.onKeydown}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="checkout-question-title"
          aria-describedby="checkout-question-status"
          tabindex="-1"
          class="relative mx-4 max-h-[90vh] w-full max-w-sm overflow-y-auto rounded-2xl border border-amber-500/50 bg-surface p-6 shadow-2xl outline-none"
        >
          <p
            id="checkout-question-status"
            class="mb-4 text-sm font-medium text-amber-300"
          >
            ${translateText("store.steam_overlay_cancelled")}
          </p>
          <h2 id="checkout-question-title" class="text-lg font-bold text-white">
            ${translateText("store.checkout_question.title")}
          </h2>
          <p class="mb-3 text-sm text-white/70">
            ${translateText("store.checkout_question.optional")}
          </p>
          <div class="mb-4 flex flex-col gap-2">
            ${CHECKOUT_ANSWERS.map(
              (answer) =>
                html`<button
                  data-checkout-answer=${answer}
                  @click=${() => this.finish(answer)}
                  class="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-left text-sm font-medium text-white transition-all hover:border-white/20 hover:bg-white/10"
                >
                  ${translateText(`store.checkout_question.${answer}`)}
                </button>`,
            )}
          </div>
          <button
            data-checkout-skip
            @click=${() => this.finish("skipped")}
            class="w-full rounded-xl border-0 bg-amber-600 px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-white transition-all hover:bg-amber-700"
          >
            ${translateText("common.close")}
          </button>
        </div>
      </div>
    `;
  }
}
