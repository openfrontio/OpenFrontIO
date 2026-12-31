import type {
  NewsItem,
  NotAvailableCode,
  StorePlacement,
  StreamsFeed,
} from "@openfront/shared/ApiSchemas";
import {
  ClaimAllRewardsResponse,
  ClaimAllRewardsResponseSchema,
  ClaimRewardHeldResponseSchema,
  ClaimRewardResponse,
  ClaimRewardResponseSchema,
  GetMyTribeNamesResponse,
  GetMyTribeNamesResponseSchema,
  GoogleFinalizeResponseSchema,
  IdentityTokenAudiencesResponseSchema,
  IdentityTokenResponse,
  IdentityTokenResponseSchema,
  NewsItemSchema,
  PaymentsCheckoutResponse,
  PaymentsCheckoutResponseSchema,
  PaymentsHandoff,
  PaymentsKind,
  PaymentsKindSchema,
  PaymentsProvider,
  PlayerGameModeFilter,
  PlayerGameTypeFilter,
  PlayerProfile,
  PlayerProfileSchema,
  PostTribeBoostResponse,
  PostTribeBoostResponseSchema,
  PostTribeNameResponse,
  PostTribeNameResponseSchema,
  PublicCreatorSchema,
  PublicPlayerGamesResponse,
  PublicPlayerGamesResponseSchema,
  ColourSetOffer,
  ColourSetOffersResponseSchema,
  PurchasePackResponse,
  PurchasePackResponseSchema,
  PutCreatorResponseSchema,
  PutUsernameResponse,
  PutUsernameResponseSchema,
  FfaRankLeaderboardResponse,
  FfaRankLeaderboardResponseSchema,
  FfaAllRanksLeaderboardResponse,
  FfaAllRanksLeaderboardResponseSchema,
  FfaRankPositionResponseSchema,
  RankedLeaderboardResponse,
  RankedLeaderboardResponseSchema,
  SeasonStandingsResponse,
  SeasonStandingsResponseSchema,
  SteamFinalizeResponseSchema,
  SteamOrderResolution,
  StreamsFeedSchema,
  JingleJamFeed,
  JingleJamFeedSchema,
  NotAvailableRefusalSchema,
  TribeLeaderboardResponse,
  TribeLeaderboardResponseSchema,
  TribeStatsResponse,
  TribeStatsResponseSchema,
  UserMeResponse,
  UserMeResponseSchema,
  StaffTagResponseSchema,
  VisibilityResponseSchema,
} from "@openfront/shared/ApiSchemas";
import {
  AnalyticsRecord,
  ArchivedAnalyticsRecordSchema,
  GameInfo,
} from "@openfront/shared/WireSchemas";
import jingleJamFallback from "resources/jinglejam.json";
import newsItemsFallback from "resources/news.json";
import streamsFallback from "resources/streams.json";
import { z } from "zod";
import { getApiBase, getAudience } from "./ApiBase";
import {
  getAuthHeader,
  getPlayToken,
  isOtherSession,
  isSessionActive,
  logOut,
  rememberPublicId,
  sessionSubOf,
  userAuth,
} from "./Auth";
import { ClientEnv } from "./ClientEnv";
import type { CardItemType } from "./components/card/CardItems";
import { ensureServerList } from "./ServerList";
import { withClientPlatform } from "./tracking/Analytics";
import {
  currencyOf,
  endFromCurrencyResult,
  trackCheckout,
} from "./tracking/CheckoutTracking";
import { storeItemKey } from "./tracking/StoreTracking";
import { UserSettings } from "./UserSettings";

export async function fetchPlayerById(
  playerId: string,
): Promise<PlayerProfile | false> {
  try {
    const userAuthResult = await userAuth();
    if (!userAuthResult) return false;
    const { jwt } = userAuthResult;

    const url = `${getApiBase()}/player/${encodeURIComponent(playerId)}`;

    const res = await fetch(url, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${jwt}`,
      },
    });

    if (res.status !== 200) {
      console.warn(
        "fetchPlayerById: unexpected status",
        res.status,
        res.statusText,
      );
      return false;
    }

    const json = await res.json();
    const parsed = PlayerProfileSchema.safeParse(json);
    if (!parsed.success) {
      console.warn("fetchPlayerById: Zod validation failed", parsed.error);
      return false;
    }

    return parsed.data;
  } catch (err) {
    console.warn("fetchPlayerById: request failed", err);
    return false;
  }
}

// GET /public/player/:publicId — public player profile (stats tree). No auth,
// so logged-out visitors can view shared profiles.
export async function fetchPublicPlayerProfile(
  publicId: string,
): Promise<PlayerProfile | false> {
  try {
    const url = `${getApiBase()}/public/player/${encodeURIComponent(publicId)}`;

    const res = await fetch(url, {
      headers: { Accept: "application/json" },
    });

    if (res.status !== 200) {
      console.warn(
        "fetchPublicPlayerProfile: unexpected status",
        res.status,
        res.statusText,
      );
      return false;
    }

    const json = await res.json();
    const parsed = PlayerProfileSchema.safeParse(json);
    if (!parsed.success) {
      console.warn(
        "fetchPublicPlayerProfile: Zod validation failed",
        parsed.error,
      );
      return false;
    }

    return parsed.data;
  } catch (err) {
    console.warn("fetchPublicPlayerProfile: request failed", err);
    return false;
  }
}

// GET /public/player/:publicId/games — keyset-paginated personal game history.
// Public (no auth). `filter` (mode bucket) and `type` (game-type split) are
// orthogonal; `cursor` is the opaque token from the previous response's
// nextCursor — round-trip verbatim, never construct it.
export async function fetchPublicPlayerGames(
  publicId: string,
  opts: {
    filter?: PlayerGameModeFilter;
    type?: PlayerGameTypeFilter;
    cursor?: string;
  } = {},
): Promise<PublicPlayerGamesResponse | { error: "failed" }> {
  try {
    const url = new URL(
      `${getApiBase()}/public/player/${encodeURIComponent(publicId)}/games`,
    );
    if (opts.filter) url.searchParams.set("filter", opts.filter);
    if (opts.type) url.searchParams.set("type", opts.type);
    if (opts.cursor) url.searchParams.set("cursor", opts.cursor);

    const res = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      console.warn(
        "fetchPublicPlayerGames: unexpected status",
        res.status,
        res.statusText,
      );
      return { error: "failed" };
    }

    const json = await res.json();
    const parsed = PublicPlayerGamesResponseSchema.safeParse(json);
    if (!parsed.success) {
      console.warn(
        "fetchPublicPlayerGames: Zod validation failed",
        parsed.error,
      );
      return { error: "failed" };
    }
    return parsed.data;
  } catch (err) {
    console.warn("fetchPublicPlayerGames: request failed", err);
    return { error: "failed" };
  }
}

let __userMe: Promise<UserMeResponse | false> | null = null;

// The profile outlives the session it describes unless this is dropped with
// it: getUserMe answers from the cache before it checks authentication, so a
// consumer calling it after a background logout would read the expired
// account straight back. Handled here rather than in Auth, which cannot
// import this module — the dependency runs the other way.
document.addEventListener("session-cleared", () => invalidateUserMe());
/**
 * True for the rejection AbortSignal.timeout (or an explicit abort) produces.
 * Deliberately narrow: a client-imposed deadline is the one failure that says
 * nothing at all about the account, so it is the one worth retrying.
 */
function isAbortError(e: unknown): boolean {
  const name = (e as { name?: unknown } | null)?.name;
  return name === "TimeoutError" || name === "AbortError";
}

/**
 * One /users/@me round trip, with no memoisation of any kind.
 *
 * `aborted` distinguishes the one failure that concluded nothing about the
 * account (a deadline we imposed ourselves) from every other falsy answer,
 * which is a conclusion. `sessionGone` says the session whose token it was
 * fetched with isn't the current one by the time it landed: whatever it says
 * is about the old account. `sub` is the session it was fetched for (none
 * when signed out). Only getUserMe acts on these; see the un-caching rule
 * there.
 */
async function requestUserMe(onSub?: (sub: string) => void): Promise<{
  profile: UserMeResponse | false;
  aborted: boolean;
  sessionGone?: boolean;
  sub?: string;
}> {
  // Known once the token is read, so a failure after that (a body that
  // can't be read) still says whether its session has gone.
  let sub: string | undefined;
  try {
    const userAuthResult = await userAuth();
    if (!userAuthResult) return { profile: false, aborted: false };
    const { jwt, claims } = userAuthResult;
    sub = claims.sub;
    onSub?.(sub);

    // Get the user object. Bounded like the other auth calls (see
    // Auth.ts doSteamLogin) because getUserMe memoises the promise around
    // this: a response that never settles is not one slow call, it pins
    // __userMe on a forever-pending promise and every later getUserMe() in
    // the session — cosmetics, store, inventory, the multiplayer join path —
    // awaits that same promise. An abort lands in the catch below, which
    // returns false, the same answer a signed-out player already gets.
    const response = await fetch(getApiBase() + "/users/@me", {
      headers: {
        authorization: `Bearer ${jwt}`,
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401) {
      // Only when the session that issued this request is still the current
      // one — the same guard, and the same reason, as the setPlayerId one
      // below. logOut() POSTs /auth/logout with credentials, revoking
      // whatever refresh cookie is live *now*, so a 401 that merely reports
      // the death of a session already replaced (sign-out then sign-in while
      // this was in flight) would end the session that replaced it, signing
      // out the player who just signed in. A 401 for the session that is
      // still current is a genuine conclusion about it and still ends it.
      //
      // Clearing the session announces itself (see clearLocalSession), so
      // consumers holding account state don't mistake this for the
      // transient failure the `false` below also represents.
      if (isSessionActive(claims.sub)) {
        await logOut();
        return { profile: false, aborted: false, sub };
      }
      return { profile: false, aborted: false, sessionGone: true, sub };
    }
    const sessionGone = !isSessionActive(claims.sub);
    if (response.status !== 200) {
      return { profile: false, aborted: false, sessionGone, sub };
    }
    const body = await response.json();
    const result = UserMeResponseSchema.safeParse(body);
    if (!result.success) {
      const error = z.prettifyError(result.error);
      console.error("Invalid response", error);
      return { profile: false, aborted: false, sessionGone, sub };
    }
    // Activate this player's cosmetic selections (and adopt any made while
    // logged out) before the profile is handed to callers — but not if the
    // session changed (logout, account switch) while the request was in
    // flight: a stale response must not reactivate the old player's scope.
    if (isSessionActive(claims.sub)) {
      const publicId = result.data.player.publicId;
      rememberPublicId(claims.sub, publicId);
      UserSettings.setPlayerId(publicId);
      return { profile: result.data, aborted: false, sub };
    }
    return { profile: result.data, aborted: false, sessionGone: true, sub };
  } catch (e) {
    // A body that couldn't be read (or a network error) after the session
    // went is the old session's answer too.
    const sessionGone = sub !== undefined && !isSessionActive(sub);
    return { profile: false, aborted: isAbortError(e), sessionGone, sub };
  }
}

// The session the cached /users/@me is for (none: signed out, or its token
// not read yet), recorded as soon as its token is in hand, so a request
// still in flight is checked too. A token refresh can install another
// account without a session event, so a hit is checked against it.
let __userMeSub: string | undefined;

export async function getUserMe(): Promise<UserMeResponse | false> {
  // Cached for a session that isn't the current one any more (a silent
  // refresh into another account): that account's profile, not this one's.
  // No session for now (a refresh that failed) isn't another account: the
  // profile stays, rather than being swapped for a "signed out" that would
  // then stay cached past the recovery.
  if (
    __userMe !== null &&
    __userMeSub !== undefined &&
    isOtherSession(__userMeSub)
  ) {
    __userMe = null;
    __userMeSub = undefined;
  }
  if (__userMe !== null) {
    return __userMe;
  }
  // A holder rather than a plain local so the body below can recognise its
  // own promise as the cached one. Filled in immediately after, which is
  // always before any await inside can resume.
  const attempt: { request?: Promise<UserMeResponse | false> } = {};
  attempt.request = (async () => {
    const { profile, aborted, sessionGone, sub } = await requestUserMe(
      (sub) => {
        if (__userMe === attempt.request) __userMeSub = sub;
      },
    );
    if (__userMe === attempt.request) __userMeSub = sub;
    // Un-cache a timeout, and ONLY a timeout. Every other falsy answer is
    // a conclusion about the account — signed out, a 401, a rejected token
    // — and stays remembered; re-deriving those would put an /auth/refresh
    // behind every getUserMe() call for every logged-out player, which is
    // the storm, not the fix. A deadline we imposed ourselves concluded
    // nothing, so leaving it cached would strand a merely-slow connection
    // as "signed out" for the rest of the session: no player-scoped
    // settings, no cosmetics, no verified badge, recoverable only by
    // reloading. Same shape as fetchCosmetics, for the same reason.
    // Remembering an unreachable backend so the retry is not paid at full
    // price is OPE-403.
    //
    // Cleared here rather than from a .then on the request: this runs
    // before the promise resolves, so a caller awaiting it cannot observe
    // the timed-out answer still cached. attempt.request is always set by
    // now — this line can only be reached after an await.
    //
    // Likewise one fetched for a session that's gone by the time it landed
    // (signed out, or a portal switch to another account while it was in
    // flight): it's the old account's answer, and cached it would be the
    // next session's getUserMe(). Its own caller still gets it.
    if ((aborted || sessionGone) && __userMe === attempt.request) {
      __userMe = null;
    }
    return profile;
  })();
  __userMe = attempt.request;
  __userMeSub = undefined;
  return attempt.request;
}

export function invalidateUserMe() {
  __userMe = null;
}

/**
 * The profile as it is now, for a caller that needs it fresh but must not
 * disturb everyone else's copy: getUserMe's cache is left as it was whatever
 * this answers, so a failed request can never stand in for a good profile.
 */
export async function fetchUserMeUncached(): Promise<UserMeResponse | false> {
  return (await requestUserMe()).profile;
}

export type DeleteAccountResult =
  // 204: deletion queued — the server deletes the account 24 hours later.
  | { ok: true }
  // 401: missing/unknown/expired refresh token — already logged out, and the
  // server cleared the cookie.
  | { ok: false; code: "logged_out" }
  // 403: refused by policy. `message` is the server's player-facing reason
  // (root player / banned account), shown as-is.
  | { ok: false; code: "forbidden"; message?: string }
  // 429: the global deletion rate limit (one per 20 minutes across all
  // players) — nothing was queued, try again later.
  | { ok: false; code: "rate_limited" }
  // Anything else: the client shows a "contact support" failure.
  | { ok: false; code: "failed" };

// DELETE /users/@me — queues the account for deletion; the server performs it
// 24 hours later, and only support can cancel in the meantime (there is no
// self-service cancel endpoint). The HttpOnly refresh cookie is the credential
// (same as /auth/logout), so no Authorization header. On 204 every session on
// every device is invalidated and the cookie is cleared — callers drop local
// auth state themselves and must NOT call /auth/logout afterwards. Signing in
// again during the 24 hours works but does not cancel the deletion.
export async function deleteAccount(): Promise<DeleteAccountResult> {
  try {
    const response = await fetch(`${getApiBase()}/users/@me`, {
      method: "DELETE",
      credentials: "include",
    });
    if (response.status === 401) {
      return { ok: false, code: "logged_out" };
    }
    if (response.status === 403) {
      const body = await response.json().catch(() => null);
      return {
        ok: false,
        code: "forbidden",
        message: typeof body?.message === "string" ? body.message : undefined,
      };
    }
    if (response.status === 429) {
      return { ok: false, code: "rate_limited" };
    }
    if (!response.ok) {
      console.error(
        "deleteAccount: request failed",
        response.status,
        response.statusText,
      );
      return { ok: false, code: "failed" };
    }
    return { ok: true };
  } catch (e) {
    console.error("deleteAccount: request failed", e);
    return { ok: false, code: "failed" };
  }
}

// POST /marketing/consent — record the player's marketing-email choice
// (client-driven consent). Called by the consent toast and account settings.
// Invalidates the cached /users/@me so the new decision is reflected on the
// next read. Returns true on success.
export async function setMarketingConsent(
  consented: boolean,
): Promise<boolean> {
  try {
    const response = await fetch(`${getApiBase()}/marketing/consent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: await getAuthHeader(),
      },
      body: JSON.stringify({ consented }),
    });
    if (response.status === 401) {
      await logOut();
      return false;
    }
    if (!response.ok) {
      console.error(
        "setMarketingConsent: request failed",
        response.status,
        response.statusText,
      );
      return false;
    }
    invalidateUserMe();
    return true;
  } catch (e) {
    console.error("setMarketingConsent: request failed", e);
    return false;
  }
}

export type SetVisibilityResult =
  // 200: the stored setting, as the server echoes it.
  | { ok: true; hidden: boolean }
  // 401: the session is gone; logOut() has already run.
  | { ok: false; code: "logged_out" }
  // Anything else (400, 429, 5xx, network, unreadable body): nothing to act on
  // beyond "try again".
  | { ok: false; code: "failed" };

// PUT /users/@me/<setting> { hidden }: the one write path behind every privacy
// toggle, so each setter differs only in its endpoint. Idempotent: the body is
// the desired state. Invalidates the cached /users/@me on success so the next
// read reflects it.
async function putVisibility(
  setting: "level_visibility" | "search_visibility",
  hidden: boolean,
): Promise<SetVisibilityResult> {
  try {
    const response = await fetch(`${getApiBase()}/users/@me/${setting}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: await getAuthHeader(),
      },
      body: JSON.stringify({ hidden }),
    });
    if (response.status === 401) {
      await logOut();
      return { ok: false, code: "logged_out" };
    }
    if (!response.ok) {
      console.error(
        `PUT ${setting}: request failed`,
        response.status,
        response.statusText,
      );
      return { ok: false, code: "failed" };
    }
    const parsed = VisibilityResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.error(`PUT ${setting}: Zod validation failed`, parsed.error);
      return { ok: false, code: "failed" };
    }
    invalidateUserMe();
    return { ok: true, hidden: parsed.data.hidden };
  } catch (e) {
    console.error(`PUT ${setting}: request failed`, e);
    return { ok: false, code: "failed" };
  }
}

export type SetStaffTagResult =
  | { ok: true; showStaffTag: boolean }
  | { ok: false; code: "logged_out" }
  // The account changed before the request went out (stillWanted false).
  | { ok: false; code: "cancelled" }
  // Not saved, or not known to be. `refused`: the API answered 4xx, so it
  // certainly wasn't stored. Without it (a timeout, a network error, a 5xx
  // or an unreadable answer) it may have been.
  | { ok: false; code: "failed"; refused?: true };

// How long a staff tag save may take before it counts as failed.
export const STAFF_TAG_SAVE_TIMEOUT_MS = 10_000;

// PUT /users/@me/staff_tag { show }: "Show staff tag", staff only (403 for
// anyone else). Idempotent: the body is the desired state. Invalidates the
// cached /users/@me on success; the game server reads the new value at the
// next join.
//
// `stillWanted` is asked once the bearer token is in hand, just before the
// PUT, and again on a 401, as saveCardLoadout does: reading the token can
// wait on a refresh, and a sign-out or another account's sign-in meanwhile
// must neither get this choice nor be signed out by this request's 401.
export async function setStaffTagVisibility(
  show: boolean,
  stillWanted: () => boolean = () => true,
): Promise<SetStaffTagResult> {
  try {
    const authorization = await getAuthHeader();
    if (!stillWanted()) return { ok: false, code: "cancelled" };
    const response = await fetch(`${getApiBase()}/users/@me/staff_tag`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: authorization,
      },
      body: JSON.stringify({ show }),
      // A save that never answers would hold up every later one (they run
      // one at a time, StaffTagSave.ts): give up and count it as failed.
      signal: AbortSignal.timeout(STAFF_TAG_SAVE_TIMEOUT_MS),
    });
    if (response.status === 401) {
      if (!stillWanted()) return { ok: false, code: "cancelled" };
      await logOut();
      return { ok: false, code: "logged_out" };
    }
    if (!response.ok) {
      console.error(
        "PUT staff_tag: request failed",
        response.status,
        response.statusText,
      );
      return response.status >= 400 && response.status < 500
        ? { ok: false, code: "failed", refused: true }
        : { ok: false, code: "failed" };
    }
    const parsed = StaffTagResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.error("PUT staff_tag: Zod validation failed", parsed.error);
      return { ok: false, code: "failed" };
    }
    invalidateUserMe();
    return { ok: true, showStaffTag: parsed.data.showStaffTag };
  } catch (e) {
    console.error("PUT staff_tag: request failed", e);
    return { ok: false, code: "failed" };
  }
}

// "Hide my level".
export function setLevelVisibility(
  hidden: boolean,
): Promise<SetVisibilityResult> {
  return putVisibility("level_visibility", hidden);
}

// "Keep my profile out of search engines" (the public profile page is served
// noindex).
export function setSearchVisibility(
  hidden: boolean,
): Promise<SetVisibilityResult> {
  return putVisibility("search_visibility", hidden);
}

// The sites a player can generate an identity token for. Fails closed: any
// error lands on an empty list, which hides the account-settings card.
export async function getIdentityTokenAudiences(): Promise<string[]> {
  const { audiences } = await getServedConfig(
    "public/identity_token/audiences",
    IdentityTokenAudiencesResponseSchema,
    { audiences: [] },
  );
  return audiences;
}

export type IdentityTokenResult =
  | { ok: true; data: IdentityTokenResponse }
  // 401: the session is gone.
  | { ok: false; code: "logged_out" }
  // 429: more than 10 requests/min from this IP.
  | { ok: false; code: "rate_limited" }
  | { ok: false; code: "failed" };

// POST /users/@me/identity_token — mint a 10-minute token proving which
// account the player owns, valid only on `audience`. Nothing is stored
// server-side and callers must not cache it: mint a fresh one per request.
export async function createIdentityToken(
  audience: string,
): Promise<IdentityTokenResult> {
  try {
    const response = await fetch(`${getApiBase()}/users/@me/identity_token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: await getAuthHeader(),
      },
      body: JSON.stringify({ audience }),
    });
    if (response.status === 401) {
      return { ok: false, code: "logged_out" };
    }
    if (response.status === 429) {
      return { ok: false, code: "rate_limited" };
    }
    if (!response.ok) {
      console.error(
        "createIdentityToken: request failed",
        response.status,
        response.statusText,
      );
      return { ok: false, code: "failed" };
    }
    const parsed = IdentityTokenResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.error("createIdentityToken: invalid response", parsed.error);
      return { ok: false, code: "failed" };
    }
    return { ok: true, data: parsed.data };
  } catch (e) {
    console.error("createIdentityToken: request failed", e);
    return { ok: false, code: "failed" };
  }
}

export type UpdateUsernameResult =
  | { ok: true; data: PutUsernameResponse }
  | { ok: false; code: "invalid"; message?: string }
  | { ok: false; code: "profane" }
  | { ok: false; code: "taken" }
  // A subscriber asked for a bare name another subscriber holds. Nothing was
  // written and no cooldown was spent; resubmit with acceptSuffixed to take
  // the numbered form (spec, 10 Sept 2026).
  | { ok: false; code: "bare_taken"; base: string }
  | { ok: false; code: "cooldown"; retryAfterSeconds: number | null }
  | { ok: false; code: "failed" };

// PUT /users/@me/username — renames the account username. Every failure is
// atomic (no name change, no cooldown consumed). The surviving plain 409
// bodies ("name equals an existing public id" and "suffix space exhausted")
// map to "taken": the user remedy is the same — pick another name. A 409
// carrying code BARE_NAME_TAKEN maps to "bare_taken": the caller offers the
// numbered form and, on yes, calls again with `acceptSuffixed`. Invalidates
// the cached /users/@me on success so the next read reflects the new name.
//
// Against an API that predates the strict rule, a held bare name still comes
// back as a 200 with `bareClaim: "unavailable"` — a real rename that consumed
// the cooldown — so `ok: true` callers must still read `data.bareClaim` and
// say so (see UsernamePanel.warnBareClaimUnavailable).
export async function updateUsername(
  username: string,
  opts: { acceptSuffixed?: boolean } = {},
): Promise<UpdateUsernameResult> {
  try {
    const response = await fetch(`${getApiBase()}/users/@me/username`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: await getAuthHeader(),
      },
      body: JSON.stringify(
        opts.acceptSuffixed ? { username, acceptSuffixed: true } : { username },
      ),
    });
    if (response.status === 401) {
      await logOut();
      return { ok: false, code: "failed" };
    }
    if (response.status === 400) {
      const body = await response.json().catch(() => null);
      if (body?.code === "USERNAME_PROFANE") {
        return { ok: false, code: "profane" };
      }
      return {
        ok: false,
        code: "invalid",
        message: typeof body?.reason === "string" ? body.reason : undefined,
      };
    }
    if (response.status === 409) {
      const body = await response.json().catch(() => null);
      if (body?.code === "BARE_NAME_TAKEN") {
        return {
          ok: false,
          code: "bare_taken",
          base: typeof body.base === "string" ? body.base : username,
        };
      }
      return { ok: false, code: "taken" };
    }
    if (response.status === 429) {
      const retryAfter = response.headers.get("Retry-After");
      const seconds = retryAfter === null ? NaN : Number(retryAfter);
      return {
        ok: false,
        code: "cooldown",
        retryAfterSeconds: Number.isFinite(seconds) ? seconds : null,
      };
    }
    if (!response.ok) {
      console.error(
        "updateUsername: request failed",
        response.status,
        response.statusText,
      );
      return { ok: false, code: "failed" };
    }
    const parsed = PutUsernameResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.error("updateUsername: Zod validation failed", parsed.error);
      return { ok: false, code: "failed" };
    }
    invalidateUserMe();
    return { ok: true, data: parsed.data };
  } catch (e) {
    console.error("updateUsername: request failed", e);
    return { ok: false, code: "failed" };
  }
}

// GET /creators/code/:code — public lookup for a creator by their code
// (Creator Code programme), e.g. to preview/prefill an openfront.io/c/CODE
// share link before binding. No auth. 404 means the code doesn't resolve to
// any (active) creator; folds into null along with every other failure —
// callers can't act on the difference.
export async function getCreatorByCode(
  code: string,
): Promise<{ code: string; displayName: string } | null> {
  try {
    const response = await fetch(
      `${getApiBase()}/creators/code/${encodeURIComponent(code)}`,
      { headers: { Accept: "application/json" } },
    );
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      console.error(
        "getCreatorByCode: request failed",
        response.status,
        response.statusText,
      );
      return null;
    }
    const parsed = PublicCreatorSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.error("getCreatorByCode: Zod validation failed", parsed.error);
      return null;
    }
    return { code: parsed.data.code, displayName: parsed.data.displayName };
  } catch (e) {
    console.error("getCreatorByCode: request failed", e);
    return null;
  }
}

export type SetCreatorCodeResult =
  | { ok: true; creator: { code: string; displayName: string } }
  | {
      ok: false;
      code:
        | "invalid"
        | "not_found"
        | "self_referral"
        | "failed"
        | "rate_limited";
    }
  | { ok: false; code: "cooldown"; retryAfterSeconds: number | null };

const SET_CREATOR_CODE_ERROR_CODES = [
  "invalid",
  "not_found",
  "self_referral",
] as const;
type SetCreatorCodeErrorCode = (typeof SET_CREATOR_CODE_ERROR_CODES)[number];
function isSetCreatorCodeErrorCode(
  value: unknown,
): value is SetCreatorCodeErrorCode {
  return (
    typeof value === "string" &&
    (SET_CREATOR_CODE_ERROR_CODES as readonly string[]).includes(value)
  );
}

// PUT /users/@me/creator {code} — binds (or switches) the caller's supported
// creator (Creator Code programme). One bind/switch consumes a 7-day change
// cooldown before the next one is allowed; re-confirming the SAME creator is
// a no-op 200 that does not consume it (handled server-side).
//
// This endpoint answers its own failures with a body carrying `code` — a 400
// for invalid/not_found/self_referral, and its own 429 for the cooldown
// (with a Retry-After header). But it also sits behind a SEPARATE, shared
// 10s debounce in front of every mutating endpoint, which can ALSO 429 —
// and that response carries no `ok`/`code` fields at all. Only trust
// `code === "cooldown"` to mean the real 7-day cooldown; any other 429 (the
// debounce, or anything unrecognized) maps to "rate_limited".
//
// Invalidates the cached /users/@me on success so the bound creator (and the
// fresh cooldown) show up on the next read.
export async function setCreatorCode(
  code: string,
): Promise<SetCreatorCodeResult> {
  try {
    const response = await fetch(`${getApiBase()}/users/@me/creator`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: await getAuthHeader(),
      },
      body: JSON.stringify({ code }),
    });
    if (response.status === 401) {
      await logOut();
      return { ok: false, code: "failed" };
    }
    if (response.status === 400) {
      const body = await response.json().catch(() => null);
      const bodyCode: unknown = body?.code;
      return {
        ok: false,
        code: isSetCreatorCodeErrorCode(bodyCode) ? bodyCode : "failed",
      };
    }
    if (response.status === 429) {
      const body = await response.json().catch(() => null);
      if (body?.code === "cooldown") {
        const retryAfter = response.headers.get("Retry-After");
        const seconds = retryAfter === null ? NaN : Number(retryAfter);
        return {
          ok: false,
          code: "cooldown",
          retryAfterSeconds: Number.isFinite(seconds) ? seconds : null,
        };
      }
      return { ok: false, code: "rate_limited" };
    }
    if (!response.ok) {
      console.error(
        "setCreatorCode: request failed",
        response.status,
        response.statusText,
      );
      return { ok: false, code: "failed" };
    }
    const parsed = PutCreatorResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.error("setCreatorCode: Zod validation failed", parsed.error);
      return { ok: false, code: "failed" };
    }
    invalidateUserMe();
    return { ok: true, creator: parsed.data.creator };
  } catch (e) {
    console.error("setCreatorCode: request failed", e);
    return { ok: false, code: "failed" };
  }
}

export type ClearCreatorCodeResult =
  | { ok: true }
  | { ok: false; code: "rate_limited" | "failed" };

// DELETE /users/@me/creator — unbinds the caller's supported creator, if any
// (Creator Code programme). Always safe: unbinding is never gated by the
// 7-day change cooldown (that cooldown only governs the NEXT bind, whose
// anchor moves to "now" on unbind) — so unlike setCreatorCode's 429, a 429
// here can only ever be the shared 10s mutation debounce, never a real
// cooldown, and maps straight to "rate_limited". Invalidates the cached
// /users/@me on success so the cleared binding shows up on the next read.
export async function clearCreatorCode(): Promise<ClearCreatorCodeResult> {
  try {
    const response = await fetch(`${getApiBase()}/users/@me/creator`, {
      method: "DELETE",
      headers: {
        Authorization: await getAuthHeader(),
      },
    });
    if (response.status === 401) {
      await logOut();
      return { ok: false, code: "failed" };
    }
    if (response.status === 429) {
      return { ok: false, code: "rate_limited" };
    }
    if (!response.ok) {
      console.error(
        "clearCreatorCode: request failed",
        response.status,
        response.statusText,
      );
      return { ok: false, code: "failed" };
    }
    invalidateUserMe();
    return { ok: true };
  } catch (e) {
    console.error("clearCreatorCode: request failed", e);
    return { ok: false, code: "failed" };
  }
}

// GET /users/@me/tribe_names — the player's purchased custom tribe names plus
// the current purchase price. Auth required; returns false when logged out or
// on any error (callers show a login/empty state rather than a hard failure).
export async function getMyTribeNames(): Promise<
  GetMyTribeNamesResponse | false
> {
  try {
    const response = await fetch(`${getApiBase()}/users/@me/tribe_names`, {
      headers: {
        Authorization: await getAuthHeader(),
      },
    });
    if (response.status === 401) {
      await logOut();
      return false;
    }
    if (!response.ok) {
      console.error(
        "getMyTribeNames: request failed",
        response.status,
        response.statusText,
      );
      return false;
    }
    const parsed = GetMyTribeNamesResponseSchema.safeParse(
      await response.json(),
    );
    if (!parsed.success) {
      console.error("getMyTribeNames: Zod validation failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch (e) {
    console.error("getMyTribeNames: request failed", e);
    return false;
  }
}

// The branch key the shared spend helper returns when a refund or chargeback
// has left the wallet negative. A machine key, never prose: it must not reach
// the player, which is what happened before the debt paths were handled.
//
// Since OPE-389 the API sends it as `code`; before that the same token was
// the `reason`, which is exactly why it used to be rendered. One constant
// because the token is the same either way.
const DEBT_REFUSAL_CODE = "insufficient_balance_debt";

// Stands in for a `code` key that is present but is not a usable machine key
// (42, "", null). That is not the same as absent: the server did mean to send
// a code, so falling back to matching its English would be reading a body we
// have already established we do not understand. Nothing maps this, so every
// caller lands on its generic failure. Not a valid identifier, so no code the
// API could ever add collides with it.
const UNUSABLE_REFUSAL_CODE = " unusable";

// The stable machine key the API puts beside the prose `reason` in a 400
// (OPE-389). `undefined` means the key is absent — an older server that
// predates the codes, or a body that is not a refusal at all — and only that
// leaves the caller on its pre-OPE-389 string matching. Nothing but the
// presence and identity of this key is trusted: it is never rendered or
// logged.
function refusalCode(body: unknown): string | undefined {
  if (body === null || typeof body !== "object" || !("code" in body)) {
    return undefined;
  }
  const code = (body as { code?: unknown }).code;
  return typeof code === "string" && code !== "" ? code : UNUSABLE_REFUSAL_CODE;
}

// Reads the debt refusal off a 400 body for every spend path. Returns
// undefined when this is not that refusal, so the caller carries on matching
// its own reasons; otherwise it returns the result the caller should return.
//
// The amount IS the message ("your balance is X in debt"), so a debt we
// cannot state is worse than a generic failure — it would render a blank, or
// "[object Object]", at the player. A string of digits only: the API sends a
// stringified positive bigint, so everything else (missing, empty, negative,
// an object) fails closed.
//
// Type-checked before the pattern rather than stringified into it, because
// String() launders things that are not amounts into ones that look like
// amounts: String(300) and String([300]) are both "300". Whatever the API
// starts sending, it has to be the string it promises.
//
// `context` is the calling function's name as a literal at each call site.
// Nothing from the body reaches the warn: an amount we rejected is by
// definition one we do not understand.
function parseDebtRefusal(
  body: unknown,
  context: string,
):
  | { ok: false; code: "debt"; debt: string }
  | { ok: false; code: "failed" }
  | undefined {
  const code = refusalCode(body);
  // `code` when the server sends one, the old prose token only when it does
  // not: production can lag the API, so the string match stays as a fallback
  // and never as an override.
  const isDebt =
    code !== undefined
      ? code === DEBT_REFUSAL_CODE
      : (body as { reason?: unknown } | null | undefined)?.reason ===
        DEBT_REFUSAL_CODE;
  if (!isDebt) return undefined;
  const debt = (body as { debt?: unknown } | null | undefined)?.debt;
  if (typeof debt !== "string" || !/^\d+$/.test(debt)) {
    console.warn(`${context}: debt refusal with no usable amount`);
    return { ok: false, code: "failed" };
  }
  return { ok: false, code: "debt", debt };
}

export type PurchaseTribeNameResult =
  | { ok: true; data: PostTribeNameResponse }
  // 400 "Insufficient balance": the balance moved since the client's
  // pre-check. Nothing charged.
  | { ok: false; code: "insufficient_balance" }
  // 400 insufficient_balance_debt: a refund/chargeback left the wallet
  // negative; `debt` (bigint string) must be settled before anything is
  // spendable. Nothing charged.
  | { ok: false; code: "debt"; debt: string }
  // 400: the name itself was refused. Each of the server's refusal codes
  // maps to a code the caller translates — none of them reach the player as
  // the server's English. See TRIBE_NAME_REFUSAL_CODES for why the set is an
  // allowlist.
  | { ok: false; code: "invalid_charset" }
  | { ok: false; code: "invalid_no_letter" }
  | { ok: false; code: "not_allowed" }
  // The length rule carries its bounds, so the caller interpolates them.
  | { ok: false; code: "length"; min: number; max: number }
  // 409: the name is already taken (names are globally unique).
  | { ok: false; code: "duplicate" }
  // 429: buying names too fast. `retryAfterSeconds` from the Retry-After
  // header (null when absent/unparseable).
  | { ok: false; code: "rate_limited"; retryAfterSeconds: number | null }
  | { ok: false; code: "failed" };

// The endpoint's refusal codes, mapped to the codes the caller translates
// (OPE-389). The server's `code` is the branch key; its `reason` is English
// documentation and is never read for meaning and never rendered.
//
// An allowlist rather than a denylist, because the failure mode is
// asymmetric. Anything unrecognised becomes a generic failure — mildly
// unhelpful. Echoing anything unrecognised puts the next machine branch key
// the API adds straight on the player's screen, which is how
// "insufficient_balance_debt" came to be displayed as an error message.
//
// `no_letter` is renamed on the way in: the caller's `invalid_no_letter` is
// pre-existing public API of this module, so the two vocabularies are mapped
// here rather than one being churned to match the other.
//
// A Map rather than an object literal because the key comes off the wire:
// a plain lookup of "constructor" or "toString" returns something from
// Object.prototype instead of undefined, and that is not a refusal code.
const TRIBE_NAME_REFUSAL_CODES = new Map<
  string,
  "invalid_charset" | "invalid_no_letter" | "not_allowed"
>([
  ["invalid_charset", "invalid_charset"],
  ["no_letter", "invalid_no_letter"],
  ["not_allowed", "not_allowed"],
]);

// The same refusals keyed on the server's exact English, for a server that
// predates OPE-389 and sends no `code`. Production can lag the API, so this
// stays — but only as the fallback. If the API rewords one of these on an
// older deployment the player gets the generic failure, which is the safe
// direction.
const LEGACY_TRIBE_NAME_REFUSAL_REASONS = new Map<
  string,
  "invalid_charset" | "invalid_no_letter" | "not_allowed"
>([
  [
    "Name may only contain letters, numbers, spaces, and ' - . _ ! ?",
    "invalid_charset",
  ],
  ["Name must contain a letter", "invalid_no_letter"],
  ["This name is not allowed", "not_allowed"],
]);
// The length rule interpolates its bounds ("Name must be 3-24 characters"),
// so on a pre-OPE-389 server — where the numbers are only in the prose — it
// is matched by shape rather than listed. Anchored and digit-specific: a
// bare "Name must be " prefix would pass through anything the API ever chose
// to start that way, which is the denylist failure this is meant to avoid.
// The bounds are captured so the caller can translate the message instead of
// rendering the server's English.
const TRIBE_NAME_LENGTH_REASON_RE = /^Name must be (\d+)-(\d+) characters$/;

function legacyTribeNameInvalidResult(
  reason: string,
): PurchaseTribeNameResult | undefined {
  const bounds = proseBounds(reason);
  if (bounds !== undefined) return { ok: false, code: "length", ...bounds };
  const code = LEGACY_TRIBE_NAME_REFUSAL_REASONS.get(reason);
  return code === undefined ? undefined : { ok: false, code };
}

// A single `length` bound. The bounds are what the message says, so an
// unusable one is not usable at all: a positive safe integer or nothing.
function isUsableBound(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

// The `length` bounds as a range, or nothing. Validated as a pair rather than
// one at a time: `{min: 24, max: 3}` is two individually plausible numbers
// and one impossible range, and it would render as "24-3" at the player.
//
// Every source of bounds goes through here, including the ones scraped out of
// the prose. Digits in a sentence are not more trustworthy than numbers in a
// field — "Name must be 24-3 characters" and a 30-digit bound both parse.
function usableBounds(
  min: unknown,
  max: unknown,
): { min: number; max: number } | undefined {
  if (!isUsableBound(min) || !isUsableBound(max) || min > max) return undefined;
  return { min, max };
}

// The bounds the API sends as fields (OPE-389).
function bodyBounds(body: unknown): { min: number; max: number } | undefined {
  const record = body as Record<string, unknown> | null | undefined;
  return usableBounds(record?.min, record?.max);
}

// The bounds a pre-OPE-389 server only puts in the sentence.
function proseBounds(reason: string): { min: number; max: number } | undefined {
  const parsed = TRIBE_NAME_LENGTH_REASON_RE.exec(reason);
  return parsed === null
    ? undefined
    : usableBounds(Number(parsed[1]), Number(parsed[2]));
}

// Why the name was refused, keyed on the server's machine `code` (OPE-389).
// Returns undefined for a code this client does not know, which the caller
// turns into a generic failure — the code is never rendered.
function tribeNameInvalidResult(
  code: string,
  body: unknown,
): PurchaseTribeNameResult | undefined {
  if (code === "length") {
    const fromBody = bodyBounds(body);
    if (fromBody !== undefined) {
      return { ok: false, code: "length", ...fromBody };
    }
    // The bounds ARE the message, so there is nothing to render without
    // them. The prose still carries them on every server that sends this
    // code, so read them out of it rather than showing a blank range — and
    // hold them to the same standard, since a sentence can carry an
    // impossible range as easily as a field can. Only the length pattern is
    // tried here: a `length` code sitting next to some other refusal's prose
    // is a body we do not understand. Nothing usable either way is the
    // caller's generic failure.
    const reason = (body as { reason?: unknown } | null | undefined)?.reason;
    if (typeof reason !== "string") return undefined;
    const fromProse = proseBounds(reason);
    return fromProse === undefined
      ? undefined
      : { ok: false, code: "length", ...fromProse };
  }
  const mapped = TRIBE_NAME_REFUSAL_CODES.get(code);
  return mapped === undefined ? undefined : { ok: false, code: mapped };
}

// POST /users/@me/tribe_names — buy a custom tribe name (200 plutonium). The
// name is screened, charged, and goes live right away as `pending`; review is
// post-hoc and only takes bad names down. Spends hard currency, so callers
// should invalidate the cached /users/@me afterwards.
export async function purchaseTribeName(
  name: string,
): Promise<PurchaseTribeNameResult> {
  try {
    const response = await fetch(
      withClientPlatform(`${getApiBase()}/users/@me/tribe_names`),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: await getAuthHeader(),
        },
        body: JSON.stringify({ name }),
      },
    );
    if (response.status === 401) {
      await logOut();
      return { ok: false, code: "failed" };
    }
    if (response.status === 400) {
      const body = await response.json().catch(() => null);
      const reason = typeof body?.reason === "string" ? body.reason : "";
      const code = refusalCode(body);
      // Balance refusals first: both are branch keys the shared spend helper
      // emits, not prose to echo at the player.
      const debt = parseDebtRefusal(body, "purchaseTribeName");
      if (debt !== undefined) return debt;
      if (
        code === undefined
          ? reason === "Insufficient balance"
          : code === "insufficient_balance"
      ) {
        return { ok: false, code: "insufficient_balance" };
      }
      // `code` when the server sends one (OPE-389), the English only when it
      // does not — production can lag the API.
      const invalid =
        code === undefined
          ? legacyTribeNameInvalidResult(reason)
          : tribeNameInvalidResult(code, body);
      if (invalid !== undefined) return invalid;
      // Not logging the body: an unrecognised refusal is exactly the case
      // where we don't know what it contains.
      console.warn("purchaseTribeName: unrecognised 400 reason");
      return { ok: false, code: "failed" };
    }
    if (response.status === 409) {
      return { ok: false, code: "duplicate" };
    }
    if (response.status === 429) {
      const retryAfter = response.headers.get("Retry-After");
      const seconds = retryAfter === null ? NaN : Number(retryAfter);
      return {
        ok: false,
        code: "rate_limited",
        retryAfterSeconds: Number.isFinite(seconds) ? seconds : null,
      };
    }
    if (!response.ok) {
      console.error(
        "purchaseTribeName: request failed",
        response.status,
        response.statusText,
      );
      return { ok: false, code: "failed" };
    }
    const parsed = PostTribeNameResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.error("purchaseTribeName: Zod validation failed", parsed.error);
      return { ok: false, code: "failed" };
    }
    return { ok: true, data: parsed.data };
  } catch (e) {
    console.error("purchaseTribeName: request failed", e);
    return { ok: false, code: "failed" };
  }
}

export type BoostTribeNameResult =
  | { ok: true; data: PostTribeBoostResponse }
  // 400 "Insufficient balance": the balance moved since the client's
  // pre-check. Nothing charged.
  | { ok: false; code: "insufficient_balance" }
  // 400 insufficient_balance_debt: a refund/chargeback left the wallet
  // negative; `debt` (bigint string) must be settled before anything is
  // spendable. Distinct from the above because topping up is not the remedy.
  | { ok: false; code: "debt"; debt: string }
  // 404: not the caller's name, or it's no longer active (rejected/revoked).
  // Deliberately indistinguishable server-side — refresh the list.
  | { ok: false; code: "not_found" }
  | { ok: false; code: "failed" };

// POST /users/@me/tribe_names/:id/boosts — buy a 30-day boost for an active
// tribe name. Boosts stack without limit and the endpoint has no rate limit,
// so the Idempotency-Key is what stops a double-submit from charging twice:
// callers generate a fresh UUID per user-initiated click. Nothing is charged
// on any error. Spends hard currency — callers refresh /users/@me and the
// name list afterwards (boost state is only served by the list endpoint).
export async function boostTribeName(
  id: string,
  idempotencyKey: string,
): Promise<BoostTribeNameResult> {
  try {
    const response = await fetch(
      withClientPlatform(
        `${getApiBase()}/users/@me/tribe_names/${encodeURIComponent(id)}/boosts`,
      ),
      {
        method: "POST",
        headers: {
          Authorization: await getAuthHeader(),
          "Idempotency-Key": idempotencyKey,
        },
      },
    );
    if (response.status === 401) {
      await logOut();
      return { ok: false, code: "failed" };
    }
    if (response.status === 400) {
      const body = await response.json().catch(() => null);
      // Debt first, ahead of the catch-all below: collapsing it into
      // insufficient_balance sends a player with a negative wallet to the
      // top-up dialog, which cannot clear it. Safe above the string-reason
      // check — a body without a string reason is never the debt refusal.
      const debt = parseDebtRefusal(body, "boostTribeName");
      if (debt !== undefined) return debt;
      const code = refusalCode(body);
      if (code !== undefined) {
        // OPE-389: the only other refusal this endpoint has is the plain
        // shortfall. Anything else is a code this client has never heard of,
        // and guessing it is a shortfall would send the player to a top-up
        // that cannot help — the bug the debt branch was added to fix.
        if (code === "insufficient_balance") {
          return { ok: false, code: "insufficient_balance" };
        }
        console.warn("boostTribeName: unrecognised 400 code");
        return { ok: false, code: "failed" };
      }
      // Pre-OPE-389 server: any {"reason": "..."} is the player-facing 400
      // (a shortfall); {"resource": "id"} means a malformed id — a client
      // bug, not a player error, so it falls through to the generic failure.
      if (typeof body?.reason === "string") {
        return { ok: false, code: "insufficient_balance" };
      }
      // Body-free on purpose: an unrecognised 400 is exactly the case where we
      // do not know what the body contains, so it must not reach a log line.
      console.warn("boostTribeName: unrecognised 400 response");
      return { ok: false, code: "failed" };
    }
    if (response.status === 404) {
      return { ok: false, code: "not_found" };
    }
    if (!response.ok) {
      console.error(
        "boostTribeName: request failed",
        response.status,
        response.statusText,
      );
      return { ok: false, code: "failed" };
    }
    const parsed = PostTribeBoostResponseSchema.safeParse(
      await response.json(),
    );
    if (!parsed.success) {
      console.error("boostTribeName: Zod validation failed", parsed.error);
      return { ok: false, code: "failed" };
    }
    return { ok: true, data: parsed.data };
  } catch (e) {
    console.error("boostTribeName: request failed", e);
    return { ok: false, code: "failed" };
  }
}

// GET /public/tribe/:name — live stats for one custom tribe name. Public
// (no auth), so it works for any name, but 404s for names that are unknown,
// rejected/revoked, or whose owner is banned — that folds into false along
// with every other failure, since callers can't act on the difference.
export async function fetchTribeStats(
  name: string,
): Promise<TribeStatsResponse | false> {
  try {
    const res = await fetch(
      `${getApiBase()}/public/tribe/${encodeURIComponent(name)}`,
      { headers: { Accept: "application/json" } },
    );
    if (res.status !== 200) {
      console.warn(
        "fetchTribeStats: unexpected status",
        res.status,
        res.statusText,
      );
      return false;
    }
    const parsed = TribeStatsResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn("fetchTribeStats: Zod validation failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch (err) {
    console.warn("fetchTribeStats: request failed", err);
    return false;
  }
}

export type PurchaseWithCurrencyResult =
  // `amount` is what was charged, when the response says so. It differs from
  // the price the store showed when a sale started or ended in between.
  | { ok: true; amount?: number }
  // 400 "Insufficient balance": the balance moved since the client's
  // pre-check. Nothing charged.
  | { ok: false; code: "insufficient_balance" }
  // 400 insufficient_balance_debt: a refund/chargeback left the wallet
  // negative; `debt` (bigint string) must be settled before anything is
  // spendable. Nothing charged. Distinct from the above because buying more
  // currency is not the remedy.
  | { ok: false; code: "debt"; debt: string }
  // 409 "Already owned": the player already holds this cosmetic. Also what a
  // retry after a timed-out success returns — treat it as "already bought"
  // and refetch. Nothing charged. No payload: unlike the pack's 409 the body
  // carries no item list, only {error, message}.
  | { ok: false; code: "already_owned" }
  // 409 price_changed: the server would charge more than `expectedAmount`,
  // the price the store showed (a stale catalog, or a store experiment that
  // stopped since). Nothing charged. `amount` is the price now, when given.
  | { ok: false; code: "price_changed"; amount?: number }
  // 409 not_available: the item can't be bought right now (see
  // notAvailableRefusal). Nothing charged.
  | NotAvailableResult
  // `stillWanted` said no: the account changed, so nothing was sent (or a
  // 401 came back for a token that's no longer the session's).
  | { ok: false; code: "cancelled" }
  | { ok: false; code: "failed" };

/**
 * What a purchase tells the server about the price it showed: the server
 * refuses with 409 price_changed rather than charge more than
 * `expectedAmount`. `platform` is the storefront (store experiments never
 * apply on Steam).
 */
export interface PurchasePriceCheck {
  expectedAmount?: number;
  platform?: "web" | "crazygames" | "steam";
}

function priceCheckFields(check: PurchasePriceCheck | undefined): object {
  if (check === undefined) return {};
  return {
    ...(check.expectedAmount !== undefined &&
    Number.isSafeInteger(check.expectedAmount) &&
    check.expectedAmount >= 0
      ? { expectedAmount: check.expectedAmount }
      : {}),
    ...(check.platform !== undefined ? { platform: check.platform } : {}),
  };
}

/**
 * A 409 body's price_changed refusal, or null for any other 409. Only the
 * two fields are read, and nothing of the body is logged.
 */
function priceChangedRefusal(
  body: unknown,
): { ok: false; code: "price_changed"; amount?: number } | null {
  const fields = (body ?? {}) as { reason?: unknown; amount?: unknown };
  if (fields.reason !== "price_changed") return null;
  const raw = fields.amount;
  const amount = Number(raw);
  return {
    ok: false,
    code: "price_changed",
    ...((typeof raw === "string" || typeof raw === "number") &&
    Number.isFinite(amount)
      ? { amount }
      : {}),
  };
}

/**
 * A purchase the shop refused because the item can't be bought right now
 * (409 not_available): rotated out of the weekly swap, retired, past its
 * season or limited window, or before it. `refusal` is the server's code,
 * which picks the message (notAvailableMessage in Cosmetics.ts).
 */
export type NotAvailableResult = {
  ok: false;
  code: "not_available";
  refusal: NotAvailableCode;
};

/**
 * A 409 body's not_available refusal, or null for any other 409. Read before
 * the price-change and already-owned answers; only the code is kept, and
 * nothing of the body is logged. A refusal without a code still counts (its
 * message is the generic "has left the store").
 */
export function notAvailableRefusal(body: unknown): NotAvailableResult | null {
  const parsed = NotAvailableRefusalSchema.safeParse(body);
  if (!parsed.success) return null;
  return { ok: false, code: "not_available", refusal: parsed.data.code ?? "" };
}

// POST /shop/purchase — buy a single cosmetic for hard or soft currency. The
// only spend path that takes soft currency. Any error means no debit and no
// grant. Callers invalidate the cached /users/@me on success.
export async function purchaseWithCurrency(
  cosmeticType: "pattern" | "skin" | "flag" | "crown" | "effect" | CardItemType,
  cosmeticName: string,
  currencyType: "hard" | "soft",
  colorPaletteName?: string,
  placement?: StorePlacement,
  priceCheck?: PurchasePriceCheck,
  stillWanted: () => boolean = () => true,
  // The item's catalog key, for analytics. An effect's is
  // `effect:<type>:<name>`, which its type and name alone don't give.
  itemKey = `${cosmeticType}:${cosmeticName}`,
): Promise<PurchaseWithCurrencyResult> {
  // A palette is tracked under its pattern, as the store's cards are.
  const end = trackCheckout({
    item: storeItemKey(itemKey),
    placement,
    price: priceCheck?.expectedAmount,
    currency: currencyOf(currencyType),
  });
  const result = await sendCurrencyPurchase(
    cosmeticType,
    cosmeticName,
    currencyType,
    colorPaletteName,
    placement,
    priceCheck,
    stillWanted,
  );
  endFromCurrencyResult(end, result);
  return result;
}

async function sendCurrencyPurchase(
  cosmeticType: "pattern" | "skin" | "flag" | "crown" | "effect" | CardItemType,
  cosmeticName: string,
  currencyType: "hard" | "soft",
  colorPaletteName: string | undefined,
  placement: StorePlacement | undefined,
  priceCheck: PurchasePriceCheck | undefined,
  stillWanted: () => boolean,
): Promise<PurchaseWithCurrencyResult> {
  try {
    // Asked once the token is in hand, as saveCardLoadout does: reading it
    // can refresh the JWT, and the refresh can pick up another tab's sign-in.
    const authorization = await getAuthHeader();
    if (!stillWanted()) return { ok: false, code: "cancelled" };
    const response = await fetch(
      withClientPlatform(`${getApiBase()}/shop/purchase`),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: authorization,
        },
        body: JSON.stringify({
          cosmeticType,
          cosmeticName,
          currencyType,
          colorPaletteName,
          ...(placement ? { placement } : {}),
          ...priceCheckFields(priceCheck),
        }),
      },
    );
    if (response.status === 401) {
      // A 401 for a token that's no longer the session's says nothing about
      // the session now, so it mustn't end it.
      if (!stillWanted()) return { ok: false, code: "cancelled" };
      await logOut();
      return { ok: false, code: "failed" };
    }
    if (response.status === 400) {
      const body = await response.json().catch(() => null);
      const reason = typeof body?.reason === "string" ? body.reason : "";
      const debt = parseDebtRefusal(body, "purchaseWithCurrency");
      if (debt !== undefined) return debt;
      if (reason === "Insufficient balance") {
        return { ok: false, code: "insufficient_balance" };
      }
      // Not logging the body: an unrecognised reason is exactly the case
      // where we don't know what it contains.
      console.warn("purchaseWithCurrency: unrecognised 400 reason");
      return { ok: false, code: "failed" };
    }
    if (response.status === 409) {
      // Read only for the not-available and price-change refusals; the
      // "Already owned" body carries no item list, and nothing of any of
      // them reaches a log line.
      const body = await response.json().catch(() => null);
      return (
        notAvailableRefusal(body) ??
        priceChangedRefusal(body) ?? {
          ok: false,
          code: "already_owned",
        }
      );
    }
    if (!response.ok) {
      console.error(
        "purchaseWithCurrency: request failed",
        response.status,
        response.statusText,
      );
      return { ok: false, code: "failed" };
    }
    // The purchase went through: an unreadable body only loses the amount.
    const body = await response.json().catch(() => null);
    const amount = Number(body?.amount);
    return {
      ok: true,
      amount:
        typeof body?.amount === "string" && Number.isFinite(amount)
          ? amount
          : undefined,
    };
  } catch (e) {
    console.error("purchaseWithCurrency: request failed", e);
    return { ok: false, code: "failed" };
  }
}

// How long the colour-set offers read and purchase may take. The read is
// optional (a purchase's reload waits on it), and a purchase past its
// deadline is reported as unconfirmed, so neither holds the page up.
export const COLOUR_SET_OFFERS_TIMEOUT_MS = 10_000;
export const COLOUR_SET_PURCHASE_TIMEOUT_MS = 30_000;

// GET /shop/colour-set-offers: the signed-in player's open colour-set offers
// (see ColourSetOfferSchema). false when it can't be read (or took too
// long); callers then show no offer.
export async function fetchColourSetOffers(): Promise<
  ColourSetOffer[] | false
> {
  try {
    const response = await fetch(`${getApiBase()}/shop/colour-set-offers`, {
      headers: { Authorization: await getAuthHeader() },
      signal: AbortSignal.timeout(COLOUR_SET_OFFERS_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.warn("fetchColourSetOffers: request failed", response.status);
      return false;
    }
    const parsed = ColourSetOffersResponseSchema.safeParse(
      await response.json(),
    );
    if (!parsed.success) {
      console.warn("fetchColourSetOffers: Zod validation failed");
      return false;
    }
    return parsed.data.offers;
  } catch (e) {
    console.warn("fetchColourSetOffers: request failed", e);
    return false;
  }
}

export type PurchaseColourSetResult =
  // `amount` is what was charged, when the response says so.
  | { ok: true; amount?: number }
  // 403 offer_unavailable: no open offer for the pattern in this currency
  // (expired, or never opened). Nothing charged.
  | { ok: false; code: "offer_unavailable" }
  | { ok: false; code: "insufficient_balance" }
  | { ok: false; code: "debt"; debt: string }
  // 409: one or more colours are owned already (also a retry after a
  // timed-out success). Nothing charged.
  | { ok: false; code: "already_owned"; ownedFlareNames: string[] }
  | { ok: false; code: "price_changed"; amount?: number }
  | NotAvailableResult
  // `stillWanted` said no once the token was read (another account signed
  // in meanwhile): nothing was sent.
  | { ok: false; code: "cancelled" }
  // No answer before the deadline. Giving up on the request doesn't undo it
  // on the server, so the order may have gone through.
  | { ok: false; code: "unconfirmed" }
  | { ok: false; code: "failed" };

// POST /shop/purchase/colour-set: buy some or all of a pattern's remaining
// colours through the colour-set offer, in one transaction. Any error means
// no debit and no grants. `stillWanted` is asked once the token is in hand,
// as purchaseWithCurrency does: reading it can refresh the JWT into another
// tab's sign-in, which would charge that account.
export async function purchaseColourSet(
  patternName: string,
  colorPaletteNames: string[],
  currencyType: "hard" | "soft",
  priceCheck?: PurchasePriceCheck,
  stillWanted: () => boolean = () => true,
): Promise<PurchaseColourSetResult> {
  const end = trackCheckout({
    item: `pattern:${patternName}`,
    price: priceCheck?.expectedAmount,
    currency: currencyOf(currencyType),
  });
  const result = await sendColourSetPurchase(
    patternName,
    colorPaletteNames,
    currencyType,
    priceCheck,
    stillWanted,
  );
  endFromCurrencyResult(end, result);
  return result;
}

async function sendColourSetPurchase(
  patternName: string,
  colorPaletteNames: string[],
  currencyType: "hard" | "soft",
  priceCheck: PurchasePriceCheck | undefined,
  stillWanted: () => boolean,
): Promise<PurchaseColourSetResult> {
  try {
    const authorization = await getAuthHeader();
    if (!stillWanted()) return { ok: false, code: "cancelled" };
    const response = await fetch(
      withClientPlatform(`${getApiBase()}/shop/purchase/colour-set`),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: authorization,
        },
        body: JSON.stringify({
          patternName,
          colorPaletteNames,
          currencyType,
          ...priceCheckFields(priceCheck),
        }),
        signal: AbortSignal.timeout(COLOUR_SET_PURCHASE_TIMEOUT_MS),
      },
    );
    if (response.status === 401) {
      // A 401 for a token that's no longer the session's says nothing about
      // the session now, so it mustn't end it.
      if (!stillWanted()) return { ok: false, code: "cancelled" };
      await logOut();
      return { ok: false, code: "failed" };
    }
    if (response.status === 403) {
      return { ok: false, code: "offer_unavailable" };
    }
    if (response.status === 400) {
      const body = await response.json().catch(() => null);
      const debt = parseDebtRefusal(body, "purchaseColourSet");
      if (debt !== undefined) return debt;
      if (body?.code === "insufficient_balance") {
        return { ok: false, code: "insufficient_balance" };
      }
      console.warn("purchaseColourSet: unrecognised 400 response");
      return { ok: false, code: "failed" };
    }
    if (response.status === 409) {
      const body = await response.json().catch(() => null);
      const notAvailable = notAvailableRefusal(body);
      if (notAvailable !== null) return notAvailable;
      const priceChanged = priceChangedRefusal(body);
      if (priceChanged !== null) return priceChanged;
      const owned: unknown = body?.ownedFlareNames;
      return {
        ok: false,
        code: "already_owned",
        ownedFlareNames: Array.isArray(owned)
          ? owned.filter((f): f is string => typeof f === "string")
          : [],
      };
    }
    if (!response.ok) {
      console.error("purchaseColourSet: request failed", response.status);
      return { ok: false, code: "failed" };
    }
    const body = await response.json().catch(() => null);
    const amount = Number(body?.amount);
    return {
      ok: true,
      amount:
        typeof body?.amount === "string" && Number.isFinite(amount)
          ? amount
          : undefined,
    };
  } catch (e) {
    console.error("purchaseColourSet: request failed", e);
    if (isAbortError(e)) return { ok: false, code: "unconfirmed" };
    return { ok: false, code: "failed" };
  }
}

export type PurchaseCosmeticPackResult =
  | { ok: true; data: PurchasePackResponse }
  // 400 "Insufficient balance": the balance moved since the client's
  // pre-check. Nothing charged.
  | { ok: false; code: "insufficient_balance" }
  // 400 insufficient_balance_debt: a refund/chargeback left the wallet
  // negative; `debt` (bigint string) must be settled before anything is
  // spendable. Nothing charged.
  | { ok: false; code: "debt"; debt: string }
  // 400 for a stale listing: pack not found / not for sale / zero price /
  // all items deleted.
  | { ok: false; code: "unavailable" }
  // 409: the player already owns one or more items (`ownedFlareNames` says
  // which). Also what a retry after a timed-out success returns — treat it as
  // "already bought" and refetch /users/@me. Nothing charged.
  | { ok: false; code: "already_owned"; ownedFlareNames: string[] }
  // 409 price_changed: see PurchaseWithCurrencyResult. Nothing charged.
  | { ok: false; code: "price_changed"; amount?: number }
  | NotAvailableResult
  | { ok: false; code: "failed" };

const PACK_UNAVAILABLE_REASONS = [
  "Pack not found",
  "Pack is not for sale",
  "Pack not available for hard currency",
  "Pack has no items",
  // A pattern item predating pack colours; an admin has to pick one.
  "Pack item is missing its color palette",
];

// POST /shop/purchase/pack — buy a cosmetic pack (see CosmeticPackSchema) for
// its hard-currency price, granting every item's flare in one transaction.
// Any error means no debit and no grants.
export async function purchaseCosmeticPack(
  packName: string,
  placement?: StorePlacement,
  priceCheck?: PurchasePriceCheck,
): Promise<PurchaseCosmeticPackResult> {
  const end = trackCheckout({
    item: `cosmeticPack:${packName}`,
    placement,
    price: priceCheck?.expectedAmount,
    currency: "plutonium",
  });
  const result = await sendCosmeticPackPurchase(
    packName,
    placement,
    priceCheck,
  );
  endFromCurrencyResult(end, result);
  return result;
}

async function sendCosmeticPackPurchase(
  packName: string,
  placement: StorePlacement | undefined,
  priceCheck: PurchasePriceCheck | undefined,
): Promise<PurchaseCosmeticPackResult> {
  try {
    const response = await fetch(
      withClientPlatform(`${getApiBase()}/shop/purchase/pack`),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: await getAuthHeader(),
        },
        body: JSON.stringify({
          packName,
          ...(placement ? { placement } : {}),
          ...priceCheckFields(priceCheck),
        }),
      },
    );
    if (response.status === 401) {
      await logOut();
      return { ok: false, code: "failed" };
    }
    if (response.status === 400) {
      const body = await response.json().catch(() => null);
      const reason = typeof body?.reason === "string" ? body.reason : "";
      // Hoisted above the shortfall match: the two reasons are distinct exact
      // strings, so the order between them makes no difference.
      const debt = parseDebtRefusal(body, "purchaseCosmeticPack");
      if (debt !== undefined) return debt;
      if (reason === "Insufficient balance") {
        return { ok: false, code: "insufficient_balance" };
      }
      if (PACK_UNAVAILABLE_REASONS.includes(reason)) {
        return { ok: false, code: "unavailable" };
      }
      // Body-free on purpose: an unrecognised 400 is exactly the case where we
      // do not know what the body contains, so it must not reach a log line.
      console.warn("purchaseCosmeticPack: unrecognised 400 response");
      return { ok: false, code: "failed" };
    }
    if (response.status === 409) {
      const body = await response.json().catch(() => null);
      const notAvailable = notAvailableRefusal(body);
      if (notAvailable !== null) return notAvailable;
      const priceChanged = priceChangedRefusal(body);
      if (priceChanged !== null) return priceChanged;
      const owned: unknown = body?.ownedFlareNames;
      return {
        ok: false,
        code: "already_owned",
        ownedFlareNames: Array.isArray(owned)
          ? owned.filter((f): f is string => typeof f === "string")
          : [],
      };
    }
    if (!response.ok) {
      console.error(
        "purchaseCosmeticPack: request failed",
        response.status,
        response.statusText,
      );
      return { ok: false, code: "failed" };
    }
    const parsed = PurchasePackResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.error(
        "purchaseCosmeticPack: Zod validation failed",
        parsed.error,
      );
      return { ok: false, code: "failed" };
    }
    return { ok: true, data: parsed.data };
  } catch (e) {
    console.error("purchaseCosmeticPack: request failed", e);
    return { ok: false, code: "failed" };
  }
}

// POST /rewards/:rewardId/claim — claims a single unclaimed reward and
// credits the balance atomically. "not_found" covers unknown, already-claimed
// and other players' rewards (indistinguishable by design); the usual cause is
// a double-click or a second device claiming first, so callers should re-fetch
// /users/@me and re-render rather than surface an error. `{ held }` is a reward
// that can't be claimed yet (e.g. "trust": level Plutonium on an account that
// isn't trusted): a 403 naming the hold, whose kind is passed on as named. It
// stays pending, so nothing is lost.
export async function claimReward(
  rewardId: string,
): Promise<ClaimRewardResponse | "not_found" | { held: string } | false> {
  try {
    const response = await fetch(
      withClientPlatform(
        `${getApiBase()}/rewards/${encodeURIComponent(rewardId)}/claim`,
      ),
      {
        method: "POST",
        headers: {
          Authorization: await getAuthHeader(),
        },
      },
    );
    if (response.status === 401) {
      await logOut();
      return false;
    }
    if (response.status === 404) return "not_found";
    if (response.status === 403) {
      const hold = ClaimRewardHeldResponseSchema.safeParse(
        await response.json().catch(() => null),
      );
      if (hold.success) return { held: hold.data.held };
    }
    if (!response.ok) {
      console.error(
        "claimReward: request failed",
        response.status,
        response.statusText,
      );
      return false;
    }
    const parsed = ClaimRewardResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.error("claimReward: Zod validation failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch (e) {
    console.error("claimReward: request failed", e);
    return false;
  }
}

// POST /rewards/claim-all — claims all pending rewards in one transaction.
// Succeeds (with an empty `claimed`) even when nothing is pending.
export async function claimAllRewards(): Promise<
  ClaimAllRewardsResponse | false
> {
  try {
    const response = await fetch(
      withClientPlatform(`${getApiBase()}/rewards/claim-all`),
      {
        method: "POST",
        headers: {
          Authorization: await getAuthHeader(),
        },
      },
    );
    if (response.status === 401) {
      await logOut();
      return false;
    }
    if (!response.ok) {
      console.error(
        "claimAllRewards: request failed",
        response.status,
        response.statusText,
      );
      return false;
    }
    const parsed = ClaimAllRewardsResponseSchema.safeParse(
      await response.json(),
    );
    if (!parsed.success) {
      console.error("claimAllRewards: Zod validation failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch (e) {
    console.error("claimAllRewards: request failed", e);
    return false;
  }
}

// What the caller wants to buy. `provider` is chosen explicitly by the client
// (see paymentsProvider() in Payments.ts) — the server never infers the rail.
// Exactly one identifier travels with each kind, and it is always a NAME: the
// endpoint has no priceId, because a Steam-only listing has no Stripe price.
//
// `handoffs` lists the handoffs this client can perform, so the server may
// answer with any of them. Omitted means the pre-inline set ("redirect" /
// "client_overlay") — and a server that predates the field ignores it and
// answers "redirect", which every caller must still handle. That is the
// upgrade path: the inline flow degrades to the redirect flow, never to a
// dead button.
export type PaymentsCheckoutRequest = (
  | { kind: "currency_pack"; packName: string }
  | { kind: "custom_currency"; hardAmount: number }
  | { kind: "subscription_tier"; tierName: string }
) & {
  provider: PaymentsProvider;
  handoffs?: PaymentsHandoff[];
  placement?: StorePlacement;
};

export type PaymentsCheckoutResult =
  | { ok: true; data: PaymentsCheckoutResponse }
  // A request this client should never have sent (400 "Bad request",
  // "Invalid hostname", soft_pack_not_purchasable) or a 200 body we could not
  // read. Not actionable by the player; log it and show a generic failure.
  | { ok: false; code: "client_bug" }
  // 403: the tier is sold only to players who own OpenFront on Steam.
  | { ok: false; code: "steam_licence_required" }
  // 400 "Pack not available" / "Tier not available": the catalog this client
  // rendered from is stale. Refetch cosmetics.json before showing the store
  // again.
  | { ok: false; code: "listing_stale" }
  // 400 listing_not_synced: the listing exists but the rail has not ingested
  // it yet. Transient — "try again later".
  | { ok: false; code: "retry_later" }
  // 400 kind_unavailable_on_provider: this rail does not sell this kind.
  // Today that is only a subscription on the Steam rail (Phase 9 not built);
  // custom_currency is sold on both rails since OPE-337. Reaching this from
  // the store means the UI and the server disagree.
  | {
      ok: false;
      code: "kind_unavailable_on_provider";
      provider: PaymentsProvider;
      kind: PaymentsKind;
    }
  // 400 provider_account_required: the account is not linked to that rail.
  // The remedy is to re-authenticate against it.
  | {
      ok: false;
      code: "provider_account_required";
      provider: PaymentsProvider;
    }
  | { ok: false; code: "unauthorized" }
  // 409 subscription_exclusivity: a subscription already exists on the OTHER
  // rail. `message` is the server's player-facing text and names the rail, so
  // show it as-is. `existingProvider` is always non-null here — a subscription
  // GRANTED by Steam ownership does not trigger this.
  | {
      ok: false;
      code: "subscription_exclusivity";
      message: string;
      existingProvider: PaymentsProvider;
      existingTier: string;
    }
  // 409 pending_provider_transaction: an earlier order on this rail is still
  // open. The player must finish or cancel it first.
  | {
      ok: false;
      code: "pending_provider_transaction";
      provider: PaymentsProvider;
    }
  // 409 already_subscribed: the player already holds THIS tier on THIS rail
  // (a double click, or the store offered a tier they have). Nothing was
  // charged.
  | { ok: false; code: "already_subscribed"; existingTier: string }
  // 409 subscription_past_due: the player's Stripe subscription failed to
  // renew and Stripe is still retrying it, so a second one would double-bill.
  // The recovery is fixing the card in the billing portal, which admits a
  // past_due subscription even though /users/@me does not return it.
  | { ok: false; code: "subscription_past_due" }
  // 409 starter_pack_used: the once-per-player starter pack was already
  // bought. Refused before any payment, so nothing was charged. `sentAs` is
  // the session (its subject) whose token the checkout carried: the account
  // that was refused, which may be neither the one shown nor the one signed
  // in by now.
  | { ok: false; code: "starter_pack_used"; sentAs: string | null }
  // 409 starter_pack_item_owned: the player already owns something in the
  // starter pack. Also before any payment. The server's list of owned items
  // is not passed on; the message does not need it.
  | { ok: false; code: "starter_pack_item_owned" }
  // 409 tier_change_unavailable_on_provider: a Steam subscriber tried to
  // change tier and Steam refused a second agreement while one is live, or
  // tier changes are switched off on that rail. `message` is the server's
  // player-facing text and says what to do (cancel in the Steam account,
  // subscribe again after it ends).
  | {
      ok: false;
      code: "tier_change_unavailable_on_provider";
      provider: PaymentsProvider;
      message: string;
    }
  // 429: one checkout per 60s per player. No order was minted.
  | { ok: false; code: "rate_limited"; retryAfterSeconds: number | null }
  // 501 provider_unavailable: the rail is switched off. Deliberately not a
  // 500 — nothing is broken, so don't report it as an error.
  | { ok: false; code: "provider_unavailable"; provider: PaymentsProvider }
  // 502 provider_error: the rail itself failed. Honour `retryable`; a retry
  // mints a FRESH order rather than resuming this one.
  | {
      ok: false;
      code: "provider_error";
      provider: PaymentsProvider;
      providerCode: string | null;
      retryable: boolean;
    }
  | { ok: false; code: "failed" };

// 400 reasons that mean this client sent something it never should have.
const CHECKOUT_CLIENT_BUG_REASONS = [
  "Bad request",
  "Invalid hostname",
  "soft_pack_not_purchasable",
];

// 400 reasons that mean the rendered catalog is stale.
const CHECKOUT_STALE_LISTING_REASONS = [
  "Pack not available",
  "Tier not available",
];

function readProvider(value: unknown): PaymentsProvider | null {
  return value === "steam" || value === "stripe" ? value : null;
}

function readRetryAfterSeconds(response: Response): number | null {
  const header = response.headers.get("Retry-After");
  const seconds = header === null ? NaN : Number(header);
  return Number.isFinite(seconds) ? seconds : null;
}

// POST /payments/checkout — mints an order on the chosen rail and says how to
// hand the player over to it. Replaces both legacy Stripe endpoints for packs,
// custom currency and subscription tiers.
//
// Unlike the legacy checkout helpers it replaced, failures are NOT collapsed
// to `false`:
// callers have to tell "the rail is off" from "you already have a pending
// Steam purchase" from "try again later", and each of those is a different
// thing to say to the player.
export async function createPaymentsCheckout(
  request: PaymentsCheckoutRequest,
): Promise<PaymentsCheckoutResult> {
  try {
    const authorization = await getAuthHeader();
    // From the token itself: getAuthHeader can refresh into another tab's
    // sign-in, and the session can have changed again since.
    const sentAs = authorization.startsWith("Bearer ")
      ? sessionSubOf(authorization.slice("Bearer ".length))
      : null;
    const response = await fetch(
      withClientPlatform(`${getApiBase()}/payments/checkout`),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: authorization,
        },
        body: JSON.stringify({
          ...request,
          hostname: window.location.origin,
        }),
      },
    );

    if (response.status === 401) {
      await logOut();
      return { ok: false, code: "unauthorized" };
    }
    if (response.status === 429) {
      return {
        ok: false,
        code: "rate_limited",
        retryAfterSeconds: readRetryAfterSeconds(response),
      };
    }

    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const reason = typeof body?.reason === "string" ? body.reason : "";
      const provider = readProvider(body?.provider);

      if (response.status === 400) {
        if (CHECKOUT_CLIENT_BUG_REASONS.includes(reason)) {
          // Body-free, like the other refusal logs. Kept at error (rather
          // than the warn the two unrecognised-400 paths use) because the
          // reason here is one we recognise and it means this client sent
          // something it never should have -- a real bug, not a refusal we
          // simply cannot classify.
          console.error("createPaymentsCheckout: client-bug 400 response");
          return { ok: false, code: "client_bug" };
        }
        if (CHECKOUT_STALE_LISTING_REASONS.includes(reason)) {
          return { ok: false, code: "listing_stale" };
        }
        if (reason === "listing_not_synced") {
          return { ok: false, code: "retry_later" };
        }
        if (reason === "kind_unavailable_on_provider") {
          const kind = PaymentsKindSchema.safeParse(body?.kind);
          if (provider !== null && kind.success) {
            return {
              ok: false,
              code: "kind_unavailable_on_provider",
              provider,
              kind: kind.data,
            };
          }
        }
        if (reason === "provider_account_required" && provider !== null) {
          return { ok: false, code: "provider_account_required", provider };
        }
      }

      if (response.status === 409) {
        if (reason === "subscription_exclusivity") {
          const existingProvider = readProvider(body?.existingProvider);
          // The 409 body always carries a non-null existingProvider; a body
          // without one is malformed, not the "granted subscription" case
          // (which does not 409 at all).
          if (existingProvider !== null) {
            return {
              ok: false,
              code: "subscription_exclusivity",
              message: typeof body?.message === "string" ? body.message : "",
              existingProvider,
              existingTier:
                typeof body?.existingTier === "string" ? body.existingTier : "",
            };
          }
        }
        if (reason === "pending_provider_transaction" && provider !== null) {
          return { ok: false, code: "pending_provider_transaction", provider };
        }
        if (reason === "subscription_past_due") {
          return { ok: false, code: "subscription_past_due" };
        }
        if (reason === "starter_pack_used") {
          return { ok: false, code: "starter_pack_used", sentAs };
        }
        if (reason === "starter_pack_item_owned") {
          return { ok: false, code: "starter_pack_item_owned" };
        }
        if (reason === "already_subscribed") {
          return {
            ok: false,
            code: "already_subscribed",
            existingTier:
              typeof body?.existingTier === "string" ? body.existingTier : "",
          };
        }
        if (
          reason === "tier_change_unavailable_on_provider" &&
          provider !== null
        ) {
          return {
            ok: false,
            code: "tier_change_unavailable_on_provider",
            provider,
            message: typeof body?.message === "string" ? body.message : "",
          };
        }
      }

      if (response.status === 403 && reason === "steam_licence_required") {
        return { ok: false, code: "steam_licence_required" };
      }

      if (response.status === 501 && provider !== null) {
        return { ok: false, code: "provider_unavailable", provider };
      }

      if (response.status === 502 && provider !== null) {
        return {
          ok: false,
          code: "provider_error",
          provider,
          providerCode: typeof body?.code === "string" ? body.code : null,
          // Absent means "don't retry": a retry mints a new order, so the
          // safe default is not to spend one.
          retryable: body?.retryable === true,
        };
      }

      console.error(
        "createPaymentsCheckout: request failed",
        response.status,
        reason,
      );
      return { ok: false, code: "failed" };
    }

    const parsed = PaymentsCheckoutResponseSchema.safeParse(
      await response.json(),
    );
    if (!parsed.success) {
      console.error(
        "createPaymentsCheckout: Zod validation failed",
        z.prettifyError(parsed.error),
      );
      return { ok: false, code: "failed" };
    }
    return { ok: true, data: parsed.data };
  } catch (e) {
    console.error("createPaymentsCheckout: request failed", e);
    return { ok: false, code: "failed" };
  }
}

export type FinalizeSteamOrderResult =
  // The server answered with one of four resolutions; `resolution` is passed
  // through untouched. Only "settled" means the credit landed, and only
  // "expired" means it definitively will not -- see SteamOrderResolutionSchema.
  | { ok: true; resolution: SteamOrderResolution }
  // 404: the order is unknown or belongs to someone else.
  | { ok: false; code: "not_found" }
  | { ok: false; code: "unauthorized" }
  | { ok: false; code: "failed" };

// POST /payments/steam/finalize — settles a Steam overlay purchase.
//
// `orderId` is the INTERNAL purchases id from the checkout response, not any
// id Steam reports over the microtransaction bridge.
//
// SAFETY: only call this once Steam has reported the dialog was AUTHORIZED. A
// client-channel order skips the server's abandon rule and finalizes
// unconditionally, so finalizing a dialog the player cancelled charges someone
// who walked away. On a cancelled or declined dialog, do nothing and let the
// server-side sweeper resolve the order.
export async function finalizeSteamOrder(
  orderId: string,
): Promise<FinalizeSteamOrderResult> {
  try {
    const response = await fetch(`${getApiBase()}/payments/steam/finalize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: await getAuthHeader(),
      },
      body: JSON.stringify({ orderId }),
    });
    if (response.status === 401) {
      await logOut();
      return { ok: false, code: "unauthorized" };
    }
    if (response.status === 404) {
      return { ok: false, code: "not_found" };
    }
    if (!response.ok) {
      console.error(
        "finalizeSteamOrder: request failed",
        response.status,
        response.statusText,
      );
      return { ok: false, code: "failed" };
    }
    const parsed = SteamFinalizeResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      // We cannot tell which of the four resolutions this was, so we must not
      // guess one. Callers treat this the same as an unreachable server.
      console.error(
        "finalizeSteamOrder: Zod validation failed",
        z.prettifyError(parsed.error),
      );
      return { ok: false, code: "failed" };
    }
    return { ok: true, resolution: parsed.data.resolution };
  } catch (e) {
    console.error("finalizeSteamOrder: request failed", e);
    return { ok: false, code: "failed" };
  }
}

/**
 * What started a check, for the server's metrics: the manual button, the
 * return from the store, or the Steam app's local ownership flip. A retry
 * is labelled "<trigger>_retry", so it doesn't inflate the main counts.
 */
export type SteamRefreshTrigger =
  | "button"
  | "return"
  | "local"
  | "return_retry"
  | "local_retry";

export type SteamRefreshResult =
  // `answered`: Steam replied. `gained`: something new was granted.
  // `scenarioEditor`: the account now holds the Scenario Editor DLC.
  | {
      ok: true;
      answered: boolean;
      gained: boolean;
      scenarioEditor: boolean;
    }
  // 400 steam_not_linked: the account has no Steam identity to check.
  | { ok: false; code: "steam_not_linked" }
  // `retryAfterSeconds`: the server's Retry-After, or 120 when it's missing.
  | { ok: false; code: "rate_limited"; retryAfterSeconds: number }
  | { ok: false; code: "unauthorized" }
  // No request went out (no usable session): nothing was spent, and the
  // caller may owe the same check again.
  | { ok: false; code: "not_sent" }
  | { ok: false; code: "failed" };

const STEAM_REFRESH_DEFAULT_RETRY_SECONDS = 120;
// A bound on what the header may ask for: setTimeout fires at once past
// 2^31 ms (24 days); the server's daily cap asks for up to a day.
const STEAM_REFRESH_MAX_RETRY_SECONDS = 86_400;

const SteamRefreshResponseSchema = z.object({
  answered: z.boolean(),
  gained: z.boolean(),
  scenarioEditor: z.boolean(),
});

// POST /users/@me/steam/refresh — asks the server to re-read the account's
// Steam entitlements now. Otherwise ownership is only re-read at login, at
// most once an hour per account (so up to ~75 minutes after a purchase).
export async function refreshSteamEntitlements(
  trigger: SteamRefreshTrigger,
): Promise<SteamRefreshResult> {
  try {
    const auth = await getAuthHeader();
    // No usable session (signed out, or a refresh that failed for now): there
    // is nothing to check for, and a 401 must not end a session that may well
    // still be valid. A retryable failure, as requestUserMe treats it.
    if (auth === "") return { ok: false, code: "not_sent" };
    // The account this request is for, so a late 401 can be told from one for
    // the current session (the same guard requestUserMe applies).
    const sub = sessionSubOf(auth.slice("Bearer ".length));
    const response = await fetch(`${getApiBase()}/users/@me/steam/refresh`, {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/json" },
      body: JSON.stringify({ trigger }),
      // Covers the body read too, so a stalled server fails the call (a
      // retryable "failed") instead of leaving the check pending for good.
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401) {
      // logOut() revokes whatever session is live *now*: only when the 401 is
      // for the account still signed in, not one that replaced it meanwhile.
      if (sub !== null && isSessionActive(sub)) await logOut();
      return { ok: false, code: "unauthorized" };
    }
    if (response.status === 429) {
      const retry = Number(response.headers.get("Retry-After"));
      return {
        ok: false,
        code: "rate_limited",
        retryAfterSeconds:
          Number.isFinite(retry) && retry > 0
            ? Math.min(Math.ceil(retry), STEAM_REFRESH_MAX_RETRY_SECONDS)
            : STEAM_REFRESH_DEFAULT_RETRY_SECONDS,
      };
    }
    if (response.status === 400) {
      const body: unknown = await response.json().catch(() => null);
      if (
        typeof body === "object" &&
        body !== null &&
        "reason" in body &&
        body.reason === "steam_not_linked"
      ) {
        return { ok: false, code: "steam_not_linked" };
      }
      return { ok: false, code: "failed" };
    }
    if (!response.ok) {
      console.error(
        "refreshSteamEntitlements: request failed",
        response.status,
      );
      return { ok: false, code: "failed" };
    }
    const parsed = SteamRefreshResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.error(
        "refreshSteamEntitlements: Zod validation failed",
        z.prettifyError(parsed.error),
      );
      return { ok: false, code: "failed" };
    }
    return { ok: true, ...parsed.data };
  } catch (e) {
    console.error("refreshSteamEntitlements: request failed", e);
    return { ok: false, code: "failed" };
  }
}

export type FinalizeGooglePurchaseResult =
  // "settled": credited, by this post when `credited` is true (absent from an
  // API that predates it). "pending": Play has not taken the money yet; the
  // server credits it when the purchase completes.
  | { ok: true; status: "settled"; credited?: boolean }
  | { ok: true; status: "pending" }
  // 409: the server will never credit this purchase. `reason` is the server's.
  | { ok: false; code: "refused"; reason: string }
  | { ok: false; code: "rate_limited" }
  | { ok: false; code: "unauthorized" }
  // The server could not decide (5xx, Google unreachable, network error, an
  // unreadable answer). Nothing was lost: the purchase stays unconsumed and
  // posting it again is the retry.
  | { ok: false; code: "retry_later" }
  // 400 / 403 and any other answer.
  | { ok: false; code: "failed" };

// POST /payments/google/finalize — credits a Google Play purchase. The server
// consumes the purchase once it is credited, so posting the same token again
// is always safe. Never log the token.
export async function finalizeGooglePurchase(
  purchaseToken: string,
): Promise<FinalizeGooglePurchaseResult> {
  try {
    const response = await fetch(`${getApiBase()}/payments/google/finalize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: await getAuthHeader(),
      },
      body: JSON.stringify({ purchaseToken }),
    });
    if (response.status === 401) {
      await logOut();
      return { ok: false, code: "unauthorized" };
    }
    if (response.status === 409) {
      const body: unknown = await response.json().catch(() => null);
      const reason =
        typeof body === "object" &&
        body !== null &&
        "reason" in body &&
        typeof body.reason === "string"
          ? body.reason
          : "unknown";
      return { ok: false, code: "refused", reason };
    }
    if (response.status === 429) {
      return { ok: false, code: "rate_limited" };
    }
    if (!response.ok) {
      console.error("finalizeGooglePurchase: request failed", response.status);
      return {
        ok: false,
        code: response.status >= 500 ? "retry_later" : "failed",
      };
    }
    const parsed = GoogleFinalizeResponseSchema.safeParse(
      await response.json(),
    );
    if (!parsed.success) {
      console.error(
        "finalizeGooglePurchase: Zod validation failed",
        z.prettifyError(parsed.error),
      );
      return { ok: false, code: "retry_later" };
    }
    return { ok: true, ...parsed.data };
  } catch (e) {
    console.error("finalizeGooglePurchase: request failed", e);
    return { ok: false, code: "retry_later" };
  }
}

export async function cancelSubscription(): Promise<boolean> {
  try {
    const response = await fetch(`${getApiBase()}/subscriptions/@me/cancel`, {
      method: "POST",
      headers: {
        Authorization: await getAuthHeader(),
      },
    });
    if (response.status === 401) {
      await logOut();
      return false;
    }
    if (!response.ok) {
      console.error(
        "cancelSubscription: request failed",
        response.status,
        response.statusText,
      );
      return false;
    }
    return true;
  } catch (e) {
    console.error("cancelSubscription: request failed", e);
    return false;
  }
}

export async function markNoticeSeen(notice: string): Promise<boolean> {
  try {
    const response = await fetch(`${getApiBase()}/users/@me/notices`, {
      method: "POST",
      headers: {
        Authorization: await getAuthHeader(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ notice }),
    });
    if (!response.ok) {
      console.error(
        "markNoticeSeen: request failed",
        response.status,
        response.statusText,
      );
      return false;
    }
    return true;
  } catch (e) {
    console.error("markNoticeSeen: request failed", e);
    return false;
  }
}

/**
 * Acknowledges a staff warning. True also when the API no longer knows it:
 * there is nothing left to acknowledge.
 */
export async function acknowledgeWarning(id: string): Promise<boolean> {
  try {
    const response = await fetch(
      `${getApiBase()}/users/@me/warnings/${encodeURIComponent(id)}/acknowledge`,
      {
        method: "POST",
        headers: { Authorization: await getAuthHeader() },
        // The button is off while this runs, and it's the only way on.
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok && response.status !== 404) {
      console.error(
        "acknowledgeWarning: request failed",
        response.status,
        response.statusText,
      );
      return false;
    }
    return true;
  } catch (e) {
    console.error("acknowledgeWarning: request failed", e);
    return false;
  }
}

export async function markMessageSeen(kind: string): Promise<boolean> {
  try {
    const response = await fetch(`${getApiBase()}/users/@me/messages/seen`, {
      method: "POST",
      headers: {
        Authorization: await getAuthHeader(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ kind }),
    });
    if (!response.ok) {
      console.error(
        "markMessageSeen: request failed",
        response.status,
        response.statusText,
      );
      return false;
    }
    return true;
  } catch (e) {
    console.error("markMessageSeen: request failed", e);
    return false;
  }
}

export async function changeSubscriptionTier(
  tierName: string,
): Promise<boolean | "rate_limited" | "steam_licence_required"> {
  try {
    const response = await fetch(
      `${getApiBase()}/subscriptions/@me/change-tier`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: await getAuthHeader(),
        },
        body: JSON.stringify({ tierName }),
      },
    );
    if (response.status === 401) {
      await logOut();
      return false;
    }
    // The API allows one tier change per minute per player.
    if (response.status === 429) {
      return "rate_limited";
    }
    if (response.status === 403) {
      const body = await response.json().catch(() => null);
      if (body?.reason === "steam_licence_required") {
        return "steam_licence_required";
      }
    }
    if (!response.ok) {
      console.error(
        "changeSubscriptionTier: request failed",
        response.status,
        response.statusText,
      );
      return false;
    }
    return true;
  } catch (e) {
    console.error("changeSubscriptionTier: request failed", e);
    return false;
  }
}

export async function openSubscriptionPortal(): Promise<string | false> {
  try {
    const response = await fetch(`${getApiBase()}/subscriptions/@me/portal`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: await getAuthHeader(),
      },
      body: JSON.stringify({
        returnUrl: window.location.origin,
      }),
    });
    if (response.status === 401) {
      await logOut();
      return false;
    }
    if (!response.ok) {
      console.error(
        "openSubscriptionPortal: request failed",
        response.status,
        response.statusText,
      );
      return false;
    }
    const json = await response.json();
    return json.url;
  } catch (e) {
    console.error("openSubscriptionPortal: request failed", e);
    return false;
  }
}

// GET /api/game/:id on the game server (worker) — whether the game is a
// publicly listed lobby. False on any failure: callers use this to hide
// host powers that the server blocks in listed games anyway, so the safe
// default is to change nothing.
//
// The play token proves the caller is in the game: the server answers
// only the site Worker and people in the game.
export async function fetchLobbyListed(gameID: string): Promise<boolean> {
  try {
    await ensureServerList();
    const token = await getPlayToken();
    const res = await fetch(
      `${ClientEnv.gameHttpBase(gameID)}/${ClientEnv.gameWorkerPath(gameID)}/api/game/${gameID}`,
      {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
      },
    );
    if (!res.ok) return false;
    const json = await res.json();
    return json?.listed === true;
  } catch (e) {
    console.warn("fetchLobbyListed: request failed", e);
    return false;
  }
}

// POST /api/game/:id/listing on the game server (worker) — toggles whether a
// private lobby appears in the public lobby browser. Creator-only and
// server-authoritative (subscription, whitelist/cheat and quota checks).
// On failure, `error` is the server's rejection code when available (e.g.
// "subscription_required", "listing_limit_reached", "listing_full").
export async function setLobbyListed(
  gameID: string,
  listed: boolean,
  options: { autoStartMs?: number; maxPlayers?: number } = {},
): Promise<{ ok: true; listed: boolean } | { ok: false; error?: string }> {
  try {
    await ensureServerList();
    const token = await getPlayToken();
    const response = await fetch(
      `${ClientEnv.gameHttpBase(gameID)}/${ClientEnv.gameWorkerPath(gameID)}/api/game/${gameID}/listing`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ listed, ...options }),
      },
    );
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false, error: body?.error };
    }
    return {
      ok: true,
      listed: typeof body?.listed === "boolean" ? body.listed : listed,
    };
  } catch (e) {
    console.error("setLobbyListed: request failed", e);
    return { ok: false };
  }
}

// POST /api/game/:id/queue on the game server — the host of a listed lobby
// pays plutonium to put it in the public Special queue. The worker charges
// through the API with the host's token. On failure, `error` is the server's
// code when available ("insufficient_balance", "queue_payment_failed", ...).
export async function queueLobby(
  gameID: string,
): Promise<{ ok: true } | { ok: false; error?: string }> {
  try {
    await ensureServerList();
    const token = await getPlayToken();
    const response = await fetch(
      withClientPlatform(
        `${ClientEnv.gameHttpBase(gameID)}/${ClientEnv.gameWorkerPath(gameID)}/api/game/${gameID}/queue`,
      ),
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    if (response.ok) return { ok: true };
    const body = await response.json().catch(() => null);
    return { ok: false, error: body?.error };
  } catch (e) {
    console.error("queueLobby: request failed", e);
    return { ok: false };
  }
}

// POST /api/game/:id/boost on the game server — a player in a scheduled
// public lobby pays plutonium to move it to the front of its queue. The
// worker charges through the API with the player's token. On failure,
// `status` is the HTTP status (402 = can't afford it, 409 = the lobby can no
// longer be boosted).
export async function boostLobby(
  gameID: string,
): Promise<{ ok: true } | { ok: false; status?: number }> {
  try {
    await ensureServerList();
    const token = await getPlayToken();
    const response = await fetch(
      withClientPlatform(
        `${ClientEnv.gameHttpBase(gameID)}/${ClientEnv.gameWorkerPath(gameID)}/api/game/${gameID}/boost`,
      ),
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    if (response.ok) return { ok: true };
    return { ok: false, status: response.status };
  } catch (e) {
    console.error("boostLobby: request failed", e);
    return { ok: false };
  }
}

// POST /api/create_game on the game server — mints a fresh private lobby with
// the caller as creator. Deliberately has no worker prefix and no id: the edge
// (nginx in prod, the vite dev proxy locally) picks a worker, which mints a
// self-owned id and returns it, along with the play token the lobby was
// created under. The host must join with that same token: a cookieless guest
// (blocked third-party cookies, some iframes) is minted a new identity on each
// JWT refresh, and a refresh landing between create and join leaves the host
// in their own lobby as someone who is not its creator.
export async function createLobby(): Promise<{
  lobby: GameInfo;
  creatorToken: string;
}> {
  // A new game needs a server that takes new games on this build: ask the
  // API (multi-server v2), falling back to the page's own server. When the
  // list says nothing runs this build any more, creating against the page's
  // own (by then stale) host would at best mint a lobby on a server that is
  // going away, so stop here instead. By the time Create is clicked the
  // lobby socket has almost always raised the "update available" prompt
  // already; a Create that gets there first fails like any other failed
  // request, and the caller's own failure path (re-enabling the button,
  // clearing the share link) runs as usual.
  //
  // "outdated" is by construction a page that names no server of its own
  // (docs/MultiServer.md, OPE-430): there the list is the only thing that
  // knows where a server is, and it says there is none for this build. A
  // page a game server rendered answers "fallback" whatever the list says
  // about its own host, and creating against that host is right — it is
  // running this build, because it served this page, and it is where this
  // tab's lobby list and its session already live. That is how Create
  // behaved before the list existed, and the signal that moves such a tab
  // off a deployment on its way out is the lobby feed's commit compare and
  // drain flag, not this.
  if ((await ensureServerList()) === "outdated") {
    throw new Error(
      "createLobby: this build has no server; a newer version is available",
    );
  }
  // Send JWT token for creator identification - server extracts persistentID from it
  // persistentID should never be exposed to other clients
  const token = await getPlayToken();
  try {
    const response = await fetch(
      `${ClientEnv.serverHttpBase()}/api/create_game`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      },
    );

    if (!response.ok) {
      const errorText = await response.text();
      console.error("Server error response:", errorText);
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const data = await response.json();
    console.log("Success:", data);

    return { lobby: data as GameInfo, creatorToken: token };
  } catch (error) {
    console.error("Error creating lobby:", error);
    throw error;
  }
}

// POST /wX/api/create_game?previous=<gameID>, targeted at the worker that owns
// the finished game — mints a successor private lobby (same creator, default
// settings) and has the old game broadcast the new id to everyone still
// connected. Returns the successor's info; the caller navigates the host there.
// Idempotent server-side: repeat calls return the same successor.
export async function createNextLobby(
  previousGameID: string,
): Promise<GameInfo> {
  // Nothing is caught here: a NoServerError from gameWorkerPath below
  // propagates to the only caller (GameRightSidebar's successor-lobby
  // button), which already catches, logs and re-enables the button — the
  // right answer for "there is no server to create it on". No "outdated"
  // check either, unlike createLobby: this continues an existing game on
  // the server that game already lives on, rather than starting something
  // new somewhere.
  await ensureServerList();
  const token = await getPlayToken();
  const response = await fetch(
    `${ClientEnv.gameHttpBase(previousGameID)}/${ClientEnv.gameWorkerPath(previousGameID)}/api/create_game?previous=${previousGameID}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
    },
  );
  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    console.error("createNextLobby: server error response:", errorText);
    throw new Error(`create next lobby failed: HTTP ${response.status}`);
  }
  return (await response.json()) as GameInfo;
}

// getApiBase/getAudience moved to ApiBase.ts so ServerList.ts (which this
// module imports) can use them without a cycle; re-exported here for every
// existing importer.
export { getApiBase, getAudience };

export async function fetchGameById(
  gameId: string,
): Promise<AnalyticsRecord | false> {
  try {
    const url = `${getApiBase()}/game/${encodeURIComponent(gameId)}`;
    const res = await fetch(url, {
      headers: {
        Accept: "application/json",
      },
    });

    if (res.status !== 200) {
      console.warn(
        "fetchGameById: unexpected status",
        res.status,
        res.statusText,
      );
      return false;
    }

    const json = await res.json();
    // Lenient schema: archives written by older builds predate several
    // schema changes (see ArchivedAnalyticsRecordSchema).
    const parsed = ArchivedAnalyticsRecordSchema.safeParse(json);
    if (!parsed.success) {
      console.warn("fetchGameById: Zod validation failed", parsed.error);
      return false;
    }

    return parsed.data;
  } catch (err) {
    console.warn("fetchGameById: request failed", err);
    return false;
  }
}

// The API answers a page past the end of the ranked leaderboard with a 400
// instead of an empty list, so the end is only detectable from the error body.
// Its wording is part of the contract; the bounds vary with the page cap.
const PAGE_BOUNDS_MESSAGE = /^Page must be between \d+ and \d+$/;

export function isPageBoundsMessage(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    "message" in body &&
    typeof body.message === "string" &&
    PAGE_BOUNDS_MESSAGE.test(body.message)
  );
}

// Whether the casual 1v1/2v2 queues are open, and when that next changes
// (GET /matchmaking/hours). Null when it can't be read.
export const CasualHoursSchema = z.object({
  open: z.boolean(),
  opensAt: z.string().nullable(),
  closesAt: z.string().nullable(),
});
export type CasualHours = z.infer<typeof CasualHoursSchema>;

export async function fetchCasualHours(): Promise<CasualHours | null> {
  try {
    const res = await fetch(`${getApiBase()}/matchmaking/hours`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const parsed = z
      .object({ casual: CasualHoursSchema })
      .safeParse(await res.json());
    return parsed.success ? parsed.data.casual : null;
  } catch (error) {
    console.warn("fetchCasualHours failed", error);
    return null;
  }
}

// A season's frozen standings for one ladder; empty when it has none (yet),
// null when the request failed.
export async function fetchSeasonStandings(
  season: number,
  ladder: "ffa" | "1v1" | "2v2",
): Promise<SeasonStandingsResponse | null> {
  try {
    const url = new URL(`${getApiBase()}/leaderboard/ranked/season/${season}`);
    url.searchParams.set("ladder", ladder);
    const res = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
    });
    // 404 until the season is frozen: no standings yet, not a failure.
    if (res.status === 404) return { season, ladder, entries: [] };
    if (!res.ok) return null;
    const parsed = SeasonStandingsResponseSchema.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
  } catch (error) {
    console.warn("fetchSeasonStandings failed", error);
    return null;
  }
}

// The 1v1/2v2 season running today, from GET /public/ranked/seasons (the FFA
// rating has its own seasons). Null between seasons or when unreadable.
export async function fetchRankedSeason(): Promise<{
  number: number;
  startDate: string;
  endDate: string | null;
} | null> {
  try {
    const res = await fetch(`${getApiBase()}/public/ranked/seasons`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const parsed = z
      .object({
        seasons: z.array(
          z.object({
            number: z.number().int(),
            startDate: z.string(),
            endDate: z.string().nullable(),
          }),
        ),
      })
      .safeParse(await res.json());
    if (!parsed.success) return null;
    const today = new Date().toISOString().slice(0, 10);
    const running = parsed.data.seasons.filter(
      (s) => s.startDate <= today && (s.endDate === null || s.endDate >= today),
    );
    return running[running.length - 1] ?? null;
  } catch (error) {
    console.warn("fetchRankedSeason failed", error);
    return null;
  }
}

export async function fetchPlayerLeaderboard(
  page: number,
): Promise<RankedLeaderboardResponse | "reached_limit" | false> {
  try {
    const url = new URL(`${getApiBase()}/leaderboard/ranked`);
    url.searchParams.set("page", String(page));
    const res = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
    });

    if (!res.ok) {
      if (res.status === 400) {
        const body = await res.json().catch(() => null);
        if (isPageBoundsMessage(body)) {
          return "reached_limit";
        }
      }
      console.warn(
        "fetchPlayerLeaderboard: unexpected status",
        res.status,
        res.statusText,
      );
      return false;
    }

    const parsed = RankedLeaderboardResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn(
        "fetchPlayerLeaderboard: Zod validation failed",
        parsed.error.toString(),
      );
      return false;
    }

    return parsed.data;
  } catch (err) {
    console.error("fetchPlayerLeaderboard: request failed", err);
    return false;
  }
}

/** One FFA rank's board. `rank` is a tier family in lower case, e.g. "diamond". */
export async function fetchFfaRankLeaderboard(
  rank: string,
  page: number,
): Promise<FfaRankLeaderboardResponse | "reached_limit" | false> {
  try {
    const url = new URL(
      `${getApiBase()}/leaderboard/ranked/ffa/${encodeURIComponent(rank)}`,
    );
    url.searchParams.set("page", String(page));
    const res = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
    });

    if (!res.ok) {
      if (res.status === 400) {
        const body = await res.json().catch(() => null);
        if (isPageBoundsMessage(body)) {
          return "reached_limit";
        }
      }
      console.warn(
        "fetchFfaRankLeaderboard: unexpected status",
        res.status,
        res.statusText,
      );
      return false;
    }

    const parsed = FfaRankLeaderboardResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn(
        "fetchFfaRankLeaderboard: Zod validation failed",
        parsed.error.toString(),
      );
      return false;
    }

    return parsed.data;
  } catch (err) {
    console.error("fetchFfaRankLeaderboard: request failed", err);
    return false;
  }
}

/** One page of the globally ordered FFA Top 250 (five pages maximum). */
export async function fetchFfaAllRanksLeaderboard(
  page: number,
): Promise<FfaAllRanksLeaderboardResponse | "reached_limit" | false> {
  try {
    const url = new URL(`${getApiBase()}/leaderboard/ranked/ffa/all`);
    url.searchParams.set("page", String(page));
    const res = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      if (res.status === 400) {
        const body = await res.json().catch(() => null);
        if (isPageBoundsMessage(body)) return "reached_limit";
      }
      return false;
    }
    const parsed = FfaAllRanksLeaderboardResponseSchema.safeParse(
      await res.json(),
    );
    return parsed.success ? parsed.data : false;
  } catch (err) {
    console.warn("fetchFfaAllRanksLeaderboard: request failed", err);
    return false;
  }
}

/** The signed-in player's rank position and global position; null if the request fails. */
export async function fetchFfaRankPosition(): Promise<{
  position: number | null;
  globalPosition: number | null;
} | null> {
  try {
    const res = await fetch(`${getApiBase()}/users/@me/ffa_rank_position`, {
      headers: {
        Accept: "application/json",
        Authorization: await getAuthHeader(),
      },
    });
    if (!res.ok) return null;
    const parsed = FfaRankPositionResponseSchema.safeParse(await res.json());
    if (!parsed.success) return null;
    return {
      position: parsed.data.position,
      globalPosition: parsed.data.globalPosition ?? null,
    };
  } catch (err) {
    console.warn("fetchFfaRankPosition: request failed", err);
    return null;
  }
}

const TRIBE_LEADERBOARD_PAGE_SIZE = 50;

async function fetchTribeLeaderboardPage(
  page: number,
): Promise<TribeLeaderboardResponse | false> {
  try {
    const url = new URL(`${getApiBase()}/leaderboard/tribes`);
    url.searchParams.set("page", String(page));
    const res = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
    });

    if (!res.ok) {
      console.warn(
        "fetchTribeLeaderboardPage: unexpected status",
        res.status,
        res.statusText,
      );
      return false;
    }

    const parsed = TribeLeaderboardResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn(
        "fetchTribeLeaderboardPage: Zod validation failed",
        parsed.error.toString(),
      );
      return false;
    }

    return parsed.data;
  } catch (err) {
    console.error("fetchTribeLeaderboardPage: request failed", err);
    return false;
  }
}

// Fetches the whole tribe-name board. It caps at two 50-entry pages and the
// response carries no total or hasMore, so a full first page is the only
// signal that a second one exists — and the common case early on is one
// short page, i.e. a single request.
export async function fetchTribeLeaderboard(): Promise<
  TribeLeaderboardResponse | false
> {
  const first = await fetchTribeLeaderboardPage(1);
  if (first === false) return false;
  if (first.tribes.length < TRIBE_LEADERBOARD_PAGE_SIZE) return first;

  // A truncated board beats an error screen, so keep page 1 if the tail fails.
  const second = await fetchTribeLeaderboardPage(2);
  if (second === false) return first;

  return { ...first, tribes: [...first.tribes, ...second.tribes] };
}

export async function getNews(): Promise<NewsItem[]> {
  try {
    const res = await fetch(`${getApiBase()}/news.json`, {
      headers: { Accept: "application/json" },
    });
    if (res.status !== 200) {
      console.warn("getNews: unexpected status", res.status);
      return newsItemsFallback as NewsItem[];
    }
    const json = await res.json();
    const parsed = z.array(NewsItemSchema).safeParse(json);
    if (!parsed.success) {
      console.warn("getNews: Zod validation failed", parsed.error);
      return newsItemsFallback as NewsItem[];
    }
    return parsed.data;
  } catch (err) {
    console.warn("getNews: request failed, using fallback", err);
    return newsItemsFallback as NewsItem[];
  }
}

// Fetch an API-served JSON config (news.json-style: served file + bundled fallback).
// Any error, non-200, or invalid payload falls back, parsed through the same schema so
// the fallback is validated too. The timeout guards recurring callers (StreamsFeed polls
// every 60s) from a fetch that never settles.
async function getServedConfig<T>(
  name: string,
  schema: z.ZodType<T>,
  fallback: unknown,
): Promise<T> {
  try {
    const res = await fetch(`${getApiBase()}/${name}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status !== 200) {
      console.warn(`${name}: unexpected status`, res.status);
      return schema.parse(fallback);
    }
    const parsed = schema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn(`${name}: Zod validation failed`, parsed.error);
      return schema.parse(fallback);
    }
    return parsed.data;
  } catch (err) {
    console.warn(`${name}: request failed, using fallback`, err);
    return schema.parse(fallback);
  }
}

// The single verified-live feed behind both homepage streaming features (API-hosted JSON
// + bundled fallback). Every entry has already been confirmed live server-side, so
// callers render what this returns without probing Twitch or YouTube themselves.
//
// Fails closed: any error, non-200, or legacy payload lands on the bundled empty feed.
export async function getStreams(): Promise<StreamsFeed> {
  return getServedConfig("streams.json", StreamsFeedSchema, streamsFallback);
}

// The Jingle Jam banner and lobby tracker feed. Fails closed to the bundled "off", so a
// broken or old API shows nothing rather than a wrong total.
export async function getJingleJam(): Promise<JingleJamFeed> {
  return getServedConfig(
    "jinglejam.json",
    JingleJamFeedSchema,
    jingleJamFallback,
  );
}
