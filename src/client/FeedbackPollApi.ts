import type {
  FeedbackRound,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import { FeedbackAnswerResponseSchema } from "@openfront/shared/ApiSchemas";
import { getApiBase } from "./ApiBase";
import { getAuthHeader, isOtherSession } from "./Auth";
import { currentGameVersion } from "./GameVersion";
import { requestSignal } from "./ProgressionApi";

// The feedback poll (API: lib/FeedbackPoll.ts). The open round arrives on
// /users/@me as `player.feedbackPoll`; these are the two writes.

const key = (account: string, roundId: string) => `${account}:${roundId}`;

// The rounds answered on this page, by account: true at once, while
// /users/@me may still say otherwise (its refresh can fail).
const answeredRounds = new Set<string>();

/** Dispatched on `document` when a round is answered on this page. */
export const FEEDBACK_POLL_ANSWERED = "feedback-poll-answered";

export function markFeedbackAnswered(account: string, roundId: string): void {
  answeredRounds.add(key(account, roundId));
  document.dispatchEvent(new CustomEvent(FEEDBACK_POLL_ANSWERED));
}

/** The round this player can still answer, whether or not they closed it. */
export function openFeedbackPoll(
  me: UserMeResponse | false | null,
): FeedbackRound | null {
  if (me === null || me === false) return null;
  const poll = me.player.feedbackPoll;
  if (
    poll?.round &&
    answeredRounds.has(key(me.player.publicId, poll.round.id))
  ) {
    return null;
  }
  return poll === undefined || poll.answered ? null : poll.round;
}

// The rounds closed on this page, by account. /users/@me stays cached from the
// homepage into a game, so it alone would have the end screen ask again about
// a round just closed (or one whose dismissal failed to save).
const closedRounds = new Set<string>();

export function closeFeedbackPoll(account: string, roundId: string): void {
  closedRounds.add(key(account, roundId));
}

export function closedFeedbackPoll(account: string, roundId: string): boolean {
  return closedRounds.has(key(account, roundId));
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

// `session` is the subject of the session the poll was opened under. Getting
// the token can refresh it into another account (another tab's sign-in), and
// nothing is ever sent for that one.
async function post(
  path: string,
  body: object,
  session: string | null,
): Promise<Response | "signed_out" | "other_account"> {
  const authorization = await getAuthHeader();
  if (authorization === "") return "signed_out";
  if (session !== null && isOtherSession(session)) return "other_account";
  return fetch(`${getApiBase()}/users/@me/feedback_poll/${path}`, {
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
  },
  session: string | null,
): Promise<FeedbackAnswerResult> {
  try {
    const res = await post(
      "answer",
      { ...answer, gameVersion: currentGameVersion().slice(0, 32) },
      session,
    );
    if (typeof res === "string") return { status: res };
    if (res.status === 401) return { status: "signed_out" };
    if (res.status === 409) return { status: "already_answered" };
    if (res.status === 404) return { status: "closed" };
    if (!res.ok) return { status: "error" };
    const parsed = FeedbackAnswerResponseSchema.safeParse(await res.json());
    return parsed.success
      ? { status: "ok", ...parsed.data }
      : { status: "error" };
  } catch {
    return { status: "error" };
  }
}

// POST /users/@me/feedback_poll/dismiss: the end screen stops asking.
export async function dismissFeedbackPoll(
  roundId: string,
  session: string | null,
): Promise<boolean> {
  try {
    const res = await post("dismiss", { roundId }, session);
    return typeof res !== "string" && res.ok;
  } catch {
    return false;
  }
}
