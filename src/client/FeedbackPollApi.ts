import type {
  FeedbackRound,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import { FeedbackAnswerResponseSchema } from "@openfront/shared/ApiSchemas";
import { getApiBase } from "./ApiBase";
import { currentPublicId, getAuthHeader } from "./Auth";
import { currentGameVersion } from "./GameVersion";
import { requestSignal } from "./ProgressionApi";

// The feedback poll (API: lib/FeedbackPoll.ts). The open round arrives on
// /users/@me as `player.feedbackPoll`; these are the two writes.

/** Where the player answered or closed a round, for the placement test. */
export type FeedbackSource = "end_screen" | "menu" | "home" | "lobby";

const key = (account: string, roundId: string) => `${account}:${roundId}`;

// The rounds done with on this page (answered, or closed by the server), by
// account: true at once, while /users/@me may still say otherwise (its refresh
// can fail).
const retiredRounds = new Set<string>();

/** Dispatched on `document` when a round is done with on this page. */
export const FEEDBACK_POLL_RETIRED = "feedback-poll-retired";

export function retireFeedbackRound(account: string, roundId: string): void {
  retiredRounds.add(key(account, roundId));
  document.dispatchEvent(new CustomEvent(FEEDBACK_POLL_RETIRED));
}

/** The round this player can still answer, whether or not they closed it. */
export function openFeedbackPoll(
  me: UserMeResponse | false | null,
): FeedbackRound | null {
  if (me === null || me === false) return null;
  const poll = me.player.feedbackPoll;
  if (
    poll?.round &&
    retiredRounds.has(key(me.player.publicId, poll.round.id))
  ) {
    return null;
  }
  return poll === undefined || poll.answered ? null : poll.round;
}

// The rounds closed on this page, by account. /users/@me stays cached from the
// homepage into a game, so it alone would have the end screen ask again about
// a round just closed. The last one is also kept in the browser, for a reload
// after a dismissal that failed to save.
const closedRounds = new Set<string>();
const closedStorageKey = (account: string) => `feedback-poll-closed:${account}`;

/** Dispatched on `document` when a round is closed ("Not now") on this page. */
export const FEEDBACK_POLL_CLOSED = "feedback-poll-closed";

export function closeFeedbackPoll(account: string, roundId: string): void {
  closedRounds.add(key(account, roundId));
  try {
    localStorage.setItem(closedStorageKey(account), roundId);
  } catch {
    // No storage: this page still remembers.
  }
  document.dispatchEvent(new CustomEvent(FEEDBACK_POLL_CLOSED));
}

export function closedFeedbackPoll(account: string, roundId: string): boolean {
  if (closedRounds.has(key(account, roundId))) return true;
  try {
    return localStorage.getItem(closedStorageKey(account)) === roundId;
  } catch {
    return false;
  }
}

export type FeedbackPrompt = { round: FeedbackRound; account: string };

/** The round to ask this player about, unless they answered or closed it. */
export function feedbackPrompt(
  me: UserMeResponse | false | null,
): FeedbackPrompt | null {
  const round = openFeedbackPoll(me);
  if (round === null || me === null || me === false) return null;
  const { publicId, feedbackPoll } = me.player;
  if (!publicId || feedbackPoll?.dismissed) return null;
  if (closedFeedbackPoll(publicId, round.id)) return null;
  return { round, account: publicId };
}

export type FeedbackAnswerResult =
  // `booster` queued: it starts when the one running now is used up.
  | { status: "ok"; booster: "active" | "queued"; games: number }
  // Answered already (a double click, another device).
  | { status: "already_answered" }
  | { status: "closed" }
  | { status: "signed_out" }
  // Another tab signed in to another account: nothing was sent.
  | { status: "other_account" }
  | { status: "error" };

// Posts to /users/@me/<path>. `account` is who the question was opened for. The
// server credits whoever the token belongs to, and getting it can refresh it
// into another account (another tab's sign-in), so it is checked after: an
// account not known yet isn't `account`, whose public id came with the question.
export async function postAs(
  path: string,
  body: object,
  account: string,
): Promise<Response | "signed_out" | "other_account"> {
  const authorization = await getAuthHeader();
  if (authorization === "") return "signed_out";
  if (currentPublicId() !== account) return "other_account";
  return fetch(`${getApiBase()}/users/@me/${path}`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: authorization,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: requestSignal(undefined),
  });
}

// POST /users/@me/feedback_poll/answer
export async function submitFeedbackAnswer(
  answer: {
    roundId: string;
    score: number;
    reason?: string;
    extraAnswer?: string;
    source: FeedbackSource;
  },
  account: string,
): Promise<FeedbackAnswerResult> {
  try {
    const res = await postAs(
      "feedback_poll/answer",
      { ...answer, gameVersion: currentGameVersion().slice(0, 32) },
      account,
    );
    if (typeof res === "string") return { status: res };
    if (res.status === 401) return { status: "signed_out" };
    if (res.status === 409) return { status: "already_answered" };
    // The round has closed, or isn't for this player (a guest). Without the
    // API's reason they can try again: a 403 is Cloudflare's, of the text say,
    // and a 404 a route that's missing for now.
    if (res.status === 403 || res.status === 404) {
      const { reason } = (await res.json()) as { reason?: unknown };
      const closed = res.status === 403 ? "no_account" : "round_closed";
      return { status: reason === closed ? "closed" : "error" };
    }
    if (!res.ok) return { status: "error" };
    const parsed = FeedbackAnswerResponseSchema.safeParse(await res.json());
    return parsed.success
      ? { status: "ok", ...parsed.data }
      : { status: "error" };
  } catch {
    return { status: "error" };
  }
}

// POST /users/@me/feedback_poll/dismiss: the player isn't asked again.
export async function dismissFeedbackPoll(
  roundId: string,
  account: string,
  source: FeedbackSource,
): Promise<boolean> {
  try {
    const res = await postAs(
      "feedback_poll/dismiss",
      { roundId, source },
      account,
    );
    return typeof res !== "string" && res.ok;
  } catch {
    return false;
  }
}
