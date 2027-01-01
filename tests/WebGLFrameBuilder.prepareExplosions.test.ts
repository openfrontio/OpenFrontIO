// @vitest-environment jsdom
import type {
  Cosmetics,
  NukeExplosionAttributes,
} from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setCachedCosmetics } from "../src/client/CosmeticsCache";
import { WebGLFrameBuilder } from "../src/client/WebGLFrameBuilder";

const LOCAL = 1;

const shared = {
  colors: ["#ffffff", "#ff8a28"],
  size: 210,
  speed: 140,
  thickness: 4,
  transitionSpeed: 0,
};
const effect = (name: string, attributes: object) => ({
  name,
  product: null,
  rarity: "rare",
  effectType: "nukeExplosion",
  attributes: { ...shared, ...attributes },
});
const CATALOG = {
  effects: {
    nukeExplosion: {
      ring: effect("ring", { type: "shockwaveRing", nukeType: "atom" }),
      bigRing: effect("bigRing", { type: "shockwaveRing", nukeType: "hydro" }),
      blocks: effect("blocks", {
        type: "pixelsSlam",
        nukeType: "mirvWarhead",
        density: 100,
      }),
      oldStars: effect("oldStars", {
        type: "sparkles",
        nukeType: "atom",
        density: 300,
      }),
      oldRing: effect("oldRing", { type: "shockwave", nukeType: "hydro" }),
      oldEmbers: effect("oldEmbers", {
        type: "embers",
        nukeType: "mirvWarhead",
        density: 300,
      }),
    },
  },
} as unknown as Cosmetics;

/** A match where each player has the named explosions, one per bomb. */
function setup(players: Record<string, string>[]) {
  const prepared: string[] = [];
  const view = {
    getSettings: () => ({}), // as without a renderer
    updateEffectPalette: () => {},
    prepareExplosion: (type: string, bomb: string) =>
      prepared.push(`${type} ${bomb}`),
  };
  const builder = new WebGLFrameBuilder(view as never) as unknown as {
    localPlayerSmallID: number;
    setEffectOverride: WebGLFrameBuilder["setEffectOverride"];
    clearCaches: WebGLFrameBuilder["clearCaches"];
    prepareExplosions: WebGLFrameBuilder["prepareExplosions"];
    syncPlayerEffects(gameView: unknown): void;
  };
  builder.localPlayerSmallID = LOCAL;
  const gameView = {
    players: () =>
      players.map((names, i) => ({
        smallID: () => i + 1,
        cosmetics: {
          effects: Object.fromEntries(
            Object.entries(names).map(([slot, name]) => [
              slot,
              { name, effectType: "nukeExplosion" },
            ]),
          ),
        },
      })),
    setNukeTrailSpiral: () => {},
    clearNukeTrailSpiral: () => {},
    setBoatTrailPath: () => {},
  };
  return { builder, prepared, sync: () => builder.syncPlayerEffects(gameView) };
}

beforeEach(() => setCachedCosmetics(CATALOG));
afterEach(() => setCachedCosmetics(null));

describe("WebGLFrameBuilder preparing explosions", () => {
  it("prepares each style once for each bomb, however many players have it", () => {
    const h = setup([
      { atom: "ring", hydro: "bigRing" },
      { atom: "ring", mirvWarhead: "blocks" },
      {},
      { mirvWarhead: "blocks" },
    ]);
    h.sync();
    h.sync();
    expect(h.prepared).toEqual([
      "shockwaveRing atom",
      "shockwaveRing hydro",
      "pixelsSlam mirvWarhead",
    ]);
  });

  it("prepares what players bring before the match has its first tick", () => {
    const h = setup([{ atom: "ring" }, { hydro: "bigRing" }]);
    const slot = (name: string) => ({
      name,
      effectType: "nukeExplosion" as const,
    });
    h.builder.prepareExplosions([
      { effects: { atom: slot("ring"), hydro: slot("gone") } },
      {},
    ]);
    expect(h.prepared).toEqual(["shockwaveRing atom"]);
    h.sync();
    expect(h.prepared).toEqual(["shockwaveRing atom", "shockwaveRing hydro"]);
  });

  it("prepares a late player's explosion when they turn up", () => {
    const players: Record<string, string>[] = [{ atom: "ring" }];
    const h = setup(players);
    h.sync();
    players.push({ mirvWarhead: "blocks" });
    h.sync();
    expect(h.prepared).toEqual([
      "shockwaveRing atom",
      "pixelsSlam mirvWarhead",
    ]);
  });

  it("waits for the catalog", () => {
    setCachedCosmetics(null);
    const h = setup([{ atom: "ring" }]);
    h.sync();
    expect(h.prepared).toEqual([]);
    setCachedCosmetics(CATALOG);
    h.sync();
    expect(h.prepared).toEqual(["shockwaveRing atom"]);
  });

  it("skips the old styles, unknown items and items for another bomb", () => {
    const h = setup([
      { atom: "oldStars", hydro: "oldRing", mirvWarhead: "oldEmbers" },
      { hydro: "gone", mirvWarhead: "ring" },
    ]);
    h.sync();
    expect(h.prepared).toEqual([]);
  });

  it("prepares again after the context was lost and restored", () => {
    const h = setup([{ atom: "ring" }]);
    h.sync();
    h.builder.clearCaches();
    h.sync();
    expect(h.prepared).toEqual(["shockwaveRing atom", "shockwaveRing atom"]);
  });

  it("prepares the effect editor's explosion, without a catalog", () => {
    setCachedCosmetics(null);
    const h = setup([{}]);
    h.builder.setEffectOverride("nukeExplosion", {
      ...shared,
      type: "sparklesStars",
      nukeType: "atom",
      density: 72,
    } as NukeExplosionAttributes);
    h.sync();
    h.sync();
    expect(h.prepared).toEqual(["sparklesStars atom"]);
  });
});
