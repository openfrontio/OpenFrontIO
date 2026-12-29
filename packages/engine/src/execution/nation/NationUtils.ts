import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  Cell,
  Difficulty,
  GameMode,
  Gold,
  PlayerType,
  Structures,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { assertNever, calculateBoundingBox } from "@openfront/engine-lib/Util";
import { Game, Player } from "../../game/Game";

/** Starting gold from which nations place many structures at once, ballooning their max troops */
const HIGH_STARTING_GOLD = 3_000_000n;

export function hasHighStartingGold(game: Game, player: Player): boolean {
  return game.config().startingGold(player.info()) >= HIGH_STARTING_GOLD;
}

/** Whether the player's team starts apart from the other teams, in a spawn area of its own */
export function startsInTeamSpawnArea(game: Game, player: Player): boolean {
  const team = player.team();
  return team !== null && game.teamSpawnArea(team) !== undefined;
}

/** Most minutes of income a nation saves up for; a target further off isn't worth holding back for, keyed by difficulty */
const SAVE_UP_HORIZON_MINUTES: Record<Difficulty, number> = {
  [Difficulty.Easy]: Infinity,
  [Difficulty.Medium]: Infinity,
  [Difficulty.Hard]: 5,
  [Difficulty.Impossible]: 6,
};

/** Whether `target` gold is close enough to save up for, given the nation's current income. */
export function isSaveUpWithinReach(
  game: Game,
  player: Player,
  target: Gold,
): boolean {
  const horizon =
    SAVE_UP_HORIZON_MINUTES[game.config().gameConfig().difficulty];
  const missing = Number(target - player.gold());
  if (horizon === Infinity || missing <= 0) return true;
  // Income grows about linearly over a game, so the current rate is about twice the average
  const minutes = Math.max(1, game.ticks() / 600);
  const incomePerMinute = (2 * Number(player.goldEarned())) / minutes;
  return missing <= incomePerMinute * horizon;
}

type Box = { min: Cell; max: Cell };

// A player's border bounding box, memoised per player. Valid while the
// player's tiles (hence border) are unchanged. Every nation samples the land
// leader each tick for its MIRV estimate, each walking the same whole border.
const borderBoxes = new WeakMap<Player, { tileVersion: number; box: Box }>();

function borderBoundingBox(mg: Game, player: Player): Box {
  const tileVersion = player.tileChangeVersion();
  const cached = borderBoxes.get(player);
  if (cached?.tileVersion === tileVersion) return cached.box;
  const box = calculateBoundingBox(mg, player.borderTiles());
  borderBoxes.set(player, { tileVersion, box });
  return box;
}

export function randTerritoryTileArray(
  random: PseudoRandom,
  mg: Game,
  player: Player,
  numTiles: number,
): TileRef[] {
  const boundingBox = borderBoundingBox(mg, player);
  const tiles: TileRef[] = [];
  for (let i = 0; i < numTiles; i++) {
    const tile = randTerritoryTile(random, mg, player, boundingBox);
    if (tile !== null) {
      tiles.push(tile);
    }
  }
  return tiles;
}

function randTerritoryTile(
  random: PseudoRandom,
  mg: Game,
  p: Player,
  boundingBox: Box | null = null,
): TileRef | null {
  // Prefer sampling inside the bounding box first (fast, usually good enough)
  boundingBox ??= calculateBoundingBox(mg, p.borderTiles());
  for (let i = 0; i < 100; i++) {
    const randX = random.nextInt(boundingBox.min.x, boundingBox.max.x);
    const randY = random.nextInt(boundingBox.min.y, boundingBox.max.y);
    if (!mg.isOnMap(new Cell(randX, randY))) {
      // Sanity check should never happen
      continue;
    }
    const randTile = mg.ref(randX, randY);
    if (mg.owner(randTile) === p) {
      return randTile;
    }
  }

  if (p.numTilesOwned() > 0 && p.numTilesOwned() <= 100) {
    return random.randElement(Array.from(p.tiles()));
  }

  return null;
}

// Ranks candidates by structures, troop-cap headroom, and tiles (normalized), returning the juiciest
export function findJuiciestTarget(
  game: Game,
  candidates: Player[],
): Player | null {
  if (candidates.length === 0) return null;

  const stats = candidates.map((p) => {
    // Defense posts and missile silos are defensive, not a prize worth
    // capturing - only count the rest of the structures.
    const structureCount = p
      .units()
      .reduce(
        (sum, u) =>
          Structures.has(u.type()) &&
          u.type() !== UnitType.DefensePost &&
          u.type() !== UnitType.MissileSilo
            ? sum + u.level()
            : sum,
        0,
      );
    const maxTroops = game.config().maxTroops(p);
    const troopGapRatio = maxTroops > 0 ? 1 - p.troops() / maxTroops : 0;
    return {
      player: p,
      structureCount,
      troopGapRatio,
      tiles: p.numTilesOwned(),
    };
  });

  const normalize = (value: number, values: number[]): number => {
    const min = Math.min(...values);
    const max = Math.max(...values);
    return max > min ? (value - min) / (max - min) : 0;
  };
  const structureCounts = stats.map((s) => s.structureCount);
  const troopGapRatios = stats.map((s) => s.troopGapRatio);
  const tileCounts = stats.map((s) => s.tiles);

  let best: Player | null = null;
  let bestScore = -Infinity;
  for (const s of stats) {
    const juiciness =
      normalize(s.structureCount, structureCounts) +
      normalize(s.troopGapRatio, troopGapRatios) +
      normalize(s.tiles, tileCounts);
    if (juiciness > bestScore) {
      bestScore = juiciness;
      best = s.player;
    }
  }
  return best;
}

// How many times the upper median land of the next ten players the leader must own
// to count as a runaway leader. Easy nations never notice one.
function runawayLeadFactor(difficulty: Difficulty): number | null {
  switch (difficulty) {
    case Difficulty.Easy:
      return null;
    case Difficulty.Medium:
      return 6;
    case Difficulty.Hard:
      return 4;
    case Difficulty.Impossible:
      return 3;
    default:
      assertNever(difficulty);
  }
}

/** Game time before which nations ignore who leads: early leads are mostly a good spawn */
const LEADER_MIN_TICKS = 8 * 600;
const RUNAWAY_LEADER_FIELD = 10;

function leadsCount(game: Game): boolean {
  return (
    game.config().gameConfig().gameMode === GameMode.FFA &&
    game.ticks() - game.config().numSpawnPhaseTurns() >= LEADER_MIN_TICKS
  );
}

// The FFA player (not a bot) owning the most land, if it is far enough ahead
// of the field that nations should stop helping it and start pressuring it
export function findRunawayLeader(game: Game): Player | null {
  const factor = runawayLeadFactor(game.config().gameConfig().difficulty);
  if (factor === null || !leadsCount(game)) return null;

  const ranked = game
    .players()
    .filter((p) => p.type() !== PlayerType.Bot)
    .sort((a, b) => b.numTilesOwned() - a.numTilesOwned());
  if (ranked.length < 2) return null;
  const field = ranked.slice(1, 1 + RUNAWAY_LEADER_FIELD);
  const median = field[Math.ceil(field.length / 2) - 1].numTilesOwned();
  return ranked[0].numTilesOwned() >= median * factor ? ranked[0] : null;
}

/** Lead in share of the land without fallout over a runaway leader's neighbors from which they nuke it; twice that for its rivals elsewhere, keyed by difficulty */
const RUNAWAY_NUKE_LEAD: Record<Difficulty, number | null> = {
  [Difficulty.Easy]: null, // Never notices a runaway leader
  [Difficulty.Medium]: 0.3,
  [Difficulty.Hard]: 0.2,
  [Difficulty.Impossible]: 0.1,
};

/** The biggest players after a leader, which still race it for the win wherever they are. */
const LEADER_RIVALS = 3;

/**
 * The runaway leader, if it isn't us or a friend and is far enough ahead of us to nuke.
 * Only its neighbors and rivals bother: a small player far away keeps to its own game.
 */
export function runawayLeaderToNuke(game: Game, player: Player): Player | null {
  const lead = RUNAWAY_NUKE_LEAD[game.config().gameConfig().difficulty];
  if (lead === null) return null;
  const leader = findRunawayLeader(game);
  if (leader === null || leader === player || player.isFriendly(leader)) {
    return null;
  }
  const land = game.numLandTiles() - game.numTilesWithFallout();
  if (land <= 0) return null;
  // Land first: walking the border is the costly part
  const ahead = leader.numTilesOwned() / land - player.numTilesOwned() / land;
  if (ahead <= lead) return null;
  if (ahead > lead * 2 && isRivalOf(game, player, leader)) return leader;
  return player.sharesBorderWith(leader) ? leader : null;
}

/** Whether player borders the leader or is one of its rivals, so stopping it is player's business. */
export function racesLeader(
  game: Game,
  player: Player,
  leader: Player,
): boolean {
  return player.sharesBorderWith(leader) || isRivalOf(game, player, leader);
}

/** Whether player is one of the biggest players after leader. */
export function isRivalOf(game: Game, player: Player, leader: Player): boolean {
  let ahead = 0;
  for (const p of game.players()) {
    if (p === player || p === leader || p.type() === PlayerType.Bot) continue;
    if (p.numTilesOwned() > player.numTilesOwned()) ahead++;
    if (ahead >= LEADER_RIVALS) return false;
  }
  return true;
}

/** Gold a nation keeps for nukes at the runaway leader. */
export interface NukeFund {
  nukeFund(): Gold;
  spendNukeFund(cost: Gold): void;
}

/** The FFA player (not a bot) owning the most land, once early leads count */
export function findLandLeader(game: Game): Player | null {
  if (!leadsCount(game)) return null;
  let leader: Player | null = null;
  for (const p of game.players()) {
    if (p.type() === PlayerType.Bot) continue;
    if (leader === null || p.numTilesOwned() > leader.numTilesOwned()) {
      leader = p;
    }
  }
  return leader;
}
