import { LitElement, html } from "lit";
import { customElement } from "lit/decorators.js";
import { PATCHNOTES_VERSION, patchNotesUrl } from "../PatchNotes";
import { translateText } from "../Utils";

// GrosFront: a private server's home page -- the username and the game
// buttons, nothing else, in the field-map look defined under .gf-home in
// styles.css. The news box, the Jingle Jam banner, Streaming Now, the Steam
// wishlist and the mobile top bar are gone.
@customElement("play-page")
export class PlayPage extends LitElement {
  createRenderRoot() {
    return this;
  }

  render() {
    return html`
      <div
        id="page-play"
        class="gf-home flex flex-col items-center justify-center w-full min-h-dvh px-4 py-10 gap-7"
      >
        <token-login class="absolute"></token-login>
        <rewards-modal class="absolute"></rewards-modal>

        <header class="flex flex-col items-center gap-3 w-full max-w-xl">
          <h1
            class="gf-title text-3xl sm:text-5xl font-bold text-center ms-[0.42em]"
          >
            GrosFront
          </h1>
          <div
            class="w-full max-w-xs h-[3px] bg-[var(--gf-khaki)] opacity-70"
          ></div>
        </header>

        <!-- Username, framed like a field on a map sheet. -->
        <section class="w-full max-w-xl flex flex-col gap-2">
          <span class="gf-label text-[0.65rem] sm:text-xs"
            >${translateText("main.callsign")}</span
          >
          <div class="gf-frame flex items-center h-14 px-1">
            <username-input class="flex-1 min-w-0 h-11"></username-input>
          </div>
        </section>

        <game-mode-selector class="w-full"></game-mode-selector>

        <!-- The version opens the patch notes. -->
        <a
          id="patchnotes-link"
          href=${patchNotesUrl()}
          title=${translateText("main.patch_notes")}
          class="gf-label text-[0.65rem] sm:text-xs hover:text-white transition-colors"
          >v${PATCHNOTES_VERSION} · ${translateText("main.patch_notes")}</a
        >
      </div>
    `;
  }
}
