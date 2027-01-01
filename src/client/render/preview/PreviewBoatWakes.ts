/**
 * The moving boat wakes in a preview. It follows the transports and draws their wakes
 * with what a match does it with: TrailPaths and WakePass. Nothing of it is there before
 * the first item with such a wake.
 */

import { TrailPaths, WAKE_TILES } from "../frame/TrailPaths";
import { WakePass } from "../gl/passes/WakePass";
import type { RenderSettings } from "../gl/RenderSettings";
import { createTexture2D } from "../gl/utils/GlUtils";
import type { UnitState } from "../types";
import type { PreviewMapData } from "./PreviewMap";

export class PreviewBoatWakes {
  private readonly paths: TrailPaths<true>;
  private readonly pass: WakePass;
  /** As in a match, a byte for each tile. TerrainPass only has the colours of them. */
  private readonly terrainTex: WebGLTexture;
  /** The last tick that it has followed the boats to, or -1 before the first. */
  private tick = -1;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    { mapW, mapH, terrainBytes }: PreviewMapData,
    effectTex: WebGLTexture,
    settings: RenderSettings,
    ownerID: number,
    msPerTick: number,
    reducedMotion: () => boolean,
  ) {
    this.paths = new TrailPaths(mapW, "boat", WAKE_TILES);
    this.paths.setLook(ownerID, true);
    this.terrainTex = createTexture2D(gl, {
      width: mapW,
      height: mapH,
      internalFormat: gl.R8UI,
      format: gl.RED_INTEGER,
      type: gl.UNSIGNED_BYTE,
      data: terrainBytes,
      filter: gl.NEAREST,
    });
    this.pass = new WakePass(
      gl,
      mapW,
      mapH,
      this.terrainTex,
      effectTex,
      settings,
      msPerTick,
      reducedMotion,
    );
  }

  /** Whether it can draw them now: see WakePass. */
  get isReady(): boolean {
    return this.pass.isReady;
  }

  /** As WakePass.isGettingReady. */
  get isGettingReady(): boolean {
    return this.pass.isGettingReady;
  }

  /** The effect palette, each time after it went into its texture. */
  setEffects(effects: Float32Array): void {
    this.pass.setEffects(effects);
  }

  setTimeFn(fn: () => number, startTime: number): void {
    this.pass.setTimeFn(fn, startTime);
  }

  /** Start again without a wake. */
  reset(): void {
    this.paths.reset();
    this.tick = -1;
  }

  /** Blending must be on. The boats go on once in a tick, as in a match. */
  draw(
    units: readonly UnitState[],
    tick: number,
    camera: Float32Array,
    zoom: number,
  ): void {
    if (tick !== this.tick) {
      this.tick = tick;
      const byId = new Map(units.map((unit) => [unit.id, unit]));
      this.paths.update(byId, [...byId.keys()], tick);
      this.pass.update(this.paths.getPaths());
    }
    this.pass.draw(camera, zoom);
  }

  dispose(): void {
    this.pass.dispose();
    this.gl.deleteTexture(this.terrainTex);
  }
}
