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

/** Tell every screen the API stored `showStaffTag` for `publicId`. */
export function announceStaffTagSaved(saved: StaffTagSaved): void {
  confirmations++;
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
