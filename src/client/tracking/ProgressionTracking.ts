import type { GameXpResponse } from "@openfront/shared/ApiSchemas";
import type { GameXpPanelState } from "../components/GameXpPanel";
import { analytics, type EventTracker } from "./Analytics";

// Progression analytics (OPE-942): whether players look at their level and
// XP at all. A progression_view when a Progression tab shows, and an
// xp_panel_view when the end screen's XP panel shows. The XP and levels
// themselves come from the database; these only say they were seen. Never
// carries a player id, the viewed player's included.

// Where a Progression tab was opened from: the Account page's tab, a player
// profile's tab, or a link that named the tab.
export type ProgressionViewSource = "account" | "profile" | "link";

// The XP panel's own states (GameXpPanelState), as sent. "final" is the
// server's figure; the ineligible ones are a game that earned no XP.
export type XpPanelViewState =
  | "signed_out"
  | "awaiting_end"
  | "provisional"
  | "provisional_ineligible"
  | "calculating"
  | "final"
  | "ineligible";

type Events = Pick<EventTracker, "track">;

// The API's Count: a field outside it would get the whole batch refused.
function count(n: number): number | undefined {
  return Number.isSafeInteger(n) && n >= 0 && n <= 2_147_483_647
    ? n
    : undefined;
}

export function trackProgressionView(
  view: {
    source: ProgressionViewSource;
    own: boolean;
    level: number;
    prestige: number;
  },
  events: Events = analytics(),
): void {
  try {
    const level = count(view.level);
    const prestige = count(view.prestige);
    events.track({
      event: "progression_view",
      source: view.source,
      own: view.own,
      ...(level !== undefined ? { level } : {}),
      ...(prestige !== undefined ? { prestige } : {}),
    });
  } catch {
    // Analytics must never break the page.
  }
}

/** What an XP panel showing `view` is sent as; null when it shows nothing. */
export function xpPanelView(
  view: GameXpPanelState,
): { state: XpPanelViewState; xp?: number; levels_gained?: number } | null {
  let state: XpPanelViewState;
  let response: GameXpResponse;
  switch (view.kind) {
    case "hidden":
      return null;
    case "signed_out":
    case "awaiting_end":
    case "calculating":
      return { state: view.kind };
    case "provisional":
      response = view.provisional.response;
      state = response.eligible ? "provisional" : "provisional_ineligible";
      break;
    case "result":
      response = view.data;
      state = response.eligible ? "final" : "ineligible";
      break;
  }
  if (!response.eligible) return { state };
  const xp = count(response.breakdown.total);
  const levels = count(response.levelsReached.length);
  return {
    state,
    ...(xp !== undefined ? { xp } : {}),
    ...(levels !== undefined ? { levels_gained: levels } : {}),
  };
}

/**
 * The end screen's xp_panel_views for one game: one for each state the
 * panel is seen in (at death, then at the end, say), never again for the
 * same state, and nothing for the reveal's steps.
 */
export class XpPanelViews {
  private gameId: string | null = null;
  private sent = new Set<XpPanelViewState>();

  // Replaceable for tests; the page's tracker otherwise, made on first use.
  constructor(private readonly events?: Events) {}

  /** The panel is on screen showing `view`, at the end of `game`. */
  shown(game: { gameID(): string }, view: GameXpPanelState): void {
    try {
      const gameId = game.gameID();
      if (gameId !== this.gameId) {
        this.gameId = gameId;
        this.sent = new Set();
      }
      const props = xpPanelView(view);
      if (props === null || this.sent.has(props.state)) return;
      this.sent.add(props.state);
      (this.events ?? analytics()).track({ event: "xp_panel_view", ...props });
    } catch {
      // Analytics must never break the end screen.
    }
  }
}
