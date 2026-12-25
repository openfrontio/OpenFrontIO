import { html, LitElement, nothing, TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { translateText } from "../../Translate";
import { levelBadgeAccent } from "../LevelBadge";
import "./CardBackground";
import { formatTrackerValue, type PlayerCardView } from "./PlayerCardModel";
import {
  clanTemplate,
  levelLineTemplate,
  nameTemplate,
} from "./ProfileIdentity";

// The player card: a thin banner strip with the player's level badge, clan
// tag and name, prestige · level line, equipped title and up to three
// tracked stats, over their card background. (Taunts are held back: a saved
// one is kept on the loadout but never shown.) Shown on the end screens (the
// player who eliminated you, the winner), as the Account page's header, and
// as a small preview in the store.
//
//   size "end"      652 × ~92 px on the end screens, 64 px badge
//   size "account"  the Account header, 96 px badge
//   size "thumb"    160 × 64 store / customiser preview: the background and
//                   the title, if any
//   size "panel"    the in-game player panel: one strip, 28 px badge, then
//                   clan tag and name over a small prestige · level
//                   line, then short trackers (value over label). The level
//                   line is never cut: when the row is tight the tracker
//                   labels truncate, then the name. Always still (never
//                   animated) and never a taunt: it sits beside a running
//                   game.
//
// The title is one line in its accent (gold by default), truncated, so a
// long title never changes the card's layout.
//
// Below 400 px wide (`narrow`, set from the strip's own width) the trackers
// move under the name as one line with short numbers.

function titleTemplate(
  view: PlayerCardView,
  textClass: string,
): TemplateResult | typeof nothing {
  if (view.title === null) return nothing;
  return html`<div
    data-card-title
    class="truncate font-bold leading-tight ${textClass}"
    style="color: ${view.title.accent ?? "#fbbf24"}"
  >
    ${view.title.text}
  </div>`;
}

export type PlayerCardSize = "end" | "account" | "thumb" | "panel";

const NARROW_BELOW_PX = 400;

@customElement("player-card")
export class PlayerCard extends LitElement {
  @property({ attribute: false }) view: PlayerCardView | null = null;
  @property({ type: String }) size: PlayerCardSize = "end";
  // Set from the strip's width when ResizeObserver is available; a host may
  // also set it.
  @property({ type: Boolean }) narrow = false;
  // Whether the card's background may animate (one card per screen).
  @property({ type: Boolean }) animated = false;

  private resizeObserver: ResizeObserver | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    ensurePlayerCardStyles();
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width ?? 0;
        if (width > 0) this.narrow = width < NARROW_BELOW_PX;
      });
      this.resizeObserver.observe(this);
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private renderBadge(view: PlayerCardView): TemplateResult | typeof nothing {
    const badge = view.badge;
    if (badge === null) return nothing;
    const px = this.size === "account" ? 96 : 64;
    const accent = levelBadgeAccent(badge.prestige, badge.legend);
    return html`<div class="relative grid shrink-0 place-items-center">
      <div
        aria-hidden="true"
        class="absolute -inset-3 rounded-full"
        style="background: radial-gradient(circle, ${accent}55 0%, transparent 70%)"
      ></div>
      <level-badge
        class="relative"
        .level=${badge.level}
        .prestige=${badge.prestige}
        .legend=${badge.legend}
        .size=${px}
      ></level-badge>
    </div>`;
  }

  private renderOutlinedText(
    text: string,
    strokePx: number,
    className: string,
    wrapperClass = "",
  ): TemplateResult {
    return html`<span class="relative inline-flex ${wrapperClass}">
      <span
        aria-hidden="true"
        style="color: transparent; -webkit-text-stroke: ${strokePx}px rgba(15, 23, 42, 0.55); text-shadow: none;"
        class="pointer-events-none absolute inset-0 select-none ${className}"
        >${text}</span
      >
      <span class="relative ${className}">${text}</span>
    </span>`;
  }

  private renderTrackers(
    view: PlayerCardView,
  ): TemplateResult | typeof nothing {
    if (view.trackers.length === 0) return nothing;
    if (this.narrow) {
      return html`<div
        data-card-trackers-inline
        class="mt-0.5 flex flex-wrap gap-x-3 text-xs text-white/85 [text-shadow:0_1px_3px_rgba(0,0,0,0.7)]"
      >
        ${view.trackers.map(
          (t) =>
            html`<span data-card-tracker=${t.stat}
              >${this.renderOutlinedText(
                formatTrackerValue(t.stat, t.value, true),
                2,
                "font-black text-white tabular-nums",
              )}
              ${this.renderOutlinedText(
                translateText(`player_card.tracker_${t.stat}`),
                1.5,
                "",
              )}</span
            >`,
        )}
      </div>`;
    }
    return html`<div
      data-card-trackers
      class="flex shrink-0 items-stretch [text-shadow:0_1px_4px_rgba(0,0,0,0.7),0_0_8px_rgba(0,0,0,0.45)]"
    >
      ${view.trackers.map(
        (t, i) =>
          html`<div
            data-card-tracker=${t.stat}
            class="flex min-w-[4.5rem] flex-col items-center justify-center px-3 ${
              i > 0 ? "border-l border-white/15" : ""
            }"
          >
            ${this.renderOutlinedText(
              formatTrackerValue(t.stat, t.value, false),
              2.5,
              `font-black tabular-nums leading-none text-white ${
                this.size === "account" ? "text-2xl" : "text-xl"
              }`,
            )}
            ${this.renderOutlinedText(
              translateText(`player_card.tracker_${t.stat}`),
              1.5,
              "text-[10px] font-bold uppercase tracking-wider text-white/90",
              "mt-1",
            )}
          </div>`,
      )}
    </div>`;
  }

  // The panel strip: everything on one line, the name truncating first.
  private renderPanel(view: PlayerCardView, rarity: string): TemplateResult {
    const badge = view.badge;
    return html`<section
      data-player-card="panel"
      data-card-rarity=${rarity}
      class="player-card relative w-full overflow-hidden rounded-xl border-2 text-white"
    >
      <card-background
        .background=${view.background}
        .animated=${false}
      ></card-background>
      <div
        data-card-row
        class="relative flex min-h-[52px] items-center gap-1.5 px-3 py-2"
      >
        ${
          badge === null
            ? nothing
            : html`<level-badge
                class="shrink-0"
                .level=${badge.level}
                .prestige=${badge.prestige}
                .legend=${badge.legend}
                .size=${28}
              ></level-badge>`
        }
        <div class="min-w-fit flex-1">
          <div class="flex w-0 min-w-full items-center gap-1.5">
            ${clanTemplate(view.clanTag, true, view.staff)}
            ${nameTemplate(view.username, "min-w-0 text-base")}
          </div>
          ${titleTemplate(view, "w-0 min-w-full text-xs")}
          ${
            badge === null
              ? nothing
              : html`<div
                  class="whitespace-nowrap [&_[data-profile-level-line]]:text-[11px] [&_[data-profile-level-line]]:tracking-normal"
                >
                  ${levelLineTemplate(badge, true)}
                </div>`
          }
        </div>
        ${
          view.trackers.length === 0
            ? nothing
            : html`<div
                data-card-trackers-inline
                class="flex min-w-0 items-stretch [text-shadow:0_1px_2px_rgba(0,0,0,0.85)]"
              >
                ${view.trackers.map(
                  (t, i) =>
                    html`<div
                      data-card-tracker=${t.stat}
                      class="flex min-w-0 max-w-[4.5rem] flex-col items-center justify-center px-1 ${
                        i > 0 ? "border-l border-white/15" : ""
                      }"
                    >
                      <span
                        class="text-sm font-black leading-none text-white tabular-nums"
                        >${formatTrackerValue(t.stat, t.value, true)}</span
                      >
                      <span
                        class="mt-0.5 max-w-full truncate text-[11px] leading-tight text-white/80"
                        >${translateText(`player_card.tracker_${t.stat}`)}</span
                      >
                    </div>`,
                )}
              </div>`
        }
      </div>
    </section>`;
  }

  render() {
    const view = this.view;
    if (view === null) return nothing;
    const rarity = view.background?.rarity ?? "common";
    const height =
      this.size === "thumb"
        ? "h-16 w-40"
        : this.size === "account"
          ? "min-h-[140px] w-full"
          : "min-h-[92px] w-full";
    if (this.size === "panel") return this.renderPanel(view, rarity);
    if (this.size === "thumb") {
      return html`<section
        data-player-card="thumb"
        data-card-rarity=${rarity}
        class="player-card relative overflow-hidden rounded-lg border-2 ${height}"
      >
        <card-background .background=${view.background}></card-background>
        ${
          view.title === null
            ? nothing
            : html`<div
                class="absolute inset-x-0 bottom-0 bg-black/45 px-2 py-0.5 text-center"
              >
                ${titleTemplate(view, "text-xs")}
              </div>`
        }
      </section>`;
    }
    return html`<section
      data-player-card=${this.size}
      data-card-rarity=${rarity}
      class="player-card relative overflow-hidden rounded-xl border-2 text-white ${height}"
    >
      <card-background
        .background=${view.background}
        .animated=${this.animated}
      ></card-background>
      <div
        class="relative flex h-full items-center gap-4 ${
          this.size === "account" ? "px-6 py-5" : "px-4 py-3"
        }"
      >
        ${this.renderBadge(view)}
        <div class="min-w-0 flex-1">
          <div class="flex min-w-0 items-center gap-2">
            ${clanTemplate(view.clanTag, true, view.staff)}
            ${nameTemplate(
              view.username,
              this.size === "account" ? "text-3xl" : "text-2xl",
            )}
          </div>
          ${view.badge === null ? nothing : levelLineTemplate(view.badge, true)}
          ${titleTemplate(view, "text-sm")}
          ${this.narrow ? this.renderTrackers(view) : nothing}
        </div>
        ${this.narrow ? nothing : this.renderTrackers(view)}
      </div>
    </section>`;
  }
}

// The rarity borders, in the store's colours, plus the 1 of 1 treatment.
// Injected once, like the profile card's styles.
let stylesInjected = false;
function ensurePlayerCardStyles(): void {
  if (stylesInjected || typeof document === "undefined") return;
  stylesInjected = true;
  const style = document.createElement("style");
  style.textContent = `
    /* A block, so the ResizeObserver sees its width (an inline host reads 0
       and the phone layout never turns on). */
    player-card { display: block; }
    .player-card[data-card-rarity="common"] { border-color: rgba(255,255,255,0.15); }
    .player-card[data-card-rarity="uncommon"] { border-color: rgba(74,222,128,0.45); }
    .player-card[data-card-rarity="rare"] { border-color: rgba(96,165,250,0.5); }
    .player-card[data-card-rarity="epic"] { border-color: rgba(192,132,252,0.6); }
    .player-card[data-card-rarity="legendary"] { border-color: rgba(251,146,60,0.65); }
    .player-card[data-card-rarity="oneofone"] {
      border-color: rgba(253,224,71,0.85);
      box-shadow: 0 0 0 1px rgba(232,121,249,0.5), 0 0 18px rgba(253,224,71,0.25);
    }
  `;
  document.head.appendChild(style);
}
