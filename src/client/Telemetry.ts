import type {
  ExceptionEvent,
  Faro,
  LogEvent,
  LogLevel,
  TransportItem,
} from "@grafana/faro-web-sdk";
import { GameEnv } from "@openfront/shared/configuration/Env";
import { ClientEnv } from "./ClientEnv";
import { clientPlatform } from "./ClientPlatform";

/**
 * Browser telemetry via Grafana Faro: uncaught errors, unhandled rejections,
 * console warnings and errors, web vitals, in-game performance summaries
 * (GameMetrics.ts) and session/view metadata, shipped to the collector named by
 * BOOTSTRAP_CONFIG.faroCollectorUrl (FARO_COLLECTOR_URL on the server).
 *
 * Off entirely when no URL is injected — dev, desktop shells without one,
 * any deployment that has not opted in. The SDK is loaded lazily so a page
 * without telemetry never downloads it and boot is never blocked on it.
 *
 * Only our own code's signals go out. The ad and Turnstile scripts share the
 * page, its console and its error handlers, and were most of what Faro sent:
 * console output is forwarded only when our bundle is on the stack
 * (forwardConsole), and exceptions thrown entirely inside other scripts are
 * dropped (filterSignal). console.warn and console.error go out as log lines,
 * so exceptions stay the uncaught errors and the game errors reportGameError
 * sends from the error modal. log and info are chatter and stay local.
 */

// Grafana bills Frontend Observability per session that sends anything, so
// these rates are the bill: at ~250k prod sessions a day, every point of
// sampling is ~75k sessions a month.
//
// Fraction of sessions that send everything: measurements, events, console
// warnings. Prod has enough players that 1% is plenty of signal; everywhere
// else every session reports, so a staging or dev deployment shows
// everything at once.
function sessionSamplingRate(env: GameEnv): number {
  return env === GameEnv.Prod ? 0.01 : 1;
}

// Fraction of sessions that send their errors: exceptions and console.error.
// About one prod session in ten hits one, so at 100% nearly every error
// would be its own billed session; at 5% a common error still shows up
// over a hundred times a day. Both rates cut the same hash (isSessionSampled),
// so the 1% sessions are among these and send their errors too.
function errorSamplingRate(env: GameEnv): number {
  return env === GameEnv.Prod ? 0.05 : 1;
}

/**
 * Whether a session falls inside the sampled fraction. A hash of the session
 * id, so the answer is stable for the session, and persistent sessions keep
 * it across the reloads the client performs itself.
 */
export function isSessionSampled(sessionId: string, rate: number): boolean {
  if (rate >= 1) return true;
  // FNV-1a, 32-bit.
  let hash = 0x811c9dc5;
  for (let i = 0; i < sessionId.length; i++) {
    hash ^= sessionId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x1_0000_0000 < rate;
}

// The directory this module was loaded from: the bundle's asset directory,
// on the CDN in prod. A stack frame under it is our code.
const BUNDLE_DIR = new URL(".", import.meta.url).href;

let faroPromise: Promise<Faro | null> | null = null;

export function initTelemetry(): Promise<Faro | null> {
  if (faroPromise !== null) return faroPromise;
  // Telemetry must never take the page down: a shell with no
  // BOOTSTRAP_CONFIG at all (a bare test DOM, say) just runs without it.
  let url: string | undefined;
  try {
    url = ClientEnv.faroCollectorUrl();
  } catch {
    url = undefined;
  }
  if (url === undefined) {
    faroPromise = Promise.resolve(null);
    return faroPromise;
  }
  const env = ClientEnv.env();
  faroPromise = import("@grafana/faro-web-sdk")
    .then(({ initializeFaro, getWebInstrumentations, LogLevel }) => {
      const faro = initializeFaro({
        url,
        app: {
          name: "openfront-client",
          version: ClientEnv.gitCommit(),
          environment: environmentName(env),
        },
        sessionTracking: {
          // Faro can only sample whole sessions, which would drop the
          // exceptions of every unsampled session too. Every session is
          // tracked here and filterSignal does the sampling instead.
          samplingRate: 1,
          // localStorage-backed, so a session (and its sampling decision)
          // survives the reloads the client performs itself — the apex
          // redirect, the versioned-path join, a rejoin after a crash.
          persistent: true,
          session: { attributes: { platform: clientPlatform() } },
        },
        // Resource timings are one event per fetch/XHR — every CDN asset,
        // API call and ad beacon, all match long — and were >90% of the
        // volume of a staging session at ~2KB a line. Navigation timing and
        // web vitals cover page load; the rest is not worth the ingest.
        trackResources: false,
        // Faro's console capture forwards every console call on the page;
        // forwardConsole below takes only ours.
        instrumentations: getWebInstrumentations({ captureConsole: false }),
        // Faro matches these against `${message} ${name} ${stack}`, so a
        // whole message is the one followed by its error name: " Error ",
        // " TypeError ". Without that, "Failed to fetch" would also swallow
        // "Failed to fetch dynamically imported module", a chunk load failure.
        ignoreErrors: [
          // A cross-origin script threw; the browser hides everything else.
          /^Script error\.(?= \w*Error )/,
          // Benign: the browser deferred a resize notification to the next
          // frame. Chrome and Firefox wordings.
          /^ResizeObserver loop/,
          // A fetch failed on the network: offline, blocked, cancelled by a
          // navigation. Chrome, Safari and Firefox wordings; mostly without a
          // stack, so there is not even a telling whose fetch it was.
          /^Failed to fetch(?= \w*Error )/,
          /^Load failed(?= \w*Error )/,
          /^NetworkError when attempting to fetch resource\.(?= \w*Error )/,
          // Stackless, so not traceable to us: Firefox refusing
          // CSSStyleSheet.replace on a sheet it did not construct (we never
          // call it; likely an extension), and the browser refusing to start
          // an AudioContext (howler's unlock; the game just stays silent).
          // Unanchored: these arrive as rejected DOMExceptions whose message
          // carries the name ("NotAllowedError: CSSStyleSheet.replace: ...").
          /This method can only be called on modifiable style sheets/,
          /Failed to start the audio device/,
        ],
        beforeSend: (item) =>
          filterSignal(item, sessionSamplingRate(env), errorSamplingRate(env)),
      });
      forwardConsole(faro, "warn", LogLevel.WARN);
      forwardConsole(faro, "error", LogLevel.ERROR);
      return faro;
    })
    .catch((e: unknown) => {
      console.warn("Telemetry init failed", e);
      return null;
    });
  return faroPromise;
}

// Cloudflare's script monitor puts a report-only CSP (`connect-src 'none'`,
// disposition=report) on every page, and the browser then raises a
// securitypolicyviolation event for every fetch that policy would have
// blocked: each CDN asset, API call, and the Faro collector itself. Faro's
// default instrumentation forwards them all, which made them ~85% of prod
// event volume, none of it actionable since nothing is actually blocked.
const DROPPED_EVENTS = new Set(["securitypolicyviolation"]);

// Sent from this fraction of prod sessions, whatever their sampling: the ad
// partner is sent our ad reports. Ad frames turn up in thousands of games a
// day, so one session in twenty is enough to see each format's rate.
//
// gl_context_restored runs at the error rate so it lands in the same sessions
// as the context-loss errors it answers (both cut the same hash).
const EVENT_RATES = new Map([
  ["ad_frame_in_game", 0.05],
  ["gl_context_restored", 0.05],
]);
// These skip isRepeated, so each gets a page-wide cap of its own against an
// ad script stuck re-adding what we remove.
const MAX_EVENTS_PER_NAME = 20;
const eventsSent = new Map<string, number>();

/**
 * Forwards console[method] calls made from our bundle to Faro as log lines
 * at `level`, with the stack of an Error argument when there is one.
 */
function forwardConsole(
  faro: Faro,
  method: "warn" | "error",
  level: LogLevel,
): void {
  const original = console[method];
  console[method] = (...args: unknown[]) => {
    original.apply(console, args);
    try {
      if (!calledFromBundle(new Error().stack ?? "", BUNDLE_DIR)) return;
      const error = args.find((arg): arg is Error => arg instanceof Error);
      faro.api.pushLog(args, {
        level,
        context: error?.stack ? { stack: error.stack } : undefined,
      });
    } catch {
      // Telemetry never breaks logging.
    }
  };
}

/**
 * Whether a stack taken inside the console wrapper has a caller in our
 * bundle. The wrapper's own frame is always there, so it takes two. Any
 * caller counts, not just the nearest: third-party scripts wrap console too,
 * and one that wrapped it after us sits between our code and the wrapper.
 */
export function calledFromBundle(stack: string, bundleDir: string): boolean {
  return (
    stack.split("\n").filter((line) => line.includes(bundleDir)).length > 1
  );
}

// Faro runs this hook unguarded on its flush path. Anything it cannot handle
// is dropped (null) rather than thrown or sent as-is: telemetry must neither
// reach the player nor leak what it was meant to cut.
function filterSignal(
  item: TransportItem,
  samplingRate: number,
  errorRate: number,
): TransportItem | null {
  try {
    if (item.type === "event") {
      const name = (item.payload as { name?: unknown } | null)?.name;
      if (typeof name === "string" && DROPPED_EVENTS.has(name)) return null;
      const eventRate =
        typeof name === "string" ? EVENT_RATES.get(name) : undefined;
      if (typeof name === "string" && eventRate !== undefined) {
        const rate = Math.max(eventRate, samplingRate);
        const sessionId = item.meta.session?.id;
        if (rate < 1) {
          if (sessionId === undefined) return null;
          if (!isSessionSampled(sessionId, rate)) return null;
        }
        const count = eventsSent.get(name) ?? 0;
        if (count >= MAX_EVENTS_PER_NAME) return null;
        eventsSent.set(name, count + 1);
        return slimBrowserMeta(scrubUrls(item));
      }
    }
    if (item.type === "exception" && isThirdPartyException(item)) return null;
    const sessionId = item.meta.session?.id;
    if (sessionId === undefined) return null;
    const rate = isError(item) ? errorRate : samplingRate;
    if (!isSessionSampled(sessionId, rate)) return null;
    if (isRepeated(item)) return null;
    return slimBrowserMeta(scrubUrls(item));
  } catch {
    return null;
  }
}

function isError(item: TransportItem): boolean {
  if (item.type === "exception") return true;
  return (
    item.type === "log" &&
    (item.payload as { level?: unknown }).level === "error"
  );
}

// Thrown inside another script with none of our code on the stack: an ad
// tag, the Turnstile widget. An exception with no frames at all is kept;
// there is no telling whose it is.
function isThirdPartyException(item: TransportItem): boolean {
  const frames = (item.payload as ExceptionEvent).stacktrace?.frames ?? [];
  return (
    frames.length > 0 &&
    !frames.some((frame) => frame.filename.startsWith(BUNDLE_DIR))
  );
}

// A bug in a render or turn loop would otherwise send a line per frame or
// turn. Per page load, one message (digits folded, so "turn 11" and
// "turn 12" are the same) goes out MAX_REPEATS times, and all logs and
// exceptions together MAX_ERRORS_AND_LOGS times.
const MAX_REPEATS = 5;
const MAX_ERRORS_AND_LOGS = 200;
const sent = new Map<string, number>();
let sentTotal = 0;

function isRepeated(item: TransportItem): boolean {
  let key: string;
  if (item.type === "log") {
    const log = item.payload as LogEvent;
    key = `log:${log.level}:${log.message}`;
  } else if (item.type === "exception") {
    const exception = item.payload as ExceptionEvent;
    key = `exception:${exception.type}:${exception.value}`;
  } else {
    return false;
  }
  if (sentTotal >= MAX_ERRORS_AND_LOGS) return true;
  key = key.replace(/\d+/g, "#").slice(0, 200);
  const count = (sent.get(key) ?? 0) + 1;
  sent.set(key, count);
  if (count > MAX_REPEATS) return true;
  sentTotal++;
  return false;
}

/**
 * Faro stamps the browser meta onto every signal, and the full user agent
 * plus the client-hint brand list were ~300 of a ~1.1KB line. Name, version,
 * OS and mobile, which stay, carry what they say.
 */
function slimBrowserMeta(item: TransportItem): TransportItem {
  const browser = item.meta.browser;
  if (browser === undefined) return item;
  const slim = { ...browser };
  delete slim.userAgent;
  delete slim.brands;
  item.meta = { ...item.meta, browser: slim };
  return item;
}

/**
 * Faro stamps location.href onto every signal (page meta) and the navigation
 * event carries the from/to URLs. The auth flows land single-use credentials
 * in the URL hash — `#steam-link?token=…`, `#token-login?token-login=…` — and
 * handleUrl() only strips them after userAuth() resolves, well after the SDK
 * has initialized. So every URL that leaves the page is cut to origin +
 * path: no query, no hash.
 */
function stripUrl(url: string): string {
  return url.split(/[?#]/, 1)[0];
}

function scrubUrls(item: TransportItem): TransportItem {
  const page = item.meta.page;
  if (page?.url !== undefined) {
    item.meta = { ...item.meta, page: { ...page, url: stripUrl(page.url) } };
  }
  const attributes = (
    item.payload as { attributes?: Record<string, unknown> } | null
  )?.attributes;
  if (attributes !== undefined && attributes !== null) {
    for (const key of ["fromUrl", "toUrl"]) {
      const value = attributes[key];
      if (typeof value === "string") attributes[key] = stripUrl(value);
    }
  }
  return item;
}

/** Test-only. */
export function resetTelemetry(): void {
  faroPromise = null;
  sent.clear();
  sentTotal = 0;
  eventsSent.clear();
}

/**
 * A game-ending error the client showed the player: a sim crash, a worker
 * failure, a desync. `type` is the error-modal heading key, so the same
 * class of crash groups together in Grafana.
 */
export function reportGameError(
  error: string,
  message: string | undefined,
  gameID: string,
  clientID: string | undefined,
  type: string,
): void {
  void initTelemetry().then((faro) => {
    if (faro === null) return;
    faro.api.pushError(new Error(error), {
      type,
      context: {
        gameID,
        clientID: clientID ?? "",
        message: message ?? "",
      },
    });
  });
}

/**
 * A graphics failure: a lost WebGL context, a failed restore, a page that
 * died mid-game. Sent as an exception so it takes the error sampling rate;
 * `message` is fixed per kind so each groups as one error in Grafana, and
 * the specifics go in `context`.
 */
export function reportGraphicsError(
  message: string,
  context: Record<string, string>,
): void {
  void initTelemetry().then((faro) => {
    if (faro === null) return;
    faro.api.pushError(new Error(message), { type: "graphics", context });
  });
}

/**
 * A summarised in-game measurement (see GameMetrics.ts): one Faro
 * measurement of the given type, with the game and client it came from as
 * its context.
 */
export function reportMeasurement(
  type: string,
  values: Record<string, number>,
  context: Record<string, string>,
): void {
  void initTelemetry().then((faro) => {
    if (faro === null) return;
    faro.api.pushMeasurement({ type, values }, { context });
  });
}

/** A named Faro event; see EVENT_RATES for the ones sampled at their own rate. */
export function reportEvent(
  name: string,
  attributes: Record<string, string>,
): void {
  void initTelemetry().then((faro) => {
    if (faro === null) return;
    faro.api.pushEvent(name, attributes);
  });
}

function environmentName(env: GameEnv): string {
  switch (env) {
    case GameEnv.Prod:
      return "prod";
    // Matches ServerEnv.gameEnvName, so browser and server signals for one
    // deployment share an environment label in Grafana.
    case GameEnv.Preprod:
      return "staging";
    default:
      return "dev";
  }
}
