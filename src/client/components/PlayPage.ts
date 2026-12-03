import { LitElement, html } from "lit";
import { customElement } from "lit/decorators.js";
import "./CosmeticBackground";

// GrosFront: a private server's home page — the username and the game
// buttons, nothing else. The news box, the Jingle Jam banner, Streaming Now,
// the Steam wishlist and the mobile top bar are gone.
@customElement("play-page")
export class PlayPage extends LitElement {
  createRenderRoot() {
    return this;
  }

  render() {
    return html`
      <div
        id="page-play"
        class="flex flex-col gap-4 w-full px-0 lg:px-4 min-h-0 pt-[calc(env(safe-area-inset-top)+1rem)]"
      >
        <token-login class="absolute"></token-login>
        <rewards-modal class="absolute"></rewards-modal>

        <!-- Username over the currently selected cosmetic background. -->
        <div
          class="relative mx-auto w-full max-w-3xl bg-surface border-y border-white/10 overflow-visible flex items-center sm:min-h-[60px] sm:border-y-0 sm:rounded-xl"
        >
          <cosmetic-background
            class="absolute inset-0 z-0 overflow-hidden sm:rounded-xl pointer-events-none"
          ></cosmetic-background>
          <div
            class="relative z-10 flex h-full w-full min-w-0 items-center bg-surface/80 p-1 sm:rounded-xl"
          >
            <username-input
              class="flex-1 min-w-0 h-10 sm:h-[50px]"
            ></username-input>
          </div>
        </div>

        <game-mode-selector></game-mode-selector>
      </div>
    `;
  }
}
