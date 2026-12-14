import { html, LitElement, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { translateText } from "../Utils";
import { scenarioThumbnailUrl } from "./ScenarioName";
import {
  type CustomMapEntry,
  type DownloadedMap,
  type ScenarioPlayError,
  scenarioPlayErrorKey,
} from "./ScenarioPicker";

/** The map picked in the scenario browser, and how its download is going. */
export interface CustomMapPick {
  entry: CustomMapEntry;
  download: DownloadedMap | "loading" | ScenarioPlayError;
}

/**
 * The map picker's Custom tab in the Solo and Host modals: a button that
 * opens the scenario browser on its maps (firing `open-scenario-browser`),
 * and the map picked there. The modal opens the browser, downloads the pick
 * and passes it back as `selected`, so it outlives the tab. Retry fires
 * `custom-map-pick` with the CustomMapEntry to download it again.
 */
@customElement("custom-map-list")
export class CustomMapList extends LitElement {
  /** A game is starting: no other pick. */
  @property({ type: Boolean }) busy = false;
  @property({ attribute: false }) selected: CustomMapPick | null = null;

  createRenderRoot() {
    return this;
  }

  private browse() {
    this.dispatchEvent(
      new CustomEvent<"maps">("open-scenario-browser", {
        detail: "maps",
        bubbles: true,
        composed: true,
      }),
    );
  }

  private pick(entry: CustomMapEntry) {
    this.dispatchEvent(
      new CustomEvent<CustomMapEntry>("custom-map-pick", {
        detail: entry,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private renderStatus(selected: CustomMapPick): TemplateResult | null {
    const { entry, download } = selected;
    if (download === "loading") {
      return html`<div class="flex items-center gap-2 text-sm text-white/50">
        <div
          class="size-4 shrink-0 rounded-full border-2 border-white/20 border-t-white animate-spin"
        ></div>
        ${translateText("custom_maps.downloading")}
      </div>`;
    }
    if (typeof download === "string") {
      return html`<div class="flex items-center gap-3">
        <div class="flex-1 text-sm text-red-400" data-custom-map-error>
          ${translateText(scenarioPlayErrorKey(download))}
        </div>
        <button
          type="button"
          class="px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider transition-colors bg-white/5 hover:bg-white/10 text-white/80 border border-white/10 disabled:opacity-50"
          data-retry-custom-map
          ?disabled=${this.busy}
          @click=${() => this.pick(entry)}
        >
          ${translateText("scenario_picker.retry")}
        </button>
      </div>`;
    }
    return null;
  }

  private renderSelected(selected: CustomMapPick): TemplateResult {
    const { entry } = selected;
    return html`<div
      class="flex flex-col gap-2 rounded-lg border border-malibu-blue/50 bg-malibu-blue/20 p-3"
      data-custom-map-id=${entry.id}
    >
      <div class="flex items-center gap-3">
        <img
          class="w-20 h-14 shrink-0 rounded-md object-cover bg-black/30 border border-white/10"
          src=${scenarioThumbnailUrl(entry.id, entry.version)}
          alt=""
          loading="lazy"
        />
        <div class="flex-1 min-w-0">
          <div class="font-semibold text-white truncate">${entry.name}</div>
          ${
            entry.description === ""
              ? null
              : html`<div class="text-xs text-white/50 line-clamp-2">
                  ${entry.description}
                </div>`
          }
        </div>
      </div>
      ${this.renderStatus(selected)}
    </div>`;
  }

  render() {
    return html`<div class="flex flex-col gap-4 mb-4">
      ${this.selected === null ? null : this.renderSelected(this.selected)}
      <button
        type="button"
        class="self-start px-4 py-2 rounded-lg text-sm font-bold uppercase tracking-wider transition-colors bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-50 disabled:cursor-not-allowed"
        data-browse-maps
        ?disabled=${this.busy}
        @click=${this.browse}
      >
        ${translateText("custom_maps.browse")}
      </button>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "custom-map-list": CustomMapList;
  }
}
