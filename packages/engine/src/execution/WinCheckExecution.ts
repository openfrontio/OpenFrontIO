import {
  ColoredTeams,
  GameMode,
  GameType,
  PlayerType,
  RankedType,
  Team,
} from "@openfront/engine-api/game/GameTypes";
import { matchRules } from "@openfront/engine-api/game/MatchRules";
import { z } from "zod";
import { Execution, Game } from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type { ExecRecord, SnapshotReader } from "../snapshot/SnapshotContext";

// Finish before the server's three-hour hard kill.
const HARD_TIME_LIMIT_SECONDS = 170 * 60;

export function isThroneTimeLimitReached(game: Game): boolean {
  const { gameType, maxTimerValue } = game.config().gameConfig();
  const elapsed = game.elapsedGameSeconds();
  return (
    elapsed >= HARD_TIME_LIMIT_SECONDS ||
    (gameType === GameType.Private &&
      !!maxTimerValue &&
      elapsed >= maxTimerValue * 60)
  );
}

export class WinCheckExecution implements Execution {
  private active = true;

  private mg: Game | null = null;

  private checkedRankedSpawns = false;

  constructor() {}

  init(mg: Game, ticks: number) {
    this.mg = mg;
  }

  tick(ticks: number) {
    if (this.mg === null) throw new Error("Not initialized");

    const config = this.mg.config();
    const isThroneMode = config.isKingOfTheHill();
    if (isThroneMode) {
      if (this.mg.getWinner() !== null) {
        this.active = false;
        return;
      }
      // Check every tick, before the game advances throne construction.
      // Both time limits settle the game without inventing a land victory.
      if (isThroneTimeLimitReached(this.mg)) {
        this.mg.setWinner(null, this.mg.stats().stats());
        this.active = false;
        return;
      }
    }
    if (ticks % 10 !== 0) return;

    if (isThroneMode) {
      const { gameType, winThresholdTenths } = config.gameConfig();
      // Public rotation is won by completing a throne. A hosted lobby
      // can opt in to land victory even when it is publicly listed.
      if (gameType !== GameType.Private) return;

      const elapsed = this.mg.elapsedGameSeconds();
      const overtime = config.overtimeConfig();
      if (
        typeof winThresholdTenths !== "number" &&
        (!overtime.enabled || elapsed < overtime.startMinutes * 60)
      ) {
        return;
      }
    }

    if (this.checkRankedTeamCancelled()) {
      return;
    }

    if (config.gameConfig().gameMode === GameMode.FFA) {
      this.checkWinnerFFA();
    } else {
      this.checkWinnerTeam();
    }
  }

  // A ranked 2v2 or clan wars match is void unless every matched player
  // actually spawned — a player who never joined isn't in the game at all, and
  // one who idled through the spawn phase never placed a spawn. Either way the
  // match would be lopsided, so end it with no winner (the record is archived
  // winnerless and never ranked). Runs once, on the first check after the
  // spawn phase ends (this execution is inactive during the spawn phase).
  private checkRankedTeamCancelled(): boolean {
    if (this.mg === null) throw new Error("Not initialized");
    if (this.checkedRankedSpawns) {
      return false;
    }
    this.checkedRankedSpawns = true;
    const gameConfig = this.mg.config().gameConfig();
    if (!isRankedTeamGame(matchRules(gameConfig))) {
      return false;
    }
    // allPlayers: players() hides tile-less players, which is exactly what a
    // never-spawned player is.
    const spawned = this.mg
      .allPlayers()
      .filter((p) => p.type() === PlayerType.Human && p.hasSpawned()).length;
    const expected = gameConfig.maxPlayers ?? 0;
    if (spawned >= expected) {
      return false;
    }
    console.log(
      `ranked ${gameConfig.rankedType} cancelled: only ${spawned}/${expected} players spawned`,
    );
    this.mg.setWinner(null, this.mg.stats().stats());
    this.active = false;
    return true;
  }

  checkWinnerFFA(): void {
    if (this.mg === null) throw new Error("Not initialized");
    const sorted = this.mg
      .players()
      .sort((a, b) => b.numTilesOwned() - a.numTilesOwned());
    if (sorted.length === 0) {
      return;
    }

    // The tutorial is won by conquering its two nations, and
    // nothing else ends it: no tile share, no timer.
    if (this.mg.config().gameConfig().tutorial) {
      if (sorted.every((p) => p.type() === PlayerType.Human)) {
        this.mg.setWinner(sorted[0], this.mg.stats().stats());
        this.active = false;
      }
      return;
    }

    // Ranked 1v1 and FFA end when one connected human is left: everyone else
    // is dead or gone. A casual 1v1 plays by the same rules.
    const rankedType = matchRules(this.mg.config().gameConfig());
    if (
      rankedType === RankedType.OneVOne ||
      rankedType === RankedType.FreeForAll
    ) {
      const humans = sorted.filter(
        (p) => p.type() === PlayerType.Human && !p.isDisconnected(),
      );
      if (humans.length === 1) {
        this.mg.setWinner(humans[0], this.mg.stats().stats());
        console.log(`${humans[0].name()} has won the game`);
        this.active = false;
        return;
      }
    }

    // A bot can't win ranked FFA: the API only rates a winner who was in the
    // match, so the largest human takes the threshold or the timer. Ranked 1v1
    // keeps the old rule so archived 1v1 replays still resolve the same way.
    const contenders =
      rankedType === RankedType.FreeForAll
        ? sorted.filter((p) => p.type() === PlayerType.Human)
        : sorted;
    const max = contenders[0];
    if (max === undefined) {
      return;
    }
    if (this.hasWon(max.numTilesOwned())) {
      this.mg.setWinner(max, this.mg.stats().stats());
      console.log(`${max.name()} has won the game`);
      this.active = false;
    }
  }

  // Hold more than the required share of non-fallout land, or outlast the
  // lobby timer / hard limit.
  private hasWon(tilesOwned: number): boolean {
    if (this.mg === null) throw new Error("Not initialized");
    const timeElapsed = this.mg.elapsedGameSeconds();
    // null (host lobby, timer off) means no timer, same as undefined.
    const maxTimerValue = this.mg.config().gameConfig().maxTimerValue;
    if (
      maxTimerValue !== undefined &&
      maxTimerValue !== null &&
      timeElapsed >= maxTimerValue * 60
    ) {
      return true;
    }
    if (
      timeElapsed >= HARD_TIME_LIMIT_SECONDS &&
      !this.mg.config().isKingOfTheHill()
    ) {
      return true;
    }
    const numTilesWithoutFallout =
      this.mg.numLandTiles() - this.mg.numTilesWithFallout();
    // Cross-multiplied: the threshold is in whole tenths of a percent, so
    // this is exact integer math.
    return (
      tilesOwned * 1000 >
      numTilesWithoutFallout *
        this.mg.config().percentageTilesOwnedToWinTenths(timeElapsed)
    );
  }

  checkWinnerTeam(): void {
    if (this.mg === null) throw new Error("Not initialized");

    if (isRankedTeamGame(matchRules(this.mg.config().gameConfig()))) {
      // players() only returns alive players, so a team drops out of this set
      // once every member is dead or disconnected.
      const teamsRemaining = new Set<Team>();
      for (const player of this.mg.players()) {
        if (player.type() !== PlayerType.Human || player.isDisconnected()) {
          continue;
        }
        const team = player.team();
        if (team !== null) {
          teamsRemaining.add(team);
        }
      }
      if (teamsRemaining.size === 1) {
        const [winner] = teamsRemaining;
        this.mg.setWinner(winner, this.mg.stats().stats());
        console.log(`${winner} has won the game`);
        this.active = false;
        return;
      }
    }

    const teamToTiles = new Map<Team, number>();
    for (const player of this.mg.players()) {
      const team = player.team();
      // Sanity check, team should not be null here
      if (team === null) continue;
      teamToTiles.set(
        team,
        (teamToTiles.get(team) ?? 0) + player.numTilesOwned(),
      );
    }
    const sorted = Array.from(teamToTiles.entries()).sort(
      (a, b) => b[1] - a[1],
    );
    if (sorted.length === 0) {
      return;
    }
    const max = sorted[0];
    if (this.hasWon(max[1])) {
      if (max[0] === ColoredTeams.Bot) return;
      this.mg.setWinner(max[0], this.mg.stats().stats());
      console.log(`${max[0]} has won the game`);
      this.active = false;
    }
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(): ExecRecord {
    return WinCheckExecutionSnapshot.write({
      active: this.active,
      initialized: this.mg !== null,
      checkedRankedSpawns: this.checkedRankedSpawns,
    });
  }

  restoreSnapshot(s: WinCheckState, r: SnapshotReader): void {
    this.active = s.active;
    this.mg = s.initialized ? r.game : null;
    this.checkedRankedSpawns = s.checkedRankedSpawns;
  }
}

// Ranked team modes: matchmade teams that must all show up, and that win by
// outlasting every other team.
function isRankedTeamGame(rankedType: RankedType | undefined): boolean {
  return (
    rankedType === RankedType.TwoVTwo || rankedType === RankedType.ClanWars
  );
}

const WinCheckStateSchema = z.object({
  active: z.boolean(),
  initialized: z.boolean(),
  checkedRankedSpawns: z.boolean(),
});
type WinCheckState = z.infer<typeof WinCheckStateSchema>;

export const WinCheckExecutionSnapshot = execSnapshotType({
  name: "WinCheck",
  version: 1,
  schema: WinCheckStateSchema,
  cls: () => WinCheckExecution,
});
