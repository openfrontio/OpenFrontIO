import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  GameMode,
  GameType,
  PlayerInfo,
  PlayerType,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { SpawnExecution } from "@openfront/engine/execution/SpawnExecution";
import { Game } from "@openfront/engine/game/Game";
import { describe, expect, test } from "vitest";
import { setup } from "../../util/Setup";

const human = (name: string) =>
  new PlayerInfo(name, PlayerType.Human, `client_${name}`, name);

const first = human("first");
const second = human("second");

async function spawnPhaseGame(
  config: Partial<GameConfig> = {},
  players = [first, second],
  map = "big_plains",
): Promise<Game> {
  return setup(
    map,
    { gameType: GameType.Public, gameMode: GameMode.FFA, ...config },
    players,
    undefined,
    undefined,
    false,
  );
}

function pick(game: Game, info: PlayerInfo, tile: TileRef, fromIntent = true) {
  const exec = new SpawnExecution("game_id", info, tile, fromIntent);
  exec.init(game, 0);
  exec.tick(0);
}

const spawnOf = (game: Game, info: PlayerInfo) =>
  game.player(info.id).spawnTile();

describe("Spawn safe zone", () => {
  test("a pick beside another human is moved out of their zone", async () => {
    const game = await spawnPhaseGame();
    const zone = game.config().minDistanceBetweenPlayers();
    const home = game.ref(50, 50);
    const beside = game.ref(57, 57);

    pick(game, first, home);
    pick(game, second, beside);

    const moved = spawnOf(game, second)!;
    expect(spawnOf(game, first)).toBe(home);
    expect(game.manhattanDist(home, moved)).toBeGreaterThanOrEqual(zone);
    // The nearest allowed tile, not a throw across the map.
    expect(game.manhattanDist(beside, moved)).toBe(
      zone - game.manhattanDist(home, beside),
    );
    expect(game.player(second.id).numTilesOwned()).toBeGreaterThan(0);
  });

  test("a pick outside every zone lands where it was clicked", async () => {
    const game = await spawnPhaseGame();
    const zone = game.config().minDistanceBetweenPlayers();
    const edge = game.ref(50 + zone, 50);

    pick(game, first, game.ref(50, 50));
    pick(game, second, edge);

    expect(spawnOf(game, second)).toBe(edge);
  });

  test("a player's own spawn does not push their re-pick away", async () => {
    const game = await spawnPhaseGame();
    const near = game.ref(52, 50);

    pick(game, first, game.ref(50, 50));
    pick(game, first, near);

    expect(spawnOf(game, first)).toBe(near);
  });

  test("following someone who moves at the last moment still lands outside", async () => {
    const game = await spawnPhaseGame();
    const zone = game.config().minDistanceBetweenPlayers();
    const newHome = game.ref(30, 30);

    pick(game, first, game.ref(70, 70));
    pick(game, first, newHome);
    pick(game, second, game.ref(33, 33));

    expect(
      game.manhattanDist(newHome, spawnOf(game, second)!),
    ).toBeGreaterThanOrEqual(zone);
  });

  test("the moved spawn is clear of every other human, not just the nearest", async () => {
    const third = human("third");
    const game = await spawnPhaseGame({}, [first, second, third]);
    const zone = game.config().minDistanceBetweenPlayers();

    pick(game, first, game.ref(30, 50));
    pick(game, second, game.ref(62, 50));
    pick(game, third, game.ref(46, 50));

    const moved = spawnOf(game, third)!;
    for (const other of [first, second]) {
      expect(
        game.manhattanDist(spawnOf(game, other)!, moved),
      ).toBeGreaterThanOrEqual(zone);
    }
  });

  test("a landmass with no room left lets the pick stand", async () => {
    const game = await spawnPhaseGame();
    const picked = game.ref(40, 40);

    pick(game, first, game.ref(50, 50));
    // Every tile in reach is inside the zone, as on a small island.
    const isLand = game.isLand.bind(game);
    game.isLand = (tile) =>
      isLand(tile) && game.manhattanDist(tile, game.ref(45, 45)) < 12;
    pick(game, second, picked);

    expect(spawnOf(game, second)).toBe(picked);
  });

  test("a moved spawn stays on the landmass that was clicked", async () => {
    const game = await spawnPhaseGame();
    pick(game, first, game.ref(50, 50));
    // Water from x = 55 to 60: the nearest clear tile is on the far side.
    const isLand = game.isLand.bind(game);
    game.isLand = (tile) =>
      isLand(tile) && (game.x(tile) < 55 || game.x(tile) > 60);
    pick(game, second, game.ref(54, 50));

    const moved = spawnOf(game, second)!;
    expect(game.x(moved)).toBeLessThan(55);
    expect(game.manhattanDist(game.ref(50, 50), moved)).toBeGreaterThanOrEqual(
      game.config().minDistanceBetweenPlayers(),
    );
  });

  test("picking the water beside someone does not get around their zone", async () => {
    const game = await spawnPhaseGame();
    const zone = game.config().minDistanceBetweenPlayers();
    const home = game.ref(50, 50);
    pick(game, first, home);
    // A pond beside the first player, reached by a client that skips the
    // land check the real one makes before sending a pick.
    const pond = game.ref(60, 50);
    const isLand = game.isLand.bind(game);
    game.isLand = (tile) => tile !== pond && isLand(tile);
    pick(game, second, pond);

    expect(
      game.manhattanDist(home, spawnOf(game, second)!),
    ).toBeGreaterThanOrEqual(zone);
  });

  test("picking impassable land beside someone does not get around their zone", async () => {
    const game = await spawnPhaseGame();
    const zone = game.config().minDistanceBetweenPlayers();
    const home = game.ref(50, 50);
    pick(game, first, home);
    const rock = game.ref(60, 50);
    const isImpassable = game.isImpassable.bind(game);
    game.isImpassable = (tile) => tile === rock || isImpassable(tile);
    pick(game, second, rock);

    expect(
      game.manhattanDist(home, spawnOf(game, second)!),
    ).toBeGreaterThanOrEqual(zone);
  });

  test("a crowded game runs without zones", async () => {
    // 10,000 land tiles: one human's zone is 18% of it.
    const game = await spawnPhaseGame({}, undefined, "plains");
    const beside = game.ref(60, 50);

    pick(game, first, game.ref(50, 50));
    pick(game, second, beside);

    expect(spawnOf(game, second)).toBe(beside);
  });

  test("team games keep spawning where the player clicked", async () => {
    const game = await spawnPhaseGame({
      gameMode: GameMode.Team,
      playerTeams: 2,
    });
    const beside = game.ref(60, 50);

    pick(game, first, game.ref(50, 50));
    pick(game, second, beside);

    expect(spawnOf(game, second)).toBe(beside);
  });

  test("nations and tribes have no zone", async () => {
    const tribe = new PlayerInfo("tribe", PlayerType.Bot, null, "tribe");
    const game = await spawnPhaseGame({}, [first]);
    const beside = game.ref(60, 50);

    pick(game, tribe, game.ref(50, 50), false);
    pick(game, first, beside);

    expect(spawnOf(game, first)).toBe(beside);
  });

  test("spawns the game places itself are left alone", async () => {
    const game = await spawnPhaseGame();
    const beside = game.ref(60, 50);

    pick(game, first, game.ref(50, 50));
    pick(game, second, beside, false);

    expect(spawnOf(game, second)).toBe(beside);
  });
});
