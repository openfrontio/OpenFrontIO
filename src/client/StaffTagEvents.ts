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

// Fired when a save is asked or settles, or a show's outcome becomes
// unknown or known (StaffTagSave), so screens can re-check
// staffTagMaybeShown.
export const STAFF_TAG_SAVES_CHANGED_EVENT = "staff-tag-saves-changed";

// Shows that failed without a definite answer: the server may be showing the
// tag. Each stays until a profile read started after the failure answers for
// that account (the recovery read after it, or a later one), a save for it is
// confirmed, or the session moves to another account or none. Keyed by
// publicId; the value is the read epoch when it failed.
let readEpoch = 0;
const unknownShows = new Map<string, number>();

function savesChanged(): void {
  if (typeof document !== "undefined") {
    document.dispatchEvent(new Event(STAFF_TAG_SAVES_CHANGED_EVENT));
  }
}

/** Take this when a profile read starts; pass it to staffTagProfileRead. */
export function staffTagReadEpoch(): number {
  return readEpoch;
}

/** Take this when a save fails; pass it to markStaffTagShowUnknown. */
export function staffTagFailureEpoch(): number {
  return ++readEpoch;
}

/**
 * A show for `publicId` that failed at `failedAt` (staffTagFailureEpoch) may
 * have been stored. Mark it as it fails, before any read after it starts.
 */
export function markStaffTagShowUnknown(
  publicId: string,
  failedAt: number,
): void {
  unknownShows.set(publicId, failedAt);
  savesChanged();
}

export function staffTagShowUnknown(publicId: string): boolean {
  return unknownShows.has(publicId);
}

/**
 * A profile read for `publicId` that started at `startedAt` (from
 * staffTagReadEpoch) answered: it says what is stored. One that started
 * before the show was marked unknown says nothing about it.
 */
export function staffTagProfileRead(publicId: string, startedAt: number): void {
  const marked = unknownShows.get(publicId);
  if (marked === undefined || startedAt < marked) return;
  unknownShows.delete(publicId);
  savesChanged();
}
// The last save announced since the last /users/@me broadcast, for screens
// that load after it (they read lastUserMeResponse(), which a failed
// re-read leaves on the old choice). A profile broadcast is newer and
// replaces it.
let lastSaved: StaffTagSaved | null = null;
// The newest save, kept through broadcasts: a profile read that was already
// out when it was confirmed is older than it, broadcast or not.
let newestSaved: StaffTagSaved | null = null;
if (typeof document !== "undefined") {
  document.addEventListener("userMeResponse", (event: Event) => {
    lastSaved = null;
    // Signed out, or another account: an unknown show for anyone else no
    // longer matters (a later sign-in reads its own profile).
    const me = (event as CustomEvent<UserMeResponse | false>).detail;
    const current = me ? me.player?.publicId : undefined;
    let changed = false;
    for (const id of [...unknownShows.keys()]) {
      if (id !== current) {
        unknownShows.delete(id);
        changed = true;
      }
    }
    if (changed) savesChanged();
  });
}

/** Tell every screen the API stored `showStaffTag` for `publicId`. */
export function announceStaffTagSaved(saved: StaffTagSaved): void {
  confirmations++;
  lastSaved = saved;
  newestSaved = saved;
  // The API's answer: what is stored now.
  if (unknownShows.delete(saved.publicId)) savesChanged();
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
