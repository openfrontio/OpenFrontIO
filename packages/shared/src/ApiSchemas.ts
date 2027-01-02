import {
  Difficulty,
  GameMode,
  GameType,
  HumansVsNations,
  RankedType,
} from "@openfront/engine-api/game/GameTypes";
import { ClanTagSchema, ID } from "@openfront/engine-api/Schemas";
import {
  BigIntStringSchema,
  PlayerStatsSchema,
} from "@openfront/engine-api/StatsSchemas";
import { z } from "zod";
import { base64urlToUuid } from "./Base64";
import {
  LEVEL_BADGE_MAX_LEVEL,
  LEVEL_BADGE_MAX_PRESTIGE,
} from "./LevelBadgeWire";
import { UserMeCardSchema } from "./PlayerCardSchemas";
import { StaffRoleSchema } from "./StaffTag";

const RequiredClanTagSchema = ClanTagSchema.unwrap();

export const RefreshResponseSchema = z.object({
  token: z.string(),
});
export type RefreshResponse = z.infer<typeof RefreshResponseSchema>;

export const TokenPayloadSchema = z.object({
  jti: z.string(),
  sub: z
    .string()
    .refine(
      (val) => {
        const uuid = base64urlToUuid(val);
        return !!uuid;
      },
      {
        message: "Invalid base64-encoded UUID",
      },
    )
    .transform((val) => {
      const uuid = base64urlToUuid(val);
      if (!uuid) throw new Error("Invalid base64 UUID");
      return uuid;
    }),
  iat: z.number(),
  iss: z.string(),
  aud: z.string(),
  exp: z.number(),
  role: z
    .enum(["root", "admin", "mod", "flagged", "banned"])
    // In case new roles are added in the future.
    .or(z.string())
    .optional(),
  provider: z.string().optional(),
});
export type TokenPayload = z.infer<typeof TokenPayloadSchema>;

export const ADMIN_ROLES = ["admin", "root"] as const;
export function isAdminRole(role: string | null | undefined): boolean {
  return role === "admin" || role === "root";
}

// "mod" is the role shown as "Lead mod". It gets in-game kicking only, none of
// the other admin powers; the lower "reviewer" role gets neither.
export function canKickRole(role: string | null | undefined): boolean {
  return role === "mod" || isAdminRole(role);
}

/**
 * A join is Steam-authenticated when its verified JWT carries provider="steam"
 * (set by infra only after verifySteamTicket()). Never key this off the
 * client-supplied instanceId — that is forgeable.
 */
export function isSteamAuthenticated(claims: TokenPayload | null): boolean {
  return claims?.provider === "steam";
}

export type ClientAuth = "account" | "anonymous";

/**
 * A guest session carries a JWT too, so a non-null claims object is not a
 * sign-in. Infra stamps provider only for a session with a persistent identity
 * behind it (discord, google, steam, email, a portal account...), except for
 * "guest", which a refreshed guest session carries; a freshly minted guest
 * session has no provider at all.
 */
export function clientAuth(claims: TokenPayload | null): ClientAuth {
  const provider = claims?.provider;
  return provider === undefined || provider === "guest"
    ? "anonymous"
    : "account";
}

export const DiscordUserSchema = z.object({
  id: z.string(),
  avatar: z.string().nullable(),
  username: z.string(),
  global_name: z.string().nullable(),
  discriminator: z.string(),
});
export type DiscordUser = z.infer<typeof DiscordUserSchema>;

export const GoogleUserSchema = z.object({
  email: z.string(),
});
export type GoogleUser = z.infer<typeof GoogleUserSchema>;

export const SteamUserSchema = z.object({
  steamId: z.string(),
  personaName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
});
export type SteamUser = z.infer<typeof SteamUserSchema>;

const SingleplayerMapAchievementSchema = z.object({
  mapName: z.string(),
  difficulty: z.enum(Difficulty),
});

// One row from player_achievements. Feats recur -- one row per qualifying
// game -- so the same `achievement` appears many times for a veteran player.
// Consumers that care about "has this been earned" must deduplicate by name.
export const PlayerAchievementSchema = z.object({
  achievement: z.string(),
  // games.game -- the client-generated game id (an instance letter plus a
  // nine-character nanoid, stored as a varchar). NOT the server's `gameId`,
  // which is a stringified bigint row id.
  game: z.string().nullable(),
  achievedAt: z.iso.datetime().nullable(),
});
export type PlayerAchievement = z.infer<typeof PlayerAchievementSchema>;

// An unclaimed subscription reward from GET /users/@me. `id` and `amount` are
// stringified bigints — keep them as strings (amount can in principle exceed
// Number.MAX_SAFE_INTEGER). `reason` is open-ended server-side; fall back to
// `note` for unknown values rather than exhausting on an enum.
export const RewardSchema = z.object({
  id: z.string(),
  currencyType: z.enum(["soft", "hard"]),
  amount: z.string(),
  reason: z.string(),
  note: z.string().nullable(),
  // On a level reward (`level_up` / `level_milestone`): the level it was
  // paid for, and the prestige run it was reached in. Absent on every other
  // reward, and on an API that predates them.
  level: z.number().optional(),
  prestige: z.number().optional(),
  // Why the reward can't be claimed yet; absent when it can. "trust": level
  // Plutonium, kept until the account is trusted. Any other non-empty value is
  // a hold this client doesn't know yet, and still reads as held: an unknown
  // restriction must never read as claimable, so a malformed value (a number,
  // an object, "") reads as held too. Absent or null: claimable, as from
  // older APIs.
  held: z
    .unknown()
    .transform((v): string | undefined =>
      v === undefined || v === null
        ? undefined
        : typeof v === "string" && v.length > 0
          ? v
          : "unknown",
    )
    .optional(),
});
export type Reward = z.infer<typeof RewardSchema>;

// The one claimability rule: a reward is claimable unless it carries a hold,
// whatever kind. Everything that offers a claim, or counts rewards to claim,
// asks this.
export function isRewardClaimable(reward: Pick<Reward, "held">): boolean {
  return reward.held === undefined;
}

// Player levels / XP ("progression"). Purely cosmetic: levels never affect
// gameplay, and XP is computed server-side only — the client just displays it.
// Level 1..100, prestige 0..10; `legend` is level 100 at the last prestige.
export const ProgressSchema = z.object({
  prestige: z.number(),
  level: z.number(),
  // XP into the current level; 0 at level 100.
  xpInLevel: z.number(),
  // XP needed for the next level; 0 at level 100.
  xpForNext: z.number(),
  lifetimeXp: z.number(),
  legend: z.boolean(),
  canPrestige: z.boolean(),
  // /users/@me only, for the provisional XP figure shown at death
  // (src/client/ProvisionalXp.ts). What the player has used today (UTC) of
  // the per-day XP allowances. Optional, and a malformed block reads as
  // absent: it must never fail the progress object around it.
  daily: z
    .object({
      // The UTC day ("YYYY-MM-DD", the server's clock) the counts are for.
      // A game ending on a later day starts from none used.
      day: z.string().optional().catch(undefined),
      privateGames: z.number(),
      singleplayerGames: z.number(),
      firstGameClaimed: z.boolean(),
    })
    .optional()
    .catch(undefined),
  // The player's subscription XP multiplier; 1000 = none.
  subscriberPermille: z.number().optional().catch(undefined),
});
export type Progress = z.infer<typeof ProgressSchema>;

// A booster the player holds (GET /users/@me/boosters, /users/@me
// `xpBoosters`, which lists Caps boosters too). `kind` "xp" multiplies the XP
// of its next `chargesLeft` qualifying matches; "caps" multiplies the Caps of
// its next `chargesLeft` public wins. One of each kind can be active.
// `active` is in force now; `queued` starts when the active one of its kind
// runs out; `unused` is owned and never activated.
export const XpBoosterSchema = z.object({
  id: z.string(),
  // Open-ended, so a kind this client doesn't know yet still parses: the
  // booster UI skips it (XpBoostersApi.boosterKind).
  kind: z.string(),
  // 2000 = 2x.
  multiplierPermille: z.number(),
  chargesTotal: z.number(),
  chargesLeft: z.number(),
  state: z.enum(["active", "queued", "unused"]),
  source: z.string(),
  grantedAt: z.number(),
  activatedAt: z.number().nullable(),
});
export type XpBooster = z.infer<typeof XpBoosterSchema>;

// POST /users/@me/boosters/:boosterId/activate.
export const ActivateXpBoosterResponseSchema = z.object({
  outcome: z.enum(["active", "queued"]),
  boosters: z.array(XpBoosterSchema),
});
export type ActivateXpBoosterResponse = z.infer<
  typeof ActivateXpBoosterResponseSchema
>;

// The feedback round open now (/users/@me `feedbackPoll`): answering it pays an
// XP booster lasting `rewardGames` matches.
export const FeedbackRoundSchema = z.object({
  id: z.string(),
  // Written by staff, shown as it is.
  extraQuestion: z.string().nullable(),
  rewardGames: z.number(),
});
export type FeedbackRound = z.infer<typeof FeedbackRoundSchema>;

export const FeedbackPollSchema = z.object({
  round: FeedbackRoundSchema.nullable(),
  answered: z.boolean(),
  dismissed: z.boolean(),
});

// POST /users/@me/feedback_poll/answer.
export const FeedbackAnswerResponseSchema = z.object({
  booster: z.enum(["active", "queued"]),
  games: z.number(),
});

// POST /users/@me/prestige — the player's progress after prestiging, and the
// rewards it granted (unclaimed, like every reward; a Caps bonus at least).
export const PrestigeResponseSchema = z.object({
  progress: ProgressSchema,
  rewards: RewardSchema.array().optional().default([]),
});
export type PrestigeResponse = z.infer<typeof PrestigeResponseSchema>;

export const ProgressPositionSchema = z.object({
  prestige: z.number(),
  level: z.number(),
  xpInLevel: z.number(),
  xpForNext: z.number(),
});
export type ProgressPosition = z.infer<typeof ProgressPositionSchema>;

// The breakdown is stored with each game's XP, so it keeps the shape of the
// XP rules it was scored under. Fields added since the first rules (`played`,
// `leftEarly`) are missing from older rows, so the per-source fields default
// rather than failing the whole response.
export const XpBreakdownSchema = z.object({
  // Left while still alive: the per-game, placement and win XP are forfeited.
  leftEarly: z.boolean().default(false),
  played: z.number().default(0),
  time: z.number().default(0),
  placement: z.number().default(0),
  win: z.number().default(0),
  firstGame: z.number().default(0),
  feats: z.number().default(0),
  // Before multipliers.
  subtotal: z.number(),
  // Multipliers in permille: 1000 is 1x.
  gamePermille: z.number(),
  subscriberPermille: z.number(),
  // Set only on a game an XP booster boosted: its multiplier (2000 = 2x) and
  // the XP it added, which `total` includes. Absent on every other game.
  boosterPermille: z.number().optional().catch(undefined),
  boosterXp: z.number().optional().catch(undefined),
  // XP actually awarded.
  total: z.number(),
});
export type XpBreakdown = z.infer<typeof XpBreakdownSchema>;

// A level reward one game earned (GET /users/@me/xp/:gameId `rewards`).
export const GameXpRewardSchema = RewardSchema.extend({
  prestige: z.number(),
  level: z.number(),
  claimed: z.boolean(),
});
export type GameXpReward = z.infer<typeof GameXpRewardSchema>;

// A flare one game unlocked from the level track: a level's (`prestige` and
// `level` are the run and level crossed) or Legend's (both null). `kind`
// stays a string so a new kind never fails the parse.
export const GameXpFlareSchema = z.object({
  kind: z.string(),
  prestige: z.number().nullable(),
  level: z.number().nullable(),
  flareId: z.string(),
  flareName: z.string(),
  // The cosmetic behind the flare, when it is one.
  cosmetic: z
    .object({
      type: z.string(),
      name: z.string(),
      url: z.string().nullable(),
    })
    .nullable(),
});
export type GameXpFlare = z.infer<typeof GameXpFlareSchema>;

// Set when a Caps booster doubled a game's win: the Caps the win paid before
// it and what it added, as decimal strings. The win reward lands after the XP,
// so an early read can miss it; never set for a loss. A malformed value reads
// as absent.
const CapsBoosterBonusSchema = z
  .object({ baseCaps: z.string(), bonusCaps: z.string() })
  .optional()
  .catch(undefined);
export type CapsBoosterBonus = NonNullable<
  z.infer<typeof CapsBoosterBonusSchema>
>;

// GET /users/@me/xp/:gameId — the XP a finished game awarded the caller. 404
// until the game has been processed. `reason` is open-ended server-side, so it
// stays a string: an unknown reason shows a generic line, never a parse error.
export const GameXpEligibleSchema = z.object({
  gameId: z.string(),
  eligible: z.literal(true),
  breakdown: XpBreakdownSchema,
  before: ProgressPositionSchema,
  after: ProgressSchema,
  // Every level crossed this game, in order.
  levelsReached: z
    .array(z.object({ prestige: z.number(), level: z.number() }))
    .optional()
    .default([]),
  capsBooster: CapsBoosterBonusSchema,
  // What the levels this game crossed paid: one entry per grant, in level
  // order, Caps before Plutonium. `id` is the reward to claim while
  // `claimed` is false. Optional (an API without it still parses), and a
  // malformed list reads as absent rather than failing the result.
  rewards: z.array(GameXpRewardSchema).optional().catch(undefined),
  // The cosmetics this game unlocked from the level track (already granted:
  // nothing to claim). Same leniency as `rewards`.
  flares: z.array(GameXpFlareSchema).optional().catch(undefined),
});
export const GameXpIneligibleSchema = z.object({
  gameId: z.string(),
  eligible: z.literal(false),
  reason: z.string(),
  // A win can pay Caps (and use a booster's charge) without earning XP.
  capsBooster: CapsBoosterBonusSchema,
});
export const GameXpResponseSchema = z.discriminatedUnion("eligible", [
  GameXpEligibleSchema,
  GameXpIneligibleSchema,
]);
export type GameXpEligible = z.infer<typeof GameXpEligibleSchema>;
export type GameXpIneligible = z.infer<typeof GameXpIneligibleSchema>;
export type GameXpResponse = z.infer<typeof GameXpResponseSchema>;

// GET /users/@me/ffa_rating/:gameId — what one FFA game did to the caller's rating.
// While calibrating (`calibrating: true`) only the games count is sent; once
// rated, the before/after numbers and tiers follow. Strict, unlike the fields
// added to the lists above: the caller treats a body that fails to parse as
// "unavailable", which is the right outcome for a drifted response. The
// endpoint 404s until the API serves the FFA rating (FFA_RATING=live).
export const FfaGameRatingResponseSchema = z.object({
  gameId: z.string(),
  calibrating: z.boolean(),
  revealed: z.boolean().optional(),
  calibrationGames: z.number().int().min(0).max(10),
  ratingBefore: z.number().optional(),
  ratingAfter: z.number().optional(),
  uncertaintyAfter: z.number().optional(),
  tierBefore: z.string().optional(),
  tierAfter: z.string().optional(),
  expected: z.number().optional(),
  deltaResult: z.number().optional(),
  deltaPlace: z.number().optional(),
});
export type FfaGameRatingResponse = z.infer<typeof FfaGameRatingResponseSchema>;

// GET /public/player/:publicId/progress — another player's level. No auth.
export const PublicProgressSchema = z.object({
  prestige: z.number(),
  level: z.number(),
  lifetimeXp: z.number(),
  legend: z.boolean(),
  // Progress through the current level (both 0 at level 100), for the profile
  // card's XP bar. Optional: an API without them still parses, and the bar
  // is left out.
  xpInLevel: z.number().optional(),
  xpForNext: z.number().optional(),
  // For the profile's Progression tab. Optional, and a malformed list reads
  // as absent rather than failing the whole response (the level still shows).
  // When each prestige rank was entered (ISO dates), ordered by rank.
  prestigeHistory: z
    .array(z.object({ rank: z.number(), at: z.string() }))
    .optional()
    .catch(undefined),
  // The first time each milestone level (10/25/50/75/100) was reached in each
  // prestige run (ISO dates), ordered by run then level.
  milestones: z
    .array(
      z.object({ prestige: z.number(), level: z.number(), at: z.string() }),
    )
    .optional()
    .catch(undefined),
});
export type PublicProgress = z.infer<typeof PublicProgressSchema>;

// The rules a game's XP is scored under (XpRules in the API's
// ProgressionConfig.ts): integers, with multipliers in permille.
export const XpRulesSchema = z.object({
  minAliveTicks: z.number().int(),
  gameXp: z.number().int(),
  xpPerMinute: z.number().int(),
  timeCapMinutes: z.number().int(),
  ffaPlacementMax: z.number().int(),
  ffaWin: z.number().int(),
  fullLobbyHumans: z.number().int(),
  teamWin: z.number().int(),
  teamWinMinAlivePermille: z.number().int(),
  hvnWin: z.number().int(),
  firstGameOfDay: z.number().int(),
  featXp: z.number().int(),
  maxFeatsPerGame: z.number().int(),
  publicPermille: z.number().int(),
  rankedPermille: z.number().int(),
  privatePermille: z.number().int(),
  singleplayerPermille: z.number().int(),
  privateMinHumans: z.number().int(),
  privateGamesPerDay: z.number().int(),
  singleplayerGamesPerDay: z.number().int(),
});
export type XpRules = z.infer<typeof XpRulesSchema>;

// A player's level as stamped onto rows in other players' lists (the ranked
// leaderboard, clan member lists), for drawing a level badge. Sent together
// for a player with progress; absent for one without, while progression is
// off, and from an API that predates them. Display-only, so a malformed or
// out-of-range value reads as absent (that row shows no badge) rather than
// failing the whole list's parse or drawing a level the player doesn't have.
export const RowLevelFields = {
  level: z
    .number()
    .int()
    .min(1)
    .max(LEVEL_BADGE_MAX_LEVEL)
    .optional()
    .catch(undefined),
  prestige: z
    .number()
    .int()
    .min(0)
    .max(LEVEL_BADGE_MAX_PRESTIGE)
    .optional()
    .catch(undefined),
  legend: z.boolean().optional().catch(undefined),
};

// A flare staff put on the level track: what reaching a point on it grants.
// `kind` says what the point is:
//   level    — reaching `level` in run `prestige` (0 = the first run), or in
//              any run when `prestige` is null;
//   prestige — prestiging into rank `prestige`; `level` is null;
//   legend   — becoming a Legend; both null.
// `cosmetic` is the cosmetic the flare unlocks, when it is one (its flare
// name is "<type>:<name>", the way the cosmetics catalog names it).
export const TrackFlareSchema = z.object({
  kind: z.string(),
  level: z.number().nullable(),
  prestige: z.number().nullable(),
  flareName: z.string(),
  cosmetic: z
    .object({
      type: z.string(),
      name: z.string(),
      url: z.string().nullable().optional(),
    })
    .nullable()
    .optional()
    .catch(null),
});
export type TrackFlare = z.infer<typeof TrackFlareSchema>;

// GET /public/progression/config — the level curve, and the rewards along it.
// No auth, cacheable. Everything past the curve came later, so it is optional
// and tolerant: an older API (or one malformed entry) still parses, and the
// confirmation falls back to what it showed before.
export const ProgressionConfigSchema = z.object({
  version: z.number(),
  maxLevel: z.number(),
  maxPrestige: z.number(),
  levels: z.array(
    z.object({
      level: z.number(),
      xpToNext: z.number(),
      cumulativeXp: z.number(),
      // Paid on reaching this level, every prestige run.
      caps: z.number().optional().catch(undefined),
      plutonium: z.number().optional().catch(undefined),
    }),
  ),
  // The revision of the API's XP formula (computeXp). The client carries a
  // copy of one revision, for the provisional figure shown at death, and
  // shows none when this is absent or names another revision.
  formula: z.number().optional().catch(undefined),
  // Whether the API scores only multiplayer games whose end-of-game vote
  // agreed on the stats (true in production).
  requireStatsAgreed: z.boolean().optional().catch(undefined),
  // Whether the API scores singleplayer games, which never carry that vote
  // (at the singleplayer rate and daily cap). The API always sends true; a
  // malformed value reads as absent, and the client takes that as no.
  scoresSingleplayer: z.boolean().optional().catch(undefined),
  // The rules that formula runs on. Absent from older APIs; a malformed block
  // only loses the provisional figure, never the level curve.
  xp: XpRulesSchema.optional().catch(undefined),
  // The rules behind each level's amounts.
  levelRewards: z
    .object({
      capsBands: z.array(
        z.object({
          fromLevel: z.number(),
          toLevel: z.number(),
          caps: z.number(),
        }),
      ),
      plutonium: z.object({
        fromLevel: z.number(),
        everyLevels: z.number(),
        amount: z.number(),
      }),
    })
    .optional()
    .catch(undefined),
  // The Caps every prestige grants.
  prestige: z.object({ caps: z.number() }).optional().catch(undefined),
  // In track order. An entry that doesn't parse is dropped, not the list.
  flares: z
    .array(TrackFlareSchema.nullable().catch(null))
    .optional()
    .catch(undefined)
    .transform((flares) =>
      (flares ?? []).filter((f): f is TrackFlare => f !== null),
    ),
});
export type ProgressionConfig = z.infer<typeof ProgressionConfigSchema>;

const CurrencyBalancesSchema = z.object({
  soft: z.coerce.number(),
  hard: z.coerce.number(),
});

// POST /rewards/:rewardId/claim and /rewards/claim-all both return the
// post-claim balances so the UI can update without re-fetching /users/@me.
export const ClaimRewardResponseSchema = z.object({
  currency: CurrencyBalancesSchema,
});
export type ClaimRewardResponse = z.infer<typeof ClaimRewardResponseSchema>;

export const ClaimAllRewardsResponseSchema = z.object({
  claimed: z.array(z.object({ id: z.string() })),
  // The rewards still pending after the claim because they are held (each
  // with `held`), in /users/@me's reward shape. Empty from older APIs, and
  // when the list can't be read: the next /users/@me read brings them back.
  // Read per element, so one malformed row drops only itself.
  held: z
    .array(z.unknown())
    .default([])
    .catch([])
    .transform((rows) =>
      rows.flatMap((row) => {
        const parsed = RewardSchema.safeParse(row);
        return parsed.success ? [parsed.data] : [];
      }),
    ),
  currency: CurrencyBalancesSchema,
});
export type ClaimAllRewardsResponse = z.infer<
  typeof ClaimAllRewardsResponseSchema
>;

// POST /rewards/:rewardId/claim's 403 for a held reward (RewardSchema.held):
// it stays pending, and claims once the hold lifts.
export const ClaimRewardHeldResponseSchema = z.object({
  held: z.string().min(1),
});

// Account-username lifecycle. `unclaimed`: no bare-name reservation (default).
// `claimed`: reservation held but subscription lapsed — the suffix shows again
// and a grace deadline runs. `premium`: subscribed, bare display. `indefinite`:
// admin-locked bare display. Statuses change server-side without client action
// (Stripe webhooks, admin edits) — re-fetch /users/@me rather than caching.
export const UsernameStatusSchema = z.enum([
  "unclaimed",
  "claimed",
  "premium",
  "indefinite",
]);
export type UsernameStatus = z.infer<typeof UsernameStatusSchema>;

// When a player subscribes while someone else exclusively holds their bare
// name, the server renames them to TEMPORARY#### and clears their cooldown so
// the rename is free. Detect it to prompt for a real name.
export function isTemporaryUsername(base: string | null | undefined): boolean {
  return typeof base === "string" && /^TEMPORARY\d{4}$/.test(base);
}

// Whether a pre-rendered account username belongs to a verified player
// (premium/indefinite bare-name claim holder). The server renders everyone
// else as "base.suffix" and bases can never contain dots
// (AccountUsernameSchema), so a dotless name IS the bare display — no
// dedicated flag needed on list endpoints. TEMPORARY#### server renames are
// bare too but aren't a chosen name, so they don't get the badge (matches
// the verified-name play toggle's eligibility rule).
export function isVerifiedUsername(
  username: string | null | undefined,
): boolean {
  return (
    typeof username === "string" &&
    !username.includes(".") &&
    !isTemporaryUsername(username)
  );
}

// Third-party sites a player can prove account ownership to with a short-lived
// identity token (POST /users/@me/identity_token). Admin-managed on the API
// and served by GET /public/identity_token/audiences.
export const IdentityTokenAudiencesResponseSchema = z.object({
  audiences: z.array(z.string()),
});

export const IdentityTokenResponseSchema = z.object({
  token: z.string(),
  expiresAt: z.string(),
});
export type IdentityTokenResponse = z.infer<typeof IdentityTokenResponseSchema>;

export const SteamSkinDropSchema = z.object({
  type: z.enum(["skin", "pattern"]),
  name: z.string(),
  colorPalette: z.string().nullable(),
  // Notice key the player's dismissal is recorded under.
  notice: z.string(),
});
export type SteamSkinDrop = z.infer<typeof SteamSkinDropSchema>;

const UserSubscriptionSchema = z.object({
  tier: z.string(),
  status: z.string(),
  currentPeriodEnd: z.coerce.date().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  // Which rail is billing this subscription, and `null` means NOBODY IS:
  // it is a grant (a free month from a Steam purchase, or an admin comp).
  // The server branches on the same distinction — cancelling a grant has
  // no period to run out, so it expires the subscription immediately and
  // takes the premium username with it.
  //
  // Three states, and the client must keep all three apart:
  //   "stripe" / "steam" — paid, someone is being billed.
  //   null               — granted.
  //   undefined          — the server predates the field (it reaches
  //                        staging at the next deploy), so we do not
  //                        know. Callers must fall back to the PAID
  //                        behaviour here: on an old server a grant is
  //                        indistinguishable from a Stripe subscription,
  //                        and treating everyone as granted would hide
  //                        Cancel from paying subscribers.
  // Test `=== null` and `=== undefined`, never `!provider` — that is true
  // for both and collapses the two states that must not collapse.
  //
  // Loose `z.string()` rather than z.enum(["stripe", "steam"]), matching
  // `status` above: a parse failure here fails the WHOLE /users/@me
  // response (Api.ts logs and returns false, and the account view goes
  // blank), so a future third rail must not be able to brick an older
  // client. An unrecognised value is simply not `null`, which lands on
  // the paid behaviour — the safe side.
  provider: z.string().nullable().optional(),
  // Who gave a GRANTED subscription: "steam", "admin" or
  // "discord_role", and null on a paid one. Absent on a server that
  // predates the field; see `isSteamGrant` for what that falls back to.
  // Loose `z.string()` for the same reason as `provider`.
  grantSource: z.string().nullable().optional(),
  // On a PAID row whose next payment was moved later by a free month:
  // "base" (OpenFront on Steam), "dlc" (the Deluxe Edition) or "gift" (the
  // unused days of a grant it replaced). Loose for the same reason as
  // `provider`; an unknown value is treated as not pushed.
  renewalPushedBy: z.string().nullable().optional(),
});

// A player's place in one past season's frozen standings (the API freezes each
// ladder's top 250 when a season ends, and their titles come from it).
export const SeasonResultSchema = z.object({
  season: z.number().int(),
  ladder: z.enum(["ffa", "1v1", "2v2"]),
  rank: z.number().int(),
  // Null for a result staff added by hand: it has a rank but no rating.
  rating: z.number().nullable(),
});
export type SeasonResult = z.infer<typeof SeasonResultSchema>;

// GET /leaderboard/ranked/season/:season?ladder= — a past season's frozen top
// 250 on one ladder.
export const SeasonStandingsResponseSchema = z.object({
  season: z.number().int(),
  ladder: z.enum(["ffa", "1v1", "2v2"]),
  entries: z.array(
    z.object({
      rank: z.number().int(),
      publicId: z.string(),
      username: z.string(),
      rating: z.number(),
      games: z.number().int(),
    }),
  ),
});
export type SeasonStandingsResponse = z.infer<
  typeof SeasonStandingsResponseSchema
>;

/** A staff warning the player has to acknowledge before they can play. */
export const PendingWarningSchema = z.object({
  id: z.string(),
  // A ban category, kept as a string for the same reason as `ban` below.
  category: z.string(),
  message: z.string().nullable(),
  // The player's map or scenario that was deleted with the warning, if any.
  scenarioName: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export type PendingWarning = z.infer<typeof PendingWarningSchema>;

export const UserMeResponseSchema = z.object({
  user: z.object({
    discord: DiscordUserSchema.optional(),
    google: GoogleUserSchema.optional(),
    // Sign in with Apple. The email may be Apple's private relay address.
    apple: z.object({ email: z.string().optional() }).optional(),
    email: z.string().optional(),
    steam: SteamUserSchema.optional(),
  }),
  // The caller's active account ban, shown to them (localized client-side), or
  // null. `category` is a server enum but kept as a string here so an
  // unrecognised value degrades gracefully. Optional so an older API that
  // predates the field is treated as "no ban".
  ban: z
    .object({
      category: z.string(),
      reason: z.string().nullable(),
      expiresAt: z.iso.datetime().nullable(),
    })
    .nullable()
    .optional(),
  // Warnings not yet acknowledged, oldest first. The game server refuses a
  // join while there is one (POST /users/@me/warnings/:id/acknowledge clears
  // it). Defaulted so an API that predates the field reads as none.
  pendingWarnings: z.array(PendingWarningSchema).optional().default([]),
  // Owns OpenFront on Steam. A licence is not a subscription: it confers
  // custom lobbies and the verified name with `subscription` null, so a
  // licence holder with no subscription has not lapsed.
  steamLicence: z.boolean().optional().default(false),
  // ISO date the player's Steam account first owned the base game, or null
  // when unknown.
  steamLicenceSince: z.string().nullable().optional().default(null),
  // Notice keys this player has dismissed (POST /users/@me/notices).
  noticesSeen: z.array(z.string()).optional().default([]),
  // Server-raised messages due for this player and not yet shown
  // (POST /users/@me/messages/seen once shown), e.g. "report_thanks".
  pendingMessages: z.array(z.string()).optional().default([]),
  // This month's Steam exclusive skin or pattern, announced once on the
  // homepage to Steam owners. A bad value reads as no drop, never a failed
  // response.
  steamSkinDrop: SteamSkinDropSchema.nullable().optional().catch(null),
  // The player's most recent automatic tier conversion, if any.
  tierConversion: z
    .object({
      id: z.string(),
      fromTierName: z.string(),
      toTierName: z.string(),
      convertedAt: z.string(),
    })
    .nullable()
    .optional(),
  player: z.object({
    publicId: z.string(),
    adfree: z.boolean(),
    // Ranked play limits are gone; the API still sends this and a later
    // release drops it. Nothing reads it.
    unlimitedRanked: z.boolean().optional(),
    // True when the player may list a custom lobby publicly. The API decides
    // which subscriptions, grants and Steam licences confer this.
    canCreatePublicLobbies: z.boolean(),
    // Account trust as computed by the API. "untrusted" means new, unlinked or
    // banned, never an accusation. null when the API's computation failed;
    // absent on an API that predates the field. Both read as untrusted.
    trustTier: z.enum(["untrusted", "trusted"]).nullable().optional(),
    // Account username (custom-usernames). All optional so responses from an
    // API without the feature still parse; absent means the same as never set.
    // `username` is the server-resolved DISPLAY form — the bare base for an
    // entitled claim holder, otherwise "base.suffix". Render it as-is; never
    // assemble base + discriminator client-side. The discriminator is exactly
    // 4 digits and may have leading zeros — keep it a string.
    username: z.string().nullable().optional(),
    usernameBase: z.string().nullable().optional(),
    usernameDiscriminator: z.string().nullable().optional(),
    usernameStatus: UsernameStatusSchema.optional(),
    // Only non-null in `claimed`: when the exclusive right to the bare name
    // becomes takeable by another subscriber. A past date means "at risk",
    // not "lost" — it stays set until the name is actually taken.
    usernameClaimExpiresAt: z.iso.datetime().nullable().optional(),
    // When the player may next self-rename. May be in the past — past or
    // null both mean a rename is allowed.
    nextUsernameChangeAt: z.iso.datetime().nullable().optional(),
    flares: z.string().array().optional(),
    // The player's staff role, the shown one ("mod" is a panel reviewer), or
    // null when not staff. Always the real role, even when the player hides
    // the tag (showStaffTag false), so the client can offer the switch.
    // Absent on an API that predates it; an unknown role reads as absent,
    // since the game server parses this response at join.
    staffRole: StaffRoleSchema.nullish().catch(undefined),
    // The game server sets cosmetics.staff only while this isn't false.
    showStaffTag: z.boolean().nullish().catch(undefined),
    // The scenario editor entitlement (docs/ScenarioEditor.md, "Entitlement"),
    // computed live by the API with the same rule it gates create and publish
    // on. Absent on an API that predates it; a malformed value reads as
    // absent, since the game server parses this response at join.
    scenarioEditor: z.boolean().optional().catch(undefined),
    // Past seasons' results, newest first. Absent on an API that predates
    // seasons; a malformed value reads as absent.
    seasonResults: z.array(SeasonResultSchema).optional().catch(undefined),
    achievements: z.object({
      singleplayerMap: z.array(SingleplayerMapAchievementSchema),
      // Optional with a default rather than required: prod and staging deploy
      // on separate schedules, and a client that hard-failed against a server
      // without this field would take out the whole account panel.
      player: z.array(PlayerAchievementSchema).optional().default([]),
    }),
    leaderboard: z
      .object({
        oneVone: z
          .object({
            elo: z.number().optional(),
          })
          .optional(),
        twoVtwo: z
          .object({
            elo: z.number().optional(),
          })
          .optional(),
        ffa: z
          .object({
            elo: z.number().optional(),
            // Absent until the API serves the FFA rating (FFA_RATING=live); a
            // malformed value reads as absent.
            uncertainty: z.number().optional().catch(undefined),
            tier: z.string().optional().catch(undefined),
            games: z.number().int().nonnegative().optional().catch(undefined),
            wins: z.number().int().nonnegative().optional().catch(undefined),
            peak: z.number().optional().catch(undefined),
            // True when the board's ± rule keeps this rating off the board.
            hiddenByUncertainty: z.boolean().optional().catch(undefined),
            calibrationGames: z
              .number()
              .int()
              .min(0)
              .max(10)
              .optional()
              .catch(undefined),
          })
          .optional(),
      })
      .optional(),
    currency: CurrencyBalancesSchema.optional(),
    // Unclaimed rewards — NOT included in `currency` balances until claimed.
    rewards: RewardSchema.array().optional(),
    // Level / XP. Absent when progression is off (or on an API that predates
    // it): every level UI hides itself then. Optional rather than defaulted,
    // so "absent" never renders as "level 1, 0 XP". A malformed object also
    // reads as absent: drift in this cosmetic field must never fail the whole
    // /users/@me parse, which would make the player look signed out.
    progress: ProgressSchema.optional().catch(undefined),
    // Boosters still held (XP and Caps), active first. Absent while boosters are off
    // (or on an API that predates them): then every booster UI hides itself.
    // A malformed list reads as absent, never failing /users/@me.
    xpBoosters: z.array(XpBoosterSchema).optional().catch(undefined),
    // The open feedback round and what the player did about it. Absent while
    // boosters are off; a malformed one reads as absent.
    feedbackPoll: FeedbackPollSchema.optional().catch(undefined),
    // Ask what stops them from prestiging (PrestigeReasonApi.ts): at level
    // 100, never prestiged, not asked before. Absent while the question is off.
    askPrestigeReason: z.boolean().optional().catch(undefined),
    // The player card loadout. Null without the card; a malformed one reads
    // as absent (the game server parses this at join, so it must never fail
    // the whole parse).
    card: UserMeCardSchema.nullable().optional().catch(undefined),
    // "Mute taunts": turns off every card taunt for this player. Fails closed:
    // a malformed value reads as muted. (Taunts are held back; schema only.)
    tauntsMuted: z.boolean().optional().catch(true),
    // "Hide my level": true when the player opted out of showing their level
    // to others. They still earn XP and see their own level; the game server
    // then leaves the badge off their lobby roster entry. Optional so an older
    // API without the setting still parses — absent reads as shown, and the
    // account settings hide the Privacy card. A malformed value reads as
    // hidden: the server parses this response at join, so a bad value must
    // never fail the parse and reject the join, and when the setting can't be
    // read the private answer is the safe one.
    levelHidden: z.boolean().optional().catch(true),
    // "Show my profile in search engines" turned off: the public profile page
    // (openfront.io/player/<publicId>) is served noindex. It still opens for
    // anyone with the link, and link previews are unchanged. Optional so an
    // older API without the setting still parses — absent hides the row in
    // account settings. A malformed value reads as hidden, like levelHidden.
    searchHidden: z.boolean().optional().catch(true),
    clans: z
      .array(
        z.object({
          tag: RequiredClanTagSchema,
          name: z.string(),
          role: z.enum(["leader", "officer", "member"]),
          joinedAt: z.iso.datetime(),
          memberCount: z.number().int().min(1),
          // Clan currency — see ClanInfoSchema in ClanApiSchemas.ts for the
          // format. Decimal bigint strings; optional for older responses.
          softBalance: z.string().optional(),
          hardBalance: z.string().optional(),
        }),
      )
      .optional(),
    clanRequests: z
      .array(
        z.object({
          tag: RequiredClanTagSchema,
          name: z.string(),
          createdAt: z.iso.datetime(),
        }),
      )
      .optional(),
    friends: z.array(z.string()),
    subscription: UserSubscriptionSchema.nullable(),
    // Every entitled row, highest tier first: at most one paid and one grant.
    // `subscription` is the first of them. Absent on an older server, and a
    // malformed list reads as absent too, which falls back to `subscription`
    // alone (see `subscriptionsOf`) rather than failing the whole parse.
    subscriptions: z.array(UserSubscriptionSchema).optional().catch(undefined),
    // A Stripe subscription whose renewal failed and is still being retried,
    // sent whenever no PAID row is entitled (a grant may still be running).
    // It entitles nothing, which is why it is not `subscription`: every
    // caller reads that as "subscribed".
    // It exists so the account can say the payment failed and offer the
    // billing portal. Optional so an older API without the field still parses.
    pastDueSubscription: z.object({ tier: z.string() }).nullable().optional(),
    // Marketing-email consent state (client-driven consent). `consented` is the
    // player's current decision; `hasEmail` is whether a verified contact email
    // exists to subscribe. Optional so an older API without the field is treated
    // as "no consent UI".
    marketingConsent: z
      .object({
        consented: z.enum(["approved", "denied", "no_response"]),
        hasEmail: z.boolean(),
      })
      .optional(),
    // The caller's ACTIVE creator-support binding (Creator Code programme), or
    // null if unbound. Shown regardless of the creator's current status —
    // suspending a creator doesn't un-bind their existing supporters, only
    // blocks *new* bindings (enforced server-side at PUT /users/@me/creator).
    // `sinceAt` is when the binding started; `canChangeAt` is null once the
    // 7-day change cooldown has elapsed, so the client can tell "still bound,
    // cooldown over" from "still bound, cooldown running" without hardcoding
    // the cooldown length itself. `creator: null` does NOT by itself mean a
    // new bind is unthrottled — a cooldown can still be running from a recent
    // unbind; only PUT's own 429 reveals that.
    // .optional() exists ONLY so an older API without the field is tolerated
    // (the UI renders nothing then).
    creator: z
      .object({
        code: z.string(),
        displayName: z.string(),
        sinceAt: z.iso.datetime(),
        canChangeAt: z.iso.datetime().nullable(),
      })
      .nullable()
      .optional(),
  }),
});
export type UserMeResponse = z.infer<typeof UserMeResponseSchema>;

// PUT /users/@me/level_visibility and /users/@me/search_visibility { hidden }
// — the stored setting, echoed.
export const VisibilityResponseSchema = z.object({
  hidden: z.boolean(),
});
// PUT /users/@me/staff_tag's answer.
export const StaffTagResponseSchema = z.object({
  showStaffTag: z.boolean(),
});
export type UserSubscription = NonNullable<
  NonNullable<UserMeResponse["player"]["subscription"]>
>;

/**
 * Is this subscription a GRANT — free access nobody is billing — rather than
 * something the player bought?
 *
 * The one definition, shared by every surface that has to tell the two apart
 * (OPE-314 hid the account panel's destructive controls on it; OPE-440 turned
 * the store's dead "Subscribed" tile back into a buy action). It applies the
 * exact three-state rule documented on `provider` above, so a caller cannot
 * re-derive a fourth:
 *
 *   null      — granted.
 *   "stripe" / "steam" (or any future rail) — paid.
 *   undefined — the server predates the field, so we CANNOT tell. Falls back
 *               to the PAID behaviour, which is the safe side on every
 *               caller: it keeps Cancel in front of a paying subscriber, and
 *               it never sends one to a second checkout.
 *
 * Spelled out rather than `!sub.provider`, which is true for `undefined` too
 * and so collapses the two states that must not collapse.
 *
 * The explicit null/undefined guard is for the THIRD case — no subscription at
 * all. `sub?.provider === null` would in fact answer this predicate correctly
 * (`undefined === null` is false), but it answers by accident: it returns the
 * same `false` for "pays us" and "has nothing", and those have separate
 * branches in every caller. The guard names the case instead of relying on two
 * unrelated states landing on one value.
 */
export function isGrantedSubscription(
  sub: UserSubscription | null | undefined,
): boolean {
  if (sub === null || sub === undefined) return false;
  return sub.provider === null;
}

/**
 * Is a Steam month currently funding this grant?
 *
 * Not the same as "the subscription was bought on Steam". The server answers
 * "steam" for a row Steam created AND for an admin comp or Discord-role grant
 * that a Steam month is extending in place; once that month is spent the row
 * goes back to its own grantor and stays entitled. So this says where the
 * current period came from, and nothing about what happens when it ends.
 *
 * The one definition, shared by the account panel and the Steam grant notices,
 * both of which tell the player their current access came with a purchase. An
 * admin can give a grant an end date too, so the date alone does not say that.
 *
 *   "steam"   — yes.
 *   any other value — no: an admin comp or a Discord-role grant.
 *   undefined — the server predates the field, and the old rule still holds
 *               there: a dated grant is a Steam month. Such a server cannot
 *               write a dated admin grant (both arrived in one deploy). Nor
 *               a dated Discord-role grant without Steam: the role sync
 *               inserts those open-ended, and only a Steam month extending
 *               one gives it a date — which the current server reports as
 *               "steam" too, so the fallback and the field agree.
 */
export function isSteamGrant(
  sub: UserSubscription | null | undefined,
): boolean {
  if (!isGrantedSubscription(sub) || !sub?.currentPeriodEnd) return false;
  return sub.grantSource === "steam" || sub.grantSource === undefined;
}

type SubscriptionHolder = Pick<
  UserMeResponse["player"],
  "subscription" | "subscriptions"
>;

/**
 * Every entitled row. An older server sends only `subscription`, which is
 * then the one row there is.
 */
export function subscriptionsOf(
  player: SubscriptionHolder,
): UserSubscription[] {
  if (player.subscriptions && player.subscriptions.length > 0) {
    return player.subscriptions;
  }
  return player.subscription ? [player.subscription] : [];
}

/** The row someone is billed for, or null. Undefined `provider` counts as paid. */
export function paidSubscriptionOf(
  player: SubscriptionHolder,
): UserSubscription | null {
  return subscriptionsOf(player).find((s) => !isGrantedSubscription(s)) ?? null;
}

export function giftSubscriptionOf(
  player: SubscriptionHolder,
): UserSubscription | null {
  return subscriptionsOf(player).find(isGrantedSubscription) ?? null;
}

export type RenewalPushedBy = "base" | "dlc" | "gift";

export function renewalPushedBy(
  sub: UserSubscription | null | undefined,
): RenewalPushedBy | null {
  const by = sub?.renewalPushedBy;
  return by === "base" || by === "dlc" || by === "gift" ? by : null;
}

// PUT /users/@me/username success payload. `username` is the resolved display
// form (safe for optimistic UI). The suffix is re-rolled on every rename and
// the response carries the fresh 30-day cooldown.
// What happened to the bare-name claim on a successful rename.
//
// `claimed` — premium, got the bare name ("Ninja").
// `unavailable` — premium, someone else holds the bare name, so the suffixed
//   form was granted instead ("Ninja.4471"). A 200, not a 409: the rename
//   happened and the cooldown was consumed. This is the case worth telling
//   the player about.
// `not_eligible` — not premium, so a suffix is simply how free names work.
//   Nothing to say.
//
// Three values rather than a boolean so callers don't have to re-derive
// eligibility from usernameStatus to avoid showing a free player a "fallback"
// message on a perfectly ordinary rename.
export const BareClaimSchema = z.enum([
  "claimed",
  "unavailable",
  "not_eligible",
]);
export type BareClaim = z.infer<typeof BareClaimSchema>;

export const PutUsernameResponseSchema = z.object({
  username: z.string(),
  base: z.string(),
  discriminator: z.string(),
  usernameStatus: UsernameStatusSchema,
  nextUsernameChangeAt: z.iso.datetime().nullable(),
  // Optional because this client ships BEFORE the API that sends it. The
  // response is parsed with safeParse, so requiring the field would make every
  // rename against the current API fail validation and surface as a generic
  // "failed". Treat `undefined` as "the API predates this" and say nothing.
  //
  // `.catch(undefined)` for the mirror image of the same skew: the client also
  // ships BEHIND the API, on every API change, not just this one. A fourth
  // value added server-side would otherwise fail safeParse on every
  // un-updated client — and this is a 200, so the rename has already
  // committed. Rejecting would report failure for a rename that succeeded,
  // spend the player's 30-day cooldown and reopen the modal on a name they
  // never chose. An unknown value is therefore treated as absent, which means
  // "say nothing".
  //
  // The contract that keeps this safe: "unavailable" is the only value that
  // obliges a client to say anything, so it must remain the value sent
  // whenever a premium player is given a suffixed name. New values may be
  // added only for outcomes where saying nothing is correct — splitting
  // "unavailable" into narrower values would silence this message on clients
  // that predate the split.
  bareClaim: BareClaimSchema.optional().catch(undefined),
});
export type PutUsernameResponse = z.infer<typeof PutUsernameResponseSchema>;

// GET /creators/code/:code — public creator-code lookup (Creator Code
// programme; no auth). Used to preview/validate a code before binding, e.g.
// from an openfront.io/c/CODE share link. `status` is the creator's account
// state; today the endpoint only ever resolves an "active" creator (a
// suspended/terminated/unknown code 404s), but the field is kept here to
// mirror the server's row shape rather than assume that never changes.
export const PublicCreatorSchema = z.object({
  code: z.string(),
  displayName: z.string(),
  status: z.enum(["active", "suspended", "terminated"]),
});
export type PublicCreator = z.infer<typeof PublicCreatorSchema>;

// PUT /users/@me/creator success payload — confirms the code and display
// name of the creator the caller is now bound to. Deliberately just the
// public pair, not the full player.creator record (sinceAt/canChangeAt):
// callers invalidate the cached /users/@me instead of duplicating those here.
//
// The API wraps the pair in an envelope — `{ ok: true, creator: { code,
// displayName } }` (infra `users/@me/creator/PUT.ts` bindingSuccess) — the same
// `ok` field its failures carry. Parsing the pair at the top level rejected
// every successful bind, so the panel showed "Something went wrong" after the
// server had already bound the creator.
export const PutCreatorResponseSchema = z.object({
  ok: z.literal(true),
  creator: PublicCreatorSchema.pick({
    code: true,
    displayName: true,
  }),
});
export type PutCreatorResponse = z.infer<typeof PutCreatorResponseSchema>;

// Custom tribe names — text names a player buys with hard currency that get
// assigned to bots ("tribes") in real games. Names go live right away; review
// is post-hoc. Status is the backend moderation state: `pending` (bought,
// not yet reviewed) or `live` (reviewed, kept), both in rotation; `rejected`
// (taken down before review) or `revoked` (taken down after). The UI collapses
// these to active vs. rejected. The wire serializes bigints as strings, so
// `id` stays a string.
export const TribeNameStatusSchema = z.enum([
  "pending",
  "live",
  "rejected",
  "revoked",
]);
export type TribeNameStatus = z.infer<typeof TribeNameStatusSchema>;

export const TribeNameSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  status: TribeNameStatusSchema,
  // Player-facing explanation, set only when a mod rejects/revokes the name.
  reviewReason: z.string().nullable(),
  // Count of unexpired boosts. The in-game draw weight is 1 + activeBoosts,
  // so this + 1 is the multiplier to display. Optional for older responses.
  activeBoosts: z.coerce.number().optional(),
  // When the NEXT unexpired boost lapses (activeBoosts next drops);
  // null when unboosted. Deliberately a plain string, not
  // z.iso.datetime(): the API has served raw pg text here
  // ("2026-08-23 18:04:11+00"), and a strict format check on a
  // display-only date fails the whole list parse. The renderer guards
  // unparseable values.
  boostExpiresAt: z.string().nullable().optional(),
});
export type TribeName = z.infer<typeof TribeNameSchema>;

// GET /users/@me/tribe_names. Prices live in cosmetics.json
// (tribeNames.priceHard) — this endpoint only serves the player's names.
export const GetMyTribeNamesResponseSchema = z.object({
  names: z.array(TribeNameSchema),
});
export type GetMyTribeNamesResponse = z.infer<
  typeof GetMyTribeNamesResponseSchema
>;

// POST /users/@me/tribe_names response (201). The name starts `pending`
// today, but accept any status — a stricter literal would fail the parse
// (and show "purchase failed") after the player was already charged.
export const PostTribeNameResponseSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  status: TribeNameStatusSchema,
  pricePaid: z.string(),
});
export type PostTribeNameResponse = z.infer<typeof PostTribeNameResponseSchema>;

// POST /users/@me/tribe_names/:id/boosts response (201). Ids and pricePaid
// are stringified bigints. Boost state (activeBoosts/boostExpiresAt) is
// deliberately absent — re-fetch the name list after a purchase instead of
// reconstructing it client-side.
export const PostTribeBoostResponseSchema = z.object({
  id: z.string(),
  customTribeNameId: z.string(),
  expiresAt: z.iso.datetime(),
  pricePaid: z.string(),
});
export type PostTribeBoostResponse = z.infer<
  typeof PostTribeBoostResponseSchema
>;

// POST /shop/purchase/pack response (200). `amount` is a stringified bigint;
// `flareNames` are the flares granted (append them to the local flares list
// or refetch /users/@me). currencyType is always "hard" today but stays a
// plain string — a stricter literal would fail the parse (and show "purchase
// failed") after the player was already charged.
export const PurchasePackResponseSchema = z.object({
  packName: z.string(),
  currencyType: z.string(),
  amount: z.string(),
  flareNames: z.string().array(),
});
export type PurchasePackResponse = z.infer<typeof PurchasePackResponseSchema>;

// Why a shop purchase was refused as not available (409 not_available).
// Loose: a code this client doesn't know still parses, and is told as "has
// left the store".
export const NotAvailableCodeSchema = z
  .enum([
    "rotated_out",
    "retired",
    "season_over",
    "not_yet_available",
    "window_closed",
  ])
  .or(z.string());
export type NotAvailableCode = z.infer<typeof NotAvailableCodeSchema>;

// The 409 body of POST /shop/purchase, /shop/purchase/pack and
// /shop/purchase/colour-set for an item that can't be bought right now (out
// of the weekly swap, retired, past its season or limited window, or before
// it): `{ error: "Conflict", reason: "not_available", code, availability }`.
// Nothing was charged.
export const NotAvailableRefusalSchema = z.object({
  reason: z.literal("not_available"),
  // Lenient: a code this client can't read (`null`, a number) is dropped,
  // so the refusal is still told as not available ("has left the store"),
  // never as another 409.
  code: NotAvailableCodeSchema.optional().catch(undefined),
  availability: z.string().optional().catch(undefined),
});

// GET /shop/colour-set-offers: the player's open colour-set offers. After a
// player buys their first colour of a pattern, its other colours are 40% off
// each, or 60% off all together, for 24 hours, in the currency they paid.
export const ColourSetOfferSchema = z.object({
  patternName: z.string(),
  currencyType: z.enum(["hard", "soft"]),
  // ISO time the offer ends.
  expiresAt: z.string(),
  // Colours (palette names) still unowned, sorted.
  remaining: z.array(z.string()),
});
export type ColourSetOffer = z.infer<typeof ColourSetOfferSchema>;
export const ColourSetOffersResponseSchema = z.object({
  offers: z.array(ColourSetOfferSchema),
});

// GET /leaderboard/tribes?page=N — public, ranked by rolling 30-day player
// reach. Pages are 1-based, 50 per page, capped at page 2 (top 100); the
// response carries no total or hasMore, so a full page is the only signal
// that another one may exist.
export const TribeLeaderboardEntrySchema = z.object({
  // Absolute across pages: page 2 starts at rank 51.
  rank: z.number(),
  name: z.string(),
  gamesAppeared: z.number(),
  // Impressions, NOT distinct players — one player who saw the name in
  // three games counts three times. Never label this "people seen by".
  playerReach: z.number(),
  // The buyer, same pair the ranked board exposes: the public id to link a
  // profile with, and the account display name (null when they've never set
  // one — fall back to the public id, which is what <player-name> does).
  ownerPublicId: z.string(),
  ownerUsername: z.string().nullable(),
  // Count of unexpired boosts — same predicate and name as the owner-facing
  // field on GET /users/@me/tribe_names above, so it matches what the owner
  // sees (display multiplier = this + 1). A "now" snapshot behind the board's
  // 1h cache, not a window aggregate. Required, so the client must deploy
  // after the API serves it (infra#486; its v2 cache key means every response
  // from that deploy carries the field).
  activeBoosts: z.coerce.number(),
});
export type TribeLeaderboardEntry = z.infer<typeof TribeLeaderboardEntrySchema>;

export const TribeLeaderboardResponseSchema = z.object({
  windowDays: z.number(),
  // Inclusive YYYY-MM-DD bounds of the window. Plain strings rather than
  // z.iso.date(): they are display-only, and a strict format check on a
  // date field would fail the whole board parse if the wire format wobbles
  // the way boostExpiresAt's did above. The renderer guards what it can't
  // read and drops the caption.
  start: z.string(),
  end: z.string(),
  tribes: TribeLeaderboardEntrySchema.array(),
});
export type TribeLeaderboardResponse = z.infer<
  typeof TribeLeaderboardResponseSchema
>;

// GET /public/tribe/:name — the public stats page for one custom tribe name.
// No auth; the name goes URL-encoded in the path and lookup is case- and
// whitespace-insensitive (the response carries the canonical display form).
// Responses are live, unlike the leaderboard's ~1h cache, so small
// discrepancies between this and the board are expected. 404 means unknown,
// rejected/revoked, or owner banned — indistinguishable on purpose. A name
// with no game appearances yet is a 200 with zeroed figures, not a 404.
export const TribeStatsFiguresSchema = z.object({
  gamesAppeared: z.number(),
  // Impressions, NOT distinct players (see TribeLeaderboardEntry.playerReach):
  // display as "appeared in games with N players", never "seen by N people".
  playerReach: z.number(),
});

export const TribeStatsResponseSchema = z.object({
  // Canonical display name.
  name: z.string(),
  // The buyer, same pair the tribes leaderboard exposes; ownerUsername is
  // null when they never set one — fall back to the public id.
  ownerPublicId: z.string(),
  ownerUsername: z.string().nullable(),
  // Unexpired boosts; display multiplier = this + 1, same convention as
  // TribeNameSchema.activeBoosts. Coerced for the same wire tolerance.
  activeBoosts: z.coerce.number(),
  lifetime: TribeStatsFiguresSchema,
  // Same rolling window the tribes leaderboard ranks by, so these figures
  // match the board. Bounds are plain strings, not z.iso.date(), for the
  // same display-only tolerance as TribeLeaderboardResponse's.
  window: TribeStatsFiguresSchema.extend({
    days: z.number(),
    start: z.string(),
    end: z.string(),
  }),
});
export type TribeStatsResponse = z.infer<typeof TribeStatsResponseSchema>;

export const PlayerRecentStatsSchema = z.object({
  games: z.number().int().min(0).max(100),
  wins: z.number().int().min(0).max(100),
});
export type PlayerRecentStats = z.infer<typeof PlayerRecentStatsSchema>;

export const PlayerStatsLeafSchema = z.object({
  wins: BigIntStringSchema,
  losses: BigIntStringSchema,
  total: BigIntStringSchema,
  stats: PlayerStatsSchema,
  recent: PlayerRecentStatsSchema.optional(),
  // Temporary client-first rollout compatibility. The replacement infra
  // response exposes only aggregate counts under stats.recent.
  recentGames: z
    .array(
      z.object({
        gameId: BigIntStringSchema,
        won: z.boolean(),
      }),
    )
    .optional(),
});
export type PlayerStatsLeaf = z.infer<typeof PlayerStatsLeafSchema>;

export const PlayerStatsGameModes = [
  GameMode.FFA,
  GameMode.Team,
  HumansVsNations,
] as const;
export type PlayerStatsGameMode = (typeof PlayerStatsGameModes)[number];

const RecentByDifficultySchema = z.object({
  all: PlayerRecentStatsSchema,
  [Difficulty.Easy]: PlayerRecentStatsSchema.optional(),
  [Difficulty.Medium]: PlayerRecentStatsSchema.optional(),
  [Difficulty.Hard]: PlayerRecentStatsSchema.optional(),
  [Difficulty.Impossible]: PlayerRecentStatsSchema.optional(),
});

const RecentGameTypeStatsSchema = RecentByDifficultySchema.extend({
  [GameMode.FFA]: RecentByDifficultySchema.optional(),
  [GameMode.Team]: RecentByDifficultySchema.optional(),
  [HumansVsNations]: RecentByDifficultySchema.optional(),
});

const RecentRankedStatsSchema = z.object({
  all: PlayerRecentStatsSchema,
  [RankedType.OneVOne]: PlayerRecentStatsSchema.optional(),
  [RankedType.TwoVTwo]: PlayerRecentStatsSchema.optional(),
  [RankedType.FreeForAll]: PlayerRecentStatsSchema.optional(),
  [RankedType.ClanWars]: PlayerRecentStatsSchema.optional(),
});

export const PlayerRecentStatsTreeSchema = z.object({
  all: PlayerRecentStatsSchema,
  [GameType.Singleplayer]: RecentGameTypeStatsSchema.optional(),
  [GameType.Public]: RecentGameTypeStatsSchema.optional(),
  [GameType.Private]: RecentGameTypeStatsSchema.optional(),
  Ranked: RecentRankedStatsSchema.optional(),
});
export type PlayerRecentStatsTree = z.infer<typeof PlayerRecentStatsTreeSchema>;

const GameModeStatsSchema = z.partialRecord(
  z.enum(PlayerStatsGameModes),
  z.partialRecord(z.enum(Difficulty), PlayerStatsLeafSchema),
);

export const PlayerStatsTreeSchema = z.object({
  Singleplayer: GameModeStatsSchema.optional(),
  Public: GameModeStatsSchema.optional(),
  Private: GameModeStatsSchema.optional(),
  // Keyed by any string, not RankedType: the API reports every ranked type a
  // player has played, including ones added after this build shipped, and an
  // unknown key must not fail the whole profile. The UI shows only the types
  // it knows (PlayerStatsTree.availableRankedTypes).
  Ranked: z.record(z.string(), PlayerStatsLeafSchema).optional(),
  recent: PlayerRecentStatsTreeSchema.optional(),
});
export type PlayerStatsTree = z.infer<typeof PlayerStatsTreeSchema>;

// A player's FFA rating on their public profile.
export const PublicFfaRatingSchema = z.object({
  rating: z.number(),
  uncertainty: z.number(),
  tier: z.string(),
  games: z.number().int().nonnegative(),
  wins: z.number().int().nonnegative(),
  peak: z.number(),
});
export type PublicFfaRating = z.infer<typeof PublicFfaRatingSchema>;

export const PlayerProfileSchema = z.object({
  createdAt: z.iso.datetime(),
  user: DiscordUserSchema.optional(),
  // Account username, pre-rendered by the server (bare base or "base.suffix").
  // null = the player never set one. Render `username ?? publicId`; never
  // parse it — compare players by publicId only. Optional so responses from
  // an API without the field still parse.
  username: z.string().nullable().optional(),
  stats: PlayerStatsTreeSchema,
  // Clans this player belongs to, tag-ordered. Optional so responses from an
  // API without the field still parse (→ no clans shown).
  clans: z
    .array(
      z.object({
        tag: RequiredClanTagSchema,
        name: z.string(),
        role: z.enum(["leader", "officer", "member"]),
        joinedAt: z.iso.datetime(),
        memberCount: z.number().int().min(1),
        // Clan currency — see ClanInfoSchema in ClanApiSchemas.ts for the
        // format. Decimal bigint strings; optional for older responses.
        softBalance: z.string().optional(),
        hardBalance: z.string().optional(),
      }),
    )
    .optional(),
  // The tag to show beside the player's name: the one from their latest game
  // played under a clan they still belong to. null when none of their recent
  // games has one. Optional so responses from an API without the field still
  // parse (→ no tag shown).
  displayClanTag: z.string().nullable().optional(),
  // The staff tag shown in place of displayClanTag (the shown role); null
  // when not staff, hidden by the player, or while banned. Absent on an older
  // API; an unknown role reads as absent.
  staffRole: StaffRoleSchema.nullish().catch(undefined),
  // null = unrated (calibrating or never played FFA).
  // Absent until the API serves the FFA rating (FFA_RATING=live); a malformed
  // value reads as absent.
  ffaRating: PublicFfaRatingSchema.nullable().optional().catch(undefined),
  // The player's saved card, as /users/@me sends it; null when they own no
  // card. Read as leniently as there: an unknown stat drops only that
  // tracker, a null value (win rate under 10 games) keeps it with none, and a
  // malformed card reads as absent. Optional so responses from an API without
  // the field still parse (→ the header without a card).
  card: UserMeCardSchema.nullable().optional().catch(undefined),
  // Past seasons' results, newest first; absent on an older API.
  seasonResults: z.array(SeasonResultSchema).optional().catch(undefined),
});
export type PlayerProfile = z.infer<typeof PlayerProfileSchema>;

// Mode buckets for GET /public/player/:publicId/games — mirrors the clan
// game-history filter (see ClanGameFilter). Resolved server-side off the
// games join (mode / ranked_type / player_teams).
export const PlayerGameModeFilters = ["ffa", "team", "hvn", "ranked"] as const;
export const PlayerGameModeFilterSchema = z.enum(PlayerGameModeFilters);
export type PlayerGameModeFilter = z.infer<typeof PlayerGameModeFilterSchema>;

// Game-type split — orthogonal to the mode filter. Matches games.type.
export const PlayerGameTypeFilters = [
  "public",
  "private",
  "singleplayer",
] as const;
export const PlayerGameTypeFilterSchema = z.enum(PlayerGameTypeFilters);
export type PlayerGameTypeFilter = z.infer<typeof PlayerGameTypeFilterSchema>;

// "incomplete" covers games with no recorded winner (winnerType IS NULL).
export const PlayerGameResultSchema = z.enum([
  "victory",
  "defeat",
  "incomplete",
]);
export type PlayerGameResult = z.infer<typeof PlayerGameResultSchema>;

// What one FFA game did to the player's rating, for the history list.
export const FfaRatingGameDeltaSchema = z.object({
  before: z.number(),
  after: z.number(),
  expected: z.number(),
  deltaResult: z.number(),
  deltaPlace: z.number(),
});
export type FfaRatingGameDelta = z.infer<typeof FfaRatingGameDeltaSchema>;

export const PublicPlayerGameSchema = z.object({
  gameId: z.string(),
  start: z.iso.datetime(),
  durationSeconds: z.number().int().nonnegative(),
  map: z.string().trim(),
  mode: z.string(),
  type: z.string(),
  playerTeams: z.string().nullable(),
  rankedType: z.string(),
  result: PlayerGameResultSchema,
  totalPlayers: z.number().int().nonnegative().nullable(),
  username: z.string(),
  clanTag: z.string().nullable(),
  // null = this game did not move the rating (not a rated FFA game, or still
  // calibrating).
  // Absent until the API serves the FFA rating (FFA_RATING=live); a malformed
  // value reads as absent.
  ffaRating: FfaRatingGameDeltaSchema.nullable().optional().catch(undefined),
});
export type PublicPlayerGame = z.infer<typeof PublicPlayerGameSchema>;

export const PublicPlayerGamesResponseSchema = z.object({
  results: PublicPlayerGameSchema.array(),
  // Opaque continuation token. Round-trip verbatim as the `cursor` query
  // parameter to fetch the next page; never construct or parse it. `null`
  // means the server has no more rows to serve.
  nextCursor: z.string().nullable(),
});
export type PublicPlayerGamesResponse = z.infer<
  typeof PublicPlayerGamesResponseSchema
>;

export const PlayerLeaderboardEntrySchema = z.object({
  rank: z.number(),
  playerId: z.string(),
  // Account username (null = never set). The leaderboard displays this or
  // the playerId.
  accountUsername: z.string().nullable(),
  // The staff tag (shown role), null when not staff or hidden by the player.
  // Absent on an older API; an unknown role reads as absent.
  staffRole: StaffRoleSchema.nullish().catch(undefined),
  flag: z.string().optional(),
  elo: z.number(),
  games: z.number(),
  wins: z.number(),
  losses: z.number(),
  winRate: z.number(),
  ...RowLevelFields,
});
export type PlayerLeaderboardEntry = z.infer<
  typeof PlayerLeaderboardEntrySchema
>;

export const PlayerLeaderboardResponseSchema = z.object({
  players: PlayerLeaderboardEntrySchema.array(),
});
export type PlayerLeaderboardResponse = z.infer<
  typeof PlayerLeaderboardResponseSchema
>;

export const RankedLeaderboardEntrySchema = z.object({
  rank: z.number(),
  elo: z.number(),
  peakElo: z.number().nullable(),
  wins: z.number(),
  losses: z.number(),
  total: z.number(),
  public_id: z.string(),
  // Account username (null = never set). The client displays
  // `accountUsername ?? public_id`.
  accountUsername: z.string().nullable(),
  // The staff tag (shown role), null when not staff or hidden by the player.
  // Absent on an older API; an unknown role reads as absent.
  staffRole: StaffRoleSchema.nullish().catch(undefined),
  // Absent until the API serves the FFA rating (FFA_RATING=live); a malformed
  // value reads as absent.
  uncertainty: z.number().optional().catch(undefined),
  tier: z.string().optional().catch(undefined),
  ...RowLevelFields,
});
export type RankedLeaderboardEntry = z.infer<
  typeof RankedLeaderboardEntrySchema
>;

// A ladder's season, for its board's label.
const LeaderboardSeasonSchema = z.object({
  number: z.number().int().positive(),
  startDate: z.iso.date(),
  // Null until the next season is scheduled; absent on an older API.
  endDate: z.iso.date().nullable().optional(),
});
export type LeaderboardSeason = z.infer<typeof LeaderboardSeasonSchema>;

export const RankedLeaderboardResponseSchema = z.object({
  [RankedType.OneVOne]: RankedLeaderboardEntrySchema.array(),
  // Each ranked type is its own ladder, ranked independently: a player can
  // appear on both with a different elo and rank. Defaulted because an API
  // deployment that predates the 2v2 ladder omits the key entirely.
  [RankedType.TwoVTwo]: RankedLeaderboardEntrySchema.array().default([]),
  // Defaulted for the same reason: older APIs have no FFA ladder.
  [RankedType.FreeForAll]: RankedLeaderboardEntrySchema.array().default([]),
  // The FFA season today falls in. Absent between seasons and until the API
  // serves the rating; malformed reads as absent.
  ffaSeason: LeaderboardSeasonSchema.optional().catch(undefined),
  // The 1v1/2v2 season today falls in: those ladders' seasons have their own
  // numbers and dates. Absent between seasons and on an older API; malformed
  // reads as absent.
  rankedSeason: LeaderboardSeasonSchema.optional().catch(undefined),
});
export type RankedLeaderboardResponse = z.infer<
  typeof RankedLeaderboardResponseSchema
>;

export const FfaRankLeaderboardResponseSchema = z.object({
  players: RankedLeaderboardEntrySchema.array(),
});
export type FfaRankLeaderboardResponse = z.infer<
  typeof FfaRankLeaderboardResponseSchema
>;

// Globally ordered top-250 FFA view (five pages of fifty).
export const FfaAllRanksLeaderboardResponseSchema = z.object({
  players: RankedLeaderboardEntrySchema.array(),
});
export type FfaAllRanksLeaderboardResponse = z.infer<
  typeof FfaAllRanksLeaderboardResponseSchema
>;

export const FfaRankPositionResponseSchema = z.object({
  position: z.number().int().nullable(),
  // Global FFA position; null for unlisted players and for up to 15 minutes
  // after a deploy, absent on an older API.
  globalPosition: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .catch(undefined),
});

export const FriendEntrySchema = z.object({
  publicId: z.string(),
  // Account username (null = never set), always the other party's. Render
  // `username ?? publicId`; identify players by publicId only.
  username: z.string().nullable().optional(),
  createdAt: z.iso.datetime(),
});
export type FriendEntry = z.infer<typeof FriendEntrySchema>;

export const FriendRequestsResponseSchema = z.object({
  incoming: FriendEntrySchema.array(),
  outgoing: FriendEntrySchema.array(),
});
export type FriendRequestsResponse = z.infer<
  typeof FriendRequestsResponseSchema
>;

export const FriendsListResponseSchema = z.object({
  results: FriendEntrySchema.array(),
  total: z.number(),
  page: z.number(),
  limit: z.number(),
});
export type FriendsListResponse = z.infer<typeof FriendsListResponseSchema>;

export const SendFriendRequestResponseSchema = z.object({
  status: z.enum(["requested", "accepted"]),
});
export type SendFriendRequestResponse = z.infer<
  typeof SendFriendRequestResponseSchema
>;

export const NewsItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().optional(),
  descriptionTranslationKey: z.string().optional(),
  url: z.string().nullable().optional(),
  type: z.enum(["tournament", "tutorial", "announcement"]).or(z.string()),
  // Absent or empty means every platform.
  platforms: z.array(z.string()).optional(),
});
export type NewsItem = z.infer<typeof NewsItemSchema>;

// https-only URL: a plain URL check would accept javascript:/http: URLs, and these flow
// into href/src, so restrict the scheme (the config is served, but this fails an injected
// entry closed rather than rendering it).
const HttpsUrlSchema = z.url({ protocol: /^https$/ });

// One verified-live stream in the homepage streaming features. Produced only by the
// API's cron (Twitch Helix; YouTube RSS + videos.list) and served by GET /streams.json.
// `channel` is the login/handle used to derive the watch URL when `url` is absent;
// image/link fields are validated so a malformed entry fails the feed closed.
//
// `startedAt` is required on purpose. It can only come from a live lookup, so a payload
// built from static config cannot satisfy this schema — which means an API still serving
// the older {enabled, channels} shape fails validation and falls back to "show nothing",
// rather than being mistaken for a current one. Liveness is never decided on the client.
export const LiveStreamSchema = z.object({
  platform: z.enum(["twitch", "youtube"]),
  // Login/handle as it appears in the watch URL (twitch.tv/<login>, youtube.com/@handle).
  // One conservative charset for both platforms — no slashes, queries, or whitespace — so
  // an entry can't smuggle path/query segments into the derived URL.
  channel: z
    .string()
    .min(1)
    .max(100)
    .regex(/^@?[A-Za-z0-9._-]+$/, "invalid channel handle"),
  displayName: z.string().min(1).max(100),
  title: z.string().max(200).optional(),
  viewers: z.number().int().nonnegative().default(0),
  avatarUrl: HttpsUrlSchema.optional(),
  url: HttpsUrlSchema.optional(),
  startedAt: z.iso.datetime(),
});
export type LiveStream = z.infer<typeof LiveStreamSchema>;

// The single served feed (GET /streams.json). `featured` is the embed candidate list in
// admin priority order; `live` is the "Streaming Now" list sorted by viewers.
//
// There is no `enabled` flag: an empty array means "show nothing". An overloaded toggle
// is exactly what made the old payload ambiguous — it meant "configured" in one API
// version and "live" in the next, with an identical shape. `verifiedAt` is when the API
// built the feed, so the client can refuse one the edge served long after the cron died.
export const StreamsFeedSchema = z.object({
  verifiedAt: z.iso.datetime(),
  featured: z.array(LiveStreamSchema).default([]),
  live: z.array(LiveStreamSchema).default([]),
});
export type StreamsFeed = z.infer<typeof StreamsFeedSchema>;

// GET /jinglejam.json: the Jingle Jam (GOSH Charity) homepage banner and lobby tracker.
// The API works out `mode` from its config and start/end times, so nothing on the
// client decides when the event starts or ends:
//   off    — render nothing (disabled, or before the start)
//   static — banner and Donate, but no total (kill switch, or no total it trusts yet)
//   live   — total, match bar, live charity streams
//   ended  — the final total and a thank-you; no Donate, no streams
// Money is whole pence. `totals` is absent whenever the API can't vouch for a number,
// so the client never has to show £0 or guess.
const PenceSchema = z.number().int().nonnegative();
export const JINGLE_JAM_COPY = [
  "default",
  "punish_saturday",
  "punish_today",
  "next_milestone",
  "last_weekend",
  "last_day",
] as const;
export const JingleJamFeedSchema = z.object({
  mode: z.enum(["off", "static", "live", "ended"]),
  updatedAt: z.iso.datetime(),
  // The API's own clock when it built this response. Optional, so an older API
  // still parses; the client then falls back to its own clock for staleness.
  servedAt: z.iso.datetime().optional(),
  // An unknown preset (a newer API) falls back to the default line rather than
  // failing the whole feed.
  copy: z.enum(JINGLE_JAM_COPY).catch("default").default("default"),
  donateUrl: HttpsUrlSchema.optional(),
  totals: z
    .object({
      raisedPence: PenceSchema,
      tiltifyPence: PenceSchema,
      packPence: PenceSchema,
      matchPence: PenceSchema,
      matchCapPence: PenceSchema,
      approx: z.boolean().default(false),
    })
    .optional(),
  nextMilestone: z
    .object({ name: z.string().min(1).max(120), amountPence: PenceSchema })
    .optional(),
  pinned: LiveStreamSchema.optional(),
  liveStreams: z.array(LiveStreamSchema).default([]),
  rewards: z
    .array(
      z.object({ name: z.string().min(1).max(120), amountPence: PenceSchema }),
    )
    .default([]),
  // The GOSH Charity packs players get by choosing a Tiltify reward (never sold in
  // the store). Present only while the API has them turned on and the event is live;
  // optional, so an older API still parses. Not the same as `rewards` above, which is
  // Tiltify's own rewards list for display.
  packRewards: z
    .object({
      tiers: z
        .array(
          z.object({
            id: z.enum(["pattern", "title", "bundle"]),
            amountPence: PenceSchema,
          }),
        )
        .min(1)
        .max(3),
    })
    .optional()
    // A malformed block (a newer API's tier id, say) drops the button, never the feed.
    .catch(undefined),
});
export type JingleJamFeed = z.infer<typeof JingleJamFeedSchema>;
export type JingleJamPackTier = NonNullable<
  JingleJamFeed["packRewards"]
>["tiers"][number];

// POST /jinglejam/relay { tier }: a Tiltify donate link carrying a relay key the API
// made for this player and tier, so the donation's webhook can be matched to them.
export const JingleJamRelayResponseSchema = z.object({ url: HttpsUrlSchema });

// GET /jinglejam/rewards/@me: the tiers already granted to this player, and those whose
// donation has arrived but isn't granted yet. Tiers are plain strings so a tier this
// client doesn't know is skipped rather than failing the whole answer.
const JingleJamTierEventSchema = z.object({
  tier: z.string().max(40),
  at: z.string().max(40),
});
export const JingleJamMyRewardsSchema = z.object({
  granted: z.array(JingleJamTierEventSchema).default([]),
  pending: z.array(JingleJamTierEventSchema).default([]),
});
export type JingleJamMyRewards = z.infer<typeof JingleJamMyRewardsSchema>;

// ---------------------------------------------------------------------------
// POST /payments/checkout — the single, rail-agnostic checkout endpoint that
// replaced the two legacy Stripe-only ones. It serves both the Stripe (web)
// and Steam (desktop) rails; the client picks the rail explicitly and the
// server never infers it.
//
// The listing is identified by NAME, not by a Stripe priceId: a Steam-only
// listing has no Stripe product at all, so a priceId cannot be the identifier
// any more.
export const PaymentsProviderSchema = z.enum(["steam", "stripe"]);
export type PaymentsProvider = z.infer<typeof PaymentsProviderSchema>;

export const PaymentsKindSchema = z.enum([
  "currency_pack",
  "custom_currency",
  "subscription_tier",
]);
export type PaymentsKind = z.infer<typeof PaymentsKindSchema>;

// How the player is handed to the rail. This is a STRING on the wire, and it
// is the ONLY thing callers may branch on:
//
//   - "redirect"       — navigate to `redirectUrl` verbatim.
//   - "client_overlay" — Steam's overlay purchase dialog is already on screen
//                        and `redirectUrl` is null. There is nothing to
//                        navigate to; wait for Steam to report authorization.
//   - "client_secret"  — a Stripe PaymentIntent was minted and `clientSecret`
//                        carries its client secret. The client confirms it
//                        in-page (wallet button or card form); nothing
//                        navigates. Only returned when the request listed it
//                        in `handoffs`, so an older client never sees it.
//
// Branching on "is redirectUrl set?" instead would silently mis-handle a
// client_overlay response, so don't.
export const PaymentsHandoffSchema = z.enum([
  "redirect",
  "client_overlay",
  "client_secret",
]);
export type PaymentsHandoff = z.infer<typeof PaymentsHandoffSchema>;

// The 200 body. Deliberately FLAT — `handoff` is a sibling of `redirectUrl`,
// not a wrapper around it.
//
// `orderId` is a DECIMAL STRING and must stay one: it is a database bigint and
// large values do not survive a round trip through a JS number. It is null for
// a Stripe subscription_tier checkout, so nothing may require it.
//
// `expiresAt` is advisory only. Do not build a countdown or an auto-cancel on
// it — the server owns the order's lifetime.
//
// `clientSecret` defaults to null rather than being required so responses from
// an API deployed before the inline flow still parse.
export const PaymentsCheckoutResponseSchema = z
  .object({
    orderId: z.string().nullable(),
    provider: PaymentsProviderSchema,
    kind: PaymentsKindSchema,
    handoff: PaymentsHandoffSchema,
    redirectUrl: z.string().nullable(),
    clientSecret: z.string().nullable().default(null),
    expiresAt: z.string().nullable(),
  })
  // A "redirect" with nowhere to redirect to is not a response we can act on;
  // rejecting it here keeps every caller from having to re-check. Same for a
  // "client_secret" without a secret.
  .refine((body) => body.handoff !== "redirect" || body.redirectUrl !== null, {
    message: "handoff 'redirect' requires a redirectUrl",
  })
  .refine(
    (body) => body.handoff !== "client_secret" || body.clientSecret !== null,
    { message: "handoff 'client_secret' requires a clientSecret" },
  );
export type PaymentsCheckoutResponse = z.infer<
  typeof PaymentsCheckoutResponseSchema
>;

// POST /payments/steam/finalize — settles a Steam overlay order.
//
// The body is a RESOLUTION, not a boolean success, and only two of its four
// values are terminal:
//
//   - "settled"    — captured and fulfilled. The credit has landed. The ONLY
//                    success value.
//   - "expired"    — terminal, and the buyer was never charged. The ONLY
//                    definitive failure.
//   - "open"       — not resolved yet and correctly so; the server sweeper
//                    owns it. This is the EXPECTED answer to a prompt finalize
//                    on the client channel, where an order Valve still reports
//                    as Init resolves to "open". Not a failure.
//   - "unresolved" — transient (Steam unreachable, or the rail disabled
//                    mid-flight). Not a failure; handled exactly like "open".
//
// Collapsing the last two into an error is the same mistake as reading
// `status=pending` on the return page as "purchase failed": the order is
// durable and something else owns settling it.
export const SteamOrderResolutionSchema = z.enum([
  "settled",
  "expired",
  "open",
  "unresolved",
]);
export type SteamOrderResolution = z.infer<typeof SteamOrderResolutionSchema>;

export const SteamFinalizeResponseSchema = z.object({
  orderId: z.string(),
  resolution: SteamOrderResolutionSchema,
});
export type SteamFinalizeResponse = z.infer<typeof SteamFinalizeResponseSchema>;

// POST /payments/google/finalize — credits a Google Play purchase. A 200 is
// "settled" (credited) or "pending" (Play has not taken the money yet; the
// purchase is credited when it completes). A refusal is a 409, not a 200.
export const GoogleFinalizeResponseSchema = z.object({
  status: z.enum(["settled", "pending"]),
  // On "settled": true when this post credited the purchase, false when an
  // earlier one (or Google's notification) did. Absent from an API that
  // predates it.
  credited: z.boolean().optional(),
});

// A saved singleplayer game (/users/@me/saved_games, /public/saved_games).
// The bytes are fetched separately from its `/data` route.
export const SavedGameSchema = z.object({
  id: z.string(),
  name: z.string(),
  map: z.string(),
  tick: z.number(),
  sizeBytes: z.number(),
  public: z.boolean(),
  createdAt: z.string(),
});
export type SavedGame = z.infer<typeof SavedGameSchema>;

export const SavedGamesListResponseSchema = z.object({
  savedGames: SavedGameSchema.array(),
});

// Store analytics. A deliberate copy of the schema in the infra API's
// src/api/lib/StoreTracking.ts: keep the two identical. A new placement kind
// is deployed to the API before any client sends it.
// The store's tabs and cosmetics sub-tabs. The client's StoreTab and
// CosmeticsSubTab types are derived from these, so a tab the API would reject
// fails typecheck instead of a request.
export const StorePlacementTabSchema = z.enum([
  "cosmetics",
  "bundles",
  "effects",
  "packs",
  "subscriptions",
  "tribes",
  // The store season's tab, and Last chance in its final days or for a
  // limited item's (cosmetics.json v8).
  "season",
  "last_chance",
]);
export type StorePlacementTab = z.infer<typeof StorePlacementTabSchema>;
export const StorePlacementSubTabSchema = z.enum([
  "new",
  "sale",
  "patterns",
  "flags",
  "crowns",
  // Player card items.
  "card",
  // Swap items announced as leaving at the next swap.
  "leaving",
]);
export type StorePlacementSubTab = z.infer<typeof StorePlacementSubTabSchema>;
// The Inventory's tabs: its In game categories, and its Player card tab.
export const StorePlacementInventorySubTabSchema = z.enum([
  "skins",
  "flags",
  "crowns",
  "effects",
  "card",
]);
export type StorePlacementInventorySubTab = z.infer<
  typeof StorePlacementInventorySubTabSchema
>;
// The Featured tab's sections. Featured is a kind of its own, not a tab: the
// section says which slot an item was seen or bought in. The client never
// sends `{ kind: "tab", tab: "featured" }`. Mirrors the API's copy.
export const StorePlacementFeaturedSectionSchema = z.enum([
  "deal",
  "starter",
  "new",
  "sale",
  // The tiled layout's Daily picks and Plutonium rows (the
  // store_featured_layout ui test). The API takes them once infra ships them;
  // before that the placement is dropped and the purchase goes through.
  "picks",
  "packs",
  // The weekly swap's arrivals and announced leavers, and the season or
  // limited items in their last chance.
  "arrived",
  "leaving",
  "last_chance",
  // The calendar season's row (Christmas, Halloween, Valentine's Day).
  "seasonal",
]);
export type StorePlacementFeaturedSection = z.infer<
  typeof StorePlacementFeaturedSectionSchema
>;

export const StorePlacementSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("tab"),
    tab: StorePlacementTabSchema,
    subTab: StorePlacementSubTabSchema.optional(),
  }),
  z.object({ kind: z.literal("flash") }),
  z.object({ kind: z.literal("affiliate") }),
  z.object({ kind: z.literal("post_game") }),
  // "Get {name}'s look" on the eliminated-by screen.
  z.object({ kind: z.literal("card_loadout") }),
  // The Inventory's buy dialog.
  z.object({
    kind: z.literal("inventory"),
    subTab: StorePlacementInventorySubTabSchema,
  }),
  z.object({
    kind: z.literal("featured"),
    section: StorePlacementFeaturedSectionSchema,
  }),
  // The store row in the join lobby modal (the lobby_store ui experiment).
  z.object({ kind: z.literal("join_lobby") }),
]);
export type StorePlacement = z.infer<typeof StorePlacementSchema>;

// How the player got into the store. "nav" is the menu's Store button,
// "link" a store URL with no entry point (a reload, a shared or typed link).
// Mirrors the API's StoreOpenSourceSchema, which keeps an entry point it
// doesn't know as "other".
export const StoreOpenSourceSchema = z.enum([
  "nav",
  "news_banner",
  "insufficient_currency",
  "purchase_nudge",
  "resume_purchase",
  "inventory",
  "equipped",
  "subscription",
  "username",
  "host_lobby",
  "matchmaking",
  "clan",
  "affiliate_link",
  "starter_offer_win",
  "starter_offer_home",
  "link",
  "other",
]);
export type StoreOpenSource = z.infer<typeof StoreOpenSourceSchema>;

// Store experiments (infra lib/Experiments.ts). GET /users/@me/experiments:
// the signed-in player's test groups, and the catalog cohort to fetch
// cosmetics.json with (null: the plain catalog). Lenient on surfaces and
// params, so a test on a surface this build doesn't know never fails the
// parse: the client only acts on the surfaces it knows.
export const ExperimentsResponseSchema = z.object({
  assignments: z.array(
    z.object({
      key: z.string(),
      surface: z.string(),
      variant: z.string(),
      counted: z.boolean(),
      params: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
  catalogCohort: z.string().nullable(),
});
export type ExperimentsResponse = z.infer<typeof ExperimentsResponseSchema>;
export type ExperimentAssignment = ExperimentsResponse["assignments"][number];

// POST /users/@me/experiments/exposures: the player saw the tested thing, in
// the variant the client rendered. Steam never sends one. "ui" is a ui test's
// spot (infra docs/ui-experiments.md), sent in every arm, control included.
export const ExperimentExposureSurfaceSchema = z.enum([
  "store_flash",
  "home_banner",
  "ui",
]);
export type ExperimentExposureSurface = z.infer<
  typeof ExperimentExposureSurfaceSchema
>;
export const ExperimentExposureBodySchema = z.object({
  platform: z.enum(["web", "crazygames"]),
  exposures: z
    .array(
      z.object({
        key: z.string(),
        variant: z.string(),
        surface: ExperimentExposureSurfaceSchema,
      }),
    )
    .min(1)
    .max(10),
});
export type ExperimentExposureBody = z.infer<
  typeof ExperimentExposureBodySchema
>;

// ============================================================================
// /social API (v1): per-player inbox & lobby invitations
// ============================================================================

export const InboxSenderSchema = z.object({
  publicId: z.string(),
  username: z.string().nullable(), // display name; null -> show publicId
});
export type InboxSender = z.infer<typeof InboxSenderSchema>;

const InboxEntryBase = {
  id: z.string(),
  createdAt: z.number(),
  expiresAt: z.number(),
  from: InboxSenderSchema,
};

export const LobbyInviteEntrySchema = z.object({
  ...InboxEntryBase,
  type: z.literal("lobby_invite"),
  gameID: ID,
});
export type LobbyInviteEntry = z.infer<typeof LobbyInviteEntrySchema>;

export const InboxEntrySchema = z.discriminatedUnion("type", [
  LobbyInviteEntrySchema,
]);
export type InboxEntry = z.infer<typeof InboxEntrySchema>;

/**
 * Parses inbox entries one by one, skipping any entry that fails validation
 * (e.g. future entry types) rather than rejecting the whole list.
 */
export function parseInboxEntries(
  rawEntries: readonly unknown[],
): InboxEntry[] {
  const entries: InboxEntry[] = [];
  for (const raw of rawEntries) {
    const parsed = InboxEntrySchema.safeParse(raw);
    if (parsed.success) {
      entries.push(parsed.data);
    }
  }
  return entries;
}

export const SendLobbyInvitesRequestSchema = z.object({
  gameID: ID,
  targets: z.array(z.string().min(1)).min(1).max(50),
});
export type SendLobbyInvitesRequest = z.infer<
  typeof SendLobbyInvitesRequestSchema
>;

export const LobbyInviteSendStatusSchema = z.enum([
  "sent",
  "already_sent",
  "not_eligible",
]);
export type LobbyInviteSendStatus = z.infer<typeof LobbyInviteSendStatusSchema>;

export const SendLobbyInvitesResponseSchema = z.object({
  results: z.array(
    z.object({
      publicId: z.string(),
      status: LobbyInviteSendStatusSchema,
    }),
  ),
  serverTime: z.number(),
});
export type SendLobbyInvitesResponse = z.infer<
  typeof SendLobbyInvitesResponseSchema
>;

export const SocialInboxRawResponseSchema = z.object({
  entries: z.array(z.unknown()),
  serverTime: z.number(),
});

export const SocialSocketTicketResponseSchema = z.object({
  ticket: z.string().min(1),
  expiresAt: z.number(),
});
export type SocialSocketTicketResponse = z.infer<
  typeof SocialSocketTicketResponseSchema
>;
