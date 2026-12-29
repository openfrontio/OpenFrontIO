import {
  Difficulty,
  GameMapType,
  maps,
} from "@openfront/engine-api/game/GameTypes";
import { LitElement, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  loadCachedManifest,
  terrainMapFileLoader,
} from "../../TerrainMapFileLoader";
import { translateText } from "../../Utils";
import { type MapStats, mapStats } from "./MapDetails";
import { starIcon } from "./MapFavorites";
import { MEDAL_ORDER, medalIcon } from "./Medals";

@customElement("map-display")
export class MapDisplay extends LitElement {
  @property({ type: String }) mapKey = "";
  @property({ type: Boolean }) selected = false;
  @property({ type: String }) translation: string = "";
  @property({ type: Boolean }) showMedals = false;
  @property({ type: Boolean }) favorite = false;
  @property({ attribute: false }) wins: Set<Difficulty> = new Set();
  @property({ attribute: false }) onToggleFavorite?: () => void;
  /** Why the map can't be picked, from its size; null when it can. */
  @property({ attribute: false }) unavailable?: (
    stats: MapStats,
  ) => string | null;
  @state() private mapWebpPath: string | null = null;
  @state() private mapName: string | null = null;
  @state() private isLoading = true;
  @state() private hasNations = true;
  @state() private stats?: MapStats;
  private observer: IntersectionObserver | null = null;
  private dataLoaded = false;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !this.dataLoaded) {
          this.dataLoaded = true;
          void this.loadMapData();
          this.observer?.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    this.observer.observe(this);
  }

  disconnectedCallback() {
    this.observer?.disconnect();
    this.observer = null;
    super.disconnectedCallback();
  }

  updated(changedProperties: Map<string, unknown>) {
    // If this element is reused for a different map, reload its data —
    // otherwise it keeps showing the previous map's thumbnail.
    const previousMapKey = changedProperties.get("mapKey");
    if (
      changedProperties.has("mapKey") &&
      previousMapKey !== undefined &&
      previousMapKey !== this.mapKey &&
      this.dataLoaded
    ) {
      void this.loadMapData();
    }
  }

  private async loadMapData() {
    if (!this.mapKey) return;

    try {
      this.isLoading = true;
      this.stats = undefined;
      const mapValue = GameMapType[this.mapKey as keyof typeof GameMapType];
      this.mapWebpPath = terrainMapFileLoader.getMapData(mapValue).webpPath;
      const manifest = await loadCachedManifest(mapValue);
      this.mapName = manifest.name;
      this.stats = mapStats(manifest);
      this.hasNations =
        Array.isArray(manifest.nations) && manifest.nations.length > 0;
    } catch (error) {
      console.warn("Failed to load map data:", error);
    } finally {
      this.isLoading = false;
    }
  }

  private handleKeydown(event: KeyboardEvent) {
    // Trigger the same activation logic as click when Enter or Space is pressed
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      // Dispatch a click event to maintain compatibility with parent click handlers
      (event.target as HTMLElement).click();
    }
  }

  private preventImageDrag(event: DragEvent) {
    event.preventDefault();
  }

  private handleToggleFavorite(event: Event) {
    event.stopPropagation();
    event.preventDefault();
    this.onToggleFavorite?.();
  }

  private renderFavoriteButton() {
    if (!this.onToggleFavorite) return null;
    return html`<button
      type="button"
      @click=${this.handleToggleFavorite}
      @keydown=${(e: KeyboardEvent) => e.stopPropagation()}
      aria-pressed=${this.favorite}
      aria-label=${translateText(
        this.favorite ? "map_component.unfavorite" : "map_component.favorite",
      )}
      title=${translateText(
        this.favorite ? "map_component.unfavorite" : "map_component.favorite",
      )}
      class="absolute top-1.5 right-1.5 w-7 h-7 flex items-center justify-center rounded-full bg-black/40 backdrop-blur-sm transition-all duration-200 active:scale-90 ${
        this.favorite
          ? "opacity-100 text-cyber-yellow"
          : "opacity-0 group-hover:opacity-100 text-white hover:text-cyber-yellow"
      }"
    >
      ${starIcon(this.favorite, "w-4 h-4")}
    </button>`;
  }

  render() {
    const unavailable =
      this.stats === undefined
        ? null
        : (this.unavailable?.(this.stats) ?? null);
    return html`
      <div
        role="button"
        tabindex="0"
        aria-selected="${this.selected}"
        aria-label="${this.translation ?? this.mapName ?? this.mapKey}"
        @keydown="${this.handleKeydown}"
        class="relative w-full h-full p-3 flex flex-col items-center justify-between rounded-xl border cursor-pointer transition-all duration-200 active:scale-95 gap-3 group hover:z-10 focus-within:z-10 ${
          this.selected
            ? "bg-malibu-blue/20 border-malibu-blue/50 shadow-[var(--shadow-malibu-blue-strong)]"
            : "bg-white/5 border-white/10 hover:bg-white/10 hover:border-white/20 hover:scale-105"
        } ${unavailable === null ? "" : "opacity-50"}"
      >
        ${
          this.isLoading
            ? html`<div
                class="w-full aspect-[2/1] text-white/40 transition-transform duration-200 rounded-lg bg-black/20 text-xs font-bold uppercase tracking-wider flex items-center justify-center animate-pulse"
              >
                ${translateText("common.loading")}
              </div>`
            : this.mapWebpPath
              ? html`<div
                  class="w-full aspect-[2/1] relative overflow-hidden rounded-lg bg-black/20"
                >
                  <img
                    src="${this.mapWebpPath}"
                    alt="${this.translation || this.mapName}"
                    draggable="false"
                    @dragstart=${this.preventImageDrag}
                    class="w-full h-full object-cover ${
                      this.selected ? "opacity-100" : "opacity-80"
                    } group-hover:opacity-100 transition-opacity duration-200"
                  />
                  ${this.renderFavoriteButton()}
                </div>`
              : html`<div
                  class="w-full aspect-[2/1] text-red-400 transition-transform duration-200 rounded-lg bg-red-500/10 text-xs font-bold uppercase tracking-wider flex items-center justify-center"
                >
                  ${translateText("map_component.error")}
                </div>`
        }
        ${
          this.showMedals && this.hasNations
            ? html`<div class="flex gap-1 justify-center w-full">
                ${this.renderMedals()}
              </div>`
            : null
        }
        <div
          class="text-xs font-bold text-white uppercase tracking-wider text-center leading-tight break-words hyphens-auto"
        >
          ${this.translation || this.mapName}
        </div>
        ${
          unavailable === null
            ? null
            : html`<div
                class="text-xs text-white text-center"
                data-map-unavailable
              >
                ${unavailable}
              </div>`
        }
        <map-details
          class="contents"
          .map=${maps.find((m) => m.id === this.mapKey)}
          .stats=${this.stats}
        ></map-details>
      </div>
    `;
  }

  private renderMedals() {
    const wins = this.readWins();
    return MEDAL_ORDER.map((medal) =>
      medalIcon(medal, "w-5 h-5", wins.has(medal)),
    );
  }

  private readWins(): Set<Difficulty> {
    return this.wins ?? new Set();
  }
}
