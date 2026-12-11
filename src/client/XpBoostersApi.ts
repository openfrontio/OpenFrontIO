import {
  type ActivateXpBoosterResponse,
  ActivateXpBoosterResponseSchema,
  type XpBooster,
} from "@openfront/shared/ApiSchemas";
import { getApiBase } from "./ApiBase";
import { getAuthHeader } from "./Auth";
import { requestSignal } from "./ProgressionApi";

// XP boosters (API: lib/progression/XpBoosters.ts). The list arrives on
// /users/@me as `player.xpBoosters`; this is the one write.

export type ActivateXpBoosterResult =
  | { status: "ok"; data: ActivateXpBoosterResponse }
  // Already activated (a double click, another device): refresh and re-render.
  | { status: "conflict" }
  // Not this account's, gone, or boosters are off.
  | { status: "not_found" }
  | { status: "signed_out" }
  | { status: "error" };

// POST /users/@me/boosters/:boosterId/activate. Active at once, or queued
// behind the booster already running. It can't be undone.
export async function activateXpBooster(
  boosterId: string,
): Promise<ActivateXpBoosterResult> {
  try {
    const authorization = await getAuthHeader();
    if (authorization === "") return { status: "signed_out" };
    const res = await fetch(
      `${getApiBase()}/users/@me/boosters/${encodeURIComponent(boosterId)}/activate`,
      {
        method: "POST",
        headers: { Accept: "application/json", Authorization: authorization },
        signal: requestSignal(undefined),
      },
    );
    if (res.status === 401) return { status: "signed_out" };
    if (res.status === 404) return { status: "not_found" };
    if (res.status === 409) return { status: "conflict" };
    if (!res.ok) return { status: "error" };
    const parsed = ActivateXpBoosterResponseSchema.safeParse(await res.json());
    return parsed.success
      ? { status: "ok", data: parsed.data }
      : { status: "error" };
  } catch {
    return { status: "error" };
  }
}

/** The booster in force now, if any. */
export function activeXpBooster(
  boosters: readonly XpBooster[] | undefined,
): XpBooster | null {
  return boosters?.find((b) => b.state === "active") ?? null;
}

/** "2x" for 2000 permille, "1.5x" for 1500. */
export function boosterMultiplierText(permille: number): string {
  return `${Number((permille / 1000).toFixed(2))}x`;
}
