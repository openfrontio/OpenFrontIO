import { html, LitElement, nothing } from "lit";
import type { PropertyValues } from "lit";
import { customElement, state } from "lit/decorators.js";
import "./components/CosmeticCard";
import "./components/CosmeticPreviewModal";
import { trapTab, type ConfirmDialog } from "./components/ConfirmDialog";
import type { ResolvedCosmetic } from "./Cosmetics";
import {
  STEAM_SKIN_DROP_KEYS,
  type SteamSkinDropAnswer,
} from "./SteamSkinDrop";
import { translateText } from "./Utils";

type View = "popup" | "prompt" | "preview";

/**
 * The one-time popup that tells a Steam owner this month's exclusive skin has
 * dropped. `show()` resolves with what the player chose; the caller does the
 * claiming, equipping and marking the notice seen.
 *
 * Like PurchaseNudgeModal there is no backdrop dismissal: closing takes an
 * explicit click. Previewing is a two-step affair so a stray click on the card
 * does not open the WebGL preview: the card (or its corner bubble) opens a
 * confirm prompt, and only its "Preview" button swaps the popup for
 * <cosmetic-preview-modal>. That modal sits at z-[100], below this popup, so
 * the popup is not rendered while it shows.
 *
 * Imported only through LazyModals so the preview chunk stays out of the
 * homepage.
 */
@customElement("steam-skin-drop-modal")
export class SteamSkinDropModal extends LitElement {
  @state() private resolved: ResolvedCosmetic | null = null;
  @state() private view: View = "popup";

  private pending: ((answer: SteamSkinDropAnswer) => void) | null = null;
  private returnFocus: HTMLElement | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.addEventListener("open-cosmetic-preview", this.onOpenPreview);
    document.addEventListener("session-cleared", this.abandon);
    document.addEventListener("session-reauth", this.abandon);
  }

  disconnectedCallback() {
    this.removeEventListener("open-cosmetic-preview", this.onOpenPreview);
    document.removeEventListener("session-cleared", this.abandon);
    document.removeEventListener("session-reauth", this.abandon);
    // Nobody can answer a removed popup, and the boot-interrupt runner holds
    // its "a dialog is open" flag until this settles.
    this.settle("abandoned");
    super.disconnectedCallback();
  }

  show(resolved: ResolvedCosmetic): Promise<SteamSkinDropAnswer> {
    // A second call replaces the first rather than leaking its promise.
    this.settle("abandoned");
    const active = document.activeElement;
    this.returnFocus =
      active instanceof HTMLElement && !this.contains(active) ? active : null;
    this.resolved = resolved;
    this.view = "popup";
    return new Promise((resolve) => {
      this.pending = resolve;
    });
  }

  // An accepted join (Main calls this), a lost session or a portal account
  // change takes the popup away unanswered: it must not sit over the lobby,
  // hold the boot dialog guard, or answer for another account.
  abandon = () => this.settle("abandoned");

  private settle(answer: SteamSkinDropAnswer) {
    const resolve = this.pending;
    this.pending = null;
    this.resolved = null;
    this.view = "popup";
    // Claim and an accepted join go somewhere else, which takes focus itself.
    if (resolve && (answer === "dismiss" || answer === "equip")) {
      if (this.returnFocus?.isConnected) this.returnFocus.focus();
    }
    resolve?.(answer);
  }

  protected updated(changed: PropertyValues) {
    if (changed.has("view") && this.view === "prompt") void this.focusPrompt();
    // Focus starts behind the overlay otherwise, so Tab then Enter would reach
    // the homepage under it. Re-run when the popup comes back from the preview.
    if (
      this.resolved !== null &&
      this.view === "popup" &&
      (changed.has("resolved") || changed.has("view"))
    ) {
      this.focusUntilItLands();
    }
  }

  private focusPrimary() {
    this.querySelector<HTMLElement>("[data-steam-skin-drop-primary]")?.focus();
  }

  // One try is not enough: the popup can open before the page's `load`, while
  // index.html still hides <body> (focus() on a hidden element does nothing),
  // and the boot path can take focus in the frame after the first paint. So
  // check again each frame until focus is inside, for longer than the 3 s
  // index.html takes at most to show the page.
  private focusUntilItLands() {
    const deadline = performance.now() + 5000;
    const check = () => {
      if (this.resolved === null || this.view !== "popup") return;
      if (this.contains(document.activeElement)) return;
      this.focusPrimary();
      if (performance.now() < deadline) requestAnimationFrame(check);
    };
    this.focusPrimary();
    requestAnimationFrame(check);
  }

  // Keeps Tab inside the panel while it is the only thing on screen.
  private onKeydown = (event: KeyboardEvent) => {
    trapTab(event, event.currentTarget as HTMLElement);
  };

  private async focusPrompt() {
    const prompt = this.querySelector<ConfirmDialog>("confirm-dialog");
    await prompt?.updateComplete;
    prompt?.focusConfirm();
  }

  private onOpenPreview = (event: Event) => {
    // Stopped so no ancestor opens its own preview over the popup.
    event.stopPropagation();
    this.view = "prompt";
  };

  private renderPopup(resolved: ResolvedCosmetic) {
    const keys = STEAM_SKIN_DROP_KEYS;
    return html`
      <div
        data-steam-skin-drop
        class="fixed inset-0 z-[10000] bg-black/60 flex items-center justify-center p-4"
      >
        <div
          class="relative max-h-full w-full max-w-[440px] overflow-y-auto rounded-2xl border border-white/10 bg-black/70 p-6 text-white shadow-2xl backdrop-blur-xl"
          role="dialog"
          aria-modal="true"
          @keydown=${this.onKeydown}
          aria-label=${translateText(keys.message)}
        >
          <button
            type="button"
            class="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-lg text-xl leading-none text-white/50 transition-all hover:bg-white/10 hover:text-white cursor-pointer"
            aria-label=${translateText(keys.close)}
            @click=${() => this.settle("dismiss")}
          >
            ×
          </button>
          <div class="mx-auto mb-4 mt-6 w-56 max-w-full">
            <cosmetic-card
              .resolved=${resolved}
              .interactive=${true}
              .showSwatches=${false}
              previewSize="detail"
              .onActivate=${() => {
                this.view = "prompt";
              }}
            ></cosmetic-card>
          </div>
          <p class="mb-5 text-center text-sm font-medium text-white/90">
            ${translateText(keys.message)}
          </p>
          <div class="flex gap-3">
            <button
              type="button"
              class="flex-1 cursor-pointer rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-white/80 transition-all hover:bg-white/10 hover:text-white"
              @click=${() => this.settle("claim")}
            >
              ${translateText(keys.claim)}
            </button>
            <button
              type="button"
              data-steam-skin-drop-primary
              class="flex-1 cursor-pointer rounded-xl border-0 bg-malibu-blue px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-white transition-all hover:brightness-110"
              @click=${() => this.settle("equip")}
            >
              ${translateText(keys.claimEquip)}
            </button>
          </div>
        </div>
      </div>
      ${
        this.view === "prompt"
          ? html`<confirm-dialog
              variant="warning"
              .trapFocus=${true}
              .message=${translateText(keys.previewPrompt)}
              .confirmText=${translateText(keys.previewConfirm)}
              .cancelText=${translateText(keys.previewBack)}
              @confirm=${() => {
                this.view = "preview";
              }}
              @cancel=${() => {
                this.view = "popup";
              }}
            ></confirm-dialog>`
          : nothing
      }
    `;
  }

  render() {
    const resolved = this.resolved;
    if (resolved === null) return nothing;
    if (this.view === "preview") {
      return html`<cosmetic-preview-modal
        .resolved=${resolved}
        @close-preview=${() => {
          this.view = "popup";
        }}
      ></cosmetic-preview-modal>`;
    }
    return this.renderPopup(resolved);
  }
}
