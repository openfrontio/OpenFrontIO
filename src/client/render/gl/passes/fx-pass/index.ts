/**
 * FxPass — orchestrates four independent GPU effect sub-passes:
 *   1. FxSpritePass    — animated sprite atlas (explosions, dust, conquest)
 *   2. FxShockwavePass — procedural rings for nuke/SAM events
 *   3. FxBlastPass     — the new nuke explosion styles, instead of 1 and 2
 *   4. FxAttackRingPass — persistent rings at transport ship targets
 *
 * Spawn events that produce both a sprite and a shockwave (nukes, SAM
 * interceptions) are coordinated here so each sub-pass stays self-contained.
 */

import type { UnitType } from "@openfront/engine-api/game/GameTypes";
import type { Config } from "@openfront/engine-lib/configuration/Config";
import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import {
  isNewExplosionStyle,
  type NewExplosionStyle,
} from "@openfront/shared/EffectSettings";
import type {
  AttackRingInput,
  ConquestFx,
  DeadUnitFx,
  NukeExplosionRenderParams,
  RendererConfig,
} from "../../../types";
import { UNIT_TYPE_TO_NUKE_TYPE } from "../../../types";
import type { RenderSettings } from "../../RenderSettings";
import type { SeasonalArt } from "../../SeasonalArt";
import { GLContextLostError } from "../../utils/GlUtils";
import { MAX_EXPLOSION_DURATION_MS } from "./BlastLimits";
import { FxAttackRingPass } from "./FxAttackRingPass";
import { FxBlastPass } from "./FxBlastPass";
import { nukeExplosionRadius } from "./FxSettings";
import {
  calculateExplosionDurationMs,
  FxShockwavePass,
} from "./FxShockwavePass";
import { FxSpritePass } from "./FxSpritePass";

export type { AttackRingInput } from "../../../types";
export { calculateExplosionDurationMs, MAX_EXPLOSION_DURATION_MS };

// What FxPass calls on each sub-pass. A sub-pass whose program fails to build
// is replaced by a no-op of the same shape (see buildOptional).
type SpritePass = Pick<
  FxSpritePass,
  | "spawnFxForUnit"
  | "applyRailroadDust"
  | "applyConquestEvents"
  | "spawnAmbientFx"
  | "tick"
  | "draw"
  | "setTimeFn"
  | "clear"
  | "dispose"
>;
type ShockwavePass = Pick<
  FxShockwavePass,
  | "pushNukeShockwave"
  | "pushSAMShockwave"
  | "tick"
  | "draw"
  | "setTimeFn"
  | "clear"
  | "dispose"
>;
type BlastPass = Pick<
  FxBlastPass,
  | "prepare"
  | "isPending"
  | "push"
  | "tick"
  | "drawSheet"
  | "draw"
  | "setTimeFn"
  | "clear"
  | "dispose"
>;
type AttackRingPass = Pick<
  FxAttackRingPass,
  "update" | "tick" | "draw" | "clear" | "dispose"
>;

const noop = () => {};
const NOOP_SPRITE_PASS: SpritePass = {
  spawnFxForUnit: noop,
  applyRailroadDust: noop,
  applyConquestEvents: noop,
  spawnAmbientFx: noop,
  tick: noop,
  draw: noop,
  setTimeFn: noop,
  clear: noop,
  dispose: noop,
};
const NOOP_SHOCKWAVE_PASS: ShockwavePass = {
  pushNukeShockwave: noop,
  pushSAMShockwave: noop,
  tick: noop,
  draw: noop,
  setTimeFn: noop,
  clear: noop,
  dispose: noop,
};
// Takes no blast, so the normal explosion always plays.
const NOOP_BLAST_PASS: BlastPass = {
  prepare: noop,
  isPending: () => false,
  push: () => false,
  tick: noop,
  drawSheet: noop,
  draw: noop,
  setTimeFn: noop,
  clear: noop,
  dispose: noop,
};
const NOOP_ATTACK_RING_PASS: AttackRingPass = {
  update: noop,
  tick: noop,
  draw: noop,
  clear: noop,
  dispose: noop,
};

/**
 * Build a cosmetic sub-pass, or fall back to a no-op when its shader program
 * won't compile or link. Some drivers (Adreno 6xx/7xx under ANGLE) reject a
 * program with no info log; a player without explosions can still play, one
 * whose renderer setup threw cannot. The failure is still logged, so
 * telemetry keeps naming the program. A lost context is not a shader problem
 * and nothing else would draw either, so that one still propagates.
 */
function buildOptional<T>(build: () => T, fallback: T): T {
  try {
    return build();
  } catch (e) {
    if (e instanceof GLContextLostError) throw e;
    console.error(e);
    return fallback;
  }
}

export class FxPass {
  private spritePass: SpritePass;
  private shockwavePass: ShockwavePass;
  private blastPass: BlastPass;
  private attackRingPass: AttackRingPass;
  /** Blasts that start once their explosion is ready. */
  private readonly waiting: DeadUnitFx[] = [];
  private mapW: number;
  private settings: RenderSettings;
  private timeFn: () => number = () => performance.now();

  constructor(
    gl: WebGL2RenderingContext,
    header: RendererConfig,
    settings: RenderSettings,
    private config: Config,
    seasonal?: SeasonalArt,
    /** Whether the player asked for less motion. Asked again for each explosion. */
    reducedMotion: () => boolean = () => false,
    /** Whether an explosion far out gets less detail. */
    simplifiesFarOut = true,
  ) {
    this.mapW = header.mapWidth;
    this.settings = settings;
    this.spritePass = buildOptional(
      () => new FxSpritePass(gl, header, settings, config, seasonal),
      NOOP_SPRITE_PASS,
    );
    this.shockwavePass = buildOptional(
      () => new FxShockwavePass(gl, settings),
      NOOP_SHOCKWAVE_PASS,
    );
    this.blastPass = buildOptional(
      () => new FxBlastPass(gl, settings, reducedMotion, simplifiesFarOut),
      NOOP_BLAST_PASS,
    );
    this.attackRingPass = buildOptional(
      () => new FxAttackRingPass(gl, settings),
      NOOP_ATTACK_RING_PASS,
    );
  }

  // -------------------------------------------------------------------------
  // Spawning — coordinated across sub-passes
  // -------------------------------------------------------------------------

  /** Gets a player's explosion style ready before its first blast with that bomb. */
  prepareExplosion(type: NewExplosionStyle, bomb: NukeExplosionType): void {
    this.blastPass.prepare(type, bomb);
  }

  /** Gets a unit's explosion ready, and tells whether it isn't yet but will be. */
  isGettingReady(
    unitType: string,
    explosion: NukeExplosionRenderParams | undefined,
  ): boolean {
    const bomb = UNIT_TYPE_TO_NUKE_TYPE[unitType];
    if (!bomb || !explosion || !isNewExplosionStyle(explosion)) return false;
    this.blastPass.prepare(explosion.type, bomb);
    return this.blastPass.isPending(explosion.type, bomb);
  }

  applyDeadUnits(deadUnits: DeadUnitFx[]): void {
    const now = this.timeFn();
    for (const unit of deadUnits) {
      if (
        unit.waitsForExplosion &&
        unit.reachedTarget &&
        this.isGettingReady(unit.unitType, unit.explosion)
      ) {
        this.waiting.push({ ...unit, tickAge: 0 });
        continue;
      }
      const startMs = now - (unit.tickAge ?? 0) * this.config.msPerTick();
      this.spawnUnit(unit, startMs);
    }
  }

  private spawnUnit(unit: DeadUnitFx, now: number): void {
    const typeName = unit.unitType;
    const x = unit.pos % this.mapW;
    const y = (unit.pos - x) / this.mapW;

    const nukeRadius = nukeExplosionRadius(this.settings.fx, typeName);
    if (nukeRadius !== undefined) {
      if (unit.reachedTarget) {
        const ex = unit.explosion;
        if (
          ex !== undefined &&
          this.blastPass.push(
            x,
            y,
            UNIT_TYPE_TO_NUKE_TYPE[typeName],
            this.config.nukeMagnitudes(typeName as UnitType).outer,
            now,
            ex,
          )
        ) {
          return;
        }
        this.spritePass.spawnFxForUnit(unit, now);
        // The ring can't draw the newer styles: they get the default one.
        this.shockwavePass.pushNukeShockwave(
          x,
          y,
          nukeRadius,
          ex && !isNewExplosionStyle(ex) ? ex : undefined,
        );
      } else {
        // SAM interception: sprite pass handles the SAM explosion sprite
        this.spritePass.spawnFxForUnit(unit, now);
        this.shockwavePass.pushSAMShockwave(x, y);
      }
      return;
    }

    // All other units: sprite-only effects
    this.spritePass.spawnFxForUnit(unit, now);
  }

  applyRailroadDust(tileRefs: number[]): void {
    this.spritePass.applyRailroadDust(tileRefs);
  }

  applyConquestEvents(events: ConquestFx[]): void {
    this.spritePass.applyConquestEvents(events);
  }

  spawnAmbientFx(tileRef: number): void {
    this.spritePass.spawnAmbientFx(tileRef);
  }

  updateAttackRings(rings: AttackRingInput[]): void {
    this.attackRingPass.update(rings);
  }

  // -------------------------------------------------------------------------
  // Per-frame
  // -------------------------------------------------------------------------

  tick(): void {
    // Those that still aren't ready go back on the list.
    if (this.waiting.length > 0) this.applyDeadUnits(this.waiting.splice(0));
    this.spritePass.tick();
    this.shockwavePass.tick();
    this.blastPass.tick();
    this.attackRingPass.tick();
  }

  /**
   * Draws what the explosions need off screen. Call it after tick() and before
   * the frame's own drawing. It leaves the screen as the target.
   */
  drawOffscreen(cameraMatrix: Float32Array, zoom: number): void {
    this.blastPass.drawSheet(cameraMatrix, zoom);
  }

  draw(cameraMatrix: Float32Array, zoom: number): void {
    this.spritePass.draw(cameraMatrix);
    this.shockwavePass.draw(cameraMatrix);
    this.blastPass.draw(cameraMatrix);
    this.attackRingPass.draw(cameraMatrix, zoom);
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  setTimeFn(fn: () => number): void {
    this.timeFn = fn;
    this.spritePass.setTimeFn(fn);
    this.shockwavePass.setTimeFn(fn);
    this.blastPass.setTimeFn(fn);
  }

  clear(): void {
    this.waiting.length = 0;
    this.spritePass.clear();
    this.shockwavePass.clear();
    this.blastPass.clear();
    this.attackRingPass.clear();
  }

  dispose(): void {
    this.spritePass.dispose();
    this.shockwavePass.dispose();
    this.blastPass.dispose();
    this.attackRingPass.dispose();
  }
}
