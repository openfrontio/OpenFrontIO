import { html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  crowdControl,
  CrowdControlState,
} from "../crowdcontrol/CrowdControlService";
import { translateText } from "../Utils";

@customElement("crowd-control-settings")
export class CrowdControlSettings extends LitElement {
  @state() private ccState: CrowdControlState = crowdControl().state();
  private unsubscribe: (() => void) | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.ccState = crowdControl().state();
    this.unsubscribe = crowdControl().onChange((s) => (this.ccState = s));
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private renderStatus() {
    const s = this.ccState;
    switch (s.kind) {
      case "unavailable":
        return html`<p class="text-white/60 text-sm">
          ${translateText("crowd_control.unavailable")}
        </p>`;
      case "disconnected":
        return html`
          ${
            s.error === undefined
              ? nothing
              : html`<p class="text-red-400 text-sm">
                  ${translateText("crowd_control.error")}
                </p>`
          }
          <button
            class="self-start px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-bold"
            @click=${() => crowdControl().connect()}
          >
            ${translateText("crowd_control.connect")}
          </button>
        `;
      case "connecting":
        return html`<p class="text-white/60 text-sm">
          ${translateText("crowd_control.connecting")}
        </p>`;
      case "awaiting_auth":
        return html`
          <p class="text-white/80 text-sm">
            ${translateText("crowd_control.sign_in_prompt")}
          </p>
          <a
            class="self-start px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-bold"
            href=${s.url}
            target="_blank"
            rel="noopener noreferrer"
            >${translateText("crowd_control.sign_in", { code: s.code })}</a
          >
          ${this.renderDisconnect()}
        `;
      case "connected":
        return html`
          <p class="text-green-400 text-sm">
            ${translateText("crowd_control.connected", { name: s.name })}
          </p>
          ${this.renderDisconnect()}
        `;
    }
  }

  private renderDisconnect() {
    return html`<button
      class="self-start px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white"
      @click=${() => crowdControl().disconnect()}
    >
      ${translateText("crowd_control.disconnect")}
    </button>`;
  }

  render() {
    return html`
      <div
        class="flex flex-col gap-3 w-full p-4 bg-white/5 border border-white/10 rounded-xl"
      >
        <div class="text-white font-bold text-base">
          ${translateText("crowd_control.title")}
        </div>
        <p class="text-white/50 text-sm leading-snug">
          ${translateText("crowd_control.description")}
        </p>
        ${this.renderStatus()}
      </div>
    `;
  }
}
