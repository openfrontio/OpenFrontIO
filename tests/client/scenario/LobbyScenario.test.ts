import { PlayerType } from "@openfront/engine-api/game/GameTypes";
import type { GameConfig } from "@openfront/engine-api/Schemas";
import type { WireGameStartInfo } from "@openfront/shared/WireSchemas";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ downloadScenarioBundle: vi.fn() }));
vi.mock(
  "../../../src/client/scenario/ScenariosApi",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    downloadScenarioBundle: api.downloadScenarioBundle,
  }),
);

const bundles = vi.hoisted(() => ({
  loadScenarioBundle: vi.fn(),
  loadMapBundle: vi.fn(),
}));
vi.mock(
  "../../../src/client/scenario/ScenarioBundle",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    loadScenarioBundle: bundles.loadScenarioBundle,
    loadMapBundle: bundles.loadMapBundle,
  }),
);

const worker = vi.hoisted(() => ({
  readSnapshotHeader: vi.fn(),
  UnreadableSnapshotError: class extends Error {},
}));
vi.mock("../../../src/client/WorkerClient", () => worker);

import {
  LobbyScenarioError,
  loadLobbyMap,
  loadLobbyScenario,
  lobbyScenarioErrorKey,
  rememberLobbyMap,
  rememberLobbyScenario,
  scenarioStartInfo,
} from "../../../src/client/scenario/LobbyScenario";
import { ScenarioBundleError } from "../../../src/client/scenario/ScenarioBundle";

const GZIPPED = new Uint8Array([1, 2, 3]);
const SNAPSHOT = new Uint8Array([4, 5, 6]);
const MAP_BUNDLE = { files: { manifest: { nations: [] } } } as never;
const CONFIG = { gameType: "Singleplayer", bots: 7 } as unknown as GameConfig;
const HEADER = { nations: [{ id: "WESTNAT1", name: "West" }] };
const PLAYERS = [
  { id: "WESTNAT1", name: "West", clanTag: null, type: PlayerType.Nation },
];

/** What the worker reads from a snapshot whose names match HEADER's. */
function snapshotHeader(changes: object = {}) {
  return {
    gameConfig: CONFIG,
    players: PLAYERS,
    nations: PLAYERS,
    humanIDs: [],
    executionPlayerIDs: ["WESTNAT1"],
    ...changes,
  };
}

// The module keeps the last scenario asked for, so each test uses its own.
let n = 0;
function ref(hash = "a".repeat(64)) {
  n++;
  return { id: `scenario${String(n).padStart(14, "0")}`, version: 1, hash };
}

beforeEach(() => {
  api.downloadScenarioBundle.mockReset().mockResolvedValue(GZIPPED);
  bundles.loadScenarioBundle
    .mockReset()
    .mockImplementation(async () => ({ header: HEADER, snapshot: SNAPSHOT }));
  worker.readSnapshotHeader.mockReset().mockResolvedValue(snapshotHeader());
  bundles.loadMapBundle.mockReset().mockResolvedValue(MAP_BUNDLE);
});

async function problem(load: Promise<unknown>) {
  const e = await load.then(
    () => null,
    (e: unknown) => e,
  );
  expect(e).toBeInstanceOf(LobbyScenarioError);
  return (e as LobbyScenarioError).problem;
}

describe("loadLobbyScenario", () => {
  it("downloads, checks against the lobby's hash and reads the snapshot's config", async () => {
    const scenario = ref("b".repeat(64));
    const loaded = await loadLobbyScenario(scenario);
    expect(api.downloadScenarioBundle).toHaveBeenCalledWith(scenario.id, 1);
    expect(bundles.loadScenarioBundle).toHaveBeenCalledWith(
      GZIPPED,
      "b".repeat(64),
    );
    expect(worker.readSnapshotHeader).toHaveBeenCalledWith(SNAPSHOT);
    expect(loaded.bundle.snapshot).toBe(SNAPSHOT);
    expect(loaded.gameConfig).toBe(CONFIG);
  });

  it("downloads a scenario once however often the lobby names it", async () => {
    const scenario = ref();
    const first = loadLobbyScenario(scenario);
    expect(loadLobbyScenario({ ...scenario })).toBe(first);
    await first;
    expect(loadLobbyScenario(scenario, true)).toBe(first);
    expect(api.downloadScenarioBundle).toHaveBeenCalledTimes(1);
  });

  it("downloads again when the lobby's scenario changes", async () => {
    const scenario = ref();
    await loadLobbyScenario(scenario);
    await loadLobbyScenario({ ...scenario, version: 2 });
    await loadLobbyScenario({ ...scenario, version: 2, hash: "c".repeat(64) });
    // Back to the first: only the current scenario is kept.
    await loadLobbyScenario(scenario);
    expect(api.downloadScenarioBundle).toHaveBeenCalledTimes(4);
  });

  it("rejects a bundle that isn't the one the lobby's hash names", async () => {
    bundles.loadScenarioBundle.mockRejectedValue(
      new ScenarioBundleError("hash", "hash mismatch"),
    );
    expect(await problem(loadLobbyScenario(ref()))).toBe("hash");
  });

  it("reports a failed download", async () => {
    api.downloadScenarioBundle.mockResolvedValue("not_found");
    expect(await problem(loadLobbyScenario(ref()))).toBe("not_found");
  });

  it("reports a snapshot this build can't read as incompatible", async () => {
    worker.readSnapshotHeader.mockRejectedValue(
      new worker.UnreadableSnapshotError("newer"),
    );
    expect(await problem(loadLobbyScenario(ref()))).toBe("format");
  });

  it("refuses a snapshot whose players aren't the header's nations", async () => {
    worker.readSnapshotHeader.mockResolvedValue(
      snapshotHeader({ players: [{ ...PLAYERS[0], name: "Renamed" }] }),
    );
    expect(await problem(loadLobbyScenario(ref()))).toBe("malformed");
  });

  it("refuses a snapshot nation with a clan tag, which the header can't screen", async () => {
    worker.readSnapshotHeader.mockResolvedValue(
      snapshotHeader({ players: [{ ...PLAYERS[0], clanTag: "TAG" }] }),
    );
    expect(await problem(loadLobbyScenario(ref()))).toBe("malformed");
  });

  it.each([
    ["an extra nation", { nations: [...PLAYERS, { ...PLAYERS[0], id: "X" }] }],
    ["a renamed nation", { nations: [{ ...PLAYERS[0], name: "Renamed" }] }],
    ["a human", { humanIDs: ["HUMAN001"] }],
    ["an execution adding a player", { executionPlayerIDs: ["OTHERNAT"] }],
  ])("refuses a snapshot with %s", async (_, changes) => {
    worker.readSnapshotHeader.mockResolvedValue(snapshotHeader(changes));
    expect(await problem(loadLobbyScenario(ref()))).toBe("malformed");
  });

  it("keeps a failure until asked to retry", async () => {
    api.downloadScenarioBundle.mockResolvedValueOnce("request_failed");
    const scenario = ref();
    expect(await problem(loadLobbyScenario(scenario))).toBe("request_failed");
    expect(await problem(loadLobbyScenario(scenario))).toBe("request_failed");
    expect(api.downloadScenarioBundle).toHaveBeenCalledTimes(1);

    const loaded = await loadLobbyScenario(scenario, true);
    expect(loaded.gameConfig).toBe(CONFIG);
    expect(api.downloadScenarioBundle).toHaveBeenCalledTimes(2);
  });

  it("keeps the bundle the host picked, so lobby info doesn't download it again", async () => {
    const scenario = ref();
    const bundle = { header: HEADER, snapshot: SNAPSHOT } as never;
    rememberLobbyScenario(scenario, bundle);

    const loaded = await loadLobbyScenario(scenario);
    expect(api.downloadScenarioBundle).not.toHaveBeenCalled();
    expect(loaded.bundle).toBe(bundle);
    expect(loaded.gameConfig).toBe(CONFIG);
  });
});

describe("loadLobbyMap", () => {
  it("downloads once and checks against the lobby's hash", async () => {
    const map = ref("d".repeat(64));
    const first = loadLobbyMap(map);
    expect(loadLobbyMap({ ...map })).toBe(first);
    expect(await first).toBe(MAP_BUNDLE);
    expect(api.downloadScenarioBundle).toHaveBeenCalledTimes(1);
    expect(api.downloadScenarioBundle).toHaveBeenCalledWith(map.id, 1);
    expect(bundles.loadMapBundle).toHaveBeenCalledWith(GZIPPED, "d".repeat(64));
  });

  it("is kept apart from the lobby's scenario", async () => {
    const scenario = ref();
    await loadLobbyScenario(scenario);
    await loadLobbyMap(ref());
    // The map didn't take the scenario's place.
    await loadLobbyScenario(scenario);
    expect(api.downloadScenarioBundle).toHaveBeenCalledTimes(2);
  });

  it("names why the map can't be played, and keeps a failure until asked to retry", async () => {
    bundles.loadMapBundle.mockRejectedValueOnce(
      new ScenarioBundleError("hash", "hash mismatch"),
    );
    const map = ref();
    expect(await problem(loadLobbyMap(map))).toBe("hash");
    expect(await problem(loadLobbyMap(map))).toBe("hash");
    expect(await loadLobbyMap(map, true)).toBe(MAP_BUNDLE);
    expect(api.downloadScenarioBundle).toHaveBeenCalledTimes(2);

    api.downloadScenarioBundle.mockResolvedValueOnce("not_found");
    expect(await problem(loadLobbyMap(ref()))).toBe("not_found");
  });

  it("keeps the bundle the host picked", async () => {
    const map = ref();
    rememberLobbyMap(map, MAP_BUNDLE);
    expect(await loadLobbyMap(map)).toBe(MAP_BUNDLE);
    expect(api.downloadScenarioBundle).not.toHaveBeenCalled();
  });
});

describe("lobbyScenarioErrorKey", () => {
  it("names the problem, or a failed start for anything else", () => {
    expect(lobbyScenarioErrorKey(new LobbyScenarioError("hash", "x"))).toBe(
      "scenario_picker.error.hash",
    );
    expect(lobbyScenarioErrorKey(new Error("x"))).toBe(
      "scenario_picker.error.start_failed",
    );
  });
});

describe("scenarioStartInfo", () => {
  it("plays the snapshot's config in the lobby's game type", () => {
    const start = {
      gameID: "g",
      lobbyCreatedAt: 0,
      config: { gameType: "Private", bots: 400 },
      players: [],
    } as unknown as WireGameStartInfo;
    const info = scenarioStartInfo(start, CONFIG);
    expect(info.config).toEqual({ gameType: "Private", bots: 7 });
    expect(info.gameID).toBe("g");
  });
});
