// The hand-written declarations @openfront/cosmetic-preview publishes. Kept
// apart from buildCosmeticPreview.ts so a test can compile a consumer against
// them without running the Vite build.

// api.ts's one import, as the published files name it.
const CARD_CHECK_TYPES_IMPORT = /from "\.\/cardCheckTypes";/g;

/**
 * index.d.ts: the public types (api.ts) and the runtime entry. api.ts's card
 * check types come from cardCheckTypes.d.ts, which is cardCheckTypes.ts as is.
 */
export function indexDts(api: string): string {
  const imports = api.match(CARD_CHECK_TYPES_IMPORT)?.length ?? 0;
  if (imports === 0) {
    throw new Error('api.ts no longer imports "./cardCheckTypes"');
  }
  return `${api.replace(CARD_CHECK_TYPES_IMPORT, 'from "./cardCheckTypes.js";')}
/** Configure where assets/ is served, then load the renderer. Call once. */
export declare function loadCosmeticPreview(
  options: LoadCosmeticPreviewOptions,
): Promise<CosmeticPreviewModule>;

/** Files under assets/ the host must serve at \`\${assetBase}/\${path}\`. */
export declare const PREVIEW_ASSET_PATHS: readonly string[];
`;
}

/**
 * checks.d.ts: the DOM-free entry (src/client/cosmetic-preview/checks.ts). Its
 * card types come from cardCheckTypes.d.ts, never index.d.ts, whose renderer
 * types need the DOM lib. Keep it in step with checks.ts's exports.
 */
export const CHECKS_DTS = `import type { CardBackgroundFiles, CardEffect, CardIssue } from "./cardCheckTypes.js";

export type {
  CardBackgroundFiles,
  CardCheckImage,
  CardEffect,
  CardIssue,
  CardIssueCode,
} from "./cardCheckTypes.js";

export declare const CARD_ART_WIDTH: 2800;
export declare const CARD_ART_HEIGHT: 400;
export declare const MAX_SET_BYTES: number;
export declare const MAX_LAYERS: 3;

/** A layer animation as the game's schema accepts it. */
export interface CardLayerAnimation {
  kind: "layers";
  layers: {
    src: string;
    effect: CardEffect;
    period?: number;
    strength?: number;
    min?: number;
    max?: number;
    angle?: number;
    rate?: "low" | "medium" | "high";
  }[];
}

export type CardAnimationResult =
  | { ok: true; animation: CardLayerAnimation }
  | { ok: false; error: string };

/** Which layer srcs the checks accept, beyond relative catalogue paths. */
export interface LayerSrcOptions {
  /**
   * The origins an https:// layer src may come from, like
   * "https://cdn.example.com" (a bare host gets https:// added; a port must
   * match as written). The src must also be under /cosmetics/. Empty, the
   * default, refuses every https:// src. Relative srcs don't depend on it.
   */
  allowedLayerHosts?: readonly string[];
}

/**
 * Whether \`src\` is a catalogue PNG layer: a relative path, or an https://
 * link from one of \`allowedLayerHosts\`, under /cosmetics/.
 */
export declare function isCatalogueLayerSrc(
  src: unknown,
  options?: LayerSrcOptions,
): boolean;

/**
 * Parse a layer animation with the game's own schema, and check each layer's
 * src as checkCardBackground does.
 */
export declare function parseCardAnimation(
  input: unknown,
  options?: LayerSrcOptions,
): CardAnimationResult;

/**
 * The artist guide's checks, errors first, then warnings, plus a \`layer_src\`
 * error for each layer whose src isn't allowed (see isCatalogueLayerSrc).
 * Check with the srcs that will be stored. Pure.
 *
 * On a server, take each file's \`type\` from the bytes received (sniff the
 * magic number), never from the browser's File.type: that comes from the
 * file name, so a renamed file would pass as a PNG.
 */
export declare function checkCardBackground(
  files: CardBackgroundFiles,
  animation: unknown,
  options?: LayerSrcOptions,
): CardIssue[];

type EffectType =
  | "transportShipTrail"
  | "nukeTrail"
  | "nukeExplosion"
  | "structures"
  | "warship"
  | "train"
  | "railroad"
  | "boatSprite"
  | "nukeSprite";

type NukeExplosionType = "atom" | "hydro" | "mirvWarhead";

/** One value for every bomb, or one each. */
export type PerBomb<T> = T | Record<NukeExplosionType, T>;

export interface EffectSetting {
  key: string;
  label: string;
  help: string;
  min: PerBomb<number>;
  max: PerBomb<number>;
  /** Guides sliders only: a value off the step is not refused. */
  step: number;
  default: PerBomb<number>;
  integer?: true;
  /** May be left out; the default is used. */
  optional?: true;
  /** Left out = every bomb. */
  bombs?: readonly NukeExplosionType[];
}

export interface EffectStyle {
  type: string;
  label: string;
  about: string;
  /**
   * No new effect may have this style; effects that have it keep it. This is
   * about the style: a shop item's own \`retired\` says that the item left the
   * shop, whatever its style.
   */
  retired?: true;
  /** The bombs an effect with this style may be for. Left out = every bomb. */
  bombs?: readonly NukeExplosionType[];
  /**
   * Exactly how many colours it takes. A style has this or \`maxColors\`, never both.
   * Left out = from 1 to its most.
   */
  colors?: number;
  /** Fewer colours than its kind allows. Left out = as many as the kind. */
  maxColors?: number;
  /** For a style with its own shader values, those are in shader order. */
  settings: readonly EffectSetting[];
}

export interface EffectKind {
  maxColors: number;
  needsBomb?: true;
  styles: readonly EffectStyle[];
  /**
   * The bombs an atom or hydrogen explosion can have, in \`bombStyle\` and
   * \`bombColors\`. Both left out = the game's own bomb.
   */
  drawings?: readonly {
    type:
      | "rockBomb"
      | "rocketBomb"
      | "skullBomb"
      | "satelliteBomb"
      | "seedBomb";
    label: string;
    about: string;
    /** Exactly how many colours each bomb takes. */
    colors: { atom: number; hydro: number };
  }[];
}

/** Every setting of every cosmetic effect. */
export declare const EFFECT_SETTINGS: Record<EffectType, EffectKind>;

export declare function effectStyle(
  effectType: EffectType,
  type: string,
): EffectStyle | undefined;

export declare function perBomb<T>(
  value: PerBomb<T>,
  bomb: NukeExplosionType,
): T;

/**
 * Check an effect's attributes against EFFECT_SETTINGS. On success, returns a
 * copy without the leftovers of other styles and bombs. \`stored\` is what an
 * existing effect holds now: only one already stored with a retired style may
 * have it.
 */
export declare function checkEffectAttributes(
  effectType: EffectType,
  attributes: unknown,
  stored?: Record<string, unknown> | null,
):
  | { ok: true; attributes: Record<string, unknown> }
  | { ok: false; error: string };

export interface EffectLimits {
  /** How long it plays. Explosions only. */
  seconds?: number;
  /**
   * One entry for every setting the style offers on this bomb. \`min\` and
   * \`max\` are the list's, or closer together where the drawing stops changing
   * sooner. They can be off the setting's step. \`hasEffect\` is false only where
   * the setting changes nothing at all. With it, \`min\` can still equal \`max\`: a
   * whole number with no room for the next one.
   */
  settings: Record<string, { min: number; max: number; hasEffect: boolean }>;
}

/**
 * What a slider should offer for these attributes, as some settings limit others.
 * Guides sliders only: it refuses nothing, and an effect may be stored with a
 * value past a limit. Attributes that are missing or no use count as the
 * setting's default, and an unknown effect type or style has no settings. Never
 * throws.
 */
export declare function effectLimits(
  effectType: EffectType,
  attributes: Record<string, unknown>,
): EffectLimits;

/**
 * The sheet of explosion pictures: one row per bomb, one column per style. It is in
 * the package's assets, at \`path\`. A style that isn't in \`styles\` has no picture,
 * and the square of a bomb the style isn't for (see EffectStyle.bombs) is empty. To
 * draw one as the Store does, replace each pixel that isn't see-through by the colour
 * at the place of the nearest of \`greys\` in explosionInkColors().
 */
export declare const EXPLOSION_CARDS: {
  path: "atlases/explosion-cards.png";
  /** The width and height of one picture, in pixels. */
  size: 64;
  bombs: readonly NukeExplosionType[];
  styles: readonly string[];
  /** The sheet's grey for each of the four colours, first to last. */
  greys: readonly number[];
};

/**
 * The four colours the game draws for these, as "#rrggbb": fewer than four are
 * filled in, a bad one is skipped.
 */
export declare function explosionInkColors(colors: readonly string[]): string[];

type PreviewBlasts = "single" | "salvo" | "crowd";

/** What setBlasts can show for each bomb. */
export declare const PREVIEW_BLASTS: Readonly<
  Record<NukeExplosionType, readonly PreviewBlasts[]>
>;

type PreviewTeam =
  | "Red"
  | "Blue"
  | "Teal"
  | "Purple"
  | "Yellow"
  | "Orange"
  | "Green";

/** The teams setTeamView can show, in the game's order. */
export declare const PREVIEW_TEAMS: readonly PreviewTeam[];
`;
