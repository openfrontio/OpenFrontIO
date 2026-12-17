import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  Difficulty,
  GameType,
  PlayerInfo,
  PlayerType,
} from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { GameID } from "@openfront/engine-api/Schemas";
import { AllianceRequestExecution } from "@openfront/engine/execution/alliance/AllianceRequestExecution";
import { AttackExecution } from "@openfront/engine/execution/AttackExecution";
import { NationExecution } from "@openfront/engine/execution/NationExecution";
import { SpawnExecution } from "@openfront/engine/execution/SpawnExecution";
import { SpawnTimerExecution } from "@openfront/engine/execution/SpawnTimerExecution";
import { TribeExecution } from "@openfront/engine/execution/TribeExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { GameImpl } from "@openfront/engine/game/GameImpl";
import { setup } from "../../util/Setup";

const gameID: GameID = "game_id";
let game: Game;
let attacker: Player;
let defender: Player;
let defenderSpawn: TileRef;
let attackerSpawn: TileRef;

describe("GameImpl", () => {
  beforeEach(async () => {
    game = await setup("ocean_and_land", {
      infiniteGold: true,
      instantBuild: true,
      infiniteTroops: true,
    });
    const attackerInfo = new PlayerInfo(
      "attacker dude",
      PlayerType.Human,
      null,
      "attacker_id",
    );
    game.addPlayer(attackerInfo);
    const defenderInfo = new PlayerInfo(
      "defender dude",
      PlayerType.Human,
      null,
      "defender_id",
    );
    game.addPlayer(defenderInfo);

    defenderSpawn = game.ref(0, 15);
    attackerSpawn = game.ref(0, 14);

    game.addExecution(
      new SpawnExecution(
        gameID,
        game.player(attackerInfo.id).info(),
        attackerSpawn,
      ),
      new SpawnExecution(
        gameID,
        game.player(defenderInfo.id).info(),
        defenderSpawn,
      ),
    );

    attacker = game.player(attackerInfo.id);
    defender = game.player(defenderInfo.id);
  });

  test("Don't become traitor when betraying inactive player", async () => {
    vi.spyOn(attacker, "canSendAllianceRequest").mockReturnValue(true);
    vi.spyOn(defender, "canSendAllianceRequest").mockReturnValue(true);
    game.addExecution(new AllianceRequestExecution(attacker, defender.id()));
    game.executeNextTick();

    game.addExecution(new AllianceRequestExecution(defender, attacker.id()));
    game.executeNextTick();

    expect(attacker.allianceWith(defender)).toBeTruthy();
    expect(defender.allianceWith(attacker)).toBeTruthy();

    //Defender is marked disconnected
    defender.markDisconnected(true);

    game.executeNextTick();
    game.executeNextTick();

    // STEP 1: First betray (manually break alliance)
    const alliance = attacker.allianceWith(defender);
    expect(alliance).toBeTruthy();
    attacker.breakAlliance(alliance!);

    // STEP 2: Then attack after betrayal
    game.addExecution(new AttackExecution(100, attacker, defender.id()));

    do {
      game.executeNextTick();
    } while (attacker.outgoingAttacks().length > 0);

    expect(attacker.isTraitor()).toBe(false);
    expect(attacker.allianceWith(defender)).toBeFalsy();
  });

  test("Do become traitor when betraying active player", async () => {
    vi.spyOn(attacker, "canSendAllianceRequest").mockReturnValue(true);
    vi.spyOn(defender, "canSendAllianceRequest").mockReturnValue(true);
    game.addExecution(new AllianceRequestExecution(attacker, defender.id()));
    game.executeNextTick();

    game.addExecution(new AllianceRequestExecution(defender, attacker.id()));
    game.executeNextTick();

    expect(attacker.allianceWith(defender)).toBeTruthy();
    expect(defender.allianceWith(attacker)).toBeTruthy();

    //Defender is NOT marked disconnected

    game.executeNextTick();
    game.executeNextTick();

    // First betray (manually break alliance)
    const alliance = attacker.allianceWith(defender);
    expect(alliance).toBeTruthy();
    attacker.breakAlliance(alliance!);

    game.executeNextTick();

    game.addExecution(new AttackExecution(100, attacker, defender.id()));

    do {
      game.executeNextTick();
    } while (attacker.outgoingAttacks().length > 0);

    expect(attacker.isTraitor()).toBe(true);
    expect(attacker.allianceWith(defender)).toBeFalsy();
  });

  test("Singleplayer late human spawn gets spawn immunity", async () => {
    const singleplayerGame = await setup(
      "plains",
      {
        gameType: GameType.Singleplayer,
      },
      [],
      undefined,
      undefined,
      false,
    );
    (singleplayerGame.config() as any).setSpawnImmunityDuration(100);

    const pastSpawnCountdown =
      singleplayerGame.config().numSpawnPhaseTurns() + 20;
    for (let i = 0; i < pastSpawnCountdown; i++) {
      singleplayerGame.executeNextTick();
    }

    const lateHumanInfo = new PlayerInfo(
      "late human",
      PlayerType.Human,
      "late_client_id",
      "late_player_id",
    );

    singleplayerGame.addExecution(
      new SpawnExecution(gameID, lateHumanInfo, singleplayerGame.ref(5, 5)),
    );

    // First tick initializes the execution, second tick applies the spawn.
    singleplayerGame.executeNextTick();
    const spawnUpdates = singleplayerGame.executeNextTick();

    expect(singleplayerGame.player(lateHumanInfo.id).hasSpawned()).toBe(true);
    expect(spawnUpdates[GameUpdateType.SpawnPhaseEnd]).toHaveLength(1);
    expect(singleplayerGame.isSpawnImmunityActive()).toBe(true);
  });

  test("convertHumanToNation converts human player to nation bot and adds NationExecution", () => {
    expect(defender.type()).toBe(PlayerType.Human);
    const nationExec = game.convertHumanToNation(defender, gameID);

    expect(nationExec).toBeInstanceOf(NationExecution);
    expect(defender.type()).toBe(PlayerType.Nation);
    expect(defender.clientID()).toBeNull();
    expect(defender.isLobbyCreator()).toBe(false);

    // Verify executions list includes the new NationExecution
    expect(game.executions()).toContain(nationExec);

    // Verify registry updates
    const nationEntry = game
      .nations()
      .find((n) => n.playerInfo.id === defender.id());
    expect(nationEntry).toBeDefined();
    expect(nationEntry?.playerInfo.playerType).toBe(PlayerType.Nation);

    // Verify player info lookup reflects the bot
    const info = (game as GameImpl).findPlayerInfo(defender.id());
    expect(info?.playerType).toBe(PlayerType.Nation);
  });

  test("takeoverPlayer converts bot to human, assigns clientID, updates registries and removes bot executions", () => {
    // Convert defender to nation first
    const nationExec = game.convertHumanToNation(defender, gameID);
    expect(game.executions()).toContain(nationExec);
    expect(defender.type()).toBe(PlayerType.Nation);

    // Also add a TribeExecution to verify tribe executions are removed as well
    const tribeExec = new TribeExecution(defender);
    game.addExecution(tribeExec);
    expect(game.executions()).toContain(tribeExec);

    // Now takeover defender with a new client ID
    game.takeoverPlayer(defender, "new_client_123");

    expect(defender.type()).toBe(PlayerType.Human);
    expect(defender.clientID()).toBe("new_client_123");
    expect(defender.info().clientID).toBe("new_client_123");
    expect(defender.info().playerType).toBe(PlayerType.Human);
    // Without an identity, the player keeps its name.
    expect(defender.name()).toBe("defender dude");

    // Verify AI executions were removed
    expect(game.executions()).not.toContain(nationExec);
    expect(game.executions()).not.toContain(tribeExec);

    // Verify nations registry no longer includes the taken-over player
    expect(
      game.nations().find((n) => n.playerInfo.id === defender.id()),
    ).toBeUndefined();

    // Verify player info lookup reflects human
    const info = (game as GameImpl).findPlayerInfo(defender.id());
    expect(info?.playerType).toBe(PlayerType.Human);
    expect(info?.clientID).toBe("new_client_123");
  });

  test("takeoverPlayer with an identity shows the human's name and keeps the nation's id and flag", () => {
    defender.setPlayerInfo(
      new PlayerInfo(
        "France",
        PlayerType.Nation,
        null,
        defender.id(),
        false,
        null,
        [],
        null,
        "fr",
      ),
    );
    // The clients have seen the nation's name.
    game.executeNextTick();

    game.takeoverPlayer(defender, "new_client_123", {
      name: "Alice",
      clanTag: "ABC",
      isLobbyCreator: true,
      friends: ["friend01"],
    });

    expect(defender.type()).toBe(PlayerType.Human);
    expect(defender.name()).toBe("Alice");
    expect(defender.clanTag()).toBe("ABC");
    expect(defender.displayName()).toBe("[ABC] Alice");
    expect(defender.isLobbyCreator()).toBe(true);
    expect(defender.info().friends).toEqual(["friend01"]);
    expect(defender.id()).toBe("defender_id");
    expect(defender.info().nationFlag).toBe("fr");
    expect((game as GameImpl).findPlayerInfo(defender.id())?.name).toBe(
      "Alice",
    );

    // The next tick's update carries the new name to the clients.
    const update = game
      .executeNextTick()
      [GameUpdateType.Player].find((u) => u.id === defender.id());
    expect(update?.name).toBe("Alice");
    expect(update?.displayName).toBe("[ABC] Alice");
    expect(update?.clanTag).toBe("ABC");
  });

  test("takeoverPlayer rebinds existing human player to new client ID and migrates stats", () => {
    attacker.setPlayerInfo(
      new PlayerInfo(
        attacker.name(),
        PlayerType.Human,
        "old_client_id",
        attacker.id(),
      ),
    );
    expect(attacker.type()).toBe(PlayerType.Human);
    const oldClientID = attacker.clientID()!;
    game.stats().attack(attacker, defender, 100);

    const oldStats = game.stats().getPlayerStats(attacker);
    expect(oldStats).toBeDefined();
    expect(game.stats().stats()[oldClientID]).toBeDefined();

    game.takeoverPlayer(attacker.id(), "attacker_new_client");

    expect(attacker.clientID()).toBe("attacker_new_client");
    expect(attacker.info().clientID).toBe("attacker_new_client");
    expect(attacker.type()).toBe(PlayerType.Human);

    // Verify stats migrated to the new client ID and remain available
    expect(game.stats().stats()[oldClientID]).toBeUndefined();
    expect(game.stats().stats()["attacker_new_client"]).toBe(oldStats);
    expect(game.stats().getPlayerStats(attacker)).toBe(oldStats);
  });

  test("convertHumanToNation clears disconnected status on a previously disconnected player", () => {
    defender.markDisconnected(true);
    expect(defender.isDisconnected()).toBe(true);

    game.convertHumanToNation(defender, gameID);

    expect(defender.type()).toBe(PlayerType.Nation);
    expect(defender.isDisconnected()).toBe(false);
  });

  test("takeoverPlayer clears disconnected status on a previously disconnected player", () => {
    attacker.markDisconnected(true);
    expect(attacker.isDisconnected()).toBe(true);

    game.takeoverPlayer(attacker.id(), "attacker_new_client");

    expect(attacker.clientID()).toBe("attacker_new_client");
    expect(attacker.isDisconnected()).toBe(false);
  });

  test("clearOtherHumans removes all humans except the designated player", () => {
    attacker.setPlayerInfo(
      new PlayerInfo("Attacker", PlayerType.Human, "clientA", "attacker_id"),
    );
    defender.setPlayerInfo(
      new PlayerInfo("Defender", PlayerType.Human, "clientB", "defender_id"),
    );
    (game as any)._humans = [attacker.info(), defender.info()];

    game.clearOtherHumans(attacker);

    expect((game as any)._humans).toEqual([attacker.info()]);
  });

  test("applySingleplayerConfig updates gameType, difficulty, and refreshes active initialized NationExecution instances", () => {
    const nationExec = game.convertHumanToNation(
      defender,
      gameID,
    ) as NationExecution;
    nationExec.init(game);
    expect(nationExec.isInitialized()).toBe(true);

    const initialRate = nationExec.currentAttackRate();

    game.applySingleplayerConfig(Difficulty.Impossible);

    expect(game.config().gameConfig().gameType).toBe(GameType.Singleplayer);
    expect(game.config().gameConfig().difficulty).toBe(Difficulty.Impossible);
    expect(nationExec.currentAttackRate()).not.toBe(initialRate);

    game.applySingleplayerConfig();
    expect(game.config().gameConfig().gameType).toBe(GameType.Singleplayer);
    expect(game.config().gameConfig().difficulty).toBe(Difficulty.Impossible);
  });

  test("applySingleplayerConfig removes SpawnTimerExecution", () => {
    const timer = new SpawnTimerExecution();
    game.addExecution(timer);
    expect(game.executions().includes(timer)).toBe(true);

    game.applySingleplayerConfig();

    expect(game.executions().includes(timer)).toBe(false);
  });
});
