/**
 * Test play, and publishing a version to the API and the Steam Workshop.
 */

import { ClientEnv } from "../../ClientEnv";
import {
  type DesktopWorkshopBridge,
  desktopWorkshop,
} from "../../DesktopShell";
import { showInGameAlert } from "../../InGameModal";
import type { JoinLobbyEvent } from "../../Main";
import { fallbackPlayerName } from "../../PlayerName";
import type { UsernameInput } from "../../UsernameInput";
import { UserSettings } from "../../UserSettings";
import { returnFromGameTo, translateText } from "../../Utils";
import type { BundleKind } from "../ScenarioBundle";
import { isOwnable } from "../ScenarioDocument";
import type { ScenarioEditor } from "../ScenarioEditor";
import { scenarioEditorHash } from "../ScenarioEditorRoute";
import { apiErrorText } from "../ScenarioEditorStart";
import {
  exportScenario,
  isMapName,
  lacksPlayableNation,
  mapNationsMatch,
  renderScenarioThumbnail,
} from "../ScenarioExport";
import {
  listMyScenarios,
  publishScenarioVersion,
  refusedText,
  uploadVersionDocument,
} from "../ScenariosApi";
import {
  type ScenarioPlayer,
  mapGameStart,
  scenarioGameStart,
} from "../ScenarioStart";
import { publishToWorkshop } from "../WorkshopPublish";
import { endStroke } from "./EditorPointer";

/** Plays the document as a scenario, as `nationID`. */
export function playScenario(ed: ScenarioEditor, nationID: string): void {
  void testPlay(ed, ["scenario"], (bundle, _id, player) =>
    scenarioGameStart(bundle, nationID, player),
  );
}

/**
 * Plays the document as a map: a singleplayer game on its terrain with
 * its map nations, as the Solo modal starts one on a published map.
 */
export function playMap(ed: ScenarioEditor): void {
  const doc = ed.doc;
  if (doc === null || ed.status !== "ready" || ed.starting) return;
  if (!isMapName(doc.meta.name)) {
    void showInGameAlert(
      translateText("scenario_editor.play_map_name_invalid"),
    );
    return;
  }
  // A stroke or turn still open may take away the last land.
  endStroke(ed);
  ed.select.endTurn();
  if (!doc.terrain.some(isOwnable)) {
    void showInGameAlert(translateText("scenario_editor.play_map_no_land"));
    return;
  }
  void testPlay(ed, ["map"], mapGameStart);
}

/**
 * Plays the document as a singleplayer game, from a bundle of `kinds`
 * exported in memory, which `start` starts (docs/ScenarioEditor.md, "Test
 * play from the editor"). Leaving the game loads the page again on ed
 * draft, so the draft is saved first; the undo history doesn't survive it.
 */
export async function testPlay(
  ed: ScenarioEditor,
  kinds: BundleKind[],
  start: (
    bundle: Uint8Array,
    id: string,
    player: ScenarioPlayer,
  ) => Promise<JoinLobbyEvent>,
): Promise<void> {
  const editor = ed.editor;
  const worker = ed.session?.worker ?? null;
  const id = ed.draftId;
  const saver = ed.saver;
  if (editor === null || worker === null || id === null || saver === null) {
    return;
  }
  if (ed.status !== "ready" || ed.starting) return;
  endStroke(ed);
  ed.select.endTurn();
  ed.playMenu = false;
  ed.starting = true;
  try {
    const unsaved = await saver.flush();
    if (unsaved !== null) {
      void showInGameAlert(apiErrorText(unsaved));
      return;
    }
    const bundle = await exportScenario(
      editor.doc,
      (c) => worker.editorCommand(c),
      // Unpublished: the draft's id, and no version yet.
      {
        scenario: { id, version: 0 },
        gitCommit: ClientEnv.gitCommit(),
        kinds,
      },
    );
    const usernameInput = document.querySelector(
      "username-input",
    ) as UsernameInput | null;
    const name = usernameInput?.resolvedName() ?? fallbackPlayerName();
    const clanTag = new UserSettings().anonymizeToggle()
      ? null
      : (usernameInput?.getClanTag() ?? null);
    const detail = await start(bundle, id, {
      username: name.name,
      clanTag,
    });
    if (ed.abort.signal.aborted) return;
    returnFromGameTo(scenarioEditorHash(id));
    ed.dispatchEvent(
      new CustomEvent("join-lobby", {
        detail,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
  } catch (e) {
    console.error("scenario editor: test play failed:", e);
    void showInGameAlert(translateText("scenario_editor.play_failed"));
  } finally {
    ed.starting = false;
  }
}

/**
 * Saves the draft, then exports it and publishes it as the next version.
 * The API numbers versions from 1 and takes only the next one, which the
 * bundle's header names.
 */
export async function publish(ed: ScenarioEditor): Promise<void> {
  const editor = ed.editor;
  const worker = ed.session?.worker ?? null;
  const id = ed.draftId;
  const saver = ed.saver;
  if (editor === null || worker === null || id === null || saver === null) {
    return;
  }
  if (ed.status !== "ready" || ed.starting) return;
  // A stroke or turn still open may take a spawn's land: the checks see
  // the map as it publishes.
  endStroke(ed);
  ed.select.endTurn();
  const kinds: BundleKind[] = [
    ...(ed.publishScenario ? (["scenario"] as const) : []),
    ...(ed.publishMap ? (["map"] as const) : []),
  ];
  if (kinds.length === 0) return;
  if (ed.publishMap && !isMapName(editor.doc.meta.name)) {
    void showInGameAlert(translateText("scenario_editor.map_name_invalid"));
    return;
  }
  const unplaced = editor.doc.mapNations.find((n) => n.spawn === null);
  if (ed.publishMap && unplaced !== undefined) {
    void showInGameAlert(
      translateText("scenario_editor.map_nation_no_spawn", {
        name: unplaced.name,
      }),
    );
    return;
  }
  if (kinds.length > 1 && !mapNationsMatch(editor.doc)) {
    void showInGameAlert(translateText("scenario_editor.map_nations_mismatch"));
    return;
  }
  if (lacksPlayableNation(editor.doc, kinds)) {
    void showInGameAlert(translateText("scenario_editor.publish_no_playable"));
    return;
  }
  ed.publishDialog = false;
  ed.playMenu = false;
  ed.starting = true;
  ed.publishing = true;
  const workshop = ed.alsoWorkshop ? desktopWorkshop() : null;
  try {
    const unsaved = await saver.flush();
    if (unsaved !== null) {
      void showInGameAlert(apiErrorText(unsaved));
      return;
    }
    const mine = await listMyScenarios();
    if (typeof mine === "string") {
      void showInGameAlert(apiErrorText(mine));
      return;
    }
    const scenario = mine.find((s) => s.id === id);
    if (scenario === undefined) {
      void showInGameAlert(apiErrorText("not_found"));
      return;
    }
    const version = (scenario.latestVersion ?? 0) + 1;
    const { meta } = editor.doc;
    // Kept for the Workshop's preview.
    let thumbnail: Uint8Array = new Uint8Array();
    // The bundle's document, stored with it for remixing: edits made
    // while it exports go only into the live one.
    const exported = structuredClone(editor.doc);
    const bundle = await exportScenario(
      exported,
      (c) => worker.editorCommand(c),
      {
        scenario: { id, version },
        gitCommit: ClientEnv.gitCommit(),
        kinds,
        renderThumbnail: async (files) =>
          (thumbnail = await renderScenarioThumbnail(files)),
      },
    );
    const published = await publishScenarioVersion(id, bundle);
    if (ed.abort.signal.aborted) return;
    if (typeof published === "string") {
      void showInGameAlert(apiErrorText(published, refusedText()));
      return;
    }
    ed.publishedVersion = published.version;
    ed.keepName(exported.meta.name);
    ed.publishedToWorkshop = false;
    // The version is out either way; without its document it just can't
    // be remixed.
    const stored = await uploadVersionDocument(id, published.version, exported);
    if (typeof stored === "string") {
      console.warn("scenario editor: storing the document failed:", stored);
    }
    if (workshop !== null) {
      await publishWorkshop(ed, workshop, {
        id,
        name: meta.name,
        description: meta.description,
        version: published.version,
        thumbnail,
      });
    }
  } catch (e) {
    console.error("scenario editor: publishing failed:", e);
    void showInGameAlert(translateText("scenario_editor.publish_failed"));
  } finally {
    ed.starting = false;
    ed.publishing = false;
  }
}

/**
 * The Workshop step of publish(). The version is already published, so
 * a failure here is only reported.
 */
export async function publishWorkshop(
  ed: ScenarioEditor,
  workshop: DesktopWorkshopBridge,
  scenario: Parameters<typeof publishToWorkshop>[1],
): Promise<void> {
  try {
    const result = await publishToWorkshop(workshop, scenario);
    if (ed.abort.signal.aborted) return;
    if (!result.ok) throw new Error(result.error);
    ed.publishedToWorkshop = true;
    if (result.legalAgreementRequired) {
      // The item's page shows Steam's agreement banner.
      void workshop.open(result.itemId).catch(() => {});
      void showInGameAlert(translateText("scenario_editor.workshop_agreement"));
    }
  } catch (e) {
    console.error("scenario editor: Workshop publishing failed:", e);
    if (ed.abort.signal.aborted) return;
    void showInGameAlert(translateText("scenario_editor.workshop_failed"));
  }
}
