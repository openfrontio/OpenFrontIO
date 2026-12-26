import {
  GameMode,
  GameType,
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { SAMLauncherExecution } from "@openfront/engine/execution/SAMLauncherExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";
import { executeTicks } from "./util/utils";

// Aftergame fun (nuking your own teammate once a winner is decided) is meant for
// human vs human multiplayer. In singleplayer a team can "insta-win" while the
// human is still actively playing against AI teammates, so the feature must stay
// disabled there. Covers PlayerImpl.nukeSpawn and SAMTargetingSystem.isValidNukeTarget.
describe("Aftergame teammate nuking", () => {
  async function setupTeammates(
    gameType: GameType,
  ): Promise<{ game: Game; p1: Player; p2: Player; enemy: Player }> {
    const game = await setup(
      "plains",
      {
        gameType,
        gameMode: GameMode.Team,
        playerTeams: 2,
        infiniteGold: true,
        instantBuild: true,
      },
      [
        new PlayerInfo("p1", PlayerType.Human, "c1", "p1", false, null, [], 0),
        new PlayerInfo("p2", PlayerType.Human, "c2", "p2", false, null, [], 0),
        new PlayerInfo("p3", PlayerType.Human, "c3", "p3", false, null, [], 1),
      ],
    );

    const p1 = game.player("p1");
    const p2 = game.player("p2");
    const enemy = game.player("p3");
    expect(p1.isOnSameTeam(p2)).toBe(true);
    expect(p1.isOnSameTeam(enemy)).toBe(false);

    p1.conquer(game.ref(0, 0));
    p2.conquer(game.ref(5, 5));
    p1.buildUnit(UnitType.MissileSilo, game.ref(0, 0), {});

    return { game, p1, p2, enemy };
  }

  describe("PlayerImpl.nukeSpawn (targeting a teammate)", () => {
    test("singleplayer: teammate stays un-nukeable even after the game is won", async () => {
      const { game, p1 } = await setupTeammates(GameType.Singleplayer);

      // Normal pre-game behavior: teammates are never nukeable.
      expect(p1.canBuild(UnitType.AtomBomb, game.ref(5, 5))).toBe(false);

      game.setWinner(p1, game.stats().stats());
      expect(game.getWinner()).not.toBeNull();

      // Aftergame is disabled in singleplayer, so this stays blocked.
      expect(p1.canBuild(UnitType.AtomBomb, game.ref(5, 5))).toBe(false);
    });

    test("multiplayer: teammate becomes nukeable once the game is won", async () => {
      const { game, p1 } = await setupTeammates(GameType.Public);

      // Normal pre-game behavior: teammates are never nukeable.
      expect(p1.canBuild(UnitType.AtomBomb, game.ref(5, 5))).toBe(false);

      game.setWinner(p1, game.stats().stats());
      expect(game.getWinner()).not.toBeNull();

      // Aftergame fun is preserved for human vs human multiplayer.
      expect(p1.canBuild(UnitType.AtomBomb, game.ref(5, 5))).not.toBe(false);
    });
  });

  describe("SAMTargetingSystem.isValidNukeTarget (intercepting a teammate's nuke)", () => {
    // TestConfig nukes have a blast radius of 1: the target tile and its four
    // neighbors.
    function launchNukeNearSam(owner: Player, game: Game) {
      return owner.buildUnit(UnitType.AtomBomb, game.ref(1, 1), {
        targetTile: game.ref(3, 1),
        trajectory: [game.ref(1, 1), game.ref(2, 1), game.ref(3, 1)],
      });
    }

    // A won multiplayer game with a SAM of p2's and enemy land at the nuke's target.
    async function setupWonGame() {
      const { game, p1, p2, enemy } = await setupTeammates(GameType.Public);
      enemy.conquer(game.ref(3, 1));
      game.setWinner(p1, game.stats().stats());

      const sam = p2.buildUnit(UnitType.SAMLauncher, game.ref(1, 1), {});
      game.addExecution(new SAMLauncherExecution(p2, null, sam));
      return { game, p1, p2, enemy, sam };
    }

    test("singleplayer: a teammate's SAM does not intercept a teammate's nuke after the game is won", async () => {
      const { game, p1, p2 } = await setupTeammates(GameType.Singleplayer);
      // Team land in the blast, so only the game type holds the SAM back.
      p2.conquer(game.ref(3, 1));
      game.setWinner(p1, game.stats().stats());

      const sam = p2.buildUnit(UnitType.SAMLauncher, game.ref(1, 1), {});
      game.addExecution(new SAMLauncherExecution(p2, null, sam));

      launchNukeNearSam(p1, game);
      executeTicks(game, 3);

      // SAM never fires on the teammate's nuke, so it stays in flight.
      expect(sam.isInCooldown()).toBeFalsy();
      expect(p1.units(UnitType.AtomBomb)).toHaveLength(1);
    });

    test("multiplayer: a teammate's SAM intercepts a teammate's nuke aimed at team land after the game is won (aftergame fun)", async () => {
      const { game, p1, p2, sam } = await setupWonGame();
      p2.conquer(game.ref(3, 1));

      launchNukeNearSam(p1, game);
      executeTicks(game, 3);

      // Aftergame fun is preserved: the SAM shoots the teammate's nuke down.
      expect(sam.isInCooldown()).toBeTruthy();
      expect(p1.units(UnitType.AtomBomb)).toHaveLength(0);
    });

    test("multiplayer: a teammate's SAM spares a teammate's nuke whose blast misses team land after the game is won", async () => {
      const { game, p1, sam } = await setupWonGame();

      launchNukeNearSam(p1, game);
      executeTicks(game, 3);

      expect(sam.isInCooldown()).toBeFalsy();
      expect(p1.units(UnitType.AtomBomb)).toHaveLength(1);
    });

    test.each(["p1", "p2"])(
      "multiplayer: a teammate's SAM intercepts when only the edge of the blast touches land of %s",
      async (landOwner) => {
        const { game, p1, sam } = await setupWonGame();
        game.player(landOwner).conquer(game.ref(4, 1));

        launchNukeNearSam(p1, game);
        executeTicks(game, 3);

        expect(sam.isInCooldown()).toBeTruthy();
        expect(p1.units(UnitType.AtomBomb)).toHaveLength(0);
      },
    );

    test("multiplayer: a teammate's SAM intercepts once the team takes land in the blast of a nuke in flight", async () => {
      const { game, p1, p2, sam } = await setupWonGame();

      launchNukeNearSam(p1, game);
      executeTicks(game, 3);
      expect(sam.isInCooldown()).toBeFalsy();

      p2.conquer(game.ref(3, 1));
      executeTicks(game, 3);

      expect(sam.isInCooldown()).toBeTruthy();
      expect(p1.units(UnitType.AtomBomb)).toHaveLength(0);
    });

    test("multiplayer: a SAM still intercepts an enemy nuke whose blast misses team land after the game is won", async () => {
      const { game, enemy, sam } = await setupWonGame();

      launchNukeNearSam(enemy, game);
      executeTicks(game, 3);

      expect(sam.isInCooldown()).toBeTruthy();
      expect(enemy.units(UnitType.AtomBomb)).toHaveLength(0);
    });
  });
});
