import type { XpBooster } from "@openfront/shared/ApiSchemas";
import {
  html,
  LitElement,
  nothing,
  type PropertyValues,
  TemplateResult,
} from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { broadcastFreshUserMe } from "../../Cosmetics";
import { translateText } from "../../Utils";
import { activateXpBooster, boosterMultiplierText } from "../../XpBoostersApi";

/**
 * The Inventory's XP boosters: the one in force with its matches left, the
 * queue behind it, and the unused ones (grouped by size) with an Activate
 * button. Renders nothing for a player with no boosters, or while the API
 * has boosters off (`boosters` undefined).
 */
@customElement("inventory-boosters")
export class InventoryBoosters extends LitElement {
  @property({ attribute: false }) boosters: readonly XpBooster[] | undefined;

  // The booster being activated, while its request runs.
  @state() private busyId: string | null = null;
  @state() private failed = false;
  // The list the last activation returned, shown until the next profile
  // arrives: the activation's own answer, so the section is right even if
  // the profile refresh after it fails.
  @state() private activated: readonly XpBooster[] | null = null;

  createRenderRoot() {
    return this;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    // A newer profile supersedes the activation's answer.
    if (changed.has("boosters")) this.activated = null;
  }

  private async activate(booster: XpBooster): Promise<void> {
    if (this.busyId !== null) return;
    this.busyId = booster.id;
    this.failed = false;
    const result = await activateXpBooster(booster.id);
    if (result.status === "error") this.failed = true;
    // The rest of the page (the lobby badge) reads boosters from /users/@me,
    // so refresh it for everyone, whatever the answer was: a conflict or a
    // 404 means what we were showing is stale. If that refresh fails, this
    // section still shows the activation's own answer.
    if (result.status === "ok") this.activated = result.data.boosters;
    if (result.status !== "signed_out") await broadcastFreshUserMe();
    this.busyId = null;
  }

  render(): TemplateResult | typeof nothing {
    const boosters = this.activated ?? this.boosters ?? [];
    if (boosters.length === 0) return nothing;
    const active = boosters.find((b) => b.state === "active") ?? null;
    const queued = boosters.filter((b) => b.state === "queued");
    const unused = boosters.filter((b) => b.state === "unused");

    return html`<section
      data-inventory-boosters
      class="mb-4 flex flex-col gap-3 rounded-xl border border-white/10 bg-white/5 p-3"
    >
      <div class="flex flex-wrap items-baseline gap-2">
        <h2 class="text-lg font-black uppercase tracking-wider text-white">
          ${translateText("xp_booster.heading")}
        </h2>
        <span class="text-sm text-white/50"
          >${translateText("xp_booster.owned", {
            count: unused.length + queued.length + (active ? 1 : 0),
          })}</span
        >
      </div>
      <p class="text-sm text-white/60">
        ${translateText("xp_booster.explainer")}
      </p>
      ${active ? this.renderActive(active) : nothing}
      ${
        queued.length > 0
          ? html`<div data-booster-queue class="text-sm text-white/70">
              ${translateText("xp_booster.queued", {
                list: queued
                  .map((b) =>
                    translateText("xp_booster.size", {
                      matches: b.chargesTotal,
                    }),
                  )
                  .join(", "),
              })}
            </div>`
          : nothing
      }
      ${
        unused.length > 0
          ? html`<div class="flex flex-wrap gap-2">
              ${unused.map((b) => this.renderUnused(b, active !== null))}
            </div>`
          : nothing
      }
      ${
        this.failed
          ? html`<p data-booster-error class="text-sm text-red-300">
              ${translateText("xp_booster.activate_failed")}
            </p>`
          : nothing
      }
    </section>`;
  }

  private renderActive(b: XpBooster): TemplateResult {
    return html`<div
      data-booster-active
      class="flex items-center gap-3 rounded-lg border border-lime-400/40 bg-lime-400/10 px-3 py-2"
    >
      <span class="text-lg font-black italic text-lime-300"
        >${boosterMultiplierText(b.multiplierPermille)}</span
      >
      <span class="text-sm font-bold text-white"
        >${translateText("xp_booster.active", {
          left: b.chargesLeft,
          total: b.chargesTotal,
        })}</span
      >
    </div>`;
  }

  private renderUnused(b: XpBooster, hasActive: boolean): TemplateResult {
    const busy = this.busyId === b.id;
    return html`<div
      data-booster-unused=${b.id}
      class="flex items-center gap-3 rounded-lg border border-white/10 bg-black/20 px-3 py-2"
    >
      <div class="flex flex-col">
        <span class="text-sm font-black italic text-white"
          >${boosterMultiplierText(b.multiplierPermille)} XP</span
        >
        <span class="text-xs text-white/60"
          >${translateText("xp_booster.size", {
            matches: b.chargesTotal,
          })}</span
        >
      </div>
      <button
        type="button"
        data-booster-activate=${b.id}
        ?disabled=${this.busyId !== null}
        title=${translateText("xp_booster.activate_note")}
        class="rounded-md bg-lime-500 px-3 py-1 text-xs font-bold uppercase text-black hover:bg-lime-400 disabled:cursor-not-allowed disabled:opacity-50"
        @click=${() => void this.activate(b)}
      >
        ${
          busy
            ? translateText("xp_booster.activating")
            : hasActive
              ? translateText("xp_booster.queue")
              : translateText("xp_booster.activate")
        }
      </button>
    </div>`;
  }
}
