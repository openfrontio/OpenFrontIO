/**
 * Picking a published scenario to play alone (docs/ScenarioEditor.md,
 * "Playing > Singleplayer"): who is offered it, downloading and checking a
 * scenario's latest version, and which of its nations a player may take.
 * Also a published map's, for the Solo modal's Custom maps ("Playing a map").
 */

import type { GameConfig } from "@openfront/engine-api/Schemas";
import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { DesktopWorkshopBridge } from "../DesktopShell";
import {
  loadMapBundle,
  loadScenarioBundle,
  type MapBundle,
  type ScenarioBundle,
  ScenarioBundleError,
  type ScenarioBundleHeader,
  type ScenarioBundleProblem,
} from "./ScenarioBundle";
import { canUseScenarioEditor } from "./ScenarioEditorRoute";
import {
  downloadScenarioBundle,
  getPublishedScenario,
  listMyScenarios,
  MAX_BUNDLE_DOWNLOAD_BYTES,
  type ScenarioApiError,
  type ScenarioDetail,
} from "./ScenariosApi";

/**
 * Whether the Solo modal offers scenarios at all: only to accounts with the
 * scenario editor entitlement, which playing a scenario solo needs. The
 * shared list is other players' uploads too, and until there is a way to
 * report one and take it down (OPE-884) they must not be shown to everyone.
 */
export function scenarioPickerAllowed(userMe: UserMeResponse | false): boolean {
  return canUseScenarioEditor(userMe);
}

export type ScenarioPlayError =
  | ScenarioApiError
  | ScenarioBundleProblem
  // The bundle loaded, but none of its nations is playable.
  | "no_playable";

const ERROR_KEYS: Record<ScenarioPlayError, string> = {
  unauthorized: "scenario_picker.error.unauthorized",
  // The read endpoints refuse with none of these.
  entitlement: "scenario_picker.error.request_failed",
  limit: "scenario_picker.error.request_failed",
  conflict: "scenario_picker.error.request_failed",
  rejected: "scenario_picker.error.request_failed",
  name_not_allowed: "scenario_picker.error.request_failed",
  description_not_allowed: "scenario_picker.error.request_failed",
  nation_not_allowed: "scenario_picker.error.request_failed",
  map_name_not_allowed: "scenario_picker.error.request_failed",
  unpublished: "scenario_picker.error.request_failed",
  not_found: "scenario_picker.error.not_found",
  request_failed: "scenario_picker.error.request_failed",
  too_large: "scenario_picker.error.too_large",
  format: "scenario_picker.error.incompatible",
  hash: "scenario_picker.error.hash",
  malformed: "scenario_picker.error.malformed",
  no_playable: "scenario_picker.error.no_playable",
};

/** The translation key for why a scenario can't be listed or played. */
export function scenarioPlayErrorKey(error: ScenarioPlayError): string {
  return ERROR_KEYS[error];
}

export type PlayableNation = ScenarioBundleHeader["nations"][number];

/**
 * The nations a player may take, in the scenario's order. The header's list
 * is for showing; the engine checks the pick against the snapshot's own
 * nations when it restores it.
 */
export function playableNations(
  header: ScenarioBundleHeader,
): PlayableNation[] {
  return header.nations.filter((n) => n.playable);
}

export interface DownloadedScenario {
  id: string;
  version: number;
  bundle: ScenarioBundle;
  nations: PlayableNation[];
}

function latestVersion(
  detail: ScenarioDetail,
): ScenarioDetail["versions"][number] {
  return detail.versions.reduce((a, b) => (b.version > a.version ? b : a));
}

/**
 * The scenarios the player subscribes to on the Steam Workshop, as our API
 * has them: its name and latest version (for the thumbnail), never the
 * Workshop item's. One the API no longer has (deleted, taken down) is left
 * out. A lookup that failed is left out too, unless nothing resolved: then
 * the list is "request_failed", so the player gets a Retry rather than being
 * told they subscribe to nothing.
 */
export async function subscribedWorkshopScenarios(
  workshop: DesktopWorkshopBridge,
): Promise<
  | { id: string; name: string; description: string; version: number }[]
  | "request_failed"
> {
  let subscribed: { scenarioId: string }[];
  try {
    subscribed = await workshop.subscribedScenarios();
  } catch (err) {
    console.warn("subscribedWorkshopScenarios: the shell failed", err);
    return "request_failed";
  }
  const ids = new Set(subscribed.map((s) => s.scenarioId));
  const details = await Promise.all(
    [...ids].map((id) => getPublishedScenario(id)),
  );
  const found = details.flatMap((d) =>
    typeof d === "string"
      ? []
      : [
          {
            id: d.id,
            name: d.name,
            description: d.description,
            version: latestVersion(d).version,
          },
        ],
  );
  const failed = details.some(
    (d) => typeof d === "string" && d !== "not_found",
  );
  return found.length === 0 && failed ? "request_failed" : found;
}

/**
 * Downloads the scenario's latest version and checks it: the bundle must be
 * the one the listing names (its hash), one this build reads, and have a
 * nation to play.
 */
export async function downloadPlayableScenario(
  id: string,
): Promise<DownloadedScenario | ScenarioPlayError> {
  const detail = await getPublishedScenario(id);
  if (typeof detail === "string") return detail;
  const latest = latestVersion(detail);
  if (latest.sizeBytes > MAX_BUNDLE_DOWNLOAD_BYTES) return "too_large";
  const gzipped = await downloadScenarioBundle(id, latest.version);
  if (typeof gzipped === "string") return gzipped;
  let bundle: ScenarioBundle;
  try {
    bundle = await loadScenarioBundle(gzipped, latest.hash);
  } catch (e) {
    console.warn(`scenario ${id} v${latest.version} doesn't load`, e);
    return e instanceof ScenarioBundleError ? e.problem : "malformed";
  }
  const nations = playableNations(bundle.header);
  if (nations.length === 0) return "no_playable";
  return { id, version: latest.version, bundle, nations };
}

/** A published map as the Custom map list shows it. */
export interface CustomMapEntry {
  id: string;
  name: string;
  description: string;
  version: number;
}

/**
 * The player's own published maps: their published scenarios whose latest
 * version plays as a map. The list of one's own doesn't say what a version
 * plays as, so each is looked up; a failed lookup is left out, as in
 * subscribedWorkshopScenarios.
 */
export async function myPublishedMaps(): Promise<
  CustomMapEntry[] | ScenarioApiError
> {
  const mine = await listMyScenarios();
  if (typeof mine === "string") return mine;
  const details = await Promise.all(
    mine
      .filter((s) => s.latestVersion !== null)
      .map((s) => getPublishedScenario(s.id)),
  );
  const found = details.flatMap((d) => {
    if (typeof d === "string") return [];
    const latest = latestVersion(d);
    return latest.kinds?.includes("map") === true
      ? [
          {
            id: d.id,
            name: d.name,
            description: d.description,
            version: latest.version,
          },
        ]
      : [];
  });
  const failed = details.some(
    (d) => typeof d === "string" && d !== "not_found",
  );
  return found.length === 0 && failed ? "request_failed" : found;
}

/** A published map, downloaded and checked, and the version it is. */
export interface DownloadedMap {
  customMap: NonNullable<GameConfig["customMap"]>;
  bundle: MapBundle;
}

/**
 * Downloads the map's latest version and checks it: the bundle must be the
 * one the listing names (its hash), one this build reads, and play as a map.
 */
export async function downloadPlayableMap(
  id: string,
): Promise<DownloadedMap | ScenarioPlayError> {
  const detail = await getPublishedScenario(id);
  if (typeof detail === "string") return detail;
  const latest = latestVersion(detail);
  if (latest.sizeBytes > MAX_BUNDLE_DOWNLOAD_BYTES) return "too_large";
  const gzipped = await downloadScenarioBundle(id, latest.version);
  if (typeof gzipped === "string") return gzipped;
  let bundle: MapBundle;
  try {
    bundle = await loadMapBundle(gzipped, latest.hash);
  } catch (e) {
    console.warn(`map ${id} v${latest.version} doesn't load`, e);
    return e instanceof ScenarioBundleError ? e.problem : "malformed";
  }
  return {
    customMap: { id, version: latest.version, hash: latest.hash },
    bundle,
  };
}
