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
  published: "scenario_picker.error.request_failed",
  not_found: "scenario_picker.error.not_found",
  rate_limited: "scenario_picker.error.rate_limited",
  server_error: "scenario_picker.error.server_error",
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

export function latestVersion(
  detail: ScenarioDetail,
): ScenarioDetail["versions"][number] {
  return detail.versions.reduce((a, b) => (b.version > a.version ? b : a));
}

/**
 * What a version plays as: a map when that is all it is, else a scenario
 * (a bundle that is both plays as a scenario; one from before kinds, as a
 * scenario).
 */
export function versionKind(
  version: ScenarioDetail["versions"][number],
): "scenario" | "map" {
  const kinds = version.kinds ?? [];
  return kinds.includes("map") && !kinds.includes("scenario")
    ? "map"
    : "scenario";
}

export interface WorkshopItem {
  id: string;
  name: string;
  description: string;
  version: number;
}

type WorkshopList = WorkshopItem[] | "request_failed";

/**
 * The scenarios and the maps (by what their latest version plays as) the
 * player subscribes to on the Steam Workshop, as our API has them: its name
 * and latest version (for the thumbnail), never the Workshop item's. One the
 * API no longer has (deleted, taken down) is left out. A lookup that failed
 * is left out too, unless nothing of that kind resolved: then its list is
 * "request_failed", so the player gets a Retry rather than being told they
 * subscribe to nothing. Asks the shell once, and looks each one up once.
 */
export async function subscribedWorkshopItemsByKind(
  workshop: DesktopWorkshopBridge,
): Promise<Record<"scenario" | "map", WorkshopList>> {
  let subscribed: { scenarioId: string }[];
  try {
    subscribed = await workshop.subscribedScenarios();
  } catch (err) {
    console.warn("subscribedWorkshopItems: the shell failed", err);
    return { scenario: "request_failed", map: "request_failed" };
  }
  const ids = new Set(subscribed.map((s) => s.scenarioId));
  const details = await Promise.all(
    [...ids].map((id) => getPublishedScenario(id)),
  );
  const failed = details.some(
    (d) => typeof d === "string" && d !== "not_found",
  );
  const ofKind = (kind: "scenario" | "map"): WorkshopList => {
    const found = details.flatMap((d) => {
      if (typeof d === "string") return [];
      const latest = latestVersion(d);
      if (versionKind(latest) !== kind) return [];
      return [
        {
          id: d.id,
          name: d.name,
          description: d.description,
          version: latest.version,
        },
      ];
    });
    return found.length === 0 && failed ? "request_failed" : found;
  };
  return { scenario: ofKind("scenario"), map: ofKind("map") };
}

/** subscribedWorkshopItemsByKind's list of `kind`. */
export async function subscribedWorkshopItems(
  workshop: DesktopWorkshopBridge,
  kind: "scenario" | "map",
): Promise<WorkshopList> {
  return (await subscribedWorkshopItemsByKind(workshop))[kind];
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
