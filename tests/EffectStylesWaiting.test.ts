// @vitest-environment jsdom

/**
 * The styles that are in the settings list before the game can draw them. The list has
 * to be whole before the API checks items against it. Until a style's drawing is here,
 * the game does with an item that has it what it does with any style it doesn't know:
 * the catalogue drops that one item and keeps the rest.
 *
 * Each pull request that brings a drawing takes its styles out of WAITING, and the last
 * one takes this file away.
 */

import {
  CosmeticsSchema,
  EffectSchema,
  findEffectForSlot,
  type NukeExplosionAttributes,
} from "@openfront/shared/CosmeticSchemas";
import {
  BADGE_LOOKS,
  BOAT_SPRITES,
  DRAWN_BUILDING_LOOKS,
  EFFECT_SETTINGS,
  effectStyle,
  type EffectType,
  NEW_EXPLOSION_STYLES,
  NUKE_SPRITES,
  NUKE_TRAIL_STYLES,
  offersBomb,
  perBomb,
} from "@openfront/shared/EffectSettings";
import * as EffectSettings from "@openfront/shared/EffectSettings";
import {
  BOMB_DRAWINGS,
  SHIP_LOOKS,
  TRACK_LOOKS,
  TRAIN_LOOKS,
} from "@openfront/shared/UnitLooks";
import * as UnitLooks from "@openfront/shared/UnitLooks";
import type { PlayerCosmetics } from "@openfront/shared/WireSchemas";
import { describe, expect, it, vi } from "vitest";
import { resolveCosmetics } from "../src/client/Cosmetics";
import type { MapRenderer } from "../src/client/render/gl";
import type { PlayerStatic } from "../src/client/render/types";
import { applyReplayEffects } from "../src/client/replay/ReplayEffects";
import { attributesToExplosionParams } from "../src/client/WebGLFrameBuilder";
import { PrivilegeCheckerImpl } from "../src/server/Privilege";

/** What the catalogue drops for now. */
const WAITING: Partial<Record<EffectType, readonly string[]>> = {
  nukeTrail: NUKE_TRAIL_STYLES,
  nukeExplosion: ["classic"],
  structures: [...BADGE_LOOKS, ...DRAWN_BUILDING_LOOKS],
  warship: SHIP_LOOKS,
  train: TRAIN_LOOKS,
  railroad: TRACK_LOOKS,
  boatSprite: BOAT_SPRITES,
  nukeSprite: NUKE_SPRITES,
};

/** Every style that could be sold before this list grew. */
const BEFORE: Partial<Record<EffectType, readonly string[]>> = {
  transportShipTrail: ["gradient", "transition"],
  nukeTrail: ["gradient", "transition", "spiral"],
  nukeExplosion: ["shockwave", "sparkles", "embers", ...NEW_EXPLOSION_STYLES],
  structures: ["gradient", "transition"],
  warship: ["gradient", "transition"],
  train: ["gradient", "transition"],
  railroad: ["gradient", "transition"],
};

const KINDS = Object.keys(EFFECT_SETTINGS) as EffectType[];
const casesOf = (styles: Partial<Record<EffectType, readonly string[]>>) =>
  KINDS.flatMap((kind) =>
    (styles[kind] ?? []).map((type) => [kind, type] as const),
  );

/** An item as an editor would save it, with every setting at its default. */
function item(kind: EffectType, name: string, type: string) {
  const style = effectStyle(kind, type)!;
  const bomb = style.bombs?.[0] ?? "atom";
  const attributes: Record<string, unknown> = {
    type,
    colors: Array<string>(style.colors ?? 1).fill("#ff0000"),
  };
  if (kind === "nukeExplosion") attributes.nukeType = bomb;
  for (const setting of style.settings)
    if (offersBomb(setting, bomb))
      attributes[setting.key] = perBomb(setting.default, bomb);
  return {
    ...{ name, effectType: kind, attributes },
    ...{ product: null, priceHard: 100, rarity: "common" },
  };
}

/** A catalogue with an old item of every kind, a flag, and what is added. */
function catalogue(added?: { kind: EffectType; type: string }) {
  const effects: Record<string, Record<string, unknown>> = {};
  for (const kind of KINDS) {
    const [old] = BEFORE[kind] ?? [];
    effects[kind] = old ? { old_item: item(kind, "old_item", old) } : {};
  }
  if (added)
    effects[added.kind].new_item = item(added.kind, "new_item", added.type);
  const flag = { name: "flag", url: "/flag.svg", product: null };
  return CosmeticsSchema.parse({
    patterns: {},
    flags: { flag: { ...flag, rarity: "common" } },
    effects,
  });
}

const slotOf = (kind: EffectType) => (kind === "nukeExplosion" ? "atom" : kind);

it("is every style in the list that couldn't be sold before", () => {
  for (const kind of KINDS) {
    const types = EFFECT_SETTINGS[kind].styles.map((style) => style.type);
    const isTaken = (type: string) =>
      EffectSchema.safeParse(item(kind, "any", type)).success;
    expect(types.filter((type) => !isTaken(type))).toEqual(WAITING[kind] ?? []);
    expect(types).toEqual(expect.arrayContaining([...(BEFORE[kind] ?? [])]));
  }
});

it("has every switch off", () => {
  const switches = Object.entries({ ...EffectSettings, ...UnitLooks }).filter(
    ([name]) => name.endsWith("_LIVE"),
  );
  expect(switches).toHaveLength(6);
  for (const [name, isLive] of switches) expect(isLive, name).toBe(false);
});

describe.each(casesOf(WAITING))("%s %s", (kind, type) => {
  const without = catalogue();
  const given = catalogue({ kind, type });

  it("is dropped from the catalogue, and nothing else is", () => {
    expect(given).toEqual(without);
    expect(given.flags).toHaveProperty("flag");
    expect(given.effects?.structures).toHaveProperty("old_item");
  });

  it("isn't in the Store or the inventory, even for its owner", () => {
    const keys = resolveCosmetics(given, false, null).map(({ key }) => key);
    expect(keys).toContain("effect:structures:old_item");
    expect(keys.filter((key) => key.includes("new_item"))).toEqual([]);
    expect(findEffectForSlot(given, slotOf(kind), "new_item")).toBeUndefined();
  });

  it("can't be worn: the server says what it says of an unknown item", () => {
    const server = new PrivilegeCheckerImpl(given, () => new Uint8Array());
    const asks = (name: string) =>
      server.isAllowed(["effect:*", "effect:new_item"], {
        effects: { [slotOf(kind)]: name },
      });
    expect(asks("new_item")).toEqual({
      type: "forbidden",
      reason: `invalid effect: Effect new_item not found for slot ${slotOf(kind)}`,
    });
    expect(asks("no_such_item").type).toBe("forbidden");
  });

  it("gives its owner the normal look in a replay", () => {
    const palettes = [undefined, "new_item"].map((name) => {
      const view = {
        updateEffectPalette: vi.fn(),
        getSettings: () => ({}),
      };
      const sink = {
        setNukeTrailSpiral: vi.fn(),
        clearNukeTrailSpiral: vi.fn(),
        setBoatTrailPath: vi.fn(),
      };
      const effects = name && { [slotOf(kind)]: { name, effectType: kind } };
      applyReplayEffects(
        view as unknown as MapRenderer,
        sink,
        [{ smallID: 1, clientID: "one" } as PlayerStatic],
        new Map([["one", (effects ? { effects } : {}) as PlayerCosmetics]]),
        given,
      );
      expect(sink.setNukeTrailSpiral).not.toHaveBeenCalled();
      return view.updateEffectPalette.mock.calls[0][0] as Float32Array;
    });
    expect(palettes[1].every((value) => value === 0)).toBe(true);
    expect(palettes[1]).toEqual(palettes[0]);
  });
});

it.each(casesOf(BEFORE))("%s %s is read as it is written", (kind, type) => {
  const saved = item(kind, "any", type);
  expect(EffectSchema.parse(saved)).toEqual(saved);
});

// The list has drawings for an explosion's bomb too. They go along with the item.
it("explodes the same with a drawing for its bomb", () => {
  for (const { type: bombStyle } of BOMB_DRAWINGS) {
    const plain = item("nukeExplosion", "boom", "boil");
    const drawn = {
      ...plain,
      attributes: { ...plain.attributes, bombStyle, bombColors: ["#ff0000"] },
    };
    const paramsOf = (effect: unknown) =>
      attributesToExplosionParams(
        EffectSchema.parse(effect).attributes as NukeExplosionAttributes,
      );
    expect(paramsOf(drawn)).toEqual(paramsOf(plain));
  }
});
