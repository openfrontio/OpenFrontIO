import { LitElement, css, html, nothing, svg, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { GameHealthState } from "../../GameHealth";
import { on, whileConnected } from "../../Lifecycle";
import { translateText } from "../../Utils";

type Warning = keyof GameHealthState;

const warnings = [
  ["highLatency", "high_latency"],
  ["connectionUnstable", "connection_unstable"],
  ["performance", "performance"],
] as const;

/** Match-scoped warning icons; no HUD space or input is taken when healthy. */
@customElement("game-health-indicators")
export class GameHealthIndicators extends LitElement {
  @property({ attribute: false })
  public status: GameHealthState = {
    highLatency: false,
    connectionUnstable: false,
    performance: false,
  };

  @state()
  private tooltip: Warning | null = null;
  private pinned: Warning | null = null;
  private spaceDownOnControl = false;
  private topHudPanels: HTMLElement[] = [];
  private bottomHud: HTMLElement | null = null;
  private hudObserver: MutationObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;

  constructor() {
    super();
    whileConnected(this, () => on(window, "resize", this.positionBelowTopHud));
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.topHudPanels = Array.from(
      document.querySelectorAll<HTMLElement>(
        "player-info-overlay, game-left-sidebar, #game-right-hud",
      ),
    );
    this.bottomHud = document.getElementById("game-bottom-hud");
    this.hudObserver = new MutationObserver(this.positionBelowTopHud);
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(this.positionBelowTopHud);
    }
    for (const panel of this.topHudPanels) {
      this.hudObserver.observe(panel, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style"],
      });
      this.resizeObserver?.observe(panel);
    }
    this.hudObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style"],
    });
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.spaceDownOnControl = false;
    this.hudObserver?.disconnect();
    this.hudObserver = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.style.removeProperty("--game-health-top");
    this.bottomHud?.style.removeProperty("--game-health-offset");
    this.bottomHud = null;
    this.topHudPanels = [];
  }

  protected updated(): void {
    this.positionBelowTopHud();
  }

  // Position warning icons below any visible overlapping top HUD menus so
  // warnings never push the player card, leaderboard, or right HUD down when
  // they appear. Reserve room below the warnings on #game-bottom-hud, using
  // the non-sidebar top so an open leaderboard does not shrink the bottom HUD.
  private positionBelowTopHud = (): void => {
    if (!Object.values(this.status).some(Boolean)) {
      this.style.removeProperty("--game-health-top");
      this.bottomHud?.style.removeProperty("--game-health-offset");
      return;
    }
    const centerX = window.innerWidth / 2;
    const halfWidth = Math.max(72, this.getBoundingClientRect().width / 2);
    let top = 0;
    let nonSidebarTop = 0;
    for (const panel of this.topHudPanels) {
      const isSidebar = panel.tagName === "GAME-LEFT-SIDEBAR";
      // The player card and sidebar render their visible boxes as children; their hosts can be zero-size.
      const target =
        panel.tagName === "PLAYER-INFO-OVERLAY" || isSidebar
          ? panel.firstElementChild
          : panel;
      if (!target || target.querySelector(".hud-panel.invisible") !== null) {
        continue;
      }
      const r = target.getBoundingClientRect();
      if (
        r.height > 0 &&
        r.width > 0 &&
        r.left <= centerX + halfWidth &&
        r.right >= centerX - halfWidth
      ) {
        top = Math.max(top, r.bottom);
        if (!isSidebar) {
          nonSidebarTop = Math.max(nonSidebarTop, r.bottom);
        }
      }
    }
    if (top > 0) {
      this.style.setProperty("--game-health-top", `${Math.ceil(top) + 8}px`);
    } else {
      this.style.removeProperty("--game-health-top");
    }
    const hostRect = this.getBoundingClientRect();
    const tooltip = this.renderRoot.querySelector('[role="tooltip"]');
    const realBottom = Math.max(
      hostRect.bottom,
      tooltip?.getBoundingClientRect().bottom ?? 0,
    );
    const bottom =
      top > nonSidebarTop
        ? (nonSidebarTop > 0 ? Math.ceil(nonSidebarTop) + 8 : 8) +
          (realBottom - hostRect.top)
        : realBottom;
    // Measured on screen; #game-bottom-hud's `zoom` scales its own pixels.
    const offset = `calc(${Math.ceil(bottom) + 8}px / var(--hud-zoom, 1))`;
    this.bottomHud?.style.setProperty("--game-health-offset", offset);
  };

  static styles = css`
    :host {
      position: fixed;
      top: var(--game-health-top, calc(env(safe-area-inset-top, 0px) + 8px));
      left: 50%;
      transform: translateX(-50%);
      z-index: 800;
      pointer-events: none;
      font:
        13px/1.4 system-ui,
        sans-serif;
    }
    .warnings {
      display: flex;
      gap: 2px;
    }
    button {
      display: grid;
      place-items: center;
      width: 44px;
      height: 44px;
      border: 1px solid #fbbf2455;
      border-radius: 8px;
      background: #111827d9;
      color: #fbbf24;
      cursor: help;
      pointer-events: auto;
      touch-action: manipulation;
    }
    button:focus-visible {
      outline: 2px solid white;
      outline-offset: 2px;
    }
    svg {
      width: 22px;
      height: 22px;
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    [role="tooltip"] {
      position: absolute;
      top: 50px;
      left: 50%;
      transform: translateX(-50%);
      width: max-content;
      max-width: min(260px, calc(100vw - 24px));
      padding: 8px 12px;
      border-radius: 6px;
      background: #111827f2;
      color: white;
      text-align: center;
    }
  `;

  public clear(): void {
    this.spaceDownOnControl = false;
    this.status = {
      highLatency: false,
      connectionUnstable: false,
      performance: false,
    };
    this.tooltip = null;
    this.pinned = null;
  }

  protected willUpdate(changes: PropertyValues<this>): void {
    if (changes.has("status") && this.tooltip && !this.status[this.tooltip]) {
      this.tooltip = null;
      this.pinned = null;
    }
  }

  private show(warning: Warning): void {
    this.tooltip = warning;
  }

  private hide(): void {
    this.tooltip = this.pinned;
  }

  private toggle(warning: Warning): void {
    this.pinned = this.pinned === warning ? null : warning;
    this.tooltip = this.pinned;
  }

  private icon(warning: Warning) {
    const paths =
      warning === "highLatency"
        ? svg`<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2M9 2h6m-3 0v3"/>`
        : warning === "connectionUnstable"
          ? svg`<path d="M3 8a15 15 0 0 1 18 0M6 12a10 10 0 0 1 12 0m-9 4a5 5 0 0 1 6 0M12 20h.01M3 3l18 18"/>`
          : svg`<rect x="3" y="3" width="18" height="14" rx="2"/><path d="M8 21h8m-4-4v4m0-14v4m0 3h.01"/>`;
    return html`<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
  }

  render() {
    const active = warnings.filter(([warning]) => this.status[warning]);
    const tooltip = active.find(([warning]) => warning === this.tooltip);
    return html`
      <div class="warnings">
        ${active.map(
          ([warning, key]) => html`
            <button
              type="button"
              data-warning=${warning}
              aria-label=${translateText(`game_health.${key}`)}
              aria-describedby=${
                tooltip?.[0] === warning ? "game-health-tooltip" : nothing
              }
              @mouseenter=${() => this.show(warning)}
              @mouseleave=${() => this.hide()}
              @focus=${() => {
                this.spaceDownOnControl = false;
                this.show(warning);
              }}
              @blur=${() => {
                this.spaceDownOnControl = false;
                this.pinned = null;
                this.tooltip = null;
              }}
              @click=${() => this.toggle(warning)}
              @keydown=${(event: KeyboardEvent) => {
                // Keep native button activation local to this control.
                if (
                  event.key === "Enter" ||
                  event.key === " " ||
                  event.code === "Space"
                ) {
                  event.stopPropagation();
                }
                if (
                  (event.key === " " || event.code === "Space") &&
                  !event.repeat
                ) {
                  this.spaceDownOnControl = true;
                }
                if (event.key === "Escape") {
                  this.pinned = null;
                  this.tooltip = null;
                }
              }}
              @keyup=${(event: KeyboardEvent) => {
                if (event.key === " " || event.code === "Space") {
                  // A map-origin hold must reach the game when released here.
                  if (this.spaceDownOnControl) event.stopPropagation();
                  this.spaceDownOnControl = false;
                }
              }}
            >
              ${this.icon(warning)}
            </button>
          `,
        )}
      </div>
      ${
        tooltip
          ? html`<div id="game-health-tooltip" role="tooltip">
              ${translateText(`game_health.${tooltip[1]}_description`)}
            </div>`
          : nothing
      }
    `;
  }
}
