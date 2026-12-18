import { whenPageIdle } from "./WhenPageIdle";

/**
 * The modals the homepage opens only on request are their own chunks, so the
 * homepage loads without them. Their elements are in index.html from the
 * start and upgrade once their module arrives: showPage and the modal router
 * load it before opening one, and prefetchModals loads them all in the
 * background once the page has loaded, so a click rarely waits on one.
 *
 * Modals that open each other (the account, clan, profile and game-stats
 * views) import each other, so a handoff between them never waits.
 */
const modules: Record<string, () => Promise<unknown>> = {
  "account-modal": () => import("./AccountModal"),
  "account-settings-modal": () => import("./AccountSettingsModal"),
  "change-username-modal": () => import("./ChangeUsernameModal"),
  "clan-modal": () => import("./ClanModal"),
  "detailed-view-modal": () => import("./components/DetailedGameViewModal"),
  "game-stats-modal": () => import("./GameStatsModal"),
  "help-modal": () => import("./HelpModal"),
  "host-lobby-modal": () => import("./HostLobbyModal"),
  "inventory-modal": () => import("./InventoryModal"),
  "invite-lobby-modal": () => import("./components/InviteLobbyModal"),
  "jj-pack-modal": () => import("./JingleJamPackModal"),
  "join-lobby-modal": () => import("./JoinLobbyModal"),
  "leaderboard-modal": () => import("./LeaderboardModal"),
  "matchmaking-modal": () => import("./Matchmaking"),
  "news-modal": () => import("./NewsModal"),
  "player-profile-modal": () => import("./PlayerProfileModal"),
  "ranked-modal": () => import("./components/RankedModal"),
  "rewards-modal": () => import("./RewardsModal"),
  "scenario-browser-modal": () => import("./scenario/ScenarioBrowserModal"),
  "scenario-editor-modal": () => import("./scenario/ScenarioEditorModal"),
  "single-player-modal": () => import("./SinglePlayerModal"),
  "steam-handoff-modal": () => import("./SteamHandoffModal"),
  "steam-link-modal": () => import("./SteamLinkModal"),
  "steam-skin-drop-modal": () => import("./SteamSkinDropModal"),
  "store-modal": () => import("./Store"),
  "subscription-modal": () => import("./SubscriptionModal"),
  "token-login": () => import("./TokenLoginModal"),
  "troubleshooting-modal": () => import("./TroubleshootingModal"),
  "user-setting": () => import("./UserSettingModal"),
};

/** Loads the module that defines `tag`, if it's one loaded on demand. */
export async function loadModal(tag: string): Promise<void> {
  await modules[tag]?.();
}

/**
 * Calls `open` once `tag`'s module has loaded, for code that opens one of
 * these modals directly rather than through showPage or the modal router.
 */
export function whenModalLoaded(tag: string, open: () => void): void {
  loadModal(tag).then(open, (err) =>
    console.error(`${tag} failed to load:`, err),
  );
}

export function prefetchModals(): void {
  // A failed prefetch is left to the open that needs the chunk.
  whenPageIdle(() => {
    for (const load of Object.values(modules)) void load().catch(() => {});
  });
}
