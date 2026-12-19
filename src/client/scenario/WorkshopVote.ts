import { desktopWorkshop, type DesktopWorkshopBridge } from "../DesktopShell";
import { getPublishedScenario, type ScenarioVote } from "./ScenariosApi";

/** Per scenario, the newest mirror started; an older one stops at its turn. */
const latest = new Map<string, number>();
let mirrors = 0;

/**
 * In the Steam app, sets the player's Workshop vote on the scenario's item to
 * the vote the API just stored (OPE-1037). Taking a vote back isn't mirrored:
 * Steam has no way to clear one. Nothing happens on the web, on a shell
 * without the vote bridge, or for a scenario with no Workshop item. Never
 * rejects; a failure only leaves the Workshop vote as it was. Of quick votes,
 * only the last is mirrored, so a slow lookup can't leave Steam an older one.
 */
export async function mirrorVoteToWorkshop(
  scenarioId: string,
  vote: ScenarioVote,
  workshop: DesktopWorkshopBridge | null = desktopWorkshop(),
): Promise<void> {
  // Taking a vote back stops an older vote still on its way, too.
  const seq = ++mirrors;
  latest.set(scenarioId, seq);
  if (vote === null || typeof workshop?.vote !== "function") return;
  try {
    // Looked up on each vote: the API links an item a few minutes after it
    // is published.
    const detail = await getPublishedScenario(scenarioId);
    if (typeof detail === "string" || !detail.workshopItemId) return;
    if (latest.get(scenarioId) !== seq) return;
    const itemId = detail.workshopItemId;
    if (!(await workshop.vote(itemId, vote === "up"))) {
      console.warn(`mirrorVoteToWorkshop: Steam refused the vote on ${itemId}`);
    }
  } catch (err) {
    console.warn("mirrorVoteToWorkshop: failed", err);
  }
}
