import { TileRef } from "@openfront/engine-api/game/GameMap";
import { PlayerType, UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  CROWD_CONTROL_LAND_MIN,
  CROWD_CONTROL_MAX_DURATION_SEC,
  crowdControlNukeMinTiles,
  CrowdControlGameEffect,
  CrowdControlGameEffects,
  CrowdControlTimedEffect,
  CrowdControlTimedEffects,
} from "@openfront/engine-api/Schemas";
import { spawnImmunityBlocksAttack } from "@openfront/engine-lib/game/SpawnImmunity";
import type { GameView, PlayerView } from "../view";

// Screen effects only change what the streamer sees, so they skip the engine
// and work in any game Crowd Control is connected to.
export const CrowdControlScreenEffects = {
  screen_shake: { durationSec: 15 },
  grayscale: { durationSec: 30 },
  blur: { durationSec: 15 },
  invert_colors: { durationSec: 20 },
  zoom_out: { durationSec: null },
} as const satisfies Record<string, { durationSec: number | null }>;

export type CrowdControlScreenEffect = keyof typeof CrowdControlScreenEffects;

// Rolled on the client, so the viewer learns what they got and the roll only
// lands on effects that would do something.
export const MYSTERY_BOX = "mystery_box";

// Defaults for the menu; streamers can change them in Crowd Control.
export const CrowdControlTimedGameEffects = {
  gold_rush: { durationSec: 30 },
  recession: { durationSec: 30 },
  adrenaline: { durationSec: 20 },
  famine: { durationSec: 20 },
} as const satisfies Record<CrowdControlTimedEffect, { durationSec: number }>;

const STRUCTURES = [
  UnitType.City,
  UnitType.Port,
  UnitType.Factory,
  UnitType.DefensePost,
  UnitType.SAMLauncher,
  UnitType.MissileSilo,
];

// What lies across the streamer's border, read from the worker's border
// tiles. Land contact only, as the engine's targeting is.
export interface Neighbourhood {
  unownedLand: boolean;
  // Unowned land free of fallout, which an attack can enter.
  openLand: boolean;
  rivals: PlayerView[];
  coast: boolean;
}

export function neighbourhood(
  game: GameView,
  me: PlayerView,
  borderTiles: Iterable<TileRef>,
): Neighbourhood {
  const near: Neighbourhood = {
    unownedLand: false,
    openLand: false,
    rivals: [],
    coast: false,
  };
  const rivals = new Set<number>();
  for (const border of borderTiles) {
    game.forEachNeighbor(border, (n) => {
      if (game.isOcean(n)) near.coast = true;
      if (!game.isLand(n) || game.isImpassable(n)) return;
      if (!game.hasOwner(n)) {
        near.unownedLand = true;
        if (!game.hasFallout(n)) near.openLand = true;
      } else if (game.ownerID(n) !== me.smallID()) {
        rivals.add(game.ownerID(n));
      }
    });
  }
  for (const id of rivals) {
    const p = game.playerBySmallID(id);
    if (p.isPlayer() && p.isAlive()) near.rivals.push(p);
  }
  return near;
}

// near is null until the first border read, and lets anything through.
type Precondition = (
  me: PlayerView,
  game: GameView,
  near: Neighbourhood | null,
) => boolean;

function hasRival(me: PlayerView, near: Neighbourhood | null): boolean {
  return near === null || near.rivals.some((r) => !me.isFriendly(r));
}

// The rivals the engine's berserk can attack (Player.canAttackPlayer).
function hasAttackableRival(
  me: PlayerView,
  game: GameView,
  near: Neighbourhood | null,
): boolean {
  return (
    near === null ||
    near.rivals.some(
      (r) => !me.isFriendly(r) && !spawnImmunityBlocksAttack(me, r, game),
    )
  );
}

function canNuke(game: GameView): boolean {
  return (
    !game.config().isUnitDisabled(UnitType.AtomBomb) &&
    !game.isSpawnImmunityActive()
  );
}

function belowMaxTroops(me: PlayerView, game: GameView): boolean {
  return me.troops() < game.config().maxTroops(me);
}

function hasNation(me: PlayerView, game: GameView): boolean {
  return game
    .players()
    .some((p) => p !== me && p.isAlive() && p.type() === PlayerType.Nation);
}

// Effects that would do nothing right now, so the viewer gets their coins
// back. The engine still copes if the state changes before the intent lands.
const PRECONDITIONS: Partial<Record<CrowdControlGameEffect, Precondition>> = {
  nuke_strike: (me, game) =>
    canNuke(game) &&
    me.numTilesOwned() >=
      crowdControlNukeMinTiles(
        game.config().nukeMagnitudes(UnitType.AtomBomb).outer,
      ),
  airstrike: (me, game, near) => canNuke(game) && hasRival(me, near),
  pirate_warship: (_, game, near) =>
    !game.config().isUnitDisabled(UnitType.Warship) && (near?.coast ?? true),
  rebel_nation: (me) => me.numTilesOwned() > CROWD_CONTROL_LAND_MIN,
  // The engine takes a quarter, rounded down.
  tax_gold: (me) => me.gold() >= 4n,
  plague: (me) => Math.floor(me.troops() / 4) > 0,
  robin_hood: (me, game) =>
    game.players().some((p) => p !== me && p.isAlive() && p.gold() >= 4n),
  land_grab: (_, __, near) => near?.unownedLand ?? true,
  border_dispute: (me, _, near) =>
    me.numTilesOwned() > 1 &&
    (near === null || near.rivals.some((r) => !me.isOnSameTeam(r))),
  reinforcements: (me, game) =>
    Math.floor(me.troops() / 4) > 0 && belowMaxTroops(me, game),
  adrenaline: belowMaxTroops,
  charm_offensive: hasNation,
  diplomatic_incident: hasNation,
  berserk: (me, game, near) =>
    Math.floor(me.troops() / 5) > 0 &&
    (near?.openLand === true || hasAttackableRival(me, game, near)),
  boomtown: (_, game) => !game.config().isUnitDisabled(UnitType.City),
  fortify: (_, game) => !game.config().isUnitDisabled(UnitType.DefensePost),
  earthquake: (me) => hasStructure(me, () => true),
  renovation: (me) => hasStructure(me, (t) => t !== UnitType.DefensePost),
  backstab: (me) => me.alliances().length > 0,
  cold_feet: (me) => me.outgoingAttacks().some((a) => !a.retreating),
};

function hasStructure(me: PlayerView, ok: (t: UnitType) => boolean): boolean {
  return me
    .units(...STRUCTURES)
    .some(
      (u) =>
        ok(u.type()) &&
        !u.isUnderConstruction() &&
        u.markedForDeletion() === false,
    );
}

export function isScreenEffect(id: string): id is CrowdControlScreenEffect {
  return Object.prototype.hasOwnProperty.call(CrowdControlScreenEffects, id);
}

export function isGameEffect(id: string): id is CrowdControlGameEffect {
  return (CrowdControlGameEffects as readonly string[]).includes(id);
}

export function isTimedGameEffect(id: string): id is CrowdControlTimedEffect {
  return (CrowdControlTimedEffects as readonly string[]).includes(id);
}

export function gameEffectApplies(
  effect: CrowdControlGameEffect,
  me: PlayerView,
  game: GameView,
  near: Neighbourhood | null,
): boolean {
  return PRECONDITIONS[effect]?.(me, game, near) ?? true;
}

export function clampDurationSec(sec: number): number {
  return Math.min(CROWD_CONTROL_MAX_DURATION_SEC, Math.max(1, Math.round(sec)));
}

export function allCrowdControlEffectIds(): string[] {
  return [
    ...Object.keys(CrowdControlScreenEffects),
    ...CrowdControlGameEffects,
    MYSTERY_BOX,
  ];
}
