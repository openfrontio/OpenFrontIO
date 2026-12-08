import {
  GameMapSize,
  GameMapType,
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { EngineConfig } from "@openfront/engine/configuration/EngineConfig";
import { WinCheckExecution } from "@openfront/engine/execution/WinCheckExecution";
import { createGameRunnerFromSnapshot } from "@openfront/engine/GameRunner";
import { WaterPathFinder } from "@openfront/engine/pathfinding/PathFinder";
import {
  collectSnapshotTransferables,
  snapshotGame,
  snapshotGameData,
} from "@openfront/engine/snapshot/GameSnapshot";
import { encodeSnapshotValue } from "@openfront/engine/snapshot/SnapshotCodec";
import { loadMapFiles } from "@openfront/shared/GameMapLoader";
import { describe, expect, test } from "vitest";
import { scriptedGameStart, TestDataMapLoader } from "../../util/ScriptedGame";
import { setup } from "../../util/Setup";
import { diffSnapshots, roundTrip } from "../../util/Snapshot";

const MAP = "plains";

describe("live snapshot determinism & transfer safety", () => {
  test("snapshotGameData + encodeSnapshotValue is byte-identical to snapshotGame and owns its buffers", async () => {
    const game = await setup(MAP, { infiniteGold: true, instantBuild: true });
    const a = game.addPlayer(
      new PlayerInfo("alice", PlayerType.Human, "client_a", "alice"),
    );
    for (let x = 5; x < 15; x++) {
      for (let y = 5; y < 15; y++) a.conquer(game.ref(x, y));
    }
    a.setSpawnTile(game.ref(10, 10));
    a.buildUnit(UnitType.City, game.ref(8, 8), {});
    game.setFallout(game.ref(40, 40), true);
    game.addExecution(new WinCheckExecution());
    for (let i = 0; i < 5; i++) game.executeNextTick();

    const directBytes = snapshotGame(game, {
      gameID: "live_1",
      gitCommit: "abc1234",
    });
    const data = snapshotGameData(game, {
      gameID: "live_1",
      gitCommit: "abc1234",
    });
    const transfers = collectSnapshotTransferables(data);
    expect(transfers.length).toBeGreaterThan(0);

    const encodedBytes = encodeSnapshotValue(data);
    expect(encodedBytes).toEqual(directBytes);

    // Zeroing transferred buffers must not mutate the live simulation's state.
    for (const buf of transfers) {
      new Uint8Array(buf).fill(0);
    }
    const afterMutationBytes = snapshotGame(game, {
      gameID: "live_1",
      gitCommit: "abc1234",
    });
    expect(afterMutationBytes).toEqual(directBytes);
  });

  test("isSafeToSnapshot defers during water-nuke rebuild and ship stagger windows", async () => {
    const game = await setup(
      MAP,
      {
        infiniteGold: true,
        instantBuild: true,
        waterNukes: true,
      },
      [],
      undefined,
      EngineConfig,
    );
    game.addPlayer(
      new PlayerInfo("alice", PlayerType.Human, "client_a", "alice"),
    );
    game.addExecution(new WinCheckExecution());

    // Initially safe before any water conversion.
    expect(game.isSafeToSnapshot()).toBe(true);

    // Queue a 4x4 block of land-to-water conversions (water nuke) so the
    // minimap water graph also becomes dirty and schedules a throttled rebuild.
    for (let dx = 0; dx < 4; dx++) {
      for (let dy = 0; dy < 4; dy++) {
        const landTile = game.ref(50 + dx, 50 + dy);
        expect(game.isLand(landTile)).toBe(true);
        game.queueWaterConversion(landTile);
      }
    }
    expect(game.isSafeToSnapshot()).toBe(false);

    // Tick once to flush conversion: water graph is now dirty until throttled rebuild.
    game.executeNextTick();
    expect(game.isSafeToSnapshot()).toBe(false);

    // Advance until the throttled water graph rebuild fires (~20 ticks).
    let rebuildTick = -1;
    for (let i = 0; i < 30; i++) {
      game.executeNextTick();
      if (game.waterGraphVersion() > 0) {
        rebuildTick = game.ticks();
        break;
      }
    }
    expect(rebuildTick).toBeGreaterThan(0);

    // With no ships holding a stale WaterPathFinder, safe immediately after rebuild.
    expect(game.isSafeToSnapshot()).toBe(true);

    // Add a staggered ship execution and a zero-stagger warship pathfinder at
    // the current version, then trigger another water rebuild.
    const shipPf = new WaterPathFinder(game, 5);
    const warshipPf = new WaterPathFinder(game, 0);
    let shipActive = true;
    game.addExecution({
      isActive: () => shipActive,
      activeDuringSpawnPhase: () => false,
      hasStaleWaterPathFinder: () => shipPf.isBehindWaterGraph(),
      init: () => {},
      tick: () => {},
      snapshot: () => {
        throw new Error("not used");
      },
    });
    // Advance once so the execution moves from unInitExecs to execs.
    game.executeNextTick();
    expect(game.isSafeToSnapshot()).toBe(true);

    // Queue a second water nuke and rebuild.
    for (let dx = 0; dx < 4; dx++) {
      for (let dy = 0; dy < 4; dy++) {
        game.queueWaterConversion(game.ref(60 + dx, 60 + dy));
      }
    }
    const prevVersion = game.waterGraphVersion();
    for (let i = 0; i < 30; i++) {
      game.executeNextTick();
      if (game.waterGraphVersion() > prevVersion) break;
    }
    expect(game.waterGraphVersion()).toBeGreaterThan(prevVersion);

    // Even well past 50 ticks, if the ship still hasn't swapped its WaterPathFinder,
    // isSafeToSnapshot() remains false.
    for (let i = 0; i < WaterPathFinder.STAGGER_SPREAD + 10; i++) {
      game.executeNextTick();
    }
    expect(game.isSafeToSnapshot()).toBe(false);

    // Step the ship's pathfinder through its 5-tick stagger countdown; once it
    // swaps onto the new water graph, isSafeToSnapshot() becomes true again.
    for (let i = 0; i < 6; i++) {
      shipPf.findPath(game.ref(50, 50), game.ref(60, 60));
    }
    expect(game.isSafeToSnapshot()).toBe(true);

    // A stationary warship (stagger === 0) created before the rebuild swaps
    // immediately on its next query identically on live and restored games,
    // so it never blocks snapshots even though its stored version is behind.
    expect(warshipPf.isBehindWaterGraph()).toBe(false);
    shipActive = false;
    game.executeNextTick();

    // Snapshot taken at this safe tick continues byte-identically with live game.
    const { restored } = await roundTrip(game, MAP);
    for (let i = 0; i < 20; i++) {
      game.executeNextTick();
      restored.executeNextTick();
    }
    expect(diffSnapshots(snapshotGame(game), snapshotGame(restored))).toEqual(
      [],
    );
  });

  test("createGameRunnerFromSnapshot skips scenario nation reassignment when applyScenarioAssignments is false", async () => {
    const game = await setup(MAP);
    const nation = game.addPlayer(
      new PlayerInfo("Nation One", PlayerType.Nation, null, "nation_1"),
    );
    nation.setPlayable(true);
    nation.conquer(game.ref(10, 10));
    game.executeNextTick();

    const snap = snapshotGame(game, {
      gameID: "scenario_live_1",
      gitCommit: "test-commit",
    });
    const files = await loadMapFiles(
      new TestDataMapLoader(MAP),
      GameMapType.Asia,
      GameMapSize.Normal,
    );
    const base = scriptedGameStart();
    const startInfo = {
      ...base,
      gameID: "scenario_live_1",
      config: {
        ...base.config,
        gameMap: GameMapType.Asia,
        gameMapSize: GameMapSize.Normal,
      },
      players: [
        {
          clientID: "reassigned_client",
          username: "Newcomer",
          clanTag: null,
        },
      ],
      scenario: {
        id: "scn1",
        version: 1,
        hash: "0".repeat(64),
        assignments: [{ clientID: "reassigned_client", nationID: "nation_1" }],
      },
    };

    const preserved = await createGameRunnerFromSnapshot(
      startInfo,
      snap,
      "reassigned_client",
      files,
      () => {},
      false,
    );
    const preservedNation = preserved.game.player("nation_1");
    expect(preservedNation.type()).toBe(PlayerType.Nation);
    expect(preservedNation.clientID()).toBeNull();

    const reassigned = await createGameRunnerFromSnapshot(
      startInfo,
      snap,
      "reassigned_client",
      files,
      () => {},
      true,
    );
    const reassignedNation = reassigned.game.player("nation_1");
    expect(reassignedNation.type()).toBe(PlayerType.Human);
    expect(reassignedNation.clientID()).toBe("reassigned_client");
  });
});
