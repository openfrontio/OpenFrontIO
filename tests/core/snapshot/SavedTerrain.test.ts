/**
 * Games saved before maps were smooth (mapgen/MapCodec) restore onto the
 * lossless map they were saved on; later ones onto the smooth map.
 */
import { GameMapSize, GameMapType } from "@openfront/engine-api/game/GameTypes";
import {
  createGameRunner,
  createGameRunnerFromSnapshot,
} from "@openfront/engine/GameRunner";
import { readSnapshotHeader } from "@openfront/engine/snapshot/GameSnapshot";
import { loadMapFiles } from "@openfront/shared/GameMapLoader";
import path from "path";
import { fileURLToPath } from "url";
import { NodeGameMapLoader } from "../../perf/fullgame/NodeGameMapLoader";
import { scriptedGameStart, stepScripted } from "../../util/ScriptedGame";

const loader = new NodeGameMapLoader(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../resources/maps",
  ),
);
const gameMap = GameMapType.Pangaea;

describe.each([GameMapSize.Normal, GameMapSize.Compact])(
  "a saved game, map size %s",
  (gameMapSize) => {
    const start = scriptedGameStart({ gameMap, gameMapSize });

    async function save(lossless: boolean): Promise<Uint8Array> {
      const files = await loadMapFiles(
        { getMapData: (map) => loader.getMapData(map as never, lossless) },
        gameMap,
        gameMapSize,
      );
      const runner = await createGameRunner(start, undefined, files, () => {});
      for (let i = 0; i < 20; i++) stepScripted(runner);
      return runner.snapshot();
    }

    test.each([true, false])(
      "restores onto the terrain it was saved on, lossless: %s",
      async (lossless) => {
        const snapshot = await save(lossless);
        const { terrainHash } = readSnapshotHeader(snapshot);
        const files = await loadMapFiles(
          loader,
          gameMap,
          gameMapSize,
          terrainHash,
        );
        const restored = await createGameRunnerFromSnapshot(
          start,
          snapshot,
          undefined,
          files,
          () => {},
        );
        for (let i = 0; i < 20; i++) stepScripted(restored);
        // Saving it again keeps the terrain it is on.
        expect(readSnapshotHeader(restored.snapshot()).terrainHash).toBe(
          terrainHash,
        );
      },
    );

    test("doesn't restore an old save onto the smooth map", async () => {
      const snapshot = await save(true);
      await expect(
        createGameRunnerFromSnapshot(
          start,
          snapshot,
          undefined,
          await loadMapFiles(loader, gameMap, gameMapSize),
          () => {},
        ),
      ).rejects.toThrow(/map file differs/);
    });
  },
);
