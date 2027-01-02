import { html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { translateCosmetic } from "../Cosmetics";
import { translateText } from "../Utils";
import { cosmeticAiLabelKey } from "./CosmeticPresentation";

const rarityColors: Record<string, string> = {
  common: "text-white/60",
  uncommon: "text-green-400",
  rare: "text-blue-400",
  epic: "text-purple-300",
  legendary: "text-orange-400",
};

@customElement("cosmetic-info")
export class CosmeticInfo extends LitElement {
  @property({ type: String }) artist?: string;
  // The artist's own declaration, from the catalogue. Undefined where nobody was asked — which is
  // every cosmetic added before the question existed — and that reads as "unknown" beside an
  // artist credit (see cosmeticAiLabelKey).
  @property({ type: Boolean }) aiDisclosed?: boolean;
  @property({ type: String }) rarity?: string;
  @property({ type: String }) colorPalette?: string;
  @property({ type: Boolean }) showAdFree = false;
  @property({ type: Number }) usdValue?: number;
  @property({ type: Array }) perks: Array<{ label: string; info: string }> = [];
  /** Display names of a pack's contents, listed under "Includes:". */
  @property({ type: Array }) items: string[] = [];
  @state() private open = false;
  @state() private dismissed = false;
  @state() private focused = false;
  @state() private finePointer = false;
  private pointerQuery: MediaQueryList | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener("click", this.onDocClick, true);
    try {
      this.pointerQuery =
        typeof window !== "undefined"
          ? (window.matchMedia?.("(pointer: fine)") ?? null)
          : null;
      this.finePointer = Boolean(this.pointerQuery?.matches);
      this.pointerQuery?.addEventListener?.("change", this.onPointerChange);
    } catch {
      this.pointerQuery = null;
      this.finePointer = false;
    }
  }

  disconnectedCallback() {
    document.removeEventListener("click", this.onDocClick, true);
    this.pointerQuery?.removeEventListener?.("change", this.onPointerChange);
    this.pointerQuery = null;
    super.disconnectedCallback();
  }

  private onPointerChange = (event: MediaQueryListEvent) => {
    this.finePointer = event.matches;
  };

  private onDocClick = (event: Event) => {
    if (this.open && !this.contains(event.target as Node | null)) {
      this.open = false;
    }
  };

  render() {
    if (
      !this.artist &&
      !this.rarity &&
      !this.colorPalette &&
      !this.showAdFree &&
      this.usdValue === undefined &&
      this.perks.length === 0 &&
      this.items.length === 0
    ) {
      return nothing;
    }

    const aiLabelKey = cosmeticAiLabelKey(this.aiDisclosed, this.artist);
    const rarityColor = rarityColors[this.rarity ?? ""] ?? "text-white/70";
    // The strip spans the card so the bubble (left-aligned under the "?")
    // can be capped at the card's width and wrap. Sized to its longest line,
    // it used to run past the modal's edge and get clipped. Only the button
    // takes pointer events. The "?" sits top-left: a sale's band takes the
    // artwork's top-right corner (CosmeticCard renderSaleRibbon).
    return html`<div
      data-cosmetic-info
      class="group/cosmetic-info pointer-events-none absolute inset-x-2 top-2 z-10 flex justify-start"
      @click=${(event: Event) => event.stopPropagation()}
      @pointerleave=${() => {
        if (!this.focused) {
          this.dismissed = false;
        }
      }}
      @focusin=${(event: FocusEvent) => {
        this.focused = true;
        if (!this.contains(event.relatedTarget as Node | null)) {
          this.dismissed = false;
        }
      }}
      @focusout=${(event: FocusEvent) => {
        if (!this.contains(event.relatedTarget as Node | null)) {
          this.open = false;
          this.dismissed = false;
          this.focused = false;
        }
      }}
    >
      <button
        type="button"
        aria-label="Show cosmetic details"
        aria-expanded=${
          this.open || (this.focused && !this.dismissed && this.finePointer)
            ? "true"
            : "false"
        }
        @click=${(event: Event) => {
          event.stopPropagation();
          const shownByFocus =
            this.focused && !this.dismissed && this.finePointer;
          const isKeyboard = event instanceof MouseEvent && event.detail === 0;
          if (this.open || (isKeyboard && shownByFocus)) {
            this.open = false;
            this.dismissed = true;
          } else {
            this.open = true;
            this.dismissed = false;
          }
        }}
        class="pointer-events-auto flex h-7 w-7 cursor-help items-center justify-center rounded-full bg-black/55 text-xs font-black text-white/80 ring-1 ring-white/20 transition-colors hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
      >
        ?
      </button>
      <div
        role="tooltip"
        @click=${(event: Event) => {
          event.stopPropagation();
          this.open = false;
          this.dismissed = true;
        }}
        class="${
          this.open
            ? "pointer-events-auto flex"
            : this.dismissed
              ? "pointer-events-none hidden"
              : "pointer-events-none hidden pointer-fine:group-hover/cosmetic-info:flex pointer-fine:group-focus-within/cosmetic-info:flex pointer-fine:group-focus-within/cosmetic-info:pointer-events-auto"
        } absolute left-0 top-9 w-max max-w-full flex-col gap-0.5 whitespace-normal rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-left text-xs text-white shadow-xl"
      >
        ${
          this.rarity
            ? html`<div
                class="font-bold uppercase tracking-wider ${rarityColor}"
              >
                ${translateText(`cosmetics.${this.rarity}`)}
              </div>`
            : nothing
        }
        ${
          this.showAdFree
            ? html`<div class="font-bold text-green-400">
                ${translateText("cosmetics.adfree")}
              </div>`
            : nothing
        }
        ${
          this.usdValue !== undefined
            ? html`<div>
                ${translateText("cosmetics.usd_value", {
                  usd: `$${this.usdValue.toFixed(2)}`,
                })}
              </div>`
            : nothing
        }
        ${this.perks.map(
          (perk) =>
            html`<div class="max-w-56">
              <span class="font-bold text-purple-300">${perk.label}:</span>
              <span class="text-white/80">${perk.info}</span>
            </div>`,
        )}
        ${
          this.items.length > 0
            ? html`<div data-cosmetic-info-items class="max-w-56">
                <span class="font-bold text-purple-300"
                  >${translateText("cosmetics.pack_includes")}</span
                >
                <span class="text-white/80">${this.items.join(", ")}</span>
              </div>`
            : nothing
        }
        ${
          this.colorPalette
            ? html`<div>
                ${translateText("cosmetics.color_label")}
                ${translateCosmetic(
                  "territory_patterns.color_palette",
                  this.colorPalette,
                )}
              </div>`
            : nothing
        }
        ${
          this.artist
            ? html`<div>
                ${translateText("cosmetics.artist_label")} ${this.artist}
              </div>`
            : nothing
        }
        ${
          aiLabelKey
            ? html`<div class="text-white/70">
                ${translateText(aiLabelKey)}
              </div>`
            : nothing
        }
      </div>
    </div>`;
  }
}
