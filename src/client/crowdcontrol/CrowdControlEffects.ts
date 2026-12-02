import { UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  CROWD_CONTROL_MAX_DURATION_SEC,
  CrowdControlGameEffect,
  CrowdControlGameEffects,
  CrowdControlTimedEffect,
  CrowdControlTimedEffects,
} from "@openfront/engine-api/Schemas";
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

// Effects that would do nothing right now, so the viewer gets their coins
// back. The engine still copes if the state changes before the intent lands.
const PRECONDITIONS: Partial<
  Record<CrowdControlGameEffect, (me: PlayerView, game: GameView) => boolean>
> = {
  nuke_strike: (_, game) => !game.config().isUnitDisabled(UnitType.AtomBomb),
  airstrike: (_, game) => !game.config().isUnitDisabled(UnitType.AtomBomb),
  earthquake: (me) => hasStructure(me, () => true),
  renovation: (me) => hasStructure(me, (t) => t !== UnitType.DefensePost),
  backstab: (me) => me.alliances().length > 0,
  cold_feet: (me) => me.outgoingAttacks().length > 0,
};

function hasStructure(me: PlayerView, ok: (t: UnitType) => boolean): boolean {
  return me
    .units(...STRUCTURES)
    .some((u) => ok(u.type()) && !u.isUnderConstruction());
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
): boolean {
  return PRECONDITIONS[effect]?.(me, game) ?? true;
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
