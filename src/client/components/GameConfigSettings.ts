import {
  Difficulty,
  Duos,
  type GameMapId,
  GameMapType,
  GameMode,
  HumansVsNations,
  Quads,
  Trios,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { MAX_BOTS, TeamCountConfig } from "@openfront/engine-api/Schemas";
import {
  DOOMSDAY_CLOCK_SPEEDS,
  DoomsdayClockSpeed,
} from "@openfront/engine-lib/game/DoomsdayClock";
import {
  LitElement,
  SVGTemplateResult,
  TemplateResult,
  html,
  nothing,
  svg,
} from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { showToast, translateText } from "../Utils";
import "./Difficulties";
import "./DifficultyInfo";
import "./FluentSlider";
import "./map/MapPicker";
import type { MapPicker } from "./map/MapPicker";

const ACTIVE_CARD =
  "bg-malibu-blue/20 border-malibu-blue/50 shadow-[var(--shadow-malibu-blue)]";
const INACTIVE_CARD =
  "bg-white/5 border-white/10 hover:bg-white/10 hover:border-white/20";

const DISABLED_CARD =
  "w-full rounded-xl border transition-all duration-200 opacity-30 grayscale cursor-not-allowed bg-white/5 border-white/5";

function cardClass(active: boolean, extra = ""): string {
  return `w-full rounded-xl border cursor-pointer transition-all duration-200 active:scale-95 ${extra} ${active ? ACTIVE_CARD : INACTIVE_CARD}`;
}

const CARD_LABEL_CLASS =
  "text-xs uppercase font-bold tracking-wider leading-tight break-words hyphens-auto";

const DIFFICULTY_OPTIONS = Object.entries(Difficulty).filter(([key]) =>
  isNaN(Number(key)),
) as Array<[string, Difficulty]>;
const TEAM_COUNT_OPTIONS: TeamCountConfig[] = [
  2,
  3,
  4,
  5,
  6,
  7,
  Quads,
  Trios,
  Duos,
  HumansVsNations,
];

function stateTextClass(active: boolean): string {
  return active ? "text-white" : "text-white/60";
}

function renderTextCardButton(
  label: string,
  active: boolean,
  onClick: () => void,
  cardExtraClass: string,
): TemplateResult {
  return html`
    <button
      class="${cardClass(
        active,
        cardExtraClass,
      )} flex items-center justify-center"
      @click=${onClick}
    >
      <span class="${CARD_LABEL_CLASS} ${stateTextClass(active)}">
        ${label}
      </span>
    </button>
  `;
}

function renderSection(
  iconSvg: SVGTemplateResult,
  colorClass: string,
  bgClass: string,
  titleKey: string,
  content: TemplateResult | TemplateResult[],
  sectionClass = "space-y-6",
  headerAction?: TemplateResult,
): TemplateResult {
  return html`
    <section class=${sectionClass}>
      ${renderSectionHeader(
        iconSvg,
        colorClass,
        bgClass,
        titleKey,
        headerAction,
      )}
      ${content}
    </section>
  `;
}

const unitOptions: { type: UnitType; translationKey: string }[] = [
  { type: UnitType.City, translationKey: "unit_type.city" },
  { type: UnitType.DefensePost, translationKey: "unit_type.defense_post" },
  { type: UnitType.Port, translationKey: "unit_type.port" },
  { type: UnitType.Warship, translationKey: "unit_type.warship" },
  { type: UnitType.TransportShip, translationKey: "unit_type.boat" },
  { type: UnitType.MissileSilo, translationKey: "unit_type.missile_silo" },
  { type: UnitType.SAMLauncher, translationKey: "unit_type.sam_launcher" },
  { type: UnitType.AtomBomb, translationKey: "unit_type.atom_bomb" },
  { type: UnitType.HydrogenBomb, translationKey: "unit_type.hydrogen_bomb" },
  { type: UnitType.MIRV, translationKey: "unit_type.mirv" },
  { type: UnitType.Factory, translationKey: "unit_type.factory" },
];

const MAP_ICON = svg`<path
  d="M21.731 2.269a2.625 2.625 0 00-3.712 0l-1.157 1.157 3.712 3.712 1.157-1.157a2.625 2.625 0 000-3.712zM19.513 8.199l-3.712-3.712-12.15 12.15a5.25 5.25 0 00-1.32 2.214l-.8 2.685a.75.75 0 00.933.933l2.685-.8a5.25 5.25 0 002.214-1.32L19.513 8.2z"
/>`;

const DIFFICULTY_ICON = svg`<path
  fill-rule="evenodd"
  d="M12.97 3.97a.75.75 0 011.06 0l7.5 7.5a.75.75 0 010 1.06l-7.5 7.5a.75.75 0 11-1.06-1.06l6.22-6.22H3a.75.75 0 010-1.5h16.19l-6.22-6.22a.75.75 0 010-1.06z"
  clip-rule="evenodd"
/>`;

const MODE_ICON = svg`<path
  d="M11.25 4.533A9.707 9.707 0 006 3a9.735 9.735 0 00-3.25.555.75.75 0 00-.5.707v14.25a.75.75 0 001 .707A8.237 8.237 0 016 18.75c1.995 0 3.823.707 5.25 1.886V4.533zM12.75 20.636A8.214 8.214 0 0118 18.75c.966 0 1.89.166 2.75.47a.75.75 0 001-.708V4.262a.75.75 0 00-.5-.707A9.735 9.735 0 0018 3a9.707 9.707 0 00-5.25 1.533v16.103z"
/>`;

const HOST_CHEATS_ICON = svg`<path
  fill-rule="evenodd"
  d="M10.788 3.21c.448-1.077 1.976-1.077 2.424 0l2.082 5.006 5.404.434c1.164.093 1.636 1.545.749 2.305l-4.117 3.527 1.257 5.273c.271 1.136-.964 2.033-1.96 1.425L12 18.354 7.373 21.18c-.996.608-2.231-.29-1.96-1.425l1.257-5.273-4.117-3.527c-.887-.76-.415-2.212.749-2.305l5.404-.434 2.082-5.005Z"
  clip-rule="evenodd"
/>`;

const ENABLES_ICON = svg`<path
  fill-rule="evenodd"
  d="M12 2.25c-5.385 0-9.75 4.365-9.75 9.75s4.365 9.75 9.75 9.75 9.75-4.365 9.75-9.75S17.385 2.25 12 2.25zm0 8.625a1.125 1.125 0 100 2.25 1.125 1.125 0 000-2.25zM15.375 12a1.125 1.125 0 112.25 0 1.125 1.125 0 01-2.25 0zM7.5 10.875a1.125 1.125 0 100 2.25 1.125 1.125 0 000-2.25z"
  clip-rule="evenodd"
/>`;

function renderSectionHeader(
  iconSvg: SVGTemplateResult,
  colorClass: string,
  bgClass: string,
  titleKey: string,
  headerAction?: TemplateResult,
): TemplateResult {
  return html`
    <div class="flex items-center gap-4 pb-2 border-b border-white/10">
      <div
        class="w-8 h-8 rounded-lg flex items-center justify-center ${bgClass} ${colorClass}"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="currentColor"
          class="w-5 h-5"
        >
          ${iconSvg}
        </svg>
      </div>
      <h3 class="text-lg font-bold text-white uppercase tracking-wider">
        ${translateText(titleKey)}
      </h3>
      ${headerAction ? html`<div class="ml-auto">${headerAction}</div>` : null}
    </div>
  `;
}

export interface ToggleOptionConfig {
  labelKey: string;
  checked: boolean;
  hidden?: boolean;
  disabledReason?: string;
  // When set, this toggle's card expands to a pace dropdown while it is checked.
  doomsdayClockSpeed?: DoomsdayClockSpeed;
}

export interface GameConfigSettingsData {
  map: {
    selected: GameMapId;
    titleKey?: string;
    allowedMaps?: readonly GameMapType[];
    useRandom: boolean;
    randomMapDivider?: boolean;
    showMedals?: boolean;
    mapWins?: Map<GameMapType, Set<Difficulty>>;
    // The map picker's Custom tab; no tab without it.
    customTab?: TemplateResult;
  };
  difficulty: {
    selected: Difficulty;
    disabled: boolean;
  };
  gameMode: {
    selected: GameMode;
  };
  teamCount: {
    selected: TeamCountConfig;
    humansVsNationsDisabledReason?: string;
  };
  options: {
    bots: {
      value: number;
      labelKey: string;
      disabledKey: string;
    };
    nations?: {
      value: number;
      defaultValue?: number;
      disabledReason?: string;
      labelKey: string;
      disabledKey: string;
      hidden?: boolean;
    };
    toggles: ToggleOptionConfig[];
    inputCards: TemplateResult[];
  };
  hostCheats?: {
    titleKey: string;
    visible: boolean;
    toggles: ToggleOptionConfig[];
    inputCards: TemplateResult[];
  };
  unitTypes: {
    titleKey: string;
    disabledUnits: UnitType[];
  };
}

@customElement("game-config-settings")
export class GameConfigSettings extends LitElement {
  @property({ attribute: false }) settings?: GameConfigSettingsData;
  @property({ attribute: false }) sectionGapClass = "space-y-6";
  // Read-only settings (a publicly listed lobby). The Advanced toggle stays
  // usable so the settings can still be viewed.
  @property({ type: Boolean }) locked = false;
  @state() private mapSearchQuery = "";
  @state() private advancedExpanded = false;

  createRenderRoot() {
    return this;
  }

  private emit<T>(name: string, detail: T) {
    this.dispatchEvent(
      new CustomEvent(name, {
        detail,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private toggleAdvanced = () => {
    this.advancedExpanded = !this.advancedExpanded;
  };

  private renderAdvancedToggle(): TemplateResult {
    const expanded = this.advancedExpanded;
    return html`<button
      type="button"
      aria-expanded=${expanded}
      data-advanced-settings-toggle
      @click=${this.toggleAdvanced}
      class="w-full flex items-center gap-3 px-4 py-3 rounded-xl border text-sm font-bold text-white uppercase tracking-wider transition-all duration-200 active:scale-[0.99] ${
        expanded ? "bg-malibu-blue/20 border-malibu-blue/50" : INACTIVE_CARD
      }"
    >
      <svg
        class="w-3.5 h-3.5 shrink-0 transition-transform duration-200 ${
          expanded ? "rotate-90" : ""
        }"
        viewBox="0 0 12 12"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M4 2l5 4-5 4z" />
      </svg>
      ${translateText("game_settings.advanced_settings")}
    </button>`;
  }

  private handleMapSearchInput = (event: Event) => {
    const input = event.target as HTMLInputElement;
    this.mapSearchQuery = input.value;
  };

  private clearMapSearch = () => {
    this.mapSearchQuery = "";
  };

  /**
   * Shows the map picker's Custom tab, for a custom map picked elsewhere (the
   * scenario browser): search results would hide it.
   */
  showCustomMap(): void {
    this.mapSearchQuery = "";
    this.querySelector<MapPicker>("map-picker")?.showCustomTab();
  }

  private handleSelectMap = (map: GameMapType) => {
    this.emit("map-selected", { map });
  };

  private handleSelectRandom = () => {
    this.emit("random-map-selected", {});
  };

  private handleDifficultySelect = (difficulty: Difficulty) => {
    this.emit("difficulty-selected", { difficulty });
  };

  private handleDoomsdayClockSpeedChange = (e: Event) => {
    const speed = (e.target as HTMLSelectElement).value as DoomsdayClockSpeed;
    this.emit("doomsday-clock-speed-selected", { speed });
  };

  private handleGameModeSelect = (mode: GameMode) => {
    this.emit("game-mode-selected", { mode });
  };

  private handleTeamCountSelect = (count: TeamCountConfig) => {
    const reason =
      count === HumansVsNations
        ? this.settings?.teamCount.humansVsNationsDisabledReason
        : undefined;
    if (reason) {
      showToast(reason, "red");
      return;
    }
    this.emit("team-count-selected", { count });
  };

  private handleOptionToggle = (toggle: ToggleOptionConfig) => {
    if (toggle.disabledReason) {
      showToast(toggle.disabledReason, "red");
      return;
    }
    this.emit("option-toggle-changed", {
      labelKey: toggle.labelKey,
      checked: !toggle.checked,
    });
  };

  private handleBotsChanged = (event: Event) => {
    const customEvent = event as CustomEvent<{ value: number }>;
    this.emit("bots-changed", customEvent.detail);
  };

  private handleNationsChanged = (event: Event) => {
    const customEvent = event as CustomEvent<{ value: number }>;
    this.emit("nations-changed", customEvent.detail);
  };

  private handleHostCheatToggle = (toggle: ToggleOptionConfig) => {
    this.emit("host-cheat-toggle-changed", {
      labelKey: toggle.labelKey,
      checked: !toggle.checked,
    });
  };

  private handleUnitToggle = (unit: UnitType, checked: boolean) => {
    this.emit("unit-toggle-changed", { unit, checked });
  };

  private renderOptionToggle(toggle: ToggleOptionConfig): TemplateResult {
    if (toggle.hidden) return html``;

    if (toggle.disabledReason) {
      return html`<button
        type="button"
        aria-disabled="true"
        class="${DISABLED_CARD} p-4 text-center"
        @click=${() => this.handleOptionToggle(toggle)}
      >
        <span class="${CARD_LABEL_CLASS} text-white/60"
          >${translateText(toggle.labelKey)}</span
        >
      </button>`;
    }

    if (toggle.doomsdayClockSpeed !== undefined) {
      return this.renderDoomsdayClockToggle(toggle);
    }

    return renderTextCardButton(
      translateText(toggle.labelKey),
      toggle.checked,
      () => this.handleOptionToggle(toggle),
      "p-4 text-center",
    );
  }

  // Same toggle card as the others, but when on it grows to hold the pace
  // dropdown. The card toggles on click; the dropdown stops propagation so
  // changing the pace doesn't flip the toggle.
  private renderDoomsdayClockToggle(
    toggle: ToggleOptionConfig,
  ): TemplateResult {
    const selected = toggle.doomsdayClockSpeed;
    return html`
      <div
        class="${cardClass(
          toggle.checked,
          // Centered label; when checked the dropdown is added below it so the
          // label shifts up and the dropdown is reachable.
          "p-4 flex flex-col items-center justify-center gap-2 text-center",
        )}"
        @click=${() => this.handleOptionToggle(toggle)}
      >
        <span class="${CARD_LABEL_CLASS} ${stateTextClass(toggle.checked)}">
          ${translateText(toggle.labelKey)}
        </span>
        ${
          toggle.checked
            ? html`
                <select
                  class="bg-white/10 border border-white/20 rounded-lg px-2 py-1 text-white text-xs"
                  @click=${(e: Event) => e.stopPropagation()}
                  @change=${this.handleDoomsdayClockSpeedChange}
                >
                  ${DOOMSDAY_CLOCK_SPEEDS.map(
                    (speed) => html`
                      <option value=${speed} ?selected=${selected === speed}>
                        ${translateText(`doomsday_clock_speed.${speed}`)}
                      </option>
                    `,
                  )}
                </select>
              `
            : nothing
        }
      </div>
    `;
  }

  private renderUnitTypeOptions(disabledUnits: UnitType[]): TemplateResult[] {
    return unitOptions.map(({ type, translationKey }) => {
      const isEnabled = !disabledUnits.includes(type);
      return html`
        <button
          class="${cardClass(isEnabled, "p-4 text-center")}"
          aria-pressed=${isEnabled}
          @click=${() => this.handleUnitToggle(type, isEnabled)}
        >
          <span class="${CARD_LABEL_CLASS} ${stateTextClass(isEnabled)}">
            ${translateText(translationKey)}
          </span>
        </button>
      `;
    });
  }

  private renderMapSearchInput(): TemplateResult {
    return html`<div class="relative">
      <input
        type="text"
        placeholder="${translateText("map_component.search_maps")}"
        .value=${this.mapSearchQuery}
        @input=${this.handleMapSearchInput}
        class="w-48 px-3 py-1.5 pl-8 pr-7 rounded-lg text-sm bg-transparent border border-white/10 text-white placeholder-white/40 focus:outline-none focus:border-malibu-blue/50 transition-all"
      />
      <svg
        class="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-white/40"
        viewBox="0 0 20 20"
        fill="currentColor"
      >
        <path
          fill-rule="evenodd"
          d="M9 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2 9a7 7 0 1112.452 4.391l3.328 3.329a.75.75 0 11-1.06 1.06l-3.329-3.328A7 7 0 012 9z"
          clip-rule="evenodd"
        />
      </svg>
      ${
        this.mapSearchQuery
          ? html`<button
              type="button"
              @click=${this.clearMapSearch}
              class="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 flex items-center justify-center rounded-full text-white/40 hover:text-white hover:bg-white/10 transition-all"
            >
              <svg class="w-3 h-3" viewBox="0 0 20 20" fill="currentColor">
                <path
                  d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z"
                />
              </svg>
            </button>`
          : null
      }
    </div>`;
  }

  render() {
    if (!this.settings) return nothing;
    const settings = this.settings;
    const lockedClass = `${this.sectionGapClass} ${this.locked ? "opacity-60" : ""}`;

    return html`
      <div class=${this.sectionGapClass}>
        <div class=${lockedClass} ?inert=${this.locked}>
          ${renderSection(
            MAP_ICON,
            "text-aquarius",
            "bg-malibu-blue/20",
            settings.map.titleKey ?? "map.map",
            html`<map-picker
              .selectedMap=${settings.map.selected}
              .allowedMaps=${settings.map.allowedMaps}
              .useRandomMap=${settings.map.useRandom}
              .randomMapDivider=${settings.map.randomMapDivider ?? false}
              .showMedals=${settings.map.showMedals ?? false}
              .mapWins=${settings.map.mapWins ?? new Map()}
              .onSelectMap=${this.handleSelectMap}
              .onSelectRandom=${this.handleSelectRandom}
              .customTab=${settings.map.customTab}
              .searchQuery=${this.mapSearchQuery}
            ></map-picker>`,
            undefined,
            this.renderMapSearchInput(),
          )}
          ${renderSection(
            DIFFICULTY_ICON,
            "text-green-400",
            "bg-green-500/20",
            "difficulty.difficulty",
            html`
              <div class="grid grid-cols-2 md:grid-cols-4 gap-4">
                ${DIFFICULTY_OPTIONS.map(([key, value]) => {
                  const isSelected = settings.difficulty.selected === value;
                  const isDisabled = settings.difficulty.disabled;
                  return html`
                    <div class="group/difficulty-card relative">
                      <button
                        ?disabled=${isDisabled}
                        @click=${() =>
                          !isDisabled &&
                          this.handleDifficultySelect(value as Difficulty)}
                        class="${
                          isDisabled
                            ? `${DISABLED_CARD} flex flex-col items-center p-4 gap-3 h-full`
                            : cardClass(
                                isSelected,
                                "flex flex-col items-center p-4 gap-3 h-full",
                              )
                        }"
                      >
                        <difficulty-display
                          .difficultyKey=${key}
                          class="transform scale-125 origin-center ${
                            isDisabled ? "pointer-events-none" : ""
                          }"
                        ></difficulty-display>
                        <span
                          class="${CARD_LABEL_CLASS} text-center mt-1 text-white"
                        >
                          ${translateText(`difficulty.${key.toLowerCase()}`)}
                        </span>
                      </button>
                      <difficulty-info
                        .difficultyKey=${key}
                        .disabled=${isDisabled}
                      ></difficulty-info>
                    </div>
                  `;
                })}
              </div>
            `,
          )}
          ${renderSection(
            MODE_ICON,
            "text-purple-400",
            "bg-purple-500/20",
            "host_modal.mode",
            html`
              <div class="grid grid-cols-2 gap-4">
                ${[GameMode.FFA, GameMode.Team].map((mode) => {
                  const isSelected = settings.gameMode.selected === mode;
                  return html`
                    <button
                      class="${cardClass(isSelected, "py-6 text-center")}"
                      @click=${() => this.handleGameModeSelect(mode)}
                    >
                      <span
                        class="text-sm font-bold text-white uppercase tracking-widest"
                      >
                        ${
                          mode === GameMode.FFA
                            ? translateText("game_mode.ffa")
                            : translateText("game_mode.teams")
                        }
                      </span>
                    </button>
                  `;
                })}
              </div>
            `,
          )}
          ${
            settings.gameMode.selected === GameMode.FFA
              ? nothing
              : html`
                  <section class="space-y-6">
                    <div
                      class="text-xs font-bold text-white/40 uppercase tracking-widest mb-4 pl-2"
                    >
                      ${translateText("host_modal.team_count")}
                    </div>
                    <div class="grid grid-cols-2 md:grid-cols-5 gap-3">
                      ${TEAM_COUNT_OPTIONS.map((o) => {
                        const isSelected = settings.teamCount.selected === o;
                        const blocked =
                          o === HumansVsNations &&
                          settings.teamCount.humansVsNationsDisabledReason;
                        return html`
                          <button
                            class="${
                              blocked
                                ? `${DISABLED_CARD} px-4 py-3 text-center`
                                : cardClass(isSelected, "px-4 py-3 text-center")
                            }"
                            aria-disabled=${!!blocked}
                            @click=${() => this.handleTeamCountSelect(o)}
                          >
                            <span class="${CARD_LABEL_CLASS} text-white">
                              ${
                                typeof o === "string"
                                  ? o === HumansVsNations
                                    ? translateText("public_lobby.teams_hvn")
                                    : translateText(`host_modal.teams_${o}`)
                                  : translateText("public_lobby.teams", {
                                      num: o,
                                    })
                              }
                            </span>
                          </button>
                        `;
                      })}
                    </div>
                  </section>
                `
          }
        </div>
        ${this.renderAdvancedToggle()}
        ${
          this.advancedExpanded
            ? html`<div class=${lockedClass} ?inert=${this.locked}>
                <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div
                    class="col-span-2 rounded-xl p-4 flex flex-col justify-center border transition-all duration-200 ${
                      settings.options.bots.value > 0
                        ? ACTIVE_CARD
                        : INACTIVE_CARD
                    }"
                  >
                    <fluent-slider
                      min="0"
                      max=${MAX_BOTS}
                      step="1"
                      .value=${settings.options.bots.value}
                      labelKey=${settings.options.bots.labelKey}
                      disabledKey=${settings.options.bots.disabledKey}
                      @value-changed=${this.handleBotsChanged}
                    ></fluent-slider>
                    <div role="status" aria-live="polite">
                      ${
                        settings.options.bots.value > 400
                          ? html`<p
                              class="mt-2 text-xs text-amber-300 text-center"
                            >
                              ${translateText("game_settings.bots_high_warning")}
                            </p>`
                          : nothing
                      }
                    </div>
                  </div>

                  ${
                    settings.options.nations && !settings.options.nations.hidden
                      ? html`<div
                          aria-disabled=${!!settings.options.nations.disabledReason}
                          @click=${() => {
                            const reason =
                              settings.options.nations?.disabledReason;
                            if (reason) showToast(reason, "red");
                          }}
                          class="${
                            settings.options.nations.disabledReason
                              ? "opacity-30 cursor-not-allowed"
                              : ""
                          } col-span-2 rounded-xl p-4 flex flex-col justify-center border transition-all duration-200 ${
                            settings.options.nations.value > 0
                              ? ACTIVE_CARD
                              : INACTIVE_CARD
                          }"
                        >
                          <fluent-slider
                            min="0"
                            max="400"
                            step="1"
                            class=${
                              settings.options.nations.disabledReason
                                ? "pointer-events-none"
                                : ""
                            }
                            ?inert=${!!settings.options.nations.disabledReason}
                            .value=${settings.options.nations.value}
                            .defaultValue=${settings.options.nations.defaultValue}
                            defaultLabelKey="common.map_default"
                            labelKey=${settings.options.nations.labelKey}
                            disabledKey=${settings.options.nations.disabledKey}
                            @value-changed=${this.handleNationsChanged}
                          ></fluent-slider>
                        </div>`
                      : nothing
                  }
                  ${settings.options.toggles.map((toggle) =>
                    this.renderOptionToggle(toggle),
                  )}
                  ${settings.options.inputCards}
                </div>
                ${
                  settings.hostCheats?.visible
                    ? renderSection(
                        HOST_CHEATS_ICON,
                        "text-yellow-400",
                        "bg-yellow-500/20",
                        settings.hostCheats.titleKey,
                        html`
                          <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
                            ${settings.hostCheats.toggles.map((toggle) =>
                              renderTextCardButton(
                                translateText(toggle.labelKey),
                                toggle.checked,
                                () => this.handleHostCheatToggle(toggle),
                                "p-4 text-center",
                              ),
                            )}
                            ${settings.hostCheats.inputCards}
                          </div>
                        `,
                      )
                    : nothing
                }
                ${renderSection(
                  ENABLES_ICON,
                  "text-teal-400",
                  "bg-teal-500/20",
                  settings.unitTypes.titleKey,
                  html`
                    <div
                      class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4"
                    >
                      ${this.renderUnitTypeOptions(settings.unitTypes.disabledUnits)}
                    </div>
                  `,
                  "space-y-6 pb-6",
                )}
              </div>`
            : nothing
        }
      </div>
    `;
  }
}
