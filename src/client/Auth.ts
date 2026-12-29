import { TokenPayload, TokenPayloadSchema } from "@openfront/shared/ApiSchemas";
import { base64urlToUuid } from "@openfront/shared/Base64";
import { decodeJwt } from "jose";
import { UserSettings } from "src/client/UserSettings";
import { z } from "zod";
import { getApiBase, getAudience } from "./Api";
import { ClientEnv } from "./ClientEnv";
import type {
  DesktopSessionState,
  GoogleSignInResult,
  SessionFailureKind,
} from "./DesktopShell";
import {
  desktopDiscordSignIn,
  desktopGoogleSignIn,
  desktopLinkGate,
  isDesktopShell,
  isSteamShell,
} from "./DesktopShell";
import { gamePortal, type GamePortalName } from "./GamePortal";
import { showInGameAlert } from "./InGameModal";
import type { SteamTicketResult } from "./SteamSDK";
import { steamSDK } from "./SteamSDK";
import {
  loginBody,
  loginFailReason,
  noteEmailLoginSucceeded,
  noteLoginSucceeded,
  resolveLoginReturn,
  trackGuestSignedIn,
  trackLoginFail,
} from "./tracking/LoginTracking";
import { generateCryptoRandomUUID, translateText } from "./Utils";

export type UserAuth = { jwt: string; claims: TokenPayload } | false;

const PERSISTENT_ID_KEY = "player_persistent_id";

// A game-portal guest's refresh token. The portal runs us in a cross-site
// iframe, which never gets the refresh cookie, so the guest's token is kept
// here and sent in the /auth/refresh body instead (doPortalGuestRefresh).
const PORTAL_GUEST_TOKEN_KEY = "portal_guest_token";
// That guest's JWT subject, kept beside its token so a portal sign-in, even
// on the page a VIVERSE sign-in reloads to, can record the guest it leaves
// behind (doPortalLogin). WARNING: DO NOT EXPOSE THIS ID
const PORTAL_GUEST_SUB_KEY = "portal_guest_sub";

// Prefix for caching the active publicId returned by /users/@me keyed by
// the player's persistent ID (sub claim in JWT). Keyed by persistent ID rather
// than being a single value so signing into a different account cannot read
// the previous one's cosmetic scope (#5660).
export const PUBLIC_ID_CACHE_PREFIX = "cached_public_id_";

let __inMemoryPublicId: string | null = null;
let __inMemoryPublicIdSub: string | null = null;

let __jwt: string | null = null;
let __refreshPromise: Promise<void> | null = null;
let __expiresAt: number = 0;
// Bumped when a sign-in deliberately replaces the session (a portal account change,
// the Steam bar's Retry), so a logOut() that started before it leaves the new session
// alone when its request comes back.
let __sessionReplacements = 0;
// "unreachable": the last session exchange (/auth/refresh, a portal or a
// Steam login) got no answer that settles the session (a 5xx, 429, edge
// block, timeout or network error): the cookie is kept and the next userAuth() retries. userAuth()
// answers false either way, so this is how a caller tells "couldn't check"
// from "signed out" (see sessionUncertain). Assigned only where an exchange
// settles, never when one starts: a reader that waited on one exchange may
// read after the next has begun, and must still see the answer it waited on.
//
// A guest with no refresh cookie at all also reads as uncertain while
// /auth/refresh is unreachable: the client can't tell "no cookie" from
// "server down". Accepted: the end screen then shows Buy, whose check
// answers "unreachable" and sends (and charges) nothing.
//
// "none" until an exchange has settled (nothing known yet, e.g. before the
// first userAuth()), then "settled" (a 401, a rejection, a success or a
// logout) or "unreachable".
let __lastExchange: "none" | "settled" | "unreachable" = "none";

let __sessionState: DesktopSessionState = { status: "unknown" };

/**
 * The shell's current session state. Exported for components that mount after
 * the first transition has already been published, so they are not left blank
 * waiting for the next change -- the same reason the update bridge delivers
 * its current state on subscribe.
 */
export function getDesktopSessionState(): DesktopSessionState {
  return __sessionState;
}

function setSessionState(state: DesktopSessionState): void {
  __sessionState = state;
  document.dispatchEvent(
    new CustomEvent("desktop-session-state", { detail: state }),
  );
}

// On the desktop shell a provider login cannot be an OAuth redirect: the
// redirect_uri would be this window's own `app://openfront/...` URL, which
// the API's allowlist refuses (rightly -- the shell registers no scheme
// handler, so a browser-completed OAuth flow would have nowhere to return
// to). The player used to get a browser tab showing a bare JSON 400.
//
// Instead the shell's account-linking gate is re-opened (see
// DesktopShell.ts's desktopLinkGate): it sends the browser to the website
// with a link ticket, the player signs in THERE -- with Discord, Google or
// email, the choice is made on the website, not by which button was clicked
// here -- and confirms linking that account to their Steam account, and the
// shell reloads the game into it. The one thing this cannot do is merge a
// Steam account that already has its own progress into a web account (the
// server refuses that as `steam_has_progress`, and the website says so);
// that is the same rule the first-launch gate lives under.
//
// Returns true whenever this is the Steam shell at all -- the caller must
// not build the redirect there under any circumstances -- and false on the
// web and in the Android shell, which is served at the site's own origin, so
// the redirect comes back to it as it does in a browser.
//
// A shell that exists but has no callable showLinkGate is a real case, not a
// hypothetical: this client updates at runtime while the shell ships in the
// Steam depot and updates on Steam's schedule, so a client newer than its
// shell is ordinary. Falling through to the redirect there would be the
// original bug (a browser tab showing a JSON 400) on exactly the shells that
// cannot be fixed from this side, so that case says what to do instead.
function startDesktopLinkFlow(): boolean {
  const gate = desktopLinkGate();
  if (gate !== null) {
    // An IPC round trip to the Electron main process, so it can genuinely
    // reject (no window, a main-process throw); log rather than surface as a
    // button that silently does nothing.
    gate.showLinkGate().catch((err) => {
      console.error("Failed to open the desktop link flow", err);
    });
    return true;
  }
  if (isSteamShell()) {
    void showInGameAlert(
      translateText("account_modal.desktop_login_needs_update"),
    );
    return true;
  }
  return false;
}

export async function discordLogin(): Promise<void> {
  if (startDesktopLinkFlow()) return;
  // The Android and iOS apps' native sign-in, where the app has it (see
  // desktopDiscordSignIn); an app without it keeps the redirect below.
  const signIn = desktopDiscordSignIn();
  if (signIn !== null) {
    const result = await signIn();
    if (result.status === "ok") {
      await discordCodeLogin(result.code, result.codeVerifier);
    } else if (result.status === "error") {
      trackLoginFail("error");
      void showInGameAlert(
        translateText("account_modal.discord_sign_in_failed"),
      );
    } else {
      trackLoginFail("cancelled");
    }
    return;
  }
  const redirectUri = encodeURIComponent(window.location.href);
  // report_new_account: the callback adds new_account to the hash, which
  // resolveLoginReturn reads and strips at page load.
  window.location.href = `${getApiBase()}/auth/login/discord?redirect_uri=${redirectUri}&report_new_account=1`;
}

async function discordCodeLogin(
  code: string,
  codeVerifier: string,
): Promise<void> {
  try {
    const response = await fetch(`${getApiBase()}/auth/discord`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, codeVerifier }),
      credentials: "include",
    });
    if (response.ok) {
      noteLoginSucceeded(await loginBody(response));
      // The response set the refresh cookie, as for Google's native sheet.
      window.location.reload();
      return;
    }
    console.error("Discord sign-in failed", response.status);
    const body = await response.json().catch(() => null);
    trackLoginFail(loginFailReason(response.status, body));
    void showInGameAlert(
      translateText(
        response.status === 409 &&
          (body as { reason?: unknown } | null)?.reason === "email_exists"
          ? "account_modal.login_email_exists"
          : "account_modal.discord_sign_in_failed",
      ),
    );
  } catch (e) {
    console.warn("Discord sign-in failed", e);
    trackLoginFail("error");
    void showInGameAlert(translateText("account_modal.discord_sign_in_failed"));
  }
}

export async function googleLogin(): Promise<void> {
  if (startDesktopLinkFlow()) return;
  // Past the Steam shell, so this is the Android app.
  if (isDesktopShell()) {
    const idToken = await androidGoogleIdToken();
    if (idToken !== null) await googleIdTokenLogin(idToken);
    return;
  }
  const redirectUri = encodeURIComponent(window.location.href);
  window.location.href = `${getApiBase()}/auth/login/google?redirect_uri=${redirectUri}&report_new_account=1`;
}

/**
 * The Android app's Google sign-in for a guest buying a pack (OPE-1228): the
 * session moves to the Google account in place, without googleLogin's
 * reload, so the purchase can go on for it. Main re-reads the profile on
 * "session-signed-in". False when there is no new session: the sheet was
 * dismissed, or the player has been told why it failed.
 */
export async function googleSignInInPlace(): Promise<boolean> {
  const idToken = await androidGoogleIdToken();
  return idToken !== null && (await googleIdTokenLogin(idToken, false));
}

const GOOGLE_SIGN_IN_ERROR_KEYS: Record<
  Extract<GoogleSignInResult, { status: "error" }>["code"],
  string
> = {
  no_account: "account_modal.google_sign_in_no_account",
  unavailable: "account_modal.google_sign_in_unavailable",
  failed: "account_modal.google_sign_in_failed",
};

// Google refuses its web OAuth redirect inside a WebView, so in the Android
// app both Google buttons get their ID token from the shell's native sheet.
// Resolves to null once the player has been told why there is none; a
// dismissed sheet needs no telling.
//
// A shell without the sheet is ordinary, not hypothetical: this client updates
// at runtime while the shell updates through the Play Store. Sending it to the
// redirect would only show Google's error page, so it is told to update.
async function androidGoogleIdToken(): Promise<string | null> {
  const signIn = desktopGoogleSignIn();
  if (signIn === null) {
    trackLoginFail("error");
    void showInGameAlert(
      translateText("account_modal.google_sign_in_needs_update"),
    );
    return null;
  }
  const result = await signIn();
  if (result.status === "ok") return result.idToken;
  if (result.status === "error") {
    trackLoginFail("error");
    void showInGameAlert(translateText(GOOGLE_SIGN_IN_ERROR_KEYS[result.code]));
  } else {
    trackLoginFail("cancelled");
  }
  return null;
}

async function googleIdTokenLogin(
  idToken: string,
  reload: boolean = true,
): Promise<boolean> {
  try {
    const response = await fetch(`${getApiBase()}/auth/google`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken }),
      credentials: "include",
      // A purchase waits on this one (googleSignInInPlace): never forever.
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      noteLoginSucceeded(await loginBody(response));
      // The response set the refresh cookie, so the page now boots signed in
      // exactly as it does on return from the web redirect (and as the
      // magic-link login does after its exchange).
      if (reload) {
        window.location.reload();
        return true;
      }
      // In place, as a portal sign-in is: the next exchange spends that
      // cookie, so it is the new account's session.
      const auth = await reauthAfterPortalChange();
      document.dispatchEvent(new CustomEvent("session-signed-in"));
      if (auth === false) {
        void showInGameAlert(
          translateText("account_modal.google_sign_in_failed"),
        );
        return false;
      }
      // What the reloaded page would have sent: login_complete, as the new
      // account.
      resolveLoginReturn()();
      return true;
    }
    console.error("Google sign-in failed", response.status);
    const body = await response.json().catch(() => null);
    trackLoginFail(loginFailReason(response.status, body));
    void showInGameAlert(
      translateText(
        response.status === 409 &&
          (body as { reason?: unknown } | null)?.reason === "email_exists"
          ? "account_modal.login_email_exists"
          : "account_modal.google_sign_in_failed",
      ),
    );
  } catch (e) {
    console.warn("Google sign-in failed", e);
    trackLoginFail("error");
    void showInGameAlert(translateText("account_modal.google_sign_in_failed"));
  }
  return false;
}

// Where Steam's sign-in returns the player: this page. The API returns only
// to the site's https pages, so the iOS app, whose page is
// capacitor://openfront.io/..., sends the site's address with the page's
// hash instead. The app loads that address back in itself, and the hash
// brings the player back to the modal that started (see LinkResult).
function steamReturnUrl(): string {
  const { protocol, href, hash } = window.location;
  if (protocol === "http:" || protocol === "https:") return href;
  return `${ClientEnv.shareBase()}${hash}`;
}

// "Sign in through Steam" (OPE-115). The web-only way into an account whose
// only identity is Steam, which before this had no way into the website at all.
//
// Deliberately NOT routed through startDesktopLinkFlow, unlike the two above.
// Inside the shell the player is already signed in through the native Steam
// ticket (doSteamLogin), so a Steam sign-in button there is redundant rather
// than broken -- the caller hides it on the desktop shell instead. Keeping the
// guard out of here means the function does exactly one thing.
export function steamLogin() {
  const redirectUri = encodeURIComponent(steamReturnUrl());
  window.location.href = `${getApiBase()}/auth/login/steam?redirect_uri=${redirectUri}&report_new_account=1`;
}

// The website's account-settings page, for the desktop shell to open in the
// browser. Never from window.location, which is app://openfront in the shell.
//
// The precedence this used to spell out for itself -- siteOrigin() (NOT
// serverHttpBase(), which answers with whichever game server the API's list
// picked, a deployment host with no website on it), then the audience with the
// same localhost:9000 special case as the shell's own siteUrlForAudience
// (openfront-desktop's linkApi.ts) -- is now ClientEnv.shareOrigin(), which is
// that same question asked by every outbound link in the client. See
// deriveShareOrigin.
function desktopWebAccountSettingsUrl(): string {
  return `${ClientEnv.shareOrigin()}/#modal=account-settings`;
}

// Link a Google account to the currently logged-in player. Unlike login this is
// an authenticated request, so we fetch the Google authorize URL with the
// Bearer token (a top-level navigation can't carry it) and then navigate to it.
// Returns false if the user isn't logged in or the request fails.
//
// On the desktop shell the OAuth redirect is impossible for the reason
// startDesktopLinkFlow gives, and the link flow is no substitute here: the
// button is only ever shown to an account that is already linked (Discord or
// email primary), and redeeming a link ticket against an account that already
// holds this Steam identity is an idempotent no-op -- it attaches nothing. So
// the shell opens the website's account settings in the browser instead, where
// the same button runs the real OAuth flow. The player signs in there with the
// account they use here; the copy on the button says as much.
//
// The Android app links with the native sheet instead (see
// androidGoogleIdToken), and reports the outcome itself.
export async function linkGoogle(): Promise<boolean> {
  if (isSteamShell()) {
    // Routed to the system browser by the shell's window-open policy
    // (openfront-desktop's navigationPolicy.ts), like every https link.
    window.open(
      desktopWebAccountSettingsUrl(),
      "_blank",
      "noopener,noreferrer",
    );
    return true;
  }
  const authHeader = await getAuthHeader();
  if (authHeader === "") return false;
  if (isDesktopShell()) {
    const idToken = await androidGoogleIdToken();
    if (idToken !== null) await linkGoogleIdToken(authHeader, idToken);
    return true;
  }
  const redirectUri = encodeURIComponent(window.location.href);
  try {
    const response = await fetch(
      `${getApiBase()}/auth/link/google?redirect_uri=${redirectUri}`,
      {
        headers: { Authorization: authHeader },
        credentials: "include",
      },
    );
    if (!response.ok) {
      console.error("Failed to start Google link", response);
      return false;
    }
    const { url } = await response.json();
    if (typeof url !== "string") return false;
    window.location.href = url;
    return true;
  } catch (e) {
    console.warn("Failed to start Google link", e);
    return false;
  }
}

async function linkGoogleIdToken(
  authHeader: string,
  idToken: string,
): Promise<void> {
  try {
    const response = await fetch(`${getApiBase()}/auth/google/link`, {
      method: "POST",
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ idToken }),
    });
    if (response.ok) {
      // Come back the way the web link flow does: a fresh page carrying
      // `link=google`, which consumeLinkResult announces. Every surface then
      // renders the linked account, including those that only read
      // /users/@me when they open.
      const params = new URLSearchParams(window.location.hash.slice(1));
      params.set("link", "google");
      history.replaceState(null, "", `#${params}`);
      window.location.reload();
      return;
    }
    console.error("Google link failed", response.status);
    const body = await response.json().catch(() => null);
    void showInGameAlert(
      translateText(
        response.status === 409 &&
          (body as { reason?: unknown } | null)?.reason === "already_linked"
          ? "account_modal.link_google_already_linked"
          : "account_modal.link_google_error",
      ),
    );
  } catch (e) {
    console.warn("Google link failed", e);
    void showInGameAlert(translateText("account_modal.link_google_error"));
  }
}

// Link a Steam account to the currently logged-in player (OPE-115). Same shape
// as linkGoogle: an authenticated fetch for the authorize URL (a top-level
// navigation can't carry the Bearer token), then navigate to it.
//
// THE LINK THIS STARTS IS PERMANENT. Steam recommends that users cannot
// self-unlink Steam from an external account, so there is no unlink action
// anywhere in the client and a mistake can only be undone by support. The
// caller must show that warning before the click; afterwards is too late.
//
// No desktop branch, unlike linkGoogle. A shell player already holds the Steam
// identity through the native ticket, so this button is not shown there.
export async function linkSteam(): Promise<boolean> {
  const authHeader = await getAuthHeader();
  if (authHeader === "") return false;
  const redirectUri = encodeURIComponent(steamReturnUrl());
  try {
    const response = await fetch(
      `${getApiBase()}/auth/link/steam?redirect_uri=${redirectUri}`,
      {
        headers: { Authorization: authHeader },
        credentials: "include",
      },
    );
    if (!response.ok) {
      console.error("Failed to start Steam link", response);
      return false;
    }
    const { url } = await response.json();
    if (typeof url !== "string") return false;
    window.location.href = url;
    return true;
  } catch (e) {
    console.warn("Failed to start Steam link", e);
    return false;
  }
}

export type TokenLoginResult =
  | { status: "success"; email: string }
  // A 400 is final: the token was invalid, expired, or already consumed.
  // Retrying it is pointless.
  | { status: "failed"; code: "consumed" | "expired" | "invalid" }
  // A network hiccup or non-400 error — worth retrying.
  | { status: "retry" };

export async function tempTokenLogin(token: string): Promise<TokenLoginResult> {
  let response: Response;
  try {
    response = await fetch(
      `${getApiBase()}/auth/login/token?login-token=${token}`,
      {
        credentials: "include",
      },
    );
  } catch (e) {
    console.warn("Token login request failed", e);
    return { status: "retry" };
  }
  if (response.status === 400) {
    const body = await response.json().catch(() => null);
    const code =
      body?.code === "consumed" ||
      body?.code === "expired" ||
      body?.code === "invalid"
        ? body.code
        : "invalid";
    return { status: "failed", code };
  }
  // A permanent client error (anything but the rate-limit 429) can't be
  // fixed by asking again with the same token — only 429 and a transient
  // server/network failure are worth retrying.
  if (
    response.status >= 400 &&
    response.status < 500 &&
    response.status !== 429
  ) {
    console.error("Token login failed with a permanent client error", response);
    return { status: "failed", code: "invalid" };
  }
  if (response.status !== 200) {
    console.warn("Token login failed", response);
    return { status: "retry" };
  }
  const body = await response.json().catch(() => null);
  const email = (body as { email?: unknown } | null)?.email;
  if (typeof email !== "string") {
    console.error("Token login succeeded but response had no email", body);
    return { status: "retry" };
  }
  noteEmailLoginSucceeded(body);
  return { status: "success", email };
}

export async function getAuthHeader(): Promise<string> {
  const userAuthResult = await userAuth();
  if (!userAuthResult) return "";
  const { jwt } = userAuthResult;
  return `Bearer ${jwt}`;
}

// The cached bearer header, read synchronously: never refreshes, never logs and
// never signs out. "" when there is no cached JWT or it is within 30 seconds of
// expiry. For fire-and-forget callers (analytics) that must not wait. The
// margin is smaller than userAuth's 3-minute refresh window because nothing
// refreshes for these callers: the server checks the token anyway, and one
// that has just expired only reads as signed out.
export function peekAuthHeader(): string {
  if (!__jwt || Date.now() >= __expiresAt - 30 * 1000) return "";
  return `Bearer ${__jwt}`;
}

export async function logOut(allSessions: boolean = false): Promise<boolean> {
  const replacements = __sessionReplacements;
  try {
    const response = await fetch(
      getApiBase() + (allSessions ? "/auth/revoke" : "/auth/logout"),
      {
        method: "POST",
        credentials: "include",
        signal: AbortSignal.timeout(10_000),
      },
    );

    if (response.ok === false) {
      console.warn("Logout failed", response);
      return false;
    }

    return true;
  } catch (e) {
    console.warn("Logout failed", e);
    return false;
  } finally {
    // The request carried the old session's cookie, so a session installed while it
    // was in flight is still good: only the one this logout was for is cleared.
    if (replacements === __sessionReplacements) clearLocalSession();
  }
}

// Drop all client-side auth state without calling the API. Used after account
// deletion (DELETE /users/@me), where the server has already revoked every
// session and cleared the refresh cookie, so /auth/logout must not be called.
// Announce a logout that nothing asked for. Consumers holding account state
// can't infer it: every failing call just resolves false, which is also what a
// transient network error looks like. Dispatched from clearLocalSession so it
// covers all of them — an expired refresh token, a JWT issued for another
// origin, a 401 on any endpoint — rather than the one branch that prompted it.
//
// Distinct from userMeResponse, which Main dispatches: account state lives
// partly outside that event (the nav button's imperative avatar and its cached
// profile, window.adsEnabled), so Main answers this by running the same
// no-session path it runs at startup, which broadcasts userMeResponse itself.
function announceLoggedOut(): void {
  document.dispatchEvent(
    new CustomEvent("session-cleared", { bubbles: true, cancelable: true }),
  );
}

export function clearLocalSession(): void {
  const hadSession = __jwt !== null;
  __jwt = null;
  __lastExchange = "settled";
  updateUserSettingsForJwt(null);
  localStorage.removeItem(PERSISTENT_ID_KEY);
  // Switch cosmetics back to the logged-out scope (via updateUserSettingsForJwt).
  // The player's own selections stay stored under their publicId and are restored
  // on the next login (#4955, #5660).
  // Keep the desktop bar's session state in sync: without this, a 401-driven
  // logOut() (or any other clearLocalSession caller) leaves __sessionState at
  // "signed-in" with no JWT behind it, so the bar hides and multiplayer
  // unlocks with nothing backing it until the next join self-heals it.
  // Guarded to Steam only -- web/portals have no bar and no session-gating
  // to desync. Skipped while a retry is legitimately in flight (status
  // "retrying"): retrySteamSignIn already owns that transition end-to-end via
  // its own userAuth() call, and this must not race ahead of it with a stale
  // state that the retry is about to overwrite anyway.
  //
  // Scoped to "signed-in" ONLY. The job here is narrow: a session was just
  // dropped, so a state still claiming "signed-in" is now a lie and must be
  // downgraded. "unknown" is the right downgrade rather than a failure reason
  // -- logOut() runs on ANY 401, on key rotation, and on an iss/aud claim
  // mismatch, none of which mean Steam sign-in failed, and asserting a Steam
  // error for those would gate multiplayer over an unrelated auth event.
  //
  // Every other status must survive untouched. A diagnosed
  // {signed-out, steam-*} is the whole point of this feature, and getAuthHeader
  // returns "" once signed out, so an authenticated call still fires and still
  // 401s -- which reaches logOut() from any of Api.ts's call sites. Resetting
  // there would un-gate multiplayer and hide the bar, handing the player back
  // the raw Turnstile error. "retrying" must survive for the same reason:
  // retrySteamSignIn owns that transition end to end.
  if (steamSDK.isOnSteam() && __sessionState.status === "signed-in") {
    setSessionState({ status: "unknown" });
  }
  if (hadSession) announceLoggedOut();
}

/**
 * True when userAuth() last answered false only because the last session
 * exchange got no settling answer: /auth/refresh, a portal login
 * (/auth/<portal>) or a Steam login (/auth/steam, or a Steam ticket the shell
 * couldn't get for any reason but needs-account or ticket-rejected: a timeout,
 * an error, Steam unavailable, our API unreachable). The session may well still
 * be valid. Only a definite refusal means signed out: a 401, or a Steam
 * needs-account or ticket-rejected. Any other failure (a 5xx, 429, 400, 403
 * edge block, timeout or network error) counts as "couldn't check", the rule
 * /auth/refresh already followed. It changes only when an exchange
 * settles (a 401, a rejection or a success sets it false) or on a logout,
 * never when one starts, so a reader of one exchange isn't answered by the
 * next one still in flight. For callers
 * where calling a signed-in player signed out costs them something (the end
 * screen's Buy, whose sign-in leaves the game); every other caller is
 * unaffected.
 */
export function sessionUncertain(): boolean {
  return __lastExchange === "unreachable";
}

/**
 * True when "signed out" is already settled: no token in memory and the last
 * session exchange answered (a 401, a declined Steam ticket, a logout) rather
 * than going unanswered. Lets a caller that only needs to know skip
 * userAuth(), whose refresh with no token is a guaranteed 401 and a logout
 * for a guest. False before any exchange has settled (nothing is known yet)
 * and while one is in flight: a portal reauth or a Steam retry drops the
 * token before exchanging again, and until that answers nothing is settled.
 */
export function knownSignedOut(): boolean {
  return __jwt === null && __lastExchange === "settled" && !exchangeInFlight();
}

// A refresh, a portal reauth or a Steam sign-in retry not yet answered. The
// latter two are declared below, with the functions that run them.
function exchangeInFlight(): boolean {
  return (
    __refreshPromise !== null ||
    __reauthPromise !== null ||
    __steamRetryPromise !== null
  );
}

export async function isLoggedIn(): Promise<boolean> {
  const userAuthResult = await userAuth();
  return userAuthResult !== false;
}

// True when the in-memory session still belongs to the given player. Lets
// callers of authenticated endpoints discard a response that arrived after a
// logout or session change invalidated the request's session.
//
// `sub` is the dashed UUID TokenPayloadSchema transforms the claim into --
// what every caller holds -- while the JWT carries the base64url form, so the
// two have to be brought to the same encoding before comparing. Converting
// here rather than at the call sites means no caller has to know which
// encoding this wants.
export function isSessionActive(sub: string): boolean {
  if (__jwt === null) return false;
  try {
    const raw = decodeJwt(__jwt).sub;
    if (raw === undefined) return false;
    // Throws on a subject that is not a base64url UUID, which the catch
    // below answers the same way as an undecodable JWT: not this session.
    return base64urlToUuid(raw) === sub;
  } catch {
    return false;
  }
}

/**
 * True when a session exists and it isn't `sub`'s: another account is
 * signed in. No session at all (signed out, or a refresh that failed for
 * now: a 5xx or a timeout drops the token without ending the session) says
 * nothing about whose it is, so it's false.
 */
export function isOtherSession(sub: string): boolean {
  return __jwt !== null && !isSessionActive(sub);
}

/** The session's subject (the JWT `sub`, as a UUID): null with no token. */
export function currentSessionSub(): string | null {
  return __jwt === null ? null : sessionSubOf(__jwt);
}

/** A token's subject, as a UUID: null when it can't be read. */
export function sessionSubOf(jwt: string): string | null {
  try {
    const raw = decodeJwt(jwt).sub;
    return raw === undefined ? null : base64urlToUuid(raw);
  } catch {
    return null;
  }
}

export async function userAuth(
  shouldRefresh: boolean = true,
): Promise<UserAuth> {
  try {
    const jwt = __jwt;
    if (!jwt) {
      if (!shouldRefresh) {
        console.warn("No JWT found and shouldRefresh is false");
        return false;
      }
      console.log("No JWT found");
      await refreshJwt();
      return userAuth(false);
    }

    // Verify the JWT (requires browser support)
    // const jwks = createRemoteJWKSet(
    //   new URL(getApiBase() + "/.well-known/jwks.json"),
    // );
    // const { payload, protectedHeader } = await jwtVerify(token, jwks, {
    //   issuer: getApiBase(),
    //   audience: getAudience(),
    // });

    const payload = decodeJwt(jwt);
    const { iss, aud } = payload;

    if (iss !== getApiBase()) {
      // JWT was not issued by the correct server
      console.error('unexpected "iss" claim value');
      void logOut();
      return false;
    }
    const myAud = getAudience();
    if (myAud !== "localhost" && aud !== myAud) {
      // JWT was not issued for this website
      console.error('unexpected "aud" claim value');
      void logOut();
      return false;
    }
    if (Date.now() >= __expiresAt - 3 * 60 * 1000) {
      console.log("jwt expired or about to expire");
      if (!shouldRefresh) {
        console.warn("jwt expired and shouldRefresh is false");
        return false;
      }
      await refreshJwt();

      // Try to get login info again after refreshing
      return userAuth(false);
    }

    const result = TokenPayloadSchema.safeParse(payload);
    if (!result.success) {
      const error = z.prettifyError(result.error);
      console.error("Invalid payload", error);
      updateUserSettingsForJwt(null);
      return false;
    }

    const claims = result.data;
    updateUserSettingsForJwt(jwt);
    return { jwt, claims };
  } catch (e) {
    console.error("isLoggedIn failed", e);
    return false;
  }
}

/**
 * Never rest on a state that gates without offering a way out.
 *
 * Both "unknown" (nothing has resolved yet) and "retrying" are transient: some
 * branch downstream is expected to publish a terminal state. But refreshJwt's
 * finally has no catch, so an unexpected throw inside doRefreshJwt reaches
 * userAuth's top-level catch, which logs and returns false without touching
 * session state -- leaving the transient status published forever. "retrying"
 * gates multiplayer and renders no button; "unknown" does not gate, so it
 * fails the other way, silently allowing a join the server will refuse.
 *
 * Called from every path that can leave one of those pending, so the guarantee
 * does not depend on each branch remembering to publish.
 */
function settlePendingSession(): void {
  if (!steamSDK.isOnSteam()) return;
  if (
    __sessionState.status === "unknown" ||
    __sessionState.status === "retrying"
  ) {
    setSessionState({ status: "signed-out", reason: "steam-error" });
  }
}

async function refreshJwt(): Promise<void> {
  if (__refreshPromise) {
    return __refreshPromise;
  }
  __refreshPromise = doRefreshJwt();
  try {
    await __refreshPromise;
  } finally {
    __refreshPromise = null;
    settlePendingSession();
  }
}

async function doRefreshJwt(): Promise<void> {
  if (steamSDK.isOnSteam()) {
    const result = await steamSDK.getTicket();
    if (result.ok) {
      // On Steam we exchange a Steam Web-API ticket for our session.
      return doSteamLogin(result.ticket);
    }
    // TERMINAL, deliberately: this used to fall through to /auth/refresh,
    // which cannot succeed in the shell (the Electron profile has no refresh
    // cookie). That was a guaranteed 401 followed by logOut(), costing two
    // pointless round trips and the player's stored persistent ID every time
    // Steam hiccuped. Record why and stop.
    __jwt = null;
    // Only the shell declining to bind this Steam id (needs-account,
    // ticket-rejected) says anything about the session. Every other reason
    // -- a hung native call (timeout), an IPC race or Steam client failure
    // (error, unavailable), our API unreachable from the shell -- settles
    // nothing: "couldn't check", not signed out.
    __lastExchange =
      result.reason !== "needs-account" && result.reason !== "ticket-rejected"
        ? "unreachable"
        : "settled";
    setSessionState({ status: "signed-out", reason: ticketReason(result) });
    return;
  }
  const portal = gamePortal.name();
  if (portal !== null) {
    const token = await gamePortal.getUserToken();
    if (token) {
      // Signed-in portal account: exchange their token for our session.
      return doPortalLogin(portal, token);
    }
    // No portal account / not signed in: a guest, kept across page loads by
    // a token in localStorage rather than the cookie.
    return doPortalGuestRefresh();
  }
  try {
    console.log("Refreshing jwt");
    // Bounded like doSteamLogin below: userAuth() awaits this, and every
    // authenticated path awaits userAuth(), so a response that never settles
    // stops the client joining anything at all. An abort lands in the catch
    // below, which already treats an unreachable server as "clear the jwt" —
    // the same outcome, now reached in bounded time.
    const response = await fetch(getApiBase() + "/auth/refresh", {
      method: "POST",
      credentials: "include",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401) {
      // The only answer that means the session is dead: the server has
      // already cleared the refresh cookie.
      console.warn("Refresh rejected", response);
      __lastExchange = "settled";
      void logOut();
      return;
    }
    if (response.status !== 200) {
      // A 5xx (database/Hyperdrive), 429 or edge block is transient. Logging
      // out here would drop the player mid-session and, if /auth/logout
      // reached a healthy connection, delete a still-valid session. Treat it
      // like an unreachable server: keep the cookie, retry on next userAuth().
      console.warn("Refresh failed", response);
      __jwt = null;
      __lastExchange = "unreachable";
      return;
    }
    const json = await response.json();
    const { jwt, expiresIn } = json;
    __expiresAt = Date.now() + expiresIn * 1000;
    console.log("Refresh succeeded");
    __lastExchange = "settled";
    __jwt = jwt;
    updateUserSettingsForJwt(jwt);
  } catch (e) {
    console.warn("Refresh failed", e);
    // if server unreachable, just clear jwt
    __jwt = null;
    __lastExchange = "unreachable";
    return;
  }
}

// A portal guest's /auth/refresh. The token rotates on every use, and the
// server revokes the guest if a replaced token is sent again, so tabs of the
// portal (which share localStorage) take turns: each reads the token only
// once the previous refresh has stored its replacement. A response this tab
// never stored (a reload or closed tab mid-request, a timeout) leaves the old
// token here; the server accepts it once more for 60s after the rotation, so
// the next load within that keeps the guest. One after it starts a new guest.
async function doPortalGuestRefresh(): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.locks) {
    return portalGuestRefresh();
  }
  let started = false;
  try {
    await navigator.locks.request(PORTAL_GUEST_TOKEN_KEY, () => {
      started = true;
      return portalGuestRefresh();
    });
  } catch (e) {
    if (started) throw e;
    // The lock itself was refused (a SecurityError in an opaque-origin or
    // sandboxed iframe): refresh without it rather than not at all.
    console.warn("Portal guest lock unavailable", e);
    await portalGuestRefresh();
  }
}

async function portalGuestRefresh(): Promise<void> {
  const guestToken = readPortalGuestToken();
  try {
    console.log("Refreshing portal guest");
    const response = await fetch(getApiBase() + "/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        guestToken === null ? { portal: true } : { portal: true, guestToken },
      ),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401) {
      if (guestToken !== null) {
        // This guest can't be resumed (expired, revoked, or it has since
        // signed in, paid or been banned): start a new one.
        forgetPortalGuestToken();
        return portalGuestRefresh();
      }
      console.warn("Refresh rejected", response);
      __lastExchange = "settled";
      void logOut();
      return;
    }
    if (response.status !== 200) {
      // Transient, as in doRefreshJwt: keep the token, retry next time.
      console.warn("Refresh failed", response);
      __jwt = null;
      __lastExchange = "unreachable";
      return;
    }
    const json = await response.json();
    const { jwt, expiresIn } = json;
    // Absent from an API that predates portal guests: nothing to keep, and
    // the next load starts a new guest, as it always has. Not kept either if
    // a portal sign-in in another tab consumed the token meanwhile (it
    // doesn't wait for this lock): writing it back would resume, and record
    // again, a guest that sign-in already left behind. A token another tab
    // stored meanwhile (no lock) is replaced: the server's newest is ours.
    if (
      typeof json.guestToken === "string" &&
      (guestToken === null || readPortalGuestToken() !== null)
    ) {
      storePortalGuestToken(json.guestToken, decodeJwt(jwt).sub);
    }
    __expiresAt = Date.now() + expiresIn * 1000;
    __lastExchange = "settled";
    __jwt = jwt;
    updateUserSettingsForJwt(jwt);
  } catch (e) {
    console.warn("Refresh failed", e);
    __jwt = null;
    __lastExchange = "unreachable";
  }
}

// Storage can be unavailable in a portal's iframe (blocked third-party
// storage): the guest then lasts only as long as the page, as before.
// Its sub is then kept here, so a sign-in on the same page can still record
// it. Only then: with working storage, another tab may have consumed it.
// WARNING: DO NOT EXPOSE THIS ID
let __unstoredPortalGuestSub: string | null = null;

function readPortalGuestToken(): string | null {
  try {
    return localStorage.getItem(PORTAL_GUEST_TOKEN_KEY);
  } catch {
    return null;
  }
}

function storePortalGuestToken(token: string, sub: string | undefined): void {
  __unstoredPortalGuestSub = null;
  try {
    localStorage.setItem(PORTAL_GUEST_TOKEN_KEY, token);
    if (sub === undefined) localStorage.removeItem(PORTAL_GUEST_SUB_KEY);
    else localStorage.setItem(PORTAL_GUEST_SUB_KEY, sub);
  } catch {
    // As above.
    __unstoredPortalGuestSub = sub ?? null;
  }
}

// The persistent id (base64url) of the guest whose token is stored, if any.
// WARNING: DO NOT EXPOSE THIS ID
function readPortalGuestSub(): string | null {
  try {
    return localStorage.getItem(PORTAL_GUEST_SUB_KEY);
  } catch {
    return null;
  }
}

function forgetPortalGuestToken(): void {
  __unstoredPortalGuestSub = null;
  try {
    localStorage.removeItem(PORTAL_GUEST_TOKEN_KEY);
    localStorage.removeItem(PORTAL_GUEST_SUB_KEY);
  } catch {
    // As above.
  }
}

// The publicId of the guest this browser kept, if a portal sign-in is about
// to leave one behind (the portal account is its own; nothing is merged).
// Only a guest whose /users/@me answered on this browser has a cached one.
function portalGuestPublicId(): string | null {
  const stored = readPortalGuestToken() === null ? null : readPortalGuestSub();
  const sub = stored ?? __unstoredPortalGuestSub;
  if (sub === null) return null;
  try {
    return getCachedPublicId(base64urlToUuid(sub));
  } catch {
    return null;
  }
}

// Total mapping from the shell's six ticket failures. Kept exhaustive by
// the parameter type: adding a SteamTicketFailure value fails the build here.
// The `default` is not reachable through that exhaustive type, but the shell
// lives in a separate repo and the bridge shape reaches us as `unknown` at
// the boundary (see SteamSDK.getTicket's normalisation) -- a malformed
// `reason` from an old or misbehaving shell must still map to something
// rather than return `undefined` at runtime despite the non-optional return
// type.
function ticketReason(
  result: Extract<SteamTicketResult, { ok: false }>,
): SessionFailureKind {
  switch (result.reason) {
    case "unavailable":
      return "steam-unavailable";
    case "timeout":
      return "steam-wedged";
    case "error":
      return "steam-error";
    case "needs-account":
      return "needs-account";
    case "ticket-rejected":
      // A completed 401 from the status check. The player's own /auth/steam
      // call would be refused identically, so this is the same situation the
      // web path already has a message for.
      return "steam-ticket-rejected";
    case "api-unreachable":
      // The shell could not reach OUR api to ask about the account -- nothing
      // to do with Steam, and nothing the player does to their account
      // changes it. "Can't reach OpenFront. Check your connection." is
      // exactly right, and `network` already says that.
      return "network";
    default:
      return "steam-error";
  }
}

// Exchange a CrazyGames or Poki user token for our session. On a portal the
// refresh cookie isn't usable (SameSite=Lax, cross-site iframe), so we
// re-exchange on expiry instead of hitting /auth/refresh.
async function doPortalLogin(
  portal: GamePortalName,
  token: string,
): Promise<void> {
  try {
    console.log(`Logging in with ${portal}`);
    // Bounded like doSteamLogin: userAuth() awaits this exchange, so a
    // response that never settles would stall every authenticated call.
    const response = await fetch(`${getApiBase()}/auth/${portal}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 200) {
      console.error(`${portal} login failed`, response);
      __jwt = null;
      // A 401 settles it (signed out); anything else got no answer.
      __lastExchange = response.status !== 401 ? "unreachable" : "settled";
      return;
    }
    const json = await response.json();
    const { jwt, expiresIn } = json;
    __expiresAt = Date.now() + expiresIn * 1000;
    console.log(`${portal} login succeeded`);
    __lastExchange = "settled";
    __jwt = jwt;
    // Read before updateUserSettingsForJwt drops the guest's in-memory
    // publicId. Every sign-in reaches here: in place (CrazyGames, Poki), a
    // retry after a failed exchange, or the page VIVERSE reloads to.
    const guestPublicId = portalGuestPublicId();
    // Signed in: the guest this browser kept is done with.
    forgetPortalGuestToken();
    updateUserSettingsForJwt(jwt);
    if (guestPublicId !== null) trackGuestSignedIn(guestPublicId, portal);
  } catch (e) {
    console.warn(`${portal} login failed`, e);
    __jwt = null;
    __lastExchange = "unreachable";
  }
}

// Exchange a Steam Web-API ticket for our session. Like the portals, the
// refresh cookie isn't usable from app://openfront (cross-site), so we
// re-exchange a fresh ticket on expiry rather than hitting /auth/refresh.
async function doSteamLogin(ticket: string): Promise<void> {
  try {
    console.log("Logging in with Steam");
    // Bounded so a response that never settles can't leave the session
    // pinned at "retrying" forever (it gates multiplayer and the status bar
    // renders no button for that state -- see DesktopStatusBar.sessionAction).
    // An abort throws, which the catch below already maps to "network", so
    // this also means the initial sign-in can no longer hang at "unknown".
    // 10s is generous headroom over a healthy web-api round trip (~1.3s).
    const response = await fetch(getApiBase() + "/auth/steam", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticket }),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 200) {
      console.error("Steam login failed", response);
      __jwt = null;
      // A 401 settles it (signed out); anything else got no answer.
      __lastExchange = response.status !== 401 ? "unreachable" : "settled";
      // 401 is infra's unauthorized("Invalid Steam ticket"); 5xx is its
      // internalServerError for "steam unreachable" / "steam auth error",
      // which is Steam's backend rather than anything the player did. Any
      // other status (a Cloudflare WAF 403, a 429) still reached the server
      // -- it is not a transport failure, so it must not render "Can't reach
      // OpenFront. Check your connection." Fold it into "steam-error", the
      // generic bucket, rather than "network".
      setSessionState({
        status: "signed-out",
        reason:
          response.status === 401
            ? "steam-ticket-rejected"
            : response.status >= 500
              ? "steam-backend"
              : "steam-error",
      });
      return;
    }
    const json = await response.json();
    const { jwt, expiresIn } = json;
    __expiresAt = Date.now() + expiresIn * 1000;
    console.log("Steam login succeeded");
    __lastExchange = "settled";
    __jwt = jwt;
    updateUserSettingsForJwt(jwt);
    setSessionState({ status: "signed-in" });
  } catch (e) {
    console.warn("Steam login failed", e);
    __jwt = null;
    __lastExchange = "unreachable";
    setSessionState({ status: "signed-out", reason: "network" });
  }
}

// Called when the portal auth state changes mid-session (e.g. the player
// signs in): drop the cached session so userAuth() re-exchanges the new token.
// Single-flight: Main's auth listener and the account modal's sign-in handler
// can both react to the same sign-in; sharing one exchange keeps them from
// racing on __jwt. Any refresh already in flight is allowed to settle first so
// its stale result can't satisfy the reauth.
let __reauthPromise: Promise<UserAuth> | null = null;
export async function reauthAfterPortalChange(): Promise<UserAuth> {
  __reauthPromise ??= (async () => {
    // Before the old token goes: whatever is in flight for the old account
    // (a player card save from the Inventory) must not go out under the
    // new one, nor be taken as the new one's.
    document.dispatchEvent(new CustomEvent("session-reauth"));
    try {
      if (__refreshPromise) {
        await __refreshPromise.catch(() => {});
      }
      __sessionReplacements++;
      __jwt = null;
      __expiresAt = 0;
      return await userAuth();
    } finally {
      __reauthPromise = null;
    }
  })();
  return __reauthPromise;
}

// The Retry action on the desktop status bar. Single-flight for the same
// reason reauthAfterPortalChange is: the bar and any other caller must
// share one exchange rather than race on __jwt. A refresh already in flight
// is allowed to settle first so its stale result cannot satisfy the retry.
//
// DesktopSessionRecovery also calls this when connectivity returns. Failures
// remain actionable; there is no timer repeatedly retrying a wedged session.
let __steamRetryPromise: Promise<UserAuth> | null = null;
export async function retrySteamSignIn(): Promise<UserAuth> {
  __steamRetryPromise ??= (async () => {
    try {
      if (__refreshPromise) {
        await __refreshPromise.catch(() => {});
      }
      __sessionReplacements++;
      __jwt = null;
      __expiresAt = 0;
      setSessionState({ status: "retrying" });
      return await userAuth();
    } finally {
      // Guarantee, not a duplicate of the happy path: userAuth() is expected
      // to publish a terminal state itself via doSteamLogin/doRefreshJwt's
      // Steam branch. But refreshJwt()'s finally has no catch, so an
      // exception inside doRefreshJwt() (e.g. steamSDK.getTicket() throwing
      // synchronously, or doSteamLogin throwing before it can call
      // setSessionState) propagates straight to userAuth()'s top-level catch,
      // which logs and returns false without touching session state --
      // leaving "retrying" published forever. That is a lockout:
      // multiplayerAllowedForSession gates on every non-signed-in status
      // including "retrying", and DesktopStatusBar.sessionAction renders no
      // button for it. If nothing moved us off "retrying" by the time this
      // settles, force a terminal, actionable state instead.
      settlePendingSession();
      __steamRetryPromise = null;
    }
  })();
  return __steamRetryPromise;
}

export async function sendMagicLink(email: string): Promise<boolean> {
  try {
    const apiBase = getApiBase();
    const response = await fetch(`${apiBase}/auth/magic-link`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      credentials: "include",
      body: JSON.stringify({
        // The domain the server builds the emailed link on, so it has to be a
        // real website: the recipient opens it in a browser, possibly on
        // another device. window.location.origin is `app://openfront` in the
        // shell, which would email a link nothing can open. See
        // deriveShareOrigin in ClientEnv.ts.
        redirectDomain: ClientEnv.shareOrigin(),
        email: email,
      }),
    });

    if (response.ok) {
      return true;
    } else {
      console.error(
        "Failed to send recovery email:",
        response.status,
        response.statusText,
      );
      return false;
    }
  } catch (error) {
    console.warn("Error sending recovery email:", error);
    return false;
  }
}

/**
 * The publicId of the account the session is signed in as: the one
 * /users/@me reported for this JWT's subject (Api records it only while
 * that session is the active one, and it's dropped when the subject
 * changes). Null with no session, or before it's known.
 */
export function currentPublicId(): string | null {
  const jwt = __jwt;
  if (jwt === null) return null;
  try {
    const raw = decodeJwt(jwt).sub;
    if (raw === undefined) return null;
    return getCachedPublicId(base64urlToUuid(raw));
  } catch {
    return null;
  }
}

// WARNING: DO NOT EXPOSE THIS ID
export async function getPlayToken(): Promise<string> {
  const result = await userAuth();
  if (result !== false) return result.jwt;
  return getPersistentIDFromLocalStorage();
}

// WARNING: DO NOT EXPOSE THIS ID
export function getPersistentID(): string {
  const jwt = __jwt;
  if (!jwt) return getPersistentIDFromLocalStorage();
  const payload = decodeJwt(jwt);
  const sub = payload.sub;
  if (!sub) return getPersistentIDFromLocalStorage();
  return base64urlToUuid(sub);
}

// WARNING: DO NOT EXPOSE THIS ID
function getPersistentIDFromLocalStorage(): string {
  // Try to get existing localStorage
  const value = localStorage.getItem(PERSISTENT_ID_KEY);
  if (value) return value;

  // If no localStorage exists, create new ID and set localStorage
  const newID = generateCryptoRandomUUID();
  localStorage.setItem(PERSISTENT_ID_KEY, newID);

  return newID;
}

/**
 * Records the publicId /users/@me reported for a session, so the next load can
 * restore the cosmetic scope from the token alone (see PUBLIC_ID_CACHE_PREFIX).
 *
 * Best effort by design: this is a cache of something the network already
 * answered, so a storage failure (quota exceeded, private browsing) must not
 * cost the caller the profile it just fetched. Losing the cache only puts the
 * cosmetic scope back on the /users/@me path it was there to shortcut.
 */
export function rememberPublicId(persistentId: string, publicId: string): void {
  // Keep the latest known mapping in memory before attempting persistence.
  // localStorage is only a cache; a storage failure must not lose the publicId
  // that /users/@me already gave us during this session.
  __inMemoryPublicIdSub = persistentId;
  __inMemoryPublicId = publicId;
  try {
    localStorage.setItem(PUBLIC_ID_CACHE_PREFIX + persistentId, publicId);
  } catch (e) {
    console.warn("rememberPublicId: cache write failed", e);
  }
}

/**
 * Returns the publicId cached for the given persistentId, preferring the fresh
 * in-memory publicId learned from /users/@me during this session, and falling
 * back to localStorage.
 */
export function getCachedPublicId(persistentId: string): string | null {
  if (__inMemoryPublicIdSub === persistentId && __inMemoryPublicId !== null) {
    return __inMemoryPublicId;
  }
  try {
    return localStorage.getItem(PUBLIC_ID_CACHE_PREFIX + persistentId);
  } catch (e) {
    console.warn("getCachedPublicId: cache read failed", e);
    return null;
  }
}

/**
 * Points UserSettings at the cosmetic scope of whoever `jwt` belongs to, and at
 * the logged-out scope when there is no session.
 *
 * Called when `__jwt` is assigned rather than from /users/@me alone, so
 * cosmetics are scoped correctly from the first render instead of only once
 * the profile request lands. A token whose claims do not validate clears the
 * scope rather than guessing at one: an unverified `sub` must never adopt a
 * player's stored cosmetics.
 */
function updateUserSettingsForJwt(jwt: string | null): void {
  if (!jwt) {
    __inMemoryPublicId = null;
    __inMemoryPublicIdSub = null;
    UserSettings.setPlayerId(null);
    return;
  }
  try {
    const result = TokenPayloadSchema.safeParse(decodeJwt(jwt));
    if (!result.success) {
      __inMemoryPublicId = null;
      __inMemoryPublicIdSub = null;
      UserSettings.setPlayerId(null);
      return;
    }

    const sub = result.data.sub;
    // Replace the session-only fallback when the authenticated account changes
    // so a previous account can never bleed into the new cosmetic scope.
    if (__inMemoryPublicIdSub !== null && __inMemoryPublicIdSub !== sub) {
      __inMemoryPublicId = null;
      __inMemoryPublicIdSub = null;
    }

    const publicId = getCachedPublicId(sub);
    UserSettings.setPlayerId(publicId ?? null);
  } catch {
    // An undecodable token or invalid claims cannot safely select a cosmetic
    // scope. Drop the in-memory mapping associated with the old session.
    __inMemoryPublicId = null;
    __inMemoryPublicIdSub = null;
    UserSettings.setPlayerId(null);
  }
}
