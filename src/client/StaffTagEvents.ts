import type { UserMeResponse } from "@openfront/shared/ApiSchemas";

// "Show staff tag" saves, as the API confirmed them. Settings announces each
// one; every screen that shows the choice (the other settings instance, the
// account card, your own leaderboard rows) applies it to the account named.
// Only the one setting travels: a whole profile replayed from a cache could
// roll back fields another screen already has newer.

export const STAFF_TAG_SAVED_EVENT = "staff-tag-saved";

export interface StaffTagSaved {
  publicId: string;
  showStaffTag: boolean;
}

let confirmations = 0;
// The last save announced since the last /users/@me broadcast, for screens
// that load after it (they read lastUserMeResponse(), which a failed
// re-read leaves on the old choice). A profile broadcast is newer and
// replaces it.
let lastSaved: StaffTagSaved | null = null;
// The newest save, kept through broadcasts: a profile read that was already
// out when it was confirmed is older than it, broadcast or not.
let newestSaved: StaffTagSaved | null = null;
if (typeof document !== "undefined") {
  document.addEventListener("userMeResponse", () => {
    lastSaved = null;
  });
}

/** Tell every screen the API stored `showStaffTag` for `publicId`. */
export function announceStaffTagSaved(saved: StaffTagSaved): void {
  confirmations++;
  lastSaved = saved;
  newestSaved = saved;
  document.dispatchEvent(
    new CustomEvent<StaffTagSaved>(STAFF_TAG_SAVED_EVENT, { detail: saved }),
  );
}

/**
 * Counts confirmed saves. A save that fails reads it before and after: a
 * different value means a newer save was confirmed meanwhile, which then
 * decides the switch.
 */
export function staffTagConfirmations(): number {
  return confirmations;
}

/**
 * `me`, a profile read that started when staffTagConfirmations() was
 * `before`, with the newest save applied if one was confirmed since. A read
 * that started after the last save is the server's word and is left as is
 * (the choice may have changed on another device since).
 */
export function withSaveSince(
  me: UserMeResponse | false,
  before: number,
): UserMeResponse | false {
  if (confirmations === before) return me;
  const saved = newestSaved;
  if (me === false || saved === null) return me;
  if (saved.publicId !== me.player?.publicId) return me;
  return {
    ...me,
    player: { ...me.player, showStaffTag: saved.showStaffTag },
  };
}

/**
 * `me` with a save announced since it was broadcast applied, for a screen
 * reading the last profile when it loads.
 */
export function withLatestStaffTag(
  me: UserMeResponse | false,
): UserMeResponse | false {
  const saved = lastSaved;
  // Nothing saved yet (or since the last broadcast): the profile as it is.
  if (me === false || saved === null) return me;
  if (saved.publicId !== me.player?.publicId) return me;
  return {
    ...me,
    player: { ...me.player, showStaffTag: saved.showStaffTag },
  };
}
