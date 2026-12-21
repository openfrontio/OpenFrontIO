import { renderTroops } from "@openfront/engine-lib/Format";
import { html, LitElement, render as litRender } from "lit";
import { customElement, property } from "lit/decorators.js";
import { translateText } from "../../Utils";
import { matchHudZoom } from "../../HudScale";
import "../../components/OfIcon";

const TOOLTIP =
  "fixed z-9400 flex items-center gap-2 p-2 hud-modal rounded-md pointer-events-none text-xs text-white animate-hud-rise motion-reduce:animate-none";

const TITLE = "text-[11px] leading-3.5 font-medium text-white/50";
const COUNT = "text-[11px] leading-3.5 tabular-nums text-white/70 lg:text-xs";
const PERCENTAGE = "font-bold tabular-nums leading-3.5 lg:text-[13px]";

const GAP_PX = 12;
const EDGE_PX = 8;

@customElement("troop-tooltip")
export class TroopTooltip extends LitElement {
  @property({ type: Number }) troops = 0;
  @property({ type: Number }) percentage = 0;
  @property({ type: Number }) x = 0;
  @property({ type: Number }) y = 0;
  @property({ type: Boolean }) visible = false;

  private portal: HTMLDivElement | null = null;

  createRenderRoot() {
    return this;
  }

  disconnectedCallback() {
    this.removePortal();
    super.disconnectedCallback();
  }

  protected updated() {
    if (!this.visible) {
      this.removePortal();
      return;
    }

    if (this.portal === null) {
      this.portal = document.createElement("div");
      document.body.appendChild(this.portal);
    }

    litRender(
      html`
        <div class=${TOOLTIP} role="tooltip">
          <of-icon name="sword" size="14"></of-icon>
          <div class="flex flex-col gap-1.5">
            <span class=${TITLE}
              >${translateText("control_panel.troops_to_send")}</span
            >
            <span
              class="flex items-center gap-1 whitespace-nowrap font-bold tabular-nums text-white"
            >
              <span class="text-xs leading-3.5 lg:text-[13px] lg:hud-caps"
                >${this.percentage}%</span
              >
              <span
                class="text-[11px] leading-3.5 text-white/70 lg:text-xs lg:hud-caps"
                >${renderTroops(this.troops)}</span
              >
            </span>
          </div>
        </div>
      `,
      this.portal,
    );

    const zoom = matchHudZoom(this.portal, this);
    const box = this.portal.firstElementChild as HTMLElement;

    const width = box.offsetWidth * zoom;
    const height = box.offsetHeight * zoom;

    const left = Math.max(
      EDGE_PX,
      Math.min(this.x + GAP_PX, window.innerWidth - EDGE_PX - width),
    );

    const top = Math.max(
      EDGE_PX,
      Math.min(this.y + GAP_PX, window.innerHeight - EDGE_PX - height),
    );

    box.style.left = `${left / zoom}px`;
    box.style.top = `${top / zoom}px`;
  }

  private removePortal() {
    this.portal?.remove();
    this.portal = null;
  }
}
