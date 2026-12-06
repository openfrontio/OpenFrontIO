import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScenarioBundleHeader } from "../../../src/client/scenario/ScenarioBundle";

const api = vi.hoisted(() => ({
  getPublishedScenario: vi.fn(),
  downloadScenarioBundle: vi.fn(),
  listMyScenarios: vi.fn(),
}));
vi.mock(
  "../../../src/client/scenario/ScenariosApi",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getPublishedScenario: api.getPublishedScenario,
    downloadScenarioBundle: api.downloadScenarioBundle,
    listMyScenarios: api.listMyScenarios,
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

import { ScenarioBundleError } from "../../../src/client/scenario/ScenarioBundle";
import {
  downloadPlayableMap,
  downloadPlayableScenario,
  myPublishedMaps,
  playableNations,
  scenarioPickerAllowed,
  scenarioPlayErrorKey,
  type ScenarioPlayError,
  subscribedWorkshopScenarios,
} from "../../../src/client/scenario/ScenarioPicker";
import { MAX_BUNDLE_DOWNLOAD_BYTES } from "../../../src/client/scenario/ScenariosApi";

const ID = "abcdefghijklmnopqrstuv";
const GZIPPED = new Uint8Array([1, 2, 3]);

function userMe(flares?: string[], scenarioEditor?: boolean): UserMeResponse {
  return {
    user: {},
    player: { publicId: "p", flares, scenarioEditor },
  } as UserMeResponse;
}

function header(
  nations: ScenarioBundleHeader["nations"],
): ScenarioBundleHeader {
  return {
    format: 1,
    kinds: ["scenario"],
    scenario: { id: ID, version: 2 },
    engineCommit: "abc",
    nations,
    hash: "a".repeat(64),
  };
}

const FRANCE = { id: "fr", name: "France", flag: "fr", playable: true };
const SPAIN = { id: "es", name: "Spain", flag: null, playable: false };
const ITALY = { id: "it", name: "Italy", flag: "it", playable: true };

function version(v: number, hash: string, sizeBytes = 1000, kinds?: string[]) {
  return {
    version: v,
    hash,
    engineCommit: "abc",
    sizeBytes,
    createdAt: "",
    ...(kinds === undefined ? {} : { kinds }),
  };
}

describe("scenarioPickerAllowed", () => {
  it("offers scenarios only to accounts with the scenario editor entitlement", () => {
    expect(scenarioPickerAllowed(false)).toBe(false);
    expect(scenarioPickerAllowed(userMe(undefined, true))).toBe(true);
    expect(scenarioPickerAllowed(userMe(undefined, false))).toBe(false);
  });

  it("falls back to the flare on an API without the entitlement field", () => {
    expect(scenarioPickerAllowed(userMe())).toBe(false);
    expect(scenarioPickerAllowed(userMe(["other"]))).toBe(false);
    expect(scenarioPickerAllowed(userMe(["other", "scenario_editor"]))).toBe(
      true,
    );
  });
});

describe("playableNations", () => {
  it("keeps the playable nations, in the scenario's order", () => {
    expect(playableNations(header([FRANCE, SPAIN, ITALY]))).toEqual([
      FRANCE,
      ITALY,
    ]);
    expect(playableNations(header([SPAIN]))).toEqual([]);
  });
});

describe("scenarioPlayErrorKey", () => {
  it("names a message en.json has for every error", () => {
    const en = JSON.parse(
      readFileSync(`${__dirname}/../../../resources/lang/en.json`, "utf8"),
    );
    const errors: ScenarioPlayError[] = [
      "unauthorized",
      "entitlement",
      "limit",
      "conflict",
      "rejected",
      "not_found",
      "request_failed",
      "too_large",
      "format",
      "hash",
      "malformed",
      "no_playable",
    ];
    for (const error of errors) {
      const key = scenarioPlayErrorKey(error);
      const text = key.split(".").reduce((o, k) => o?.[k], en);
      expect(typeof text, `${error} -> ${key}`).toBe("string");
    }
    expect(scenarioPlayErrorKey("format")).toBe(
      "scenario_picker.error.incompatible",
    );
  });
});

describe("downloadPlayableScenario", () => {
  const bundle = { header: header([FRANCE, SPAIN, ITALY]) };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    api.getPublishedScenario.mockResolvedValue({
      id: ID,
      name: "Europe",
      description: "",
      createdAt: "",
      versions: [version(1, "1".repeat(64)), version(3, "3".repeat(64))],
    });
    api.downloadScenarioBundle.mockResolvedValue(GZIPPED);
    bundles.loadScenarioBundle.mockResolvedValue(bundle);
  });

  it("downloads the latest version and checks it against its hash", async () => {
    const result = await downloadPlayableScenario(ID);
    expect(api.getPublishedScenario).toHaveBeenCalledWith(ID);
    expect(api.downloadScenarioBundle).toHaveBeenCalledWith(ID, 3);
    expect(bundles.loadScenarioBundle).toHaveBeenCalledWith(
      GZIPPED,
      "3".repeat(64),
    );
    expect(result).toEqual({
      id: ID,
      version: 3,
      bundle,
      nations: [FRANCE, ITALY],
    });
  });

  it("passes on why the scenario or its bundle couldn't be fetched", async () => {
    api.getPublishedScenario.mockResolvedValueOnce("not_found");
    expect(await downloadPlayableScenario(ID)).toBe("not_found");
    expect(api.downloadScenarioBundle).not.toHaveBeenCalled();

    api.downloadScenarioBundle.mockResolvedValueOnce("request_failed");
    expect(await downloadPlayableScenario(ID)).toBe("request_failed");

    api.downloadScenarioBundle.mockResolvedValueOnce("too_large");
    expect(await downloadPlayableScenario(ID)).toBe("too_large");
    expect(bundles.loadScenarioBundle).not.toHaveBeenCalled();
  });

  it("doesn't download a version listed as too large", async () => {
    api.getPublishedScenario.mockResolvedValueOnce({
      id: ID,
      name: "Europe",
      description: "",
      createdAt: "",
      versions: [version(1, "1".repeat(64), MAX_BUNDLE_DOWNLOAD_BYTES + 1)],
    });
    expect(await downloadPlayableScenario(ID)).toBe("too_large");
    expect(api.downloadScenarioBundle).not.toHaveBeenCalled();
  });

  it("says why a bundle doesn't load", async () => {
    for (const problem of [
      "too_large",
      "format",
      "hash",
      "malformed",
    ] as const) {
      bundles.loadScenarioBundle.mockRejectedValueOnce(
        new ScenarioBundleError(problem, "no"),
      );
      expect(await downloadPlayableScenario(ID)).toBe(problem);
    }
    bundles.loadScenarioBundle.mockRejectedValueOnce(new Error("?"));
    expect(await downloadPlayableScenario(ID)).toBe("malformed");
  });

  it("refuses a scenario with no nation to play", async () => {
    bundles.loadScenarioBundle.mockResolvedValueOnce({
      header: header([SPAIN]),
    });
    expect(await downloadPlayableScenario(ID)).toBe("no_playable");
  });
});

describe("subscribedWorkshopScenarios", () => {
  beforeEach(() => vi.clearAllMocks());

  it("resolves each subscribed scenario through the API, once, skipping ones it doesn't have", async () => {
    const workshop = {
      publish: vi.fn(),
      open: vi.fn(),
      subscribedScenarios: vi.fn().mockResolvedValue([
        { itemId: "1", scenarioId: "kept" },
        { itemId: "2", scenarioId: "deleted" },
        { itemId: "3", scenarioId: "offline" },
        // Subscribed twice: two items naming the same scenario.
        { itemId: "4", scenarioId: "kept" },
      ]),
    };
    api.getPublishedScenario.mockImplementation(async (id: string) =>
      id === "kept"
        ? {
            id,
            // The API's name, not the Workshop item's title.
            name: "Europe",
            description: "War",
            createdAt: "",
            versions: [version(2, "2"), version(1, "1")],
          }
        : id === "deleted"
          ? "not_found"
          : "request_failed",
    );

    expect(await subscribedWorkshopScenarios(workshop)).toEqual([
      { id: "kept", name: "Europe", description: "War", version: 2 },
    ]);
    expect(api.getPublishedScenario).toHaveBeenCalledTimes(3);
  });

  it("fails, rather than listing nothing, when no lookup succeeded", async () => {
    const workshop = {
      publish: vi.fn(),
      open: vi.fn(),
      subscribedScenarios: vi.fn().mockResolvedValue([
        { itemId: "1", scenarioId: "a" },
        { itemId: "2", scenarioId: "b" },
      ]),
    };
    api.getPublishedScenario.mockImplementation(async (id: string) =>
      id === "a" ? "not_found" : "request_failed",
    );
    expect(await subscribedWorkshopScenarios(workshop)).toBe("request_failed");
  });

  it("is empty when every subscribed scenario is gone from the API", async () => {
    const workshop = {
      publish: vi.fn(),
      open: vi.fn(),
      subscribedScenarios: vi
        .fn()
        .mockResolvedValue([{ itemId: "1", scenarioId: "deleted" }]),
    };
    api.getPublishedScenario.mockResolvedValue("not_found");
    expect(await subscribedWorkshopScenarios(workshop)).toEqual([]);
  });

  it("fails when the shell does", async () => {
    const workshop = {
      publish: vi.fn(),
      open: vi.fn(),
      subscribedScenarios: vi.fn().mockRejectedValue(new Error("ipc")),
    };
    expect(await subscribedWorkshopScenarios(workshop)).toBe("request_failed");
  });

  it("is empty with no subscriptions", async () => {
    const workshop = {
      publish: vi.fn(),
      open: vi.fn(),
      subscribedScenarios: vi.fn().mockResolvedValue([]),
    };
    expect(await subscribedWorkshopScenarios(workshop)).toEqual([]);
    expect(api.getPublishedScenario).not.toHaveBeenCalled();
  });
});

describe("myPublishedMaps", () => {
  beforeEach(() => vi.clearAllMocks());

  function mine(id: string, latestVersion: number | null) {
    return {
      id,
      name: id,
      description: "",
      createdAt: "",
      documentSizeBytes: null,
      documentUpdatedAt: null,
      latestVersion,
    };
  }

  function detail(id: string, versions: ReturnType<typeof version>[]) {
    return { id, name: `Map ${id}`, description: id, createdAt: "", versions };
  }

  it("lists the player's published scenarios whose latest version plays as a map, in their order", async () => {
    api.listMyScenarios.mockResolvedValue([
      mine("bothkinds", 2),
      mine("draft", null),
      mine("scenario", 1),
      mine("oldmap", 2),
      mine("mapnow", 1),
      mine("legacy", 1),
      mine("deleted", 1),
    ]);
    api.getPublishedScenario.mockImplementation(async (id: string) => {
      switch (id) {
        case "bothkinds":
          return detail(id, [
            version(1, "1", 1, ["scenario"]),
            version(2, "2", 1, ["scenario", "map"]),
          ]);
        case "scenario":
          return detail(id, [version(1, "1", 1, ["scenario"])]);
        case "oldmap":
          // A map once, a scenario now: what would download is the latest.
          return detail(id, [
            version(1, "1", 1, ["map"]),
            version(2, "2", 1, ["scenario"]),
          ]);
        case "mapnow":
          return detail(id, [version(1, "1", 1, ["map"])]);
        case "legacy":
          // An API that doesn't say what a version plays as.
          return detail(id, [version(1, "1")]);
        default:
          return "not_found";
      }
    });

    expect(await myPublishedMaps()).toEqual([
      {
        id: "bothkinds",
        name: "Map bothkinds",
        description: "bothkinds",
        version: 2,
      },
      { id: "mapnow", name: "Map mapnow", description: "mapnow", version: 1 },
    ]);
    // A draft has no version to look up.
    expect(api.getPublishedScenario).not.toHaveBeenCalledWith("draft");
  });

  it("passes on why the player's list failed", async () => {
    api.listMyScenarios.mockResolvedValue("unauthorized");
    expect(await myPublishedMaps()).toBe("unauthorized");
    expect(api.getPublishedScenario).not.toHaveBeenCalled();
  });

  it("fails, rather than listing nothing, when no lookup succeeded", async () => {
    api.listMyScenarios.mockResolvedValue([mine("a", 1), mine("b", 1)]);
    api.getPublishedScenario.mockResolvedValue("request_failed");
    expect(await myPublishedMaps()).toBe("request_failed");
  });
});

describe("downloadPlayableMap", () => {
  const bundle = { header: header([]), files: {}, thumbnail: new Uint8Array() };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    api.getPublishedScenario.mockResolvedValue({
      id: ID,
      name: "Islands",
      description: "",
      createdAt: "",
      versions: [
        version(1, "1".repeat(64), 1000, ["map"]),
        version(4, "4".repeat(64), 1000, ["map"]),
      ],
    });
    api.downloadScenarioBundle.mockResolvedValue(GZIPPED);
    bundles.loadMapBundle.mockResolvedValue(bundle);
  });

  it("downloads the latest version, checks its hash and names it for the game config", async () => {
    expect(await downloadPlayableMap(ID)).toEqual({
      customMap: { id: ID, version: 4, hash: "4".repeat(64) },
      bundle,
    });
    expect(api.downloadScenarioBundle).toHaveBeenCalledWith(ID, 4);
    expect(bundles.loadMapBundle).toHaveBeenCalledWith(GZIPPED, "4".repeat(64));
    expect(bundles.loadScenarioBundle).not.toHaveBeenCalled();
  });

  it("passes on why the map or its bundle couldn't be fetched", async () => {
    api.getPublishedScenario.mockResolvedValueOnce("not_found");
    expect(await downloadPlayableMap(ID)).toBe("not_found");
    expect(api.downloadScenarioBundle).not.toHaveBeenCalled();

    api.downloadScenarioBundle.mockResolvedValueOnce("too_large");
    expect(await downloadPlayableMap(ID)).toBe("too_large");
    expect(bundles.loadMapBundle).not.toHaveBeenCalled();
  });

  it("doesn't download a version listed as too large", async () => {
    api.getPublishedScenario.mockResolvedValueOnce({
      id: ID,
      name: "Islands",
      description: "",
      createdAt: "",
      versions: [version(1, "1".repeat(64), MAX_BUNDLE_DOWNLOAD_BYTES + 1)],
    });
    expect(await downloadPlayableMap(ID)).toBe("too_large");
    expect(api.downloadScenarioBundle).not.toHaveBeenCalled();
  });

  it("says why a bundle doesn't load", async () => {
    bundles.loadMapBundle.mockRejectedValueOnce(
      new ScenarioBundleError("hash", "no"),
    );
    expect(await downloadPlayableMap(ID)).toBe("hash");
    bundles.loadMapBundle.mockRejectedValueOnce(new Error("?"));
    expect(await downloadPlayableMap(ID)).toBe("malformed");
  });
});
