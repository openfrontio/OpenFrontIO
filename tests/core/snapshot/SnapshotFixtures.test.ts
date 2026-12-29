import { PlayerType } from "@openfront/engine-api/game/GameTypes";
import { NationExecution } from "@openfront/engine/execution/NationExecution";
import { SpawnExecution } from "@openfront/engine/execution/SpawnExecution";
import {
  readSnapshotHeader,
  SNAPSHOT_FORMAT_VERSION,
} from "@openfront/engine/snapshot/GameSnapshot";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { gunzipSync, gzipSync } from "zlib";
import {
  createScriptedRunner,
  restoreScriptedRunner,
  SCRIPTED_HUMANS,
  scriptedGameStart,
  stepScripted,
} from "../../util/ScriptedGame";

/**
 * Snapshots written by earlier builds, which every later build must keep
 * loading (through record migrations when layouts change). Never edit or
 * delete a fixture; add a new one when the format changes meaningfully:
 *
 *   UPDATE_SNAPSHOT_FIXTURES=1 pnpm vitest tests/core/snapshot/SnapshotFixtures.test.ts --run
 *
 * writes `format-<N>.snapshot.gz` for the current root format if missing.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(__dirname, "../../testdata/snapshots");
const MAP = "world";
const FIXTURE_TICK = 600;
const start = scriptedGameStart();

function fixtures(): string[] {
  return fs
    .readdirSync(DIR)
    .filter((f) => f.endsWith(".snapshot.gz"))
    .sort();
}

describe("snapshot fixtures from earlier builds", { timeout: 120_000 }, () => {
  test.runIf(process.env.UPDATE_SNAPSHOT_FIXTURES)(
    "write the fixture for the current format",
    async () => {
      const file = path.join(
        DIR,
        `format-${SNAPSHOT_FORMAT_VERSION}.snapshot.gz`,
      );
      if (fs.existsSync(file)) return;
      const runner = await createScriptedRunner(MAP, start);
      while (runner.game.ticks() < FIXTURE_TICK) stepScripted(runner);
      fs.writeFileSync(file, gzipSync(runner.snapshot()));
    },
  );

  test("there is at least one fixture", () => {
    expect(fixtures().length).toBeGreaterThan(0);
  });

  test.each(fixtures())("%s restores and keeps playing", async (name) => {
    const bytes = new Uint8Array(
      gunzipSync(fs.readFileSync(path.join(DIR, name))),
    );
    const header = readSnapshotHeader(bytes);
    const runner = await restoreScriptedRunner(MAP, start, bytes);
    expect(runner.game.ticks()).toBe(header.tick);
    expect(runner.game.players().length).toBeGreaterThan(0);
    for (let i = 0; i < 100; i++) stepScripted(runner);
    // A snapshot written by this build from the migrated game loads too.
    const again = await restoreScriptedRunner(MAP, start, runner.snapshot());
    expect(again.game.ticks()).toBe(header.tick + 100);
  });

  // A scenario host checks a bundle's nations against these before play.
  test.each(fixtures())(
    "%s lists its players in the header as they restore",
    async (name) => {
      const bytes = new Uint8Array(
        gunzipSync(fs.readFileSync(path.join(DIR, name))),
      );
      const header = readSnapshotHeader(bytes);
      const runner = await restoreScriptedRunner(MAP, start, bytes);
      expect(header.players).toEqual(
        runner.game.allPlayers().map((p) => ({
          id: p.id(),
          name: p.name(),
          clanTag: p.clanTag(),
          type: p.type(),
        })),
      );
      expect(new Set(header.players.map((p) => p.type)).size).toBeGreaterThan(
        1,
      );
      expect(header.nations).toEqual(
        runner.game.nations().map(({ playerInfo: p }) => ({
          id: p.id,
          name: p.name,
          clanTag: p.clanTag,
          type: p.playerType,
        })),
      );
      expect(header.nations.length).toBeGreaterThan(0);
      expect(header.humanIDs).toEqual(
        runner.game
          .allPlayers()
          .filter((p) => p.type() === PlayerType.Human)
          .map((p) => p.id()),
      );
      expect(header.humanIDs).toHaveLength(SCRIPTED_HUMANS.length);
      // The restored game's Nation and Spawn executions, whose players are
      // the ones it can add.
      const adders = runner.game.executions().flatMap((e) => {
        if (e instanceof NationExecution) return [e.playerID()];
        if (e instanceof SpawnExecution) return [e["playerInfo"].id];
        return [];
      });
      expect(header.executionPlayerIDs).toEqual(adders);
      expect(adders.length).toBeGreaterThan(0);
    },
  );

  // How the client resumes a saved game: a fresh game id, and one player
  // carrying the clientID the header names. The game's players, names
  // included, still come from the snapshot.
  test.each(fixtures())(
    "%s resumes as a new game for its human",
    async (name) => {
      const bytes = new Uint8Array(
        gunzipSync(fs.readFileSync(path.join(DIR, name))),
      );
      const header = readSnapshotHeader(bytes);
      const [human] = header.humans;
      const runner = await restoreScriptedRunner(
        MAP,
        {
          gameID: "RESUMED01",
          lobbyCreatedAt: 0,
          config: header.gameConfig,
          players: [
            { clientID: human.clientID, username: "loader", clanTag: null },
          ],
        },
        bytes,
      );
      expect(runner.game.playerByClientID(human.clientID)?.name()).toBe(
        human.name,
      );
      for (let i = 0; i < 100; i++) stepScripted(runner);
      expect(runner.game.ticks()).toBe(header.tick + 100);
    },
  );

  // A host resuming a save starts its player under the stored clientID, so
  // the header has to name the humans, and only them (not nations or bots).
  test.each(fixtures())("%s names its humans in the header", (name) => {
    const bytes = new Uint8Array(
      gunzipSync(fs.readFileSync(path.join(DIR, name))),
    );
    expect(readSnapshotHeader(bytes).humans).toEqual(
      SCRIPTED_HUMANS.map((clientID, i) => ({
        clientID,
        name: `scripted${i}`,
      })),
    );
  });
});
