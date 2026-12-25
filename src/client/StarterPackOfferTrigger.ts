import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { currentPublicId, currentSessionSub, userAuth } from "./Auth";
import type { StarterOfferSource } from "./components/StarterPackOfferModal";
import { fetchCosmetics } from "./Cosmetics";
import { loadExperiments, recordExposure, uiAssignment } from "./Experiments";
import { gamePortal } from "./GamePortal";
import { promotionsHidden } from "./Promotions";
import { starterPackView, type StarterPackView } from "./StarterPack";
import {
  type OfferTrigger,
  readOfferMemory,
  recordOfferShown,
  starterOfferDue,
  starterOfferEligible,
} from "./StarterPackOffer";
import { storePlatform } from "./tracking/StoreTracking";
import { lastUserMeResponse } from "./UserMeBroadcast";
import type { UsernameInput } from "./UsernameInput";
import { UserSettings } from "./UserSettings";
import { getGamesPlayed, isInIframe } from "./Utils";

/**
 * The ui test the offer runs as (OPE-1099; infra docs/ui-experiments.md): half
 * of the players who reach the moment see it. With no test running nobody
 * does, and nor does anyone on Steam, which has no tests.
 */
export const STARTER_OFFER_TEST = "starter_pack_offer";

/** Puts the loaded pop-out on the page, synchronously. */
export type ShowOffer = (
  view: StarterPackView,
  cosmetics: Cosmetics,
  userMe: UserMeResponse | false,
  source: StarterOfferSource,
) => void;

export interface OfferDeps {
  now: () => number;
  gamesPlayed: () => number;
  cosmetics: () => Promise<Cosmetics | null>;
  userMe: () => UserMeResponse | false;
  /**
   * The public id the session's token belongs to, which the arm and the
   * exposure go by. It can move ahead of userMe: a token refresh picks up a
   * sign-in from another tab without a broadcast.
   */
  sessionPublicId: () => string | null;
  promotionsHidden: () => boolean;
  inIframe: () => boolean;
  onGamePortal: () => boolean;
  /** The player's arm in STARTER_OFFER_TEST, or null when not in it. */
  arm: () => Promise<string | null>;
  /** Counts the player in the test. Sent in every arm. */
  expose: () => void;
  /** Loads the pop-out's code and resolves to what shows it. */
  prepare: () => Promise<ShowOffer>;
  /** Whether the moment has passed (the win screen closed, a page opened). */
  stillWanted: () => boolean;
}

const SOURCE: Record<OfferTrigger, StarterOfferSource> = {
  win: "starter_offer_win",
  home: "starter_offer_home",
};

// One attempt at a time: a second trigger while one is loading gives up. It
// is not a show: an attempt that fails or is no longer wanted records nothing.
let attemptInFlight = false;

function publicId(userMe: UserMeResponse | false): string | null {
  return userMe === false ? null : (userMe.player.publicId ?? null);
}

/**
 * Counts a player who saw the offer on an earlier page but whose exposure may
 * not have reached the server. A show uses the offer up, so without this they
 * would rarely be counted, while a control player, who uses nothing up, is
 * counted at the next moment. Only for the player it showed to: the memory is
 * the device's. recordExposure sends nothing once the server has it.
 */
async function recountEarlierShow(deps: OfferDeps): Promise<void> {
  const { shownTo } = readOfferMemory();
  if (shownTo === null || shownTo !== deps.sessionPublicId()) return;
  // Loading the arm may refresh the token, so the session is read again.
  const arm = await deps.arm();
  if (arm === null || arm === "control") return;
  if (shownTo === deps.sessionPublicId()) deps.expose();
}

export function resetOfferAttemptForTest(): void {
  attemptInFlight = false;
}

/**
 * Open the offer for this trigger if it is owed, the player can buy the pack,
 * and their test arm shows it. Resolves true when it opened. Never throws: the
 * offer is a decoration, and nothing around it may fail because of it.
 *
 * Everything slow (the catalogue, the pop-out's code) happens first. Then the
 * moment and the player are checked once more (a sign-out ends the attempt in
 * either arm), and the pop-out is shown and recorded in one synchronous step,
 * so it can't land after the player has moved on, and a show is recorded only
 * when the player saw it.
 *
 * The control arm goes through the same steps, the load included, and is
 * counted at the moment the offer would have opened: otherwise the two arms
 * would count different players. It records no show on the device.
 */
export async function maybeOfferStarterPack(
  trigger: OfferTrigger,
  opts: { isSingleplayerWin?: boolean },
  deps: OfferDeps = starterOfferDeps(),
): Promise<boolean> {
  if (attemptInFlight) return false;
  attemptInFlight = true;
  try {
    await recountEarlierShow(deps);
    const due = starterOfferDue(trigger, {
      memory: readOfferMemory(),
      now: deps.now(),
      gamesPlayed: deps.gamesPlayed(),
      isSingleplayerWin: opts.isSingleplayerWin === true,
    });
    if (!due) return false;
    const cosmetics = await deps.cosmetics();
    if (cosmetics === null || !deps.stillWanted()) return false;
    const userMe = deps.userMe();
    // A pending warning or a ban has the screen to itself.
    if (
      userMe !== false &&
      ((userMe.pendingWarnings ?? []).length > 0 || Boolean(userMe.ban))
    ) {
      return false;
    }
    // Outside the store there is no affiliate mode.
    const view = starterPackView(cosmetics, userMe, null);
    const ok = starterOfferEligible({
      view,
      promotionsHidden: deps.promotionsHidden(),
      inIframe: deps.inIframe(),
      onGamePortal: deps.onGamePortal(),
    });
    if (!ok || view === null) return false;
    const arm = await deps.arm();
    if (arm === null) return false;
    const show = await deps.prepare();
    const sameArm = (await deps.arm()) === arm;
    const player = publicId(userMe);
    const samePlayer =
      publicId(deps.userMe()) === player && deps.sessionPublicId() === player;
    if (!sameArm || !samePlayer || !deps.stillWanted()) return false;
    if (arm === "control") {
      deps.expose();
      return false;
    }
    show(view, cosmetics, userMe, SOURCE[trigger]);
    recordOfferShown(trigger, deps.now(), player);
    deps.expose();
    return true;
  } catch (error) {
    console.warn("Starter pack offer left out:", error);
    return false;
  } finally {
    attemptInFlight = false;
  }
}

export function starterOfferDeps(): OfferDeps {
  const settings = new UserSettings();
  return {
    now: () => Date.now(),
    gamesPlayed: getGamesPlayed,
    cosmetics: fetchCosmetics,
    userMe: () => lastUserMeResponse()?.response ?? false,
    sessionPublicId: currentPublicId,
    promotionsHidden: () => promotionsHidden(settings),
    inIframe: isInIframe,
    onGamePortal: () => gamePortal.isOnGamePortal(),
    stillWanted: () => true,
    // Loaded once per account and shared, so this usually has the answer. The
    // token is refreshed first: loadExperiments takes an expired one for a
    // sign-out, and would drop every group the player is in. With no token, or
    // one that can't be refreshed, the groups are left as they are and the
    // player is in no arm. Never refreshed on Steam, which has no tests: a
    // failed Steam sign-in there would sign the player out.
    arm: async () => {
      const session =
        storePlatform() !== "steam" &&
        currentSessionSub() !== null &&
        (await userAuth()) !== false;
      if (session) await loadExperiments();
      const assignment = uiAssignment(STARTER_OFFER_TEST);
      // Without a session only a QA override, which is never counted, applies.
      if (assignment === null || (!session && assignment.counted)) return null;
      return assignment.variant;
    },
    expose: () => void recordExposure(STARTER_OFFER_TEST, "ui"),
    prepare: () => prepareOffer(),
  };
}

/**
 * Loads the pop-out's code (on first use, so the homepage doesn't carry it)
 * and resolves to a function that shows it at once.
 */
export async function prepareOffer(
  onBuy?: (hash: string) => void,
): Promise<ShowOffer> {
  const [{ openStarterPackOffer }, { starterPackCardView }] = await Promise.all(
    [
      import("./components/StarterPackOfferModal"),
      import("./components/StarterPackCard"),
    ],
  );
  return (view, cosmetics, userMe, source) => {
    const typed = document.querySelector<UsernameInput>("username-input");
    const username =
      (userMe === false ? undefined : userMe.player.username) ??
      typed?.getUsername?.() ??
      "";
    const progress = userMe === false ? null : userMe.player.progress;
    const badge = progress
      ? {
          level: progress.level,
          prestige: progress.prestige,
          legend: progress.legend,
        }
      : null;
    openStarterPackOffer({
      view,
      cardView: starterPackCardView(view, cosmetics, username, badge),
      source,
      onBuy,
    });
  };
}
