// The winner-replay subprocess (see WinnerReplay.ts): receives one game's
// start info and turns, replays them, sends back the result and exits.
import { GameMapType } from "@openfront/engine-api/game/GameTypes";
import { MapManifest } from "@openfront/engine-api/game/MapFiles";
import { OmapLevels } from "@openfront/engine-lib/mapgen/MapCodec";
import { replayWinner } from "@openfront/engine/WinnerReplay";
import {
  GameMapLoader,
  loadMapFiles,
  MapData,
} from "@openfront/shared/GameMapLoader";
import { decodeOmap } from "@openfront/shared/OmapFile";
import fs from "fs";
import { readMapFile } from "./MapFiles";
import type { ReplayRequest, ReplayResponse } from "./WinnerReplay";

class ServerGameMapLoader implements GameMapLoader {
  getMapData(map: GameMapType): MapData {
    let levels: Promise<OmapLevels> | undefined;
    const level = (name: keyof OmapLevels) => async () => {
      levels ??= readMapFile(map, "map.omap").then(decodeOmap);
      return (await levels)[name];
    };
    return {
      mapBin: level("map"),
      map4xBin: level("map4x"),
      map16xBin: level("map16x"),
      manifest: async () =>
        JSON.parse(
          (await readMapFile(map, "manifest.json")).toString("utf8"),
        ) as MapManifest,
      webpPath: "",
      layerImage: async () => {
        throw new Error("the server never renders map layers");
      },
    };
  }
}

// The simulation logs as it goes (wins, cancelled matches, per-tick debug);
// none of it belongs in the server's logs. Warnings and errors still go out.
console.log = console.info = console.debug = () => {};

// First in line for the OOM killer. Nice only yields CPU; under memory
// pressure the kernel would otherwise pick by size, and could take a game
// worker (and every live game on it) over this. A killed replay falls back
// to the vote's result. Raising our own score needs no privileges; /proc is
// Linux-only, so elsewhere (local dev on a Mac) this is skipped.
try {
  fs.writeFileSync("/proc/self/oom_score_adj", "1000");
} catch {
  // not Linux
}

// The engine reads nothing itself: the map files are read here and passed in.
async function replay(req: ReplayRequest) {
  const { gameMap, gameMapSize } = req.gameStart.config;
  const map = await loadMapFiles(
    new ServerGameMapLoader(),
    gameMap,
    gameMapSize,
  );
  return replayWinner(req.gameStart, req.turns, map);
}

process.once("message", (req: ReplayRequest) => {
  void replay(req)
    .then(
      (result): ReplayResponse => ({ ok: true, result }),
      (error: unknown): ReplayResponse => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }),
    )
    .then((res) => process.send!(res, () => process.exit(0)));
});
