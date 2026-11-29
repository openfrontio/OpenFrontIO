import {
  type JingleJamMyRewards,
  JingleJamMyRewardsSchema,
  type JingleJamPackTier,
  JingleJamRelayResponseSchema,
} from "@openfront/shared/ApiSchemas";
import { getApiBase } from "./ApiBase";
import { getAuthHeader, logOut } from "./Auth";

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
    const auth = await getAuthHeader();
    if (auth === "") return { kind: "signed_out" };
    const response = await fetch(`${getApiBase()}/jinglejam/rewards/@me`, {
      headers: { Authorization: auth },
    });
    if (response.status === 401) {
      await logOut();
      return { kind: "signed_out" };
    }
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
    const auth = await getAuthHeader();
    if (auth === "") return { kind: "signed_out" };
    const response = await fetch(`${getApiBase()}/jinglejam/relay`, {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/json" },
      body: JSON.stringify({ tier }),
    });
    if (response.status === 401) {
      await logOut();
      return { kind: "signed_out" };
    }
    if (response.status === 409) return { kind: "unavailable" };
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
