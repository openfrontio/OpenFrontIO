// @vitest-environment node
/**
 * The select tool (docs/ScenarioEditor.md, "Select and copy"): the box a
 * drag draws, and copying its terrain elsewhere as one undo step.
 */

import { UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  DocumentEditor,
  type Edit,
} from "../../../src/client/scenario/DocumentEditor";
import {
  land,
  newScenarioDocument,
  type ScenarioDocument,
  ScenarioDocumentSchema,
  serializeScenarioDocument,
  WATER,
} from "../../../src/client/scenario/ScenarioDocument";
import {
  circleAround,
  copySelection,
  inShape,
  rectBetween,
  snapTurn,
  turnCircle,
  readTerrain,
} from "../../../src/client/scenario/SelectionCopy";

const W = 100;
const H = 100;
const tile = (x: number, y: number) => y * W + x;

function rect(x: number, y: number, w: number, h: number): number[] {
  const tiles: number[] = [];
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) tiles.push(tile(x + dx, y + dy));
  }
  return tiles;
}

function copy(doc: ScenarioDocument): ScenarioDocument {
  return ScenarioDocumentSchema.parse(serializeScenarioDocument(doc));
}

function landAt(tiles: number[], elevation = 5): Edit {
  return {
    type: "set_terrain",
    tiles,
    terrain: tiles.map(() => land(elevation)),
  };
}

function addNation(id: string): Edit {
  return {
    type: "add_nation",
    nation: {
      id,
      name: id.slice(0, 4),
      flag: null,
      troops: 0,
      gold: 0,
      playable: false,
      team: null,
    },
  };
}

/**
 * An island at (20..29, 20..29) owned by AAAA, with a city, a port on its
 * west coast, a warship off that coast and a map nation's spawn. BBBB owns
 * a one-tile island at (6, 16) with a city on it.
 */
function islands(): { doc: ScenarioDocument; editor: DocumentEditor } {
  const doc = newScenarioDocument("Select", W, H);
  const editor = new DocumentEditor(doc, () => {});
  const edits: Edit[] = [
    landAt(rect(20, 20, 10, 10)),
    landAt([tile(6, 16)], 9),
    addNation("AAAAAAAA"),
    addNation("BBBBBBBB"),
    { type: "set_owner", tiles: rect(20, 20, 10, 10), owner: "AAAAAAAA" },
    { type: "set_owner", tiles: [tile(6, 16)], owner: "BBBBBBBB" },
    {
      type: "place_structure",
      structure: {
        type: UnitType.City,
        tile: tile(25, 25),
        nation: "AAAAAAAA",
        level: 2,
      },
    },
    {
      type: "place_structure",
      structure: {
        type: UnitType.Port,
        tile: tile(20, 22),
        nation: "AAAAAAAA",
        level: 1,
      },
    },
    {
      type: "place_structure",
      structure: {
        type: UnitType.City,
        tile: tile(6, 16),
        nation: "BBBBBBBB",
        level: 1,
      },
    },
    {
      type: "place_warship",
      warship: { nation: "AAAAAAAA", tile: tile(17, 25) },
    },
    {
      type: "add_map_nation",
      nation: { id: "MAPNAT01", name: "Map", flag: null, spawn: null },
    },
    { type: "set_map_nation", id: "MAPNAT01", spawn: tile(24, 24) },
  ];
  for (const edit of edits) editor.apply(edit);
  editor.commit();
  return { doc, editor };
}

const BOX = { x: 15, y: 15, width: 20, height: 20 };

describe("rectBetween", () => {
  test("holds both corners, dragged either way", () => {
    const box = { x: 3, y: 4, width: 6, height: 2 };
    expect(rectBetween(3, 4, 8, 5, W, H)).toEqual(box);
    expect(rectBetween(8, 5, 3, 4, W, H)).toEqual(box);
    expect(rectBetween(7, 7, 7, 7, W, H)).toEqual({
      x: 7,
      y: 7,
      width: 1,
      height: 1,
    });
  });

  test("is clipped to the map", () => {
    expect(rectBetween(-5, -5, 2, 3, W, H)).toEqual({
      x: 0,
      y: 0,
      width: 3,
      height: 4,
    });
    expect(rectBetween(W + 1, 5, W + 9, 9, W, H)).toBeNull();
  });
});

describe("inShape", () => {
  test("is the whole box for a rectangle, and the oval in it for an oval", () => {
    const box = { x: 10, y: 20, width: 10, height: 6 };
    const rows = (shape: "rectangle" | "oval") =>
      [...Array(8).keys()].map((y) =>
        [...Array(12).keys()]
          .map((x) => (inShape(box, shape, x + 9, y + 19) ? "#" : "."))
          .join(""),
      );
    expect(rows("rectangle")).toEqual([
      "............",
      ".##########.",
      ".##########.",
      ".##########.",
      ".##########.",
      ".##########.",
      ".##########.",
      "............",
    ]);
    expect(rows("oval")).toEqual([
      "............",
      "...######...",
      "..########..",
      ".##########.",
      ".##########.",
      "..########..",
      "...######...",
      "............",
    ]);
    // One tile is its own oval.
    expect(inShape({ x: 3, y: 3, width: 1, height: 1 }, "oval", 3, 3)).toBe(
      true,
    );
  });
});

describe("copySelection", () => {
  test("copies the terrain, and the original stays", () => {
    const { doc, editor } = islands();
    const before = copy(doc);
    expect(copySelection(editor, BOX, 40, 0)).toBe(true);

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const copied = x >= 60 && x < 70 && y >= 20 && y < 30;
        const expected = copied ? land(5) : before.terrain[tile(x, y)];
        expect(doc.terrain[tile(x, y)]).toBe(expected);
      }
    }
    // Territory, structures, warships and spawns aren't copied.
    expect(doc.owners).toEqual(before.owners);
    expect(doc.structures).toEqual(before.structures);
    expect(doc.warships).toEqual(before.warships);
    expect(doc.mapNations).toEqual(before.mapNations);
    expect(doc.nations).toEqual(before.nations);
  });

  test("reads the box before writing, when the copy overlaps it", () => {
    const { doc, editor } = islands();
    const row = rect(0, 50, 10, 1);
    editor.apply({
      type: "set_terrain",
      tiles: row,
      terrain: row.map((_, i) => land(i)),
    });
    editor.commit();
    copySelection(editor, { x: 0, y: 50, width: 10, height: 1 }, 3, 0);
    const got = rect(0, 50, 13, 1).map((t) => doc.terrain[t]);
    expect(got).toEqual([0, 1, 2, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(land));
  });

  test("a tile it turns to water loses what was on it", () => {
    const { doc, editor } = islands();
    // Open water over AAAA's island.
    copySelection(editor, { x: 50, y: 50, width: 10, height: 10 }, -30, -30);
    for (const t of rect(20, 20, 10, 10)) {
      expect(doc.terrain[t]).toBe(WATER);
      expect(doc.owners[t]).toBe(0);
    }
    expect(doc.structures).toEqual([
      { type: UnitType.City, tile: tile(6, 16), nation: "BBBBBBBB", level: 1 },
    ]);
    expect(doc.mapNations[0].spawn).toBeNull();
    // The warship was on water, which stays water.
    expect(doc.warships).toEqual([{ nation: "AAAAAAAA", tile: tile(17, 25) }]);
  });

  test("land over land keeps the owner and structures", () => {
    const { doc, editor } = islands();
    // BBBB's high tile onto AAAA's city.
    copySelection(editor, { x: 6, y: 16, width: 1, height: 1 }, 19, 9);
    expect(doc.terrain[tile(25, 25)]).toBe(land(9));
    expect(doc.owners[tile(25, 25)]).toBe(1);
    expect(doc.structures).toContainEqual({
      type: UnitType.City,
      tile: tile(25, 25),
      nation: "AAAAAAAA",
      level: 2,
    });
  });

  test("is one undo step, and redo copies it again", () => {
    const { doc, editor } = islands();
    const before = copy(doc);
    copySelection(editor, BOX, -10, 3);
    const after = copy(doc);
    editor.undo();
    expect(doc).toEqual(before);
    editor.redo();
    expect(doc).toEqual(after);
  });

  test("loses what lands off the map", () => {
    const { doc, editor } = islands();
    copySelection(editor, BOX, -20, 0);
    // The copy lands at x 0..9, and the original stays at 20..29.
    expect(doc.terrain[tile(0, 20)]).toBe(land(5));
    expect(doc.terrain[tile(9, 29)]).toBe(land(5));
    expect(doc.terrain[tile(10, 20)]).toBe(WATER);
    expect(doc.terrain[tile(20, 20)]).toBe(land(5));
    expect(doc.terrain[tile(29, 29)]).toBe(land(5));
  });

  test("does nothing when no tile would change", () => {
    const { doc, editor } = islands();
    const before = copy(doc);
    expect(copySelection(editor, BOX, 0, 0)).toBe(false);
    expect(
      copySelection(editor, { x: W, y: 0, width: 5, height: 5 }, -3, 0),
    ).toBe(false);
    expect(copySelection(editor, BOX, W, 0)).toBe(false);
    // Open water onto open water, and the island's land onto itself.
    expect(
      copySelection(editor, { x: 60, y: 60, width: 5, height: 5 }, 3, 3),
    ).toBe(false);
    expect(
      copySelection(editor, { x: 20, y: 20, width: 5, height: 10 }, 5, 0),
    ).toBe(false);
    expect(doc).toEqual(before);
  });

  test("copies only the oval of an oval selection", () => {
    const { doc, editor } = islands();
    copySelection(editor, { x: 20, y: 20, width: 10, height: 10 }, 40, 0, {
      shape: "oval",
    });
    expect(doc.terrain[tile(65, 25)]).toBe(land(5));
    expect(doc.terrain[tile(60, 25)]).toBe(land(5));
    // The box's corners are outside the oval.
    expect(doc.terrain[tile(60, 20)]).toBe(WATER);
    expect(doc.terrain[tile(69, 29)]).toBe(WATER);
  });
});

describe("copySelection, moving", () => {
  test("leaves water where the selection was", () => {
    const { doc, editor } = islands();
    const before = copy(doc);
    expect(copySelection(editor, BOX, 40, 0, { move: true })).toBe(true);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const moved = x >= 60 && x < 70 && y >= 20 && y < 30;
        const emptied = x >= 15 && x < 35 && y >= 15 && y < 35;
        const expected = moved
          ? land(5)
          : emptied
            ? WATER
            : before.terrain[tile(x, y)];
        expect(doc.terrain[tile(x, y)]).toBe(expected);
      }
    }
    // The island turned to water, and lost what was on it.
    expect(doc.owners[tile(25, 25)]).toBe(0);
    expect(doc.structures).toEqual([
      { type: UnitType.City, tile: tile(6, 16), nation: "BBBBBBBB", level: 1 },
    ]);
  });

  test("keeps what lands on its own place, when the move overlaps it", () => {
    const { doc, editor } = islands();
    const row = rect(0, 50, 10, 1);
    editor.apply({
      type: "set_terrain",
      tiles: row,
      terrain: row.map((_, i) => land(i)),
    });
    editor.commit();
    copySelection(editor, { x: 0, y: 50, width: 10, height: 1 }, 3, 0, {
      move: true,
    });
    const got = rect(0, 50, 13, 1).map((t) => doc.terrain[t]);
    expect(got).toEqual([
      WATER,
      WATER,
      WATER,
      ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(land),
    ]);
  });

  test("moves only the oval, and leaves the corners", () => {
    const { doc, editor } = islands();
    copySelection(editor, { x: 20, y: 20, width: 10, height: 10 }, 40, 0, {
      shape: "oval",
      move: true,
    });
    expect(doc.terrain[tile(65, 25)]).toBe(land(5));
    expect(doc.terrain[tile(25, 25)]).toBe(WATER);
    expect(doc.terrain[tile(20, 20)]).toBe(land(5));
    expect(doc.terrain[tile(29, 29)]).toBe(land(5));
    expect(doc.terrain[tile(60, 20)]).toBe(WATER);
  });

  test("empties what came from past the map's edge, as nothing lands there", () => {
    const { doc, editor } = islands();
    const oval = { x: 20, y: 20, width: 10, height: 10 };
    const opts = { shape: "oval", move: true } as const;
    // Half the oval lands off the map; the selection follows it, unclipped.
    copySelection(editor, oval, -25, 0, opts);
    const moved = { ...oval, x: -5 };
    for (let y = 20; y < 30; y++) {
      for (let x = 0; x < 5; x++) {
        expect(doc.terrain[tile(x, y)]).toBe(
          inShape(moved, "oval", x, y) ? land(5) : WATER,
        );
      }
    }
    // Three tiles right: the first three columns' sources are off the map.
    copySelection(editor, moved, 3, 0, opts);
    const back = { ...moved, x: -2 };
    for (let y = 20; y < 30; y++) {
      for (let x = 0; x < 8; x++) {
        const landed = inShape(back, "oval", x, y) && x - 3 >= 0;
        const fromOnMap = inShape(moved, "oval", x - 3, y) && x - 3 >= 0;
        expect(doc.terrain[tile(x, y)]).toBe(
          landed && fromOnMap ? land(5) : WATER,
        );
      }
    }
  });

  test("empties the source even when the move lands off the map", () => {
    const { doc, editor } = islands();
    expect(copySelection(editor, BOX, W, 0, { move: true })).toBe(true);
    for (const t of rect(20, 20, 10, 10)) expect(doc.terrain[t]).toBe(WATER);
  });

  test("is one undo step", () => {
    const { doc, editor } = islands();
    const before = copy(doc);
    copySelection(editor, BOX, -10, 3, { shape: "oval", move: true });
    const after = copy(doc);
    editor.undo();
    expect(doc).toEqual(before);
    editor.redo();
    expect(doc).toEqual(after);
  });
});

describe("snapTurn", () => {
  it("rounds to whole degrees from 0 to 359, snapping to quarter turns", () => {
    expect(snapTurn(0)).toBe(0);
    expect(snapTurn(44.4)).toBe(44);
    expect(snapTurn(96)).toBe(96);
    expect(snapTurn(94.6)).toBe(90);
    expect(snapTurn(85)).toBe(90);
    expect(snapTurn(354)).toBe(354);
    expect(snapTurn(357)).toBe(0);
    expect(snapTurn(-90)).toBe(270);
    expect(snapTurn(450)).toBe(90);
  });
});

describe("turnCircle", () => {
  // A circle of radius 5 around (50, 50), with a bar of land from its
  // centre to its top edge and the centre a different height.
  function bar(cx = 50) {
    const doc = newScenarioDocument("Turn", W, H);
    const editor = new DocumentEditor(doc, () => {});
    editor.apply(landAt(rect(cx, 45, 1, 5), 3));
    editor.apply(landAt([tile(cx, 50)], 7));
    editor.commit();
    const box = circleAround(cx, 50, 5);
    return { doc, editor, box, base: readTerrain(editor, box) };
  }
  const landTiles = (doc: ScenarioDocument) =>
    [...doc.terrain.keys()].filter((t) => doc.terrain[t] !== WATER);

  it("is an odd square around its centre", () => {
    expect(circleAround(50, 50, 5)).toEqual({
      x: 45,
      y: 45,
      width: 11,
      height: 11,
    });
  });

  it("turns a quarter turn exactly, clockwise", () => {
    const { doc, editor, box, base } = bar();
    expect(turnCircle(editor, box, base, 90)).toBe(true);
    expect(landTiles(doc)).toEqual([...rect(50, 50, 6, 1)]);
    expect(doc.terrain[tile(50, 50)]).toBe(land(7));
    expect(doc.terrain[tile(55, 50)]).toBe(land(3));
  });

  it("turns from its base, so turns don't add up their rounding", () => {
    const { doc, editor, box, base } = bar();
    turnCircle(editor, box, base, 45);
    // The nearest tiles to the diagonal.
    expect(landTiles(doc)).toEqual([
      tile(53, 47),
      tile(52, 48),
      tile(51, 49),
      tile(50, 50),
    ]);
    turnCircle(editor, box, base, 180);
    expect(landTiles(doc)).toEqual(rect(50, 50, 1, 6));
    expect(turnCircle(editor, box, base, 180)).toBe(false);
    turnCircle(editor, box, base, 0);
    expect(landTiles(doc)).toEqual(rect(50, 45, 1, 6));
  });

  it("is one undo step once committed, however many turns", () => {
    const { doc, editor, box, base } = bar();
    const before = copy(doc);
    turnCircle(editor, box, base, 30);
    turnCircle(editor, box, base, 90);
    editor.commit();
    editor.undo();
    expect(doc).toEqual(before);
  });

  it("takes the nearest tile in the circle when rounding steps out of it", () => {
    // Turned 16°, (49, 48) is from about (48.49, 48.35): (48, 48) is out of
    // the circle, and of the tiles around that point in it, (49, 48) is
    // nearest.
    const doc = newScenarioDocument("Turn", W, H);
    const editor = new DocumentEditor(doc, () => {});
    editor.apply(landAt([tile(49, 48)], 2));
    editor.apply(landAt([tile(49, 49), tile(48, 49)], 9));
    editor.commit();
    const box = circleAround(50, 50, 2);
    turnCircle(editor, box, readTerrain(editor, box), 16);
    expect(doc.terrain[tile(49, 48)]).toBe(land(2));
  });

  it("reads only the part of the box on the map", () => {
    const { editor } = bar();
    const snapshot = readTerrain(editor, circleAround(2, 50, 5000));
    expect(snapshot).toMatchObject({ x: 0, y: 0, width: W, height: H });
    expect(snapshot.terrain).toHaveLength(W * H);
    expect(readTerrain(editor, circleAround(-20, 50, 5)).terrain).toHaveLength(
      0,
    );
  });

  it("loses what turns past the map's edge, and brings in water", () => {
    // Its centre at x = 2: three of its columns are past the edge.
    const doc = newScenarioDocument("Turn", W, H);
    const editor = new DocumentEditor(doc, () => {});
    editor.apply(landAt(rect(0, 50, 8, 1), 3));
    editor.commit();
    const box = circleAround(2, 50, 5);
    turnCircle(editor, box, readTerrain(editor, box), 180);
    expect(landTiles(doc)).toEqual(rect(0, 50, 5, 1));
    // Past the circle, the row stays.
    expect(doc.terrain[tile(7, 50)]).toBe(WATER);
  });
});
