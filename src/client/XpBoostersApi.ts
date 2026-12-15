import {
  type ActivateXpBoosterResponse,
  ActivateXpBoosterResponseSchema,
  type XpBooster,
} from "@openfront/shared/ApiSchemas";
import { getApiBase } from "./ApiBase";
import { getAuthHeader } from "./Auth";
import { requestSignal } from "./ProgressionApi";

// Boosters, XP and Caps (API: lib/progression/XpBoosters.ts). The list
// arrives on /users/@me as `player.xpBoosters`; this is the one write.

export type ActivateXpBoosterResult =
  | { status: "ok"; data: ActivateXpBoosterResponse }
  // Already activated (a double click, another device): refresh and re-render.
  | { status: "conflict" }
  // Not this account's, gone, or boosters are off.
  | { status: "not_found" }
  | { status: "signed_out" }
  | { status: "error" };

// POST /users/@me/boosters/:boosterId/activate. Active at once, or queued
// behind the booster of its kind already running. It can't be undone.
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

// The kinds of booster this client shows, in the order it shows them.
export const BOOSTER_KINDS = ["xp", "caps"] as const;
export type BoosterKind = (typeof BOOSTER_KINDS)[number];

/** The booster's kind, or null for one this client doesn't know. */
export function boosterKind(booster: XpBooster): BoosterKind | null {
  return (BOOSTER_KINDS as readonly string[]).includes(booster.kind)
    ? (booster.kind as BoosterKind)
    : null;
}

/** The kinds among these boosters, XP first; unknown kinds are skipped. */
export function boosterKinds(
  boosters: readonly XpBooster[] | undefined,
): BoosterKind[] {
  return BOOSTER_KINDS.filter((kind) =>
    (boosters ?? []).some((b) => b.kind === kind),
  );
}

/** The booster of this kind in force now, if any. */
export function activeBooster(
  boosters: readonly XpBooster[] | undefined,
  kind: BoosterKind,
): XpBooster | null {
  return boosters?.find((b) => b.state === "active" && b.kind === kind) ?? null;
}

/**
 * Whether a profile's list already shows this booster activated. One that
 * arrives while an activation runs may have been asked for before it went
 * through: only a list that shows it is newer than the activation's answer.
 */
export function showsActivated(
  boosters: readonly XpBooster[] | undefined,
  id: string,
): boolean {
  return boosters?.some((b) => b.id === id && b.state !== "unused") ?? false;
}

/** The XP booster in force now, if any. */
export function activeXpBooster(
  boosters: readonly XpBooster[] | undefined,
): XpBooster | null {
  return activeBooster(boosters, "xp");
}

/** "2x" for 2000 permille, "1.5x" for 1500. */
export function boosterMultiplierText(permille: number): string {
  return `${Number((permille / 1000).toFixed(2))}x`;
}
