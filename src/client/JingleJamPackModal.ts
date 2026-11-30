import type { JingleJamPackTier } from "@openfront/shared/ApiSchemas";
import { html, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { BaseModal } from "./components/BaseModal";
import { modalHeader } from "./components/ui/ModalHeader";
import { formatPackGbp } from "./JingleJamFeed";
import {
  getMyPackRewards,
  type MyPackRewardsResult,
  type PackTierId,
  startPackRelay,
} from "./JingleJamRelay";
import { translateText } from "./Utils";

type Status = { kind: "loading" } | MyPackRewardsResult;
type Notice =
  | "pack_error_unavailable"
  | "pack_error_tiltify"
  | "pack_error_too_many"
  | "pack_error_failed";

const TIER_ORDER: PackTierId[] = ["pattern", "title", "bundle"];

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
  // A later load supersedes an answer still in flight.
  private request = 0;
  // Bumped on every open and close, so a Donate still waiting on the API when the
  // modal closes or reopens doesn't write into the next session.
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
  }

  private onFocus = () => {
    if (this.status.kind !== "signed_out") void this.load();
  };

  private onSessionChange = () => this.reset();

  // Starts over as if just opened, so nothing the previous account saw stays on
  // screen. From loading, not the last answer: a failed lookup would keep another
  // account's tiers, as load() does on focus. A tab already open still gets its link.
  private reset(): void {
    this.session++;
    this.busy = null;
    this.notice = null;
    this.blockedUrl = null;
    this.status = { kind: "loading" };
    void this.load();
  }

  private async load(): Promise<void> {
    const request = ++this.request;
    const result = await getMyPackRewards();
    if (request !== this.request) return;
    // A failed re-check says nothing new: keep what the last good answer showed, or
    // a tier already received or processing would offer Donate again.
    if (result.kind === "error" && this.status.kind === "ok") return;
    this.status = result;
  }

  private async donate(tier: PackTierId): Promise<void> {
    if (this.busy !== null) return;
    // Opened inside the click, so popup blockers allow it, and pointed at Tiltify once
    // the API answers. Cut off from this page before it goes anywhere.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    const session = this.session;
    this.busy = tier;
    this.notice = null;
    this.blockedUrl = null;
    const result = await startPackRelay(tier);
    const current = session === this.session;
    if (current) this.busy = null;
    if (result.kind === "ok") {
      if (tab && !tab.closed) {
        tab.location.href = result.url;
      } else if (current) {
        this.blockedUrl = result.url;
      }
      return;
    }
    tab?.close();
    if (!current) return;
    switch (result.kind) {
      case "signed_out":
        // A focus re-check still in flight must not bring Donate back.
        this.request++;
        this.status = { kind: "signed_out" };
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

  private signIn(): void {
    this.close();
    window.showPage?.("page-account");
  }

  // Opened from the lobby tracker: the lobby is the page showing, and leaving it for
  // the account page would close it and leave the lobby, so there's no button there.
  private inLobby(): boolean {
    return ["join-lobby-modal", "host-lobby-modal"].some((tag) => {
      const el = document.querySelector(tag) as
        | (Element & { isOpen?: () => boolean })
        | null;
      return el?.isOpen?.() === true;
    });
  }

  protected renderBody() {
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
        <p
          class="jj-pack-note rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-white/60"
        >
          ${translateText("jingle_jam.pack_note")}
        </p>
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
    let action: TemplateResult;
    if (received) {
      action = html`<span
        class="jj-pack-received shrink-0 rounded-sm bg-emerald-400/90 px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-surface"
        >${translateText("jingle_jam.pack_received")}</span
      >`;
    } else if (pending) {
      // Donated, not granted yet: no second Donate while the webhook is on its way.
      action = html`<span
        class="jj-pack-pending shrink-0 rounded-sm border border-cyber-yellow/60 px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-cyber-yellow"
        >${translateText("jingle_jam.pack_pending")}</span
      >`;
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
      class="jj-pack-tier flex items-center gap-3 rounded-lg border px-3 py-2.5 ${
        received
          ? "border-emerald-400/40 bg-emerald-400/[0.06]"
          : "border-white/10 bg-white/[0.04]"
      }"
      data-tier="${t.id}"
    >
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
    </li>`;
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
