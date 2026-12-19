import { html, LitElement, render as litRender } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { translateText } from "../Utils";

/**
 * A reusable inline confirmation / acknowledgement dialog.
 *
 * Usage:
 * ```html
 * <confirm-dialog
 *   .message=${"Are you sure?"}
 *   variant="danger"
 *   @confirm=${() => doThing()}
 *   @cancel=${() => {}}
 * ></confirm-dialog>
 * ```
 *
 * For ban-style flows, add a textarea:
 * ```html
 * <confirm-dialog
 *   .message=${"Ban this player?"}
 *   variant="warning"
 *   textareaPlaceholder="Reason (optional)"
 *   @confirm=${(e) => ban(e.detail.text)}
 *   @cancel=${() => {}}
 * ></confirm-dialog>
 * ```
 */
/** A keydown handler body that keeps Tab inside `container`. */
export function trapTab(event: KeyboardEvent, container: HTMLElement) {
  if (event.key !== "Tab") return;
  const items = [
    ...container.querySelectorAll<HTMLElement>("button, [tabindex='0']"),
  ];
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !container.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (
    !event.shiftKey &&
    (active === last || !container.contains(active))
  ) {
    event.preventDefault();
    first.focus();
  }
}

@customElement("confirm-dialog")
export class ConfirmDialog extends LitElement {
  @property() heading = "";
  @property() message = "";
  @property() variant: "danger" | "warning" = "danger";
  @property() textareaPlaceholder = "";
  @property() confirmText = "";
  @property() cancelText = "";
  @property({ type: Boolean }) disabled = false;
  // Holds only the confirm button (Cancel stays usable), e.g. while a paid
  // confirm is still too new to trust a click on it.
  @property({ type: Boolean }) confirmDisabled = false;
  @property({ type: Boolean }) showClose = false;
  @property({ type: Boolean }) wide = false;
  @property({ type: Boolean }) trapFocus = false;
  @property() buttons: "confirmCancel" | "confirmOnly" | "none" =
    "confirmCancel";

  @state() private text = "";

  private portal: HTMLDivElement | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.portal = document.createElement("div");
    document.body.appendChild(this.portal);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.portal) {
      litRender(html``, this.portal);
      this.portal.remove();
      this.portal = null;
    }
  }

  // The buttons are portaled to <body>, so a host can't reach them itself.
  focusConfirm() {
    this.portal?.querySelector<HTMLElement>("[data-confirm-button]")?.focus();
  }

  render() {
    if (this.portal) {
      litRender(this.renderOverlay(), this.portal);
    }
    return html``;
  }

  private renderOverlay() {
    const isDanger = this.variant === "danger";
    const borderColor = isDanger ? "border-red-500/50" : "border-amber-500/50";
    const cardBg = "bg-surface";
    const textColor = isDanger ? "text-red-300" : "text-amber-300";
    const btnClass = isDanger
      ? "bg-red-600 text-white hover:bg-red-700"
      : "bg-amber-600 text-white hover:bg-amber-700";

    return html`
      <div
        class="fixed inset-0 z-[10020] flex items-center justify-center bg-black/80"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.handleCancel();
        }}
        @keydown=${(e: KeyboardEvent) => {
          if (this.trapFocus) trapTab(e, e.currentTarget as HTMLElement);
        }}
      >
        <div
          class="relative mx-4 w-full ${
            this.wide ? "max-w-md" : "max-w-sm"
          } p-6 rounded-2xl border ${borderColor} ${cardBg} shadow-2xl"
        >
          ${
            this.showClose
              ? html`<button
                  @click=${() => this.handleCancel()}
                  class="absolute top-3 right-3 flex h-8 w-8 items-center justify-center rounded-lg text-xl leading-none text-white/50 hover:bg-white/10 hover:text-white transition-all"
                >
                  ×
                </button>`
              : ""
          }
          ${
            this.heading
              ? html`<h2 class="text-lg font-bold text-white mb-2 pr-8">
                  ${this.heading}
                </h2>`
              : ""
          }
          <!-- A property binding, so the template's own line breaks around
               it never reach pre-line. -->
          <p
            class="text-sm font-medium ${textColor} mb-5 whitespace-pre-line"
            .textContent=${this.message}
          ></p>
          ${
            this.textareaPlaceholder
              ? html`<textarea
                  .value=${this.text}
                  @input=${(e: Event) =>
                    (this.text = (e.target as HTMLTextAreaElement).value)}
                  maxlength="200"
                  rows="2"
                  placeholder="${this.textareaPlaceholder}"
                  class="w-full px-3 py-2 mb-4 bg-white/5 border border-white/10 rounded-lg text-white placeholder-white/30 focus:outline-none focus:ring-2 focus:ring-amber-500/50 text-sm resize-none"
                ></textarea>`
              : ""
          }
          ${
            this.buttons === "none"
              ? ""
              : html`<div class="flex gap-3">
                  ${
                    this.buttons === "confirmCancel"
                      ? html`<button
                          @click=${() => this.handleCancel()}
                          ?disabled=${this.disabled}
                          class="flex-1 px-4 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl bg-white/5 text-white/60 border border-white/10 hover:bg-white/10 hover:text-white/80 transition-all disabled:opacity-50 disabled:pointer-events-none"
                        >
                          ${this.cancelText || translateText("common.cancel")}
                        </button>`
                      : ""
                  }
                  <button
                    data-confirm-button
                    @click=${() => this.handleConfirm()}
                    ?disabled=${this.disabled || this.confirmDisabled}
                    class="flex-1 px-4 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl ${btnClass} transition-all disabled:opacity-50 disabled:pointer-events-none border-0"
                  >
                    ${this.confirmText || translateText("common.confirm")}
                  </button>
                </div>`
          }
        </div>
      </div>
    `;
  }

  private handleConfirm() {
    this.dispatchEvent(
      new CustomEvent("confirm", { detail: { text: this.text } }),
    );
    this.text = "";
  }

  private handleCancel() {
    this.dispatchEvent(new CustomEvent("cancel"));
    this.text = "";
  }
}
