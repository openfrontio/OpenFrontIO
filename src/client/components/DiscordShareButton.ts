import { LitElement, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { shareLobbyOnDiscord } from "../DiscordShare";
import { showToast, translateText } from "../Utils";

// GrosFront: "Send to Discord" next to the copy-link button of a lobby.
@customElement("discord-share-button")
export class DiscordShareButton extends LitElement {
  @property({ type: String, attribute: "lobby-id" }) lobbyId = "";
  @state() private sending = false;

  createRenderRoot() {
    return this;
  }

  private async send() {
    if (this.sending || !this.lobbyId) return;
    this.sending = true;
    const result = await shareLobbyOnDiscord(this.lobbyId);
    this.sending = false;
    if (result.ok) {
      showToast(translateText("host_modal.discord_sent"), "green");
      return;
    }
    const key = {
      not_configured: "host_modal.discord_not_configured",
      wait: "host_modal.discord_wait",
      closed: "host_modal.discord_failed",
      failed: "host_modal.discord_failed",
    }[result.reason];
    showToast(translateText(key), "red");
  }

  render() {
    const label = translateText("host_modal.discord_send");
    const disabled = !this.lobbyId || this.sending;
    return html`<button
      type="button"
      data-test-discord-share
      @click=${this.send}
      ?disabled=${disabled}
      title=${label}
      aria-label=${label}
      class="flex items-center gap-1.5 bg-white/5 hover:bg-white/10 rounded-lg px-2 py-1 border border-white/10 text-white/60 hover:text-white text-xs font-bold uppercase tracking-widest transition-colors ${
        disabled ? "opacity-60 cursor-not-allowed" : ""
      }"
    >
      <svg
        class="w-4 h-4"
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M2 21l21-9L2 3v7l15 2-15 2z" />
      </svg>
      ${label}
    </button>`;
  }
}
