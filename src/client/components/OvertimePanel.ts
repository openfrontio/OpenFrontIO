import {
  ColoredTeams,
  GameMode,
  Team,
} from "@openfront/engine-api/game/GameTypes";
import { html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import { translateText } from "../Utils";
import { GameView, PlayerView } from "../view";

export interface OvertimeReadout {
  // The share of land (in %) first place has to hold to win right now.
  requiredPct: number;
  // The side closest to winning, or null when nobody can win on tiles.
  leader: { name: string; isMine: boolean } | null;
  // First place's share of land, in %, and floored to a whole number for text.
  leaderPct: number;
  leaderPctShown: number;
  // Another side is in front of yours (never for spectators and replays,
  // who have no side to root for).
  opponentLeads: boolean;
}

/**
 * What the Overtime readouts show, or null before the start minute and when
 * the mode is off. Shared by the panel under the timer (lg and up) and the
 * strip across the top of the screen (overtime-bar, below lg).
 */
export function overtimeReadout(game: GameView): OvertimeReadout | null {
  const sd = game.config().overtimeConfig();
  const elapsed = Math.floor(game.elapsedGameSeconds());
  if (!sd.enabled || elapsed < sd.startMinutes * 60) return null;

  const land = game.numLandTiles() - game.numTilesWithFallout();
  // The exact bar the sim checks — one shared formula, never re-derived
  // here (see Config.percentageTilesOwnedToWin).
  const requiredPct = game.config().percentageTilesOwnedToWin(elapsed);
  const leader = firstPlace(game);
  const leaderPct =
    land > 0 && leader !== null ? (leader.tiles / land) * 100 : 0;
  return {
    requiredPct,
    leader,
    leaderPct,
    // Floored, so we never overstate the leader's share against the
    // "hold more than X%" bar.
    leaderPctShown: Math.floor(leaderPct),
    opponentLeads:
      leader !== null && game.myPlayer() !== null && !leader.isMine,
  };
}

// The side closest to winning, judged the way WinCheckExecution judges it:
// the top alive player in FFA, the top team by combined alive tiles
// otherwise. `isMine` says whether that side is the viewer's own (always
// false for spectators and replay viewers, who have no side).
function firstPlace(game: GameView): {
  name: string;
  tiles: number;
  isMine: boolean;
} | null {
  const me = game.myPlayer();
  const alive = game.playerViews().filter((p) => p.isAlive());
  if (game.config().gameConfig().gameMode === GameMode.FFA) {
    let top: PlayerView | null = null;
    for (const p of alive) {
      if (top === null || p.numTilesOwned() > top.numTilesOwned()) top = p;
    }
    return top !== null
      ? {
          name: top.displayName(),
          tiles: top.numTilesOwned(),
          isMine: me !== null && top.id() === me.id(),
        }
      : null;
  }
  const teamTiles = new Map<Team, number>();
  for (const p of alive) {
    const team = p.team();
    if (team === null) continue;
    teamTiles.set(team, (teamTiles.get(team) ?? 0) + p.numTilesOwned());
  }
  let topTeam: [Team, number] | null = null;
  for (const entry of teamTiles) {
    if (topTeam === null || entry[1] > topTeam[1]) topTeam = entry;
  }
  // While the bot team holds the most tiles nobody can win on tiles: the
  // sim's win check only ever evaluates the overall max and bails out for
  // bots, never falling through to the runner-up. So there is no first
  // place to show — not the bot team (it can't win) and not the runner-up
  // (its bar crossing the threshold wouldn't end the game).
  if (topTeam !== null && topTeam[0] === ColoredTeams.Bot) return null;
  return topTeam !== null
    ? {
        name: teamDisplayName(topTeam[0]),
        tiles: topTeam[1],
        isMine: me !== null && me.team() === topTeam[0],
      }
    : null;
}

// Localized team name (e.g. "Red"); falls back to the raw id for numbered teams.
function teamDisplayName(team: Team): string {
  const key = `team_colors.${team.toLowerCase()}`;
  const translated = translateText(key);
  return translated !== key ? translated : team;
}

/**
 * The Overtime readout: once the mode has kicked in, shows the shrinking
 * tile share required to win against first place's current share (the top
 * player in FFA, the top team otherwise — the same split WinCheckExecution
 * judges). Embedded by game-right-sidebar so it stacks under the game timer,
 * like the doomsday-clock panel; below lg the sidebar hides it and
 * overtime-bar shows the same readout across the top of the screen instead.
 * Hidden before the start minute, when the mode is off, and after a winner.
 * First place is global info, so spectators and eliminated players see the
 * full readout too.
 */
@customElement("overtime-panel")
export class OvertimePanel extends LitElement {
  @property({ attribute: false }) game!: GameView;
  @property({ attribute: false }) hasWinner = false;
  // Bumped by the parent each tick so the readout advances every second.
  @property({ attribute: false }) refreshKey = 0;

  // Light DOM so Tailwind classes apply and it stacks in the parent's flex.
  createRenderRoot() {
    return this;
  }

  render() {
    const r = this.game && !this.hasWinner ? overtimeReadout(this.game) : null;
    this.style.display = r !== null ? "block" : "none";
    if (r === null) return html``;
    const { requiredPct, leader, leaderPct, leaderPctShown } = r;
    // Green when your own side is in front — or when you have no side to
    // root for (spectators, replays) — red when another side is closest to
    // winning.
    const barClass = r.opponentLeads ? "bg-red-400" : "bg-green-400";

    const panel =
      "w-fit flex flex-col gap-1.5 py-2 px-4 hud-panel rounded-l-lg text-white text-sm";

    return html`
      <div class="${panel}">
        <div class="flex items-center justify-between gap-3">
          <span class="font-bold tracking-wide text-orange-400">
            ${translateText("overtime.title")}
          </span>
          <span class="text-orange-300 font-bold">
            ${translateText("overtime.to_win", { pct: requiredPct })}
          </span>
        </div>
        <div class="relative h-2.5 w-52 overflow-hidden rounded bg-gray-600/60">
          <!-- first place's held share (green when that's your side, red when
               an opponent leads) vs the shrinking win threshold (orange bar):
               the gap between them is how close the game is to ending. -->
          <div
            class="absolute inset-y-0 left-0 ${barClass}"
            style="width:${Math.min(100, leaderPct)}%"
          ></div>
          <div
            class="absolute inset-y-0 w-0.5 bg-orange-400"
            style="left:${Math.min(100, requiredPct)}%"
          ></div>
        </div>
        ${
          leader !== null
            ? html`<div class="text-xs text-gray-300">
                ${translateText("overtime.first_place", {
                  name: leader.name,
                  pct: leaderPctShown,
                })}
              </div>`
            : ""
        }
      </div>
    `;
  }
}
