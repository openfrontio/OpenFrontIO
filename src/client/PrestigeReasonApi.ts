import type {
  GameXpResponse,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import { postAs } from "./FeedbackPollApi";
import { MAX_LEVEL } from "./Progression";

// The prestige question (API: lib/PrestigeSurvey.ts): a player who stays at
// level 100 without ever prestiging is asked once what is stopping them.
// /users/@me says who to ask, as `player.askPrestigeReason`.

export const PRESTIGE_REASONS = [
  "reset",
  "rewards",
  "unclear",
  "later",
  "other",
] as const;
export type PrestigeReason = (typeof PRESTIGE_REASONS)[number];

// The accounts already asked. /users/@me stays cached from the homepage into a
// game, so it alone would ask again after the next one; the browser's copy is
// for a reload after a "close" that failed to save.
const askedHere = new Set<string>();
const storageKey = (account: string) => `prestige-reason-asked:${account}`;

export function markPrestigeReasonAsked(account: string): void {
  askedHere.add(account);
  try {
    localStorage.setItem(storageKey(account), "1");
  } catch {
    // No storage: this page still remembers.
  }
}

function askedBefore(account: string): boolean {
  if (askedHere.has(account)) return true;
  try {
    return localStorage.getItem(storageKey(account)) !== null;
  } catch {
    return false;
  }
}

/**
 * The account to ask after this game, or null. Only one that was at level 100
 * before the game too: nobody is asked in the game that got them there.
 */
export function prestigeReasonPrompt(
  me: UserMeResponse,
  xp: GameXpResponse,
): string | null {
  const { publicId, askPrestigeReason } = me.player;
  if (askPrestigeReason !== true || !publicId || !xp.eligible) return null;
  const { before, after } = xp;
  if (before.level < MAX_LEVEL || after.prestige > 0 || !after.canPrestige) {
    return null;
  }
  return askedBefore(publicId) ? null : publicId;
}

/**
 * POST /users/@me/prestige_survey. "done" also when the question isn't for
 * them any more (prestiged on another device): there is nothing to retry.
 */
export async function sendPrestigeReason(
  answer: PrestigeReason | "dismissed",
  account: string,
): Promise<"done" | "other_account" | "signed_out" | "error"> {
  try {
    const res = await postAs("prestige_survey", { answer }, account);
    if (typeof res === "string") return res;
    if (res.status === 401) return "signed_out";
    return res.ok || res.status === 409 ? "done" : "error";
  } catch {
    return "error";
  }
}
