import { homeHref } from "../Utils";

/**
 * The menu with the editor open, for leaving a finished game. Built from the
 * menu's own address, not the game's: the game's path (/game/<id>) would load
 * the finished match again.
 */
export function homeHrefForEditor(): string {
  return `${homeHref()}#modal=scenario-editor`;
}
