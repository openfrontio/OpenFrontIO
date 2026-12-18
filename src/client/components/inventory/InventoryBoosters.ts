import type { XpBooster } from "@openfront/shared/ApiSchemas";
import {
  html,
  LitElement,
  nothing,
  type PropertyValues,
  TemplateResult,
} from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { translateText } from "../../Utils";
import { activateBooster, refreshBoosters } from "../../XpBoosterActivation";
import {
  type BoosterKind,
  boosterKind,
  boosterKinds,
  boosterMultiplierText,
  showsActivated,
} from "../../XpBoostersApi";

// What the section says under the boosters after an activation:
// - failed: the activation itself failed (a 5xx, a timeout, a bad answer);
// - refresh_failed: the activation was refused as stale (already activated,
//   or gone) and the profile that would show what's true didn't load;
// - signed_out: there's no session to activate with.
type Notice = "failed" | "refresh_failed" | "signed_out";

// Each kind's words: an XP booster counts matches, a Caps booster wins.
const KIND_TEXT: Record<
  BoosterKind,
  { name: string; explainer: string; active: string }
> = {
  xp: {
    name: "xp_booster.kind_xp",
    explainer: "xp_booster.explainer",
    active: "xp_booster.active",
  },
  caps: {
    name: "xp_booster.kind_caps",
    explainer: "xp_booster.caps_explainer",
    active: "xp_booster.caps_active",
  },
};

// Each kind's colours: XP in the brand blues, Caps in the amber Caps wear
// elsewhere.
const KIND_STYLE: Record<
  BoosterKind,
  { activeBox: string; accentText: string; button: string }
> = {
  xp: {
    activeBox: "border-malibu-blue/40 bg-malibu-blue/10",
    accentText: "text-aquarius",
    button: "bg-malibu-blue text-bright-white hover:bg-aquarius",
  },
  caps: {
    activeBox: "border-amber-400/40 bg-amber-400/10",
    accentText: "text-amber-300",
    button: "bg-amber-400 text-black hover:bg-amber-300",
  },
};

/** "3 matches" for an XP booster, "3 wins" for a Caps one. */
function sizeText(kind: BoosterKind, size: number): string {
  return kind === "caps"
    ? translateText("xp_booster.caps_size", { wins: size })
    : translateText("xp_booster.size", { matches: size });
}

/**
 * The Inventory's boosters, a block per kind (XP, then Caps): the one in
 * force with what it has left, the queue behind it, and the unused ones with
 * an Activate button. One of each kind can run at once. Renders nothing for
 * a player with no boosters, or while the API has boosters off (`boosters`
 * undefined).
 */
@customElement("inventory-boosters")
export class InventoryBoosters extends LitElement {
  @property({ attribute: false }) boosters: readonly XpBooster[] | undefined;

  // The booster being activated, while its request runs.
  @state() private busyId: string | null = null;
  @state() private notice: Notice | null = null;
  // The booster a "failed" notice is about.
  private failedId: string | null = null;
  // The list the last activation returned, shown until the next profile
  // arrives: the activation's own answer, so the section is right even if
  // the profile refresh after it fails.
  @state() private activated: readonly XpBooster[] | null = null;

  createRenderRoot() {
    return this;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (!changed.has("boosters")) return;
    // A newer profile supersedes the activation's answer.
    this.activated = null;
    // And what it shows answers the notice: a profile loaded, so the session
    // is there and the refresh worked. A failed activation's notice stays
    // only while that booster is still waiting to be activated.
    if (!this.stillUnused(this.boosters ?? [])) this.clearNotice();
  }

  private clearNotice(): void {
    this.notice = null;
    this.failedId = null;
  }

  private async activate(booster: XpBooster): Promise<void> {
    if (this.busyId !== null) return;
    this.busyId = booster.id;
    this.clearNotice();
    // An answer for another account (a sign-out, another tab's sign-in) is
    // dropped, not shown.
    const result = await activateBooster(booster.id);
    if (result.kind === "stale") {
      this.busyId = null;
      return;
    }
    if (result.kind === "signed_out") {
      this.notice = "signed_out";
      this.busyId = null;
      return;
    }
    if (result.kind === "error") {
      this.notice = "failed";
      this.failedId = booster.id;
    }
    // If the refresh below fails, this section still shows the activation's
    // own answer, unless a newer profile arrived while it ran.
    if (result.kind === "ok" && !showsActivated(this.boosters, booster.id)) {
      this.activated = result.boosters;
    }
    // The rest of the page (the lobby badge) reads boosters from /users/@me,
    // so refresh it for everyone, whatever the answer was: a refusal means
    // what we were showing is stale. Refused with nothing newer to show, the
    // Activate button would come back as it was, so say so and offer the
    // refresh again.
    await this.refresh(result.kind === "refused");
    this.busyId = null;
  }

  private async retryRefresh(): Promise<void> {
    if (this.busyId !== null) return;
    this.busyId = "refresh";
    this.clearNotice();
    await this.refresh(true);
    this.busyId = null;
  }

  /**
   * Refreshes /users/@me for the page and shows the list that refresh
   * loaded (see refreshBoosters). `noticeOnFailure` says whether a failed
   * refresh leaves the section stale enough to say so.
   */
  private async refresh(noticeOnFailure: boolean): Promise<void> {
    // What the section showed: if a newer profile arrives while this runs,
    // it already answers both the list and the notice.
    const shown = this.boosters;
    const fresh = await refreshBoosters();
    if (this.boosters !== shown || fresh.kind === "stale") return;
    if (fresh.kind === "failed") {
      if (noticeOnFailure) this.notice = "refresh_failed";
      return;
    }
    this.activated = fresh.boosters;
    // The notice as a newer profile would leave it: a failure stays only
    // while its booster is still waiting to be activated.
    if (!this.stillUnused(fresh.boosters)) this.clearNotice();
  }

  private stillUnused(list: readonly XpBooster[]): boolean {
    return (
      this.notice === "failed" &&
      list.some((b) => b.id === this.failedId && b.state === "unused")
    );
  }

  render(): TemplateResult | typeof nothing {
    const all = this.activated ?? this.boosters ?? [];
    // Kinds this client doesn't know yet are left out altogether.
    const boosters = all.filter((b) => boosterKind(b) !== null);
    if (boosters.length === 0) return nothing;

    return html`<section
      data-inventory-boosters
      class="flex flex-col gap-3 rounded-xl border border-white/10 bg-white/5 p-3"
    >
      <div class="flex flex-wrap items-baseline gap-2">
        <h2 class="text-lg font-black uppercase tracking-wider text-white">
          ${translateText("xp_booster.heading")}
        </h2>
        <span class="text-sm text-white/50"
          >${translateText("xp_booster.owned", { count: boosters.length })}</span
        >
      </div>
      <div class="grid gap-3 md:auto-cols-fr md:grid-flow-col md:gap-6">
        ${boosterKinds(boosters).map((kind) =>
          this.renderKind(
            kind,
            boosters.filter((b) => b.kind === kind),
          ),
        )}
      </div>
      ${this.renderNotice()}
    </section>`;
  }

  /** One kind's boosters: what it does, the active one, its queue, unused. */
  private renderKind(
    kind: BoosterKind,
    boosters: readonly XpBooster[],
  ): TemplateResult {
    const text = KIND_TEXT[kind];
    const active = boosters.find((b) => b.state === "active") ?? null;
    const queued = boosters.filter((b) => b.state === "queued");
    const unused = boosters.filter((b) => b.state === "unused");
    return html`<div data-booster-kind=${kind} class="flex flex-col gap-2">
      <p data-booster-explainer=${kind} class="text-sm text-white/60">
        ${translateText(text.explainer)}
      </p>
      ${active ? this.renderActive(active, kind) : nothing}
      ${
        queued.length > 0
          ? html`<div data-booster-queue=${kind} class="text-sm text-white/70">
              ${translateText("xp_booster.queued", {
                list: queued
                  .map((b) => sizeText(kind, b.chargesTotal))
                  .join(", "),
              })}
            </div>`
          : nothing
      }
      ${
        unused.length > 0
          ? html`<div class="flex flex-wrap gap-2">
              ${unused.map((b) => this.renderUnused(b, kind, active !== null))}
            </div>`
          : nothing
      }
    </div>`;
  }

  private renderNotice(): TemplateResult | typeof nothing {
    switch (this.notice) {
      case null:
        return nothing;
      case "failed":
        return html`<p data-booster-error class="text-sm text-red-300">
          ${translateText("xp_booster.activate_failed")}
        </p>`;
      case "signed_out":
        return html`<p data-booster-signed-out class="text-sm text-red-300">
          ${translateText("xp_booster.activate_signed_out")}
        </p>`;
      case "refresh_failed":
        return html`<div
          data-booster-refresh-failed
          class="flex flex-wrap items-center gap-2 text-sm text-red-300"
        >
          <span>${translateText("xp_booster.refresh_failed")}</span>
          <button
            data-booster-retry
            class="rounded-md border border-white/20 px-2 py-0.5 text-xs font-bold text-white hover:bg-white/10 disabled:opacity-50"
            ?disabled=${this.busyId !== null}
            @click=${() => void this.retryRefresh()}
          >
            ${translateText("xp_booster.retry")}
          </button>
        </div>`;
    }
  }

  private renderActive(b: XpBooster, kind: BoosterKind): TemplateResult {
    const style = KIND_STYLE[kind];
    return html`<div
      data-booster-active=${kind}
      class="flex items-center gap-3 rounded-lg border px-3 py-2 ${style.activeBox}"
    >
      <span class="text-lg font-black italic ${style.accentText}"
        >${boosterMultiplierText(b.multiplierPermille)}</span
      >
      <span class="text-sm font-bold text-white"
        >${translateText(KIND_TEXT[kind].active, {
          left: b.chargesLeft,
          total: b.chargesTotal,
        })}</span
      >
    </div>`;
  }

  private renderUnused(
    b: XpBooster,
    kind: BoosterKind,
    hasActive: boolean,
  ): TemplateResult {
    const busy = this.busyId === b.id;
    return html`<div
      data-booster-unused=${b.id}
      class="flex items-center gap-3 rounded-lg border border-white/10 bg-black/20 px-3 py-2"
    >
      <div class="flex flex-col">
        <span class="text-sm font-black italic text-white"
          >${boosterMultiplierText(b.multiplierPermille)}
          ${translateText(KIND_TEXT[kind].name)}</span
        >
        <span class="text-xs text-white/60"
          >${sizeText(kind, b.chargesTotal)}</span
        >
      </div>
      <button
        type="button"
        data-booster-activate=${b.id}
        ?disabled=${this.busyId !== null}
        title=${translateText("xp_booster.activate_note")}
        class="rounded-md px-3 py-1 text-xs font-bold uppercase disabled:cursor-not-allowed disabled:opacity-50 ${KIND_STYLE[kind].button}"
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
