import type { UserMeResponse, XpBooster } from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing, svg, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { isDesktopShell } from "../DesktopShell";
import { lastUserMeResponse } from "../UserMeBroadcast";
import { prefersReducedMotion } from "../utilities/ReducedMotion";
import { translateText } from "../Utils";
import { activateBooster, refreshBoosters } from "../XpBoosterActivation";
import {
  BOOSTER_KINDS,
  type BoosterKind,
  boosterMultiplierText,
  showsActivated,
} from "../XpBoostersApi";
import {
  adCovers,
  clampOffset,
  currentPlacement,
  footerInset,
  onPlacement,
  type Placement,
  type Position,
  readPosition,
  savePosition,
  type Side,
  setPlacement,
  sideOf,
} from "./HomeXpBoosterPlacement";

// The card's angled corners, and the buttons'.
const CARD_CLIP =
  "polygon(14px 0, 100% 0, 100% calc(100% - 14px), calc(100% - 14px) 100%, 0 100%, 0 14px)";
const BUTTON_CLIP = "polygon(8px 0, 100% 0, calc(100% - 8px) 100%, 0 100%)";
// The same shapes mirrored, for the card on the left half of the window.
const CARD_CLIP_MIRRORED =
  "polygon(0 0, calc(100% - 14px) 0, 100% 14px, 100% 100%, 14px 100%, 0 calc(100% - 14px))";
const BUTTON_CLIP_MIRRORED =
  "polygon(0 0, calc(100% - 8px) 0, 100% 100%, 8px 100%)";
// Whether the player left the card open: on wider screens it starts folded
// to its ring.
const EXPANDED_KEY = "xpBoosterCardExpanded";
// The flip as it crosses the middle of the window.
const FLIP_MS = 260;
// A press that moves less than this is a click, not a drag.
const DRAG_THRESHOLD_PX = 5;
// Wide enough to float over the page (Tailwind's sm); narrower, it's in the
// page under the name and doesn't move.
const FLOATING_QUERY = "(min-width: 640px)";
// Its distance from the bottom until it's dragged (PlayPage's sm:bottom-20).
const DEFAULT_BOTTOM_PX = 80;
// How often to look for an ad over the card: ads load and swap on their own
// schedule, with nothing to listen for.
const AD_CHECK_MS = 1000;
// The picker is about 260px tall: above the card when it fits there.
const PICKER_ROOM_PX = 280;
// Kept clear around the picker: 8px from the card, 8px inside the window.
const PICKER_MARGIN_PX = 16;

// Each kind's words: an XP booster counts matches, a Caps booster wins.
const KIND_TEXT: Record<
  BoosterKind,
  {
    name: string;
    title: string;
    left: string;
    pickTitle: string;
    pickNote: string;
    unit: string;
    start: string;
  }
> = {
  xp: {
    name: "xp_booster.kind_xp",
    title: "xp_booster.home_title",
    left: "xp_booster.home_left",
    pickTitle: "xp_booster.home_pick_title",
    pickNote: "xp_booster.home_pick_note",
    unit: "xp_booster.home_matches",
    start: "xp_booster.home_start_size",
  },
  caps: {
    name: "xp_booster.kind_caps",
    title: "xp_booster.home_title_caps",
    left: "xp_booster.home_left_caps",
    pickTitle: "xp_booster.home_pick_title_caps",
    pickNote: "xp_booster.home_pick_note_caps",
    unit: "xp_booster.home_wins",
    start: "xp_booster.home_start_size_caps",
  },
};

// Each kind's colours: XP in the brand blues, Caps in the amber Caps wear
// elsewhere.
const KIND_STYLE: Record<
  BoosterKind,
  {
    lit: string;
    accent: string;
    button: string;
    tile: string;
    tileHover: string;
    dot: string;
  }
> = {
  xp: {
    lit: "stroke-aquarius",
    accent: "text-aquarius",
    button: "bg-malibu-blue text-bright-white hover:bg-aquarius",
    tile: "border-aquarius bg-malibu-blue/30",
    tileHover: "hover:border-aquarius/60",
    dot: "bg-aquarius",
  },
  caps: {
    lit: "stroke-amber-300",
    accent: "text-amber-300",
    button: "bg-amber-400 text-black hover:bg-amber-300",
    tile: "border-amber-300 bg-amber-400/20",
    tileHover: "hover:border-amber-300/60",
    dot: "bg-amber-300",
  },
};

// One row of the card: a kind the player has running or ready to start.
interface Row {
  kind: BoosterKind;
  active: XpBooster | null;
  unused: XpBooster[];
  // Unused and queued boosters of this kind, behind the active one.
  waiting: number;
}

/**
 * The homepage's booster card, docked bottom-right on wider screens, in the
 * style of a shooter's XP token: a row per kind (Double XP, Double Caps),
 * each an emblem ringed by one segment per match (win, for Caps), lit for
 * each one left. A player holding unused boosters of a kind opens that
 * kind's token picker (one tile per size) and starts one; a booster can't be
 * turned off, which the picker says. One of each kind can run at once.
 * Renders nothing for a player with no boosters.
 */
// Whether the player last left the card open (folded until they open it).
function readExpanded(): boolean {
  try {
    return localStorage.getItem(EXPANDED_KEY) === "true";
  } catch {
    return false;
  }
}

@customElement("home-xp-booster")
export class HomeXpBooster extends LitElement {
  // "floating": the one in the corner (and, on phones, under the name).
  // "column": the stand-in under the game modes, shown only while an ad
  // covers the corner.
  @property() variant: "floating" | "column" = "floating";
  @state() private placement: Placement = currentPlacement();
  @state() private boosters: readonly XpBooster[] | undefined;
  // The kind whose picker is open, if any.
  @state() private pickingKind: BoosterKind | null = null;
  // The size picked in the picker, in matches.
  @state() private pickedSize: number | null = null;
  @state() private busy = false;
  // What the picker says after a Start: the activation failed, or there's no
  // session to activate with.
  // - error: the activation itself failed (a 5xx, a timeout, a bad answer);
  // - signed_out: there's no session to activate with;
  // - refresh_failed: it was refused as stale and the profile that would
  //   show what's true didn't load.
  @state() private failed: "error" | "signed_out" | "refresh_failed" | null =
    null;
  // The booster an "error" is about: it stays only while that one is unused.
  private failedId: string | null = null;
  @state() private expanded = readExpanded();
  // Null until the player drags it: then it stays where they put it.
  private position: Position | null = readPosition();
  // The picker opens below the card when it doesn't fit above and there's
  // more room below.
  @state() private pickerBelow = false;
  // The room on that side: a taller picker scrolls.
  @state() private pickerMaxHeight = 0;
  private drag: {
    pointerId: number;
    startX: number;
    startY: number;
    fromLeft: number;
    fromBottom: number;
    // Its own spot before the drag, which the footer may have raised it from.
    ownBottom: number;
    moved: boolean;
  } | null = null;
  // Set by a drag, so the click that ends it doesn't also open or close.
  private swallowClick = false;

  createRenderRoot() {
    return this;
  }

  private readonly onUserMe = (event: Event) => {
    this.apply((event as CustomEvent<UserMeResponse | false>).detail);
  };

  private stopPlacement: (() => void) | null = null;

  private readonly onPlacement = (next: Placement) => {
    this.placement = next;
  };

  private adTimer: ReturnType<typeof setInterval> | null = null;

  // The Steam app shows no ads, so there the corner is always free.
  private readonly checkAds = () => {
    if (this.variant !== "floating" || isDesktopShell() || !this.floating()) {
      setPlacement("corner");
      return;
    }
    const rect = this.getBoundingClientRect();
    if (rect.width === 0) return;
    setPlacement(adCovers(rect) ? "column" : "corner");
  };

  private readonly onResize = () => {
    // Crossing the phone width turns the mirroring on or off.
    this.requestUpdate();
    this.place();
    if (this.pickingKind !== null) this.placePicker();
    this.checkAds();
  };

  // The footer scrolls with the page and the card doesn't: keep the card
  // above it as it comes into view, and let it back down after.
  private readonly onFooterMoved = () => {
    if (!this.floating()) return;
    this.place();
    if (this.pickingKind !== null) this.placePicker();
  };

  // The footer also moves when the page above it grows or shrinks.
  private readonly pageSize =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(this.onFooterMoved);

  // As do a theme's snow and opening or closing a page: both are body classes.
  private readonly bodyClass = new MutationObserver(this.onFooterMoved);

  private floating(): boolean {
    // No matchMedia (an old embed, a test DOM): treat it as a phone.
    return window.matchMedia?.(FLOATING_QUERY).matches ?? false;
  }

  /**
   * Puts it where the player dragged it, kept inside the window and above
   * the footer.
   */
  private place(): void {
    if (this.variant !== "floating") return;
    // While an ad covers it, it keeps its spot (so it can tell when the ad
    // has gone) but isn't seen: the one under the game modes stands in.
    const covered = this.floating() && this.placement === "column";
    this.style.visibility = covered ? "hidden" : "";
    this.style.pointerEvents = covered ? "none" : "";
    if (!this.floating()) {
      this.style.removeProperty("left");
      this.style.removeProperty("right");
      this.style.removeProperty("bottom");
      return;
    }
    const { width, height } = this.getBoundingClientRect();
    const bottom = clampOffset(
      this.position?.bottom ?? DEFAULT_BOTTOM_PX,
      height,
      window.innerHeight,
      footerInset(),
    );
    this.style.bottom = `${bottom}px`;
    if (this.position === null) {
      this.style.removeProperty("left");
      this.style.removeProperty("right");
      return;
    }
    const x = `${clampOffset(this.position.x, width, window.innerWidth)}px`;
    // One side set, the other let go, so the card grows inwards.
    this.style.left = this.position.side === "left" ? x : "auto";
    this.style.right = this.position.side === "right" ? x : "auto";
  }

  /** The half of the window it's in: on the left it's drawn mirrored. */
  private side(): Side {
    return this.variant === "floating" && this.floating()
      ? (this.position?.side ?? "right")
      : "right";
  }

  /**
   * Turns the card over as it crosses the middle: it swings edge-on, its
   * mirrored side comes round. Skipped for players who turned motion down.
   */
  private flip(towards: Side): void {
    const face = this.firstElementChild;
    if (prefersReducedMotion() || !(face instanceof HTMLElement)) return;
    const from = towards === "left" ? 90 : -90;
    face.animate(
      [
        { transform: `perspective(700px) rotateY(${from}deg)`, opacity: 0.3 },
        { transform: "perspective(700px) rotateY(0deg)", opacity: 1 },
      ],
      { duration: FLIP_MS, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  }

  private readonly onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || !this.floating() || this.variant !== "floating") {
      return;
    }
    // The picker's own controls are for picking, not moving.
    if ((e.target as Element).closest("[data-home-xp-booster-picker]")) return;
    const rect = this.getBoundingClientRect();
    this.drag = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      fromLeft: rect.left,
      fromBottom: window.innerHeight - rect.bottom,
      ownBottom: this.position?.bottom ?? DEFAULT_BOTTOM_PX,
      moved: false,
    };
    // Followed on the window: a quick flick leaves the card before the
    // drag has started, and it would hear nothing after that.
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerUp);
  };

  private readonly onPointerMove = (e: PointerEvent) => {
    const drag = this.drag;
    if (drag === null || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      this.pickingKind = null;
      this.classList.add("cursor-grabbing");
    }
    const width = this.getBoundingClientRect().width;
    const left = drag.fromLeft + dx;
    const side = sideOf(left, width, window.innerWidth);
    const crossed = side !== this.side();
    this.position = {
      side,
      x: side === "left" ? left : window.innerWidth - left - width,
      bottom: drag.fromBottom - dy,
    };
    this.place();
    if (crossed) {
      this.requestUpdate();
      void this.updateComplete.then(() => this.flip(side));
    }
  };

  private readonly onPointerUp = (e: PointerEvent) => {
    const drag = this.drag;
    if (drag === null || e.pointerId !== drag.pointerId) return;
    this.drag = null;
    this.stopFollowing();
    if (!drag.moved) return;
    // The click (if any) comes straight after this pointerup; one that
    // ends off the card never comes, so don't wait for it.
    this.swallowClick = true;
    setTimeout(() => {
      this.swallowClick = false;
    }, 0);
    this.classList.remove("cursor-grabbing");
    // Save where it actually ended up, after keeping it on screen.
    const rect = this.getBoundingClientRect();
    const side = this.position?.side ?? "right";
    const bottom = Math.round(window.innerHeight - rect.bottom);
    // Left resting on the footer, that height is the footer's doing: keep its
    // own spot if that's lower, to go back to once the footer has gone.
    const footer = footerInset();
    const lowest = clampOffset(0, rect.height, window.innerHeight, footer);
    const onFooter = footer > 0 && bottom <= lowest + DRAG_THRESHOLD_PX;
    this.position = {
      side,
      x: Math.round(
        side === "left" ? rect.left : window.innerWidth - rect.right,
      ),
      bottom: onFooter ? Math.min(drag.ownBottom, bottom) : bottom,
    };
    savePosition(this.position);
    this.place();
  };

  private stopFollowing(): void {
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
  }

  private readonly onClickCapture = (e: MouseEvent) => {
    if (!this.swallowClick) return;
    this.swallowClick = false;
    e.stopPropagation();
    e.preventDefault();
  };
  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("userMeResponse", this.onUserMe);
    this.stopPlacement = onPlacement(this.onPlacement);
    this.placement = currentPlacement();
    if (this.variant === "floating") {
      window.addEventListener("resize", this.onResize);
      window.addEventListener("scroll", this.onFooterMoved, { passive: true });
      this.pageSize?.observe(document.body);
      this.bodyClass.observe(document.body, { attributeFilter: ["class"] });
      this.addEventListener("pointerdown", this.onPointerDown);
      this.addEventListener("click", this.onClickCapture, true);
      if (!isDesktopShell()) {
        this.adTimer = setInterval(this.checkAds, AD_CHECK_MS);
      }
    }
    const last = lastUserMeResponse();
    if (last !== null) this.apply(last.response);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("userMeResponse", this.onUserMe);
    this.stopPlacement?.();
    this.stopPlacement = null;
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("scroll", this.onFooterMoved);
    this.pageSize?.disconnect();
    this.bodyClass.disconnect();
    if (this.adTimer !== null) clearInterval(this.adTimer);
    this.adTimer = null;
    this.removeEventListener("pointerdown", this.onPointerDown);
    this.stopFollowing();
    this.removeEventListener("click", this.onClickCapture, true);
  }

  // Opening or closing the card changes its size: keep it on screen.
  protected updated(): void {
    this.place();
  }

  private apply(response: UserMeResponse | false): void {
    this.boosters = response === false ? undefined : response.player.xpBoosters;
    // A failed activation stays on screen (picker and all) while its
    // booster is still waiting: the refresh after it brings a profile too.
    if (this.errorStillTrue(this.boosters ?? [])) return;
    this.pickingKind = null;
    this.failed = null;
  }

  private errorStillTrue(list: readonly XpBooster[]): boolean {
    return (
      this.failed === "error" &&
      list.some((b) => b.id === this.failedId && b.state === "unused")
    );
  }

  private unused(kind: BoosterKind): XpBooster[] {
    return (this.boosters ?? []).filter(
      (b) => b.state === "unused" && b.kind === kind,
    );
  }

  /** The kinds to show, XP first: each running or ready to start. */
  private rows(): Row[] {
    const boosters = this.boosters ?? [];
    return BOOSTER_KINDS.flatMap((kind): Row[] => {
      const active =
        boosters.find((b) => b.state === "active" && b.kind === kind) ?? null;
      const unused = this.unused(kind);
      if (active === null && unused.length === 0) return [];
      const queued = boosters.filter(
        (b) => b.state === "queued" && b.kind === kind,
      ).length;
      return [{ kind, active, unused, waiting: unused.length + queued }];
    });
  }

  /** A kind's unused boosters by size, smallest first: one tile each. */
  private sizes(
    kind: BoosterKind,
  ): { size: number; count: number; first: XpBooster }[] {
    const bySize = new Map<number, XpBooster[]>();
    for (const b of this.unused(kind)) {
      const list = bySize.get(b.chargesTotal) ?? [];
      list.push(b);
      bySize.set(b.chargesTotal, list);
    }
    return [...bySize.entries()]
      .sort(([a], [b]) => a - b)
      .map(([size, list]) => ({ size, count: list.length, first: list[0] }));
  }

  private setExpanded(expanded: boolean): void {
    this.expanded = expanded;
    if (!expanded) this.pickingKind = null;
    try {
      localStorage.setItem(EXPANDED_KEY, String(expanded));
    } catch {
      // Storage blocked: it stays as chosen for this visit only.
    }
  }

  /** Picks the picker's side of the card, and how tall it can be there. */
  private placePicker(): void {
    const { top, bottom } = this.getBoundingClientRect();
    const below = window.innerHeight - bottom - footerInset();
    this.pickerBelow = top < PICKER_ROOM_PX && below > top;
    this.pickerMaxHeight = Math.max(
      0,
      (this.pickerBelow ? below : top) - PICKER_MARGIN_PX,
    );
  }

  private openPicker(kind: BoosterKind): void {
    this.placePicker();
    this.pickingKind = this.pickingKind === kind ? null : kind;
    this.failed = null;
    // The smallest by default, so short ones don't sit behind long ones.
    this.pickedSize = this.sizes(kind)[0]?.size ?? null;
  }

  /**
   * Starts a booster through the same flow as the Inventory section: an
   * answer for another account is dropped; otherwise the activation's own
   * list shows at once, and the list the refresh after it loaded replaces
   * it. Neither replaces a newer profile that arrived while it ran.
   */
  private async activate(booster: XpBooster): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.failed = null;
    const result = await activateBooster(booster.id);
    if (result.kind === "stale") {
      this.busy = false;
      return;
    }
    if (result.kind === "signed_out") {
      this.failed = "signed_out";
      this.busy = false;
      return;
    }
    if (result.kind === "error") {
      // A timeout may still have started it: the refresh below says.
      this.failed = "error";
      this.failedId = booster.id;
    }
    if (result.kind === "ok") this.pickingKind = null;
    if (result.kind === "ok" && !showsActivated(this.boosters, booster.id)) {
      this.boosters = result.boosters;
      // The other card too: if the refresh below fails, no broadcast tells
      // it, and an ad swapping the two would show the booster as unused.
      for (const card of document.querySelectorAll<HomeXpBooster>(
        "home-xp-booster",
      )) {
        card.boosters = result.boosters;
      }
    }
    // Everyone else (Inventory, the lobby pill) reads /users/@me, whatever
    // the answer was: a refusal means what was shown is stale.
    const shown = this.boosters;
    const fresh = await refreshBoosters();
    if (fresh.kind === "loaded" && this.boosters === shown) {
      this.boosters = fresh.boosters;
      if (!this.errorStillTrue(fresh.boosters)) this.failed = null;
      if (
        this.pickingKind !== null &&
        this.unused(this.pickingKind).length === 0
      ) {
        this.pickingKind = null;
      }
    } else if (
      fresh.kind === "failed" &&
      result.kind === "refused" &&
      this.boosters === shown
    ) {
      // Refused with nothing newer to show: Start would be refused again.
      this.failed = "refresh_failed";
    }
    this.busy = false;
  }

  render(): TemplateResult | typeof nothing {
    const rows = this.rows();
    if (rows.length === 0) return nothing;

    // The stand-in under the game modes: there only while an ad covers the
    // corner, and always open (it's in the page, not over it).
    if (this.variant === "column" && this.placement !== "column") {
      return nothing;
    }
    // Phones always show the card (it's in the page there, not over it).
    // Folded only where it floats: on phones it's always open.
    const collapsed =
      this.variant === "floating" && this.floating() && !this.expanded;
    // On the left half everything is drawn the other way round.
    const m = this.side() === "left";
    // A picker only for a kind with nothing running.
    const picking = rows.find(
      (r) => r.kind === this.pickingKind && r.active === null,
    );
    return html`<div
      class="relative flex w-full flex-col ${m ? "items-start" : "items-end"} ${
        collapsed ? "sm:w-auto" : "sm:w-88"
      }"
    >
      ${
        // Only with the card open: folded, it's the width of the ring.
        picking !== undefined && !collapsed
          ? this.renderPicker(picking.kind)
          : nothing
      }
      ${collapsed ? this.renderCollapsed(rows) : nothing}
      <div
        data-home-xp-booster
        class="relative w-full ${collapsed ? "sm:hidden" : ""} overflow-hidden border border-white/10 bg-surface"
        style="clip-path: ${m ? CARD_CLIP_MIRRORED : CARD_CLIP}"
      >
        ${
          this.variant === "floating"
            ? html`<button
                type="button"
                data-home-xp-booster-collapse
                aria-label=${translateText("xp_booster.home_collapse")}
                title=${translateText("xp_booster.home_collapse")}
                class="absolute ${
                  m ? "left-2" : "right-2"
                } top-1 z-10 hidden px-1 text-base leading-none text-dawn-blue hover:text-bright-white sm:block"
                @click=${() => this.setExpanded(false)}
              >
                –
              </button>`
            : nothing
        }
        ${rows.map((row, i) => this.renderRow(row, m, i > 0))}
      </div>
    </div>`;
  }

  /** One kind: its emblem, whether it's running, and Activate if not. */
  private renderRow(row: Row, m: boolean, divided: boolean): TemplateResult {
    const { kind, active, unused, waiting } = row;
    const text = KIND_TEXT[kind];
    const style = KIND_STYLE[kind];
    return html`<div
      data-home-xp-booster-row=${kind}
      class="relative flex ${m ? "flex-row-reverse pr-4" : "pl-4"} ${
        divided ? "border-t border-white/10" : ""
      } items-center gap-3 p-3"
    >
      ${this.renderEmblem(kind, active ?? unused[0], active)}
      <div
        class="flex min-w-0 flex-1 flex-col ${m ? "items-end text-right" : ""}"
      >
        <span
          class="text-[10px] font-bold uppercase tracking-[0.2em] ${style.accent}"
          >${
            active !== null
              ? translateText("xp_booster.home_status_active")
              : translateText("xp_booster.home_status_ready")
          }</span
        >
        <span
          class="whitespace-nowrap text-lg font-black uppercase italic leading-tight tracking-wide text-bright-white"
          >${translateText(
            // Not every XP booster is 2x: the feedback poll's is 1.1x.
            kind === "xp" && (active ?? unused[0]).multiplierPermille !== 2000
              ? "xp_booster.heading_one"
              : text.title,
          )}</span
        >
        <span class="text-xs text-dawn-blue"
          >${
            active !== null
              ? translateText(text.left, { left: active.chargesLeft })
              : translateText("xp_booster.home_ready", {
                  count: unused.length,
                })
          }${
            active !== null && waiting > 0
              ? html` ·
                ${translateText("xp_booster.home_waiting", {
                  count: waiting,
                })}`
              : nothing
          }</span
        >
      </div>
      ${
        active === null
          ? html`<button
              type="button"
              data-home-xp-booster-activate=${kind}
              class="shrink-0 px-4 py-2 text-xs font-black uppercase tracking-wider transition-colors disabled:opacity-50 ${style.button}"
              style="clip-path: ${m ? BUTTON_CLIP_MIRRORED : BUTTON_CLIP}"
              ?disabled=${this.busy}
              @click=${() => this.openPicker(kind)}
            >
              ${translateText("xp_booster.activate")}
            </button>`
          : nothing
      }
    </div>`;
  }

  /**
   * The card folded to its rings, one per kind: click to open it. A dot
   * shows while a kind has a booster ready to start and none running.
   */
  private renderCollapsed(rows: Row[]): TemplateResult {
    const label = translateText("xp_booster.home_expand");
    // The dot sits on the corner facing into the page.
    const m = this.side() === "left";
    const ready = rows.find((r) => r.active === null);
    return html`<button
      type="button"
      data-home-xp-booster-expand
      aria-label=${label}
      title=${label}
      class="relative hidden rounded-full border border-white/10 bg-surface p-1 transition-colors hover:border-aquarius sm:block"
      @click=${() => this.setExpanded(true)}
    >
      <span class="flex ${m ? "flex-row-reverse" : ""} gap-1"
        >${rows.map((r) =>
          this.renderEmblem(r.kind, r.active ?? r.unused[0], r.active),
        )}</span
      >
      ${
        ready !== undefined
          ? html`<span
              data-home-xp-booster-dot
              class="absolute ${m ? "left-1" : "right-1"} top-1 size-3 rounded-full border-2 border-surface ${
                KIND_STYLE[ready.kind].dot
              }"
            ></span>`
          : nothing
      }
    </button>`;
  }

  /**
   * The multiplier, ringed by one segment per match (win, for Caps) of the
   * booster shown: lit for each one left (all of them before it starts).
   */
  private renderEmblem(
    kind: BoosterKind,
    booster: XpBooster,
    active: XpBooster | null,
  ): TemplateResult {
    const total = booster.chargesTotal;
    const left = active?.chargesLeft ?? total;
    const r = 27;
    const circumference = 2 * Math.PI * r;
    const step = circumference / total;
    const gap = total > 1 ? Math.min(4, step * 0.3) : 0;
    const style = KIND_STYLE[kind];
    return html`<div
      data-home-xp-booster-emblem=${kind}
      class="relative size-16 shrink-0"
    >
      <svg viewBox="0 0 64 64" class="absolute inset-0 -rotate-90">
        ${Array.from(
          { length: total },
          (_, i) => svg`<circle
            cx="32"
            cy="32"
            r=${r}
            fill="none"
            stroke-width="3.5"
            class=${i < left ? style.lit : "stroke-white/15"}
            stroke-dasharray="${step - gap} ${circumference - step + gap}"
            stroke-dashoffset=${-i * step}
          ></circle>`,
        )}
      </svg>
      <div
        class="absolute inset-0 flex flex-col items-center justify-center text-bright-white"
      >
        <span class="text-xl font-black italic leading-none"
          >${boosterMultiplierText(booster.multiplierPermille)}</span
        >
        <span
          class="text-[10px] font-black uppercase leading-none tracking-wider ${style.accent}"
          >${translateText(KIND_TEXT[kind].name)}</span
        >
      </div>
    </div>`;
  }

  // Above the card: it sits at the bottom of the screen.
  private renderPicker(kind: BoosterKind): TemplateResult {
    const sizes = this.sizes(kind);
    const picked = sizes.find((s) => s.size === this.pickedSize) ?? sizes[0];
    const m = this.side() === "left";
    const text = KIND_TEXT[kind];
    const style = KIND_STYLE[kind];
    return html`<div
      data-home-xp-booster-picker=${kind}
      class="absolute ${
        this.pickerBelow ? "top-full mt-2" : "bottom-full mb-2"
      } ${m ? "left-0" : "right-0"} z-10 w-full overflow-x-hidden overflow-y-auto overscroll-contain border border-white/10 bg-surface"
      style="clip-path: ${m ? CARD_CLIP_MIRRORED : CARD_CLIP}; max-height: ${this.pickerMaxHeight}px"
    >
      <div
        class="flex items-center justify-between border-b border-white/10 bg-white/5 px-4 py-2"
      >
        <span
          class="text-sm font-black uppercase italic tracking-wider text-bright-white"
          >${translateText(text.pickTitle)}</span
        >
        <button
          type="button"
          aria-label=${translateText("xp_booster.home_cancel")}
          class="text-lg leading-none text-bright-white/80 hover:text-bright-white"
          ?disabled=${this.busy}
          @click=${() => {
            this.pickingKind = null;
          }}
        >
          ×
        </button>
      </div>
      <div class="flex flex-col gap-3 p-3">
        <div class="grid grid-cols-3 gap-2">
          ${sizes.map((s) => {
            const selected = s.size === picked?.size;
            return html`<button
              type="button"
              data-home-xp-booster-size=${s.size}
              class="relative flex flex-col items-center gap-0.5 border px-2 py-2 transition-colors ${
                selected
                  ? style.tile
                  : `border-white/10 bg-white/5 ${style.tileHover}`
              }"
              ?disabled=${this.busy}
              @click=${() => {
                this.pickedSize = s.size;
              }}
            >
              <span
                class="text-2xl font-black italic leading-none text-bright-white"
                >${s.size}</span
              >
              <span class="text-[10px] font-bold uppercase text-dawn-blue"
                >${translateText(text.unit, { count: s.size })}</span
              >
              <span
                class="absolute right-1 top-0.5 text-[10px] font-bold ${style.accent}"
                >×${s.count}</span
              >
            </button>`;
          })}
        </div>
        <p class="text-xs text-dawn-blue">
          ${
            this.failed !== null
              ? html`<span class="text-red-300"
                  >${translateText(
                    this.failed === "signed_out"
                      ? "xp_booster.activate_signed_out"
                      : this.failed === "refresh_failed"
                        ? "xp_booster.refresh_failed"
                        : "xp_booster.activate_failed",
                  )}</span
                >`
              : translateText(text.pickNote)
          }
        </p>
        <button
          type="button"
          data-home-xp-booster-start
          class="py-2.5 text-sm font-black uppercase italic tracking-wider transition-colors disabled:opacity-50 ${style.button}"
          style="clip-path: ${m ? BUTTON_CLIP_MIRRORED : BUTTON_CLIP}"
          ?disabled=${this.busy || picked === undefined}
          @click=${() => picked && void this.activate(picked.first)}
        >
          ${
            this.busy
              ? translateText("xp_booster.activating")
              : translateText(text.start, { count: picked?.size ?? 0 })
          }
        </button>
      </div>
    </div>`;
  }
}
