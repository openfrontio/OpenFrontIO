import { currentPublicId } from "../Auth";
import { isSteamShell } from "../DesktopShell";
import { gamePortal, type GamePortalName } from "../GamePortal";
import { generateCryptoRandomUUID } from "../Utils";
import { analytics, type EventTracker } from "./Analytics";

// Sign-in funnel analytics (OPE-944). Sign-up and sign-in share the buttons,
// so one funnel covers both: login_prompt_shown when a sign-in prompt is on
// screen, login_start when the player picks a provider, then login_fail or
// login_complete. One attempt_id ties an attempt's events together.
//
// The web providers leave the page and come back to it, and the in-place ones
// (Apple, the apps' native sheets) reload into the new session, so the
// attempt is kept in sessionStorage and its end is sent by the next page load
// (resolveLoginReturn). login_complete then goes out with the new session's
// token, so it is the new account's. The magic link signs in wherever it is
// opened, usually another tab, so an email attempt is kept in localStorage.
//
// Not on game portals, which sign in through their own SDK, nor in the Steam
// shell, which signs in with the Steam ticket: its Discord and Google buttons
// open the website in the browser, whose sign-in is tracked there. A portal
// guest who signs in through the portal is guest_signed_in instead
// (trackGuestSignedIn).
//
// Never carries a token, an email, a provider's id or the auth code.
// previous_public_id is the only id: the account the player was signed in to
// when the attempt started, when there was one. guest_signed_in's
// guest_public_id is the same kind of id.

// What sent the player to sign in.
export type LoginTrigger =
  | "account"
  | "top_bar"
  | "store"
  | "end_game"
  | "xp_panel"
  | "inventory"
  | "clan"
  | "profile_menu"
  | "matchmaking"
  | "ranked"
  | "singleplayer"
  | "tribes"
  | "not_logged_in"
  | "jingle_jam";

export type LoginMethod = "discord" | "google" | "apple" | "steam" | "email";

export type LoginFailReason =
  | "cancelled"
  | "email_exists"
  | "deleted"
  | "no_account"
  | "error";

// Tests pass their own; analytics() is called inside each try, as building
// the tracker can throw too.
type Events = Pick<EventTracker, "track"> &
  Partial<Pick<EventTracker, "onHide">>;

interface Attempt {
  // Absent on a magic link opened where its attempt wasn't started.
  attempt_id?: string;
  method: LoginMethod;
  previous_public_id?: string;
  at: number;
  // Set by an in-place sign-in just before it reloads into the new session.
  done?: { new_account?: boolean };
}

// sessionStorage: this tab's attempt, and what sent the player to sign in.
const ATTEMPT_KEY = "login-attempt";
const TRIGGER_KEY = "login-trigger";
// localStorage: the attempt behind the last magic link sent.
const EMAIL_ATTEMPT_KEY = "login-attempt-email";
// Longer than a sign-in takes, and than a magic link lives (15 minutes).
const MAX_AGE_MS = 30 * 60_000;

const METHODS: readonly string[] = [
  "discord",
  "google",
  "apple",
  "steam",
  "email",
];
// The API's patterns for these fields.
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PUBLIC_ID_RE = /^[A-Za-z0-9_-]{1,22}$/;

// Prompts already reported on this page view.
const promptsShown = new Set<LoginTrigger>();

function tracked(): boolean {
  return !gamePortal.isOnGamePortal() && !isSteamShell();
}

/** A sign-in prompt is on screen: once per prompt per page view. */
export function trackLoginPrompt(trigger: LoginTrigger, events?: Events): void {
  // Analytics must never break a sign-in.
  try {
    if (!tracked() || promptsShown.has(trigger)) return;
    promptsShown.add(trigger);
    (events ?? analytics()).track({ event: "login_prompt_shown", trigger });
  } catch {
    // Nothing to do.
  }
}

/**
 * A game-portal guest signed in through the portal. The portal account is a
 * separate one (the guest is not merged into it), so this records the guest
 * the player came from. Tracked once the new session is in place, so it goes
 * out as the new account's.
 */
export function trackGuestSignedIn(
  guestPublicId: string,
  portal: GamePortalName,
  events?: Events,
): void {
  try {
    if (!PUBLIC_ID_RE.test(guestPublicId)) return;
    (events ?? analytics()).track({
      event: "guest_signed_in",
      guest_public_id: guestPublicId,
      method: portal,
    });
  } catch {
    // Nothing to do.
  }
}

/** Opens the account page to sign in, remembering what sent the player. */
export function openSignIn(trigger: LoginTrigger): void {
  // After: showPage closes an open account page, which forgets the trigger.
  window.showPage?.("page-account");
  noteLoginTrigger(trigger);
}

/**
 * Remembers what sent the player to the account page, for the login_start
 * that follows. In sessionStorage, as the end-of-game prompt reloads the page.
 */
export function noteLoginTrigger(trigger: LoginTrigger): void {
  try {
    sessionStorage.setItem(
      TRIGGER_KEY,
      JSON.stringify({ trigger, at: Date.now() }),
    );
  } catch {
    // Storage unavailable: the start says "account".
  }
}

/** The account page closed: whatever sent the player there is spent. */
export function forgetLoginTrigger(): void {
  try {
    sessionStorage.removeItem(TRIGGER_KEY);
  } catch {
    // Nothing to do.
  }
}

/** The player picked a provider. Returns the attempt's id, if it has one. */
export function trackLoginStart(
  method: LoginMethod,
  events?: Events,
): string | undefined {
  try {
    if (!tracked()) return undefined;
    const attemptId = generateCryptoRandomUUID();
    const attempt: Attempt = { attempt_id: attemptId, method, at: Date.now() };
    const previous = currentPublicId();
    if (previous !== null && PUBLIC_ID_RE.test(previous)) {
      attempt.previous_public_id = previous;
    }
    (events ?? analytics()).track({
      event: "login_start",
      method,
      trigger: notedTrigger(),
      attempt_id: attemptId,
    });
    if (method === "email") {
      localStorage.setItem(EMAIL_ATTEMPT_KEY, JSON.stringify(attempt));
    } else {
      sessionStorage.setItem(ATTEMPT_KEY, JSON.stringify(attempt));
    }
    return attemptId;
  } catch {
    return undefined;
  }
}

/** An in-place sign-in (a native sheet, Apple, a JSON login route) failed. */
export function trackLoginFail(reason: LoginFailReason, events?: Events): void {
  try {
    const attempt = take(sessionStorage, ATTEMPT_KEY);
    if (attempt !== null) fail(attempt, reason, events);
  } catch {
    // Nothing to do.
  }
}

/**
 * An in-place sign-in succeeded and the page is about to reload into the new
 * session, which sends login_complete. `body` is the login route's answer.
 */
export function noteLoginSucceeded(body: unknown): void {
  try {
    const attempt = read(sessionStorage, ATTEMPT_KEY);
    if (attempt === null) return;
    attempt.done = done(body);
    sessionStorage.setItem(ATTEMPT_KEY, JSON.stringify(attempt));
  } catch {
    // Nothing to do.
  }
}

/**
 * Account settings sent a magic link to add an email to the signed-in
 * account. Its link signs in too, but nobody is signing in: it takes the
 * email attempt's place, and its success or refusal sends nothing.
 */
export function noteEmailBind(): void {
  try {
    if (!tracked()) return;
    localStorage.setItem(
      EMAIL_ATTEMPT_KEY,
      JSON.stringify({ bind: true, at: Date.now() }),
    );
  } catch {
    // Storage unavailable: the link counts as a sign-in.
  }
}

/** The magic link signed in here, and the page is about to reload. */
export function noteEmailLoginSucceeded(body: unknown): void {
  try {
    if (!tracked() || takeBind()) return;
    const attempt = take(localStorage, EMAIL_ATTEMPT_KEY) ?? {
      method: "email",
      at: Date.now(),
    };
    attempt.done = done(body);
    sessionStorage.setItem(ATTEMPT_KEY, JSON.stringify(attempt));
  } catch {
    // Nothing to do.
  }
}

/**
 * The magic link could not be sent (`attemptId`: that send's attempt), or was
 * refused (expired, used, invalid, or never answered). A send's failure ends
 * only its own attempt, never a later send's.
 */
export function trackEmailLoginFail(attemptId?: string, events?: Events): void {
  try {
    if (!tracked() || (attemptId === undefined && takeBind())) return;
    const stored = read(localStorage, EMAIL_ATTEMPT_KEY);
    const mine = attemptId === undefined || stored?.attempt_id === attemptId;
    if (mine) localStorage.removeItem(EMAIL_ATTEMPT_KEY);
    const attempt: Attempt = (mine ? stored : null) ?? {
      method: "email",
      at: Date.now(),
      ...(attemptId !== undefined ? { attempt_id: attemptId } : {}),
    };
    fail(attempt, "error", events);
  } catch {
    // Nothing to do.
  }
}

/**
 * At page load: ends the attempt this tab started, from what the sign-in
 * handed back on the URL's hash (`login=<reason>` or `new_account=<bool>`)
 * or what an in-place sign-in noted before it reloaded. Strips `new_account`,
 * which the page has no other use for, before anything reads the hash.
 *
 * Returns the function that sends the attempt's end. Call it once the first
 * auth check has settled: the tracker sends the bearer it holds at flush
 * time, and login_complete must go out as the new account. A page closed
 * before then sends it with that last flush instead, without the bearer.
 *
 * An attempt with neither is one the player walked away from (Back from the
 * provider's page): its start stands alone.
 */
export function resolveLoginReturn(events?: Events): () => void {
  const nothing = () => {};
  try {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const login = params.get("login");
    const newAccount = params.get("new_account");
    if (newAccount !== null) {
      params.delete("new_account");
      const rest = params.toString();
      history.replaceState(
        history.state,
        "",
        rest ? `#${rest}` : window.location.pathname + window.location.search,
      );
    }
    const attempt = take(sessionStorage, ATTEMPT_KEY);
    if (attempt === null) return nothing;
    const tracker = events ?? analytics();
    const send = (end: () => void) => {
      let sent = false;
      const once = () => {
        if (sent) return;
        sent = true;
        try {
          end();
        } catch {
          // Nothing to do.
        }
      };
      // Left registered once sent (a no-op then): removing it while the
      // tracker runs its hide listeners would skip the next one.
      tracker.onHide?.(once);
      return once;
    };
    if (login !== null) {
      const reason = returnedFailReason(login);
      return send(() => fail(attempt, reason, tracker));
    }
    if (newAccount === "true" || newAccount === "false") {
      return send(() => complete(attempt, newAccount === "true", tracker));
    }
    const done = attempt.done;
    if (done !== undefined) {
      return send(() => complete(attempt, done.new_account, tracker));
    }
  } catch {
    // Nothing to do.
  }
  return nothing;
}

/**
 * A login route's success body, for its new_account. Bounded: the page
 * reloads into the new session once this settles, and must not wait on a
 * body that stalls.
 */
export function loginBody(response: Response): Promise<unknown> {
  return Promise.race([
    response.json().catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
  ]);
}

/** The reason a JSON login route's refusal means (infra lib/LoginResult.ts). */
export function loginFailReason(
  status: number,
  body: unknown,
): LoginFailReason {
  const reason = (body as { reason?: unknown } | null)?.reason;
  if (status === 409 && reason === "email_exists") return "email_exists";
  if (status === 401 && reason === "deleted") return "deleted";
  return "error";
}

// The OAuth callbacks' `login=` values.
function returnedFailReason(login: string): LoginFailReason {
  switch (login) {
    case "cancel":
      return "cancelled";
    case "email_exists":
    case "deleted":
    case "no_account":
      return login;
    default:
      return "error";
  }
}

function done(body: unknown): { new_account?: boolean } {
  const newAccount = (body as { new_account?: unknown } | null)?.new_account;
  return typeof newAccount === "boolean" ? { new_account: newAccount } : {};
}

function fail(
  attempt: Attempt,
  reason: LoginFailReason,
  events: Events | undefined,
) {
  (events ?? analytics()).track({
    event: "login_fail",
    method: attempt.method,
    reason,
    ...idOf(attempt),
  });
}

function complete(
  attempt: Attempt,
  newAccount: boolean | undefined,
  events: Events | undefined,
) {
  (events ?? analytics()).track({
    event: "login_complete",
    method: attempt.method,
    ...(newAccount !== undefined ? { new_account: newAccount } : {}),
    ...(attempt.previous_public_id !== undefined
      ? { previous_public_id: attempt.previous_public_id }
      : {}),
    ...idOf(attempt),
  });
}

function idOf(attempt: Attempt): { attempt_id?: string } {
  return attempt.attempt_id !== undefined
    ? { attempt_id: attempt.attempt_id }
    : {};
}

function notedTrigger(): LoginTrigger {
  try {
    const noted = JSON.parse(sessionStorage.getItem(TRIGGER_KEY) ?? "null");
    if (
      typeof noted?.trigger === "string" &&
      typeof noted.at === "number" &&
      Date.now() - noted.at < MAX_AGE_MS
    ) {
      return noted.trigger as LoginTrigger;
    }
  } catch {
    // Unreadable: as if none.
  }
  return "account";
}

// The stored attempt, if it is well formed and recent.
function read(storage: Storage, key: string): Attempt | null {
  let raw: unknown;
  try {
    raw = JSON.parse(storage.getItem(key) ?? "null");
  } catch {
    return null;
  }
  const a = raw as Partial<Attempt> | null;
  if (
    a === null ||
    typeof a !== "object" ||
    typeof a.method !== "string" ||
    !METHODS.includes(a.method) ||
    typeof a.at !== "number" ||
    Date.now() - a.at >= MAX_AGE_MS ||
    (a.attempt_id !== undefined &&
      (typeof a.attempt_id !== "string" || !ID_RE.test(a.attempt_id)))
  ) {
    return null;
  }
  return {
    method: a.method,
    at: a.at,
    ...(a.attempt_id !== undefined ? { attempt_id: a.attempt_id } : {}),
    ...(typeof a.previous_public_id === "string" &&
    PUBLIC_ID_RE.test(a.previous_public_id)
      ? { previous_public_id: a.previous_public_id }
      : {}),
    ...(a.done !== undefined && typeof a.done === "object"
      ? { done: done(a.done) }
      : {}),
  };
}

// Reads the stored attempt and removes it: an attempt ends once.
function take(storage: Storage, key: string): Attempt | null {
  const attempt = read(storage, key);
  storage.removeItem(key);
  return attempt;
}

// Removes a recent bind marker (noteEmailBind) and says whether there was one.
function takeBind(): boolean {
  let raw: unknown;
  try {
    raw = JSON.parse(localStorage.getItem(EMAIL_ATTEMPT_KEY) ?? "null");
  } catch {
    return false;
  }
  const marker = raw as { bind?: unknown; at?: unknown } | null;
  if (
    marker === null ||
    typeof marker !== "object" ||
    marker.bind !== true ||
    typeof marker.at !== "number" ||
    Date.now() - marker.at >= MAX_AGE_MS
  ) {
    return false;
  }
  localStorage.removeItem(EMAIL_ATTEMPT_KEY);
  return true;
}

/** Tests only: forget the prompts reported on this page view. */
export function resetLoginPromptsForTest(): void {
  promptsShown.clear();
}
