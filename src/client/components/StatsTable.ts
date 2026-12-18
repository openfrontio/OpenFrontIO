import { LitElement, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { TICKS_PER_SECOND } from "../hud/GameTicks";
import { keepPressKeysFromGame } from "../hud/HudKeys";
import { COLUMN_MEANING } from "../hud/layers/ColumnTooltip";
import {
  type ColumnAlignment,
  type ColumnDef,
  columnsFor,
} from "../hud/layers/lib/StatsColumns";
import "./OfIcon";
import { type ColumnId, type StatsTableKind } from "../StatsConstants";
import { UserSettings } from "../UserSettings";
import { prefersReducedMotion } from "../utilities/ReducedMotion";
import { translateText } from "../Utils";
import type { GameView } from "../view";
import { fitNames, type NameFitRule, textWidth } from "./NameFit";
import type { OfIconName } from "./OfIcon";
import {
  RankTrends,
  RefreshClock,
  RowMoves,
  type Trend,
} from "./StatsTableHistory";

/** What a player is to you, shown after their name. */
export type RowMark = "attack" | "traitor" | "ally" | "embargo" | "offline";

export interface StatsRow {
  key: string;
  name: string;
  clanTag?: string | null;
  /** The colour shown by the name, as a CSS colour. */
  color?: string;
  /** For a team: how many of its players are alive, out of how many. */
  alive?: { count: number; total: number };
  values: ReadonlyMap<ColumnId, number>;
  emphasized?: boolean;
  pinned?: boolean;
  /** At most two, most urgent first. */
  marks?: readonly RowMark[];
  /** How full the player's troops are, 0 to 1: draws the troop gauge. */
  troopFill?: number;
  onClick?: () => void;
}

/**
 * A row plus its rank (list-wide, not window-relative), which is not always
 * its place in the list: the order holds while a mouse moves on it.
 */
interface PlacedRow {
  row: StatsRow;
  position: number;
  leaving?: boolean;
}

/** An eliminated player's row closing at index `at` of the new list. */
interface LeavingRow {
  placed: PlacedRow;
  at: number;
}

/**
 * What the list draws: the row at index `index`, or a spacer `spacer` px
 * tall standing for the rows from index `from` that have no DOM.
 */
type ListItem =
  | { spacer: number; from: number }
  | { placed: PlacedRow; index: number };

/**
 * Your row and the rows held with it: the list's indexes from `from` to
 * before `to`, and the edge they rest on while their place is out of view.
 */
interface HeldBlock {
  from: number;
  to: number;
  edge: "top" | "bottom" | null;
  /** Ranked below the rows the list shows: a gap of ranks lies before it. */
  apart: boolean;
}

// Fallbacks cover the first render before measurement and jsdom (tests),
// which reports zero element sizes.
const FALLBACK_ROW_HEIGHT_PX = 24;
const FALLBACK_VIEWPORT_HEIGHT_PX = 180;
const OVERSCAN_ROWS = 4;
// When you rank below the rows the list shows, the row above yours is held
// with it on a list of this many rows or more, and the row below yours from
// NEIGHBOUR_BELOW_ROWS. So a short list keeps two of its top rows in view.
const NEIGHBOUR_ABOVE_ROWS = 4;
const NEIGHBOUR_BELOW_ROWS = 7;
// Rows the player chose may take this much of the window's height.
// In a window too short for that, they give way to it, down to one row:
// only Auto keeps its five-row floor.
// A phone on its side has the panel in a column at the left, clear of most
// of the map: the rows may fill it to its bottom (its own limit is the
// window less 80px, its bar and the header less 74px more than stats-rows
// counts).
const CHOSEN_ROWS_ROOM =
  "[--stats-room:50dvh] [--stats-floor:1] max-lg:landscape:[--stats-room:calc(100dvh-(4.625rem+var(--game-health-offset,0px))*var(--hud-zoom,1))]";
// Rows glide to a new rank. More rows in view than this changing place in
// one refresh is a reshuffle (early in a game most rows trade places every
// second): they snap. A row from further away glides the last few rows.
const GLIDE_MAX_ROWS = 4;
const GLIDE_MAX_DISTANCE = 3;
const GLIDE: KeyframeAnimationOptions = {
  duration: 160,
  easing: "cubic-bezier(0.22, 1, 0.36, 1)",
};
// A mouse on the list holds the rows in place while it aims, which takes
// about a second. One that has not moved for this long is parked there: the
// rows go to their places again.
const HOLD_STILL_MS = 3000;
// A longer gap between two refreshes, at normal speed, is a jump of the clock
// (a tab that slept; a replay says when it seeks): the rows did not move
// there, they are there.
const CLOCK_JUMP_TICKS = 30 * TICKS_PER_SECOND;
const TREND_LABEL: Record<Trend, string> = {
  up: "leaderboard.trend_up",
  down: "leaderboard.trend_down",
};
// What each table is called, by a screen reader and in the column menu.
export const TABLE_NAME: Record<StatsTableKind, string> = {
  player: "leaderboard.players_table",
  team: "leaderboard.teams_table",
};

type RowState = "me" | "mate" | "other";
type GaugeLevel = "ok" | "high" | "full";
// The troop gauge warns from these shares of a player's max troops.
const GAUGE_HIGH = 0.8;
const GAUGE_FULL = 0.95;

// Look. Sizes, colours, radii and spacing of each part live here, so a
// change of look is one edit. The templates below only hold structure.

// The table has no surface of its own: it sits on the panel. Scrollbars keep
// a fixed colour so they still show over the map at 0% HUD opacity.
// The narrowest phones drop the colour chips and their room.
// The name column fits the game's names (--stats-name-fit) from 1536px wide,
// and never grows past 100px below.
const TABLE =
  "relative mt-1 text-xs md:text-[13px] text-white max-[360px]:[--stats-chip:0px] [--stats-name:min(var(--stats-name-fit,100px),100px)] 2xl:[--stats-name:var(--stats-name-fit,10rem)]";
// How many names show whole (NameFit.ts). With few columns, room costs
// nothing: nearly all of them, at most as wide as before. From MANY_COLUMNS
// chosen columns the table is wide already: nine names in ten, and a lower
// cap in case they are all long.
const MANY_COLUMNS = 5;
const NAME_FIT: Record<"few" | "many", NameFitRule> = {
  few: { share: 0.99, min: 72, max: 153 },
  many: { share: 0.9, min: 72, max: 120 },
};
// Names are measured as drawn in other players' rows: 14px, medium.
const NAME_FONT_SIZE = 14;
const NAME_FONT_WEIGHT = 500;
// The name cell's room beside its text: its padding (3px a side) and rule.
const NAME_CELL_ROOM = 7;
// What follows a name in its cell, counted with it so it doesn't cut a name
// that fits. Marks come and go (an attack, an alliance), so every player's
// name gets room for one (ROW_MARK_BOX: 4px apart, 11px wide) and the column
// stays put. A team's count of players alive is always there: it is measured
// as at its widest, every player alive.
const NAME_MARK_ROOM = 15;
const ALIVE_FONT_SIZE = 11;
const ALIVE_ROOM = 4;
const SCROLLBAR =
  "[scrollbar-width:thin] [scrollbar-color:rgb(255_255_255_/_0.35)_transparent]";
const HEADER = "h-5.5 md:h-6 lg:h-6.5 border-b border-white/15 font-bold";
const HEADER_CELL = "min-w-0 whitespace-nowrap";
// What a header cell holds; for a sortable column it is the sort button, so
// the whole cell takes the click.
const HEADER_BOX = "flex h-full w-full items-center gap-0.5";
const HEADER_PADDING = "px-0.75";
const SORT_BUTTON =
  "group cursor-pointer pointer-fine:hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-aquarius";
const HEADER_TONE = { sorted: "text-white", other: "text-white/85" } as const;
const HEADER_ICON_SIZE = 15;
// Always drawn, so a header keeps its width when it becomes the sorted one.
// Down for descending, which is what a first click gives.
const CHEVRON =
  "shrink-0 transition-transform duration-120 motion-reduce:transition-none";
// Where the chevron sits, so the header's icon or text lines up with the
// values below. Before an end-aligned visual, so both end on the same edge.
// Out of the flow at the cell's end for a centred one, with its width as
// padding on both sides, so the visual stays on the column's centre.
const CHEVRON_SIZE = 9;
const CHEVRON_PLACE: Record<
  ColumnAlignment,
  { button: string; chevron: string }
> = {
  start: { button: HEADER_PADDING, chevron: "" },
  center: {
    button: "relative px-2.25",
    chevron: "absolute end-0 top-1/2 -translate-y-1/2",
  },
  end: { button: HEADER_PADDING, chevron: "order-first" },
};
const CHEVRON_STATE = {
  none: "rotate-90 opacity-0 pointer-fine:group-hover:opacity-60",
  desc: "rotate-90 text-aquarius",
  asc: "-rotate-90 text-aquarius",
} as const;
// Rows are 24px, 28px from 768px wide, the line under a row included. The
// font draws its glyphs low in their line box: one pixel less at the bottom
// puts them on the row's middle.
const ROW = "h-6 md:h-7 pb-px not-last:border-b not-last:border-white/5";
// Your row and your teammates' are bold, not told apart by colour alone.
// Your row stays in the list and is held at its top or bottom edge when it
// is out of view. Its blue band lies over the panel's navy, which fades with
// the HUD opacity like the panel: the rows passing under it are hidden, or
// blurred like the map below full opacity, so no text shows through yours.
const ROW_STATE: Record<RowState, string> = {
  me: "bg-hud-held bg-linear-to-r from-malibu-blue/25 to-malibu-blue/25 hud-backdrop font-bold text-white",
  mate: "font-bold text-white",
  other: "",
};
// A row that climbs is drawn over the rows it passes while it glides, but
// under your row and the rows held with it (HOLD), which keep their z.
const CLIMBING = "data-climbing:z-1 data-climbing:bg-hud-panel";
const HELD_CLIMBING = "data-climbing:bg-hud-panel";
// Only rows with a click get a hover, and only for a mouse: after a tap it
// would stay lit.
const ROW_HOVER: Record<RowState, string> = {
  me: "pointer-fine:hover:from-malibu-blue/35 pointer-fine:hover:to-malibu-blue/35",
  mate: "pointer-fine:hover:bg-white/6",
  other: "pointer-fine:hover:bg-white/6",
};
// Your row is also marked on its start edge.
const ME_EDGE = "border-s-2 border-aquarius";
// When you rank below the rows the list shows, the rows either side of
// yours are held at the edge with it. Each row of that block sticks at its
// own place in it, so held they rest one against the other, in order.
const HOLD = "sticky z-2";
const HOLD_TOP = [
  "top-0",
  "top-(--stats-row)",
  "top-[calc(2*var(--stats-row))]",
];
const HOLD_BOTTOM = [
  "bottom-0",
  "bottom-(--stats-row)",
  "bottom-[calc(2*var(--stats-row))]",
];
// Held, your neighbours hide the rows passing under them as yours does. The
// hover lies over that fill instead of replacing it.
const NEAR_HELD = "bg-hud-held hud-backdrop";
const NEAR_HELD_HOVER =
  "pointer-fine:hover:bg-linear-to-r pointer-fine:hover:from-white/6 pointer-fine:hover:to-white/6";
// A dashed line on the held block's open side stands for the ranks between
// it and the rows in view. Drawn apart from the row's own rule.
const GAP: Record<"top" | "bottom", string> = {
  bottom:
    "before:absolute before:inset-x-1 before:top-0 before:border-t before:border-dashed before:border-white/30",
  top: "after:absolute after:inset-x-1 after:bottom-0 after:border-b after:border-dashed after:border-white/30",
};
// 3px a side, as in the header: the default columns then fit in the panel's
// width of before.
const CELL = "flex min-w-0 items-center px-0.75 tabular-nums";
const ALIGNMENT_CLASS: Record<ColumnAlignment, string> = {
  start: "justify-start text-start",
  center: "justify-center text-center",
  end: "justify-end text-end",
};
// Names a step larger, ranks a step smaller than the numbers. Clan tags are
// 11px everywhere, so the widest fits its narrow column.
const CELL_SIZE: Partial<Record<ColumnId, string>> = {
  rank: "text-[11px] md:text-xs",
  clan: "text-[11px]",
  player: "md:text-sm",
  team: "md:text-sm",
};
// In other players' rows; yours and your teammates' are white throughout.
const NAME_TONE = "font-medium text-white";
// The player's or team's colour before the name. The dark hairline keeps a
// pale colour apart from the map when the panel is see-through.
const CHIP =
  "me-1 size-2 shrink-0 rounded-xs inset-ring inset-ring-black/40 max-[360px]:hidden";
// A team's players alive after its name, quieter than the name.
// It holds its hidden label in place (relative): placed against the panel
// instead, the labels of the rows under the list would stretch its scroll.
const ALIVE = "relative ms-auto shrink-0 ps-1 text-[11px]";
const ALIVE_TONE = "text-white/65";
const CELL_TONE: Partial<Record<ColumnId, string>> = {
  rank: "text-white/65",
  player: NAME_TONE,
  team: NAME_TONE,
};
// A little heavier than the text around them, and near white: numbers are
// what the table is read for.
const VALUE_TONE = "font-medium text-white/85";
// Zeros, and the dash of a player without a clan, recede in every row, still
// at 4.5:1 on the panel.
const ZERO_TONE = "text-white/45";
// The marks after a name. The name gives way to them, so they always show.
const ROW_MARK: Record<
  RowMark,
  { icon: OfIconName; tone: string; label: string }
> = {
  attack: {
    icon: "sword",
    tone: "text-red-400",
    label: "leaderboard.mark_attacking_you",
  },
  traitor: {
    icon: "traitor",
    tone: "text-orange-400",
    label: "leaderboard.mark_traitor",
  },
  ally: {
    icon: "alliance",
    tone: "text-green-400",
    label: "leaderboard.mark_ally",
  },
  embargo: {
    icon: "embargo",
    tone: "text-amber-400",
    label: "leaderboard.mark_embargo",
  },
  offline: {
    icon: "disconnected",
    tone: "text-white/50",
    label: "leaderboard.mark_disconnected",
  },
};
const ROW_MARK_BOX = "ms-1 flex shrink-0";
const ROW_MARK_SIZE = 11;
// Faint rules between columns, so none read as merged.
const DIVIDER_CLASS = "border-s border-white/8";
const HEADER_DIVIDER_CLASS = "border-s border-white/12";
// How full a player's troops are: a line under the number in the Troops
// column (in Max Troops when Troops is hidden), in the bottom bar's troop
// blue, amber then red near the player's max. A pixel lower in the shorter
// phone rows, so it clears the digits there too. Left out below 360px, where
// the table is at its most crowded.
const GAUGE =
  "absolute inset-x-0.75 bottom-px md:bottom-0.5 h-[3px] overflow-hidden rounded-full bg-black/40 max-[360px]:hidden";
const GAUGE_FILL: Record<GaugeLevel, string> = {
  ok: "bg-malibu-blue",
  high: "bg-amber-400",
  full: "bg-red-500",
};
// A row nobody sees, holding each column's widest texts one per line: the
// browser sizes every shared track from real glyphs. Bold like your row, with
// the cells' padding and rules.
const SIZER = "grid col-span-full h-0 overflow-hidden invisible";
const SIZER_CELL =
  "flex flex-col px-0.75 font-bold tabular-nums whitespace-nowrap";
// A small triangle before the rank; its shape and its colour both tell the
// direction. The rank beside it never shrinks: three digits and the mark
// take some of the cell's padding rather than lose a digit.
const TREND = "me-px h-1 w-1.25 shrink-0 [&+span]:shrink-0";
const TREND_SHAPE: Record<Trend, string> = {
  up: "bg-green-400 [clip-path:polygon(50%_0,100%_100%,0_100%)]",
  down: "bg-red-400 [clip-path:polygon(0_0,100%_0,50%_100%)]",
};

// An icon with a mark ("/m", the limit sign) is one box: the mark sits on
// the icon's baseline. "/m" has a slot of its own fixed width, so the four
// per-minute headers have the same width and line up. With no line height
// the text does not make the box taller than the icon, which stays centred
// like the other headers' icons. The limit sign tucks into the icon's corner
// as before, so max troops stays as narrow as its values.
const MARKED_VISUAL = "inline-flex items-baseline gap-px";
const MARK = "w-3 text-[10px] font-bold leading-0 text-white/75";
const MARK_ICON = "-ms-1 text-white/75";

/** A column's header icon (with its mark) or text, `size` px tall. */
export function renderColumnVisual(column: ColumnDef, size: number) {
  const visual = column.headerVisual;
  if (visual === undefined) {
    return html`<span>${translateText(column.labelKey)}</span>`;
  }
  if (visual.kind === "text") {
    return html`<span>${translateText(visual.text)}</span>`;
  }
  const superscript = visual.superscript;
  return html`<span class=${MARKED_VISUAL}>
    <of-icon
      class=${visual.color ?? nothing}
      name=${visual.icon}
      size=${size}
    ></of-icon>
    ${
      superscript === undefined
        ? nothing
        : "icon" in superscript
          ? html`<of-icon
              class=${MARK_ICON}
              name=${superscript.icon}
              size=${size - 5}
            ></of-icon>`
          : html`<span class=${MARK}>${translateText(superscript.text)}</span>`
    }
  </span>`;
}

function renderGauge(fill: number) {
  const level: GaugeLevel =
    fill >= GAUGE_FULL ? "full" : fill >= GAUGE_HIGH ? "high" : "ok";
  return html`<div
    class=${GAUGE}
    aria-hidden="true"
    data-gauge
    data-gauge-level=${level}
  >
    <div
      class="h-full ${GAUGE_FILL[level]}"
      style="width: ${fill * 100}%"
    ></div>
  </div>`;
}

export abstract class StatsTable extends LitElement {
  public game: GameView | null = null;
  // How many times faster than normal the game plays: a replay's playback
  // speed. The table refreshes once a second whatever the speed.
  public speed = 1;

  @property({ type: Boolean }) visible = false;
  // Caps the list at five rows, so a second table fits under it.
  @property({ type: Boolean }) short = false;

  protected abstract readonly tableKind: StatsTableKind;
  protected abstract buildRows(
    game: GameView,
    columns: readonly ColumnDef[],
  ): StatsRow[];

  private readonly userSettings = new UserSettings();
  private rows: PlacedRow[] = [];
  // When a mouse on the list last moved there: until it has been still for
  // HOLD_STILL_MS, refreshes keep the rows where they are drawn.
  private pointerMovedAt: number | null = null;

  @state()
  private sortKey: ColumnId | null = null;

  @state()
  private sortOrder: "asc" | "desc" = "desc";

  @state()
  private scrollOffsetPx = 0;

  /** The header whose tooltip shows, and whether it is the mouse's. */
  @state()
  private tip: {
    column: ColumnDef;
    anchor: HTMLElement;
    hint: boolean;
  } | null = null;

  private rowHeightPx = FALLBACK_ROW_HEIGHT_PX;
  private viewportHeightPx = FALLBACK_VIEWPORT_HEIGHT_PX;
  // What the heights above are read from, and the observer reading them.
  private sizes: ResizeObserver | null = null;
  private sizedScroller: HTMLElement | null = null;
  private sizedRow: HTMLElement | null = null;

  // What the table keeps from one refresh to the next: whether the list
  // follows on from the last one, the rows that changed place since, for
  // updated() to glide, and each row's rank over the last 30 seconds.
  private readonly clock = new RefreshClock(CLOCK_JUMP_TICKS);
  private readonly moves = new RowMoves();
  private readonly trends = new RankTrends();
  // How wide each name in the game is drawn with what follows it, by row
  // key, and those widths in ascending order. A name is measured once, the first time its row shows,
  // and stays counted after its player is out: the column only moves while
  // players appear, early in the game, or when names change (Anonymous Names
  // turned on or off), when each is measured again.
  private readonly nameWidths = new Map<
    string,
    { label: string; width: number }
  >();
  private namesAscending: number[] = [];
  // The glides still running. A row keeps its element when the list is put
  // in another order, and would carry its glide there.
  private readonly glides = new Set<Animation>();
  // Each row's latest glide: an older one that ends leaves the row's
  // climbing mark to it.
  private readonly latestGlide = new WeakMap<Element, Animation>();
  // Eliminated players' rows that close before they go, and the rows already
  // closing.
  private leaving: LeavingRow[] = [];
  private readonly folding = new WeakSet<Element>();

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener("pointermove", this.onDocPointerMove);
    window.addEventListener("blur", this.onWindowBlur);
  }

  disconnectedCallback() {
    document.removeEventListener("pointermove", this.onDocPointerMove);
    window.removeEventListener("blur", this.onWindowBlur);
    this.tip = null;
    super.disconnectedCallback();
  }

  willUpdate(changed: Map<string, unknown>) {
    // A hidden table takes its headers, and so their tooltip, with it, and
    // the rows that were closing.
    if (changed.has("visible") && !this.visible) {
      this.tip = null;
      this.leaving = [];
    }
    // So does a column taken off the table.
    const tip = this.tip;
    if (tip && !this.visibleColumns().some((c) => c.id === tip.column.id)) {
      this.tip = null;
    }
    // Opened again, it has nothing of before to compare its list with.
    if (changed.has("visible") && !this.visible) this.clock.forget();
    // A list removed from under the pointer gets no pointerleave.
    if (changed.has("visible") && !this.visible) this.pointerMovedAt = null;
    if (changed.has("visible") && this.visible) {
      // The scroll container is recreated at scroll offset 0 when the table
      // was hidden, so the remembered offset would misplace the window.
      this.scrollOffsetPx = 0;
      this.updateStats();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.sizes?.disconnect();
    this.sizes = null;
    this.sizedScroller = null;
    this.sizedRow = null;
  }

  updated() {
    if (this.tip && !this.tip.anchor.isConnected) {
      this.tip = null;
    }
    const scroller = this.querySelector(".stats-table-scroll");
    if (!(scroller instanceof HTMLElement)) return;
    this.watchSizes(scroller);
    this.foldLeavingRows(scroller);
    this.glideMovedRows(scroller);
  }

  /**
   * The list's height and a row's, which place the window of drawn rows,
   * are read by a ResizeObserver: it runs once the browser has laid the
   * page out. Read here, after every refresh, they would make it lay the
   * whole page out again at once, every second.
   */
  private watchSizes(scroller: HTMLElement) {
    const row = scroller.querySelector<HTMLElement>(
      ".stats-table-row:not([data-leaving])",
    );
    if (typeof ResizeObserver === "undefined") {
      this.takeSizes(scroller, row);
      return;
    }
    this.sizes ??= new ResizeObserver(() => {
      if (this.sizedScroller?.isConnected !== true) return;
      this.takeSizes(
        this.sizedScroller,
        this.sizedRow?.isConnected === true ? this.sizedRow : null,
      );
    });
    if (scroller !== this.sizedScroller) {
      if (this.sizedScroller !== null) this.sizes.unobserve(this.sizedScroller);
      this.sizedScroller = scroller;
      this.sizes.observe(scroller);
    }
    // Every row is as tall: one is watched until its element goes.
    if (row !== null && this.sizedRow?.isConnected !== true) {
      if (this.sizedRow !== null) this.sizes.unobserve(this.sizedRow);
      this.sizedRow = row;
      this.sizes.observe(row);
    }
  }

  private takeSizes(scroller: HTMLElement, row: HTMLElement | null) {
    const rowHeight = row?.offsetHeight ?? 0;
    const viewportHeight = scroller.clientHeight;
    let changed = false;
    if (rowHeight > 0 && rowHeight !== this.rowHeightPx) {
      this.rowHeightPx = rowHeight;
      changed = true;
    }
    if (viewportHeight > 0 && viewportHeight !== this.viewportHeightPx) {
      this.viewportHeightPx = viewportHeight;
      changed = true;
    }
    if (changed) this.requestUpdate();
  }

  // Rows that changed place glide from where they were. Your row and its
  // neighbours snap when they are held at an edge: they are not where their
  // index puts them.
  private glideMovedRows(scroller: HTMLElement) {
    const moves = this.moves.take();
    if (moves.size === 0) return;
    if (!("animate" in scroller) || prefersReducedMotion()) return;
    const moved = [
      ...scroller.querySelectorAll<HTMLElement>(".stats-table-row"),
    ].flatMap((row) => {
      const move = moves.get(row.dataset.key ?? "");
      return move === undefined ? [] : [{ row, ...move }];
    });
    // Counted in view, with the row partly above it: the rows drawn beyond
    // it trade places all game long, unseen.
    const top = this.scrollOffsetPx - this.rowHeightPx;
    const bottom = this.scrollOffsetPx + this.viewportHeightPx;
    const seen = moved.filter(({ to }) => {
      const at = to * this.rowHeightPx;
      return at >= top && at < bottom;
    });
    if (seen.length > GLIDE_MAX_ROWS) return;
    const held =
      this.heldBlock(this.rows.findIndex(({ row }) => row.pinned)).edge !==
      null;
    for (const { row, from, to } of moved) {
      if (
        (row.hasAttribute("data-me") || row.hasAttribute("data-near")) &&
        (held || this.outOfView(from) || this.outOfView(to))
      ) {
        continue;
      }
      const rows = Math.max(
        -GLIDE_MAX_DISTANCE,
        Math.min(GLIDE_MAX_DISTANCE, from - to),
      );
      const glide = row.animate(
        [
          { transform: `translateY(${rows * this.rowHeightPx}px)` },
          { transform: "none" },
        ],
        GLIDE,
      );
      row.toggleAttribute("data-climbing", to < from);
      this.glides.add(glide);
      this.latestGlide.set(row, glide);
      // Ended or stopped: a stopped glide rejects.
      const done = () => {
        this.glides.delete(glide);
        if (this.latestGlide.get(row) === glide) {
          row.removeAttribute("data-climbing");
        }
      };
      void glide.finished.then(done, done);
    }
  }

  private stopGlides() {
    for (const glide of this.glides) glide.cancel();
    this.glides.clear();
  }

  private outOfView(index: number) {
    const top = index * this.rowHeightPx;
    return (
      top < this.scrollOffsetPx ||
      top + this.rowHeightPx > this.scrollOffsetPx + this.viewportHeightPx
    );
  }

  private onScroll(event: Event) {
    this.scrollOffsetPx = (event.target as HTMLElement).scrollTop;
  }

  refresh() {
    if (this.visible) this.updateStats();
  }

  /**
   * The game jumped to another tick (a replay seek): the next refresh does
   * not follow on, however short the jump.
   */
  seeked() {
    this.clock.forget();
  }

  /**
   * Columns this render shows: every non-hideable column plus the hideable
   * ones the column menu has selected, in registry order.
   */
  private visibleColumns(): readonly ColumnDef[] {
    const selected = this.userSettings.statsColumns(this.tableKind);
    return columnsFor(this.tableKind).filter(
      (column) => !column.isHideable || selected.includes(column.id),
    );
  }

  private setSort(key: ColumnId) {
    if (this.sortKey === key) {
      this.sortOrder = this.sortOrder === "asc" ? "desc" : "asc";
    } else {
      this.sortKey = key;
      this.sortOrder = "desc";
    }
    // Asked for, so it re-sorts at once even under the pointer.
    this.updateStats(false);
  }

  private tooltipId() {
    return `${this.tableKind}-column-tooltip`;
  }

  private hideTip(column: ColumnDef) {
    if (this.tip?.column.id === column.id) this.tip = null;
  }

  private readonly onDocPointerMove = (event: PointerEvent) => {
    if (
      event.pointerType === "mouse" &&
      this.tip?.hint &&
      !this.tip.anchor.contains(event.target as Node | null)
    ) {
      this.hideMouseTip(this.tip.column);
    }
  };

  private readonly onWindowBlur = () => {
    if (this.tip?.hint) {
      this.tip = null;
    }
  };

  // The mouse is off the header, or opened the menu on it: the tooltip goes
  // back to the header the keyboard is on, if any.
  private hideMouseTip(column: ColumnDef) {
    if (this.tip?.column.id !== column.id) return;
    this.tip = null;
    const anchor = document.activeElement;
    if (
      !(anchor instanceof HTMLElement) ||
      !this.contains(anchor) ||
      !anchor.matches(":focus-visible")
    ) {
      return;
    }
    const id = anchor.closest<HTMLElement>('[role="columnheader"]')?.dataset
      .column;
    const focused = this.visibleColumns().find((c) => c.id === id);
    if (focused) this.tip = { column: focused, anchor, hint: false };
  }

  // The browser's own menu never opens on the table. On the header row a
  // right-click asks the host for the column menu, at the pointer. The header
  // cell it was asked on tells the menu whether it is the keyboard's: the
  // context menu key fires on the focused header, a mouse wherever it is.
  private onContextMenu(event: MouseEvent) {
    event.preventDefault();
    const target = event.target;
    if (
      !(target instanceof Element) ||
      !target.closest(".stats-table-header")
    ) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<{ x: number; y: number; header: Element | null }>(
        "columns-menu",
        {
          detail: {
            x: event.clientX,
            y: event.clientY,
            header: target.closest('[role="columnheader"]'),
          },
          bubbles: true,
        },
      ),
    );
  }

  // A click on a row goes to that player: with ranks changing every second,
  // the row under a mouse could change between aiming and clicking. On a
  // touch screen the tap aims and clicks at once.
  private onListPointerMove(event: PointerEvent) {
    if (event.pointerType === "mouse") this.pointerMovedAt = performance.now();
  }

  private onListPointerLeave() {
    if (this.pointerMovedAt === null) return;
    this.pointerMovedAt = null;
    this.updateStats();
  }

  private holdingOrder() {
    return (
      this.pointerMovedAt !== null &&
      performance.now() - this.pointerMovedAt < HOLD_STILL_MS
    );
  }

  /**
   * The rows in the order they are drawn in, each with its new rank, so two
   * can read 4 then 3 until the rows go to their places. New rows go to the
   * end.
   */
  private inDrawnOrder(placed: PlacedRow[]): PlacedRow[] {
    const end = this.rows.length;
    const drawn = new Map(this.rows.map(({ row }, index) => [row.key, index]));
    return placed.sort(
      (a, b) => (drawn.get(a.row.key) ?? end) - (drawn.get(b.row.key) ?? end),
    );
  }

  private updateStats(holdOrder = this.holdingOrder()) {
    if (this.game === null) return;

    const columns = this.visibleColumns();
    // Only orderable columns have a number to sort on. When none is visible
    // the rows keep the order buildRows produced. Without a choice, sort by
    // land; Type comes first in the registry but is a poor default.
    const orderable = columns.filter((column) => column.isOrderable);
    if (
      orderable.length > 0 &&
      !orderable.some((column) => column.id === this.sortKey)
    ) {
      this.sortKey = (
        orderable.find((column) => column.id === "tiles") ??
        orderable.find((column) => column.id !== "playerType") ??
        orderable[0]
      ).id;
      this.sortOrder = "desc";
    }

    const sortKey = this.sortKey;
    const rows = this.buildRows(this.game, columns);
    const direction = this.sortOrder === "asc" ? 1 : -1;
    const before = this.rows;
    const sorted =
      orderable.length === 0 || sortKey === null
        ? rows
        : rows.sort(
            (a, b) =>
              direction *
              ((a.values.get(sortKey) ?? 0) - (b.values.get(sortKey) ?? 0)),
          );
    const placed = sorted.map((row, index) => ({ row, position: index + 1 }));
    this.rows = holdOrder ? this.inDrawnOrder(placed) : placed;
    this.measureNames(rows);
    // Asked once: the glides, the trend marks and the folds compare this list
    // with the last refresh's, unless it does not follow on from it.
    const followsOn = this.clock.next(
      `${sortKey} ${this.sortOrder}`,
      this.game.ticks(),
      this.speed,
    );
    if (!followsOn) {
      // The rows are about to be drawn in an order the glides know nothing
      // of.
      this.stopGlides();
      this.moves.forget();
      this.trends.forget();
    }
    this.moves.note(this.rows.map(({ row }) => row.key));
    this.noteTrends(this.game);
    this.leaving = this.findLeavingRows(before, followsOn);
    // A fold already moves the rows under it: none glides as well.
    if (this.leaving.length > 0) this.moves.drop();
    this.requestUpdate();
  }

  private measureNames(rows: readonly StatsRow[]) {
    const label = (row: StatsRow) =>
      row.alive === undefined
        ? row.name
        : `${row.name} ${row.alive.total}/${row.alive.total}`;
    const fresh = rows.filter(
      (row) => this.nameWidths.get(row.key)?.label !== label(row),
    );
    if (fresh.length === 0) return;
    const family = getComputedStyle(this).fontFamily || "sans-serif";
    const font = (size: number) => `${NAME_FONT_WEIGHT} ${size}px ${family}`;
    for (const row of fresh) {
      const after =
        row.alive === undefined
          ? NAME_MARK_ROOM
          : ALIVE_ROOM +
            textWidth(
              `${row.alive.total}/${row.alive.total}`,
              font(ALIVE_FONT_SIZE),
              ALIVE_FONT_SIZE,
            );
      this.nameWidths.set(row.key, {
        label: label(row),
        width:
          textWidth(row.name, font(NAME_FONT_SIZE), NAME_FONT_SIZE) + after,
      });
    }
    this.namesAscending = [...this.nameWidths.values()]
      .map(({ width }) => width)
      .sort((a, b) => a - b);
  }

  /** The name column's room, in px, from the game's names; null before any. */
  private nameColumnWidth(columns: readonly ColumnDef[]): number | null {
    const many =
      columns.filter((column) => column.isHideable).length >= MANY_COLUMNS;
    const text = fitNames(this.namesAscending, NAME_FIT[many ? "many" : "few"]);
    return text === null ? null : Math.ceil(text) + NAME_CELL_ROOM;
  }

  /** How many rows the list has room for. */
  private get rowsShown(): number {
    return Math.round(this.viewportHeightPx / this.rowHeightPx);
  }

  /**
   * Your row, and when you rank below the rows the list shows, the row above
   * it on a list of four rows or more and the row below on a list of seven
   * or more, unless the player turned neighbours off. Empty when no row is
   * yours.
   */
  private heldBlock(myIndex: number): HeldBlock {
    if (myIndex < 0) return { from: 0, to: 0, edge: null, apart: false };
    const shown = this.rowsShown;
    const below = myIndex >= shown;
    const neighbours = below && this.userSettings.leaderboardNeighbours();
    const from =
      neighbours && shown >= NEIGHBOUR_ABOVE_ROWS ? myIndex - 1 : myIndex;
    const to =
      neighbours && shown >= NEIGHBOUR_BELOW_ROWS
        ? Math.min(myIndex + 2, this.rows.length)
        : myIndex + 1;
    const top = from * this.rowHeightPx;
    const bottom = to * this.rowHeightPx;
    let edge: HeldBlock["edge"] = null;
    if (top < this.scrollOffsetPx) edge = "top";
    else if (bottom > this.scrollOffsetPx + this.viewportHeightPx) {
      edge = "bottom";
    }
    return { from, to, edge, apart: below };
  }

  // Marks the rows whose rank moved over the last 30 seconds and held. The
  // ranks are the real ones, also while the rows hold their order.
  private noteTrends(game: GameView) {
    this.trends.note(
      new Map(this.rows.map(({ row, position }) => [row.key, position])),
      game,
    );
  }

  /** The trend marks of the drawn rows. */
  private shownTrends(items: readonly ListItem[]): ReadonlyMap<string, Trend> {
    return this.trends.shown(
      items.flatMap((item) => ("placed" in item ? [item.placed.row.key] : [])),
    );
  }

  /**
   * The rows of `before` that are gone from the list and were in view: they
   * close in place instead of vanishing. None when the list does not follow
   * on from `before` (a new sort, the table opened again, a replay seek: they
   * went long ago), or under reduced motion.
   */
  private findLeavingRows(
    before: readonly PlacedRow[],
    followsOn: boolean,
  ): LeavingRow[] {
    if (
      !followsOn ||
      prefersReducedMotion() ||
      typeof Element.prototype.animate !== "function"
    ) {
      return [];
    }
    const kept = new Set(this.rows.map(({ row }) => row.key));
    const firstInView = Math.floor(this.scrollOffsetPx / this.rowHeightPx);
    const endOfView =
      (this.scrollOffsetPx + this.viewportHeightPx) / this.rowHeightPx;
    const leaving: LeavingRow[] = [];
    let gone = 0; // rows gone above this one
    before.forEach(({ row, position }, index) => {
      if (kept.has(row.key)) return;
      if (index >= firstInView && index < endOfView) {
        // Gone, the row shows who it was and nothing about them now.
        leaving.push({
          placed: {
            row: {
              ...row,
              marks: undefined,
              troopFill: undefined,
              onClick: undefined,
            },
            position,
            leaving: true,
          },
          at: index - gone,
        });
      }
      gone++;
    });
    // A refresh that takes no row away (the pointer leaving the list, a
    // column ticked) lets the rows already closing finish, unless their
    // player is back: their places still hold. When rows go, they do not.
    if (gone === 0) {
      return this.leaving.filter(({ placed }) => !kept.has(placed.row.key));
    }
    return leaving;
  }

  /** Puts each leaving row back at its place, when that place is drawn. */
  private placeLeavingRows(items: ListItem[]) {
    const indexOf = (item: ListItem) =>
      "placed" in item && !item.placed.leaving ? item.index : -1;
    for (const { placed, at } of this.leaving) {
      const next = items.findIndex((item) => indexOf(item) === at);
      const previous = items.findIndex((item) => indexOf(item) === at - 1);
      if (next >= 0) items.splice(next, 0, { placed, index: at });
      else if (previous >= 0) {
        // At the end of the list, after the leaving rows already put there:
        // they keep the order they had.
        let end = previous + 1;
        for (; end < items.length; end++) {
          const item = items[end];
          if (!("placed" in item) || !item.placed.leaving) break;
        }
        items.splice(end, 0, { placed, index: at });
      }
    }
  }

  /**
   * Closes each leaving row once; when it has closed it is forgotten. So is
   * one whose place is not drawn (rows went above it, or the list scrolled
   * on): it has nothing to close, and would hold back the glides for good.
   */
  private foldLeavingRows(scroller: HTMLElement) {
    const drawn = new Set<string | undefined>();
    for (const row of scroller.querySelectorAll<HTMLElement>(
      "[data-leaving]",
    )) {
      const key = row.dataset.leaving;
      drawn.add(key);
      if (this.folding.has(row)) continue;
      this.folding.add(row);
      const forget = () => {
        this.leaving = this.leaving.filter(
          ({ placed }) => placed.row.key !== key,
        );
        this.requestUpdate();
      };
      // The row's own padding and rule close with it: its height counts
      // them in, so alone it would stop 2px short and the rows under it jump.
      row
        .animate(
          {
            height: "0px",
            paddingBottom: "0px",
            borderBottomWidth: "0px",
            opacity: 0,
          },
          { duration: 140, easing: "ease-in", fill: "forwards" },
        )
        .finished.then(forget, forget);
    }
    if (drawn.size < this.leaving.length) {
      this.leaving = this.leaving.filter(({ placed }) =>
        drawn.has(placed.row.key),
      );
    }
  }

  private renderHeaderCell(column: ColumnDef, index: number) {
    const label = translateText(column.labelKey);
    const visual = renderColumnVisual(column, HEADER_ICON_SIZE);
    const sorted = this.sortKey === column.id;
    const align = column.headerAlign ?? column.align;
    const box = `${HEADER_BOX} ${ALIGNMENT_CLASS[align]} ${
      HEADER_TONE[sorted ? "sorted" : "other"]
    }`;
    const place = CHEVRON_PLACE[align];
    return html`
      <div
        class="stats-table-header-cell ${HEADER_CELL} ${
          index > 0 ? HEADER_DIVIDER_CLASS : ""
        }"
        role="columnheader"
        aria-label=${column.isOrderable ? nothing : label}
        data-column=${column.id}
        data-align=${align}
        ?data-rule=${index > 0}
        aria-sort=${
          column.isOrderable
            ? sorted
              ? this.sortOrder === "asc"
                ? "ascending"
                : "descending"
              : "none"
            : nothing
        }
        @pointerenter=${(event: PointerEvent) => {
          // A mouse only: on a touch screen a tap sorts.
          if (event.pointerType === "mouse") {
            const anchor = event.currentTarget as HTMLElement;
            this.tip = { column, anchor, hint: true };
          }
        }}
        @pointerleave=${() => this.hideMouseTip(column)}
        @pointercancel=${() => this.hideMouseTip(column)}
        @contextmenu=${() => this.hideMouseTip(column)}
      >
        ${
          column.isOrderable
            ? html`<button
                type="button"
                class="${box} ${place.button} ${SORT_BUTTON}"
                aria-label=${label}
                aria-describedby=${
                  this.tip?.column.id === column.id &&
                  COLUMN_MEANING[column.id] !== undefined
                    ? this.tooltipId()
                    : nothing
                }
                @mousedown=${(event: MouseEvent) => {
                  // Focus stays where it was, so Space still holds the
                  // alternate view after a click on a header.
                  event.preventDefault();
                }}
                @click=${() => this.setSort(column.id)}
                @focus=${(event: FocusEvent) => {
                  // The keyboard's only.
                  const anchor = event.currentTarget as HTMLElement;
                  if (anchor.matches(":focus-visible")) {
                    this.tip = { column, anchor, hint: false };
                  }
                }}
                @blur=${() => this.hideTip(column)}
                @keydown=${keepPressKeysFromGame}
                @keyup=${keepPressKeysFromGame}
              >
                ${visual}
                <of-icon
                  class="${CHEVRON} ${place.chevron} ${
                    CHEVRON_STATE[sorted ? this.sortOrder : "none"]
                  }"
                  name="chevron-right"
                  size=${CHEVRON_SIZE}
                ></of-icon>
              </button>`
            : html`<span class="${box} ${HEADER_PADDING}">${visual}</span>`
        }
      </div>
    `;
  }

  private renderCell(
    column: ColumnDef,
    index: number,
    text: string,
    value: number,
    state: RowState,
    color: string | undefined,
    alive: StatsRow["alive"],
    troopFill: number | undefined,
    trend: Trend | undefined,
    marks: readonly RowMark[] = [],
  ) {
    // A player without a clan shows a dash. Zeros recede, but not the Type
    // column's: there 0 reads "Player".
    const noClan = column.id === "clan" && text === "";
    const zero =
      noClan ||
      (column.value !== undefined && column.id !== "playerType" && value === 0);
    let tone = state === "other" ? (CELL_TONE[column.id] ?? VALUE_TONE) : "";
    if (zero) tone = ZERO_TONE;
    // Names may be right-to-left: dir="auto" reads them so while they stay
    // at the start of their column, and the title gives a cut name in full.
    const isName = column.id === "player" || column.id === "team";
    const gauge = troopFill !== undefined;
    return html`
      <div
        class="stats-table-cell ${CELL} ${gauge ? "relative" : ""} ${ALIGNMENT_CLASS[column.align]} ${
          CELL_SIZE[column.id] ?? ""
        } ${tone} ${index > 0 ? DIVIDER_CLASS : ""} ${
          index === 0 && state === "me" ? ME_EDGE : ""
        }"
        role="cell"
        data-column=${column.id}
        data-align=${column.align}
        ?data-rule=${index > 0}
        ?data-zero=${zero}
      >
        ${
          isName && color !== undefined
            ? html`<span
                class=${CHIP}
                style="background: ${color}"
                aria-hidden="true"
                data-chip
              ></span>`
            : nothing
        }
        ${gauge ? renderGauge(troopFill) : nothing}
        ${column.id === "rank" ? this.renderTrend(trend) : nothing}
        <span
          class="min-w-0 truncate"
          dir=${isName ? "auto" : nothing}
          title=${isName ? text : nothing}
          >${noClan ? "–" : text}</span
        >${marks.map((mark) => this.renderMark(mark))}
        ${isName && alive !== undefined ? this.renderAlive(alive) : nothing}
      </div>
    `;
  }

  // Named for screen readers and on hover; on screen the numbers are enough.
  private renderAlive({ count, total }: NonNullable<StatsRow["alive"]>) {
    const label = translateText("leaderboard.players_alive");
    return html`<span
      class="${ALIVE} ${count === 0 ? ZERO_TONE : ALIVE_TONE}"
      title="${label} ${count}/${total}"
      data-alive
      ?data-zero=${count === 0}
      ><span class="sr-only">${label} </span>${count}/${total}</span
    >`;
  }

  private renderMark(mark: RowMark) {
    const { icon, tone, label } = ROW_MARK[mark];
    const name = translateText(label);
    return html`<span
      class="${ROW_MARK_BOX} ${tone}"
      role="img"
      aria-label=${name}
      title=${name}
      data-mark=${mark}
      ><of-icon name=${icon} size=${ROW_MARK_SIZE}></of-icon
    ></span>`;
  }

  private renderTrend(trend: Trend | undefined) {
    if (trend === undefined) return nothing;
    const label = translateText(TREND_LABEL[trend]);
    return html`<span
      class="${TREND} ${TREND_SHAPE[trend]}"
      role="img"
      aria-label=${label}
      title=${label}
      data-trend=${trend}
    ></span>`;
  }

  private renderRow(
    game: GameView,
    columns: readonly ColumnDef[],
    { row, position, leaving = false }: PlacedRow,
    index: number,
    block: HeldBlock,
    trend: Trend | undefined,
  ) {
    const state: RowState = row.pinned
      ? "me"
      : row.emphasized
        ? "mate"
        : "other";
    const gaugeColumn: ColumnId = columns.some(
      (column) => column.id === "troops",
    )
      ? "troops"
      : "maxtroops";
    // A leaving row is out of the list: never held, nor one of your
    // neighbours.
    const held = !leaving && index >= block.from && index < block.to;
    const near = held && !row.pinned;
    const nearHeld = near && block.edge !== null;
    // Held apart from the rows in view, the block's open side gets the gap:
    // under it at the top, over it at the bottom.
    const outer = block.edge === "bottom" ? block.from : block.to - 1;
    const gap = held && block.apart && index === outer ? block.edge : null;
    // translate="no": a page translator must not rewrite player names.
    // The empty last cell is where the list's scrollbar lands: the browser
    // counts the bar's width as the cell's margin and the end track grows to
    // fit it, so the bar never covers the last column.
    return html`
      <div
        class="stats-table-row grid col-span-full ${ROW} ${
          held ? HELD_CLIMBING : CLIMBING
        } ${ROW_STATE[state]} ${
          held
            ? `${HOLD} ${HOLD_TOP[index - block.from]} ${
                HOLD_BOTTOM[block.to - 1 - index]
              }`
            : ""
        } ${nearHeld ? NEAR_HELD : ""} ${gap === null ? "" : GAP[gap]} ${
          row.onClick
            ? `cursor-pointer ${nearHeld ? NEAR_HELD_HOVER : ROW_HOVER[state]}`
            : ""
        } ${leaving ? "overflow-hidden" : ""}"
        style="grid-template-columns: subgrid; grid-column: 1 / -1;"
        role="row"
        aria-rowindex=${leaving ? nothing : position + 1}
        aria-hidden=${leaving ? "true" : nothing}
        data-leaving=${leaving ? row.key : nothing}
        translate="no"
        data-key=${row.key}
        ?data-me=${state === "me"}
        ?data-mate=${state === "mate"}
        ?data-near=${near}
        ?data-gap=${gap !== null}
        @click=${row.onClick ?? nothing}
      >
        ${repeat(
          columns,
          (column) => column.id,
          (column, index) => {
            const value = row.values.get(column.id) ?? 0;
            return this.renderCell(
              column,
              index,
              // Its rank is taken by the row below already: a leaving row
              // shows none, so no two rows read the same number.
              leaving && column.id === "rank"
                ? ""
                : column.cell({ ...row, position, value }, game),
              value,
              state,
              row.color,
              row.alive,
              column.id === gaugeColumn ? row.troopFill : undefined,
              trend,
              column.id === "player" ? row.marks : undefined,
            );
          },
        )}
        <div aria-hidden="true"></div>
      </div>
    `;
  }

  render() {
    const game = this.game;
    if (!this.visible || game === null) return html``;

    const columns = this.visibleColumns();
    // Virtualize: only rows near the scroll viewport get DOM; spacers keep
    // the scrollbar geometry for the rest. Positions stay list-wide.
    const firstIndex = Math.max(
      0,
      Math.floor(this.scrollOffsetPx / this.rowHeightPx) - OVERSCAN_ROWS,
    );
    const lastIndex = Math.min(
      this.rows.length,
      Math.ceil(
        (this.scrollOffsetPx + this.viewportHeightPx) / this.rowHeightPx,
      ) + OVERSCAN_ROWS,
    );
    // Your row and those held with it are drawn wherever they are, so that
    // they can be held at the edge; the spacer they fall in is split around
    // them. Those spacers change while the list scrolls, so the list keeps
    // no scroll anchor: the browser must not answer them by moving the
    // scroll position.
    const block = this.heldBlock(this.rows.findIndex(({ row }) => row.pinned));
    const chosenRows = this.userSettings.leaderboardRows();
    const items: ListItem[] = [];
    let next = 0; // the first row not yet in items
    const spaceTo = (index: number) => {
      if (index > next) {
        items.push({ spacer: (index - next) * this.rowHeightPx, from: next });
      }
    };
    const place = (index: number) => {
      spaceTo(index);
      items.push({ placed: this.rows[index], index });
      next = index + 1;
    };
    for (let index = block.from; index < block.to; index++) {
      if (index < firstIndex) place(index);
    }
    for (let index = firstIndex; index < lastIndex; index++) place(index);
    for (let index = block.from; index < block.to; index++) {
      if (index >= lastIndex) place(index);
    }
    spaceTo(this.rows.length);
    const trends = this.shownTrends(items);
    this.placeLeavingRows(items);
    // "auto" tracks stay content-sized intrinsically, then split only the
    // spare width supplied by a wider sibling; fixed tracks never stretch.
    // The empty last track only grows to a scrollbar.
    const gridTemplate = [
      ...columns.map((column) => column.width),
      "minmax(0px, max-content)",
    ].join(" ");
    const nameFit = this.nameColumnWidth(columns);

    return html`
      <div
        class="stats-table ${TABLE}"
        style=${nameFit === null ? nothing : `--stats-name-fit: ${nameFit}px`}
        data-name-fit=${nameFit ?? nothing}
      >
        <!-- The room a host leaves at the table's end for a button over the
             header row (--stats-end-track) is kept outside the sideways
             scroll: it stays at the visible end, over no column. -->
        <div
          class="overflow-x-auto me-(--stats-end-track) ${SCROLLBAR}"
          @contextmenu=${this.onContextMenu}
        >
          <div
            class="stats-table-content grid w-max min-w-full"
            style="grid-template-columns: ${gridTemplate};"
            role="table"
            aria-label=${translateText(TABLE_NAME[this.tableKind])}
            aria-rowcount=${this.rows.length + 1}
          >
            <div
              class="stats-table-header grid col-span-full ${HEADER}"
              style="grid-template-columns: subgrid; grid-column: 1 / -1;"
              role="row"
              aria-rowindex="1"
              @pointerleave=${() => {
                if (this.tip?.hint) this.hideMouseTip(this.tip.column);
              }}
            >
              ${repeat(
                columns,
                (column) => column.id,
                (column, index) => this.renderHeaderCell(column, index),
              )}
            </div>

            <div
              class=${SIZER}
              style="grid-template-columns: subgrid; grid-column: 1 / -1;"
              aria-hidden="true"
              data-sizer
            >
              ${columns.map(
                (column, index) =>
                  html`<div
                    class="${SIZER_CELL} ${index > 0 ? DIVIDER_CLASS : ""}"
                  >
                    ${column.widest().map((text) => html`<span>${text}</span>`)}
                  </div>`,
              )}
            </div>

            <div
              class="stats-table-scroll stats-rows grid col-span-full overflow-y-scroll overflow-x-hidden [overflow-anchor:none] ${SCROLLBAR} ${this.short ? "[--stats-max-rows:5]" : ""} ${chosenRows === null ? "" : CHOSEN_ROWS_ROOM}"
              style="grid-template-columns: subgrid; grid-column: 1 / -1;${
                chosenRows === null ? "" : ` --stats-rows: ${chosenRows};`
              }"
              data-rows=${chosenRows ?? nothing}
              role="rowgroup"
              @scroll=${this.onScroll}
              @pointerenter=${this.onListPointerMove}
              @pointermove=${this.onListPointerMove}
              @pointerleave=${this.onListPointerLeave}
            >
              ${repeat(
                items,
                (item) =>
                  "spacer" in item
                    ? `spacer-${item.from}`
                    : // Its own key: were the player back in the list, the
                      // closing row's element must not become their row.
                      `${item.placed.leaving ? "leaving" : "row"}-${
                        item.placed.row.key
                      }`,
                (item) =>
                  "spacer" in item
                    ? html`<div
                        class="stats-table-spacer col-span-full"
                        style="height: ${item.spacer}px"
                        aria-hidden="true"
                      ></div>`
                    : this.renderRow(
                        game,
                        columns,
                        item.placed,
                        item.index,
                        block,
                        item.placed.leaving
                          ? undefined
                          : trends.get(item.placed.row.key),
                      ),
              )}
            </div>
          </div>
        </div>
        <column-tooltip
          .column=${this.tip?.column ?? null}
          .anchor=${this.tip?.anchor ?? null}
          .hint=${this.tip?.hint ?? false}
          .tooltipId=${this.tooltipId()}
        ></column-tooltip>
      </div>
    `;
  }
}
