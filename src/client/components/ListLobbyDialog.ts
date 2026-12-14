import { Duos, Quads, Trios } from "@openfront/engine-api/game/GameTypes";
import { TeamCountConfig } from "@openfront/engine-api/Schemas";
import {
  HOSTED_LOBBY_AUTO_START_MS,
  MAX_HOSTED_LOBBY_PLAYERS,
  MIN_HOSTED_LOBBY_AUTO_START_MS,
  MIN_HOSTED_LOBBY_PLAYERS,
} from "@openfront/shared/WireSchemas";
import { html, LitElement, render as litRender, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { translateText } from "../Utils";
import "./FluentSlider";

export interface ListLobbyOptions {
  autoStartMs: number;
  // Unset for a scenario lobby: the server seats exactly its nations.
  maxPlayers?: number;
}

const MIN_START_MINUTES = MIN_HOSTED_LOBBY_AUTO_START_MS / 60_000;
const MAX_START_MINUTES = HOSTED_LOBBY_AUTO_START_MS / 60_000;

/**
 * Shown when the host makes a lobby public: picks how long until it starts
 * and the player cap that starts it early. Fires `confirm` with
 * ListLobbyOptions, or `cancel`. Portalled to <body> like confirm-dialog so
 * it isn't clipped by the host modal.
 */
@customElement("list-lobby-dialog")
export class ListLobbyDialog extends LitElement {
  // Players already seated; the cap must leave room for at least one more.
  @property({ type: Number }) currentPlayers = 1;
  // The player limit the host already set, if any: the cap starts there
  // instead of at the maximum, so listing doesn't quietly raise it.
  @property({ attribute: false }) suggestedMaxPlayers: number | undefined;
  // In team modes with preset sizes (Duos/Trios/Quads), the cap must round up
  // to a full team multiple so the server's team alignment won't drop it back
  // down to or below currentPlayers.
  @property({ attribute: false }) playerTeams: TeamCountConfig | undefined;
  // A scenario lobby seats exactly its nations, so the cap is shown, not
  // picked.
  @property({ attribute: false }) scenarioPlayers: number | undefined;

  @state() private startMinutes = MAX_START_MINUTES;
  @state() private maxPlayers = MAX_HOSTED_LOBBY_PLAYERS;

  private portal: HTMLDivElement | null = null;

  protected willUpdate(changed: PropertyValues<this>) {
    if (
      changed.has("suggestedMaxPlayers") &&
      this.suggestedMaxPlayers !== undefined
    ) {
      this.maxPlayers = Math.min(
        MAX_HOSTED_LOBBY_PLAYERS,
        this.suggestedMaxPlayers,
      );
    }
  }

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

  render() {
    if (this.portal) {
      litRender(this.renderOverlay(), this.portal);
    }
    return html``;
  }

  private minPlayers(): number {
    const size =
      this.playerTeams === Duos
        ? 2
        : this.playerTeams === Trios
          ? 3
          : this.playerTeams === Quads
            ? 4
            : 1;
    const baseMin = Math.max(MIN_HOSTED_LOBBY_PLAYERS, this.currentPlayers + 1);
    const min = size > 1 ? Math.ceil(baseMin / size) * size : baseMin;
    return Math.min(MAX_HOSTED_LOBBY_PLAYERS, min);
  }

  private renderOverlay() {
    const minPlayers = this.minPlayers();
    const maxPlayers = Math.max(this.maxPlayers, minPlayers);
    return html`
      <div
        class="fixed inset-0 z-[10020] flex items-center justify-center bg-black/80"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.handleCancel();
        }}
      >
        <div
          class="relative mx-4 w-full max-w-md p-6 rounded-2xl border border-malibu-blue/50 bg-surface shadow-2xl"
        >
          <h2 class="text-lg font-bold text-white mb-2">
            ${translateText("host_modal.list_lobby_title")}
          </h2>
          <p class="text-sm font-medium text-white/70 mb-5">
            ${translateText("host_modal.list_lobby_body")}
          </p>
          <div class="flex flex-col gap-5 mb-6">
            <fluent-slider
              .min=${MIN_START_MINUTES}
              .max=${MAX_START_MINUTES}
              .step=${1}
              .value=${this.startMinutes}
              labelKey="host_modal.list_lobby_start_minutes"
              @value-changed=${(e: CustomEvent<{ value: number }>) =>
                (this.startMinutes = e.detail.value)}
            ></fluent-slider>
            ${
              this.scenarioPlayers !== undefined
                ? html`<p class="text-sm font-medium text-white/70">
                    ${translateText("host_modal.list_lobby_scenario_players", {
                      count: this.scenarioPlayers,
                    })}
                  </p>`
                : html`<fluent-slider
                    .min=${minPlayers}
                    .max=${MAX_HOSTED_LOBBY_PLAYERS}
                    .step=${1}
                    .value=${maxPlayers}
                    labelKey="host_modal.list_lobby_max_players"
                    @value-changed=${(e: CustomEvent<{ value: number }>) =>
                      (this.maxPlayers = e.detail.value)}
                  ></fluent-slider>`
            }
          </div>
          <div class="flex gap-3">
            <button
              @click=${() => this.handleCancel()}
              class="flex-1 px-4 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl bg-white/5 text-white/60 border border-white/10 hover:bg-white/10 hover:text-white/80 transition-all"
            >
              ${translateText("common.cancel")}
            </button>
            <button
              @click=${() =>
                this.handleConfirm(
                  this.scenarioPlayers !== undefined ? undefined : maxPlayers,
                )}
              class="flex-1 px-4 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl bg-malibu-blue text-white hover:brightness-110 transition-all border-0"
            >
              ${translateText("host_modal.list_lobby_confirm")}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private handleConfirm(maxPlayers: number | undefined) {
    this.dispatchEvent(
      new CustomEvent<ListLobbyOptions>("confirm", {
        detail: {
          autoStartMs: this.startMinutes * 60_000,
          maxPlayers,
        },
      }),
    );
  }

  private handleCancel() {
    this.dispatchEvent(new CustomEvent("cancel"));
  }
}
