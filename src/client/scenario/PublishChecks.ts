/**
 * What stands in the way of publishing a document, and what its author may
 * have missed. The publish dialog lists these, and publishing goes ahead
 * only with none that block it.
 */

import type { BundleKind } from "./ScenarioBundle";
import { isOwnable, type ScenarioDocument } from "./ScenarioDocument";
import {
  isMapName,
  lacksPlayableNation,
  mapNationsMatch,
} from "./ScenarioExport";

export type PublishCheck =
  /** A scenario nobody could play. */
  | { type: "no_playable"; blocks: true }
  /** A map nobody could spawn on. */
  | { type: "map_no_land"; blocks: true }
  /** A map can't have the document's name. */
  | { type: "map_name"; blocks: true }
  /** Map nations with nowhere to start. */
  | { type: "no_spawn"; blocks: true; nations: string[] }
  /** Both a scenario and a map, whose nations differ. */
  | { type: "nations_differ"; blocks: true }
  /** Scenario nations that start with nothing. */
  | { type: "no_land"; blocks: false; nations: string[] }
  | { type: "no_description"; blocks: false };

/**
 * What to tell the author before publishing the document as `kinds`, what
 * blocks it first. `nations` are ids, in the document's order; `landless`
 * saves counting the land again.
 */
export function publishChecks(
  doc: ScenarioDocument,
  kinds: BundleKind[],
  landless: string[] = landlessNations(doc),
): PublishCheck[] {
  const checks: PublishCheck[] = [];
  if (lacksPlayableNation(doc, kinds)) {
    checks.push({ type: "no_playable", blocks: true });
  }
  if (kinds.includes("map")) {
    if (!isMapName(doc.meta.name)) {
      checks.push({ type: "map_name", blocks: true });
    }
    if (!doc.terrain.some(isOwnable)) {
      checks.push({ type: "map_no_land", blocks: true });
    }
    const unplaced = doc.mapNations.filter((n) => n.spawn === null);
    if (unplaced.length > 0) {
      checks.push({
        type: "no_spawn",
        blocks: true,
        nations: unplaced.map((n) => n.id),
      });
    }
    if (kinds.includes("scenario") && !mapNationsMatch(doc)) {
      checks.push({ type: "nations_differ", blocks: true });
    }
  }
  if (kinds.includes("scenario")) {
    if (landless.length > 0) {
      checks.push({ type: "no_land", blocks: false, nations: landless });
    }
  }
  if (doc.meta.description.trim() === "") {
    checks.push({ type: "no_description", blocks: false });
  }
  return checks;
}

/** The ids of the scenario's nations that own no land, in its order. */
export function landlessNations(
  doc: Pick<ScenarioDocument, "nations" | "owners">,
): string[] {
  const owns = new Uint8Array(doc.nations.length + 1);
  const { owners } = doc;
  for (let t = 0; t < owners.length; t++) owns[owners[t]] = 1;
  return doc.nations.filter((_, i) => owns[i + 1] === 0).map((n) => n.id);
}
