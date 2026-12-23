import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { isDesktopShell, isIosAppShell, isSteamShell } from "../DesktopShell";
import { gamePortal } from "../GamePortal";
import { promotionsHidden } from "../Promotions";
import type { UserSettings } from "../UserSettings";
import { ctaVariant, type CtaEnv, type CtaVariant } from "./MakeYourOwn";
import { scenarioEditorAvailable } from "./ScenarioEditorRoute";

/** This client's side of ctaVariant. */
export function ctaEnv(
  settings: Pick<UserSettings, "hideSaleBanners">,
): CtaEnv {
  return {
    onPortal: gamePortal.isOnGamePortal(),
    inMobileApp: isIosAppShell() || (isDesktopShell() && !isSteamShell()),
    inSteamApp: isSteamShell(),
    editorAvailable: scenarioEditorAvailable(),
    promotionsOff: promotionsHidden(settings),
  };
}

/** What the button is for this player here; "hidden" when it isn't shown. */
export function currentCtaVariant(
  userMe: UserMeResponse | false,
  settings: Pick<UserSettings, "hideSaleBanners">,
): CtaVariant {
  return ctaVariant(ctaEnv(settings), userMe);
}
