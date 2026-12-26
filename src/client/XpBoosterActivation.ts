import type { XpBooster } from "@openfront/shared/ApiSchemas";
import { currentPublicId, currentSessionSub, isOtherSession } from "./Auth";
import { broadcastFreshUserMe } from "./Cosmetics";
import { activateXpBooster } from "./XpBoostersApi";

// Starting an XP booster and reading back the list, for every place that
// does it (the Inventory section, the homepage card), so they agree on what
// an answer for another account or a stale refusal means.

// Bumped on every sign-in and sign-out: an answer that arrives after one
// belongs to a session that is gone.
let sessionGeneration = 0;
if (typeof document !== "undefined") {
  const bump = () => {
    sessionGeneration++;
  };
  document.addEventListener("session-reauth", bump);
  document.addEventListener("session-cleared", bump);
}

export type ActivationOutcome =
  // The account changed while the request ran: show nothing.
  | { kind: "stale" }
  | { kind: "signed_out" }
  // A 5xx, a timeout, a bad answer.
  | { kind: "error" }
  // Already activated (a double click, another device) or gone: what was
  // shown is stale, and a refresh says what's true.
  | { kind: "refused" }
  | { kind: "ok"; boosters: readonly XpBooster[] };

export type RefreshOutcome =
  | { kind: "stale" }
  | { kind: "failed" }
  | { kind: "loaded"; boosters: readonly XpBooster[] };

// The account a request is made for, to check its answer against.
function captureAccount() {
  return {
    session: sessionGeneration,
    sub: currentSessionSub(),
    publicId: currentPublicId(),
  };
}

// Whether that account still holds the session: no sign-out or sign-in
// since, and no other tab's sign-in (which installs a session with no event).
function stillSignedInAs(
  account: ReturnType<typeof captureAccount>,
  answerPublicId: string | null = account.publicId,
): boolean {
  const signedInAs = currentPublicId();
  return (
    account.session === sessionGeneration &&
    !(account.sub !== null && isOtherSession(account.sub)) &&
    !(
      answerPublicId !== null &&
      signedInAs !== null &&
      signedInAs !== answerPublicId
    )
  );
}

/** Starts (or queues) a booster. It can't be undone. */
export async function activateBooster(
  boosterId: string,
): Promise<ActivationOutcome> {
  const account = captureAccount();
  const result = await activateXpBooster(boosterId);
  if (!stillSignedInAs(account)) return { kind: "stale" };
  switch (result.status) {
    case "ok":
      return { kind: "ok", boosters: result.data.boosters };
    case "conflict":
    case "not_found":
      return { kind: "refused" };
    case "signed_out":
      return { kind: "signed_out" };
    case "error":
      return { kind: "error" };
  }
}

/**
 * Refreshes /users/@me for the whole page (the lobby pill reads it too) and
 * returns the boosters that refresh loaded. Its profile isn't always
 * broadcast (a newer refresh owns the broadcast, even one that then fails),
 * so callers show this list rather than wait for the broadcast.
 */
export async function refreshBoosters(): Promise<RefreshOutcome> {
  const account = captureAccount();
  const fresh = await broadcastFreshUserMe();
  if (fresh === false) {
    return stillSignedInAs(account) ? { kind: "failed" } : { kind: "stale" };
  }
  if (!stillSignedInAs(account, fresh.player.publicId))
    return { kind: "stale" };
  return { kind: "loaded", boosters: fresh.player.xpBoosters ?? [] };
}
