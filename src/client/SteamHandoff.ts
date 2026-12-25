import { clientPlatform } from "./ClientPlatform";
import { on } from "./Lifecycle";
import { Platform } from "./Platform";
import { followParam } from "./replay/ReplayFollow";
import type { UserSettings } from "./UserSettings";

const STEAM_APP_ID = 3560670;

export type SteamHandoffMode = "none" | "ask" | "steam";

// The desktop shell reads `+join_game <gameID>` from its launch arguments
// (openfront-desktop, inviteIds.ts). The flag name is a contract with builds
// already installed on players' machines.
export function steamJoinUrl(gameId: string): string {
  return `steam://run/${STEAM_APP_ID}//+join_game%20${gameId}/`;
}

export function steamLaunchUrl(): string {
  return `steam://run/${STEAM_APP_ID}`;
}

// A custom-scheme navigation leaves this page in place, which is what lets
// the caller keep a browser fallback on screen behind it. It still cancels the
// document's in-flight requests like any other navigation, so it has to wait
// for load or the fallback is left with half its assets. Returns a cancel for
// a launch still waiting, since the player can pick the browser first.
function launchSteamUrl(url: string): () => void {
  const go = () => {
    window.location.href = url;
  };
  if (document.readyState === "complete") {
    go();
    return () => {};
  }
  return on(window, "load", go, { once: true });
}

export function launchSteam(): () => void {
  return launchSteamUrl(steamLaunchUrl());
}

export function launchSteamJoin(gameId: string): () => void {
  return launchSteamUrl(steamJoinUrl(gameId));
}

export function canHandOffToSteam(): boolean {
  return clientPlatform() === "web" && !Platform.isIOS && !Platform.isAndroid;
}

// Decided from local state only: this runs ahead of every network call on a
// lobby link, so a player bound for Steam never takes a slot in the browser.
export function steamHandoffMode(
  settings: Pick<UserSettings, "steamBuildSeen" | "steamLobbyLinks">,
  search: string,
): SteamHandoffMode {
  if (!canHandOffToSteam()) return "none";
  // ?host reattaches a creator to their own lobby and ?spectate is handed out
  // by casters; neither has a desktop equivalent.
  const params = new URLSearchParams(search);
  if (params.has("host") || params.has("spectate")) return "none";
  // A link naming a player to follow (a case's game link) stays in the
  // browser: the Steam launch carries only the game id, so it would be lost.
  if (followParam(search) !== null) return "none";

  const preference = settings.steamLobbyLinks();
  if (preference === "steam") return "steam";
  if (preference === "browser") return "none";
  return settings.steamBuildSeen() ? "ask" : "none";
}
