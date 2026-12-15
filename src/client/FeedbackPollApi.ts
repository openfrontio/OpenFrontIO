import type {
  FeedbackRound,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import { FeedbackAnswerResponseSchema } from "@openfront/shared/ApiSchemas";
import { getApiBase } from "./ApiBase";
import { getAuthHeader } from "./Auth";
import { currentGameVersion } from "./GameVersion";
import { requestSignal } from "./ProgressionApi";

// The feedback poll (API: lib/FeedbackPoll.ts). The open round arrives on
// /users/@me as `player.feedbackPoll`; these are the two writes.

/** The round this player can still answer, whether or not they closed it. */
export function openFeedbackPoll(
  me: UserMeResponse | false | null,
): FeedbackRound | null {
  if (me === null || me === false) return null;
  const poll = me.player.feedbackPoll;
  return poll === undefined || poll.answered ? null : poll.round;
}

// The rounds closed on this page, by account. /users/@me stays cached from the
// homepage into a game, so it alone would have the end screen ask again about
// a round just closed (or one whose dismissal failed to save).
const closedRounds = new Set<string>();

export function closeFeedbackPoll(account: string, roundId: string): void {
  closedRounds.add(`${account}:${roundId}`);
}

export function closedFeedbackPoll(account: string, roundId: string): boolean {
  return closedRounds.has(`${account}:${roundId}`);
}

export type FeedbackAnswerResult =
  // `booster` queued: it starts when the one running now is used up.
  | { status: "ok"; booster: "active" | "queued"; games: number }
  // Answered already (a double click, another device).
  | { status: "already_answered" }
  | { status: "closed" }
  | { status: "error" };

async function post(path: string, body: object): Promise<Response> {
  return fetch(`${getApiBase()}/users/@me/feedback_poll/${path}`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: await getAuthHeader(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: requestSignal(undefined),
  });
}

// POST /users/@me/feedback_poll/answer
export async function submitFeedbackAnswer(answer: {
  roundId: string;
  score: number;
  reason?: string;
  extraAnswer?: string;
}): Promise<FeedbackAnswerResult> {
  try {
    const res = await post("answer", {
      ...answer,
      gameVersion: currentGameVersion().slice(0, 32),
    });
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
export async function dismissFeedbackPoll(roundId: string): Promise<boolean> {
  try {
    return (await post("dismiss", { roundId })).ok;
  } catch {
    return false;
  }
}
