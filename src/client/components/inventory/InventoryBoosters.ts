import type { XpBooster } from "@openfront/shared/ApiSchemas";
import {
  html,
  LitElement,
  nothing,
  type PropertyValues,
  TemplateResult,
} from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { currentPublicId, currentSessionSub, isOtherSession } from "../../Auth";
import { broadcastFreshUserMe } from "../../Cosmetics";
import { translateText } from "../../Utils";
import { activateXpBooster, boosterMultiplierText } from "../../XpBoostersApi";

// Bumped on every sign-in and sign-out: an activation answer that arrives
// after one belongs to a session that is gone.
let sessionGeneration = 0;
if (typeof document !== "undefined") {
  const bump = () => {
    sessionGeneration++;
  };
  document.addEventListener("session-reauth", bump);
  document.addEventListener("session-cleared", bump);
}

// What the section says under the boosters after an activation:
// - failed: the activation itself failed (a 5xx, a timeout, a bad answer);
// - refresh_failed: the activation was refused as stale (already activated,
//   or gone) and the profile that would show what's true didn't load;
// - signed_out: there's no session to activate with.
type Notice = "failed" | "refresh_failed" | "signed_out";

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
    // The account the request is made for: an answer for another one (a
    // sign-out, another tab's sign-in) is dropped, not shown.
    const session = sessionGeneration;
    const sub = currentSessionSub();
    const publicId = currentPublicId();
    const result = await activateXpBooster(booster.id);
    const signedInAs = currentPublicId();
    const sameAccount =
      session === sessionGeneration &&
      !(sub !== null && isOtherSession(sub)) &&
      !(publicId !== null && signedInAs !== null && signedInAs !== publicId);
    if (!sameAccount) {
      this.busyId = null;
      return;
    }
    if (result.status === "signed_out") {
      this.notice = "signed_out";
      this.busyId = null;
      return;
    }
    if (result.status === "error") {
      this.notice = "failed";
      this.failedId = booster.id;
    }
    // If the refresh below fails, this section still shows the activation's
    // own answer.
    if (result.status === "ok") this.activated = result.data.boosters;
    // The rest of the page (the lobby badge) reads boosters from /users/@me,
    // so refresh it for everyone, whatever the answer was: a conflict or a
    // 404 means what we were showing is stale. Refused as stale with nothing
    // newer to show, the Activate button would come back as it was, so say
    // so and offer the refresh again.
    await this.refresh(
      result.status === "conflict" || result.status === "not_found",
    );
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
   * Refreshes /users/@me for the page and shows what that refresh loaded.
   * Its profile isn't always broadcast (a newer refresh owns the broadcast,
   * even one that then fails), so the section shows the profile itself
   * rather than waiting for `boosters`. `noticeOnFailure` says whether a
   * failed refresh leaves the section stale enough to say so.
   */
  private async refresh(noticeOnFailure: boolean): Promise<void> {
    const session = sessionGeneration;
    const sub = currentSessionSub();
    // What the section showed: if a newer profile arrives while this runs,
    // it already answers both the list and the notice.
    const shown = this.boosters;
    const fresh = await broadcastFreshUserMe();
    if (this.boosters !== shown) return;
    if (fresh === false) {
      if (noticeOnFailure) this.notice = "refresh_failed";
      return;
    }
    // A profile read for another account (a sign-out, another tab's
    // sign-in) is never shown here.
    const signedInAs = currentPublicId();
    if (
      session !== sessionGeneration ||
      (sub !== null && isOtherSession(sub)) ||
      (signedInAs !== null && fresh.player.publicId !== signedInAs)
    ) {
      return;
    }
    const list = fresh.player.xpBoosters ?? [];
    this.activated = list;
    // The notice as a newer profile would leave it: a failure stays only
    // while its booster is still waiting to be activated.
    if (!this.stillUnused(list)) this.clearNotice();
  }

  private stillUnused(list: readonly XpBooster[]): boolean {
    return (
      this.notice === "failed" &&
      list.some((b) => b.id === this.failedId && b.state === "unused")
    );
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
      ${this.renderNotice()}
    </section>`;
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
