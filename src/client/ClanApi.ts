import {
  type ClanBansResponse,
  ClanBansResponseSchema,
  ClanBoostPurchaseResponseSchema,
  type ClanBoostStatus,
  ClanBoostStatusSchema,
  type ClanBrowseFilter,
  type ClanBrowseResponse,
  ClanBrowseResponseSchema,
  type ClanBrowseSort,
  type ClanDiscord,
  type ClanDonationLeaderboardResponse,
  ClanDonationLeaderboardResponseSchema,
  type ClanDonationPeriod,
  type ClanDonationsResponse,
  ClanDonationsResponseSchema,
  type ClanFundRecipient,
  ClanFundRecipientsResponseSchema,
  type ClanFundTransfersResponse,
  ClanFundTransfersResponseSchema,
  type ClanGameFilter,
  type ClanGamesResponse,
  ClanGamesResponseSchema,
  type ClanInfo,
  ClanInfoSchema,
  type ClanLeaderboardResponse,
  ClanLeaderboardResponseSchema,
  type ClanMembersResponse,
  ClanMembersResponseSchema,
  type ClanRequestsResponse,
  ClanRequestsResponseSchema,
  DiscordInviteResponseSchema,
  JoinClanResponseSchema,
} from "@openfront/shared/ClanApiSchemas";
import { getApiBase, getUserMe } from "./Api";
import { getAuthHeader } from "./Auth";
import { withClientPlatform } from "./tracking/Analytics";

const CLAN_EXISTS_FETCH_TIMEOUT_MS = 3000;
export type {
  ClanBan,
  ClanBansResponse,
  ClanBoostStatus,
  ClanBoostTier,
  ClanBrowseFilter,
  ClanBrowseResponse,
  ClanBrowseSort,
  ClanDiscord,
  ClanDonation,
  ClanDonationLeaderboardResponse,
  ClanDonationPeriod,
  ClanDonationsResponse,
  ClanDonor,
  ClanFundRecipient,
  ClanFundTransfer,
  ClanFundTransfersResponse,
  ClanFundTransferStatus,
  ClanGame,
  ClanGameFilter,
  ClanGamePlayer,
  ClanGameResult,
  ClanGamesResponse,
  ClanInfo,
  ClanJoinRequest,
  ClanMember,
  ClanMembersResponse,
  ClanMemberStats,
  ClanMemberWL,
  ClanRequestsResponse,
} from "@openfront/shared/ClanApiSchemas";

async function clanFetch(
  path: string,
  options?: RequestInit,
): Promise<Response> {
  const url = `${getApiBase()}${path}`;
  return fetch(url, {
    ...options,
    headers: {
      Accept: "application/json",
      ...options?.headers,
      Authorization: await getAuthHeader(),
    },
  });
}

export async function fetchClanLeaderboard(): Promise<
  ClanLeaderboardResponse | false
> {
  try {
    const res = await fetch(`${getApiBase()}/public/clans/leaderboard`, {
      headers: { Accept: "application/json" },
    });

    if (!res.ok) {
      console.warn(
        "fetchClanLeaderboard: unexpected status",
        res.status,
        res.statusText,
      );
      return false;
    }

    const json = await res.json();
    const parsed = ClanLeaderboardResponseSchema.safeParse(json);
    if (!parsed.success) {
      console.warn(
        "fetchClanLeaderboard: Zod validation failed",
        parsed.error.toString(),
      );
      return false;
    }

    return parsed.data;
  } catch (err) {
    console.warn("fetchClanLeaderboard: request failed", err);
    return false;
  }
}

const CLAN_BROWSE_SEED_KEY = "clanBrowseSeed";

// Seeds the browse list's default shuffle. Signed in, the public id, so the
// order follows the player across devices; signed out, a random value kept in
// localStorage. Never the persistent id, which must not leave the client.
async function clanBrowseSeed(): Promise<string> {
  const me = await getUserMe();
  if (me) return me.player.publicId;
  try {
    const stored = localStorage.getItem(CLAN_BROWSE_SEED_KEY);
    if (stored) return stored;
    const fresh = crypto.randomUUID().replace(/-/g, "");
    localStorage.setItem(CLAN_BROWSE_SEED_KEY, fresh);
    return fresh;
  } catch {
    // Storage blocked: every visitor shares the hour's order.
    return "";
  }
}

// The seed page 1 was fetched with, reused for the pages after it: signing in
// mid-browse would otherwise switch seeds and repeat or skip clans.
let pagedBrowseSeed: string | null = null;

// Server sort field and direction for each browse option. Search ignores
// "random" and keeps the server's alphabetical default.
const BROWSE_SORT_PARAMS: Record<
  ClanBrowseSort,
  { sortField: string; sortOrder?: "ASC" | "DESC" }
> = {
  random: { sortField: "random" },
  memberCount: { sortField: "memberCount", sortOrder: "DESC" },
  winScore: { sortField: "winScore", sortOrder: "DESC" },
  winScoreLow: { sortField: "winScore", sortOrder: "ASC" },
  createdAt: { sortField: "createdAt", sortOrder: "ASC" },
  softBalance: { sortField: "softBalance", sortOrder: "DESC" },
  name: { sortField: "name", sortOrder: "ASC" },
};

const BROWSE_FILTER_OPEN: Record<ClanBrowseFilter, string | undefined> = {
  all: undefined,
  open: "true",
  inviteOnly: "false",
};

export async function fetchClans(
  search?: string,
  page = 1,
  limit = 20,
  sort: ClanBrowseSort = "random",
  bucket?: number,
  filter: ClanBrowseFilter = "all",
): Promise<ClanBrowseResponse | false> {
  try {
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("limit", String(limit));
    const searching = !!search && search.length >= 2;
    if (searching) params.set("search", search);
    if (!(searching && sort === "random")) {
      const { sortField, sortOrder } = BROWSE_SORT_PARAMS[sort];
      params.set("sortField", sortField);
      if (sortOrder) params.set("sortOrder", sortOrder);
    }
    const open = BROWSE_FILTER_OPEN[filter];
    if (open) params.set("open", open);
    if (sort === "random" && !searching) {
      if (page === 1 || pagedBrowseSeed === null) {
        pagedBrowseSeed = await clanBrowseSeed();
      }
      const seed = pagedBrowseSeed;
      if (seed) params.set("seed", seed);
      if (bucket !== undefined) params.set("bucket", String(bucket));
    }
    const res = await clanFetch(`/clans?${params}`);
    if (!res.ok) return false;
    const json = await res.json();
    const parsed = ClanBrowseResponseSchema.safeParse(json);
    if (!parsed.success) {
      console.warn("fetchClans: Zod validation failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch {
    return false;
  }
}

export async function fetchClanDetail(tag: string): Promise<ClanInfo | false> {
  try {
    const res = await clanFetch(`/clans/${encodeURIComponent(tag)}`);
    if (!res.ok) return false;
    const json = await res.json();
    const parsed = ClanInfoSchema.safeParse(json);
    if (!parsed.success) {
      console.warn("fetchClanDetail: Zod validation failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch {
    return false;
  }
}

// Public existence probe (no auth). null = inconclusive (timeout / error /
// unexpected status); the caller decides how to handle it. The tag is
// uppercased to the canonical form so it matches the server's route.
export async function fetchClanExists(tag: string): Promise<boolean | null> {
  try {
    const path = `/public/clan/${encodeURIComponent(tag.toUpperCase())}/exists`;
    const res = await fetch(`${getApiBase()}${path}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(CLAN_EXISTS_FETCH_TIMEOUT_MS),
    });
    if (res.status === 200) return true;
    if (res.status === 404) return false;
    return null;
  } catch {
    return null;
  }
}

/**
 * Client-side mirror of the server's clan-tag ownership rule (resolveClanTag in
 * Privilege.ts), for instant inline feedback. Returns the tag to submit (null
 * if dropped) and an i18n error key. The server re-checks authoritatively.
 */
export async function checkClanTagOwnership(
  tag: string,
): Promise<{ tag: string | null; error: string | null }> {
  const me = await getUserMe();
  const myTags = me
    ? (me.player.clans ?? []).map((c) => c.tag.toUpperCase())
    : [];
  if (myTags.includes(tag.toUpperCase())) {
    return { tag, error: null };
  }

  const exists = await fetchClanExists(tag);
  if (exists === true) return { tag: null, error: "username.tag_not_member" };
  // Tag doesn't exist (fictional) or the check was inconclusive (API
  // unavailable, e.g. during development) — fail open and keep the tag;
  // the server re-checks authoritatively.
  return { tag, error: null };
}

export type ClanMemberSort =
  | "default"
  | "winsTotal"
  | "lossesTotal"
  | "winsFfa"
  | "lossesFfa"
  | "winsTeam"
  | "lossesTeam"
  | "winsHvn"
  | "lossesHvn"
  | "winsRanked"
  | "lossesRanked"
  | "wins1v1"
  | "losses1v1"
  | "eloContributed";
export type ClanMemberOrder = "asc" | "desc";

export async function fetchClanMembers(
  tag: string,
  page = 1,
  limit = 20,
  sort: ClanMemberSort = "default",
  order?: ClanMemberOrder,
  search?: string,
): Promise<ClanMembersResponse | false> {
  try {
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("limit", String(limit));
    if (sort !== "default") params.set("sort", sort);
    if (order) params.set("order", order);
    const normalizedSearch = search?.trim();
    if (normalizedSearch) params.set("search", normalizedSearch);
    const res = await clanFetch(
      `/clans/${encodeURIComponent(tag)}/members?${params}`,
    );
    if (!res.ok) return false;
    const json = await res.json();
    const parsed = ClanMembersResponseSchema.safeParse(json);
    if (!parsed.success) {
      console.warn("fetchClanMembers: Zod validation failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch {
    return false;
  }
}

// `source: "boosted"` marks a join started from the browser's boosted block
// (analytics only).
export async function joinClan(
  tag: string,
  source?: "boosted",
): Promise<
  { status: "joined" | "requested" } | { error: string; reason?: string }
> {
  try {
    const qs = source ? `?source=${source}` : "";
    const res = await clanFetch(`/clans/${encodeURIComponent(tag)}/join${qs}`, {
      method: "POST",
    });
    if (res.status === 409) {
      const body = await res.json().catch(() => ({}));
      const msg = (body as { message?: string }).message ?? "";
      return {
        error: msg.toLowerCase().includes("request")
          ? "clan_modal.error_request_pending"
          : "clan_modal.error_already_member",
      };
    }
    if (res.status === 429) {
      return { error: "clan_modal.error_rate_limited_generic" };
    }
    if (res.status === 401) {
      return { error: "clan_modal.sign_in_for_clans" };
    }
    if (res.status === 403) {
      const body = await res.json().catch(() => ({}));
      const b = body as { code?: string; reason?: string | null };
      if (b.code === "BANNED") {
        return {
          error: b.reason
            ? "clan_modal.error_banned_reason"
            : "clan_modal.error_banned",
          ...(b.reason ? { reason: b.reason } : {}),
        };
      }
      return {
        error: "clan_modal.error_failed",
      };
    }
    if (!res.ok) {
      return {
        error: "clan_modal.error_failed",
      };
    }
    const json = await res.json();
    const parsed = JoinClanResponseSchema.safeParse(json);
    if (!parsed.success) {
      console.warn("joinClan: Zod validation failed", parsed.error);
      return { error: "clan_modal.error_failed" };
    }
    return parsed.data;
  } catch {
    return { error: "clan_modal.error_network" };
  }
}

export async function leaveClan(
  tag: string,
): Promise<true | { error: string }> {
  try {
    const res = await clanFetch(`/clans/${encodeURIComponent(tag)}/leave`, {
      method: "POST",
    });
    if (!res.ok) {
      return {
        error: "clan_modal.error_failed",
      };
    }
    return true;
  } catch {
    return { error: "clan_modal.error_network" };
  }
}

export async function updateClan(
  tag: string,
  patch: {
    name?: string;
    description?: string;
    discordUrl?: string;
    isOpen?: boolean;
  },
): Promise<ClanInfo | { error: string }> {
  try {
    const res = await clanFetch(`/clans/${encodeURIComponent(tag)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (res.status === 400) {
      // Surface Discord-invite validation errors specifically so the leader
      // knows to fix the link rather than seeing a generic failure.
      const body = await res.json().catch(() => ({}));
      const code = (body as { code?: string }).code;
      if (code === "DISCORD_INVALID")
        return { error: "clan_modal.discord_invalid" };
      if (code === "DISCORD_EXPIRES")
        return { error: "clan_modal.discord_expires" };
      return { error: "clan_modal.error_failed" };
    }
    // The only rate limit on this endpoint is the one Discord-link
    // verification per player per minute, so a 429 always means "wait
    // before changing the link again".
    if (res.status === 429) {
      return { error: "clan_modal.discord_rate_limited" };
    }
    if (!res.ok) {
      return {
        error: "clan_modal.error_failed",
      };
    }
    const json = await res.json();
    const parsed = ClanInfoSchema.safeParse(json);
    if (!parsed.success) {
      console.warn("updateClan: Zod validation failed", parsed.error);
      return { error: "clan_modal.error_failed" };
    }
    return parsed.data;
  } catch {
    return { error: "clan_modal.error_network" };
  }
}

// Animated icons/banners use an `a_` hash prefix and are served as .gif.
function discordCdnAsset(
  kind: "icons" | "banners",
  guildId: string,
  hash: string,
  query = "",
): string {
  const ext = hash.startsWith("a_") ? "gif" : "png";
  return `https://cdn.discordapp.com/${kind}/${guildId}/${hash}.${ext}${query}`;
}

// Fetched from the browser rather than via our server: per-player IPs sidestep
// the rate limit Discord applies to its public invite API on shared server IPs.
export async function fetchDiscordInvite(url: string): Promise<ClanDiscord> {
  // The server stores the normalised short form https://discord.gg/{code}.
  let code: string | undefined;
  try {
    code = new URL(url).pathname.split("/").filter(Boolean)[0];
  } catch {
    // Unparseable stored URL — fall through to the plain link.
  }
  if (!code) return { url, valid: true };

  try {
    const res = await fetch(
      `https://discord.com/api/v10/invites/${encodeURIComponent(code)}?with_counts=true`,
      { signal: AbortSignal.timeout(5000) },
    );
    // 404 => Discord no longer recognises the invite (revoked since saved).
    if (res.status === 404) return { url, valid: false };
    if (!res.ok) return { url, valid: true };
    const parsed = DiscordInviteResponseSchema.safeParse(await res.json());
    if (!parsed.success) return { url, valid: true };
    const { guild, approximate_member_count, approximate_presence_count } =
      parsed.data;
    if (!guild) return { url, valid: true };
    return {
      url,
      valid: true,
      serverName: guild.name,
      iconUrl: guild.icon
        ? discordCdnAsset("icons", guild.id, guild.icon)
        : null,
      bannerUrl: guild.banner
        ? discordCdnAsset("banners", guild.id, guild.banner, "?size=1024")
        : null,
      description: guild.description ?? null,
      onlineCount: approximate_presence_count ?? null,
      memberCount: approximate_member_count ?? null,
    };
  } catch {
    return { url, valid: true };
  }
}

export async function disbandClan(
  tag: string,
): Promise<true | { error: string }> {
  try {
    const res = await clanFetch(`/clans/${encodeURIComponent(tag)}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      // While fund payouts are on, the API refuses to disband a clan whose
      // fund still holds Plutonium.
      const body: { code?: unknown } = await res.json().catch(() => ({}));
      if (res.status === 400 && body.code === "fund_not_empty") {
        return { error: "clan_modal.disband_fund_not_empty" };
      }
      return { error: "clan_modal.error_failed" };
    }
    return true;
  } catch {
    return { error: "clan_modal.error_network" };
  }
}

async function memberAction(
  tag: string,
  targetPublicId: string,
  action: string,
): Promise<true | { error: string }> {
  try {
    const res = await clanFetch(`/clans/${encodeURIComponent(tag)}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetPublicId }),
    });
    if (!res.ok) {
      return { error: "clan_modal.error_failed" };
    }
    return true;
  } catch {
    return { error: "clan_modal.error_network" };
  }
}

export const kickMember = (tag: string, targetPublicId: string) =>
  memberAction(tag, targetPublicId, "kick");

export const promoteMember = (tag: string, targetPublicId: string) =>
  memberAction(tag, targetPublicId, "promote");

export const demoteMember = (tag: string, targetPublicId: string) =>
  memberAction(tag, targetPublicId, "demote");

export const transferLeadership = (tag: string, targetPublicId: string) =>
  memberAction(tag, targetPublicId, "transfer");

export async function fetchClanRequests(
  tag: string,
  page = 1,
  limit = 20,
): Promise<ClanRequestsResponse | false> {
  try {
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("limit", String(limit));
    const res = await clanFetch(
      `/clans/${encodeURIComponent(tag)}/requests?${params}`,
    );
    if (!res.ok) return false;
    const json = await res.json();
    const parsed = ClanRequestsResponseSchema.safeParse(json);
    if (!parsed.success) {
      console.warn("fetchClanRequests: Zod validation failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch {
    return false;
  }
}

export async function approveClanRequest(
  tag: string,
  targetPublicId: string,
): Promise<true | { error: string }> {
  try {
    const res = await clanFetch(
      `/clans/${encodeURIComponent(tag)}/requests/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetPublicId }),
      },
    );
    if (!res.ok) {
      return {
        error: "clan_modal.error_failed",
      };
    }
    return true;
  } catch {
    return { error: "clan_modal.error_network" };
  }
}

export async function denyClanRequest(
  tag: string,
  targetPublicId: string,
): Promise<true | { error: string }> {
  try {
    const res = await clanFetch(
      `/clans/${encodeURIComponent(tag)}/requests/deny`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetPublicId }),
      },
    );
    if (!res.ok) {
      return {
        error: "clan_modal.error_failed",
      };
    }
    return true;
  } catch {
    return { error: "clan_modal.error_network" };
  }
}

export async function withdrawClanRequest(
  tag: string,
): Promise<true | { error: string }> {
  try {
    const res = await clanFetch(
      `/clans/${encodeURIComponent(tag)}/requests/withdraw`,
      { method: "POST" },
    );
    if (!res.ok) {
      return {
        error: "clan_modal.error_failed",
      };
    }
    return true;
  } catch {
    return { error: "clan_modal.error_network" };
  }
}

export async function banClanMember(
  tag: string,
  targetPublicId: string,
  reason?: string,
): Promise<true | { error: string }> {
  try {
    const body: { targetPublicId: string; reason?: string } = {
      targetPublicId,
    };
    if (reason) body.reason = reason;
    const res = await clanFetch(`/clans/${encodeURIComponent(tag)}/ban`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      return { error: "clan_modal.error_failed" };
    }
    return true;
  } catch {
    return { error: "clan_modal.error_network" };
  }
}

export async function unbanClanMember(
  tag: string,
  targetPublicId: string,
): Promise<true | { error: string }> {
  try {
    const res = await clanFetch(`/clans/${encodeURIComponent(tag)}/unban`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetPublicId }),
    });
    if (!res.ok) {
      return { error: "clan_modal.error_failed" };
    }
    return true;
  } catch {
    return { error: "clan_modal.error_network" };
  }
}

export type ClanGamesFetchError = "forbidden" | "failed";

export async function fetchClanGames(
  tag: string,
  opts: { filter?: ClanGameFilter; cursor?: string } = {},
): Promise<ClanGamesResponse | { error: ClanGamesFetchError }> {
  try {
    const params = new URLSearchParams();
    if (opts.filter) params.set("filter", opts.filter);
    // `cursor` is an opaque continuation token issued by the previous
    // response's `nextCursor`. Round-trip verbatim; never construct.
    if (opts.cursor) params.set("cursor", opts.cursor);
    const qs = params.toString();
    const res = await clanFetch(
      `/clans/${encodeURIComponent(tag)}/games${qs ? `?${qs}` : ""}`,
    );
    if (res.status === 403) return { error: "forbidden" };
    if (!res.ok) return { error: "failed" };
    const json = await res.json();
    const parsed = ClanGamesResponseSchema.safeParse(json);
    if (!parsed.success) {
      console.warn("fetchClanGames: Zod validation failed", parsed.error);
      return { error: "failed" };
    }
    return parsed.data;
  } catch {
    return { error: "failed" };
  }
}

export type ClanCurrencyType = "soft" | "hard";

/**
 * Moves currency from the caller's own wallet into the clan treasury. One-way
 * and final: the API never credits a clan balance back to a player.
 *
 * `amount` is a decimal integer string — balances are int64 server-side and a
 * JSON number would silently lose precision past 2^53. A network failure just
 * reports itself; the player retries by clicking Donate again. That retry is
 * safe even if the dead request actually went through, because the dialog
 * reuses the same `idempotencyKey` for its whole lifetime and the server
 * replays the original 201 without moving more currency.
 */
export async function donateToClan(
  tag: string,
  currencyType: ClanCurrencyType,
  amount: string,
  idempotencyKey: string,
): Promise<true | { error: string }> {
  let res: Response;
  try {
    res = await clanFetch(
      withClientPlatform(`/clans/${encodeURIComponent(tag)}/donate`),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currencyType, amount, idempotencyKey }),
      },
    );
  } catch {
    return { error: "clan_modal.error_network" };
  }
  // 201 for a fresh donation and for an idempotent replay alike.
  if (res.ok) return true;
  if (res.status === 401) return { error: "clan_modal.sign_in_for_clans" };
  if (res.status === 403) return { error: "clan_modal.donate_not_member" };
  if (res.status === 400) {
    const body = await res.json().catch(() => ({}));
    const msg = (body as { message?: string }).message ?? "";
    if (msg === "Insufficient balance") {
      return { error: "clan_modal.donate_insufficient" };
    }
  }
  return { error: "clan_modal.error_failed" };
}

export type ClanDonationsFetchError = "forbidden" | "failed";

/**
 * Leader only: whether each listed member can receive Plutonium from the clan
 * fund right now, and why not. One row per id, in order. `false` on any
 * failure, so the send page can fall back to letting the server decide.
 */
export async function fetchClanFundRecipients(
  tag: string,
  publicIds: string[],
): Promise<ClanFundRecipient[] | false> {
  if (publicIds.length === 0) return [];
  try {
    const params = new URLSearchParams();
    params.set("ids", publicIds.join(","));
    const res = await clanFetch(
      `/clans/${encodeURIComponent(tag)}/fund_transfers/eligibility?${params}`,
    );
    if (!res.ok) return false;
    const parsed = ClanFundRecipientsResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn(
        "fetchClanFundRecipients: Zod validation failed",
        parsed.error,
      );
      return false;
    }
    return parsed.data.results;
  } catch {
    return false;
  }
}

// Refusal codes from POST /clans/:tag/fund_transfers, each with a
// translation key.
const SEND_FUNDS_ERRORS: Record<string, string> = {
  transfers_disabled: "clan_modal.send_funds_error_disabled",
  frozen: "clan_modal.send_funds_error_frozen",
  not_leader: "clan_modal.send_funds_error_not_leader",
  leader_too_recent: "clan_modal.send_funds_error_leader_too_recent",
  sender_not_eligible: "clan_modal.send_funds_error_sender_not_eligible",
  self_transfer: "clan_modal.send_funds_error_self",
  not_member: "clan_modal.send_funds_error_not_member",
  membership_too_recent: "clan_modal.send_funds_error_too_recent",
  recipient_not_eligible: "clan_modal.send_funds_error_not_eligible",
  clan_daily_limit: "clan_modal.send_funds_error_clan_limit",
  recipient_daily_limit: "clan_modal.send_funds_error_recipient_limit",
  insufficient_balance: "clan_modal.send_funds_error_insufficient",
};

/**
 * Why a send failed, as far as the client can tell:
 * - `refused`: the server refused it with one of its send rules (a 400 with
 *   a code from SEND_FUNDS_ERRORS), so nothing was stored.
 * - `unknown`: anything else, which says nothing about an earlier send under
 *   the same key: no answer, a 5xx, a 401 (signed out), a 403, a 429 or a 400
 *   without a known code. The send may have gone through; repeating it with
 *   the same key is safe.
 * - `earlier_send`: the key was already used for a different member or
 *   amount, so an earlier send from this page went through.
 */
export type SendClanFundsOutcome = "refused" | "unknown" | "earlier_send";

/**
 * The leader sends Plutonium from the clan fund to another member. Final for
 * the clan; only staff can reverse it. `amount` is a decimal integer string
 * (see donateToClan). The page reuses one `idempotencyKey` until a send is
 * confirmed, so a retry after a dead request can't send twice. Errors come
 * back as a translation key and an outcome.
 */
export async function sendClanFunds(
  tag: string,
  recipient: string,
  amount: string,
  idempotencyKey: string,
): Promise<true | { error: string; outcome: SendClanFundsOutcome }> {
  const unknown = {
    error: "clan_modal.send_funds_error_unknown",
    outcome: "unknown",
  } as const;
  let res: Response;
  try {
    res = await clanFetch(`/clans/${encodeURIComponent(tag)}/fund_transfers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recipient, amount, idempotencyKey }),
    });
  } catch {
    return unknown;
  }
  if (res.ok) return true;
  if (res.status >= 500) return unknown;
  // These say who may send, not whether an earlier send went through, so
  // they keep the key (outcome unknown) while still saying what's wrong.
  if (res.status === 401)
    return { error: "clan_modal.sign_in_for_clans", outcome: "unknown" };
  if (res.status === 403)
    return {
      error: "clan_modal.send_funds_error_not_leader",
      outcome: "unknown",
    };
  if (res.status === 429)
    return {
      error: "clan_modal.send_funds_error_rate_limited",
      outcome: "unknown",
    };
  const body = (await res.json().catch(() => ({}))) as { code?: string };
  if (body.code === "idempotency_conflict") {
    return {
      error: "clan_modal.send_funds_error_earlier_send",
      outcome: "earlier_send",
    };
  }
  const refusal = body.code ? SEND_FUNDS_ERRORS[body.code] : undefined;
  if (res.status === 400 && refusal) {
    return { error: refusal, outcome: "refused" };
  }
  return { ...unknown, error: "clan_modal.error_failed" };
}

/**
 * Members-only page of the clan's fund transfers, newest first, with the
 * status that decides whether the viewer is offered "Send". `unavailable`
 * when the API has no such endpoint (it predates the feature).
 */
export async function fetchClanFundTransfers(
  tag: string,
  opts: { page?: number; limit?: number } = {},
): Promise<
  ClanFundTransfersResponse | { error: ClanDonationsFetchError | "unavailable" }
> {
  try {
    const params = new URLSearchParams();
    params.set("page", String(opts.page ?? 1));
    params.set("limit", String(opts.limit ?? 10));
    const res = await clanFetch(
      `/clans/${encodeURIComponent(tag)}/fund_transfers?${params}`,
    );
    if (res.status === 403) return { error: "forbidden" };
    if (res.status === 404) return { error: "unavailable" };
    if (!res.ok) return { error: "failed" };
    const parsed = ClanFundTransfersResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn(
        "fetchClanFundTransfers: Zod validation failed",
        parsed.error,
      );
      return { error: "failed" };
    }
    return parsed.data;
  } catch {
    return { error: "failed" };
  }
}

/**
 * Members-only page of donations made to the clan, newest first. `currencyType`
 * narrows to one currency (and scopes `total`); omitted means both. The
 * endpoint rejects empty query values, so a param is only sent when set.
 */
export async function fetchClanDonations(
  tag: string,
  opts: { page?: number; limit?: number; currencyType?: ClanCurrencyType } = {},
): Promise<ClanDonationsResponse | { error: ClanDonationsFetchError }> {
  try {
    const params = new URLSearchParams();
    params.set("page", String(opts.page ?? 1));
    params.set("limit", String(opts.limit ?? 10));
    if (opts.currencyType) params.set("currencyType", opts.currencyType);
    const res = await clanFetch(
      `/clans/${encodeURIComponent(tag)}/donations?${params}`,
    );
    if (res.status === 403) return { error: "forbidden" };
    if (!res.ok) return { error: "failed" };
    const json = await res.json();
    const parsed = ClanDonationsResponseSchema.safeParse(json);
    if (!parsed.success) {
      console.warn("fetchClanDonations: Zod validation failed", parsed.error);
      return { error: "failed" };
    }
    return parsed.data;
  } catch {
    return { error: "failed" };
  }
}

/**
 * Members-only ranking of current members by net donations of one currency,
 * over all time or the last 7 (`week`) / 30 (`month`) days.
 */
export async function fetchClanDonationLeaderboard(
  tag: string,
  opts: {
    currencyType: ClanCurrencyType;
    period?: ClanDonationPeriod;
    page?: number;
    limit?: number;
  },
): Promise<
  ClanDonationLeaderboardResponse | { error: ClanDonationsFetchError }
> {
  try {
    const params = new URLSearchParams();
    params.set("currencyType", opts.currencyType);
    params.set("period", opts.period ?? "all");
    params.set("page", String(opts.page ?? 1));
    params.set("limit", String(opts.limit ?? 10));
    const res = await clanFetch(
      `/clans/${encodeURIComponent(tag)}/donations/leaderboard?${params}`,
    );
    if (res.status === 403) return { error: "forbidden" };
    if (!res.ok) return { error: "failed" };
    const json = await res.json();
    const parsed = ClanDonationLeaderboardResponseSchema.safeParse(json);
    if (!parsed.success) {
      console.warn(
        "fetchClanDonationLeaderboard: Zod validation failed",
        parsed.error,
      );
      return { error: "failed" };
    }
    return parsed.data;
  } catch {
    return { error: "failed" };
  }
}

export async function fetchClanBans(
  tag: string,
  page = 1,
  limit = 20,
): Promise<ClanBansResponse | false> {
  try {
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("limit", String(limit));
    const res = await clanFetch(
      `/clans/${encodeURIComponent(tag)}/bans?${params}`,
    );
    if (!res.ok) return false;
    const json = await res.json();
    const parsed = ClanBansResponseSchema.safeParse(json);
    if (!parsed.success) {
      console.warn("fetchClanBans: Zod validation failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch {
    return false;
  }
}

export async function fetchClanBoostStatus(
  tag: string,
): Promise<ClanBoostStatus | false> {
  try {
    const res = await clanFetch(`/clans/${encodeURIComponent(tag)}/boost`);
    if (!res.ok) return false;
    const parsed = ClanBoostStatusSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn("fetchClanBoostStatus: Zod validation failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch {
    return false;
  }
}

// Refusal codes from POST /clans/:tag/boost, each with a translation key.
const BOOST_ERRORS: Record<string, string> = {
  not_enough_members: "clan_modal.boost_error_not_enough_members",
  not_recently_active: "clan_modal.boost_error_not_recently_active",
  daily_limit: "clan_modal.boost_error_daily_limit",
  insufficient_balance: "clan_modal.boost_error_insufficient_balance",
  unknown_tier: "clan_modal.boost_error_unknown_tier",
  idempotency_conflict: "clan_modal.boost_error_key_conflict",
};

export async function buyClanBoost(
  tag: string,
  tier: string,
  idempotencyKey: string,
): Promise<{ endsAt: string } | { error: string }> {
  try {
    const res = await clanFetch(`/clans/${encodeURIComponent(tag)}/boost`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tier, idempotencyKey }),
    });
    if (res.status === 403)
      return { error: "clan_modal.boost_error_forbidden" };
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { code?: string };
      return {
        error:
          (body.code && BOOST_ERRORS[body.code]) ??
          "clan_modal.boost_error_failed",
      };
    }
    const parsed = ClanBoostPurchaseResponseSchema.safeParse(await res.json());
    if (!parsed.success) return { error: "clan_modal.boost_error_failed" };
    return { endsAt: parsed.data.endsAt };
  } catch {
    return { error: "clan_modal.error_network" };
  }
}
