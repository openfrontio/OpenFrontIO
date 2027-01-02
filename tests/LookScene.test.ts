import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildLookTileState,
  NAME_ATLAS_BASE,
  NAME_ATLAS_SIZE,
  NAME_SCALE_CAP,
  NAME_SCALE_FACTOR,
  nameLineHeight,
  placeLookName,
  LOOK_ANCHORS,
  LOOK_BOUNDS,
  LOOK_ENEMY_OWNER_ID,
  LOOK_FOCUS,
  LookAnimationTicker,
  type LookBounds,
  type LookConfig,
  lookPartAt,
} from "../src/client/render/preview/LookScene";
import {
  PREVIEW_MAP_H,
  PREVIEW_MAP_W,
  previewTileRef,
} from "../src/client/render/preview/PreviewMap";
import { UT_ATOM_BOMB, UT_MIRV } from "../src/client/render/types/UnitType";

// The real preview map: the scene's places are fixed tile coords on it.
const terrain = new Uint8Array(
  readFileSync("resources/maps/australia/map4x.bin"),
);
const isLand = (x: number, y: number) =>
  (terrain[previewTileRef(x, y)] & 0x80) !== 0;

const isIn = (b: LookBounds, x: number, y: number) =>
  x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;

const look = (nukeUnitType: string = UT_ATOM_BOMB): LookConfig => ({
  effects: new Map(),
  nukeUnitType,
});

describe("LookScene with the boat wakes on", () => {
  afterEach(() => {
    vi.doUnmock("@openfront/shared/EffectSettings");
    vi.resetModules();
  });

  it("has the transport land, in the part of the map that is for it", async () => {
    vi.resetModules();
    vi.doMock("@openfront/shared/EffectSettings", async (original) => ({
      ...(await original<object>()),
      BOAT_WAKES_LIVE: true,
    }));
    const live = await import("../src/client/render/preview/LookScene");
    const anchor = live.LOOK_ANCHORS.transportShipTrail;
    const focus = live.LOOK_FOCUS.transportShipTrail;
    const ticker = new live.LookAnimationTicker(look(), 0);
    let nearest = Infinity;
    const tiles: { x: number; y: number }[] = [];
    for (let ms = 0; ms < 8000; ms += 100) {
      const { units } = ticker.sample(ms);
      const boats = units.filter((u) => u.unitType === "Transport");
      expect(boats.length).toBeLessThan(2);
      for (const { pos } of boats) {
        const x = pos % PREVIEW_MAP_W;
        const y = Math.floor(pos / PREVIEW_MAP_W);
        tiles.push({ x, y });
        expect(x).toBeGreaterThan(focus.minX + 6);
        expect(x).toBeLessThan(focus.maxX - 6);
        expect(y).toBeGreaterThanOrEqual(focus.minY);
        expect(y).toBeLessThan(focus.maxY - 6);
        nearest = Math.min(nearest, Math.hypot(x - anchor.x, y - anchor.y));
      }
    }
    expect(nearest).toBe(0);
    const last = tiles[tiles.length - 1];
    expect(isLand(last.x, last.y)).toBe(true);
    for (const { x, y } of tiles.slice(0, -1)) expect(isLand(x, y)).toBe(false);
    expect(live.lookPartAt(anchor.x, anchor.y, 0)).toBe("transportShipTrail");
    // The warship stays where it was.
    expect(live.LOOK_ANCHORS.warship).toEqual(LOOK_ANCHORS.warship);

    // The boat sails into the box of the buildings. A click on it there is for the boat.
    const partAt = ({ x, y }: { x: number; y: number }) =>
      live.lookPartAt(x + 0.5, y + 0.5, 0);
    expect(partAt({ x: 452, y: 480 })).toBe("transportShipTrail");
    for (const tile of tiles.slice(0, -1))
      expect(partAt(tile)).toBe("transportShipTrail");
    // And one on a building is for the buildings, as far as its icon goes: how much of an
    // icon there is, in tiles, is the most between a zoom of 1.2 and 3.
    const { structure } = JSON.parse(
      readFileSync("src/client/render/gl/render-settings.json", "utf8"),
    );
    const { structures = [] } = ticker.sample(0);
    expect(structures.length).toBeGreaterThan(5);
    expect(partAt({ x: 456, y: 460 })).toBe("structures");
    for (const { pos, unitType } of structures) {
      const x = (pos % PREVIEW_MAP_W) + 0.5;
      const y = Math.floor(pos / PREVIEW_MAP_W) + 0.5;
      const { iconSize, iconScaleFactorZoomedOut, shapes } = structure;
      const half =
        (shapes[unitType].scale * iconSize) / iconScaleFactorZoomedOut / 2;
      for (const dx of [-half, 0, half])
        for (const dy of [-half, 0, half])
          expect(live.lookPartAt(x + dx, y + dy, 0), unitType).not.toBe(
            "transportShipTrail",
          );
      // The stations of the railway are for the train.
      expect(live.lookPartAt(x, y, 0), unitType).toBe(
        x > live.LOOK_FOCUS.train.minX ? "train" : "structures",
      );
    }
  });
});

describe("LookScene", () => {
  it("has each part under a click where its box is, with the wakes off", () => {
    const order = ["structures", "train", "transportShipTrail", "warship"];
    for (let y = 300; y < 640; y += 5) {
      for (let x = 320; x < 580; x += 5) {
        const first = order.find((part) => isIn(LOOK_FOCUS[part], x, y));
        expect(lookPartAt(x, y, 0)).toBe(first ?? null);
      }
    }
  });

  const tiles = buildLookTileState(terrain);

  it("gives the player and a neighbour land, and leaves the sea unowned", () => {
    const owners = new Set(tiles);
    expect(owners).toEqual(new Set([0, 1, LOOK_ENEMY_OWNER_ID]));
    for (let ref = 0; ref < tiles.length; ref++) {
      if (tiles[ref] !== 0) expect(terrain[ref] & 0x80).not.toBe(0);
    }
  });

  it("puts each part where it belongs", () => {
    const owner = (p: { x: number; y: number }) =>
      tiles[previewTileRef(p.x, p.y)];
    expect(owner(LOOK_ANCHORS.skin)).toBe(1);
    expect(owner(LOOK_ANCHORS.structures)).toBe(1);
    expect(owner(LOOK_ANCHORS.train)).toBe(1);
    expect(owner(LOOK_ANCHORS.atom)).toBe(LOOK_ENEMY_OWNER_ID);
    expect(
      isLand(
        LOOK_ANCHORS.transportShipTrail.x,
        LOOK_ANCHORS.transportShipTrail.y,
      ),
    ).toBe(false);
    expect(isLand(LOOK_ANCHORS.warship.x, LOOK_ANCHORS.warship.y)).toBe(false);
  });

  it("frames every part inside the map", () => {
    for (const b of [LOOK_BOUNDS, ...Object.values(LOOK_FOCUS)]) {
      expect(b.minX).toBeLessThan(b.maxX);
      expect(b.minY).toBeLessThan(b.maxY);
      expect(b.minX).toBeGreaterThanOrEqual(0);
      expect(b.minY).toBeGreaterThanOrEqual(0);
      expect(b.maxX).toBeLessThanOrEqual(PREVIEW_MAP_W);
      expect(b.maxY).toBeLessThanOrEqual(PREVIEW_MAP_H);
    }
  });

  it("runs every part at once, with no unit id used twice", () => {
    const ticker = new LookAnimationTicker(look(), 0);
    // 2s in: the nuke is in flight, the ships and the train are moving.
    const snap = ticker.sample(2000);
    const ids = [...snap.units, ...(snap.structures ?? [])].map((u) => u.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(snap.structures!.length).toBeGreaterThanOrEqual(8);
    expect(snap.units.some((u) => u.unitType === UT_ATOM_BOMB)).toBe(true);
    // The ships stay at sea, wherever they are on their patrol.
    for (const u of snap.units) {
      if (u.unitType === "Transport" || u.unitType === "Warship") {
        const x = u.pos % PREVIEW_MAP_W;
        const y = Math.floor(u.pos / PREVIEW_MAP_W);
        expect(isLand(x, y)).toBe(false);
      }
    }
  });

  it("drops the nuke on the neighbour", () => {
    const ticker = new LookAnimationTicker(look(), 0);
    ticker.sample(0);
    const hits = ticker.sample(5000).detonationEvents;
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) {
      expect(tiles[previewTileRef(Math.floor(hit.x), Math.floor(hit.y))]).toBe(
        LOOK_ENEMY_OWNER_ID,
      );
    }
  });

  it("flies a MIRV when the MIRV blast is being changed", () => {
    const ticker = new LookAnimationTicker(look(UT_MIRV), 0);
    const units = ticker.sample(1000).units;
    expect(units.some((u) => u.unitType === UT_MIRV)).toBe(true);
  });

  it("sizes names with the game's own numbers", () => {
    const settings = JSON.parse(
      readFileSync("src/client/render/gl/render-settings.json", "utf8"),
    );
    const atlas = JSON.parse(
      readFileSync("resources/atlases/msdf-atlas.json", "utf8"),
    );
    expect(NAME_SCALE_FACTOR).toBe(settings.name.nameScaleFactor);
    expect(NAME_SCALE_CAP).toBe(settings.name.nameScaleCap);
    expect(NAME_ATLAS_SIZE).toBe(atlas.info.size);
    expect(NAME_ATLAS_BASE).toBe(atlas.common.base);
    // A font size of 40: nameSize 16, nameScale min(10, 3) = 3, so the world
    // scale is 16 * 3 / 48 = 1 and the line is one atlas baseline tall.
    expect(nameLineHeight(40)).toBe(NAME_ATLAS_BASE);
    // Tiny territories still get a readable minimum (nameSize 4).
    expect(nameLineHeight(1)).toBeCloseTo((NAME_ATLAS_BASE * 4 * 0.25) / 48);
  });

  it("places each name inside its own land, like placeName", () => {
    const mine = placeLookName(tiles, terrain, 1, "AnonMirage3");
    const theirs = placeLookName(
      tiles,
      terrain,
      LOOK_ENEMY_OWNER_ID,
      "Neighbour",
    );
    expect(tiles[previewTileRef(mine.x, mine.y)]).toBe(1);
    expect(tiles[previewTileRef(theirs.x, theirs.y)]).toBe(LOOK_ENEMY_OWNER_ID);
    // The bigger territory with a similar name gets the bigger name.
    expect(mine.lineHeight).toBeGreaterThan(theirs.lineHeight);
    // A longer name in the same space is smaller (width-constrained).
    const long = placeLookName(tiles, terrain, 1, "A_Much_Longer_Name_Here");
    expect(long.size).toBeLessThan(mine.size);
  });
});
