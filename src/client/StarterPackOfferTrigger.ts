import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import type { StarterOfferSource } from "./components/StarterPackOfferModal";
import { fetchCosmetics } from "./Cosmetics";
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

export interface OfferDeps {
  now: () => number;
  gamesPlayed: () => number;
  cosmetics: () => Promise<Cosmetics | null>;
  userMe: () => UserMeResponse | false;
  promotionsHidden: () => boolean;
  inIframe: () => boolean;
  onGamePortal: () => boolean;
  /** Puts the pop-out on the page. */
  open: (
    view: StarterPackView,
    cosmetics: Cosmetics,
    userMe: UserMeResponse | false,
    source: StarterOfferSource,
  ) => Promise<void>;
  /** Whether the moment has passed (the win screen closed, a page opened). */
  stillWanted: () => boolean;
}

const SOURCE: Record<OfferTrigger, StarterOfferSource> = {
  win: "starter_offer_win",
  home: "starter_offer_home",
};

/**
 * Open the offer for this trigger if it is owed and the player can buy the
 * pack. Resolves true when it opened. Never throws: the offer is a
 * decoration, and nothing around it may fail because of it.
 */
export async function maybeOfferStarterPack(
  trigger: OfferTrigger,
  opts: { isSingleplayerWin?: boolean },
  deps: OfferDeps = starterOfferDeps(),
): Promise<boolean> {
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
    // Outside the store there is no affiliate mode.
    const view = starterPackView(cosmetics, userMe, null);
    const ok = starterOfferEligible({
      view,
      promotionsHidden: deps.promotionsHidden(),
      inIframe: deps.inIframe(),
      onGamePortal: deps.onGamePortal(),
    });
    if (!ok || view === null) return false;
    // Recorded before it opens, so a second trigger racing this one stops.
    recordOfferShown(trigger, deps.now());
    await deps.open(view, cosmetics, userMe, SOURCE[trigger]);
    return true;
  } catch (error) {
    console.warn("Starter pack offer left out:", error);
    return false;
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
    open: openOffer,
  };
}

/** Loads the pop-out on first use, so the homepage doesn't carry it. */
export async function openOffer(
  view: StarterPackView,
  cosmetics: Cosmetics,
  userMe: UserMeResponse | false,
  source: StarterOfferSource,
  onBuy?: (hash: string) => void,
): Promise<void> {
  const [{ openStarterPackOffer }, { starterPackCardView }] = await Promise.all(
    [
      import("./components/StarterPackOfferModal"),
      import("./components/StarterPackCard"),
    ],
  );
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
}
