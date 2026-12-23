import { homeHref } from "../Utils";

/**
 * The menu with the editor open, for leaving a finished game. Built from the
 * menu's own address, not the game's: the game's path (/game/<id>) would load
 * the finished match again.
 */
export function homeHrefForEditor(): string {
  return `${homeHref()}#modal=scenario-editor`;
}

/**
 * Leaves a finished game for the menu with the editor open. Where the menu is
 * the page already (a singleplayer game runs at "/"), changing the hash alone
 * would leave the game running: the page reloads instead.
 */
export function leaveToEditor(): void {
  const target = new URL(homeHrefForEditor(), window.location.href);
  const here = window.location;
  if (
    target.origin === here.origin &&
    target.pathname === here.pathname &&
    target.search === here.search
  ) {
    history.replaceState(null, "", target.href);
    here.reload();
    return;
  }
  here.href = target.href;
}
