/**
 * The scenario editor's URL hash: `#scenario-editor=<draftID>` for a draft,
 * the API's id for it. `#scenario-editor`, its start screen before that was
 * a modal (`#modal=scenario-editor`), still opens the modal. Kept out of
 * ScenarioEditor so Main and the menu can use it without loading the editor.
 */

import { GAME_ID_REGEX } from "@openfront/engine-api/Schemas";
import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { isSteamShell } from "../DesktopShell";

/**
 * The admin-granted account flare that, like owning the Deluxe DLC on Steam,
 * confers the scenario editor entitlement (docs/ScenarioEditor.md,
 * "Entitlement"). Only read here, for an API that predates
 * `player.scenarioEditor`.
 */
const SCENARIO_EDITOR_FLARE = "scenario_editor";

/**
 * Whether the API reports the scenario editor entitlement. It checks again
 * on create and publish; the client uses this for the menu entry and the
 * Solo modal's scenario picker.
 */
export function canUseScenarioEditor(userMe: UserMeResponse | false): boolean {
  if (userMe === false) return false;
  const { scenarioEditor, flares } = userMe.player;
  return scenarioEditor ?? (flares ?? []).includes(SCENARIO_EDITOR_FLARE);
}

/**
 * Offers the editor outside the Steam app, for testing on the web:
 * `?scenario-editor=1` turns it on and `?scenario-editor=0` off, remembered
 * in localStorage under the same key.
 */
export const FORCE_SCENARIO_EDITOR_KEY = "scenario-editor";

/**
 * Whether this client offers the editor at all: only the Steam app does,
 * unless forced (FORCE_SCENARIO_EDITOR_KEY). On the web it stays hidden even
 * for an entitled account.
 */
export function scenarioEditorAvailable(): boolean {
  if (isSteamShell()) return true;
  const param = new URLSearchParams(window.location.search).get(
    FORCE_SCENARIO_EDITOR_KEY,
  );
  try {
    if (param === "1") localStorage.setItem(FORCE_SCENARIO_EDITOR_KEY, "1");
    else if (param === "0") localStorage.removeItem(FORCE_SCENARIO_EDITOR_KEY);
    return localStorage.getItem(FORCE_SCENARIO_EDITOR_KEY) === "1";
  } catch {
    // Storage blocked (a sandboxed portal frame): the param alone decides.
    return param === "1";
  }
}

/** Whether to offer the editor: in the Steam app, to an entitled account. */
export function canOpenScenarioEditor(userMe: UserMeResponse | false): boolean {
  return scenarioEditorAvailable() && canUseScenarioEditor(userMe);
}

/**
 * Set once the editor has been opened on this device. Until then the
 * account menu marks its trigger and the editor entry with a "!", so new
 * players find it.
 */
const SCENARIO_EDITOR_SEEN_KEY = "scenario-editor-seen";

/** Dispatched on document when the editor is opened for the first time. */
export const SCENARIO_EDITOR_SEEN = "scenario-editor-seen";

/** Opened in this page, but storage wouldn't keep it (storage full). */
let seenUnsaved = false;

export function scenarioEditorSeen(): boolean {
  if (seenUnsaved) return true;
  try {
    return localStorage.getItem(SCENARIO_EDITOR_SEEN_KEY) === "1";
  } catch {
    // Storage blocked: never nag about something we can't remember.
    return true;
  }
}

/** Whether a `storage` event is another tab marking the editor seen. */
export function isScenarioEditorSeenChange(event: StorageEvent): boolean {
  return event.key === SCENARIO_EDITOR_SEEN_KEY;
}

export function markScenarioEditorSeen(): void {
  if (scenarioEditorSeen()) return;
  try {
    localStorage.setItem(SCENARIO_EDITOR_SEEN_KEY, "1");
  } catch {
    // Not kept for next time, but cleared for now.
    seenUnsaved = true;
  }
  document.dispatchEvent(new Event(SCENARIO_EDITOR_SEEN));
}

const HASH = "#scenario-editor";

/** The draft to open (null for none), or null when the hash is not ours. */
export function parseScenarioEditorHash(
  hash: string,
): { draft: string | null } | null {
  if (hash === HASH) return { draft: null };
  if (!hash.startsWith(`${HASH}=`)) return null;
  const draft = hash.slice(HASH.length + 1);
  return GAME_ID_REGEX.test(draft) ? { draft } : null;
}

export function scenarioEditorHash(draft: string | null): string {
  return draft === null ? HASH : `${HASH}=${draft}`;
}
