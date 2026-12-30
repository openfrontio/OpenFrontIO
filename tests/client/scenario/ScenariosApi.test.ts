// @vitest-environment node
// Node's Blob and streams: jsdom's don't pipe through CompressionStream.
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/client/Auth", () => ({
  getAuthHeader: vi.fn(async () => "Bearer test-jwt"),
}));

vi.mock("../../../src/client/Api", () => ({
  getApiBase: vi.fn(() => "https://api.test"),
}));

import {
  land,
  newScenarioDocument,
  serializeScenarioDocument,
  type StoredScenarioDocument,
} from "../../../src/client/scenario/ScenarioDocument";
import {
  type DraftBackend,
  type DraftInfo,
  ScenarioDrafts,
} from "../../../src/client/scenario/ScenarioDrafts";
import {
  apiErrorText,
  handOffNewDraft,
  takeNewDraft,
} from "../../../src/client/scenario/ScenarioEditorStart";
import {
  createScenario,
  createScenarioDraft,
  deleteScenario,
  downloadScenarioBundle,
  downloadVersionDocument,
  getMyScenarioVote,
  getPublishedScenario,
  listMyScenarios,
  listPublishedScenarios,
  loadScenarioDocument,
  MAX_BUNDLE_DOWNLOAD_BYTES,
  moveDraftToAccount,
  publishScenarioVersion,
  ratingPercent,
  refusedText,
  renameScenarioDraft,
  reportScenario,
  saveScenarioDocument,
  type ScenarioApiError,
  ScenarioSaver,
  uploadVersionDocument,
  voteOnScenario,
} from "../../../src/client/scenario/ScenariosApi";

const SCENARIO = {
  id: "Scen1234",
  name: "Islands",
  description: "",
  createdAt: "2026-11-20T10:00:00.000Z",
  documentSizeBytes: null,
  documentUpdatedAt: null,
};

const VERSION = {
  version: 3,
  hash: "abc",
  engineCommit: "deadbeef",
  sizeBytes: 42,
  createdAt: "2026-11-20T11:00:00.000Z",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function memoryDrafts() {
  const docs = new Map<string, StoredScenarioDocument>();
  const backend: DraftBackend = {
    get: async (id) => structuredClone(docs.get(id)),
    put: async (info: DraftInfo, doc) => {
      docs.set(info.id, structuredClone(doc));
    },
    remove: async (id) => {
      docs.delete(id);
    },
    list: async () => [],
  };
  return { docs, drafts: new ScenarioDrafts(async () => backend) };
}

describe("ScenariosApi", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("creates a scenario with a JSON POST named as the document", async () => {
    fetchMock.mockResolvedValue(json(SCENARIO, 201));

    await expect(
      createScenario({ name: "Islands", description: "Many" }),
    ).resolves.toEqual(SCENARIO);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.test/scenarios");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer test-jwt");
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body)).toEqual({
      name: "Islands",
      description: "Many",
    });
  });

  it.each([
    [{ reason: "scenario_editor_required" }, 403, "entitlement"],
    [{ reason: "something else" }, 403, "request_failed"],
    [{ reason: "Scenario limit reached" }, 409, "limit"],
    [{ reason: "Unauthorized" }, 401, "unauthorized"],
    [{ reason: "bad name" }, 400, "rejected"],
    [
      { reason: "x", code: "SCENARIO_TEXT_NOT_ALLOWED", field: "name" },
      400,
      "name_not_allowed",
    ],
    [
      { reason: "x", code: "SCENARIO_TEXT_NOT_ALLOWED", field: "description" },
      400,
      "description_not_allowed",
    ],
    // A field this build doesn't know is still a refusal.
    [
      { reason: "x", code: "SCENARIO_TEXT_NOT_ALLOWED", field: "title" },
      400,
      "rejected",
    ],
    [{}, 500, "server_error"],
    [{ reason: "down" }, 503, "server_error"],
    [{}, 429, "rate_limited"],
  ])("maps a create's %o %i to %s", async (body, status, error) => {
    fetchMock.mockResolvedValue(json(body, status));
    await expect(createScenario({ name: "a", description: "" })).resolves.toBe(
      error,
    );
  });

  it("reports a network failure as request_failed", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const doc = newScenarioDocument("Islands", 100, 100);
    await expect(createScenario(doc.meta)).resolves.toBe("request_failed");
    await expect(saveScenarioDocument(SCENARIO.id, doc)).resolves.toBe(
      "request_failed",
    );
    await expect(
      publishScenarioVersion(SCENARIO.id, new Uint8Array([1])),
    ).resolves.toBe("request_failed");
    await expect(listMyScenarios()).resolves.toBe("request_failed");
    await expect(loadScenarioDocument(SCENARIO.id)).resolves.toBe(
      "request_failed",
    );
  });

  it("blames the connection only when no answer came", async () => {
    const publish = () =>
      publishScenarioVersion(SCENARIO.id, new Uint8Array([1]));
    // Test texts are the translation keys.
    const text = async () =>
      apiErrorText((await publish()) as ScenarioApiError);

    fetchMock.mockResolvedValue(json({ error: "Internal server error" }, 500));
    expect(await text()).toBe("scenario_editor.error_server_error");
    fetchMock.mockResolvedValue(json({}, 429));
    expect(await text()).toBe("scenario_editor.error_rate_limited");
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await text()).toBe("scenario_editor.error_request_failed");
  });

  it("saves the document gzipped, with its name in the query", async () => {
    fetchMock.mockResolvedValue(json(SCENARIO));
    const doc = newScenarioDocument("Islands & more", 100, 100);
    doc.meta.description = "A sea";

    await expect(saveScenarioDocument(SCENARIO.id, doc)).resolves.toEqual(
      SCENARIO,
    );
    const [url, init] = fetchMock.mock.calls[0];
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe(
      `https://api.test/scenarios/${SCENARIO.id}/document`,
    );
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      name: "Islands & more",
      description: "A sea",
    });
    expect(init.method).toBe("PUT");
    expect(init.headers.Authorization).toBe("Bearer test-jwt");
    expect(init.headers["Content-Type"]).toBe("application/gzip");
    // A byte body, so the browser sends the Content-Length the API checks.
    expect(init.body).toBeInstanceOf(Uint8Array);
    expect(JSON.parse(gunzipSync(init.body).toString())).toEqual(
      serializeScenarioDocument(doc),
    );
  });

  it("creates a remix naming the version it remixes", async () => {
    fetchMock.mockResolvedValue(json(SCENARIO, 201));
    await createScenario(
      { name: "Islands", description: "" },
      { scenarioId: "Other1234", version: 2 },
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      name: "Islands",
      description: "",
      remixedFrom: { scenarioId: "Other1234", version: 2 },
    });
  });

  it("stores a published version's document gzipped", async () => {
    fetchMock.mockResolvedValue(json({ ...VERSION, hasDocument: true }));
    const doc = newScenarioDocument("Islands", 100, 100);

    await expect(uploadVersionDocument(SCENARIO.id, 3, doc)).resolves.toEqual({
      ...VERSION,
      hasDocument: true,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      `https://api.test/scenarios/${SCENARIO.id}/versions/3/document`,
    );
    expect(init.method).toBe("PUT");
    expect(init.headers.Authorization).toBe("Bearer test-jwt");
    expect(init.headers["Content-Type"]).toBe("application/gzip");
    expect(init.body).toBeInstanceOf(Uint8Array);
    expect(JSON.parse(gunzipSync(init.body).toString())).toEqual(
      serializeScenarioDocument(doc),
    );

    fetchMock.mockResolvedValue(json({ reason: "already stored" }, 409));
    await expect(uploadVersionDocument(SCENARIO.id, 3, doc)).resolves.toBe(
      "conflict",
    );
  });

  it("loads the document it saved", async () => {
    const doc = newScenarioDocument("Islands", 100, 100);
    doc.terrain[5] = land(4);
    fetchMock.mockResolvedValue(
      new Response(gzipSync(JSON.stringify(serializeScenarioDocument(doc)))),
    );

    const loaded = await loadScenarioDocument(SCENARIO.id);
    expect(loaded).toEqual(doc);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://api.test/scenarios/${SCENARIO.id}/document`);
    expect(init.headers.Authorization).toBe("Bearer test-jwt");
  });

  it("reports a draft not on the account as not_found", async () => {
    fetchMock.mockResolvedValue(json({ reason: "Unknown scenario" }, 404));
    await expect(loadScenarioDocument(SCENARIO.id)).resolves.toBe("not_found");
  });

  it("reports a draft whose first save never landed as null", async () => {
    fetchMock.mockResolvedValue(json({ reason: "No document saved" }, 404));
    await expect(loadScenarioDocument(SCENARIO.id)).resolves.toBeNull();
  });

  it("lists the caller's scenarios, and fails closed on a bad answer", async () => {
    const mine = { ...SCENARIO, latestVersion: 2 };
    fetchMock.mockResolvedValueOnce(json({ scenarios: [mine] }));
    await expect(listMyScenarios()).resolves.toEqual([mine]);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://api.test/users/@me/scenarios",
    );

    fetchMock.mockResolvedValueOnce(json({ scenarios: "nope" }));
    await expect(listMyScenarios()).resolves.toBe("request_failed");
  });

  it("creates a draft and saves its document", async () => {
    fetchMock
      .mockResolvedValueOnce(json(SCENARIO, 201))
      .mockResolvedValueOnce(json(SCENARIO));
    const doc = newScenarioDocument("Islands", 100, 100);

    await expect(createScenarioDraft(doc)).resolves.toEqual(SCENARIO);
    expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual([
      "POST",
      "PUT",
    ]);
  });

  it("deletes the empty draft when its document doesn't save", async () => {
    fetchMock
      .mockResolvedValueOnce(json(SCENARIO, 201))
      .mockResolvedValueOnce(json({ reason: "too large" }, 400))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await expect(
      createScenarioDraft(newScenarioDocument("Islands", 100, 100)),
    ).resolves.toBe("rejected");
    const [url, init] = fetchMock.mock.calls[2];
    expect(url).toBe(`https://api.test/scenarios/${SCENARIO.id}`);
    expect(init.method).toBe("DELETE");
  });

  it("still reports the save's error when the cleanup is refused", async () => {
    fetchMock
      .mockResolvedValueOnce(json(SCENARIO, 201))
      .mockResolvedValueOnce(json({ reason: "too large" }, 400))
      .mockResolvedValueOnce(json({ reason: "down" }, 503));

    await expect(
      createScenarioDraft(newScenarioDocument("Islands", 100, 100)),
    ).resolves.toBe("rejected");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("doesn't save a document when the create fails", async () => {
    fetchMock.mockResolvedValue(json({ reason: "limit" }, 409));
    await expect(
      createScenarioDraft(newScenarioDocument("Islands", 100, 100)),
    ).resolves.toBe("limit");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("deletes a draft, and says when it's been published", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(deleteScenario(SCENARIO.id)).resolves.toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://api.test/scenarios/${SCENARIO.id}`);
    expect(init.method).toBe("DELETE");

    fetchMock.mockResolvedValueOnce(
      json({ error: "Forbidden", reason: "scenario_published" }, 403),
    );
    await expect(deleteScenario(SCENARIO.id)).resolves.toBe("published");
  });

  it("renames a draft by saving its document under the new name", async () => {
    const doc = newScenarioDocument("Islands", 100, 100);
    doc.meta.description = "Kept";
    doc.terrain[5] = land(4);
    fetchMock
      .mockResolvedValueOnce(
        new Response(gzipSync(JSON.stringify(serializeScenarioDocument(doc)))),
      )
      .mockResolvedValueOnce(json({ ...SCENARIO, name: "Atolls" }));

    await expect(
      renameScenarioDraft({ ...SCENARIO, latestVersion: null }, "Atolls"),
    ).resolves.toMatchObject({ name: "Atolls" });
    const [url, init] = fetchMock.mock.calls[1];
    expect(init.method).toBe("PUT");
    expect(new URL(url).searchParams.get("name")).toBe("Atolls");
    expect(JSON.parse(gunzipSync(init.body).toString())).toEqual(
      serializeScenarioDocument({
        ...doc,
        meta: { ...doc.meta, name: "Atolls" },
      }),
    );
  });

  it("renames a draft with no document by saving a blank one", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ reason: "No document saved" }, 404))
      .mockResolvedValueOnce(json({ ...SCENARIO, name: "Atolls" }));

    await renameScenarioDraft(
      { ...SCENARIO, description: "Kept", latestVersion: null },
      "Atolls",
    );
    const saved = JSON.parse(
      gunzipSync(fetchMock.mock.calls[1][1].body).toString(),
    );
    expect(saved.meta).toMatchObject({ name: "Atolls", description: "Kept" });
  });

  it("renames a just-created draft's document, which the editor opens under the new name", async () => {
    const doc = newScenarioDocument("Islands", 100, 100);
    doc.terrain[5] = land(4);
    handOffNewDraft({ id: SCENARIO.id, doc });
    fetchMock
      .mockResolvedValueOnce(json({ reason: "No document saved" }, 404))
      .mockResolvedValueOnce(json({ ...SCENARIO, name: "Atolls" }));

    await renameScenarioDraft({ ...SCENARIO, latestVersion: null }, "Atolls");
    const renamed = { ...doc, meta: { ...doc.meta, name: "Atolls" } };
    expect(
      JSON.parse(gunzipSync(fetchMock.mock.calls[1][1].body).toString()),
    ).toEqual(serializeScenarioDocument(renamed));
    expect(takeNewDraft(SCENARIO.id)?.doc).toEqual(renamed);
  });

  it("says a published scenario can't be renamed", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ reason: "No document saved" }, 404))
      .mockResolvedValueOnce(
        json({ error: "Forbidden", reason: "scenario_published" }, 403),
      );
    await expect(
      renameScenarioDraft({ ...SCENARIO, latestVersion: 1 }, "Atolls"),
    ).resolves.toBe("published");
  });

  it("publishes the bundle as sent", async () => {
    fetchMock.mockResolvedValue(json(VERSION, 201));
    const bundle = new Uint8Array(gzipSync(Buffer.from("bundle bytes")));

    await expect(publishScenarioVersion(SCENARIO.id, bundle)).resolves.toEqual(
      VERSION,
    );
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://api.test/scenarios/${SCENARIO.id}/versions`);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer test-jwt");
    expect(init.headers["Content-Type"]).toBe("application/gzip");
    expect(init.body).toBe(bundle);
  });

  it.each([
    [{ reason: "scenario_editor_required" }, 403, "entitlement"],
    [{ reason: "version must be 3" }, 409, "conflict"],
    [{ reason: "bad bundle" }, 400, "rejected"],
    [
      { reason: "x", code: "SCENARIO_TEXT_NOT_ALLOWED", field: "nation" },
      400,
      "nation_not_allowed",
    ],
    [
      { reason: "x", code: "SCENARIO_TEXT_NOT_ALLOWED", field: "map_name" },
      400,
      "map_name_not_allowed",
    ],
    [{ reason: "scenario_unpublished" }, 403, "unpublished"],
    // Only a 400 says which text was refused.
    [
      { reason: "x", code: "SCENARIO_TEXT_NOT_ALLOWED", field: "nation" },
      403,
      "request_failed",
    ],
  ])("maps a publish's %o %i to %s", async (body, status, error) => {
    fetchMock.mockResolvedValue(json(body, status));
    await expect(
      publishScenarioVersion(SCENARIO.id, new Uint8Array([1])),
    ).resolves.toBe(error);
  });

  it("keeps the nation name a publish was refused for, when the API says", async () => {
    const refusal = (text?: string) =>
      json(
        {
          reason: "x",
          code: "SCENARIO_TEXT_NOT_ALLOWED",
          field: "nation",
          text,
        },
        400,
      );
    fetchMock.mockResolvedValue(refusal("Hitlerland"));
    await publishScenarioVersion(SCENARIO.id, new Uint8Array([1]));
    expect(refusedText()).toBe("Hitlerland");
    // Tests have no translations: the key says which message it is.
    expect(apiErrorText("nation_not_allowed", refusedText())).toBe(
      "scenario_editor.error_nation_named_not_allowed",
    );
    // An API that doesn't say leaves the message as it was.
    fetchMock.mockResolvedValue(refusal());
    await publishScenarioVersion(SCENARIO.id, new Uint8Array([1]));
    expect(refusedText()).toBeNull();
    expect(apiErrorText("nation_not_allowed", refusedText())).toBe(
      apiErrorText("nation_not_allowed"),
    );
  });

  describe("reading published scenarios", () => {
    const PUBLISHED = {
      id: SCENARIO.id,
      name: "Islands",
      description: "Many",
      createdAt: SCENARIO.createdAt,
      latestVersion: 3,
      publishedAt: VERSION.createdAt,
    };
    const DETAIL = {
      id: SCENARIO.id,
      name: "Islands",
      description: "Many",
      createdAt: SCENARIO.createdAt,
      versions: [VERSION],
    };
    const notJson = () =>
      new Response("<html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });

    it("lists a page of published scenarios, without a session", async () => {
      fetchMock.mockResolvedValue(
        json({ scenarios: [PUBLISHED], page: 2, limit: 20 }),
      );
      await expect(listPublishedScenarios(2, 20)).resolves.toEqual([PUBLISHED]);
      const [url, init] = fetchMock.mock.calls[0];
      const parsed = new URL(url);
      expect(parsed.origin + parsed.pathname).toBe(
        "https://api.test/scenarios",
      );
      expect(parsed.searchParams.get("page")).toBe("2");
      expect(parsed.searchParams.get("limit")).toBe("20");
      expect(parsed.searchParams.has("kind")).toBe(false);
      expect(init?.headers?.Authorization).toBeUndefined();
    });

    it("lists the published maps with kind=map", async () => {
      fetchMock.mockResolvedValue(
        json({ scenarios: [PUBLISHED], page: 1, limit: 20 }),
      );
      await expect(
        listPublishedScenarios(1, 20, { kind: "map" }),
      ).resolves.toEqual([PUBLISHED]);
      const parsed = new URL(fetchMock.mock.calls[0][0]);
      expect(parsed.searchParams.get("kind")).toBe("map");
    });

    it("sends the search, sort and ranges, and drops a blank search", async () => {
      fetchMock.mockImplementation(async () =>
        json({ scenarios: [], page: 1, limit: 20 }),
      );
      await listPublishedScenarios(1, 20, {
        search: `  ${"x".repeat(70)} `,
        sort: "played",
        minNations: 0,
        maxNations: 10,
        minTiles: 500_001,
      });
      const params = new URL(fetchMock.mock.calls[0][0]).searchParams;
      expect(params.get("search")).toBe("x".repeat(64));
      expect(params.get("sort")).toBe("played");
      expect(params.get("minNations")).toBe("0");
      expect(params.get("maxNations")).toBe("10");
      expect(params.get("minTiles")).toBe("500001");
      expect(params.has("maxTiles")).toBe(false);

      await listPublishedScenarios(1, 20, { search: "   " });
      expect(
        new URL(fetchMock.mock.calls[1][0]).searchParams.has("search"),
      ).toBe(false);
    });

    it("reads the author, kinds, map size, nations and players", async () => {
      const row = {
        ...PUBLISHED,
        author: "Evan",
        kinds: ["scenario", "map"],
        mapWidth: 1000,
        mapHeight: 500,
        nations: 12,
        playableNations: 10,
        players: 7,
      };
      fetchMock.mockResolvedValue(
        json({ scenarios: [row], page: 1, limit: 20 }),
      );
      await expect(listPublishedScenarios(1, 20)).resolves.toEqual([row]);
    });

    it("gets a scenario's versions", async () => {
      fetchMock.mockResolvedValue(json(DETAIL));
      await expect(getPublishedScenario(SCENARIO.id)).resolves.toEqual(DETAIL);
      expect(fetchMock.mock.calls[0][0]).toBe(
        `https://api.test/scenarios/${SCENARIO.id}`,
      );
    });

    it("reads what a version remixes, and which can be remixed", async () => {
      const detail = {
        ...DETAIL,
        versions: [{ ...VERSION, hasDocument: true }],
        remixedFrom: { id: "Other1234", version: 2, name: "Atlantis" },
      };
      fetchMock.mockResolvedValue(json(detail));
      await expect(getPublishedScenario(SCENARIO.id)).resolves.toEqual(detail);
    });

    it("downloads a version's document to remix, without a session", async () => {
      const doc = newScenarioDocument("Islands", 100, 100);
      doc.terrain[5] = land(4);
      fetchMock.mockResolvedValue(
        new Response(gzipSync(JSON.stringify(serializeScenarioDocument(doc)))),
      );
      await expect(downloadVersionDocument(SCENARIO.id, 3)).resolves.toEqual(
        doc,
      );
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(
        `https://api.test/scenarios/${SCENARIO.id}/versions/3/document`,
      );
      expect(init?.headers?.Authorization).toBeUndefined();
    });

    it("reads a version without a document as null", async () => {
      fetchMock.mockResolvedValue(
        json({ reason: "No document for this version" }, 404),
      );
      await expect(downloadVersionDocument(SCENARIO.id, 3)).resolves.toBeNull();
    });

    it("refuses a version's document that isn't one, or is too large", async () => {
      for (const body of [
        new Uint8Array([1, 2, 3]),
        gzipSync("not json"),
        gzipSync(JSON.stringify({ format: 2 })),
      ]) {
        fetchMock.mockResolvedValue(new Response(body));
        await expect(downloadVersionDocument(SCENARIO.id, 3)).resolves.toBe(
          "request_failed",
        );
      }
      fetchMock.mockResolvedValue(
        new Response(new Uint8Array([1]), {
          headers: { "Content-Length": String(64 * 1024 * 1024 + 1) },
        }),
      );
      await expect(downloadVersionDocument(SCENARIO.id, 3)).resolves.toBe(
        "too_large",
      );
      // Small to download, but it inflates past the cap.
      fetchMock.mockResolvedValue(
        new Response(gzipSync(Buffer.alloc(256 * 1024 * 1024 + 1))),
      );
      await expect(downloadVersionDocument(SCENARIO.id, 3)).resolves.toBe(
        "too_large",
      );
    });

    it("downloads a version's bundle as it is", async () => {
      const bundle = new Uint8Array(gzipSync(Buffer.from("bundle bytes")));
      fetchMock.mockResolvedValue(new Response(bundle, { status: 200 }));
      await expect(downloadScenarioBundle(SCENARIO.id, 3)).resolves.toEqual(
        bundle,
      );
      expect(fetchMock.mock.calls[0][0]).toBe(
        `https://api.test/scenarios/${SCENARIO.id}/versions/3/bundle`,
      );
    });

    it("refuses a bundle the API says is over what a client loads", async () => {
      fetchMock.mockResolvedValue(
        new Response(new Uint8Array([1]), {
          status: 200,
          headers: { "Content-Length": String(MAX_BUNDLE_DOWNLOAD_BYTES + 1) },
        }),
      );
      await expect(downloadScenarioBundle(SCENARIO.id, 3)).resolves.toBe(
        "too_large",
      );
    });

    it("stops a download that runs past the cap without saying its length", async () => {
      const chunk = new Uint8Array(1024 * 1024);
      let sent = 0;
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          sent++;
          controller.enqueue(chunk);
        },
        cancel,
      });
      fetchMock.mockResolvedValue(new Response(body, { status: 200 }));
      await expect(downloadScenarioBundle(SCENARIO.id, 3)).resolves.toBe(
        "too_large",
      );
      expect(sent * chunk.length).toBeLessThanOrEqual(
        MAX_BUNDLE_DOWNLOAD_BYTES + 2 * chunk.length,
      );
      await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
    });

    it("reports a draft or unknown scenario as not_found", async () => {
      fetchMock.mockImplementation(async () =>
        json({ reason: "Unknown scenario" }, 404),
      );
      await expect(getPublishedScenario(SCENARIO.id)).resolves.toBe(
        "not_found",
      );
      await expect(downloadScenarioBundle(SCENARIO.id, 3)).resolves.toBe(
        "not_found",
      );
    });

    it("fails closed on an answer that isn't JSON or isn't the schema", async () => {
      fetchMock.mockImplementation(async () => notJson());
      await expect(listPublishedScenarios(1, 20)).resolves.toBe(
        "request_failed",
      );
      await expect(getPublishedScenario(SCENARIO.id)).resolves.toBe(
        "request_failed",
      );

      fetchMock.mockImplementation(async () =>
        json({ scenarios: [{ ...PUBLISHED, latestVersion: null }] }),
      );
      await expect(listPublishedScenarios(1, 20)).resolves.toBe(
        "request_failed",
      );
      fetchMock.mockImplementation(async () =>
        json({ ...DETAIL, versions: [] }),
      );
      await expect(getPublishedScenario(SCENARIO.id)).resolves.toBe(
        "request_failed",
      );
    });

    it("tells a failing server from no answer", async () => {
      fetchMock.mockImplementation(async () => json({ reason: "down" }, 503));
      await expect(listPublishedScenarios(1, 20)).resolves.toBe("server_error");
      await expect(getPublishedScenario(SCENARIO.id)).resolves.toBe(
        "server_error",
      );
      await expect(downloadScenarioBundle(SCENARIO.id, 3)).resolves.toBe(
        "server_error",
      );

      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
      await expect(listPublishedScenarios(1, 20)).resolves.toBe(
        "request_failed",
      );
      await expect(getPublishedScenario(SCENARIO.id)).resolves.toBe(
        "request_failed",
      );
      await expect(downloadScenarioBundle(SCENARIO.id, 3)).resolves.toBe(
        "request_failed",
      );
    });
  });

  describe("reporting a scenario", () => {
    it("posts the reason and version with the session", async () => {
      fetchMock.mockResolvedValue(json({ reported: true }));
      await expect(reportScenario(SCENARIO.id, "spam", 3)).resolves.toBe(true);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`https://api.test/scenarios/${SCENARIO.id}/report`);
      expect(init.method).toBe("POST");
      expect(init.headers.Authorization).toBe("Bearer test-jwt");
      expect(JSON.parse(init.body)).toEqual({ reason: "spam", version: 3 });
    });

    it.each([
      [{ reason: "own_scenario" }, 403, "own_scenario"],
      [{ reason: "something else" }, 403, "request_failed"],
      [{ reason: "Unauthorized" }, 401, "unauthorized"],
      [{ reason: "Unknown scenario" }, 404, "not_found"],
      [{ reason: "down" }, 503, "server_error"],
    ])("maps %j (%i) to %s", async (body, status, expected) => {
      fetchMock.mockResolvedValue(json(body, status));
      await expect(reportScenario(SCENARIO.id, "copyright")).resolves.toBe(
        expected,
      );
    });

    it("reports no answer as request_failed", async () => {
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
      await expect(reportScenario(SCENARIO.id, "spam")).resolves.toBe(
        "request_failed",
      );
    });
  });

  describe("voting on a scenario", () => {
    it("puts the vote with the session and answers with the counts", async () => {
      fetchMock.mockResolvedValue(
        json({ vote: "up", upvotes: 4, downvotes: 1 }),
      );
      await expect(voteOnScenario(SCENARIO.id, "up")).resolves.toEqual({
        vote: "up",
        upvotes: 4,
        downvotes: 1,
      });
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`https://api.test/scenarios/${SCENARIO.id}/vote`);
      expect(init.method).toBe("PUT");
      expect(init.headers.Authorization).toBe("Bearer test-jwt");
      expect(JSON.parse(init.body)).toEqual({ vote: "up" });
    });

    it("takes a vote back with null", async () => {
      fetchMock.mockResolvedValue(
        json({ vote: null, upvotes: 3, downvotes: 1 }),
      );
      await expect(voteOnScenario(SCENARIO.id, null)).resolves.toMatchObject({
        vote: null,
      });
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        vote: null,
      });
    });

    it.each([
      [{ reason: "own_scenario" }, 403, "own_scenario"],
      [{ reason: "something else" }, 403, "request_failed"],
      [{ reason: "Unauthorized" }, 401, "unauthorized"],
      [{ reason: "Unknown scenario" }, 404, "not_found"],
      [{ vote: "sideways" }, 200, "request_failed"],
    ])("maps %j (%i) to %s", async (body, status, expected) => {
      fetchMock.mockResolvedValue(json(body, status));
      await expect(voteOnScenario(SCENARIO.id, "down")).resolves.toBe(expected);
    });

    it("reports no answer as request_failed", async () => {
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
      await expect(voteOnScenario(SCENARIO.id, "up")).resolves.toBe(
        "request_failed",
      );
    });

    it("gets the caller's own vote with the session", async () => {
      fetchMock.mockResolvedValue(json({ vote: "down" }));
      await expect(getMyScenarioVote(SCENARIO.id)).resolves.toBe("down");
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`https://api.test/scenarios/${SCENARIO.id}/vote`);
      expect(init.headers.Authorization).toBe("Bearer test-jwt");

      fetchMock.mockResolvedValue(json({ vote: null }));
      await expect(getMyScenarioVote(SCENARIO.id)).resolves.toBeNull();
      fetchMock.mockResolvedValue(json({ reason: "Unauthorized" }, 401));
      await expect(getMyScenarioVote(SCENARIO.id)).resolves.toBe(
        "unauthorized",
      );
    });
  });

  describe("rating", () => {
    it("is the upvote share once there are enough votes", () => {
      expect(ratingPercent(4, 0)).toBeNull();
      expect(ratingPercent(2, 2)).toBeNull();
      expect(ratingPercent(5, 0)).toBe(100);
      expect(ratingPercent(0, 5)).toBe(0);
      expect(ratingPercent(2, 1 + 2)).toBe(40);
      expect(ratingPercent(2, 1)).toBeNull();
      expect(ratingPercent(47, 3)).toBe(94);
      expect(ratingPercent(1, 5)).toBe(17);
    });
  });

  describe("moving a local draft", () => {
    it("removes the local copy once the account has it", async () => {
      const { docs, drafts } = memoryDrafts();
      const doc = newScenarioDocument("Local", 100, 100);
      await drafts.save("local01", doc);
      fetchMock
        .mockResolvedValueOnce(json({ ...SCENARIO, name: "Local" }, 201))
        .mockResolvedValueOnce(json({ ...SCENARIO, name: "Local" }));

      await expect(moveDraftToAccount("local01", drafts)).resolves.toEqual({
        ...SCENARIO,
        name: "Local",
      });
      expect(
        JSON.parse(gunzipSync(fetchMock.mock.calls[1][1].body).toString()),
      ).toEqual(serializeScenarioDocument(doc));
      expect(docs.has("local01")).toBe(false);
    });

    it.each([
      ["the create is refused", [json({ reason: "limit" }, 409)], "limit"],
      [
        "the account lacks the editor",
        [json({ reason: "scenario_editor_required" }, 403)],
        "entitlement",
      ],
      [
        "the document doesn't save",
        [
          json(SCENARIO, 201),
          json({}, 500),
          new Response(null, { status: 204 }),
        ],
        "server_error",
      ],
    ])("keeps the local copy when %s", async (_, responses, error) => {
      const { docs, drafts } = memoryDrafts();
      await drafts.save("local01", newScenarioDocument("Local", 100, 100));
      for (const r of responses) fetchMock.mockResolvedValueOnce(r);

      await expect(moveDraftToAccount("local01", drafts)).resolves.toBe(error);
      expect(docs.has("local01")).toBe(true);
    });

    it("keeps the local copy when the network fails", async () => {
      const { docs, drafts } = memoryDrafts();
      await drafts.save("local01", newScenarioDocument("Local", 100, 100));
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

      await expect(moveDraftToAccount("local01", drafts)).resolves.toBe(
        "request_failed",
      );
      expect(docs.has("local01")).toBe(true);
    });
  });

  describe("ScenarioSaver", () => {
    const doc = newScenarioDocument("Islands", 100, 100);

    it("saves once a while after edits, not on each", async () => {
      vi.useFakeTimers();
      const save = vi.fn(async () => SCENARIO);
      const saver = new ScenarioSaver(
        SCENARIO.id,
        () => doc,
        () => {},
        save,
        1000,
      );

      saver.changed();
      saver.changed();
      expect(saver.pending()).toBe(true);
      expect(save).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(save).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledWith(SCENARIO.id, doc);
      expect(saver.pending()).toBe(false);
    });

    it("keeps a failed save pending, and saves it on flush", async () => {
      const save = vi
        .fn()
        .mockResolvedValueOnce("entitlement")
        .mockResolvedValueOnce(SCENARIO);
      const saver = new ScenarioSaver(
        SCENARIO.id,
        () => doc,
        () => {},
        save,
      );

      saver.changed();
      await expect(saver.flush()).resolves.toBe("entitlement");
      expect(saver.error).toBe("entitlement");
      expect(saver.pending()).toBe(true);

      await expect(saver.flush()).resolves.toBeNull();
      expect(saver.error).toBeNull();
      expect(saver.pending()).toBe(false);
      expect(save).toHaveBeenCalledTimes(2);
    });

    it("saves edits made during a save in another after it", async () => {
      let finish = (): void => {};
      const save = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = () => resolve(SCENARIO);
            }),
        )
        .mockResolvedValue(SCENARIO);
      const saver = new ScenarioSaver(
        SCENARIO.id,
        () => doc,
        () => {},
        save,
      );

      saver.changed();
      const first = saver.flush();
      saver.changed();
      const second = saver.flush();
      expect(save).toHaveBeenCalledTimes(1);
      finish();
      await first;
      await expect(second).resolves.toBeNull();
      expect(save).toHaveBeenCalledTimes(2);
      expect(saver.pending()).toBe(false);
    });

    it("treats a save that throws as a failed request", async () => {
      const save = vi.fn().mockRejectedValue(new Error("boom"));
      const saver = new ScenarioSaver(
        SCENARIO.id,
        () => doc,
        () => {},
        save,
      );

      saver.changed();
      await expect(saver.flush()).resolves.toBe("request_failed");
      expect(saver.pending()).toBe(true);
    });
  });
});
