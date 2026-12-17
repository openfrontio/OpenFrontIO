import type {
  PendingWarning,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import { html, LitElement } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { acknowledgeWarning } from "../Api";
import { translateText } from "../Utils";
import "./baseComponents/Modal";
import type { OModal } from "./baseComponents/Modal";

/**
 * Shows a player the warnings staff sent them, one at a time, oldest first.
 * It has no way out but acknowledging: the game server refuses every join
 * until then, and this covers single player too.
 */
@customElement("warning-modal")
export class WarningModal extends LitElement {
  @state() private warnings: PendingWarning[] = [];
  @state() private sending = false;
  @state() private failed = false;
  @query("o-modal") private modalEl?: OModal;

  // Other pages broadcast a cached response again, which still lists a
  // warning acknowledged since.
  private readonly acknowledged = new Set<string>();

  private onUserMeResponse = (event: Event) => {
    const detail = (event as CustomEvent<UserMeResponse | false>).detail;
    // A banned player can't play either way, and <banned-modal> says why.
    const pending =
      detail === false || detail.ban ? [] : (detail.pendingWarnings ?? []);
    this.warnings = pending.filter((w) => !this.acknowledged.has(w.id));
  };

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener("userMeResponse", this.onUserMeResponse);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("userMeResponse", this.onUserMeResponse);
  }

  updated() {
    // The guard keeps this working where <o-modal> isn't registered (tests).
    if (
      this.warnings.length > 0 &&
      this.modalEl?.isModalOpen === false &&
      typeof this.modalEl.open === "function"
    ) {
      this.modalEl.open();
    }
  }

  private async acknowledge(warning: PendingWarning) {
    if (this.sending) return;
    this.sending = true;
    this.failed = false;
    const ok = await acknowledgeWarning(warning.id);
    this.sending = false;
    if (!ok) {
      this.failed = true;
      return;
    }
    this.acknowledged.add(warning.id);
    // Removing the last one unmounts <o-modal>, which closes it.
    this.warnings = this.warnings.filter((w) => w.id !== warning.id);
  }

  // As <banned-modal>: a category this client can't name gets the generic one.
  private categoryLabel(category: string): string {
    const key = `ban_notice.category.${category}`;
    const label = translateText(key);
    return label === key ? translateText("ban_notice.category.other") : label;
  }

  render() {
    const warning = this.warnings[0];
    if (!warning) return html``;
    return html`
      <o-modal
        hideHeader
        hideCloseButton
        persistent
        fitContent
        maxWidth="28rem"
      >
        <div
          class="flex flex-col gap-5 p-6"
          role="alertdialog"
          aria-labelledby="warning-modal-title"
        >
          <div class="flex items-center gap-4">
            <div
              class="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-amber-500/30 bg-amber-500/15 text-amber-400"
            >
              <svg
                class="h-6 w-6"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M12 3.5 2.5 20h19L12 3.5z" />
                <path d="M12 10v4.5M12 17.3v.1" />
              </svg>
            </div>
            <div class="min-w-0">
              <h2
                id="warning-modal-title"
                class="text-xl font-bold leading-tight text-white"
              >
                ${translateText("warning_notice.title")}
              </h2>
              <p class="mt-1 text-sm font-medium text-amber-300">
                ${this.categoryLabel(warning.category)}
              </p>
            </div>
          </div>
          ${
            warning.scenarioName
              ? html`<p class="text-sm text-white wrap-anywhere">
                  ${translateText("warning_notice.map_removed", {
                    name: warning.scenarioName,
                  })}
                </p>`
              : null
          }
          ${
            warning.message
              ? html`<div
                  class="rounded-xl border border-white/10 bg-white/5 px-4 py-3"
                >
                  <p
                    class="text-xs font-bold uppercase tracking-wider text-white/50"
                  >
                    ${translateText("warning_notice.message_label")}
                  </p>
                  <p
                    class="mt-1 whitespace-pre-wrap text-sm text-white wrap-anywhere"
                    .textContent=${warning.message}
                  ></p>
                </div>`
              : null
          }
          <p class="text-sm text-white/70">
            ${translateText("warning_notice.consequence")}
          </p>
          ${
            this.failed
              ? html`<p class="text-sm text-red-300" role="alert">
                  ${translateText("warning_notice.failed")}
                </p>`
              : null
          }
          <button
            type="button"
            class="rounded-xl bg-malibu-blue px-6 py-2.5 text-sm font-bold uppercase tracking-wider text-white transition-all hover:bg-aquarius active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            ?disabled=${this.sending}
            @click=${() => void this.acknowledge(warning)}
          >
            ${translateText("warning_notice.acknowledge")}
          </button>
        </div>
      </o-modal>
    `;
  }
}
