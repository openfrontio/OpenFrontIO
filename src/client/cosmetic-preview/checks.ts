// The DOM-free entry of @openfront/cosmetic-preview
// (`@openfront/cosmetic-preview/checks`): the card background schema and
// checks, for a host's server to re-check what its page already checked.
// Nothing here may import the renderer, CSS or anything that needs a
// document. BlastLimits.ts is only numbers and sums.

import {
  type LayerAnimation,
  LayerAnimationSchema,
} from "@openfront/shared/CardBackgroundAnimation";
import {
  type CardBackgroundFiles,
  type CardIssue,
  checkCardBackground as checkCardBackgroundFiles,
  checkLayerSources,
  isCatalogueLayerSrc,
  type LayerSrcOptions,
} from "@openfront/shared/CardBackgroundChecks";
import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import { z } from "zod/v4";
import type { PreviewBlasts, PreviewTeam } from "./api";

export {
  CARD_ART_HEIGHT,
  CARD_ART_WIDTH,
  isCatalogueLayerSrc,
  MAX_LAYERS,
  MAX_SET_BYTES,
} from "@openfront/shared/CardBackgroundChecks";
export type { LayerSrcOptions } from "@openfront/shared/CardBackgroundChecks";
// Every cosmetic effect's settings, and the check against them.
export {
  checkEffectAttributes,
  EFFECT_SETTINGS,
  effectStyle,
  perBomb,
} from "@openfront/shared/EffectSettings";
// What each of its sliders should offer: some settings limit others.
export { effectLimits } from "../render/gl/passes/fx-pass/BlastLimits";
export type { EffectLimits } from "../render/gl/passes/fx-pass/BlastLimits";
// What draws an explosion style's picture as the Store's cards do.
export { EXPLOSION_CARDS } from "../ExplosionCards";
export { explosionInkColors } from "../ExplosionColors";

/** What setBlasts can show for each bomb. */
export const PREVIEW_BLASTS: Readonly<
  Record<NukeExplosionType, readonly PreviewBlasts[]>
> = {
  atom: ["single", "salvo", "crowd"],
  hydro: ["single", "salvo", "crowd"],
  mirvWarhead: ["single", "crowd"],
};

/** The teams setTeamView can show, in the game's order (ColoredTeams). */
export const PREVIEW_TEAMS: readonly PreviewTeam[] = [
  "Red",
  "Blue",
  "Teal",
  "Purple",
  "Yellow",
  "Orange",
  "Green",
];

export type {
  EffectKind,
  EffectSetting,
  EffectStyle,
  PerBomb,
} from "@openfront/shared/EffectSettings";
// The card check types, as the package root also exports them, so a server
// can import everything it needs from this entry.
export type {
  CardBackgroundFiles,
  CardCheckImage,
  CardEffect,
  CardIssue,
  CardIssueCode,
} from "./cardCheckTypes";

// Unlike the game's schema, this entry also requires each layer's src to be
// a catalogue PNG (a relative path, a file name, or an https:// link from an
// origin in `allowedLayerHosts`, under /cosmetics/): what it checks is
// stored and sent on, never a browser's blob: preview. The game's schema
// stays as it is, because the previewer draws layers from blob: URLs with it.

/**
 * The game's checks, plus a `layer_src` error for each layer whose src isn't
 * a catalogue PNG path, or an https:// link allowed by `options`. Check with
 * the srcs that will be stored.
 *
 * On a server, take each file's `type` from the bytes received (sniff the
 * magic number), never from the browser's File.type: that comes from the
 * file name, so a renamed file would pass as a PNG.
 */
export function checkCardBackground(
  files: CardBackgroundFiles,
  animation: unknown,
  options: LayerSrcOptions = {},
): CardIssue[] {
  const issues = checkCardBackgroundFiles(files, animation);
  const sources = checkLayerSources(animation, options);
  if (sources.length === 0) return issues;
  // Errors before warnings, as the game's checks order them.
  const firstWarning = issues.findIndex((i) => i.level === "warning");
  const at = firstWarning === -1 ? issues.length : firstWarning;
  return [...issues.slice(0, at), ...sources, ...issues.slice(at)];
}

/** A layer animation as the game's schema accepts it. */
export type CardLayerAnimation = LayerAnimation;

export type CardAnimationResult =
  | { ok: true; animation: LayerAnimation }
  | { ok: false; error: string };

/**
 * Parse a layer animation with the game's own schema, and check each layer's
 * src as checkCardBackground does.
 */
export function parseCardAnimation(
  input: unknown,
  options: LayerSrcOptions = {},
): CardAnimationResult {
  const parsed = LayerAnimationSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: z.prettifyError(parsed.error) };
  }
  const bad = parsed.data.layers.findIndex(
    (l) => !isCatalogueLayerSrc(l.src, options),
  );
  if (bad !== -1) {
    return {
      ok: false,
      error: `layer ${bad + 1} src must be a PNG at a relative path, like /cosmetics/card-backgrounds/bg_name_fx-pulse.png, or an https:// link to one under /cosmetics/ on an allowed host`,
    };
  }
  return { ok: true, animation: parsed.data };
}
