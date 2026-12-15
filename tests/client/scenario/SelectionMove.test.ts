// @vitest-environment node
/**
 * The select tool (docs/ScenarioEditor.md, "Select and move"): the box a
 * drag draws, and moving everything in it as one undo step.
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
  moveSelection,
  rectBetween,
} from "../../../src/client/scenario/SelectionMove";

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

describe("moveSelection", () => {
  test("moves land, territory, structures, warships and spawns", () => {
    const { doc, editor } = islands();
    const before = copy(doc);
    expect(moveSelection(editor, BOX, -10, 0)).toBe(true);

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const island = x >= 10 && x < 20 && y >= 20 && y < 30;
        expect(doc.terrain[tile(x, y)]).toBe(island ? land(5) : WATER);
        expect(doc.owners[tile(x, y)]).toBe(island ? 1 : 0);
      }
    }
    expect(doc.structures).toEqual(
      expect.arrayContaining([
        {
          type: UnitType.City,
          tile: tile(15, 25),
          nation: "AAAAAAAA",
          level: 2,
        },
        {
          type: UnitType.Port,
          tile: tile(10, 22),
          nation: "AAAAAAAA",
          level: 1,
        },
      ]),
    );
    // BBBB's island was under the destination, and is water now.
    expect(doc.structures).toHaveLength(2);
    expect(doc.warships).toEqual([{ nation: "AAAAAAAA", tile: tile(7, 25) }]);
    expect(doc.mapNations[0].spawn).toBe(tile(14, 24));
    // Nations themselves stay.
    expect(doc.nations).toEqual(before.nations);
  });

  test("is one undo step, and redo moves it again", () => {
    const { doc, editor } = islands();
    const before = copy(doc);
    moveSelection(editor, BOX, -10, 3);
    const after = copy(doc);
    editor.undo();
    expect(doc).toEqual(before);
    editor.redo();
    expect(doc).toEqual(after);
  });

  test("loses what moves off the map", () => {
    const { doc, editor } = islands();
    moveSelection(editor, BOX, -20, 0);
    // The island lands at x 0..9; the warship, at x -3, is gone.
    expect(doc.terrain[tile(0, 20)]).toBe(land(5));
    expect(doc.terrain[tile(9, 29)]).toBe(land(5));
    expect(doc.terrain[tile(10, 20)]).toBe(WATER);
    expect(doc.warships).toEqual([]);
    // The port's shore was off the map's edge: a tile there isn't water.
    expect(doc.structures).toEqual([
      { type: UnitType.City, tile: tile(5, 25), nation: "AAAAAAAA", level: 2 },
    ]);
  });

  test("drops a port the move leaves with no shore", () => {
    const { doc, editor } = islands();
    // Land just west of where the port's coast lands, outside the box.
    editor.apply(landAt(rect(5, 20, 5, 10)));
    editor.commit();
    moveSelection(editor, { x: 20, y: 20, width: 10, height: 10 }, -10, 0);
    expect(doc.terrain[tile(9, 22)]).toBe(land(5));
    expect(doc.structures.filter((s) => s.nation === "AAAAAAAA")).toEqual([
      { type: UnitType.City, tile: tile(15, 25), nation: "AAAAAAAA", level: 2 },
    ]);
  });

  test("does nothing for no move or a box off the map", () => {
    const { doc, editor } = islands();
    const before = copy(doc);
    expect(moveSelection(editor, BOX, 0, 0)).toBe(false);
    expect(
      moveSelection(editor, { x: W, y: 0, width: 5, height: 5 }, -3, 0),
    ).toBe(false);
    // A box of open water moved over open water changes nothing.
    expect(
      moveSelection(editor, { x: 60, y: 60, width: 5, height: 5 }, 3, 3),
    ).toBe(false);
    expect(doc).toEqual(before);
  });
});
