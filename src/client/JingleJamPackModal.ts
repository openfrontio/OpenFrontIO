import type { JingleJamPackTier } from "@openfront/shared/ApiSchemas";
import { html, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { BaseModal } from "./components/BaseModal";
import { modalHeader } from "./components/ui/ModalHeader";
import { broadcastFreshUserMe } from "./Cosmetics";
import { isSteamShell } from "./DesktopShell";
import { formatPackGbp } from "./JingleJamFeed";
import {
  getMyPackRewards,
  isTiltifyDonateUrl,
  type MyPackRewardsResult,
  type PackTierId,
  startPackRelay,
} from "./JingleJamRelay";
import { openSignIn } from "./tracking/LoginTracking";
import { translateText } from "./Utils";

type Status = { kind: "loading" } | MyPackRewardsResult;
type Notice =
  | "pack_error_unavailable"
  | "pack_error_tiltify"
  | "pack_error_too_many"
  | "pack_error_failed";

const TIER_ORDER: PackTierId[] = ["pattern", "title", "bundle"];
const POLL_MS = 15_000;
const WAIT_MS = 30 * 60_000;

// How to get the GOSH Charity pack: the player picks a tier and donates from here. The
// API makes a Tiltify relay key for this player and tier and returns a donate link
// carrying it; Tiltify's webhook then names the key, so the API knows whom to grant.
// Opened from the Jingle Jam banner and lobby tracker, which only offer it where the
// packs are allowed (see packTiersOf).
@customElement("jj-pack-modal")
export class JingleJamPackModal extends BaseModal {
  @state() private tiers: JingleJamPackTier[] = [];
  @state() private status: Status = { kind: "loading" };
  @state() private busy: PackTierId | null = null;
  @state() private notice: Notice | null = null;
  // The donate link, when the browser blocked the tab we opened for it.
  @state() private blockedUrl: string | null = null;
  // Tiers donated to from this window since it opened, with the donate link and when
  // to stop checking for the grant. `known`: whether the tier was known not to be
  // received when Donate was clicked; until it is, a received answer can't be a
  // thank-you, because the donation may not have happened.
  @state() private waiting = new Map<
    PackTierId,
    { url: string; until: number; known: boolean }
  >();
  @state() private thanks: PackTierId | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  // A later load supersedes an answer still in flight.
  private request = 0;
  // Bumped on every open, close and session change. A Donate still waiting on the API
  // across one is dropped and its tab closed: nothing on screen would say which
  // account that link credits.
  private session = 0;

  protected modalConfig() {
    return { maxWidth: "520px" };
  }

  protected renderHeaderSlot() {
    return modalHeader({
      title: translateText("jingle_jam.pack_title"),
      onBack: () => this.close(),
      ariaLabel: translateText("common.back"),
    });
  }

  protected onOpen(args?: Record<string, unknown>): void {
    const tiers = (args?.tiers as JingleJamPackTier[] | undefined) ?? [];
    this.tiers = [...tiers].sort(
      (a, b) => TIER_ORDER.indexOf(a.id) - TIER_ORDER.indexOf(b.id),
    );
    this.reset();
    // Back from the Tiltify tab: check again, so a donation that has gone through
    // shows as pending or received without reopening.
    window.addEventListener("focus", this.onFocus);
    // Capture on window: session-reauth is dispatched on document and doesn't bubble.
    window.addEventListener("session-reauth", this.onSessionChange, {
      capture: true,
    });
    window.addEventListener("session-cleared", this.onSessionChange, {
      capture: true,
    });
  }

  protected onClose(): void {
    window.removeEventListener("focus", this.onFocus);
    window.removeEventListener("session-reauth", this.onSessionChange, {
      capture: true,
    });
    window.removeEventListener("session-cleared", this.onSessionChange, {
      capture: true,
    });
    this.request++;
    this.session++;
    this.stopWaiting();
  }

  private onFocus = () => {
    if (this.status.kind !== "signed_out") void this.load();
  };

  private onSessionChange = () => this.reset();

  // Starts over as if just opened, so nothing the previous account saw stays on
  // screen. From loading, not the last answer: a failed lookup would keep another
  // account's tiers, as load() does on focus.
  private reset(): void {
    this.session++;
    this.busy = null;
    this.notice = null;
    this.blockedUrl = null;
    this.thanks = null;
    this.stopWaiting();
    this.status = { kind: "loading" };
    void this.load();
  }

  private stopWaiting(): void {
    this.waiting = new Map();
    this.syncPoll();
  }

  private setWaiting(
    tier: PackTierId,
    url: string | null,
    known = false,
  ): void {
    const waiting = new Map(this.waiting);
    if (url === null) waiting.delete(tier);
    else {
      waiting.set(tier, {
        url,
        until: Date.now() + WAIT_MS,
        known,
      });
    }
    this.waiting = waiting;
    this.syncPoll();
  }

  private syncPoll(): void {
    if (this.waiting.size > 0 && this.poll === null) {
      this.poll = setInterval(this.onPoll, POLL_MS);
    } else if (this.waiting.size === 0 && this.poll !== null) {
      clearInterval(this.poll);
      this.poll = null;
    }
  }

  private onPoll = () => {
    const now = Date.now();
    const waiting = new Map([...this.waiting].filter(([, w]) => w.until > now));
    if (waiting.size !== this.waiting.size) {
      this.waiting = waiting;
      this.syncPoll();
    }
    if (waiting.size > 0) void this.load();
  };

  private async load(): Promise<void> {
    const request = ++this.request;
    const result = await getMyPackRewards();
    if (request !== this.request) return;
    // A failed re-check says nothing new: keep what the last good answer showed, or
    // a tier already received or processing would offer Donate again.
    if (result.kind === "error" && this.status.kind === "ok") return;
    this.status = result;
    if (result.kind === "signed_out") this.stopWaiting();
    if (result.kind === "ok") this.thankFor(result.received);
  }

  // Only for what was donated from this window: a tier already received when it
  // opened was never waiting.
  private thankFor(received: Set<PackTierId>): void {
    const got: PackTierId[] = [];
    let arrived = false;
    const waiting = new Map(this.waiting);
    for (const [t, w] of this.waiting) {
      if (!received.has(t)) {
        if (!w.known) waiting.set(t, { ...w, known: true });
      } else {
        waiting.delete(t);
        arrived = true;
        if (w.known) got.push(t);
      }
    }
    this.waiting = waiting;
    this.syncPoll();
    // The cached profile predates the grant, so the Inventory wouldn't show it.
    if (arrived) void broadcastFreshUserMe();
    if (got.length === 0) return;
    // Grants land in separate polls, so add to a thank-you still on screen.
    const all = new Set(got);
    if (this.thanks !== null) all.add(this.thanks);
    this.thanks =
      all.has("bundle") || (all.has("pattern") && all.has("title"))
        ? "bundle"
        : [...all][0];
  }

  private async donate(tier: PackTierId): Promise<void> {
    if (this.busy !== null) return;
    // On the web the tab is opened inside the click, so popup blockers allow it, and
    // pointed at Tiltify once the API answers. Cut off from this page before it goes
    // anywhere. The Steam shell sends only https links to the system browser and
    // refuses a blank window, so there the link is opened once it is known.
    const steam = isSteamShell();
    const tab = steam ? null : window.open("", "_blank");
    if (tab) tab.opener = null;
    const session = this.session;
    // Read at the click: a lookup landing during the relay call could show the tier
    // received when it wasn't known before.
    const known = this.status.kind === "ok";
    this.busy = tier;
    this.notice = null;
    this.blockedUrl = null;
    const result = await startPackRelay(tier);
    if (session !== this.session) {
      tab?.close();
      return;
    }
    this.busy = null;
    if (result.kind === "ok") {
      if (steam) {
        // Never a Window here: the shell denies every in-app window. The waiting
        // row below keeps a link to Tiltify in case the browser didn't come up.
        window.open(result.url, "_blank", "noopener,noreferrer");
      } else if (tab && !tab.closed) {
        tab.location.href = result.url;
      } else {
        this.blockedUrl = result.url;
      }
      this.setWaiting(tier, result.url, known);
      return;
    }
    tab?.close();
    switch (result.kind) {
      case "signed_out":
        // A focus re-check still in flight must not bring Donate back.
        this.request++;
        this.status = { kind: "signed_out" };
        this.stopWaiting();
        return;
      case "unavailable":
        this.notice = "pack_error_unavailable";
        return;
      case "tiltify":
        this.notice = "pack_error_tiltify";
        return;
      case "too_many":
        this.notice = "pack_error_too_many";
        return;
      default:
        this.notice = "pack_error_failed";
    }
  }

  private openInventory(): void {
    this.close();
    window.showPage?.("page-inventory");
  }

  private signIn(): void {
    this.close();
    openSignIn("jingle_jam");
  }

  // Opened from the lobby tracker: the lobby is the page showing, and leaving it for
  // another page would close it and leave the lobby, so there's no button there.
  private inLobby(): boolean {
    return ["join-lobby-modal", "host-lobby-modal"].some((tag) => {
      const el = document.querySelector(tag) as
        | (Element & { isOpen?: () => boolean })
        | null;
      return el?.isOpen?.() === true;
    });
  }

  protected updated(changed: Map<PropertyKey, unknown>): void {
    super.updated(changed);
    if (changed.has("thanks") && this.thanks !== null) {
      this.querySelector<HTMLElement>(".jj-pack-thanks h2")?.focus();
    }
  }

  protected renderBody() {
    if (this.thanks !== null) return this.renderThanks(this.thanks);
    const status = this.status;
    return html`
      <div class="flex flex-col gap-5 p-6 text-white">
        <p class="text-sm text-white/80">
          ${translateText("jingle_jam.pack_intro")}
        </p>
        ${status.kind === "signed_out" ? this.renderSignIn() : nothing}
        <ul
          class="jj-pack-tiers flex flex-col gap-2"
          data-state="${status.kind}"
          aria-busy="${status.kind === "loading" || this.busy !== null}"
        >
          ${this.tiers.map((t) => this.renderTier(t))}
        </ul>
        ${this.renderNotice()}
        <p class="jj-pack-statement m-0 text-xs leading-snug text-white/60">
          ${translateText("jingle_jam.charity_statement")}
        </p>
        <p
          class="jj-pack-note rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-white/60"
        >
          ${translateText("jingle_jam.pack_note")}
        </p>
      </div>
    `;
  }

  private renderThanks(tier: PackTierId): TemplateResult {
    return html`
      <div
        class="jj-pack-thanks flex flex-col items-center gap-4 p-6 text-center text-white"
        data-tier="${tier}"
      >
        <span
          class="flex size-12 items-center justify-center rounded-full bg-emerald-400/15 text-2xl text-emerald-400"
          aria-hidden="true"
          >✓</span
        >
        <h2 class="text-xl font-bold outline-none" tabindex="-1">
          ${translateText("jingle_jam.pack_thanks_heading")}
        </h2>
        <p class="text-sm text-white/85">
          ${translateText(`jingle_jam.pack_thanks_${tier}`)}
        </p>
        <p class="text-xs text-white/60">
          ${translateText(
            tier === "bundle"
              ? "jingle_jam.pack_thanks_inventory_both"
              : "jingle_jam.pack_thanks_inventory_one",
          )}
        </p>
        <div class="flex flex-wrap justify-center gap-2">
          ${
            this.inLobby()
              ? nothing
              : html`<button
                  type="button"
                  class="jj-pack-open-inventory rounded-lg bg-blue-600 px-5 py-2 text-sm font-bold uppercase tracking-wider text-white transition-colors hover:bg-blue-500 cursor-pointer"
                  @click=${() => this.openInventory()}
                >
                  ${translateText("jingle_jam.pack_open_inventory")}
                </button>`
          }
          <button
            type="button"
            class="jj-pack-done rounded-lg border border-white/20 px-5 py-2 text-sm font-bold uppercase tracking-wider text-white transition-colors hover:bg-white/10 cursor-pointer"
            @click=${() => (this.thanks = null)}
          >
            ${translateText("jingle_jam.pack_done")}
          </button>
        </div>
      </div>
    `;
  }

  private renderSignIn(): TemplateResult {
    const lobby = this.inLobby();
    return html`<div
      class="jj-pack-sign-in-box flex flex-col gap-2 rounded-xl border border-cyber-yellow/30 bg-cyber-yellow/[0.05] px-4 py-3"
    >
      <span class="text-sm text-white/80"
        >${translateText(
          lobby
            ? "jingle_jam.pack_sign_in_lobby"
            : "jingle_jam.pack_sign_in_prompt",
        )}</span
      >
      ${
        lobby
          ? nothing
          : html`<button
              type="button"
              class="jj-pack-sign-in self-start rounded-lg bg-blue-600 px-5 py-2 text-sm font-bold uppercase tracking-wider text-white transition-colors hover:bg-blue-500 cursor-pointer"
              @click=${() => this.signIn()}
            >
              ${translateText("main.sign_in")}
            </button>`
      }
    </div>`;
  }

  private renderTier(t: JingleJamPackTier): TemplateResult {
    const status = this.status;
    const received = status.kind === "ok" && status.received.has(t.id);
    const pending = status.kind === "ok" && status.pending.has(t.id);
    // Part of the bundle is already owned or on its way: it still has something new,
    // but say so before they pay for it.
    const partial =
      t.id === "bundle" &&
      status.kind === "ok" &&
      !received &&
      !pending &&
      (["pattern", "title"] as const).some(
        (h) => status.received.has(h) || status.pending.has(h),
      );
    const amount = formatPackGbp(t.amountPence);
    const name = translateText(`jingle_jam.pack_tier_${t.id}`);
    const waiting = this.waiting.get(t.id);
    let action: TemplateResult | typeof nothing = nothing;
    let progress: TemplateResult | typeof nothing = nothing;
    if (received) {
      action = html`<span
        class="jj-pack-received shrink-0 rounded-sm bg-emerald-400/90 px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-surface"
        >${translateText("jingle_jam.pack_received")}</span
      >`;
    } else if (pending) {
      // Donated, not granted yet: no second Donate while the webhook is on its way.
      progress = this.renderProgress("jj-pack-pending", "pack_confirming");
    } else if (waiting) {
      progress = html`${this.renderProgress("jj-pack-waiting", "pack_waiting")}
        <span class="flex flex-wrap gap-x-4 gap-y-1 pl-6 text-xs">
          ${
            isTiltifyDonateUrl(waiting.url)
              ? html`<a
                  href="${waiting.url}"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="jj-pack-reopen font-bold text-cyber-yellow underline"
                  aria-label="${translateText(
                    "jingle_jam.pack_open_tiltify_again_aria",
                    { tier: name },
                  )}"
                  >${translateText("jingle_jam.pack_open_tiltify_again")}</a
                >`
              : nothing
          }
          <button
            type="button"
            class="jj-pack-cancel text-white/60 underline hover:text-white cursor-pointer"
            aria-label="${translateText("jingle_jam.pack_cancel_waiting_aria", {
              tier: name,
            })}"
            @click=${() => this.setWaiting(t.id, null)}
          >
            ${translateText("common.cancel")}
          </button>
        </span>`;
    } else {
      const disabled =
        status.kind === "signed_out" ||
        status.kind === "loading" ||
        this.busy !== null;
      action = html`<button
        type="button"
        class="jj-pack-donate h-9 min-w-[124px] shrink-0 rounded-lg bg-[#e5484d] px-3 text-xs font-bold uppercase tracking-wider whitespace-nowrap text-white transition-colors hover:bg-[#f0595e] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
        aria-label="${translateText("jingle_jam.pack_donate_tier_aria", {
          amount,
          tier: name,
        })}"
        ?disabled=${disabled}
        @click=${() => void this.donate(t.id)}
      >
        ${translateText(
          this.busy === t.id
            ? "jingle_jam.pack_opening"
            : "jingle_jam.pack_donate_tier",
          { amount },
        )}
      </button>`;
    }
    return html`<li
      class="jj-pack-tier flex flex-col rounded-lg border px-3 py-2.5 ${
        received
          ? "border-emerald-400/40 bg-emerald-400/[0.06]"
          : "border-white/10 bg-white/[0.04]"
      }"
      data-tier="${t.id}"
    >
      <div class="flex items-center gap-3">
        <span class="min-w-0 flex-1 leading-tight">
          <b class="block text-sm"
            >${name}
            <span class="tabular-nums text-cyber-yellow">${amount}</span></b
          >
          <span class="text-xs text-white/60"
            >${translateText(`jingle_jam.pack_tier_${t.id}_desc`)}</span
          >
          ${
            partial
              ? html`<span
                  class="jj-pack-partial block text-xs text-cyber-yellow/90"
                  >${translateText("jingle_jam.pack_bundle_partial")}</span
                >`
              : nothing
          }
        </span>
        ${action}
      </div>
      <div aria-live="polite">
        ${
          progress === nothing
            ? nothing
            : html`<div class="mt-2 flex flex-col gap-1">${progress}</div>`
        }
      </div>
    </li>`;
  }

  private renderProgress(cls: string, key: string): TemplateResult {
    return html`<span
      class="${cls} flex items-center gap-2 text-sm text-cyber-yellow"
    >
      <span
        class="size-4 shrink-0 animate-spin rounded-full border-2 border-cyber-yellow/30 border-t-cyber-yellow"
        aria-hidden="true"
      ></span>
      ${translateText(`jingle_jam.${key}`)}
    </span>`;
  }

  private renderNotice(): TemplateResult | typeof nothing {
    if (this.blockedUrl) {
      return html`<div
        class="jj-pack-blocked flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-white/80"
        role="status"
      >
        <span>${translateText("jingle_jam.pack_popup_blocked")}</span>
        <a
          href="${this.blockedUrl}"
          target="_blank"
          rel="noopener noreferrer"
          class="font-bold text-cyber-yellow underline"
          @click=${() => (this.blockedUrl = null)}
          >${translateText("jingle_jam.pack_open_tiltify")}</a
        >
      </div>`;
    }
    const lines: string[] = [];
    if (this.notice) lines.push(translateText(`jingle_jam.${this.notice}`));
    if (this.status.kind === "error") {
      lines.push(translateText("jingle_jam.pack_status_error"));
    }
    if (lines.length === 0) return nothing;
    return html`<div
      class="jj-pack-notice flex flex-col gap-1 rounded-lg border border-red-400/40 bg-red-500/10 px-3 py-2 text-sm text-white/85"
      role="alert"
    >
      ${lines.map((l) => html`<span>${l}</span>`)}
    </div>`;
  }
}
