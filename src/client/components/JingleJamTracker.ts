import type { JingleJamFeed } from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  formatGbp,
  JINGLE_JAM_OFF,
  jingleJamAllowedHere,
  jingleJamFeed,
  matchPercent,
} from "../JingleJamFeed";
import { translateText } from "../Utils";
import {
  donateLink,
  hasMatch,
  jingleJamBar,
  jingleJamEventLogo,
  jingleJamLogo,
  packButton,
  packStatement,
} from "./JingleJamBanner";

// One compact row at the top of the join and host lobby modals: the total, the match
// bar and Donate. It reads the same poller as the homepage banner, which keeps going
// through the lobby wait and stops when the game starts.
@customElement("jj-tracker")
export class JingleJamTracker extends LitElement {
  @state() private feed: JingleJamFeed = JINGLE_JAM_OFF;
  private unsubscribe: (() => void) | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.syncHost();
    if (!jingleJamAllowedHere()) return;
    this.unsubscribe = jingleJamFeed.subscribe((feed) => {
      this.feed = feed;
      this.syncHost();
    });
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  // No box at all while off, so the modal's spacing is unchanged.
  private syncHost() {
    this.style.display = this.feed.mode === "off" ? "none" : "block";
  }

  render() {
    const feed = this.feed;
    if (feed.mode === "off") return nothing;
    const t = feed.totals;
    let body;
    if (feed.mode === "ended") {
      body = html`<div class="text-[12.5px] text-white">
        ${
          t
            ? translateText("jingle_jam.thanks_short", {
                amount: formatGbp(t.raisedPence),
              })
            : translateText("jingle_jam.thanks")
        }
      </div>`;
    } else if (feed.mode === "live" && t) {
      body = html`<div class="text-[12.5px] leading-tight">
          ${
            t.approx
              ? html`<span class="text-white/60"
                  >${translateText("jingle_jam.approx")}</span
                >`
              : nothing
          }
          <b class="text-white text-sm font-black tabular-nums"
            >${formatGbp(t.raisedPence)}</b
          >
          <span class="text-white/65"
            >${translateText("jingle_jam.raised_for")}</span
          >
        </div>
        ${
          hasMatch(feed)
            ? html`<div
                class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5"
              >
                <div class="min-w-[96px] flex-1">
                  ${jingleJamBar(
                    matchPercent(t.matchPence, t.matchCapPence),
                    true,
                  )}
                </div>
                <span
                  class="whitespace-nowrap text-[11px] tabular-nums text-white/60"
                  >${translateText("jingle_jam.matched_short", {
                    matched: formatGbp(t.matchPence),
                    cap: formatGbp(t.matchCapPence),
                  })}</span
                >
              </div>`
            : nothing
        }`;
    } else {
      body = html`<div class="text-[12.5px] text-white">
        ${translateText("jingle_jam.tracker_static")}
      </div>`;
    }
    const pack = packButton(feed, "sm");
    return html`<div
      class="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-white/10 border-l-[3px] border-l-cyber-yellow bg-white/[0.03] px-3 py-2 sm:flex-nowrap"
      data-mode="${feed.mode}"
    >
      <!-- Phones: logo and buttons on top, the total full width below. -->
      <span class="hidden shrink-0 sm:contents"
        >${jingleJamEventLogo("sm")}</span
      >
      ${jingleJamLogo("sm")}
      <div
        class="order-last min-w-0 basis-full sm:order-none sm:basis-auto sm:flex-1"
      >
        ${body}
        <div class="mt-0.5 text-[10px] leading-snug text-white/45">
          ${translateText("jingle_jam.charity_line")}
        </div>
        ${packStatement(feed, "m-0 mt-0.5 text-[10px] leading-snug text-white/45")}
      </div>
      <span
        class="ml-auto flex shrink-0 items-center gap-2 sm:ml-0 ${
          // Two buttons don't fit beside the logo on a phone: they take their own
          // full-width row and split it.
          pack === nothing
            ? ""
            : "basis-full [&>*]:flex-1 sm:basis-auto sm:[&>*]:flex-none"
        }"
        >${feed.mode === "ended" ? nothing : donateLink(feed.donateUrl, "sm")}${pack}</span
      >
    </div>`;
  }
}
