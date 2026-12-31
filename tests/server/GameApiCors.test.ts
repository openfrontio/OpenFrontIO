import express from "express";
import http from "http";
import type { AddressInfo } from "net";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  DESKTOP_APP_ORIGIN,
  applyGameApiCorsHeaders,
  gameApiCors,
} from "../../src/server/GameApiCors";
import { stripWorkerPrefix } from "../../src/server/WorkerPathPrefix";

// The game server's /api routes are same-origin for the web client, but the
// desktop app loads its renderer from app://openfront and so reaches them
// cross-origin. A POST carrying Authorization + Content-Type is not a simple
// request, so the browser preflights it: without these headers the desktop
// cannot create a lobby, join by id, or poll for a game at all.
function collect() {
  const headers = new Map<string, string>();
  return {
    headers,
    setHeader: (name: string, value: string) => {
      headers.set(name, value);
    },
  };
}

describe("applyGameApiCorsHeaders", () => {
  test("allows the desktop app origin", () => {
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders(DESKTOP_APP_ORIGIN, setHeader);
    expect(headers.get("Access-Control-Allow-Origin")).toBe("app://openfront");
  });

  test("advertises the methods and headers the game API actually uses", () => {
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders(DESKTOP_APP_ORIGIN, setHeader);
    // GET (game/:id, exists), POST (create_game, listing), OPTIONS (preflight).
    const methods = headers.get("Access-Control-Allow-Methods") ?? "";
    expect(methods).toContain("GET");
    expect(methods).toContain("POST");
    expect(methods).toContain("OPTIONS");
    // Authorization carries the play token; Content-Type is what makes the
    // POSTs non-simple in the first place.
    const allowed = (
      headers.get("Access-Control-Allow-Headers") ?? ""
    ).toLowerCase();
    expect(allowed).toContain("authorization");
    expect(allowed).toContain("content-type");
  });

  test("never allows credentials", () => {
    // The play token travels in the Authorization header, not a cookie.
    // Allowing credentials here would expose session cookies to any origin we
    // ever add to the allowlist, for no benefit.
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders(DESKTOP_APP_ORIGIN, setHeader);
    expect(headers.has("Access-Control-Allow-Credentials")).toBe(false);
  });

  test("varies on Origin even when the origin is rejected", () => {
    // Otherwise a cache could hand an allowed origin's response, headers and
    // all, to a request from a different origin.
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("https://evil.example", setHeader);
    expect(headers.get("Vary")).toBe("Origin");
  });

  test("does not allow an unknown origin", () => {
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("https://evil.example", setHeader);
    expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
  });

  test("does not allow a lookalike of the desktop origin", () => {
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("app://openfront.evil.example", setHeader);
    expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
  });

  test("sets nothing for a request with no Origin (the web client)", () => {
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders(undefined, setHeader);
    expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
  });

  // Two hostnames per deployment (docs/MultiServer.md): with GAME_DOMAIN set
  // the page is served from main.openfront.dev by the static Worker while
  // this server answers on main.server.openfront.dev, so every /api call the
  // page makes is cross-origin and the page host has to be granted.
  describe("a deployment whose page host differs from its game host", () => {
    beforeEach(() => {
      vi.stubEnv("SITE_HOST", "main.openfront.dev");
      vi.stubEnv("DOMAIN", "openfront.dev");
      vi.stubEnv("GAME_DOMAIN", "server.openfront.dev");
      vi.stubEnv("SUBDOMAIN", "main");
    });
    afterEach(() => vi.unstubAllEnvs());

    test("allows the page origin", () => {
      const { headers, setHeader } = collect();
      applyGameApiCorsHeaders("https://main.openfront.dev", setHeader);
      expect(headers.get("Access-Control-Allow-Origin")).toBe(
        "https://main.openfront.dev",
      );
    });

    test("allows the game host's own origin", () => {
      const { headers, setHeader } = collect();
      applyGameApiCorsHeaders("https://main.server.openfront.dev", setHeader);
      expect(headers.get("Access-Control-Allow-Origin")).toBe(
        "https://main.server.openfront.dev",
      );
    });

    test("refuses another page on the same domain", () => {
      // Sharing a parent domain grants nothing: only this deployment's own
      // page host and its own game host are allowed.
      const { headers, setHeader } = collect();
      applyGameApiCorsHeaders("https://other.openfront.dev", setHeader);
      expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
    });
  });

  // A dev fleet member with GAME_DOMAIN set: SITE_HOST is the apex, and a
  // player who loads this colour's page directly (blue.openfront.dev,
  // bypassing the apex) arrives from an origin that is neither the apex nor
  // the game host. Before the split that name WAS the game host, so it was
  // allowed; the pairing must survive the split. Sibling servers are not on
  // the list: a page that reaches a foreign game is served by the apex.
  describe("a fleet member whose game host lives under GAME_DOMAIN", () => {
    beforeEach(() => {
      vi.stubEnv("DOMAIN", "openfront.dev");
      vi.stubEnv("GAME_DOMAIN", "server.openfront.dev");
      vi.stubEnv("SUBDOMAIN", "blue");
      vi.stubEnv("SITE_HOST", "openfront.dev");
    });
    afterEach(() => vi.unstubAllEnvs());

    test("allows its own page host, the apex and its own game host", () => {
      for (const origin of [
        "https://blue.openfront.dev",
        "https://openfront.dev",
        "https://blue.server.openfront.dev",
      ]) {
        const { headers, setHeader } = collect();
        applyGameApiCorsHeaders(origin, setHeader);
        expect(headers.get("Access-Control-Allow-Origin")).toBe(origin);
      }
    });

    test("refuses a sibling's page host and game host", () => {
      for (const origin of [
        "https://green.openfront.dev",
        "https://green.server.openfront.dev",
        "https://main.openfront.dev",
      ]) {
        const { headers, setHeader } = collect();
        applyGameApiCorsHeaders(origin, setHeader);
        expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
      }
    });

    // A machine-scoped game host (blue.nbg2.server.openfront.dev) has no
    // page host of its own — its page is the apex — so the pairing derives
    // nothing and only the two real names are granted.
    test("grants a machine-scoped game host and nothing derived from it", () => {
      vi.stubEnv("GAME_HOST", "blue.nbg2.server.openfront.dev");
      const allowed = collect();
      applyGameApiCorsHeaders(
        "https://blue.nbg2.server.openfront.dev",
        allowed.setHeader,
      );
      expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe(
        "https://blue.nbg2.server.openfront.dev",
      );
      for (const origin of [
        "https://blue.openfront.dev",
        "https://blue.server.openfront.dev",
        "https://nbg2.openfront.dev",
      ]) {
        const { headers, setHeader } = collect();
        applyGameApiCorsHeaders(origin, setHeader);
        expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
      }
    });

    test("grants nothing from the pairing when GAME_DOMAIN is unset", () => {
      // With no GAME_DOMAIN there is no page host to derive, and
      // blue.openfront.dev is just this server's game host.
      vi.stubEnv("GAME_DOMAIN", "");
      const { headers, setHeader } = collect();
      applyGameApiCorsHeaders("https://blue.openfront.dev", setHeader);
      expect(headers.get("Access-Control-Allow-Origin")).toBe(
        "https://blue.openfront.dev",
      );
      const other = collect();
      applyGameApiCorsHeaders(
        "https://blue.server.openfront.dev",
        other.setHeader,
      );
      expect(other.headers.has("Access-Control-Allow-Origin")).toBe(false);
    });
  });
});

describe("gameApiCors middleware, mounted on a real Express app", () => {
  // Driven over real HTTP rather than fake req/res: the things worth checking
  // here — that Express actually emits the headers, that a preflight really is
  // terminated before the route runs, that an error response still carries the
  // grant — are properties of Express's own request handling, and a hand-rolled
  // response double would only prove the double behaves as written.
  let server: http.Server;
  let base: string;
  let routeHits: string[];

  beforeEach(async () => {
    routeHits = [];
    const app = express();
    // Mirrors Worker.ts: CORS ahead of the prefix check, matching both shapes.
    app.use(["/api", /^\/w\d+\/api/], gameApiCors);
    app.use(stripWorkerPrefix(0));
    app.post("/api/create_game", (_req, res) => {
      routeHits.push("create_game");
      res.json({ gameID: "g1" });
    });
    app.get("/api/game/:id/exists", (_req, res) => {
      routeHits.push("exists");
      res.json({ exists: true });
    });
    app.post("/api/boom", (_req, res) => {
      routeHits.push("boom");
      res.status(400).json({ error: "bad" });
    });

    server = http.createServer(app);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address() as AddressInfo;
    base = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  test("answers a preflight without running the route", async () => {
    const res = await fetch(`${base}/api/create_game`, {
      method: "OPTIONS",
      headers: {
        Origin: DESKTOP_APP_ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type",
      },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "app://openfront",
    );
    expect(
      res.headers.get("access-control-allow-headers")?.toLowerCase(),
    ).toContain("authorization");
    expect(routeHits).toEqual([]);
  });

  test("grants a real request from the desktop app", async () => {
    const res = await fetch(`${base}/api/create_game`, {
      method: "POST",
      headers: { Origin: DESKTOP_APP_ORIGIN },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "app://openfront",
    );
    expect(routeHits).toEqual(["create_game"]);
  });

  test("grants a request addressed to this worker's prefix", async () => {
    // The shape the client actually sends: ClientEnv.workerPath() puts the
    // worker in the path, and nginx routes on it.
    const res = await fetch(`${base}/w0/api/game/abcdefgh/exists`, {
      headers: { Origin: DESKTOP_APP_ORIGIN },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "app://openfront",
    );
    expect(routeHits).toEqual(["exists"]);
  });

  test("grants a request from the replay shell", async () => {
    vi.stubEnv("DOMAIN", "openfront.io");
    const res = await fetch(`${base}/w0/api/game/abcdefgh/exists`, {
      headers: { Origin: "https://replay.openfront.io" },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "https://replay.openfront.io",
    );
    expect(routeHits).toEqual(["exists"]);
  });

  test("answers a preflight from the replay shell without running the route", async () => {
    vi.stubEnv("DOMAIN", "openfront.io");
    const res = await fetch(`${base}/w0/api/game/abcdefgh/exists`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://replay.openfront.io",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "content-type",
      },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "https://replay.openfront.io",
    );
    expect(
      res.headers.get("access-control-allow-headers")?.toLowerCase(),
    ).toContain("content-type");
    expect(routeHits).toEqual([]);
  });

  test("grants a worker-mismatch 404 so the client can read it", async () => {
    // A client that computes the wrong worker for a game id (e.g. its injected
    // numWorkers disagrees with the server's) gets this 404. Without the grant
    // the desktop sees an opaque CORS failure instead, which hides the actual
    // fault — the same reasoning that puts CORS ahead of the rate limiter.
    const res = await fetch(`${base}/w7/api/game/abcdefgh/exists`, {
      headers: { Origin: DESKTOP_APP_ORIGIN },
    });

    expect(res.status).toBe(404);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "app://openfront",
    );
    expect(routeHits).toEqual([]);
  });

  test("an error response still carries the grant", async () => {
    // Otherwise the desktop client sees an opaque CORS failure and can never
    // report the real status. This is why the middleware is mounted ahead of
    // the rate limiter in Worker.ts.
    const res = await fetch(`${base}/api/boom`, {
      method: "POST",
      headers: { Origin: DESKTOP_APP_ORIGIN },
    });

    expect(res.status).toBe(400);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "app://openfront",
    );
  });

  test("runs the route for an unknown origin but grants it nothing", async () => {
    // Rejecting server-side would break non-browser callers (the admin bot,
    // curl) that send no Origin or another one. We withhold permission and let
    // the browser enforce it.
    const res = await fetch(`${base}/api/create_game`, {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("vary")).toContain("Origin");
    expect(routeHits).toEqual(["create_game"]);
  });

  test("serves a request with no Origin at all, ungranted", async () => {
    const res = await fetch(`${base}/api/create_game`, { method: "POST" });

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(routeHits).toEqual(["create_game"]);
  });
});

describe("applyGameApiCorsHeaders with a load balancer site host", () => {
  // Blue/green: the page is served from openfront.io but pins its game server
  // to blue.openfront.io, so the web client's /api calls are cross-origin too.
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("allows the site origin", () => {
    vi.stubEnv("SITE_HOST", "openfront.io");
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("https://openfront.io", setHeader);
    expect(headers.get("Access-Control-Allow-Origin")).toBe(
      "https://openfront.io",
    );
  });

  test("only allows the site origin over https", () => {
    vi.stubEnv("SITE_HOST", "openfront.io");
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("http://openfront.io", setHeader);
    expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
  });

  test("does not allow a subdomain of the site host", () => {
    vi.stubEnv("SITE_HOST", "openfront.io");
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("https://evil.openfront.io", setHeader);
    expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
  });

  test("allows nothing extra without a site host", () => {
    vi.stubEnv("SITE_HOST", "");
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("https://openfront.io", setHeader);
    expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
  });
});

describe("applyGameApiCorsHeaders and the mobile apps", () => {
  // The apps' WebViews serve from the API audience's hostname: Android as
  // https://<domain>, iOS as capacitor://<domain>. On staging that is not the
  // site host, which is the branch page.
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("allows both apps' origins on the staging main deployment", () => {
    vi.stubEnv("DOMAIN", "openfront.dev");
    vi.stubEnv("GAME_DOMAIN", "server.openfront.dev");
    vi.stubEnv("SUBDOMAIN", "main");
    vi.stubEnv("SITE_HOST", "main.openfront.dev");
    for (const origin of [
      "https://openfront.dev",
      "capacitor://openfront.dev",
    ]) {
      const { headers, setHeader } = collect();
      applyGameApiCorsHeaders(origin, setHeader);
      expect(headers.get("Access-Control-Allow-Origin")).toBe(origin);
    }
  });

  test("allows the iOS app's origin in prod", () => {
    vi.stubEnv("DOMAIN", "openfront.io");
    vi.stubEnv("SUBDOMAIN", "blue");
    vi.stubEnv("SITE_HOST", "openfront.io");
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("capacitor://openfront.io", setHeader);
    expect(headers.get("Access-Control-Allow-Origin")).toBe(
      "capacitor://openfront.io",
    );
  });

  test("does not allow a capacitor origin for another host", () => {
    vi.stubEnv("DOMAIN", "openfront.io");
    vi.stubEnv("SUBDOMAIN", "blue");
    vi.stubEnv("SITE_HOST", "openfront.io");
    for (const origin of [
      "capacitor://evil.openfront.io",
      "capacitor://blue.openfront.io",
      "capacitor://other.example",
    ]) {
      const { headers, setHeader } = collect();
      applyGameApiCorsHeaders(origin, setHeader);
      expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
    }
  });

  test("allows no app origin without a domain", () => {
    vi.stubEnv("DOMAIN", "");
    vi.stubEnv("SITE_HOST", "");
    for (const origin of [
      "capacitor://",
      "https://",
      "capacitor://localhost",
    ]) {
      const { headers, setHeader } = collect();
      applyGameApiCorsHeaders(origin, setHeader);
      expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
    }
  });
});

describe("applyGameApiCorsHeaders and the rest of the fleet", () => {
  // Per-game routing (docs/MultiServer.md): a page reaches a foreign game
  // cross-origin, but every such page is served by the site host, which is
  // granted. The sibling's own game host is not a page origin anything
  // serves, so it is not granted — a server knows only itself now.
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("allows its own game host over https only", () => {
    vi.stubEnv("DOMAIN", "openfront.io");
    vi.stubEnv("SUBDOMAIN", "blue");
    vi.stubEnv("SITE_HOST", "openfront.io");
    const ok = collect();
    applyGameApiCorsHeaders("https://blue.openfront.io", ok.setHeader);
    expect(ok.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://blue.openfront.io",
    );
    const insecure = collect();
    applyGameApiCorsHeaders("http://blue.openfront.io", insecure.setHeader);
    expect(insecure.headers.has("Access-Control-Allow-Origin")).toBe(false);
  });

  test("does not allow a sibling deployment's origin", () => {
    vi.stubEnv("DOMAIN", "openfront.io");
    vi.stubEnv("SUBDOMAIN", "blue");
    vi.stubEnv("SITE_HOST", "openfront.io");
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("https://green.openfront.io", setHeader);
    expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
  });

  test("rejects an unrelated host under the domain", () => {
    vi.stubEnv("DOMAIN", "openfront.io");
    vi.stubEnv("SUBDOMAIN", "blue");
    vi.stubEnv("SITE_HOST", "openfront.io");
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("https://evil.openfront.io", setHeader);
    expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
  });
});

describe("applyGameApiCorsHeaders and the replay shell host", () => {
  beforeEach(() => {
    vi.stubEnv("DOMAIN", "openfront.io");
    vi.stubEnv("SUBDOMAIN", "blue");
    vi.stubEnv("SITE_HOST", "openfront.io");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("allows the replay shell origin over https", () => {
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("https://replay.openfront.io", setHeader);
    expect(headers.get("Access-Control-Allow-Origin")).toBe(
      "https://replay.openfront.io",
    );
  });

  test("rejects replay shell over http", () => {
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("http://replay.openfront.io", setHeader);
    expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
  });

  test("rejects an unrelated sub-subdomain of replay", () => {
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("https://evil.replay.openfront.io", setHeader);
    expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
  });

  test("rejects replay shell when DOMAIN is unset", () => {
    vi.stubEnv("DOMAIN", "");
    const { headers, setHeader } = collect();
    applyGameApiCorsHeaders("https://replay.openfront.io", setHeader);
    expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
  });
});
