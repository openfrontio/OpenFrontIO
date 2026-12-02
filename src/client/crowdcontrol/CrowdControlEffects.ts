import {
  CrowdControlGameEffect,
  CrowdControlGameEffects,
} from "@openfront/engine-api/Schemas";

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

export function isScreenEffect(id: string): id is CrowdControlScreenEffect {
  return Object.prototype.hasOwnProperty.call(CrowdControlScreenEffects, id);
}

export function isGameEffect(id: string): id is CrowdControlGameEffect {
  return (CrowdControlGameEffects as readonly string[]).includes(id);
}

export function allCrowdControlEffectIds(): string[] {
  return [
    ...Object.keys(CrowdControlScreenEffects),
    ...CrowdControlGameEffects,
  ];
}
