// @vitest-environment node
/**
 * Starting a game from a scenario bundle (docs/ScenarioEditor.md, "Starting
 * a game from a bundle"): the restore hands each assigned nation to its
 * player, in list order, the same way on every run, and refuses the whole
 * start if any assignment is bad. The client's start path turns bundle bytes
 * into a singleplayer join on one nation, or a map's into a game on the map.
 */

import {
  CustomGameMap,
  GameMapSize,
  GameType,
  PlayerType,
} from "@openfront/engine-api/game/GameTypes";
import {
  ErrorUpdate,
  GameUpdateViewData,
} from "@openfront/engine-api/game/GameUpdates";
import { MapFiles } from "@openfront/engine-api/game/MapFiles";
import { GameStartInfo } from "@openfront/engine-api/Schemas";
import {
  createGameRunner,
  createGameRunnerFromSnapshot,
  GameRunner,
} from "@openfront/engine/GameRunner";
import { readSnapshotHeader } from "@openfront/engine/snapshot/GameSnapshot";
import {
  decodeSnapshotValue,
  encodeSnapshotValue,
} from "@openfront/engine/snapshot/SnapshotCodec";
import { loadMapFiles } from "@openfront/shared/GameMapLoader";
import { WireGameStartInfoSchema } from "@openfront/shared/WireSchemas";
import { expect, test, vi } from "vitest";
import { DocumentEditor } from "../../../src/client/scenario/DocumentEditor";
import {
  blankMapFiles,
  editorStartInfo,
} from "../../../src/client/scenario/EditorEngine";
import {
  encodeScenarioBundle,
  loadScenarioBundle,
  type ScenarioBundleHeader,
  ScenarioBundleError,
  useScenarioMap,
} from "../../../src/client/scenario/ScenarioBundle";
import {
  land,
  newScenarioDocument,
} from "../../../src/client/scenario/ScenarioDocument";
import { exportScenario } from "../../../src/client/scenario/ScenarioExport";
import { replayDocument } from "../../../src/client/scenario/ScenarioReplay";
import {
  mapGameStart,
  scenarioGameStart,
} from "../../../src/client/scenario/ScenarioStart";
import { terrainMapFileLoader } from "../../../src/client/TerrainMapFileLoader";
import { UnreadableSnapshotError } from "../../../src/client/WorkerClient";

// The page reads a snapshot's header on a worker of its own; here the
// engine reads it in place, unless a test stands in for the worker.
const worker = vi.hoisted(() => ({
  readHeader: null as ((snapshot: Uint8Array) => Promise<unknown>) | null,
}));
vi.mock("../../../src/client/WorkerClient", async (importOriginal) => {
  const { readSnapshotHeader } =
    await import("@openfront/engine/snapshot/GameSnapshot");
  return {
    ...(await importOriginal<
      typeof import("../../../src/client/WorkerClient")
    >()),
    readSnapshotHeader: async (snapshot: Uint8Array) =>
      worker.readHeader
        ? worker.readHeader(snapshot)
        : readSnapshotHeader(snapshot),
  };
});

const W = 100;
const H = 100;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const SCENARIO = { id: "SCEN0001", version: 3 };
const ALICE = "ALICE001";
const BOB = "BOB00001";

function throwOnError(gu: GameUpdateViewData | ErrorUpdate): void {
  if ("errMsg" in gu) throw new Error(gu.errMsg);
}

function rect(x: number, y: number, w: number, h: number): number[] {
  const tiles: number[] = [];
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) tiles.push((y + dy) * W + x + dx);
  }
  return tiles;
}

function nation(id: string, playable: boolean, flag: string | null = null) {
  return {
    id,
    name: id.slice(0, 4),
    flag,
    troops: 5000,
    gold: 0,
    playable,
    team: null,
  };
}

async function engine(start: GameStartInfo, files: MapFiles) {
  return createGameRunner(start, undefined, files, throwOnError, true);
}

let bundle: Promise<Uint8Array> | undefined;

/**
 * Land with three nations on it, two of them playable, West and the AI one
 * allied; exported once.
 */
function scenarioBundle(): Promise<Uint8Array> {
  bundle ??= (async () => {
    const doc = newScenarioDocument("Test", W, H);
    const runner = await engine(editorStartInfo(), blankMapFiles(W, H));
    replayDocument(doc, (c) => runner.applyEditorCommand(c));
    const editor = new DocumentEditor(doc, (c) => runner.applyEditorCommand(c));
    const continent = rect(10, 10, 80, 80);
    editor.apply({
      type: "set_terrain",
      tiles: continent,
      terrain: continent.map(() => land(5)),
    });
    editor.apply({
      type: "add_nation",
      nation: nation("WESTNAT1", true, "fr"),
    });
    editor.apply({ type: "add_nation", nation: nation("EASTNAT1", true) });
    editor.apply({ type: "add_nation", nation: nation("MIDNAT01", false) });
    editor.apply({
      type: "set_owner",
      tiles: rect(10, 40, 20, 20),
      owner: "WESTNAT1",
    });
    editor.apply({
      type: "set_owner",
      tiles: rect(70, 40, 20, 20),
      owner: "EASTNAT1",
    });
    editor.apply({
      type: "set_owner",
      tiles: rect(40, 10, 20, 20),
      owner: "MIDNAT01",
    });
    editor.apply({ type: "add_alliance", nations: ["WESTNAT1", "MIDNAT01"] });
    editor.commit();
    return exportScenario(doc, async (c) => runner.applyEditorCommand(c), {
      scenario: SCENARIO,
      gitCommit: COMMIT,
      startEngine: async (start, files) => {
        const exporting = await engine(start, files);
        return {
          command: async (c) => exporting.applyEditorCommand(c),
          snapshot: async (gitCommit) => exporting.snapshot(gitCommit),
          close: () => {},
        };
      },
      renderThumbnail: async () =>
        new Uint8Array([
          ...new TextEncoder().encode("RIFF"),
          4,
          0,
          0,
          0,
          ...new TextEncoder().encode("WEBP"),
        ]),
    });
  })();
  return bundle;
}

function startInfo(
  assignments: { clientID: string; nationID: string }[],
  players = [ALICE, BOB],
): GameStartInfo {
  return {
    ...editorStartInfo(),
    gameID: "GAME0001",
    players: players.map((clientID) => ({
      clientID,
      username: clientID.toLowerCase(),
      clanTag: clientID.slice(0, 3),
      isLobbyCreator: clientID === ALICE,
    })),
    scenario: { ...SCENARIO, hash: "0".repeat(64), assignments },
  };
}

/** Restores the bundle's snapshot as a game with this start. */
async function start(
  gzipped: Uint8Array,
  gameStart: GameStartInfo,
): Promise<GameRunner> {
  const loaded = await loadScenarioBundle(gzipped);
  useScenarioMap(loaded);
  return createGameRunnerFromSnapshot(
    gameStart,
    loaded.snapshot,
    undefined,
    await loadMapFiles(terrainMapFileLoader, CustomGameMap, GameMapSize.Normal),
    throwOnError,
  );
}

function play(runner: GameRunner, turns: number): void {
  for (let turn = 0; turn < turns; turn++) {
    runner.addTurn({ turnNumber: turn, intents: [] });
    expect(runner.executeNextTick()).toBe(true);
  }
}

test("each assigned nation goes to its player, and every run reaches the same state", async () => {
  const gzipped = await scenarioBundle();
  const gameStart = startInfo([
    { clientID: BOB, nationID: "EASTNAT1" },
    { clientID: ALICE, nationID: "WESTNAT1" },
  ]);

  const runs: Uint8Array[] = [];
  for (let run = 0; run < 2; run++) {
    const runner = await start(gzipped, gameStart);
    const game = runner.game;
    for (const [clientID, nationID, flag] of [
      [ALICE, "WESTNAT1", "fr"],
      [BOB, "EASTNAT1", null],
    ] as const) {
      const player = game.playerByClientID(clientID)!;
      expect(player.id()).toBe(nationID);
      expect(player.type()).toBe(PlayerType.Human);
      // Others see the player's name and clan tag; the nation keeps its
      // flag and land.
      expect(player.name()).toBe(clientID.toLowerCase());
      expect(player.clanTag()).toBe(clientID.slice(0, 3));
      expect(player.isLobbyCreator()).toBe(clientID === ALICE);
      expect(player.info().nationFlag).toBe(flag);
      expect(player.numTilesOwned()).toBe(400);
    }
    // The AI runs only the nation nobody took.
    expect(game.nations().map((n) => n.playerInfo.id)).toEqual(["MIDNAT01"]);
    // Alice starts allied with the nation West was allied with.
    const mid = game.player("MIDNAT01");
    expect(game.playerByClientID(ALICE)!.isAlliedWith(mid)).toBe(true);
    expect(game.playerByClientID(BOB)!.isAlliedWith(mid)).toBe(false);

    play(runner, 30);
    runs.push(runner.snapshot(COMMIT));
  }
  expect(runs[1]).toEqual(runs[0]);
}, 30_000);

test("a lobby's start runs as its own game type, not the bundle's singleplayer", async () => {
  const gzipped = await scenarioBundle();
  const assignments = [
    { clientID: BOB, nationID: "EASTNAT1" },
    { clientID: ALICE, nationID: "WESTNAT1" },
  ];
  const pausedBy = async (gameStart: GameStartInfo, clientID: string) => {
    const runner = await start(gzipped, gameStart);
    runner.addTurn({
      turnNumber: 0,
      intents: [{ type: "toggle_pause", paused: true, clientID }],
    });
    runner.executeNextTick();
    return runner.game.isPaused();
  };

  const singleplayer = startInfo(assignments);
  const lobby: GameStartInfo = {
    ...singleplayer,
    config: { ...singleplayer.config, gameType: GameType.Private },
  };
  const runner = await start(gzipped, lobby);
  expect(runner.game.config().gameConfig().gameType).toBe(GameType.Private);
  for (const [clientID, nationID] of [
    [ALICE, "WESTNAT1"],
    [BOB, "EASTNAT1"],
  ]) {
    expect(runner.game.playerByClientID(clientID)!.id()).toBe(nationID);
  }
  // Anyone may pause a singleplayer game; in a private game only the host.
  expect(await pausedBy(singleplayer, BOB)).toBe(true);
  expect(await pausedBy(lobby, BOB)).toBe(false);
  expect(await pausedBy(lobby, ALICE)).toBe(true);
}, 30_000);

test("without a scenario block the snapshot restores with every nation AI-run", async () => {
  const runner = await start(await scenarioBundle(), {
    ...startInfo([]),
    scenario: undefined,
  });
  expect(runner.game.nations()).toHaveLength(3);
  expect(runner.game.playerByClientID(ALICE)).toBeNull();
}, 30_000);

test.each([
  [
    "a nation that doesn't exist",
    startInfo([{ clientID: ALICE, nationID: "NOSUCH01" }], [ALICE]),
    "no nation NOSUCH01",
  ],
  [
    "a nation that isn't playable",
    startInfo([{ clientID: ALICE, nationID: "MIDNAT01" }], [ALICE]),
    "nation MIDNAT01 is not playable",
  ],
  [
    "a nation assigned twice",
    startInfo([
      { clientID: ALICE, nationID: "WESTNAT1" },
      { clientID: BOB, nationID: "WESTNAT1" },
    ]),
    "nation WESTNAT1 is assigned twice",
  ],
  [
    "a client that isn't a player",
    startInfo([{ clientID: BOB, nationID: "WESTNAT1" }], [ALICE]),
    "client BOB00001 is not a player",
  ],
  [
    "a player given two nations",
    startInfo(
      [
        { clientID: ALICE, nationID: "WESTNAT1" },
        { clientID: ALICE, nationID: "EASTNAT1" },
      ],
      [ALICE],
    ),
    "client ALICE001 has two nations",
  ],
  [
    "a player without a nation",
    startInfo([{ clientID: ALICE, nationID: "WESTNAT1" }]),
    "a player has no nation",
  ],
])(
  "the restore refuses %s",
  async (_, gameStart, message) => {
    await expect(start(await scenarioBundle(), gameStart)).rejects.toThrow(
      `scenario: ${message}`,
    );
  },
  30_000,
);

test("only a snapshot the worker can't decode reads as a newer build's", async () => {
  const gzipped = await scenarioBundle();
  const { header } = await loadScenarioBundle(gzipped);
  const player = { username: "Alice", clanTag: null };
  try {
    worker.readHeader = () =>
      Promise.reject(new UnreadableSnapshotError("snapshot format 9"));
    const unreadable = await scenarioGameStart(
      gzipped,
      header.nations[0].id,
      player,
    ).catch((e: unknown) => e);
    expect(unreadable).toBeInstanceOf(ScenarioBundleError);
    expect((unreadable as ScenarioBundleError).problem).toBe("format");

    const timeout = new Error("Timed out reading the snapshot");
    worker.readHeader = () => Promise.reject(timeout);
    await expect(
      scenarioGameStart(gzipped, header.nations[0].id, player),
    ).rejects.toBe(timeout);
  } finally {
    worker.readHeader = null;
  }
}, 30_000);

test("the start path makes a singleplayer join on the chosen nation", async () => {
  const gzipped = await scenarioBundle();
  const { header } = await loadScenarioBundle(gzipped);
  const event = await scenarioGameStart(gzipped, "EASTNAT1", {
    username: "Tester",
    clanTag: null,
  });

  expect(event.source).toBe("singleplayer");
  const gameStart = WireGameStartInfoSchema.parse(event.gameStartInfo);
  expect(gameStart.gameID).toBe(event.gameID);
  expect(gameStart.players).toHaveLength(1);
  const { clientID } = gameStart.players[0];
  expect(gameStart.scenario).toEqual({
    ...SCENARIO,
    hash: header.hash,
    assignments: [{ clientID, nationID: "EASTNAT1" }],
  });

  // The page's game restores it as the worker does: the map loader now
  // answers for the bundle's map.
  const runner = await createGameRunnerFromSnapshot(
    gameStart,
    event.snapshot!,
    clientID,
    await loadMapFiles(terrainMapFileLoader, CustomGameMap, GameMapSize.Normal),
    throwOnError,
  );
  expect(runner.game.playerByClientID(clientID)?.id()).toBe("EASTNAT1");
  expect(runner.game.player("EASTNAT1").name()).toBe("Tester");
  play(runner, 10);
  expect(runner.game.player("EASTNAT1").isAlive()).toBe(true);
}, 30_000);

test("a map's start path makes a singleplayer game on the map, with its map nations", async () => {
  const doc = newScenarioDocument("Test", W, H);
  const runner = await engine(editorStartInfo(), blankMapFiles(W, H));
  replayDocument(doc, (c) => runner.applyEditorCommand(c));
  const editor = new DocumentEditor(doc, (c) => runner.applyEditorCommand(c));
  const continent = rect(10, 10, 80, 80);
  editor.apply({
    type: "set_terrain",
    tiles: continent,
    terrain: continent.map(() => land(5)),
  });
  editor.apply({ type: "add_nation", nation: nation("WESTNAT1", true) });
  editor.apply({
    type: "add_map_nation",
    nation: { id: "MAPNAT01", name: "Alpha", flag: "fr", spawn: 20 * W + 20 },
  });
  editor.apply({
    type: "add_map_nation",
    nation: { id: "MAPNAT02", name: "Beta", flag: null, spawn: 70 * W + 70 },
  });
  editor.commit();
  const gzipped = await exportScenario(
    doc,
    async (c) => runner.applyEditorCommand(c),
    {
      scenario: { id: "DRAFT001", version: 0 },
      gitCommit: COMMIT,
      kinds: ["map"],
      renderThumbnail: async () =>
        new Uint8Array([
          ...new TextEncoder().encode("RIFF"),
          4,
          0,
          0,
          0,
          ...new TextEncoder().encode("WEBP"),
        ]),
    },
  );

  const event = await mapGameStart(gzipped, "DRAFT001", {
    username: "Tester",
    clanTag: null,
  });
  expect(event.source).toBe("singleplayer");
  expect(event.snapshot).toBeUndefined();
  const gameStart = WireGameStartInfoSchema.parse(event.gameStartInfo);
  expect(gameStart.gameID).toBe(event.gameID);
  expect(gameStart.scenario).toBeUndefined();
  expect(gameStart.config).toMatchObject({
    gameMap: CustomGameMap,
    gameMapSize: GameMapSize.Normal,
    gameType: GameType.Singleplayer,
    customMap: { id: "DRAFT001", version: 0 },
  });
  expect(gameStart.players).toHaveLength(1);
  const { clientID } = gameStart.players[0];

  // The map loader now answers for the bundle's map, with the map's
  // nations and not the scenario's.
  const files = await loadMapFiles(
    terrainMapFileLoader,
    CustomGameMap,
    GameMapSize.Normal,
  );
  expect(files.manifest.nations).toEqual([
    { name: "Alpha", coordinates: [20, 20], flag: "fr" },
    { name: "Beta", coordinates: [70, 70] },
  ]);
  const game = await createGameRunner(gameStart, clientID, files, throwOnError);
  play(game, 10);
  expect(
    game.game
      .nations()
      .map((n) => n.playerInfo.name)
      .sort(),
  ).toEqual(["Alpha", "Beta"]);
}, 30_000);

test("an exported snapshot's players are its header's nations", async () => {
  const { header, snapshot } = await loadScenarioBundle(await scenarioBundle());
  const read = readSnapshotHeader(snapshot);
  const nations = header.nations.map(({ id, name }) => ({
    id,
    name,
    clanTag: null,
    type: PlayerType.Nation,
  }));
  expect(read.players).toEqual(nations);
  expect(read.nations).toEqual(nations);
  expect(read.humanIDs).toEqual([]);
  // finalize gives every nation its NationExecution.
  expect(read.executionPlayerIDs).toEqual(header.nations.map((n) => n.id));
}, 30_000);

test("the start path refuses a snapshot that can bring in a name the header lacks", async () => {
  const loaded = await loadScenarioBundle(await scenarioBundle());
  const { header } = loaded;
  type Info = Record<string, unknown>;
  type Root = {
    game: { d: { nations: { spawnCell: unknown; playerInfo: Info }[] } };
    execs: { t: string; d: Record<string, unknown> }[];
  };
  const tampered = async (edit: (root: Root) => void) => {
    const root = decodeSnapshotValue(loaded.snapshot) as Root;
    edit(root);
    return encodeScenarioBundle({
      ...loaded,
      snapshot: encodeSnapshotValue(root),
      header: {
        scenario: header.scenario,
        engineCommit: header.engineCommit,
        nations: header.nations,
      },
    });
  };
  const unscreened = (root: Root) => ({
    spawnCell: null,
    playerInfo: {
      ...root.game.d.nations[0].playerInfo,
      id: "EVILNAT1",
      name: "Unscreened",
    },
  });
  const extraNation = await tampered((root) => {
    root.game.d.nations.push(unscreened(root));
  });
  // A NationExecution that names its nation inline adds it on its first
  // tick: the snapshot's players and nations still match the header.
  const inlineNation = await tampered((root) => {
    const rec = root.execs.find((e) => e.t === "Nation")!;
    rec.d.nationIndex = null;
    rec.d.nation = unscreened(root);
  });
  for (const [gzipped, why] of [
    [extraNation, "nations aren't the header's"],
    [inlineNation, "executions add a player"],
  ] as const) {
    const refused = await scenarioGameStart(gzipped, "EASTNAT1", {
      username: "Tester",
      clanTag: null,
    }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ScenarioBundleError);
    expect((refused as ScenarioBundleError).problem).toBe("malformed");
    expect((refused as Error).message).toContain(why);
  }

  // Without the check, the inline nation would join the game.
  const runner = await start(inlineNation, startInfo([], []));
  expect(runner.game.hasPlayer("EVILNAT1")).toBe(false);
  play(runner, 1);
  expect(runner.game.player("EVILNAT1").name()).toBe("Unscreened");
}, 30_000);

test("the start path refuses a bundle whose header names other nations", async () => {
  const loaded = await loadScenarioBundle(await scenarioBundle());
  const { nations } = loaded.header;
  const withNations = async (n: ScenarioBundleHeader["nations"]) =>
    encodeScenarioBundle({
      ...loaded,
      header: {
        scenario: loaded.header.scenario,
        engineCommit: loaded.header.engineCommit,
        nations: n,
      },
    });
  const cases = [
    nations.map((n, i) => (i === 0 ? { ...n, name: "Screened" } : n)),
    nations.slice(1),
    [...nations, { ...nations[0], id: "EXTRANAT" }],
    [...nations].reverse(),
  ];
  for (const altered of cases) {
    const refused = await scenarioGameStart(
      await withNations(altered),
      "EASTNAT1",
      { username: "Tester", clanTag: null },
    ).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ScenarioBundleError);
    expect((refused as ScenarioBundleError).problem).toBe("malformed");
    expect((refused as Error).message).toContain("aren't the header's nations");
  }
  // The same bundle re-encoded with its own nations still starts.
  await expect(
    scenarioGameStart(await withNations(nations), "EASTNAT1", {
      username: "Tester",
      clanTag: null,
    }),
  ).resolves.toBeDefined();
}, 30_000);

test("the start path refuses a bundle that isn't the version asked for", async () => {
  await expect(
    scenarioGameStart(
      await scenarioBundle(),
      "WESTNAT1",
      { username: "Tester", clanTag: null },
      "f".repeat(64),
    ),
  ).rejects.toThrow("not the scenario version asked for");
}, 30_000);
