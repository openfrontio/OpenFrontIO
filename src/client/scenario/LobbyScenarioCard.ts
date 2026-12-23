import { html, LitElement, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { translateText } from "../Utils";
import {
  loadLobbyMap,
  loadLobbyScenario,
  lobbyScenarioErrorKey,
  type LobbyScenarioRef,
} from "./LobbyScenario";
import { SCENARIO_NAME_STALE_MS, scenarioThumbnailUrl } from "./ScenarioName";
import { playableNations } from "./ScenarioPicker";
import { getPublishedScenario } from "./ScenariosApi";
import "./MakeYourOwnCta";

type Status = "loading" | "ready" | { nations: number } | { errorKey: string };

/**
 * The scenario a lobby starts from, or the custom map it plays on, for
 * everyone in it: its name and thumbnail, and a scenario's nation count once
 * this client has downloaded and checked the bundle (loadLobbyScenario,
 * loadLobbyMap), or why it couldn't.
 */
@customElement("lobby-scenario-card")
export class LobbyScenarioCard extends LitElement {
  @property({ attribute: false }) scenario: LobbyScenarioRef | null = null;
  /** `scenario` names a custom map (gameConfig.customMap), not a scenario. */
  @property({ type: Boolean }) map = false;
  /** The host's: shows a button that takes the scenario off the lobby. */
  @property({ attribute: false }) onClear?: () => void;

  @state() private name: string | null = null;
  // The name couldn't be fetched: the card goes on without one.
  @state() private nameFailed = false;
  // The author, from the same response as the name; null for none.
  @state() private author: string | null = null;
  @state() private status: Status = "loading";
  @state() private brokenThumb = false;
  // The scenario shown, as id:version:hash, so a name for one replaced
  // since is dropped.
  private shown: string | null = null;
  // Counts loads, so a slower earlier load of the same scenario (picked,
  // replaced, picked again) can't overwrite a later one's result.
  private loads = 0;
  // The same for the name and author, asked again every while: an answer
  // older than the last one asked for is dropped.
  private details = 0;
  // Name and author requests not answered yet: no re-ask while one is.
  private detailsPending = 0;
  private detailTimer: ReturnType<typeof setInterval> | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    // Asked for again as the shared names are (ScenarioName), so a scenario
    // taken down while its lobby is open stops being named and credited.
    if (this.detailTimer !== null) clearInterval(this.detailTimer);
    this.detailTimer = setInterval(() => {
      const scenario = this.scenario;
      if (scenario !== null && this.shown !== null && this.detailsPending === 0)
        this.loadDetail(scenario.id, this.shown, true);
    }, SCENARIO_NAME_STALE_MS);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.detailTimer !== null) clearInterval(this.detailTimer);
    this.detailTimer = null;
  }

  willUpdate(changed: PropertyValues<this>) {
    if (!changed.has("scenario") && !changed.has("map")) return;
    const scenario = this.scenario;
    const key =
      scenario === null
        ? null
        : `${this.map}:${scenario.id}:${scenario.version}:${scenario.hash}`;
    if (key === this.shown) return;
    this.shown = key;
    this.name = null;
    this.nameFailed = false;
    this.author = null;
    this.brokenThumb = false;
    if (scenario === null || key === null) return;
    void this.load(scenario, false);
    this.loadDetail(scenario.id, key, false);
  }

  // The name and author. Asked again (`again`), only an answer changes them:
  // a scenario no longer there loses both, a failed request keeps them.
  private loadDetail(id: string, key: string, again: boolean) {
    const asked = ++this.details;
    this.detailsPending++;
    void getPublishedScenario(id).then((detail) => {
      this.detailsPending--;
      if (this.shown !== key || asked !== this.details) return;
      if (typeof detail !== "string") {
        this.name = detail.name;
        this.author = detail.author ?? null;
        this.nameFailed = false;
      } else if (!again || detail === "not_found") {
        this.name = null;
        this.author = null;
        this.nameFailed = true;
      }
    });
  }

  private async load(scenario: LobbyScenarioRef, retry: boolean) {
    const load = ++this.loads;
    this.status = "loading";
    try {
      if (this.map) {
        await loadLobbyMap(scenario, retry);
        if (load !== this.loads) return;
        this.status = "ready";
        return;
      }
      const { bundle } = await loadLobbyScenario(scenario, retry);
      if (load !== this.loads) return;
      this.status = { nations: playableNations(bundle.header).length };
    } catch (e) {
      if (load !== this.loads) return;
      console.warn("lobby scenario failed to load", e);
      this.status = { errorKey: lobbyScenarioErrorKey(e) };
    }
  }

  private renderStatus() {
    const status = this.status;
    if (status === "loading") {
      return html`<div
        class="flex items-center gap-2 text-sm text-white/50"
        data-scenario-loading
      >
        <div
          class="size-4 shrink-0 rounded-full border-2 border-white/20 border-t-white animate-spin"
        ></div>
        ${translateText(
          this.map ? "custom_maps.downloading" : "scenario_picker.downloading",
        )}
      </div>`;
    }
    if (status === "ready") return nothing;
    if ("nations" in status) {
      return html`<div class="text-sm text-white/70" data-scenario-nations>
        ${translateText("scenario_picker.playable_nations", {
          count: status.nations,
        })}
      </div>`;
    }
    const scenario = this.scenario;
    return html`<div class="flex items-center gap-3">
      <div class="text-sm text-red-400" data-scenario-error>
        ${translateText(status.errorKey)}
      </div>
      ${
        scenario === null
          ? nothing
          : html`<button
              type="button"
              class="px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider transition-colors bg-white/5 hover:bg-white/10 text-white/80 border border-white/10"
              data-scenario-retry
              @click=${() => void this.load(scenario, true)}
            >
              ${translateText("scenario_picker.retry")}
            </button>`
      }
    </div>`;
  }

  render() {
    const scenario = this.scenario;
    if (scenario === null) return nothing;
    return html`<div
      class="flex items-start gap-4 rounded-xl border border-blue-500/30 bg-blue-500/10 p-4"
      data-lobby-scenario
    >
      ${
        this.brokenThumb
          ? nothing
          : html`<img
              class="w-32 h-24 shrink-0 rounded-md object-cover bg-black/30 border border-white/10"
              src=${scenarioThumbnailUrl(scenario.id, scenario.version)}
              alt=""
              @error=${() => (this.brokenThumb = true)}
            />`
      }
      <div class="flex-1 min-w-0 flex flex-col gap-1">
        <div
          class="text-[11px] font-bold uppercase tracking-wider text-blue-300/80"
        >
          ${translateText(
            this.map
              ? "custom_maps.lobby_label"
              : "scenario_picker.lobby_label",
          )}
        </div>
        ${
          this.nameFailed
            ? nothing
            : this.name === null
              ? html`<div
                  class="h-7 w-48 max-w-full rounded bg-white/10 animate-pulse"
                  data-scenario-name-loading
                ></div>`
              : html`<div
                  class="text-lg font-bold text-white truncate"
                  data-scenario-name
                >
                  ${this.name}
                </div>`
        }
        ${this.renderStatus()}
        ${
          // With the name, which brings the author: not a nameless credit
          // first and the name a moment later. None for a scenario the API
          // no longer has (its creator's account deleted or banned).
          this.name === null
            ? nothing
            : html`<make-your-own-cta
                class="mt-1 block empty:hidden"
                .placement=${this.map ? "lobby_map" : "lobby_scenario"}
                .kind=${this.map ? "map" : "scenario"}
                .scenarioId=${scenario.id}
                .author=${this.author}
              ></make-your-own-cta>`
        }
      </div>
      ${
        this.onClear === undefined
          ? nothing
          : html`<button
              type="button"
              class="px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider transition-colors bg-white/5 hover:bg-white/10 text-white/80 border border-white/10"
              data-scenario-clear
              @click=${() => this.onClear?.()}
            >
              ${translateText("scenario_picker.remove")}
            </button>`
      }
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "lobby-scenario-card": LobbyScenarioCard;
  }
}
