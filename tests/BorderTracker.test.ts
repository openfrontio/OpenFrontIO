import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import {
  ColoredTeams,
  Difficulty,
  GameMode,
  PlayerInfo,
  PlayerType,
  Team,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { GameMapImpl } from "@openfront/engine-lib/game/GameMapImpl";
import {
  BorderTracker,
  MAX_RIVER_WIDTH,
  MIN_ACTIVE_BORDER_TILES,
  majorFactionTiles,
  MIN_MAJOR_FACTION_TILES,
} from "@openfront/engine/game/BorderTracker";
import { Game, Player } from "@openfront/engine/game/Game";
import { createGame, GameImpl } from "@openfront/engine/game/GameImpl";
import { snapshotGame } from "@openfront/engine/snapshot/GameSnapshot";
import { setup } from "./util/Setup";
import { restoreTestGame, roundTrip } from "./util/Snapshot";
import { TestConfig } from "./util/TestConfig";

const LAND = 0b10000000 | 3; // passable land, magnitude 3
const IMPASSABLE = 0b10000000 | 31;
const WATER = 0;

/** Small deterministic PRNG, so a failure reproduces. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

// ---------------------------------------------------------------------------
// Brute-force reference: the rule as written, over every tile of the map.
// ---------------------------------------------------------------------------

const DIRS = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
] as const;

function refNeighbors(map: GameMap, t: TileRef): TileRef[] {
  const out: TileRef[] = [];
  const x = map.x(t);
  const y = map.y(t);
  for (const [dx, dy] of DIRS) {
    // Step 1 is a direct neighbor; steps 2..MAX_RIVER_WIDTH+1 cross water.
    for (let k = 1; k <= MAX_RIVER_WIDTH + 1; k++) {
      const nx = x + dx * k;
      const ny = y + dy * k;
      if (!map.isValidCoord(nx, ny)) break;
      const r = map.ref(nx, ny);
      if (map.isLand(r)) {
        if (!map.isImpassable(r)) out.push(r);
        break;
      }
    }
  }
  return out;
}

function entityKey(p: Player): string | null {
  if (p.type() === PlayerType.Bot || p.isDisconnected()) return null;
  const team = p.team();
  if (team === ColoredTeams.Bot) return null;
  return team === null ? `p${p.smallID()}` : `t${team}`;
}

function bruteForce(game: Game): {
  borders: Map<string, number>;
  major: number;
} {
  const map = game.map();
  const minMajor = (game as GameImpl).borderTracker().majorTiles();
  const keyOf = (t: TileRef): string | null => {
    const o = game.owner(t);
    return o.isPlayer() ? entityKey(o) : null;
  };
  const touches = new Map<string, Map<string, number>>();
  for (let t = 0; t < map.width() * map.height(); t++) {
    if (!map.isLand(t) || map.isImpassable(t)) continue;
    const a = keyOf(t);
    if (a === null) continue;
    const touched = new Set<string>();
    for (const u of refNeighbors(map, t)) {
      const b = keyOf(u);
      if (b !== null && b !== a) touched.add(b);
    }
    for (const b of touched) {
      const m = touches.get(a) ?? new Map<string, number>();
      m.set(b, (m.get(b) ?? 0) + 1);
      touches.set(a, m);
    }
  }
  const tiles = new Map<string, number>();
  for (const p of game.allPlayers()) {
    const k = entityKey(p);
    if (k !== null) tiles.set(k, (tiles.get(k) ?? 0) + p.numTilesOwned());
  }
  let major = 0;
  for (const n of tiles.values()) if (n >= minMajor) major++;

  const borders = new Map<string, number>();
  for (const p of game.allPlayers()) {
    const a = entityKey(p);
    let count = 0;
    if (a !== null) {
      for (const [b, n] of touches.get(a) ?? []) {
        if (
          n >= MIN_ACTIVE_BORDER_TILES &&
          (touches.get(b)?.get(a) ?? 0) >= MIN_ACTIVE_BORDER_TILES &&
          (tiles.get(b) ?? 0) >= minMajor
        ) {
          count++;
        }
      }
    }
    borders.set(p.id(), count);
  }
  return { borders, major };
}

function expectMatchesBruteForce(game: Game, context: string): void {
  const ref = bruteForce(game);
  const actual = new Map<string, number>();
  for (const p of game.allPlayers()) actual.set(p.id(), p.activeBorderCount());
  expect(actual, context).toEqual(ref.borders);
  expect(game.majorFactionCount(), context).toBe(ref.major);
}

// ---------------------------------------------------------------------------
// Synthetic terrain: rivers 1..5 wide, lakes, coves and impassable ridges.
// ---------------------------------------------------------------------------

function makeTerrain(w: number, h: number, rand: () => number): Uint8Array {
  const terrain = new Uint8Array(w * h).fill(LAND);
  const set = (x: number, y: number, v: number) => {
    if (x >= 0 && y >= 0 && x < w && y < h) terrain[y * w + x] = v;
  };
  // Vertical rivers of width 1..5 and a horizontal one of width 3.
  let x = 6;
  for (let width = 1; width <= 5; width++) {
    for (let y = 0; y < h; y++) {
      for (let i = 0; i < width; i++) set(x + i, y, WATER);
    }
    x += width + 8;
  }
  for (let xx = 0; xx < w; xx++) {
    for (let i = 0; i < 3; i++) set(xx, 30 + i, WATER);
  }
  // Lakes, coves (water blobs touching the edge), impassable ridges.
  for (let i = 0; i < 12; i++) {
    const cx = Math.floor(rand() * w);
    const cy = Math.floor(rand() * h);
    const r = 1 + Math.floor(rand() * 3);
    const v = i % 3 === 0 ? IMPASSABLE : WATER;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) set(cx + dx, cy + dy, v);
    }
  }
  return terrain;
}

function makeGame(
  terrain: Uint8Array,
  w: number,
  h: number,
  mode: GameMode,
): GameImpl {
  let numLand = 0;
  for (const b of terrain) if (b === LAND) numLand++;
  const map = new GameMapImpl(w, h, terrain, numLand);
  const mini = new GameMapImpl(1, 1, new Uint8Array(1), 0);
  const cfg = new TestConfig(
    {
      instantBuild: true,
      gameMode: mode,
      playerTeams: 2,
      difficulty: Difficulty.Medium,
    } as GameConfig,
    false,
  );
  return createGame([], [], map, mini, cfg) as GameImpl;
}

function addPlayer(
  game: GameImpl,
  id: string,
  type: PlayerType,
  team: Team | null = null,
): Player {
  return game.addPlayer(new PlayerInfo(id, type, null, id), team);
}

/**
 * Thousands of random ownership changes in patches, with water nukes,
 * impassable edits, disconnects and reconnects, a mid-game player (on `lateTeam`) and a Bot takeover
 * mixed in; the tracker is compared against the brute force throughout.
 */
function fuzz(
  game: GameImpl,
  players: Player[],
  seed: number,
  lateTeam: Team | null,
): void {
  const rand = lcg(seed);
  const map = game.map();
  const w = map.width();
  const h = map.height();
  const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
  const ops = 3000;
  for (let op = 0; op < ops; op++) {
    const cx = Math.floor(rand() * w);
    const cy = Math.floor(rand() * h);
    const roll = rand();
    if (roll < 0.02) {
      // Water nuke: unowned land becomes water.
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!map.isValidCoord(cx + dx, cy + dy)) continue;
          const t = map.ref(cx + dx, cy + dy);
          if (map.isLand(t) && !map.hasOwner(t) && !map.isImpassable(t)) {
            game.setWater(t);
          }
        }
      }
    } else if (roll < 0.03) {
      // Terrain edit: an unowned land tile becomes impassable.
      const t = map.ref(cx, cy);
      if (map.isLand(t) && !map.hasOwner(t)) game.setTerrainByte(t, IMPASSABLE);
    } else if (roll < 0.05) {
      // A player disconnects or reconnects.
      const p = pick(players);
      p.markDisconnected(!p.isDisconnected());
    } else {
      const relinquish = roll < 0.25;
      const owner = pick(players);
      const r = 1 + Math.floor(rand() * 3);
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (!map.isValidCoord(cx + dx, cy + dy)) continue;
          const t = map.ref(cx + dx, cy + dy);
          if (!map.isLand(t) || map.isImpassable(t)) continue;
          if (relinquish) {
            const o = game.owner(t);
            if (o.isPlayer()) o.relinquish(t);
          } else if (game.owner(t) !== owner) {
            owner.conquer(t);
          }
        }
      }
    }

    if (op === Math.floor(ops / 3)) {
      // A player joining mid-game while the tracker is fresh.
      players[0].activeBorderCount();
      players.push(addPlayer(game, "late", PlayerType.Nation, lateTeam));
    }
    if (op === Math.floor((2 * ops) / 3)) {
      // A Bot taken over by a human.
      const bot = players.find((p) => p.type() === PlayerType.Bot);
      if (bot !== undefined) {
        const info = bot.info();
        bot.setPlayerInfo(
          new PlayerInfo(info.name, PlayerType.Human, "client", info.id),
        );
      }
    }
    if (op % 25 === 0) expectMatchesBruteForce(game, `seed ${seed} op ${op}`);
  }
  expectMatchesBruteForce(game, `seed ${seed} end`);
}

describe("BorderTracker", () => {
  test("N(t) is symmetric", () => {
    const w = 64;
    const h = 48;
    const terrain = makeTerrain(w, h, lcg(1));
    const game = makeGame(terrain, w, h, GameMode.FFA);
    const map = game.map();
    for (let t = 0; t < w * h; t++) {
      if (!map.isLand(t) || map.isImpassable(t)) continue;
      for (const u of refNeighbors(map, t)) {
        expect(refNeighbors(map, u)).toContain(t);
      }
    }
  });

  test.each([1, 2, 3])("FFA fuzz matches brute force (seed %i)", (seed) => {
    const w = 64;
    const h = 48;
    const game = makeGame(makeTerrain(w, h, lcg(seed)), w, h, GameMode.FFA);
    const players = [
      addPlayer(game, "a", PlayerType.Human),
      addPlayer(game, "b", PlayerType.Human),
      addPlayer(game, "c", PlayerType.Nation),
      addPlayer(game, "d", PlayerType.Nation),
      addPlayer(game, "bot", PlayerType.Bot),
    ];
    fuzz(game, players, seed, null);
  });

  test.each([4, 5])("team fuzz matches brute force (seed %i)", (seed) => {
    const w = 64;
    const h = 48;
    const game = makeGame(makeTerrain(w, h, lcg(seed)), w, h, GameMode.Team);
    const players = [
      addPlayer(game, "r1", PlayerType.Human, ColoredTeams.Red),
      addPlayer(game, "r2", PlayerType.Nation, ColoredTeams.Red),
      addPlayer(game, "b1", PlayerType.Human, ColoredTeams.Blue),
      addPlayer(game, "b2", PlayerType.Human, ColoredTeams.Blue),
      addPlayer(game, "g1", PlayerType.Nation, ColoredTeams.Green),
      addPlayer(game, "bot", PlayerType.Bot, ColoredTeams.Bot),
    ];
    // The late player founds a team no one is on yet.
    fuzz(game, players, seed, ColoredTeams.Yellow);
  });

  test("survives a snapshot round trip and keeps tracking after it", async () => {
    const game = await setup("plains", { instantBuild: true }, [
      new PlayerInfo("a", PlayerType.Human, null, "a"),
      new PlayerInfo("b", PlayerType.Human, null, "b"),
      new PlayerInfo("c", PlayerType.Nation, null, "c"),
    ]);
    const [a, b, c] = ["a", "b", "c"].map((id) => game.player(id));
    const rect = (p: Player, x0: number, y0: number, w: number, h: number) => {
      for (let x = x0; x < x0 + w; x++) {
        for (let y = y0; y < y0 + h; y++) p.conquer(game.ref(x, y));
      }
    };
    rect(a, 10, 10, 30, 10);
    rect(b, 10, 20, 30, 10);
    rect(c, 10, 0, 30, 10);
    expect(a.activeBorderCount()).toBe(2);
    expect(game.majorFactionCount()).toBe(3);

    const { restored } = await roundTrip(game, "plains");
    expectMatchesBruteForce(restored, "after restore");
    expect(restored.player("a").activeBorderCount()).toBe(2);

    // Incremental updates on the restored game: c pulls back from a.
    for (let x = 10; x < 40; x++) {
      restored.player("c").relinquish(restored.ref(x, 9));
    }
    expectMatchesBruteForce(restored, "after conquest on restored game");
    expect(restored.player("a").activeBorderCount()).toBe(1);
  });

  test("a count taken mid-restore does not outlive it", async () => {
    const game = await setup("plains", { instantBuild: true }, [
      new PlayerInfo("a", PlayerType.Human, null, "a"),
      new PlayerInfo("b", PlayerType.Human, null, "b"),
    ]);
    const a = game.player("a");
    for (let x = 10; x < 40; x++) {
      for (let y = 10; y < 20; y++) a.conquer(game.ref(x, y));
      for (let y = 20; y < 30; y++) game.player("b").conquer(game.ref(x, y));
    }
    expect(a.activeBorderCount()).toBe(1);
    const bytes = snapshotGame(game);

    // Query between restoreState() and the owner writes that follow it.
    const restoreState = GameImpl.prototype.restoreState;
    const spy = vi
      .spyOn(GameImpl.prototype, "restoreState")
      .mockImplementation(function (this: GameImpl, ...args) {
        restoreState.apply(this, args);
        expect(this.player("a").activeBorderCount()).toBe(0); // no owners yet
      });
    try {
      const restored = await restoreTestGame(bytes, "plains");
      expect(spy).toHaveBeenCalled();
      expectMatchesBruteForce(restored, "after restore");
      expect(restored.player("a").activeBorderCount()).toBe(1);
      expect(restored.majorFactionCount()).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  test("a raw owner write leaves the tracker stale", () => {
    const game = makeGame(
      new Uint8Array(16 * 16).fill(LAND),
      16,
      16,
      GameMode.FFA,
    );
    const a = addPlayer(game, "a", PlayerType.Human);
    a.conquer(game.ref(1, 1));
    expect(a.activeBorderCount()).toBe(0);
    const rebuild = vi.spyOn(
      BorderTracker.prototype as unknown as { rebuild(): void },
      "rebuild",
    );
    try {
      a.activeBorderCount();
      expect(rebuild).not.toHaveBeenCalled();
      game.setOwnerID(game.ref(2, 2), a.smallID());
      a.activeBorderCount();
      expect(rebuild).toHaveBeenCalledTimes(1);
    } finally {
      rebuild.mockRestore();
    }
  });

  test("water nukes open a river crossing, and widening it past 4 closes it", () => {
    // West to x = 13, unowned land at 14, water at 15..17, east from 18.
    const w = 40;
    const h = 40;
    const terrain = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        terrain[y * w + x] = x >= 15 && x <= 17 ? WATER : LAND;
      }
    }
    const game = makeGame(terrain, w, h, GameMode.FFA);
    const west = addPlayer(game, "west", PlayerType.Human);
    const east = addPlayer(game, "east", PlayerType.Human);
    for (let y = 5; y < 30; y++) {
      for (let x = 9; x < 14; x++) west.conquer(game.ref(x, y));
      for (let x = 18; x < 23; x++) east.conquer(game.ref(x, y));
    }
    expect(west.activeBorderCount()).toBe(0);

    // The strip at x = 14 turns to water: 4 tiles of water now.
    for (let y = 0; y < h; y++) game.setWater(game.ref(14, y));
    expect(west.activeBorderCount()).toBe(1);
    expect(east.activeBorderCount()).toBe(1);
    expectMatchesBruteForce(game, "after the nuke");

    // West loses its bank and it floods too: 5 tiles of water, too wide.
    for (let y = 5; y < 30; y++) west.relinquish(game.ref(13, y));
    for (let y = 0; y < h; y++) game.setWater(game.ref(13, y));
    expect(west.activeBorderCount()).toBe(0);
    expect(east.activeBorderCount()).toBe(0);
    expectMatchesBruteForce(game, "after the river widened");
  });

  test("teammates add up to a major faction, and a tile touching two of them counts once", () => {
    const game = makeGame(
      new Uint8Array(40 * 40).fill(LAND),
      40,
      40,
      GameMode.Team,
    );
    const red = addPlayer(game, "red", PlayerType.Human, ColoredTeams.Red);
    const b1 = addPlayer(game, "b1", PlayerType.Human, ColoredTeams.Blue);
    const b2 = addPlayer(game, "b2", PlayerType.Nation, ColoredTeams.Blue);
    const rect = (p: Player, x0: number, y0: number, w: number, h: number) => {
      for (let x = x0; x < x0 + w; x++) {
        for (let y = y0; y < y0 + h; y++) p.conquer(game.ref(x, y));
      }
    };
    // b1 and b2 own 40 tiles each: neither is major alone, Blue is.
    rect(b1, 0, 10, 10, 4);
    rect(b2, 11, 10, 10, 4);
    // Red's rows y < 10 touch b1 on 9 tiles and b2 on 9; red's tile at
    // (10, 10) sits between b1 and b2 and touches both. Red touches Blue
    // with 19 tiles, 20 if that tile were counted once per teammate.
    rect(red, 0, 0, 9, 10);
    rect(red, 12, 0, 9, 10);
    red.conquer(game.ref(10, 10));
    expect(b1.numTilesOwned()).toBeLessThan(MIN_MAJOR_FACTION_TILES);
    expect(b2.numTilesOwned()).toBeLessThan(MIN_MAJOR_FACTION_TILES);
    expect(game.majorFactionCount()).toBe(2);
    expect(red.activeBorderCount()).toBe(0);
    expectMatchesBruteForce(game, "19 touching tiles");

    // A 20th tile of red's touching Blue makes the border active.
    red.conquer(game.ref(9, 9));
    expect(red.activeBorderCount()).toBe(1);
    expect(b1.activeBorderCount()).toBe(1);
    expect(b2.activeBorderCount()).toBe(1);
    expectMatchesBruteForce(game, "20 touching tiles");
  });

  test("the major count is right after a water nuke with no query between", () => {
    const game = makeGame(
      new Uint8Array(32 * 32).fill(LAND),
      32,
      32,
      GameMode.FFA,
    );
    const a = addPlayer(game, "a", PlayerType.Human);
    for (let i = 0; i < MIN_MAJOR_FACTION_TILES - 1; i++) {
      a.conquer(game.ref(i % 10, Math.floor(i / 10)));
    }
    expect(game.majorFactionCount()).toBe(0);
    game.setWater(game.ref(30, 30));
    a.conquer(game.ref(9, 4)); // the 50th tile, while the tracker is stale
    expect(game.majorFactionCount()).toBe(1);
  });

  test("a player added while the tracker is fresh is tracked", () => {
    const game = makeGame(
      new Uint8Array(40 * 40).fill(LAND),
      40,
      40,
      GameMode.FFA,
    );
    const a = addPlayer(game, "a", PlayerType.Human);
    for (let x = 0; x < 30; x++) {
      for (let y = 0; y < 10; y++) a.conquer(game.ref(x, y));
    }
    expect(a.activeBorderCount()).toBe(0); // fresh from here on
    const rebel = addPlayer(game, "rebel", PlayerType.Nation);
    for (let x = 0; x < 30; x++) {
      for (let y = 10; y < 20; y++) rebel.conquer(game.ref(x, y));
    }
    expect(a.activeBorderCount()).toBe(1);
    expect(rebel.activeBorderCount()).toBe(1);
    expect(game.majorFactionCount()).toBe(2);
  });

  test("a Bot on the Bot team stays out after a takeover", () => {
    const game = makeGame(
      new Uint8Array(40 * 40).fill(LAND),
      40,
      40,
      GameMode.Team,
    );
    const red = addPlayer(game, "red", PlayerType.Human, ColoredTeams.Red);
    const bot = addPlayer(game, "bot", PlayerType.Bot, ColoredTeams.Bot);
    for (let x = 0; x < 30; x++) {
      for (let y = 0; y < 10; y++) red.conquer(game.ref(x, y));
      for (let y = 10; y < 20; y++) bot.conquer(game.ref(x, y));
    }
    expect(red.activeBorderCount()).toBe(0);
    bot.setPlayerInfo(new PlayerInfo("bot", PlayerType.Human, "client", "bot"));
    expect(red.activeBorderCount()).toBe(0);
    expect(game.majorFactionCount()).toBe(1);
    expectMatchesBruteForce(game, "after the takeover");
  });

  test("a Bot taken over in FFA starts counting", () => {
    const game = makeGame(
      new Uint8Array(40 * 40).fill(LAND),
      40,
      40,
      GameMode.FFA,
    );
    const a = addPlayer(game, "a", PlayerType.Human);
    const bot = addPlayer(game, "bot", PlayerType.Bot);
    for (let x = 0; x < 30; x++) {
      for (let y = 0; y < 10; y++) a.conquer(game.ref(x, y));
      for (let y = 10; y < 20; y++) bot.conquer(game.ref(x, y));
    }
    expect(a.activeBorderCount()).toBe(0);
    expect(game.majorFactionCount()).toBe(1);
    bot.setPlayerInfo(new PlayerInfo("bot", PlayerType.Human, "client", "bot"));
    expect(a.activeBorderCount()).toBe(1);
    expect(bot.activeBorderCount()).toBe(1);
    expect(game.majorFactionCount()).toBe(2);
  });

  test("on a big map a faction needs 0.1% of the land to be major", () => {
    // 300x300 of land: 90 tiles, not the 50-tile floor.
    const game = makeGame(
      new Uint8Array(300 * 300).fill(LAND),
      300,
      300,
      GameMode.FFA,
    );
    expect(game.borderTracker().majorTiles()).toBe(90);
    const a = addPlayer(game, "a", PlayerType.Human);
    const b = addPlayer(game, "b", PlayerType.Human);
    for (let x = 0; x < 30; x++) {
      for (let y = 0; y < 10; y++) a.conquer(game.ref(x, y));
      for (let y = 10; y < 13; y++) b.conquer(game.ref(x, y));
    }
    b.relinquish(game.ref(29, 12)); // 89 tiles, 30 touching a
    expect(a.activeBorderCount()).toBe(0);
    expect(game.majorFactionCount()).toBe(1);
    expectMatchesBruteForce(game, "89 tiles");

    b.conquer(game.ref(29, 12));
    expect(a.activeBorderCount()).toBe(1);
    expect(game.majorFactionCount()).toBe(2);
    expectMatchesBruteForce(game, "90 tiles");
  });

  test("a map that isn't a GameMapImpl throws instead of breaking the threshold", () => {
    const real = new GameMapImpl(10, 10, new Uint8Array(100).fill(LAND), 100);
    // Works like the real map, but isn't one.
    const other = new Proxy(real, { getPrototypeOf: () => Object.prototype });
    const mini = new GameMapImpl(1, 1, new Uint8Array(1), 0);
    const cfg = new TestConfig({ instantBuild: true } as GameConfig, false);
    expect(() => createGame([], [], other, mini, cfg)).toThrow(
      "the border tracker needs a GameMapImpl",
    );
  });

  test("water nukes don't move the threshold, live or after a restore", () => {
    const fresh = () =>
      new GameMapImpl(300, 300, new Uint8Array(300 * 300).fill(LAND), 90_000);
    const map = fresh();
    for (let t = 0; t < 20_000; t++) map.setWater(t);
    expect(map.numLandTiles()).toBe(70_000);
    const live = new BorderTracker(map, () => [], map.mapFileLandTiles());
    expect(live.majorTiles()).toBe(majorFactionTiles(90_000));

    const restored = fresh();
    restored.restoreSnapshot(map.snapshot());
    const after = new BorderTracker(
      restored,
      () => [],
      restored.mapFileLandTiles(),
    );
    expect(after.majorTiles()).toBe(live.majorTiles());
  });

  describe("disconnected players", () => {
    const fill = (
      game: Game,
      p: Player,
      x0: number,
      y0: number,
      w: number,
      h: number,
    ) => {
      for (let x = x0; x < x0 + w; x++) {
        for (let y = y0; y < y0 + h; y++) p.conquer(game.ref(x, y));
      }
    };
    const teamGame = () =>
      makeGame(new Uint8Array(40 * 40).fill(LAND), 40, 40, GameMode.Team);
    const spyRebuild = () =>
      vi.spyOn(
        BorderTracker.prototype as unknown as { rebuild(): void },
        "rebuild",
      );

    test("an AFK neighbor in FFA drops out of borders and the major count until it reconnects", () => {
      const game = makeGame(
        new Uint8Array(40 * 40).fill(LAND),
        40,
        40,
        GameMode.FFA,
      );
      const a = addPlayer(game, "a", PlayerType.Human);
      const b = addPlayer(game, "b", PlayerType.Human);
      fill(game, a, 0, 0, 30, 10);
      fill(game, b, 0, 10, 30, 10);
      expect(a.activeBorderCount()).toBe(1);
      expect(game.majorFactionCount()).toBe(2);

      b.markDisconnected(true);
      expect(a.activeBorderCount()).toBe(0);
      expect(b.activeBorderCount()).toBe(0); // its own economy slows too
      expect(game.majorFactionCount()).toBe(1);
      expectMatchesBruteForce(game, "b disconnected");

      b.markDisconnected(false);
      expect(a.activeBorderCount()).toBe(1);
      expect(b.activeBorderCount()).toBe(1);
      expect(game.majorFactionCount()).toBe(2);
      expectMatchesBruteForce(game, "b reconnected");
    });

    test("when the only teammate touching another team goes AFK, that border drops for both teams", () => {
      const game = teamGame();
      const r1 = addPlayer(game, "r1", PlayerType.Human, ColoredTeams.Red);
      const r2 = addPlayer(game, "r2", PlayerType.Human, ColoredTeams.Red);
      const b1 = addPlayer(game, "b1", PlayerType.Human, ColoredTeams.Blue);
      fill(game, r1, 0, 0, 30, 10); // the only Red land touching Blue
      fill(game, b1, 0, 10, 30, 10);
      fill(game, r2, 0, 30, 30, 10); // unowned land between it and Blue
      expect(r2.activeBorderCount()).toBe(1);
      expect(b1.activeBorderCount()).toBe(1);

      r1.markDisconnected(true);
      expect(r2.activeBorderCount()).toBe(0);
      expect(b1.activeBorderCount()).toBe(0);
      expect(game.majorFactionCount()).toBe(2); // r2 alone keeps Red major
      expectMatchesBruteForce(game, "r1 disconnected");
    });

    test("an AFK teammate changes nothing while an active one holds the same front", () => {
      const game = teamGame();
      const r1 = addPlayer(game, "r1", PlayerType.Human, ColoredTeams.Red);
      const r2 = addPlayer(game, "r2", PlayerType.Human, ColoredTeams.Red);
      const b1 = addPlayer(game, "b1", PlayerType.Human, ColoredTeams.Blue);
      // r1 and r2 each touch Blue with exactly 20 tiles.
      fill(game, r1, 0, 0, 20, 10);
      fill(game, r2, 20, 0, 20, 10);
      fill(game, b1, 0, 10, 40, 10);
      r1.markDisconnected(true);
      expect(r2.activeBorderCount()).toBe(1);
      expect(b1.activeBorderCount()).toBe(1);
      expect(game.majorFactionCount()).toBe(2);
      expectMatchesBruteForce(game, "r1 disconnected");
    });

    test("an AFK teammate's land counts again once a teammate annexes it, with no rebuild", () => {
      const game = teamGame();
      const r1 = addPlayer(game, "r1", PlayerType.Human, ColoredTeams.Red);
      const r2 = addPlayer(game, "r2", PlayerType.Human, ColoredTeams.Red);
      const b1 = addPlayer(game, "b1", PlayerType.Human, ColoredTeams.Blue);
      fill(game, r1, 0, 0, 30, 10);
      fill(game, b1, 0, 10, 30, 10);
      fill(game, r2, 0, 30, 30, 10);
      r1.markDisconnected(true);
      expect(r2.activeBorderCount()).toBe(0); // rebuilt here, fresh after

      const rebuild = spyRebuild();
      try {
        fill(game, r2, 0, 0, 30, 10); // r2 annexes all of r1
        expect(r2.activeBorderCount()).toBe(1);
        expect(b1.activeBorderCount()).toBe(1);
        expect(rebuild).not.toHaveBeenCalled();
      } finally {
        rebuild.mockRestore();
      }
      expectMatchesBruteForce(game, "after the annexation");
    });

    test("a fully AFK team, or one whose only connected members are dead, is not major", () => {
      const game = teamGame();
      const red = addPlayer(game, "red", PlayerType.Human, ColoredTeams.Red);
      const b1 = addPlayer(game, "b1", PlayerType.Human, ColoredTeams.Blue);
      const b2 = addPlayer(game, "b2", PlayerType.Human, ColoredTeams.Blue);
      fill(game, red, 0, 0, 30, 10);
      fill(game, b2, 0, 10, 30, 10);
      expect(game.majorFactionCount()).toBe(2);

      // b1 is connected but owns nothing: Blue's land is all b2's.
      b2.markDisconnected(true);
      expect(b1.numTilesOwned()).toBe(0);
      expect(game.majorFactionCount()).toBe(1);
      expect(red.activeBorderCount()).toBe(0);

      b1.markDisconnected(true);
      expect(game.majorFactionCount()).toBe(1);
      expectMatchesBruteForce(game, "Blue fully AFK");
    });

    test("marking a player with the state it already has does not rebuild", () => {
      const game = makeGame(
        new Uint8Array(16 * 16).fill(LAND),
        16,
        16,
        GameMode.FFA,
      );
      const a = addPlayer(game, "a", PlayerType.Human);
      a.conquer(game.ref(1, 1));
      a.activeBorderCount();
      const rebuild = spyRebuild();
      try {
        a.markDisconnected(false);
        a.activeBorderCount();
        expect(rebuild).not.toHaveBeenCalled();
        a.markDisconnected(true);
        a.activeBorderCount();
        expect(rebuild).toHaveBeenCalledTimes(1);
        a.markDisconnected(true);
        a.activeBorderCount();
        expect(rebuild).toHaveBeenCalledTimes(1);
      } finally {
        rebuild.mockRestore();
      }
    });
  });

  test("Humans vs Nations: all humans are one side, all nations the other", () => {
    const game = makeGame(
      new Uint8Array(40 * 40).fill(LAND),
      40,
      40,
      GameMode.Team,
    );
    const h1 = addPlayer(game, "h1", PlayerType.Human, ColoredTeams.Humans);
    const h2 = addPlayer(game, "h2", PlayerType.Human, ColoredTeams.Humans);
    const n1 = addPlayer(game, "n1", PlayerType.Nation, ColoredTeams.Nations);
    const n2 = addPlayer(game, "n2", PlayerType.Nation, ColoredTeams.Nations);
    // h1 | h2 | n1 | n2 in rows; only h2 and n1 touch across sides.
    const rows: [Player, number][] = [
      [h1, 0],
      [h2, 10],
      [n1, 20],
      [n2, 30],
    ];
    for (const [p, y0] of rows) {
      for (let x = 0; x < 30; x++) {
        for (let y = y0; y < y0 + 10; y++) p.conquer(game.ref(x, y));
      }
    }
    for (const p of [h1, h2, n1, n2]) expect(p.activeBorderCount()).toBe(1);
    expect(game.majorFactionCount()).toBe(2);
    expectMatchesBruteForce(game, "humans vs nations");
  });
});
