import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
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

export function resetOfferAttemptForTest(): void {
  attemptInFlight = false;
}

/**
 * Open the offer for this trigger if it is owed, the player can buy the pack,
 * and their test arm shows it. Resolves true when it opened. Never throws: the offer is a
 * decoration, and nothing around it may fail because of it.
 *
 * Everything slow (the catalogue, the pop-out's code) happens first. Then the
 * moment is checked once more, and the pop-out is shown and recorded in one
 * synchronous step, so it can't land after the player has moved on, and a
 * show is recorded only when the player saw it.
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
    if (!deps.stillWanted()) return false;
    if (arm === "control") {
      deps.expose();
      return false;
    }
    show(view, cosmetics, userMe, SOURCE[trigger]);
    recordOfferShown(trigger, deps.now());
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
    promotionsHidden: () => promotionsHidden(settings),
    inIframe: isInIframe,
    onGamePortal: () => gamePortal.isOnGamePortal(),
    stillWanted: () => true,
    // Loaded once per account and shared, so this usually has the answer.
    arm: async () => {
      await loadExperiments();
      return uiAssignment(STARTER_OFFER_TEST)?.variant ?? null;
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
