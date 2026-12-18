// What, if anything, interrupts the player on a clean boot — decided in one
// place, as data.
//
// Four things independently wanted the main menu the moment /users/@me landed:
// the TEMPORARY#### rename prompt, the unclaimed-name prompt this module adds,
// the reservation lapse notice, and the unclaimed-rewards popup. Main.ts
// resolved the first two against each other with a bare `return` and the third
// did not participate at all — it fires from inside <username-input>, on its
// own listener, and neither side could see the other. Two overlays on one boot
// was a matter of which states happened not to co-occur.
//
// So: one ordered rule, expressed over plain values. Main.ts asks once and acts
// on the answer, which makes the ordering testable without a DOM and leaves one
// place to add the fifth contender.

import {
  isTemporaryUsername,
  paidSubscriptionOf,
  renewalPushedBy,
  type RenewalPushedBy,
  type UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import type { ResolvedCosmetic } from "./Cosmetics";
import type { DesktopUpdateState } from "./DesktopShell";
import { lapseNoticeDue } from "./PlayerName";
import { PROMOTIONS_PROMPT_KEYS } from "./Promotions";
import {
  steamGrantEndedShown,
  steamGrantEndingShown,
  steamGrantWelcomed,
  type PaidFacts,
  type SteamGrantRecord,
  type SteamGrantStore,
} from "./SteamGrantNotices";
import {
  STEAM_LICENCE_INTRO_NOTICE,
  STEAM_PLUS_WELCOME_NOTICE,
  steamNoticeCopy,
  steamNoticeShown,
  type SteamNotice,
} from "./SteamNotices";
import { steamSkinDropShown, type SteamSkinDropAnswer } from "./SteamSkinDrop";

/** Every boot-time interrupt, in the order they win. */
export type BootInterrupt =
  | "username-temporary"
  | "steam-notice"
  | "grant-welcome"
  | "renewal-pushed"
  | "username-claim"
  | "lapse-notice"
  | "grant-ended"
  | "gift-ending"
  | "steam-skin-drop"
  | "promotions-prompt"
  | "rewards"
  | "report-thanks";

export interface BootInterruptInputs {
  /**
   * A clean homepage load — not a join URL, `#modal=…` or a purchase return,
   * and no lobby already in flight. Nothing here may interrupt a deep link:
   * the player asked for something specific and an overlay on top of it is a
   * bug, not a nudge. Build it with isCleanHomepage.
   */
  cleanHomepage: boolean;
  /** `usernameStatus` from /users/@me. */
  usernameStatus: string | undefined;
  /** The server-resolved DISPLAY name, or null when none is set. */
  username: string | null | undefined;
  /** The bare base behind it. */
  usernameBase: string | null | undefined;
  /** lapseNoticeDue(userMe, storedMarker) — see PlayerName.ts. */
  lapseNoticeDue: boolean;
  /** steamGrantWelcomeDue(...) — a running Steam month nobody has explained. */
  grantWelcomeDue: boolean;
  /** steamGrantEndedDue(...) — a Steam month that ran out unannounced. */
  grantEndedDue: boolean;
  /** giftEndingDue(...) — a dated grant ends within three days. */
  giftEndingDue: boolean;
  /** giftEndingStringsReady(...), as grantStringsReady. */
  giftEndingStringsReady: boolean;
  /** renewalPushedDueThisLaunch(...) — a free month moved the next payment. */
  renewalPushedDue: boolean;
  /** renewalPushedStringsReady(...), as grantStringsReady. */
  renewalPushedStringsReady: boolean;
  /**
   * steamGrantStringsReady(...) — same precondition as claimStringsReady, for
   * the two grant notices. Failing it lets the next interrupt take the boot.
   */
  grantStringsReady: boolean;
  /** steamNoticeDue(...) — the Steam Plus conversion, licence intro or welcome. */
  steamNotice: SteamNotice | null;
  /** steamNoticeStringsReady(...), as grantStringsReady. */
  steamNoticeStringsReady: boolean;
  /**
   * steamSkinDropDueThisLaunch(...) for an unseen drop. Before the catalog is
   * read this only says one is owed; nextBootInterruptResolvingSkinDrop sets
   * it from the resolved entry.
   */
  steamSkinDropDue: boolean;
  /** steamSkinDropStringsReady(...), as grantStringsReady. */
  steamSkinDropStringsReady: boolean;
  /**
   * How many of the account's unclaimed rewards can be claimed now
   * (isRewardClaimable): held ones don't count, since on their own they'd
   * open the popup every boot with nothing to do.
   */
  rewardCount: number;
  /** claimPromptDue(...) — the decay rule below. */
  claimPromptDue: boolean;
  /**
   * claimPromptStringsReady(...) — whether the prompt has anything to SAY.
   * A precondition on the claim prompt like any other, and it lives here
   * rather than in runBootInterrupt so that failing it lets the next-ranked
   * interrupt take the boot instead of losing it.
   */
  claimStringsReady: boolean;
  /**
   * `report_thanks` is in /users/@me `pendingMessages`: someone this player
   * reported has been banned, and the server has a thank-you waiting.
   */
  reportThanksDue: boolean;
  /** reportThanksStringsReady(...), as grantStringsReady. */
  reportThanksStringsReady: boolean;
  /**
   * promotionsPromptDue(...) (Promotions.ts) — a Steam device that has not
   * yet been asked whether to turn store promotions off.
   */
  promotionsPromptDue: boolean;
  /** promotionsPromptStringsReady(...), as grantStringsReady. */
  promotionsPromptStringsReady: boolean;
}

/**
 * Is this a clean homepage load — the only thing any of the interrupts below
 * may appear over?
 *
 * `pathname === "/"` alone is wrong in the Steam build, and silently so. The
 * desktop shell serves the renderer from its own privileged scheme at
 * `app://openfront/index.html` (openfront-desktop src/main/protocol.ts,
 * GAME_URL), so the pathname there is ALWAYS "/index.html" and a bare "/" test
 * is never true. That is not new — the TEMPORARY#### rename prompt and the
 * unclaimed-rewards popup have both been dead on Steam for the same reason —
 * but the claim prompt is aimed squarely at Steam buyers, so it would have
 * shipped never having fired for the population it exists for.
 *
 * Gated on the shell rather than accepted everywhere: on the web "/index.html"
 * is reachable directly and is not the homepage, and widening the rule there
 * would put an overlay somewhere it has never appeared.
 */
export function isCleanHomepage(
  location: { pathname: string; hash: string },
  desktopShell: boolean,
): boolean {
  if (location.hash !== "") return false;
  if (location.pathname === "/") return true;
  return desktopShell && location.pathname === "/index.html";
}

/**
 * May anything interrupt this boot at all?
 *
 * The whole gate, in one place, because none of its parts is sufficient alone
 * and Main had no way to be tested on the composition:
 *
 * - a clean homepage URL (isCleanHomepage above), and
 * - no join the player has already committed to, and
 * - no lobby handle, and
 * - no desktop update downloading or staged.
 *
 * The middle one is not covered by the last. A public-lobby join awaits
 * userAuth(), whenSeeded(), cosmetics and a Turnstile token before
 * `lobbyHandle` is assigned, and rewrites the URL only once the handshake
 * resolves — so for that whole window the page still looks like a pristine
 * homepage with no lobby, and a /users/@me landing in it would put a confirm
 * over a game that is starting.
 */
export function bootInterruptsAllowed(
  location: { pathname: string; hash: string },
  desktopShell: boolean,
  lobby: { joinInFlight: boolean; lobbyHandle: unknown },
  update: DesktopUpdateState | null,
): boolean {
  return (
    isCleanHomepage(location, desktopShell) &&
    !lobby.joinInFlight &&
    lobby.lobbyHandle === null &&
    !updatePending(update)
  );
}

// The player's next step is the update bar's Reload, which tears down
// whatever opened, so the interrupt waits for the boot after it. `checking`
// is deliberately not held: every cold launch starts there, and interrupts
// are not re-run once it settles.
function updatePending(update: DesktopUpdateState | null): boolean {
  return update?.status === "downloading" || update?.status === "staged";
}

/**
 * Did the lapse notice actually SPEAK on this boot?
 *
 * Owns the whole dispatch-and-compare sequence so Main and its tests cannot
 * drift apart on it. Three things have to be true together and none of them is
 * obvious from the call site:
 *
 * 1. `markerBefore` is a snapshot taken before the getUserMe() await, NOT read
 *    here. <username-input> calls getUserMe() from connectedCallback ahead of
 *    Main’s auth-gated call and both share the one in-flight promise, so its
 *    .then — and the marker write inside announceLapse — can already have run
 *    by the time this is called. Reading it here would always answer "already
 *    shown". That is why it is a parameter and not a `readMarker()` call.
 * 2. The comparison happens AFTER the dispatch, which is what gives
 *    <username-input> the chance to announce.
 * 3. Still due afterwards means nothing was written, so nothing was said.
 *    announceLapse bails without writing on a portal and when the
 *    translation files have not landed, and a notice that never opened must
 *    not make the sequencer stand aside for it.
 */
export function lapseShownAfterDispatch(
  userMe: UserMeResponse | false | null,
  markerBefore: string | null,
  dispatch: () => void,
  readMarker: () => string | null,
): boolean {
  const wasDue = lapseNoticeDue(userMe, markerBefore);
  dispatch();
  return wasDue && !lapseNoticeDue(userMe, readMarker());
}

/**
 * Does this join still own the in-flight flag — i.e. may it clear it?
 *
 * Only the current join does. `handleJoinLobby` awaits userAuth(),
 * whenSeeded(), cosmetics and a Turnstile token before assigning a handle, so
 * a second join can start and set the flag again while the first is still
 * unwinding. Whichever way the older one then ends — rejecting, or reaching
 * the superseded branch — clearing the flag would re-open the boot interrupts
 * over a join the player has committed to and that has no handle yet.
 *
 * Not clearing at all is the opposite failure: the flag sticks true for the
 * rest of the session and silences every interrupt. So the rule is ownership,
 * not "always" or "never", and it is the same timestamp identity
 * `handleJoinLobby` already supersedes stale joins by.
 */
export function joinOwnsInFlightFlag(
  mostRecentJoinEvent: number,
  joinEvent: number,
): boolean {
  return mostRecentJoinEvent === joinEvent;
}

// An entitled status: subscribed, or admin-locked to the same perk. Both
// statuses buy the bare-name claim, so both belong in every question about it —
// including the claim prompt below. The ticket words its condition as
// `premium`, but that names the entitlement rather than the enum value, and
// singling out one of the two would leave an admin-comped account entitled to a
// name and never told so.
function entitled(status: string | undefined): boolean {
  return status === "premium" || status === "indefinite";
}

/**
 * The one interrupt this boot gets, or null.
 *
 * Ordered by how much the player stands to lose by not seeing it:
 *
 * 1. `username-temporary` — the server has already renamed them. They are
 *    playing under a name that is not theirs right now, and the rename back is
 *    free only until they spend it. Most urgent, and it was already first.
 * 2. `steam-notice` — what owning the game on Steam now includes, a new
 *    owner's Steam Plus month, or that we moved their subscription to Steam
 *    Plus. Ahead of the grant welcome because the licence intro and the
 *    Steam Plus welcome cover the granted month too, and showing either
 *    marks the welcome given.
 * 3. `grant-welcome` — a Steam month is running and nobody has said what it
 *    is. Ahead of the claim prompt because the claim prompt asks the buyer to
 *    use a perk of a thing they have not yet been told they own; a player who
 *    does not know the month is a one-off reads every later prompt as a
 *    subscription they never agreed to. It fires once per grant.
 *    `renewal-pushed` is its counterpart for a payer whose free month moved
 *    the next payment instead, so it ranks beside it.
 * 4. `username-claim` — entitled, no name at all. The perk is running down
 *    unused and nothing else in the client will ever mention it, which is the
 *    whole reason this prompt exists.
 * 5. `lapse-notice` — a name they already hold is running out. Below the
 *    above only because it repeats: it re-arms on the phase change and speaks
 *    again next launch, whereas the claim prompt decays and stops. It has
 *    already spoken by the time this is asked (see lapseShownAfterDispatch),
 *    which is why the grant sign-off cannot rank above it and instead the
 *    notice itself carries the after-grant wording for a former grant holder.
 * 6. `grant-ended` — the Steam month ran out and nothing said so. Nothing is
 *    at risk, but every day it goes unsaid is a day the player believes they
 *    are about to be charged. Marks itself shown when the lapse notice covers
 *    it, so a former grant holder with a reserved name hears it once.
 *    `gift-ending` follows it: a running grant ends within three days.
 * 7. `steam-skin-drop` — this month's Steam exclusive skin has dropped and
 *    the owner has not been told. Nothing is at risk, but it is time-limited
 *    news the player wants, so it ranks above the rewards popup.
 * 8. `rewards` — money already in the account. Nothing is at risk and it
 *    survives to the next load unchanged, so it always yields.
 *
 * 1 and 4 are mutually exclusive by state (a TEMPORARY#### rename IS a name),
 * as are 4 and 5 (`premium` versus `claimed`). The order is stated anyway
 * rather than resting on that staying true — those exclusions are properties of
 * today's server, not of this rule.
 */
export function nextBootInterrupt(
  inputs: BootInterruptInputs,
): BootInterrupt | null {
  if (!inputs.cleanHomepage) return null;

  if (
    entitled(inputs.usernameStatus) &&
    isTemporaryUsername(inputs.usernameBase)
  )
    return "username-temporary";

  if (inputs.steamNotice !== null && inputs.steamNoticeStringsReady)
    return "steam-notice";

  if (inputs.grantWelcomeDue && inputs.grantStringsReady)
    return "grant-welcome";

  if (inputs.renewalPushedDue && inputs.renewalPushedStringsReady)
    return "renewal-pushed";

  // `username === null` is the whole population: a day-0 buyer is entitled
  // from the moment the grant lands and has never opened the account modal,
  // which is the only place a name can be claimed. Note this is the DISPLAY
  // name — a player who claimed and fell back to `base.####` has one, so they
  // are not prompted; they were told about the fallback when it happened.
  if (
    entitled(inputs.usernameStatus) &&
    !inputs.username &&
    inputs.claimPromptDue &&
    inputs.claimStringsReady
  )
    return "username-claim";

  if (inputs.lapseNoticeDue) return "lapse-notice";

  if (inputs.grantEndedDue && inputs.grantStringsReady) return "grant-ended";

  if (inputs.giftEndingDue && inputs.giftEndingStringsReady)
    return "gift-ending";

  if (inputs.steamSkinDropDue && inputs.steamSkinDropStringsReady)
    return "steam-skin-drop";
  // Above rewards, which re-fires every boot while anything is claimable and
  // so would otherwise starve a once-per-device question. Below everything
  // else: nothing is at risk, and an unasked prompt keeps for the next launch.
  if (inputs.promotionsPromptDue && inputs.promotionsPromptStringsReady)
    return "promotions-prompt";

  if (inputs.rewardCount > 0) return "rewards";

  // Last: a thank-you has nothing riding on it and keeps on the server until a
  // boot has room for it.
  if (inputs.reportThanksDue && inputs.reportThanksStringsReady)
    return "report-thanks";

  return null;
}

type ResolvedSkinDrop = { notice: string; resolved: ResolvedCosmetic };

/**
 * nextBootInterrupt for a boot that may owe the Steam skin popup. The popup
 * needs the cosmetics catalog, so it is read only when the popup would win:
 * a notice that outranks it never waits on that request. If the drop does not
 * resolve, or the page stops being clean while the catalog loads, the choice
 * is made again without it.
 */
export async function nextBootInterruptResolvingSkinDrop(
  inputs: BootInterruptInputs,
  resolveDrop: () => Promise<{
    steamSkinDrop: ResolvedSkinDrop | null;
    cleanHomepage: boolean;
  }>,
): Promise<{
  interrupt: BootInterrupt | null;
  steamSkinDrop: ResolvedSkinDrop | null;
}> {
  const interrupt = nextBootInterrupt(inputs);
  if (interrupt !== "steam-skin-drop") {
    return { interrupt, steamSkinDrop: null };
  }
  const { steamSkinDrop, cleanHomepage } = await resolveDrop();
  return {
    interrupt: nextBootInterrupt({
      ...inputs,
      cleanHomepage,
      steamSkinDropDue: steamSkinDrop !== null,
    }),
    steamSkinDrop,
  };
}

// ---------------------------------------------------------------------------
// Claim-prompt decay
// ---------------------------------------------------------------------------

/** localStorage key holding the ClaimPromptStore below. */
export const CLAIM_PROMPT_KEY = "usernameClaimPrompt";

/** How many times the claim prompt may ever interrupt one account. */
export const CLAIM_PROMPT_MAX_SHOWS = 3;

/**
 * The quiet period between showings. A player who launches five times in an
 * evening is not five separate chances to be asked; without this the whole
 * allowance is spent in one sitting and the prompt reads as a bug.
 */
export const CLAIM_PROMPT_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * How many accounts' records to keep. Storage is shared by every account that
 * ever signs in here, so without a bound a shared machine grows this blob
 * without limit. The cap is generous enough that no household reaches it and
 * the least recently prompted account is the one dropped.
 */
export const CLAIM_PROMPT_MAX_ACCOUNTS = 8;

/** What we remember about one account's claim prompts. */
export interface ClaimPromptRecord {
  shows: number;
  lastShownAt: number;
}

/**
 * Records for every account seen on this device, keyed by publicId.
 *
 * A map rather than one record, because storage is per DEVICE and the
 * allowance is per ACCOUNT. A single slot cannot hold both: whichever account
 * signed in last would own it, so two entitled players alternating on one
 * machine would evict each other every boot, `shows` would never pass one, and
 * both would be prompted forever — the opposite of a decay rule. Keying also
 * stops a household's second player inheriting a spent allowance and never
 * being told about a grant that is genuinely theirs.
 */
export type ClaimPromptStore = Record<string, ClaimPromptRecord>;

/**
 * Read the stored map, dropping anything unusable.
 *
 * A malformed entry reads as "never shown" rather than "already spent":
 * corrupt storage should cost the player at most one extra prompt, not the
 * only notice they will ever get that they are paying for something unused.
 * One bad entry never discards the others.
 */
export function parseClaimPromptStore(raw: string | null): ClaimPromptStore {
  if (raw === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return {};
  const store: ClaimPromptStore = {};
  for (const [publicId, value] of Object.entries(
    parsed as Record<string, unknown>,
  )) {
    if (publicId === "") continue;
    if (typeof value !== "object" || value === null) continue;
    const { shows, lastShownAt } = value as Record<string, unknown>;
    if (typeof shows !== "number" || !Number.isFinite(shows)) continue;
    if (typeof lastShownAt !== "number" || !Number.isFinite(lastShownAt))
      continue;
    store[publicId] = { shows, lastShownAt };
  }
  return store;
}

/**
 * May the claim prompt fire now, for this account?
 *
 * A clock that has run backwards (a system clock correction, a profile copied
 * between machines) makes the elapsed time negative. That is treated as "not
 * yet", not as "long enough ago": the alternative re-opens the whole allowance
 * on a machine whose clock is simply wrong.
 */
export function claimPromptDue(
  store: ClaimPromptStore,
  now: number,
  publicId: string,
): boolean {
  const record = store[publicId];
  if (record === undefined) return true;
  if (record.shows >= CLAIM_PROMPT_MAX_SHOWS) return false;
  const elapsed = now - record.lastShownAt;
  if (elapsed < 0) return false;
  return elapsed >= CLAIM_PROMPT_INTERVAL_MS;
}

/**
 * The store to write once the prompt has been shown to this account.
 *
 * Every other account's record is carried through untouched — that is the
 * whole point of the map — and the oldest are pruned only once the cap is
 * exceeded, never the account being recorded.
 */
export function claimPromptShown(
  store: ClaimPromptStore,
  now: number,
  publicId: string,
): ClaimPromptStore {
  const next: ClaimPromptStore = {
    ...store,
    [publicId]: { shows: (store[publicId]?.shows ?? 0) + 1, lastShownAt: now },
  };
  const ids = Object.keys(next);
  if (ids.length <= CLAIM_PROMPT_MAX_ACCOUNTS) return next;
  // The account just recorded is pinned OUT of the sort, not merely expected to
  // win it. Sorting everything by lastShownAt and keeping the top N looks
  // equivalent, but a store holding future timestamps — a clock corrected
  // backwards, a profile copied from a machine set ahead — sorts the current
  // account last and prunes the very record just written, so `shows` could
  // never accumulate and the prompt would repeat forever.
  const keep = ids
    .filter((id) => id !== publicId)
    .sort((a, b) => next[b].lastShownAt - next[a].lastShownAt)
    .slice(0, CLAIM_PROMPT_MAX_ACCOUNTS - 1);
  const pruned: ClaimPromptStore = { [publicId]: next[publicId] };
  for (const id of keep) pruned[id] = next[id];
  return pruned;
}

// ---------------------------------------------------------------------------
// Acting on the answer
// ---------------------------------------------------------------------------

/** Translation keys the interrupts above render through. */
export const BOOT_INTERRUPT_KEYS = {
  temporaryBody: "account_modal.username_temporary_prompt",
  temporaryHeading: "account_modal.username_title",
  temporaryConfirm: "account_modal.username_temporary_prompt_confirm",
  claimBody: "account_modal.username_claim_prompt",
  claimHeading: "account_modal.username_claim_heading",
  claimConfirm: "account_modal.username_claim_prompt_confirm",
  grantWelcomeBody: "steam_grant.welcome_body",
  grantWelcomeHeading: "steam_grant.welcome_heading",
  grantStackedBody: "steam_grant.stacked_body",
  grantStackedBodyNoAmount: "steam_grant.stacked_body_no_amount",
  grantStackedRenews: "steam_grant.stacked_renews",
  giftEndingHeading: "steam_grant.ending_heading",
  giftEndingSteamPaid: "steam_grant.ending_steam_paid",
  giftEndingSteamUnpaid: "steam_grant.ending_steam_unpaid",
  giftEndingOtherPaid: "steam_grant.ending_other_paid",
  giftEndingOtherUnpaid: "steam_grant.ending_other_unpaid",
  renewalPushedHeading: "renewal_pushed.heading",
  renewalPushedBase: "renewal_pushed.body_base",
  renewalPushedDlc: "renewal_pushed.body_dlc",
  renewalPushedGift: "renewal_pushed.body_gift",
  renewalPushedNextPayment: "renewal_pushed.next_payment",
  renewalPushedRunsUntil: "renewal_pushed.runs_until",
  grantEndedBody: "steam_grant.ended_body",
  grantEndedHeading: "steam_grant.ended_heading",
  reportThanksBody: "report_thanks.body",
  reportThanksHeading: "report_thanks.heading",
} as const;

/** Where the username form lives. */
export const USERNAME_FORM_HASH = "modal=change-username";

/**
 * Has the claim prompt got anything to say yet?
 *
 * translateText echoes the key back until <lang-selector> has fetched its
 * files, and auth can resolve first. Showing a player the literal string
 * "account_modal.username_claim_prompt" would be bad enough; doing it AND
 * spending one of three chances to explain the perk would leave a non-English
 * player with two, then none, having never seen a sentence.
 *
 * A precondition on the interrupt, not a bail inside it. Answering "not yet"
 * from inside runBootInterrupt would silently cost the boot: the claim prompt
 * has already won the ranking by then, so nothing else gets a turn and an
 * entitled player holding unclaimed rewards would see neither — where main
 * would simply have opened the rewards popup. Asked here, the claim prompt is
 * never chosen and rewards takes the boot by the ordinary ordering.
 *
 * Only ever false off English, which is a static import.
 */
export function claimPromptStringsReady(
  translate: (key: string) => string,
): boolean {
  return (
    translate(BOOT_INTERRUPT_KEYS.claimBody) !==
      BOOT_INTERRUPT_KEYS.claimBody &&
    translate(BOOT_INTERRUPT_KEYS.claimHeading) !==
      BOOT_INTERRUPT_KEYS.claimHeading &&
    translate(BOOT_INTERRUPT_KEYS.claimConfirm) !==
      BOOT_INTERRUPT_KEYS.claimConfirm
  );
}

/**
 * The same precondition for the two Steam grant notices. Each is one-shot and
 * records itself shown before opening, so a key echoed back would spend the
 * only explanation a buyer ever gets on a string nobody can read.
 */
export function steamGrantStringsReady(
  translate: (key: string, params: Record<string, string>) => string,
): boolean {
  // The bodies take these params; formatting them without those fails
  // and logs an ICU error on every boot. Only key !== result matters here.
  const params = { tier: "", date: "", paidTier: "", amount: "" };
  return (
    [
      BOOT_INTERRUPT_KEYS.grantWelcomeBody,
      BOOT_INTERRUPT_KEYS.grantWelcomeHeading,
      BOOT_INTERRUPT_KEYS.grantEndedBody,
      BOOT_INTERRUPT_KEYS.grantEndedHeading,
      BOOT_INTERRUPT_KEYS.grantStackedBody,
      BOOT_INTERRUPT_KEYS.grantStackedBodyNoAmount,
      BOOT_INTERRUPT_KEYS.grantStackedRenews,
    ] as string[]
  ).every((key) => translate(key, params) !== key);
}

// /users/@me is re-read several times per launch (session recovery, a portal
// sign-in) and the seen POST is fire and forget, so a re-read can still carry
// the message the player just closed. One thank-you per launch, as with the
// Steam notices (SteamNotices.ts); a launch that never showed it still owes
// it, because nothing was marked seen. Kept per account, since a portal
// sign-in can switch accounts without a reload.
const reportThanksShownThisLaunch = new Set<string>();

/** Is the report thank-you owed to this account on this boot? */
export function reportThanksDueThisLaunch(
  pendingMessages: string[],
  publicId: string,
): boolean {
  return (
    !reportThanksShownThisLaunch.has(publicId) &&
    pendingMessages.includes("report_thanks")
  );
}

export function resetReportThanksForTest(): void {
  reportThanksShownThisLaunch.clear();
}

// The promotions prompt asks a question nothing rides on, so it waits for a
// launch with nothing else to say. Without this, a launch whose first boot went
// to another interrupt would offer it on the next /users/@me re-read (session
// recovery, a portal sign-in): two dialogs in one launch, which the
// one-per-boot rule exists to prevent. Per launch, not per account: the
// setting it asks about is per device.
let otherInterruptShownThisLaunch = false;

/** promotionsPromptDue(...), held back once another interrupt had this launch. */
export function promotionsPromptDueThisLaunch(due: boolean): boolean {
  return due && !otherInterruptShownThisLaunch;
}

export function resetPromotionsPromptForTest(): void {
  otherInterruptShownThisLaunch = false;
}

/**
 * The same precondition for the report thank-you: it is marked seen on the
 * server once shown, so a key echoed back would spend it unread.
 */
export function reportThanksStringsReady(
  translate: (key: string) => string,
): boolean {
  return [
    BOOT_INTERRUPT_KEYS.reportThanksBody,
    BOOT_INTERRUPT_KEYS.reportThanksHeading,
  ].every((key) => translate(key) !== key);
}

/** The same precondition for the ending-soon notice. */
export function giftEndingStringsReady(
  translate: (key: string, params: Record<string, string>) => string,
): boolean {
  const params = { tier: "", date: "", paidTier: "" };
  return (
    [
      BOOT_INTERRUPT_KEYS.giftEndingHeading,
      BOOT_INTERRUPT_KEYS.giftEndingSteamPaid,
      BOOT_INTERRUPT_KEYS.giftEndingSteamUnpaid,
      BOOT_INTERRUPT_KEYS.giftEndingOtherPaid,
      BOOT_INTERRUPT_KEYS.giftEndingOtherUnpaid,
    ] as string[]
  ).every((key) => translate(key, params) !== key);
}

export interface RenewalPushed {
  tier: string;
  by: RenewalPushedBy;
  nextPayment: Date;
  /** False once it is set to cancel: the date is then its end, not a payment. */
  renews: boolean;
}

export function renewalPushedOf(
  userMe: UserMeResponse | false | null,
): RenewalPushed | null {
  if (userMe === null || userMe === false) return null;
  const paid = paidSubscriptionOf(userMe.player);
  const by = renewalPushedBy(paid);
  if (paid === null || by === null || !paid.currentPeriodEnd) return null;
  return {
    tier: paid.tier,
    by,
    nextPayment: paid.currentPeriodEnd,
    renews: !paid.cancelAtPeriodEnd,
  };
}

// One showing per launch, for the reason reportThanksShownThisLaunch gives.
const renewalPushedShownThisLaunch = new Set<string>();

/**
 * Is the renewal notice owed on this boot? Needs the pushed row as well as the
 * message: without a date there is nothing true to say, so it waits.
 */
export function renewalPushedDueThisLaunch(
  userMe: UserMeResponse | false | null,
): boolean {
  if (userMe === null || userMe === false) return false;
  return (
    !renewalPushedShownThisLaunch.has(userMe.player.publicId) &&
    (userMe.pendingMessages ?? []).includes("renewal_pushed") &&
    renewalPushedOf(userMe) !== null
  );
}

export function resetRenewalPushedForTest(): void {
  renewalPushedShownThisLaunch.clear();
}

export function renewalPushedStringsReady(
  translate: (key: string, params: Record<string, string>) => string,
): boolean {
  const params = { tier: "", date: "" };
  return (
    [
      BOOT_INTERRUPT_KEYS.renewalPushedHeading,
      BOOT_INTERRUPT_KEYS.renewalPushedBase,
      BOOT_INTERRUPT_KEYS.renewalPushedDlc,
      BOOT_INTERRUPT_KEYS.renewalPushedGift,
      BOOT_INTERRUPT_KEYS.renewalPushedNextPayment,
      BOOT_INTERRUPT_KEYS.renewalPushedRunsUntil,
    ] as string[]
  ).every((key) => translate(key, params) !== key);
}

/**
 * Everything acting on an interrupt has to reach outside itself for. Passed in
 * rather than imported so the wiring below is exercised by tests instead of
 * being trusted — the ordering was already pure, but which dialog opens, what
 * gets written and where the player lands were not, and a wrong answer there
 * is just as silent.
 */
export interface BootInterruptPorts {
  /** translateText. Echoes the key back until the language files land. */
  translate(key: string, params?: Record<string, string | number>): string;
  /** Opens a confirm dialog; resolves true when the player accepts. */
  confirm(
    body: string,
    heading: string,
    confirmText: string,
    cancelText?: string,
  ): Promise<boolean>;
  /** Opens a close-only dialog; resolves when dismissed. */
  alert(body: string, heading: string): Promise<void>;
  /** The display name of a subscription tier id (translateCosmetic). */
  tierName(tier: string): string;
  /** Opens the Steam skin popup; resolves with what the player chose. */
  openSteamSkinDrop(resolved: ResolvedCosmetic): Promise<SteamSkinDropAnswer>;
  /** Equips a cosmetic the player owns. */
  equipCosmetic(resolved: ResolvedCosmetic): void;
  /** A tier's daily plutonium from the loaded catalog, or null if unknown. */
  dailyPlutonium?(tier: string): number | null;
  /** Sets window.location.hash. */
  navigate(hash: string): void;
  /** Opens the unclaimed-rewards popup. */
  openRewards(): void;
  /** Persists the whole claim-prompt map. */
  storeClaimPrompt(store: ClaimPromptStore): void;
  /**
   * Applies `update` to the Steam grant notice map as currently stored. Read at
   * write time, not from the context: the write lands after the dialog, and
   * onUserMe and the lapse notice can rewrite the map while it is open.
   */
  updateSteamGrant(update: (store: SteamGrantStore) => SteamGrantStore): void;
  /** POST /users/@me/notices. Fire and forget. */
  markNoticeSeen(notice: string): void;
  /** POST /users/@me/messages/seen. Fire and forget. */
  markMessageSeen(kind: string): void;
  /** UserSettings.markPromotionsPromptSeen. */
  markPromotionsPromptSeen(): void;
  /** UserSettings.setHideSaleBanners: turns store promotions off. */
  setHidePromotions(hide: boolean): void;
  now(): number;
}

export interface BootInterruptContext {
  claimStore: ClaimPromptStore;
  grantStore: SteamGrantStore;
  publicId: string;
  steamNotice: SteamNotice | null;
  /** The drop to announce, resolved against the catalog, or null. */
  steamSkinDrop?: ResolvedSkinDrop | null;
  /** paidFactsOf(...): a paid subscription beside the grant, if any. */
  paid?: PaidFacts | null;
  /** renewalPushedOf(...). */
  renewalPushed?: RenewalPushed | null;
}

// The panel's own date format, so the dialog and the account panel agree on
// what day the month ends.
function formatGrantDate(iso: string | Date): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * Do whatever the chosen interrupt requires. One per boot; `null` does nothing.
 *
 * Every record is written only once the player has answered. An update
 * Reload, a crash or a quit can tear the page down under an open dialog, and a
 * record written on opening spends a showing nobody saw: one of three for the
 * claim prompt, the only one for the grant notices.
 *
 * `lapse-notice` is deliberately a no-op: <username-input> owns that alert and
 * has already shown it. It appears in the ordering so that naming it here is
 * what stops anything else opening on the same boot.
 */
export async function runBootInterrupt(
  interrupt: BootInterrupt | null,
  context: BootInterruptContext,
  ports: BootInterruptPorts,
): Promise<void> {
  // onUserMe re-runs within a launch (session recovery, a mid-session
  // sign-in), and with nothing recorded until the open dialog settles, a re-run
  // would pick the same interrupt again and stack a second copy over it. Held
  // only while a dialog is actually open: every case reaches its dialog
  // synchronously, so there is no gap between this check and the flag.
  if (dialogOpen) return;
  if (interrupt !== null && interrupt !== "promotions-prompt") {
    otherInterruptShownThisLaunch = true;
  }
  await runInterrupt(interrupt, context, {
    ...ports,
    confirm: (...args) => whileDialogOpen(() => ports.confirm(...args)),
    alert: (...args) => whileDialogOpen(() => ports.alert(...args)),
    openSteamSkinDrop: (...args) =>
      whileDialogOpen(() => ports.openSteamSkinDrop(...args)),
  });
}

let dialogOpen = false;

export function isBootDialogOpen(): boolean {
  return dialogOpen;
}

export async function whileBootDialogOpen<T>(
  open: () => Promise<T>,
): Promise<T> {
  return whileDialogOpen(open);
}

async function whileDialogOpen<T>(open: () => Promise<T>): Promise<T> {
  dialogOpen = true;
  try {
    return await open();
  } finally {
    dialogOpen = false;
  }
}

// Marks only the grant the dialog spoke about. recordSteamGrant replaces the
// record when the period or tier changes, and a grant that arrived while the
// dialog was open is still owed its own notice.
function forShownGrant(
  shown: SteamGrantRecord,
  publicId: string,
  mark: (store: SteamGrantStore, publicId: string) => SteamGrantStore,
): (store: SteamGrantStore) => SteamGrantStore {
  return (store) => {
    const current = store[publicId];
    return current?.periodEnd === shown.periodEnd && current.tier === shown.tier
      ? mark(store, publicId)
      : store;
  };
}

function stackedWelcomeBody(
  giftTierId: string,
  tier: string,
  date: string,
  paid: PaidFacts,
  ports: BootInterruptPorts,
): string {
  const paidTier = ports.tierName(paid.tier);
  const amount = ports.dailyPlutonium?.(giftTierId) ?? null;
  const first =
    amount !== null && amount > 0
      ? ports.translate(BOOT_INTERRUPT_KEYS.grantStackedBody, {
          tier,
          date,
          paidTier,
          amount,
        })
      : ports.translate(BOOT_INTERRUPT_KEYS.grantStackedBodyNoAmount, {
          tier,
          date,
          paidTier,
        });
  if (!paid.renews || paid.nextPayment === null) return first;
  return `${first} ${ports.translate(BOOT_INTERRUPT_KEYS.grantStackedRenews, {
    paidTier,
    date: formatGrantDate(paid.nextPayment),
  })}`;
}

async function runInterrupt(
  interrupt: BootInterrupt | null,
  context: BootInterruptContext,
  ports: BootInterruptPorts,
): Promise<void> {
  switch (interrupt) {
    case "username-temporary": {
      const accepted = await ports.confirm(
        ports.translate(BOOT_INTERRUPT_KEYS.temporaryBody),
        ports.translate(BOOT_INTERRUPT_KEYS.temporaryHeading),
        ports.translate(BOOT_INTERRUPT_KEYS.temporaryConfirm),
      );
      if (accepted) ports.navigate(USERNAME_FORM_HASH);
      return;
    }
    case "username-claim": {
      // Readiness of these strings is a precondition on the interrupt, checked
      // by claimPromptStringsReady before the ranking picks it — not a bail
      // here. Bailing here would consume the boot and leave an entitled player
      // with unclaimed rewards seeing neither.
      const body = ports.translate(BOOT_INTERRUPT_KEYS.claimBody);
      const heading = ports.translate(BOOT_INTERRUPT_KEYS.claimHeading);
      const confirmText = ports.translate(BOOT_INTERRUPT_KEYS.claimConfirm);
      const accepted = await ports.confirm(body, heading, confirmText);
      // Whichever way they answered: re-asking someone who said no is the
      // nagging the decay rule exists to prevent.
      ports.storeClaimPrompt(
        claimPromptShown(context.claimStore, ports.now(), context.publicId),
      );
      if (accepted) ports.navigate(USERNAME_FORM_HASH);
      return;
    }
    case "grant-welcome": {
      const record = context.grantStore[context.publicId];
      if (record === undefined) return;
      const tier = ports.tierName(record.tier);
      const date = formatGrantDate(record.periodEnd);
      // The plain welcome says nothing is billed, which is untrue for a payer.
      const paid = context.paid ?? null;
      await ports.alert(
        paid === null
          ? ports.translate(BOOT_INTERRUPT_KEYS.grantWelcomeBody, {
              tier,
              date,
            })
          : stackedWelcomeBody(record.tier, tier, date, paid, ports),
        ports.translate(BOOT_INTERRUPT_KEYS.grantWelcomeHeading),
      );
      // The payer was never offered the standalone Steam Plus welcome; once
      // their paid sub lapses it would explain this same month again.
      if (paid !== null && record.steam)
        ports.markNoticeSeen(STEAM_PLUS_WELCOME_NOTICE);
      ports.updateSteamGrant(
        forShownGrant(record, context.publicId, steamGrantWelcomed),
      );
      return;
    }
    case "grant-ended": {
      const record = context.grantStore[context.publicId];
      if (record === undefined) return;
      const tier = ports.tierName(record.tier);
      await ports.alert(
        ports.translate(BOOT_INTERRUPT_KEYS.grantEndedBody, { tier }),
        ports.translate(BOOT_INTERRUPT_KEYS.grantEndedHeading),
      );
      ports.updateSteamGrant(
        forShownGrant(record, context.publicId, steamGrantEndedShown),
      );
      return;
    }
    case "gift-ending": {
      const record = context.grantStore[context.publicId];
      if (record === undefined) return;
      // "Back on {paidTier}" only if the paid sub is still there afterwards.
      const giftEnd = Date.parse(record.periodEnd);
      const paid =
        context.paid &&
        (context.paid.renews ||
          (context.paid.nextPayment?.getTime() ?? 0) > giftEnd)
          ? context.paid
          : null;
      const params = {
        tier: ports.tierName(record.tier),
        date: formatGrantDate(record.periodEnd),
        paidTier: paid === null ? "" : ports.tierName(paid.tier),
      };
      // Every key passed as a literal so the en.json sync test can see them.
      const body = record.steam
        ? paid === null
          ? ports.translate("steam_grant.ending_steam_unpaid", params)
          : ports.translate("steam_grant.ending_steam_paid", params)
        : paid === null
          ? ports.translate("steam_grant.ending_other_unpaid", params)
          : ports.translate("steam_grant.ending_other_paid", params);
      await ports.alert(
        body,
        ports.translate(BOOT_INTERRUPT_KEYS.giftEndingHeading),
      );
      ports.updateSteamGrant(
        forShownGrant(record, context.publicId, steamGrantEndingShown),
      );
      return;
    }
    case "renewal-pushed": {
      const pushed = context.renewalPushed ?? null;
      if (pushed === null) return;
      renewalPushedShownThisLaunch.add(context.publicId);
      const params = {
        tier: ports.tierName(pushed.tier),
        date: formatGrantDate(pushed.nextPayment),
      };
      const reason =
        pushed.by === "dlc"
          ? ports.translate("renewal_pushed.body_dlc", params)
          : pushed.by === "base"
            ? ports.translate("renewal_pushed.body_base", params)
            : ports.translate("renewal_pushed.body_gift", params);
      const when = pushed.renews
        ? ports.translate("renewal_pushed.next_payment", params)
        : ports.translate("renewal_pushed.runs_until", params);
      await ports.alert(
        `${reason} ${when}`,
        ports.translate(BOOT_INTERRUPT_KEYS.renewalPushedHeading),
      );
      ports.markMessageSeen("renewal_pushed");
      return;
    }
    case "steam-notice": {
      const notice = context.steamNotice;
      if (notice === null) return;
      steamNoticeShown();
      const grant = context.grantStore[context.publicId];
      const copy = steamNoticeCopy(notice, ports.translate, formatGrantDate);
      await ports.alert(copy.paragraphs.join("\n\n"), copy.heading);
      ports.markNoticeSeen(notice.notice);
      // The conversion notice already says lobbies and the name come with
      // the game, so the licence intro would repeat it on the next launch.
      if (notice.kind === "steam-plus-conversion") {
        ports.markNoticeSeen(STEAM_LICENCE_INTRO_NOTICE);
      }
      if (
        notice.kind !== "steam-plus-conversion" &&
        notice.grantEnd !== null &&
        grant !== undefined
      ) {
        ports.updateSteamGrant(
          forShownGrant(grant, context.publicId, steamGrantWelcomed),
        );
      }
      return;
    }
    case "steam-skin-drop": {
      const drop = context.steamSkinDrop;
      if (!drop) return;
      steamSkinDropShown(context.publicId, drop.notice);
      const answer = await ports.openSteamSkinDrop(drop.resolved);
      if (answer === "abandoned") return;
      ports.markNoticeSeen(drop.notice);
      if (answer === "claim") ports.navigate("modal=inventory");
      else if (answer === "equip") ports.equipCosmetic(drop.resolved);
      return;
    }
    case "lapse-notice":
      return;
    case "promotions-prompt": {
      // Recorded once the player has answered, like the claim prompt: a quit,
      // crash or update reload under the open dialog must not spend its only
      // showing. Once per device whichever way they answer; declining (or
      // closing) keeps promotions as they are.
      const hide = await ports.confirm(
        ports.translate(PROMOTIONS_PROMPT_KEYS.body),
        ports.translate(PROMOTIONS_PROMPT_KEYS.heading),
        ports.translate(PROMOTIONS_PROMPT_KEYS.confirm),
        ports.translate(PROMOTIONS_PROMPT_KEYS.cancel),
      );
      ports.markPromotionsPromptSeen();
      if (hide) ports.setHidePromotions(true);
      return;
    }
    case "rewards":
      ports.openRewards();
      return;
    case "report-thanks":
      reportThanksShownThisLaunch.add(context.publicId);
      await ports.alert(
        ports.translate(BOOT_INTERRUPT_KEYS.reportThanksBody),
        ports.translate(BOOT_INTERRUPT_KEYS.reportThanksHeading),
      );
      ports.markMessageSeen("report_thanks");
      return;
    case null:
      return;
  }
}
