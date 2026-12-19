import type { ColorPalette, Pattern } from "@openfront/shared/CosmeticSchemas";
import { html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { invalidateUserMe } from "../Api";
import {
  type LoadedColourSetOffers,
  loadColourSetOffers,
  openColourSetOffer,
} from "../ColourSetOffer";
import { on, whileConnected } from "../Lifecycle";
import { translateText } from "../Utils";

const HOUR = 3_600_000;

/**
 * "Complete the set · 18h left" on a pattern's Store card and Inventory tile
 * while the player's colour-set offer for it is open; nothing otherwise.
 * Clicking it reopens the offer's prompt.
 */
@customElement("colour-set-offer-badge")
export class ColourSetOfferBadge extends LitElement {
  @property({ attribute: false }) pattern!: Pattern;
  @property({ attribute: false }) palettes: Record<string, ColorPalette> = {};

  @state() private loaded: LoadedColourSetOffers | null = null;
  // Re-renders when the hours left next change, or the offer ends.
  private tick: ReturnType<typeof setTimeout> | null = null;
  // Bumped by each reload: only the latest one's answer is kept, so a slow
  // read for an earlier session can't overwrite the current one's.
  private generation = 0;

  createRenderRoot() {
    return this;
  }

  constructor() {
    super();
    whileConnected(this, () => on(document, "userMeResponse", this.reload));
  }

  connectedCallback() {
    super.connectedCallback();
    this.reload();
    // Attached again with the same offers: the hours left, and whether the
    // offer has ended, are worked out afresh.
    this.requestUpdate();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.clearTick();
  }

  // On connect, and on every sign-in, sign-out or account switch: the
  // offers are the session's.
  private reload = () => {
    const generation = ++this.generation;
    void loadColourSetOffers().then((loaded) => {
      if (generation === this.generation) this.loaded = loaded;
    });
  };

  private clearTick() {
    if (this.tick !== null) clearTimeout(this.tick);
    this.tick = null;
  }

  private offer() {
    if (!this.pattern || this.loaded === null) return null;
    return openColourSetOffer(
      this.loaded.offers,
      this.pattern.name,
      this.loaded.flares,
    );
  }

  private async open(event: Event) {
    // The badge sits on a clickable card or tile.
    event.stopPropagation();
    const offer = this.offer();
    const boughtAs = this.loaded?.publicId ?? null;
    if (offer === null || boughtAs === null) {
      // Ended since the last render: hide the badge.
      this.requestUpdate();
      return;
    }
    const { showColourSetOffer } = await import("./ColourSetOfferDialog");
    const outcome = await showColourSetOffer(
      offer,
      this.pattern,
      this.palettes,
      boughtAs,
    );
    if (outcome === "bought") {
      invalidateUserMe();
      window.location.reload();
    }
  }

  // Render again when the hours left next drop (each time the time left
  // crosses a whole hour; under an hour, that's the end), so a badge left on
  // screen counts down and goes once the offer ends.
  updated() {
    this.clearTick();
    // An answer that lands after the badge was removed still renders it:
    // no timer for a badge that is off the page.
    if (!this.isConnected) return;
    const offer = this.offer();
    if (offer === null) return;
    const left = offer.expiresAt - Date.now();
    this.tick = setTimeout(() => this.requestUpdate(), left % HOUR || HOUR);
  }

  render() {
    const offer = this.offer();
    if (offer === null) return nothing;
    const hours = Math.max(1, Math.ceil((offer.expiresAt - Date.now()) / HOUR));
    return html`<button
      type="button"
      data-colour-set-badge
      class="mt-2 flex min-h-9 w-full items-center justify-center rounded-lg border border-amber-400/60 bg-amber-400/15 px-2 py-1 text-center text-xs font-bold text-amber-200 hover:bg-amber-400/25"
      @click=${(e: Event) => void this.open(e)}
    >
      ${translateText("store.colour_set.badge", { hours })}
    </button>`;
  }
}
