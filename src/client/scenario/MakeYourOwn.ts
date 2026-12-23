/**
 * Who sees the "Want to make your own?" button, and what it does for them.
 * Pure, so the rules are tested apart from the component (MakeYourOwnCta).
 */

import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { canUseScenarioEditor } from "./ScenarioEditorRoute";

export interface CtaEnv {
  /** A game portal (CrazyGames, Poki...): no outbound promotions. */
  onPortal: boolean;
  /** The iOS or Android app. */
  inMobileApp: boolean;
  /** The Steam app. */
  inSteamApp: boolean;
  /** This client can open the editor (the Steam app, or forced on the web). */
  editorAvailable: boolean;
  /** The Steam app's "Show store promotions" setting is off. */
  promotionsOff: boolean;
}

/**
 * - hidden: not shown.
 * - open_editor: where the editor runs, with access: opens it.
 * - web_access: on the web, with access: the editor only runs in the Steam
 *   app, so this just says so.
 * - deluxe_store: the player owns the game on Steam: Deluxe's store page.
 * - game_store: the player may not own it: Deluxe's store page all the
 *   same (the editor comes with it), which offers the game too.
 */
export type CtaVariant =
  | "hidden"
  | "open_editor"
  | "web_access"
  | "deluxe_store"
  | "game_store";

export function ctaVariant(
  env: CtaEnv,
  userMe: UserMeResponse | false,
): CtaVariant {
  if (env.onPortal || env.inMobileApp) return "hidden";
  const access = canUseScenarioEditor(userMe);
  if (access && env.editorAvailable) return "open_editor";
  if (env.inSteamApp) {
    if (access) return "web_access";
    // Pointing a player at a purchase is a promotion; opening the editor
    // for one who has it is not, so only this branch honours the setting.
    return env.promotionsOff ? "hidden" : "deluxe_store";
  }
  if (access) return "web_access";
  const ownsGame = userMe !== false && userMe.steamLicence === true;
  return ownsGame ? "deluxe_store" : "game_store";
}

/** The sentence under the title, around the author's name. */
export function ctaMadeKey(
  kind: "map" | "scenario",
  author: string | undefined,
): string {
  if (author === undefined) return "make_your_own.made_anon";
  return kind === "map"
    ? "make_your_own.made_map"
    : "make_your_own.made_scenario";
}

/**
 * Splits a translated sentence around the author's name, so the name can be
 * rendered as its own element: it is a player's text and never goes in as
 * HTML. `render` gets the sentence with `marker` standing for the name.
 */
export function splitAroundName(
  sentence: string,
  marker: string,
): [before: string, after: string] | null {
  const at = sentence.indexOf(marker);
  if (at === -1) return null;
  return [sentence.slice(0, at), sentence.slice(at + marker.length)];
}
