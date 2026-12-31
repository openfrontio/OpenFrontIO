// The Electron desktop (Steam) shell exposes this global via a contextBridge
// preload script — see openfront-desktop's src/preload/preload.ts. The Android
// app defines it too, from its own shell script. Its mere presence is a
// reliable signal we're running inside one of those shells, since nothing
// else ever sets it; isSteamShell() below says which.
declare global {
  interface Window {
    openfrontDesktop?: unknown;
  }
}

// True inside ANY native app shell: the Electron (Steam) shell, and the
// Android app, which defines the same global with a smaller surface (no
// `steam`, `linkGate`, `presence`, `invite`, `display` or `quit`). Use it for
// what every shell shares -- no ads, the shell's own updater, a document the
// shell serves -- and isSteamShell() below for anything that goes through
// Steam.
export function isDesktopShell(): boolean {
  return typeof window !== "undefined" && window.openfrontDesktop !== undefined;
}

/**
 * True inside the Steam (Electron) shell only.
 *
 * The Steam preload exposes the `steam` namespace unconditionally, whether or
 * not a Steam client is running, so on Steam this is exactly isDesktopShell().
 * The Android shell has no `steam` key, which is what tells the two apart: it
 * signs in, pays and shows presence the way the web does, not through Steam.
 *
 * The same test SteamSDK.isOnSteam() and Payments' steamBridge() make.
 */
export function isSteamShell(): boolean {
  if (typeof window === "undefined") return false;
  const desktop = window.openfrontDesktop as { steam?: unknown } | undefined;
  return desktop?.steam !== undefined;
}

// The iOS app is a Capacitor WebView served at capacitor://<host>. Whether or not it
// also defines the desktop-shell global, the scheme (or Capacitor's own global) gives
// it away.
export function isIosAppShell(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.location.protocol === "capacitor:" ||
    (window as { Capacitor?: unknown }).Capacitor !== undefined
  );
}

// The shell's own version, distinct from the game version this client was
// built from. Narrowed locally rather than re-declaring the global -- see
// SteamSDK.ts for why (TS2717).
type VersionBridge = { version?: () => Promise<string> };

// The locale the player's Steam implies. A plain VALUE, not a function, unlike
// every other member of this bridge: the shell reads it from Steam once at
// startup and passes it into the window, so it is fixed for the window's life
// and needs no IPC round trip. That matters because the shell's own account
// gate reads it while painting its first screen.
type LocaleBridge = { steamLocale?: unknown };

/**
 * The locale Steam reports for this player, or null if it reports none.
 *
 * Null and "not on desktop" are deliberately the same answer: both mean
 * "nothing better than the browser's own locale is known", which is exactly
 * what the caller should then fall back to. Steam being absent, Steam
 * declining to answer, and running on the web are not worth distinguishing
 * here -- they lead to the same behaviour.
 *
 * Validated rather than trusted despite coming from our own shell. It arrives
 * as a process-argv string (see the shell's preload) and is about to be
 * interpolated into an asset URL by loadLanguage, so a hostile or merely
 * malformed value should not get that far. A BCP-47-shaped tag is all this
 * ever needs to be.
 */
export function desktopSteamLocale(): string | null {
  const desktop = window.openfrontDesktop as LocaleBridge | undefined;
  const locale = desktop?.steamLocale;
  if (typeof locale !== "string") return null;
  // Shape first, then BCP-47 proper. The regex alone accepts tags that are
  // well-shaped but not real -- "en-12", whose second subtag is neither a
  // region (two alpha, or three digits) nor a variant (5-8 alphanumerics, or
  // four starting with a digit). getClosestSupportedLang would then narrow it
  // to "en" on its first two characters, so a malformed value from the shell
  // would silently beat a perfectly good navigator.language.
  //
  // getCanonicalLocales throws on anything structurally invalid, which is the
  // real check; the regex stays in front of it because it is what rejects the
  // path- and identifier-shaped inputs explicitly, rather than incidentally.
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale)) return null;
  try {
    Intl.getCanonicalLocales(locale);
  } catch {
    return null;
  }
  // The ORIGINAL, not the canonicalised form: this value is matched against
  // the codes in metadata.json, and canonicalisation is free to rewrite case
  // and aliases in ways that list does not follow.
  return locale;
}

// The version label is purely cosmetic and must never block client
// initialisation. The bridge below is implemented in a different (private)
// repository, so this public repo cannot enforce that its version() call
// ever settles -- race it against a short timeout and fall back to null if
// the timeout wins. 500ms is ample for an IPC round trip.
const DESKTOP_VERSION_TIMEOUT_MS = 500;

export async function desktopVersion(): Promise<string | null> {
  const desktop = window.openfrontDesktop as VersionBridge | undefined;
  if (!desktop?.version) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), DESKTOP_VERSION_TIMEOUT_MS);
  });
  try {
    return await Promise.race([desktop.version(), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// The Android and iOS apps' build, on the bridge's `shell` next to the
// platform. Narrowed locally like VersionBridge.
type AppBuildBridge = {
  shell?: { platform?: unknown; build?: () => Promise<unknown> };
};

export type AppBuild = { platform: "android" | "ios"; build: string };

/**
 * The Android or iOS app's build: the version code on Android, the TestFlight
 * build number on iOS. The app's version can't tell builds apart (it is "1.0"
 * in every Android build), so this is what a tester quotes.
 *
 * Null on the web, on Steam (no `shell.platform`), in an app older than
 * `shell.build`, and on the same timeout as desktopVersion().
 */
export async function appBuild(): Promise<AppBuild | null> {
  const shell = (window.openfrontDesktop as AppBuildBridge | undefined)?.shell;
  const platform = shell?.platform;
  if (platform !== "android" && platform !== "ios") return null;
  if (typeof shell?.build !== "function") return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), DESKTOP_VERSION_TIMEOUT_MS);
  });
  try {
    const build = await Promise.race([shell.build(), timeout]);
    return typeof build === "string" && build.trim() !== ""
      ? { platform, build: build.trim() }
      : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The footer's version line in the apps: "v0.38.6 (Android build 8)". */
export function composeAppBuildDisplay(
  gameVersion: string,
  app: AppBuild | null,
): string {
  if (!app) return gameVersion;
  const name = app.platform === "android" ? "Android" : "iOS";
  return `${gameVersion} (${name} build ${app.build})`;
}

/**
 * Composes the version label shown in the nav bar. On Steam the game version
 * stays primary so a player's version reads the same across web and Steam,
 * with the shell version as subtext: "v0.33.1 (Steam v0.2.0)".
 */
export function composeVersionDisplay(
  gameVersion: string,
  shellVersion: string | null,
): string {
  if (!shellVersion) return gameVersion;
  const trimmed = shellVersion.trim();
  if (trimmed === "") return gameVersion;
  // Prefixed only when the value looks like a bare version. The shell reports
  // its 7-char commit on an untagged build (OPE-358), and "va1b2c3d" reads as
  // a version that does not exist. Conditional rather than dropped outright
  // so an older shell -- which always answers "0.2.0" -- still renders
  // "v0.2.0": the two repositories update on separate schedules, so both
  // shapes are live at once.
  const withV = /^\d+\.\d+\.\d+/.test(trimmed) ? `v${trimmed}` : trimmed;
  return `${gameVersion} (Steam ${withV})`;
}

export type DesktopUpdateStatus =
  | "checking"
  | "current"
  | "downloading"
  | "staged"
  | "blocked"
  | "failed";

/**
 * The update-error kinds this client knows how to reason about.
 *
 * openfront-desktop's src/main/update/state.ts (`UpdateErrorKind`) is the
 * SOURCE OF TRUTH -- the shell produces these values and this client only
 * consumes them. The two repositories cannot import from each other, so this
 * must track that one by hand, the same arrangement multiplayerAllowed below
 * already relies on.
 */
export type DesktopUpdateErrorKind = "network" | "refused" | "verify" | "parse";

/**
 * A `kind` as it actually arrives over IPC.
 *
 * Deliberately permissive rather than the closed union above. The shell ships
 * in the Steam depot and updates on Steam's schedule while this client updates
 * at runtime, so running against a shell NEWER than the client is ordinary --
 * and such a shell may classify a failure into a kind this client has never
 * heard of.
 *
 * Typing the wire value as the closed union would be a lie about data we do
 * not control, and TypeScript would then narrow the unrecognised branch of
 * multiplayerAllowed to `never` and treat it as dead code -- which is exactly
 * the branch that has to exist. `(string & {})` admits any string while
 * keeping editor completion for the four known literals.
 */
export type DesktopUpdateErrorKindWire = DesktopUpdateErrorKind | (string & {});

export interface DesktopUpdateState {
  status: DesktopUpdateStatus;
  bytes: number;
  total: number;
  error?: { kind: DesktopUpdateErrorKindWire; message: string };
}

export interface DesktopUpdateBridge {
  subscribe: (cb: (state: DesktopUpdateState) => void) => () => void;
  apply: () => Promise<void>;
  retry: () => Promise<void>;
  setInGame?: (inGame: boolean) => Promise<void>;
}

// Narrowed locally rather than re-declaring the global -- see the note on
// VersionBridge above for why (TS2717).
type UpdateBridgeHolder = { update?: DesktopUpdateBridge };

/**
 * The shell's runtime-update bridge, or null when it is unavailable -- on the
 * web, and on any desktop shell older than the one that introduced it.
 *
 * Returning null rather than throwing is the contract: the shell ships in the
 * Steam depot and updates on Steam's schedule, while this client updates at
 * runtime, so a client newer than its shell is an ordinary situation and must
 * degrade rather than break.
 */
export function desktopUpdate(): DesktopUpdateBridge | null {
  if (typeof window === "undefined") return null;
  const desktop = window.openfrontDesktop as UpdateBridgeHolder | undefined;
  return desktop?.update ?? null;
}

let __updateState: DesktopUpdateState | null = null;

/**
 * The shell's current update state, or null before the first one has been
 * published -- always the case on the web, where there is no bridge at all.
 *
 * This exists for the same reason getDesktopSessionState() does in Auth.ts,
 * and it fixes the mirror-image bug (OPE-396). The bridge replays its current
 * state to every new subscriber SYNCHRONOUSLY, so DesktopStatusBar -- the one
 * subscriber, and therefore the one publisher of `desktop-update-state` --
 * dispatches during its own upgrade. <game-mode-selector> cannot exist yet at
 * that moment: it is rendered by <play-page> on a Lit microtask, which cannot
 * run until module evaluation has already finished. The dispatch is one-shot,
 * so a component that mounts afterwards never hears it and gates on null.
 *
 * That costs nothing on a cold launch (the updater is still `checking`, and
 * every later state arrives as an ordinary change event), and everything when
 * the renderer loads a document while the updater ALREADY holds `staged` --
 * the host navigating to the next lobby, a post-purchase refresh, a failed
 * apply(). There the replay was the only delivery, so the bar correctly reads
 * "Update ready" while the gate silently never applies.
 *
 * Seeding at the consumer rather than re-dispatching later at the publisher:
 * a second dispatch would only move the race to whoever mounts after IT.
 */
export function getDesktopUpdateState(): DesktopUpdateState | null {
  return __updateState;
}

/**
 * Caches `state` and broadcasts it, so entry-point components can gate
 * without each opening its own subscription to the bridge. Mirrors Auth.ts's
 * setSessionState: cache first, then dispatch, so a listener that reads the
 * accessor during the event sees the value it was just handed.
 *
 * Only DesktopStatusBar calls this -- it owns the bridge subscription.
 */
export function publishDesktopUpdateState(state: DesktopUpdateState): void {
  __updateState = state;
  document.dispatchEvent(
    new CustomEvent("desktop-update-state", { detail: state }),
  );
}

/**
 * Whether multiplayer should be available in a given update state.
 *
 * Gate when the player has a remedy, not merely when there is a problem:
 * downloading -> wait, staged -> reload. `blocked` means the shell is too old
 * and only a Steam depot push fixes it, so gating there would lock a paying
 * player out for hours with no action available.
 *
 * `failed` is not one case but four, and the remedy rule splits them:
 *
 *   - `network` -- transient. Retry may genuinely work. GATE.
 *   - `verify`  -- the CDN's bytes did not match the descriptor's sha256:
 *                  either corruption at an edge or something worse. Retry is a
 *                  real remedy, AND we know for certain a newer version exists,
 *                  because we successfully parsed the descriptor naming it. A
 *                  client sitting on a known-stale version with a working
 *                  remedy is the strongest case for gating there is. GATE.
 *   - `refused` -- our OWN Cloudflare WAF answering 403 (OPE-192).
 *   - `parse`   -- a descriptor from our own server that we could not read.
 *
 * The last two are deterministic and entirely server-side: no player-side
 * action changes the outcome, so Retry re-runs the identical failure. Gating
 * them locks the player out while showing a button that provably cannot help,
 * which is the same punishment-without-recourse `blocked` avoids. DO NOT GATE.
 *
 * Takes the whole state rather than the bare status because the error kind is
 * load-bearing in that decision.
 *
 * This mirrors multiplayerAllowed in openfront-desktop's
 * src/main/update/state.ts. The two repositories cannot import from each other;
 * if you change the rule, change it in both. Both are covered by tests
 * asserting all four error kinds.
 *
 * The one place the two DELIBERATELY differ is the unrecognised-kind branch
 * below, which has no counterpart in the shell. The asymmetry follows from
 * which direction the values travel: THE CLIENT MAY RECEIVE FROM A NEWER
 * SHELL, BUT THE SHELL CANNOT RECEIVE FROM A NEWER CLIENT. The shell only
 * ever classifies errors it raised itself, against a closed union, so an
 * unrecognised kind is unreachable there by construction. Do not "restore
 * symmetry" by deleting the branch here.
 */
export function multiplayerAllowed(state: DesktopUpdateState): boolean {
  const { status } = state;
  if (status === "current" || status === "checking" || status === "blocked") {
    return true;
  }
  if (status === "failed") {
    return failedAllowsMultiplayer(state.error?.kind);
  }
  // downloading (wait) and staged (reload) both have a real remedy.
  return false;
}

/**
 * The `failed` half of the rule above, as an ALLOW-LIST.
 *
 * It was previously a deny-list (`kind !== "network" && kind !== "verify"`),
 * which meant anything unrecognised fell through to ungated. Two problems with
 * that, and they are the reason for OPE-194:
 *
 *   1. It answered "I don't know what went wrong" with "then play on". For the
 *      one safety property this subsystem exists to provide, the default
 *      belongs the other way round.
 *   2. A typo on either side of that comparison -- "NETWORK", "verify " --
 *      compiled cleanly and silently ungated multiplayer. A one-character
 *      mistake became a safety hole with no compile error.
 *
 * Written as an explicit switch rather than a set lookup so each kind states
 * its own reason next to it.
 *
 * Note this switch is NOT exhaustiveness-checked, and cannot be: `kind` is the
 * permissive wire type, so a new member added to DesktopUpdateErrorKind and
 * left uncased here is not a compile error. It falls to `default` and gates,
 * which is the safe answer but a silent one. Adding a kind means adding a case
 * here deliberately.
 */
function failedAllowsMultiplayer(
  kind: DesktopUpdateErrorKindWire | undefined,
): boolean {
  switch (kind) {
    // `error` is optional on DesktopUpdateState, so a malformed `failed` state
    // can carry no kind at all. Every shell emit site classifies before
    // emitting, so this is unreachable from a real shell rather than a
    // forward-compatibility case -- unlike the default branch below, this is
    // absence of evidence, not evidence we cannot read. Kept ungated, which is
    // the pre-existing deliberate behaviour: an entirely unclassified failure
    // should not lock a player out.
    case undefined:
      return true;
    // Deterministic and entirely server-side: Retry re-runs the identical
    // failure, so gating is punishment without recourse.
    case "refused":
    case "parse":
      return true;
    // Retry is a real remedy, so gating buys something.
    case "network":
    case "verify":
      return false;
    // A kind from a shell newer than this client. The shell decided this
    // failure was worth naming and we cannot read the name -- so we cannot
    // reason about whether the player has a remedy. Fail safe: gate.
    //
    // This branch is reachable only because DesktopUpdateErrorKindWire is
    // permissive. Narrowing that type to the closed union would make this
    // `never` and delete the safety net.
    default:
      return false;
  }
}

export type DesktopSessionStatus =
  | "unknown" // the first sign-in attempt is still in flight
  | "signed-in"
  | "retrying" // the player pressed Retry and it has not settled
  | "signed-out";

/**
 * Why the shell has no session. Each maps to its own player-facing message,
 * because they are not equally actionable -- `steam-wedged` is the one with a
 * one-step fix (restart Steam), and it is the one we used to say nothing about.
 */
export type SessionFailureKind =
  | "steam-unavailable" // no Steam client running, or no native addon
  | "steam-wedged" // the web-api ticket timed out -- restart Steam
  | "steam-error" // the native ticket call threw for some other reason
  | "steam-ticket-rejected" // /auth/steam 401: Steam refused the ticket
  | "steam-backend" // /auth/steam 5xx: Steam's backend, not the player
  | "network" // the request never completed
  | "needs-account"; // the shell won't mint a ticket until the gate is answered

export interface DesktopSessionState {
  status: DesktopSessionStatus;
  reason?: SessionFailureKind;
}

/**
 * Whether multiplayer should be available in a given session state.
 *
 * This DELIBERATELY diverges from multiplayerAllowed's governing rule above
 * ("gate when there is a remedy, not merely when there is a problem"), and the
 * divergence is the point:
 *
 * With updates, declining to gate still lets the player play -- gating is a
 * cost we impose to keep them in sync. With a missing session, declining to
 * gate does NOT let them play. Worker.ts closes the socket on any first join
 * without a Steam-provider JWT, and Transport.ts renders that as a Turnstile
 * error the player never encountered. Gating is the only way that refusal
 * happens somewhere we can name a cause and offer Retry.
 *
 * So every signed-out reason gates, including the ones the player cannot fix.
 *
 * A null state means no Steam shell -- the web build, or the Android shell --
 * where a logged-out player passes Turnstile normally and must not be gated.
 */
export function multiplayerAllowedForSession(
  state: DesktopSessionState | null,
): boolean {
  if (state === null) return true;
  return state.status === "unknown" || state.status === "signed-in";
}

/**
 * The shell's account-linking gate, re-openable on demand.
 *
 * The desktop preload exposes `showLinkGate()`: it navigates the window to
 * the gate's re-entry variant, which mints a fresh link ticket, opens the
 * browser at the website's `#steam-link?token=...` URL, polls the ticket and
 * -- once the browser session has signed in and confirmed the link -- reloads
 * the game, whose Steam sign-in then resolves to the linked account. That is
 * the same handoff the first-launch gate uses, and it needs no return path
 * into the shell, which is why every provider login on desktop goes through
 * it (see Auth.ts) rather than an OAuth redirect: `window.location.href` in
 * the shell is `app://openfront/...`, which the API's redirect_uri allowlist
 * refuses, and the shell registers no scheme handler for a browser-completed
 * OAuth flow to come back to anyway.
 *
 * Guards on `showLinkGate` specifically -- the function actually invoked --
 * and not on a sibling like `linkGate` (the gate page's own namespace), so a
 * rename of one cannot leave a caller wired to nothing. Null on the web and
 * on a shell too old to expose it, for the same degrade-don't-break reason
 * desktopUpdate() above returns null.
 */
export interface DesktopLinkGateBridge {
  showLinkGate: () => Promise<void>;
}

export function desktopLinkGate(): DesktopLinkGateBridge | null {
  if (typeof window === "undefined") return null;
  const desktop = window.openfrontDesktop as
    | { showLinkGate?: unknown }
    | undefined;
  return typeof desktop?.showLinkGate === "function"
    ? (desktop as DesktopLinkGateBridge)
    : null;
}

export type GoogleSignInResult =
  | { status: "ok"; idToken: string }
  | { status: "cancelled" } // the player dismissed the sheet
  | { status: "error"; code: "no_account" | "unavailable" | "failed" };

/**
 * The Android shell's native Google sign-in sheet, or null where there is none:
 * the web, the Steam shell, and an Android shell older than the bridge.
 *
 * Google refuses its web OAuth redirect inside a WebView, so this is the only
 * way the Android app can get a Google ID token for the API to verify.
 *
 * The returned function never rejects. Whatever the shell hands back is
 * checked rather than trusted, like the other bridges here: a throw, a
 * malformed result or an error code this client does not know (a newer shell)
 * all become `failed`.
 */
export function desktopGoogleSignIn():
  | (() => Promise<GoogleSignInResult>)
  | null {
  if (typeof window === "undefined") return null;
  const google = (
    window.openfrontDesktop as { google?: { signIn?: unknown } } | undefined
  )?.google;
  const signIn = google?.signIn;
  if (typeof signIn !== "function") return null;
  return async () => {
    try {
      const result = (await signIn.call(google)) as {
        status?: unknown;
        idToken?: unknown;
        code?: unknown;
      } | null;
      if (
        result?.status === "ok" &&
        typeof result.idToken === "string" &&
        result.idToken !== ""
      ) {
        return { status: "ok", idToken: result.idToken };
      }
      if (result?.status === "cancelled") return { status: "cancelled" };
      if (
        result?.status === "error" &&
        (result.code === "no_account" || result.code === "unavailable")
      ) {
        return { status: "error", code: result.code };
      }
    } catch {
      // Treated as a failure below, like a malformed result.
    }
    return { status: "error", code: "failed" };
  };
}

export type AppleSignInResult =
  | {
      status: "ok";
      authorizationCode: string;
      // Apple's identity token, read for is_private_email only.
      idToken?: string;
      // This Apple ID's first authorization of our apps.
      firstTime: boolean;
    }
  | { status: "cancelled" } // the player dismissed the sheet
  | { status: "error"; code: "failed" };

/**
 * The iOS app's native Sign in with Apple sheet, or null where there is none:
 * the web (which uses Apple's popup instead), the Steam and Android shells,
 * and an iOS app older than the bridge. Its authorization code is for the
 * app's bundle id, so it goes to the API with `client: "ios"`.
 *
 * Never rejects, and checks what the shell hands back like
 * desktopGoogleSignIn: anything malformed becomes `failed`.
 */
export function desktopAppleSignIn():
  | (() => Promise<AppleSignInResult>)
  | null {
  if (typeof window === "undefined") return null;
  const apple = (
    window.openfrontDesktop as { apple?: { signIn?: unknown } } | undefined
  )?.apple;
  const signIn = apple?.signIn;
  if (typeof signIn !== "function") return null;
  return async () => {
    try {
      const result = (await signIn.call(apple)) as {
        status?: unknown;
        authorizationCode?: unknown;
        idToken?: unknown;
        firstTime?: unknown;
      } | null;
      if (
        result?.status === "ok" &&
        typeof result.authorizationCode === "string" &&
        result.authorizationCode !== ""
      ) {
        return {
          status: "ok",
          authorizationCode: result.authorizationCode,
          ...(typeof result.idToken === "string" && {
            idToken: result.idToken,
          }),
          firstTime: result.firstTime === true,
        };
      }
      if (result?.status === "cancelled") return { status: "cancelled" };
    } catch {
      // Treated as a failure below, like a malformed result.
    }
    return { status: "error", code: "failed" };
  };
}

export type DiscordSignInResult =
  // An OAuth authorization code and the PKCE verifier it was requested with,
  // for the API to exchange.
  | { status: "ok"; code: string; codeVerifier: string }
  | { status: "cancelled" } // the player backed out
  | { status: "error"; code: "failed" };

/**
 * The Android and iOS apps' native Discord sign-in, or null where there is
 * none: the web and the Steam shell (which use the redirect), and an app older
 * than the bridge.
 *
 * Inside the WebView Discord's web OAuth has no Discord session to use, so the
 * player gets a bare password page (and on iOS it fails outright). The shell
 * opens Discord outside the WebView instead and hands back the code.
 *
 * Never rejects, and checks what the shell hands back like
 * desktopGoogleSignIn: anything malformed becomes `failed`.
 */
export function desktopDiscordSignIn():
  | (() => Promise<DiscordSignInResult>)
  | null {
  if (typeof window === "undefined") return null;
  const discord = (
    window.openfrontDesktop as { discord?: { signIn?: unknown } } | undefined
  )?.discord;
  const signIn = discord?.signIn;
  if (typeof signIn !== "function") return null;
  return async () => {
    try {
      const result = (await signIn.call(discord)) as {
        status?: unknown;
        code?: unknown;
        codeVerifier?: unknown;
      } | null;
      if (
        result?.status === "ok" &&
        typeof result.code === "string" &&
        result.code !== "" &&
        typeof result.codeVerifier === "string" &&
        result.codeVerifier !== ""
      ) {
        return {
          status: "ok",
          code: result.code,
          codeVerifier: result.codeVerifier,
        };
      }
      if (result?.status === "cancelled") return { status: "cancelled" };
    } catch {
      // Treated as a failure below, like a malformed result.
    }
    return { status: "error", code: "failed" };
  };
}

export interface PlayProduct {
  productId: string;
  /** Play's formatted local price, e.g. "€1,99". Shown as is. */
  formattedPrice: string;
}

export type PlayProductsResult =
  | { status: "ok"; products: PlayProduct[] } // ids Play did not return are absent
  | { status: "error"; code: "unavailable" | "failed" };

export type PlayPurchaseResult =
  // Purchased or pending: either way the token goes to the server, which decides.
  | { status: "ok"; purchaseToken: string }
  | { status: "cancelled" }
  | {
      status: "error";
      code: "already_owned" | "unavailable" | "busy" | "failed";
    };

export type PlayUnconsumedResult =
  // Purchases Play reports as PURCHASED that the server has not consumed yet.
  | { status: "ok"; purchaseTokens: string[] }
  | { status: "error"; code: "unavailable" | "failed" };

export interface PlayBilling {
  products(productIds: string[]): Promise<PlayProductsResult>;
  // `accountId` is the player's PUBLIC id; Play stores it on the purchase so
  // the server can check the purchase belongs to the account crediting it.
  purchase(opts: {
    productId: string;
    accountId: string;
  }): Promise<PlayPurchaseResult>;
  unconsumed(): Promise<PlayUnconsumedResult>;
}

const PLAY_FAILED = { status: "error", code: "failed" } as const;

// products() and unconsumed() answer in about a second once the shell is
// connected to Play, but a connection that stalls never answers at all, and
// nothing else gives up: the store waits on the prices, and the drain on the
// list with later drains queued behind it (OPE-856). Past this they answer
// `failed`. Generous, because giving up on a slow but working Play leaves the
// player unable to buy. purchase() has no limit: Play's payment sheet stays
// up for as long as the player needs.
const PLAY_LIST_TIMEOUT_MS = 10_000;

/** What the bridge answered, or undefined if it took too long. */
async function playListAnswer(answer: unknown): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), PLAY_LIST_TIMEOUT_MS);
  });
  try {
    return await Promise.race([answer, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The Android app's Play billing bridge, or null where there is none: the web,
 * the Steam shell, and an Android app older than the bridge.
 *
 * Found by its methods, like desktopLinkGate(). The returned methods never
 * reject, and whatever the shell hands back is checked rather than trusted,
 * like desktopGoogleSignIn(): a throw, a malformed result or an error code
 * this client does not know (a newer shell) all become `failed`.
 */
export function desktopPlayBilling(): PlayBilling | null {
  if (typeof window === "undefined") return null;
  const billing = (
    window.openfrontDesktop as { playBilling?: unknown } | undefined
  )?.playBilling as
    | { products?: unknown; purchase?: unknown; unconsumed?: unknown }
    | undefined;
  const products = billing?.products;
  const purchase = billing?.purchase;
  const unconsumed = billing?.unconsumed;
  if (
    typeof products !== "function" ||
    typeof purchase !== "function" ||
    typeof unconsumed !== "function"
  ) {
    return null;
  }
  return {
    async products(productIds) {
      try {
        const result = (await playListAnswer(
          products.call(billing, productIds),
        )) as {
          status?: unknown;
          products?: unknown;
          code?: unknown;
        } | null;
        if (result?.status === "ok" && Array.isArray(result.products)) {
          return {
            status: "ok",
            products: (result.products as unknown[]).filter(
              (p): p is PlayProduct =>
                typeof p === "object" &&
                p !== null &&
                typeof (p as PlayProduct).productId === "string" &&
                (p as PlayProduct).productId !== "" &&
                typeof (p as PlayProduct).formattedPrice === "string" &&
                (p as PlayProduct).formattedPrice !== "",
            ),
          };
        }
        if (result?.status === "error" && result.code === "unavailable") {
          return { status: "error", code: "unavailable" };
        }
      } catch {
        // Treated as a failure below, like a malformed result.
      }
      return PLAY_FAILED;
    },
    async purchase(opts) {
      try {
        const result = (await purchase.call(billing, opts)) as {
          status?: unknown;
          purchaseToken?: unknown;
          code?: unknown;
        } | null;
        if (
          result?.status === "ok" &&
          typeof result.purchaseToken === "string" &&
          result.purchaseToken !== ""
        ) {
          return { status: "ok", purchaseToken: result.purchaseToken };
        }
        if (result?.status === "cancelled") return { status: "cancelled" };
        if (
          result?.status === "error" &&
          (result.code === "already_owned" ||
            result.code === "unavailable" ||
            result.code === "busy")
        ) {
          return { status: "error", code: result.code };
        }
      } catch {
        // Treated as a failure below, like a malformed result.
      }
      return PLAY_FAILED;
    },
    async unconsumed() {
      try {
        const result = (await playListAnswer(unconsumed.call(billing))) as {
          status?: unknown;
          purchaseTokens?: unknown;
          code?: unknown;
        } | null;
        if (result?.status === "ok" && Array.isArray(result.purchaseTokens)) {
          return {
            status: "ok",
            purchaseTokens: (result.purchaseTokens as unknown[]).filter(
              (t): t is string => typeof t === "string" && t !== "",
            ),
          };
        }
        if (result?.status === "error" && result.code === "unavailable") {
          return { status: "error", code: "unavailable" };
        }
      } catch {
        // Treated as a failure below, like a malformed result.
      }
      return PLAY_FAILED;
    },
  };
}

/**
 * The shell's in-app exit (OPE-402).
 *
 * The desktop window opens borderless by default since OPE-173, which removes
 * the title bar, and the menu bar is hidden — so the OS offers the player no
 * visible way out. F11 back to windowed and Alt+F4 both still work, but
 * neither is discoverable, and Steam players expect a Quit item in the game's
 * own UI regardless.
 *
 * Null on the web, on CrazyGames and on any shell older than the one that
 * introduced `quit()` (`shell.api` 4) — the same degrade-don't-break contract
 * desktopUpdate() and desktopDisplay() keep, and for the same reason: the
 * shell ships in the Steam depot on Steam's schedule while this client updates
 * at runtime, so a client newer than its shell is ordinary.
 *
 * FEATURE DETECTION ON THE METHOD, not on `shell.api` — the rule
 * desktopLinkGate() and desktopDisplay() already apply. A rename on the shell
 * side then hides the control rather than wiring a button to nothing.
 */
export interface DesktopQuitBridge {
  quit: () => Promise<void>;
}

export function desktopQuit(): DesktopQuitBridge | null {
  if (typeof window === "undefined") return null;
  const desktop = window.openfrontDesktop as { quit?: unknown } | undefined;
  return typeof desktop?.quit === "function"
    ? (desktop as DesktopQuitBridge)
    : null;
}

/**
 * Asks the shell to quit, and swallows everything.
 *
 * The invoke MAY NEVER SETTLE: the main process begins shutting down inside
 * its handler, so this renderer is usually destroyed before a reply can come
 * back. Awaiting it in a click handler would leave the caller hanging forever
 * on the success path, and an unhandled rejection on the failure one.
 *
 * There is deliberately nothing to report back. A shell that refuses to quit
 * leaves the player exactly where they were, with the window they can still
 * close by every other means; a spinner or an error toast for it would be a
 * UI for a state that has no remedy.
 */
export function requestDesktopQuit(): void {
  const bridge = desktopQuit();
  if (bridge === null) return;
  try {
    void bridge.quit().catch(() => {});
  } catch {
    // A bridge that throws synchronously rather than rejecting.
  }
}

export type WorkshopPublishResult =
  | {
      ok: true;
      itemId: string;
      /** False when an existing item for the scenario was updated. */
      created: boolean;
      /** Steam hides the item until the author accepts the Workshop agreement. */
      legalAgreementRequired: boolean;
    }
  | {
      ok: false;
      error:
        | "unavailable"
        | "invalid"
        | "query_failed"
        | "create_failed"
        | "submit_failed";
    };

/**
 * The shell's Steam Workshop bridge (OPE-905).
 *
 * publish() creates the scenario's Workshop item, or finds the one it made
 * before (by the scenario id in its metadata) and updates it. The shell
 * validates the request and answers `invalid` rather than trimming: the
 * scenario id is 8-10 alphanumerics, the title 1-128 UTF-8 bytes and not
 * blank, the description and change note at most 8000 bytes each, and the
 * preview a PNG of at most 1,000,000 bytes.
 *
 * Null on the web, on the Android shell and on any Steam shell older than the
 * one that introduced it, for the degrade-don't-break reason desktopQuit()
 * gives. FEATURE DETECTION ON THE METHOD, as there: a rename on the shell
 * side then hides the option rather than wiring it to nothing.
 */
export interface DesktopWorkshopBridge {
  publish: (request: {
    scenarioId: string;
    title: string;
    description: string;
    previewPng: Uint8Array;
    changeNote: string;
  }) => Promise<WorkshopPublishResult>;
  subscribedScenarios: () => Promise<{ itemId: string; scenarioId: string }[]>;
  /** Opens the item's page, or the Workshop home, in the Steam overlay. */
  open: (itemId?: string) => Promise<boolean>;
  /**
   * Sets the player's vote on an item (shell api 9, OPE-1035); absent from
   * older shells. Steam can't clear a vote. Resolves whether Steam took it.
   */
  vote?: (itemId: string, up: boolean) => Promise<boolean>;
}

export function desktopWorkshop(): DesktopWorkshopBridge | null {
  if (typeof window === "undefined") return null;
  const desktop = window.openfrontDesktop as
    | { workshop?: { publish?: unknown } }
    | undefined;
  return typeof desktop?.workshop?.publish === "function"
    ? (desktop.workshop as DesktopWorkshopBridge)
    : null;
}

/**
 * The Steam shell's local ownership check (`shell.api` 10): whether the Steam
 * client says this account owns an app id. The shell answers only for this
 * product's own ids (the app and its DLC); any other id is false.
 *
 * A HINT ONLY. It is the local Steam client's word, which also says yes for a
 * free weekend or a trial that the server ignores. Nothing may be unlocked or
 * granted from it: it only says when it is worth asking the server.
 *
 * Null on the web, in the Android shell and in a Steam shell older than api 10.
 * FEATURE DETECTION ON THE METHOD, not on `shell.api`, like the rest.
 */
export interface DesktopSteamOwnershipBridge {
  isSubscribedApp: (appId: number) => Promise<boolean>;
}

export function desktopSteamOwnership(): DesktopSteamOwnershipBridge | null {
  if (typeof window === "undefined") return null;
  const desktop = window.openfrontDesktop as
    | { steam?: { isSubscribedApp?: unknown } }
    | undefined;
  return typeof desktop?.steam?.isSubscribedApp === "function"
    ? (desktop.steam as DesktopSteamOwnershipBridge)
    : null;
}
