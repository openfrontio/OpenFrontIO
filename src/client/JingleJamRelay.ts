import {
  type JingleJamMyRewards,
  JingleJamMyRewardsSchema,
  type JingleJamPackTier,
  JingleJamRelayResponseSchema,
} from "@openfront/shared/ApiSchemas";
import { getApiBase } from "./ApiBase";
import { isSessionActive, logOut, sessionUncertain, userAuth } from "./Auth";

// Like the other auth calls, bounded: a request that never settles would leave the
// modal loading (every Donate off) or a Donate stuck on "Opening…". An abort lands in
// the caller's catch, which shows the error and leaves Donate usable.
const TIMEOUT_MS = 10_000;

// An authenticated call, or "signed_out" when there is no session or the API says
// this one is over, or "unreachable" when the session couldn't be checked at all
// (the API is down), which must not read as signed out. A 401 ends the session only if it is still the one that made the
// request: logOut() revokes whatever refresh cookie is live now, so a 401 for a
// session already replaced (sign-out and back in while this was in flight, or another
// tab) must not sign out the player who just signed in. Same guard as /users/@me.
async function authedFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response | "signed_out" | "unreachable"> {
  const auth = await userAuth();
  if (!auth) return sessionUncertain() ? "unreachable" : "signed_out";
  const response = await fetch(`${getApiBase()}${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${auth.jwt}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 401) {
    if (isSessionActive(auth.claims.sub)) await logOut();
    return "signed_out";
  }
  return response;
}

export type PackTierId = JingleJamPackTier["id"];
const TIER_IDS: readonly string[] = ["pattern", "title", "bundle"];

export type MyPackRewardsResult =
  | { kind: "ok"; received: Set<PackTierId>; pending: Set<PackTierId> }
  | { kind: "signed_out" }
  | { kind: "error" };

export type RelayResult =
  | { kind: "ok"; url: string }
  | { kind: "signed_out" }
  // 409: the rewards are off or the event isn't live.
  | { kind: "unavailable" }
  // 502: Tiltify didn't answer the API.
  | { kind: "tiltify" }
  // 429: this player has made too many links for the tier; the API's window is an hour.
  | { kind: "too_many" }
  | { kind: "error" };

// Tiltify's donate pages only. The link comes from our API, but it opens in a new
// tab with the player's attention on paying, so anything else is refused.
export function isTiltifyDonateUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === "https:" &&
      (u.hostname === "tiltify.com" || u.hostname.endsWith(".tiltify.com"))
    );
  } catch {
    return false;
  }
}

// The bundle holds both other items, so having it covers them, and having both on
// their own covers the bundle.
function spread(tiers: Set<PackTierId>): Set<PackTierId> {
  if (tiers.has("bundle")) tiers.add("pattern").add("title");
  if (tiers.has("pattern") && tiers.has("title")) tiers.add("bundle");
  return tiers;
}

// What the player already has, and what is on its way (donated, not granted yet).
// Something on its way counts with what they have, so a pending bundle covers both
// halves and a received pattern plus a pending title covers the bundle.
export function tierSets(
  rewards: JingleJamMyRewards,
): Pick<Extract<MyPackRewardsResult, { kind: "ok" }>, "received" | "pending"> {
  const ids = (list: JingleJamMyRewards["granted"]) =>
    new Set(
      list.map((e) => e.tier).filter((t) => TIER_IDS.includes(t)),
    ) as Set<PackTierId>;
  const received = spread(ids(rewards.granted));
  const pending = spread(new Set([...received, ...ids(rewards.pending)]));
  for (const t of received) pending.delete(t);
  return { received, pending };
}

// GET /jinglejam/rewards/@me. Signed out (no token, or a 401) is its own answer, so the
// modal offers sign-in rather than an error.
export async function getMyPackRewards(): Promise<MyPackRewardsResult> {
  try {
    const response = await authedFetch("/jinglejam/rewards/@me");
    if (response === "signed_out") return { kind: "signed_out" };
    if (response === "unreachable") return { kind: "error" };
    if (!response.ok) {
      console.error("getMyPackRewards: request failed", response.status);
      return { kind: "error" };
    }
    const parsed = JingleJamMyRewardsSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.error("getMyPackRewards: Zod validation failed", parsed.error);
      return { kind: "error" };
    }
    return { kind: "ok", ...tierSets(parsed.data) };
  } catch (e) {
    console.error("getMyPackRewards: request failed", e);
    return { kind: "error" };
  }
}

// POST /jinglejam/relay { tier }: the Tiltify donate link for this player and tier.
export async function startPackRelay(tier: PackTierId): Promise<RelayResult> {
  try {
    const response = await authedFetch("/jinglejam/relay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tier }),
    });
    if (response === "signed_out") return { kind: "signed_out" };
    if (response === "unreachable") return { kind: "error" };
    if (response.status === 409) return { kind: "unavailable" };
    if (response.status === 429) {
      // The route's per-IP limit is also a 429, with no reason and a one-minute
      // window; only the hourly per-player cap names itself.
      const body = await response.json().catch(() => null);
      if (body?.reason === "too_many_links") return { kind: "too_many" };
      console.error("startPackRelay: rate limited");
      return { kind: "error" };
    }
    if (response.status === 502) return { kind: "tiltify" };
    if (!response.ok) {
      console.error("startPackRelay: request failed", response.status);
      return { kind: "error" };
    }
    const parsed = JingleJamRelayResponseSchema.safeParse(
      await response.json(),
    );
    if (!parsed.success || !isTiltifyDonateUrl(parsed.data.url)) {
      console.error("startPackRelay: unexpected response");
      return { kind: "error" };
    }
    return { kind: "ok", url: parsed.data.url };
  } catch (e) {
    console.error("startPackRelay: request failed", e);
    return { kind: "error" };
  }
}
