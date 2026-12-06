import {
  GameMode,
  PlayerInfo,
  PlayerType,
  RankedType,
} from "@openfront/engine-api/game/GameTypes";
import {
  GameUpdateType,
  WinUpdate,
} from "@openfront/engine-api/game/GameUpdates";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { WinCheckExecution } from "@openfront/engine/execution/WinCheckExecution";
import { Game } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";

async function setupTeamGame(config: Partial<GameConfig>): Promise<Game> {
  const players = [1, 2, 3, 4].map(
    (n) =>
      new PlayerInfo(`player${n}`, PlayerType.Human, `client${n}`, `p${n}_id`),
  );
  return setup(
    "plains",
    {
      gameMode: GameMode.Team,
      playerTeams: 2,
      maxPlayers: 4,
      ...config,
    },
    players,
  );
}

function spawnPlayers(game: Game, count: number) {
  for (let n = 1; n <= count; n++) {
    const player = game.player(`p${n}_id`);
    player.setSpawnTile(game.map().ref(n, n));
  }
}

// The check fires on the first WinCheckExecution tick after the spawn phase
// (ticks divisible by 10), so 11 ticks is always enough to reach it.
function collectWinUpdates(game: Game): WinUpdate[] {
  game.addExecution(new WinCheckExecution());
  const wins: WinUpdate[] = [];
  for (let i = 0; i < 11; i++) {
    wins.push(...game.executeNextTick()[GameUpdateType.Win]);
  }
  return wins;
}

describe("Ranked 2v2 cancellation", () => {
  it("ends the game with no winner when only 3 of 4 players spawned", async () => {
    const game = await setupTeamGame({ rankedType: RankedType.TwoVTwo });
    spawnPlayers(game, 3);

    const wins = collectWinUpdates(game);

    expect(wins).toHaveLength(1);
    expect(wins[0].winner).toBeUndefined();
    expect(game.getWinner()).toBeNull();
  });

  it("cancels a casual (matchmade, unrated) 2v2 when a player didn't spawn", async () => {
    const game = await setupTeamGame({ matchmade: true });
    spawnPlayers(game, 3);

    const wins = collectWinUpdates(game);

    expect(wins).toHaveLength(1);
    expect(wins[0].winner).toBeUndefined();
  });

  it("ends the game with no winner when a player never joined", async () => {
    // Only 3 players are in the game at all (the 4th never connected, so it
    // isn't in the start info), even though all present players spawned.
    const players = [1, 2, 3].map(
      (n) =>
        new PlayerInfo(
          `player${n}`,
          PlayerType.Human,
          `client${n}`,
          `p${n}_id`,
        ),
    );
    const game = await setup(
      "plains",
      {
        gameMode: GameMode.Team,
        playerTeams: 2,
        maxPlayers: 4,
        rankedType: RankedType.TwoVTwo,
      },
      players,
    );
    spawnPlayers(game, 3);

    const wins = collectWinUpdates(game);

    expect(wins).toHaveLength(1);
    expect(wins[0].winner).toBeUndefined();
  });

  it("does not cancel when all 4 players spawned", async () => {
    const game = await setupTeamGame({ rankedType: RankedType.TwoVTwo });
    spawnPlayers(game, 4);

    expect(collectWinUpdates(game)).toHaveLength(0);
  });

  it("does not cancel unranked team games that are short a player", async () => {
    const game = await setupTeamGame({});
    spawnPlayers(game, 3);

    expect(collectWinUpdates(game)).toHaveLength(0);
  });
});

describe("Ranked clan wars cancellation", () => {
  it("ends the game with no winner when a matched player didn't spawn", async () => {
    const game = await setupTeamGame({ rankedType: RankedType.ClanWars });
    spawnPlayers(game, 3);

    const wins = collectWinUpdates(game);

    expect(wins).toHaveLength(1);
    expect(wins[0].winner).toBeUndefined();
    expect(game.getWinner()).toBeNull();
  });

  it("does not cancel when every matched player spawned", async () => {
    const game = await setupTeamGame({ rankedType: RankedType.ClanWars });
    spawnPlayers(game, 4);

    expect(collectWinUpdates(game)).toHaveLength(0);
  });
});
