/**
 * What the scenario editor's modal (ScenarioEditorModal) and the editor
 * (ScenarioEditor) share: the modal creates a draft, then hands its first
 * document to the editor, which the URL opens on it.
 */

import type { MapFiles } from "@openfront/engine-api/game/MapFiles";
import { translateText } from "../Utils";
import type { ScenarioDocument } from "./ScenarioDocument";
import type { ScenarioApiError } from "./ScenariosApi";

/** A new scenario's width and height until the author picks others. */
export const DEFAULT_SIDE = 1000;

const API_ERRORS: Record<ScenarioApiError, string> = {
  unauthorized: "scenario_editor.error_unauthorized",
  entitlement: "scenario_editor.error_entitlement",
  limit: "scenario_editor.error_limit",
  conflict: "scenario_editor.error_conflict",
  rejected: "scenario_editor.error_rejected",
  name_not_allowed: "scenario_editor.error_name_not_allowed",
  description_not_allowed: "scenario_editor.error_description_not_allowed",
  nation_not_allowed: "scenario_editor.error_nation_not_allowed",
  map_name_not_allowed: "scenario_editor.error_map_name_not_allowed",
  unpublished: "scenario_editor.error_unpublished",
  published: "scenario_editor.error_published",
  not_found: "scenario_editor.draft_not_found",
  rate_limited: "scenario_editor.error_rate_limited",
  server_error: "scenario_editor.error_server_error",
  request_failed: "scenario_editor.error_request_failed",
};

/** The error's message, naming the nation the API refused if it said. */
export function apiErrorText(
  error: ScenarioApiError,
  refused: string | null = null,
): string {
  if (error === "nation_not_allowed" && refused !== null) {
    return translateText("scenario_editor.error_nation_named_not_allowed", {
      name: refused,
    });
  }
  return translateText(API_ERRORS[error]);
}

/** A draft just created on the API, with the document it starts from. */
export interface NewDraft {
  id: string;
  doc: ScenarioDocument;
  /** The stock map's files, for a draft made from one. */
  files?: MapFiles;
}

/** By id: a create that finished after the modal closed keeps its own. */
const handedOff = new Map<string, NewDraft>();

/** Keeps a new draft for the editor that opens it. */
export function handOffNewDraft(draft: NewDraft): void {
  handedOff.set(draft.id, draft);
}

/** The new draft handed off for this id, which stays for the editor. */
export function peekNewDraft(id: string): NewDraft | null {
  return handedOff.get(id) ?? null;
}

/**
 * The new draft handed off for this id, once: null when there is none (the
 * page reloaded), and the editor loads it instead.
 */
export function takeNewDraft(id: string): NewDraft | null {
  const draft = handedOff.get(id) ?? null;
  handedOff.delete(id);
  return draft;
}
