import type { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  EFFECT_SETTINGS,
  type KnobStyle,
  type PixelsStyle,
} from "@openfront/shared/EffectSettings";
import {
  DEFAULT_NUKE_EXPLOSION_COLOR,
  type Rgb,
} from "@openfront/shared/ExplosionInks";

/** TrainType enum — numeric values matching UnitState.trainType. */
export enum TrainType {
  Engine = 0,
  TailEngine = 1,
  Carriage = 2,
}

/** Numeric player type — matching PlayerStatic.playerType. */
export enum PlayerTypeEnum {
  Human = 0,
  Bot = 1,
  Nation = 2,
}

/** Static player data from the header dictionary */
export interface PlayerStatic {
  smallID: number;
  id: string;
  name: string;
  displayName: string;
  clanTag: string | null;
  clientID: string | null;
  playerType: PlayerTypeEnum;
  team: string | null;
  isLobbyCreator: boolean;
  /** Resolved flag image URL, or undefined for no flag. */
  flag?: string;
  /** Resolved crown-cosmetic image URL, or undefined for no crown. */
  crown?: string;
  /** Plays under the verified account username — blue check next to the name. */
  verified?: boolean;
  /**
   * Staff tag at the start of displayName: STAFF_ROLES index + 1, or 0 /
   * undefined for none. The name pass colours its glyphs.
   */
  staff?: number;
  /** Glyphs of the staff tag (`[TEXT]`) at the start of displayName. */
  staffTagLength?: number;
  /** Hex color (e.g. "#ff0000"). Populated from territoryColor (live) or palette (replay). */
  color?: string;
}

/** A player's name as drawn: the string and the staff tag at its start. */
export type PlayerNameStatic = Pick<
  PlayerStatic,
  "displayName" | "staff" | "staffTagLength"
>;

export interface AttackData {
  attackerID: number;
  targetID: number;
  troops: number;
  id: string;
  retreating: boolean;
}

export interface AllianceData {
  id: number;
  other: string;
  createdAt: number;
  expiresAt: number;
  hasExtensionRequest: boolean;
}

export interface EmojiData {
  message: string;
  senderID: number;
  recipientID: number | "AllPlayers";
  createdAt: number;
}

export interface PlayerState {
  smallID: number;
  isAlive: boolean;
  isDisconnected: boolean;
  killedBy: string | null;
  deathPosition: number | null;
  tilesOwned: number;
  gold: number;
  /** Cumulative ship-trade revenue (live, from PlayerUpdate). */
  tradeGold: number;
  /** Cumulative train revenue: own trains + external stops (live). */
  trainGold: number;
  /** Cumulative piracy revenue: captured-ship payouts (live). */
  piracyGold: number;
  /** Cumulative gold received from all sources (live). */
  goldEarned: number;
  troops: number;
  isTraitor: boolean;
  traitorRemainingTicks: number;
  inDoomsdayClock: boolean;
  isDecaying: boolean;
  markedDoomsdayClockTick: number;
  betrayals: number;
  hasSpawned: boolean;
  /** TileRef the player picked as their spawn (undefined if not yet spawned). */
  spawnTile?: number;
  lastDeleteUnitTick: number;
  allies: number[];
  embargoes: number[];
  targets: number[];
  outgoingAttacks: AttackData[];
  incomingAttacks: AttackData[];
  outgoingAllianceRequests: string[];
  alliances: AllianceData[];
  outgoingEmojis: EmojiData[];
}

export interface UnitState {
  id: number;
  unitType: string;
  ownerID: number;
  lastOwnerID: number | null;
  pos: number;
  lastPos: number;
  isActive: boolean;
  reachedTarget: boolean;
  retreating: boolean;
  targetable: boolean;
  waitTicks: number;
  markedForDeletion: number | false; // -1 -> false, else tick
  health: number | null;
  underConstruction: boolean;
  targetUnitId: number | null;
  targetTile: number | null;
  troops: number;
  missileTimerQueue: number[];
  /** Missile silos: Unit.lastDeparture. 0 for other units. */
  lastDeparture: number;
  level: number;
  veterancy: number;
  hasTrainStation: boolean;
  trainType: number | null; // 0=Engine, 1=TailEngine, 2=Carriage
  loaded: boolean | null;
  constructionStartTick: number | null;
  samUpgradeStartTick: number | null;
  samUpgradeStartRange: number | null;
  samUpgradeTargetLevel: number | null;
  samUpgradeDuration: number | null;
}

/** Minimal dead-unit data needed by the FX pass. */
export interface DeadUnitFx {
  unitType: string;
  pos: number;
  reachedTarget: boolean;
  /** Firing player's smallID — resolves their nuke-explosion cosmetic. */
  ownerSmallID: number;
  /**
   * Resolved nuke-explosion render params (the firing player's cosmetic).
   * Attached by WebGLFrameBuilder before the FX pass consumes the event;
   * undefined when the owner has no nuke-explosion cosmetic (default FX).
   */
  explosion?: NukeExplosionRenderParams;
  /**
   * The blast starts late when its explosion isn't ready yet, where a player's
   * would play the normal one. For the effect editor.
   */
  waitsForExplosion?: boolean;
  /** Ticks since the event occurred (0 = this frame, >0 = seeked past it). */
  tickAge?: number;
}

/**
 * Max palette colors a shockwave instance can carry; a longer cosmetic palette is
 * truncated. shockwave.vert.glsl has an attribute for each, so more need changes there.
 */
export const MAX_NUKE_EXPLOSION_COLORS =
  EFFECT_SETTINGS.nukeExplosion.maxColors;

/**
 * A firing player's nuke-explosion cosmetic, resolved from catalog attributes
 * into renderer-ready values. `type` picks the visual — an expanding
 * "shockwave" ring, or a firework burst of twinkling "sparkles" that ride
 * outward from the center with the expanding front.
 * `colors` is the palette the effect cycles through
 * (1..MAX_NUKE_EXPLOSION_COLORS rgb in 0..1, never empty);
 * maxRadius is the effect's final radius in world tiles when it fades out
 * (absolute — it does NOT scale with the bomb's blast radius); speed is the
 * rate the effect's width grows in world tiles/s (the effect lasts
 * 2·maxRadius / speed seconds); thickness is the ring band's thickness — or
 * the average sparkle size, glints hash-vary ±50% around it — in world tiles
 * (constant while the effect expands);
 * transitionSpeed is the palette step rate in colors/s (0 = static, negative
 * = reverse cycle) — same semantics as the trail shader's transition
 * frequency (sparkles hash a per-sparkle palette offset on top).
 * Sparkles additionally carry density — roughly the total number of glints
 * in the burst (the renderer derives its grid pitch from it, clamped sane).
 */
interface NukeExplosionRenderParamsBase {
  colors: readonly Rgb[];
  maxRadius: number;
  speed: number;
  thickness?: number;
  transitionSpeed: number;
}

/** For the styles that offer Impact. */
interface Holdable {
  /** How long the first bright shape stays, in milliseconds. */
  hold?: number;
}

export type NukeExplosionRenderParams =
  // The retired styles, drawn by FxShockwavePass.
  | (NukeExplosionRenderParamsBase & { type: "shockwave" })
  | (NukeExplosionRenderParamsBase & { type: "sparkles"; density?: number })
  | (NukeExplosionRenderParamsBase & { type: "embers"; density?: number })
  // The new ones, drawn by FxBlastPass.
  | (NukeExplosionRenderParamsBase & { type: "shockwaveRing" })
  | (NukeExplosionRenderParamsBase & {
      type: "sparklesStars";
      density: number;
      /** How far the points of the big stars reach, in blocks of two tiles. */
      starArm: number;
    })
  | (NukeExplosionRenderParamsBase &
      Holdable & {
        type: PixelsStyle;
        density?: number;
        dither?: number;
      })
  // knobs are the style's own settings, in shader order. 0 for one it doesn't have.
  | (NukeExplosionRenderParamsBase &
      Holdable & {
        type: KnobStyle;
        knobs: readonly [number, number, number];
        pixelSize: number;
      });

export { DEFAULT_NUKE_EXPLOSION_COLOR };

/** Conquest event data for the gold popup + sword sprite FX. */
export interface ConquestFx {
  x: number; // world tile X (conquered player's name location)
  y: number; // world tile Y
  gold: number; // gold amount awarded
  /** Ticks since the event occurred (0 = this frame, >0 = seeked past it). */
  tickAge?: number;
}

export interface NameEntry {
  playerID: string;
  x: number;
  y: number;
  size: number;
}

/** Per-player status data for the GPU name/status-icon passes. */
export interface PlayerStatusData {
  crown: boolean;
  traitor: boolean;
  disconnected: boolean;
  alliance: boolean;
  allianceReq: boolean;
  target: boolean;
  embargo: boolean;
  nukeActive: boolean;
  nukeTargetsMe: boolean;
  inDoomsdayClock: boolean;
  doomsdayClockDraining: boolean;
  doomsdayClockDecaying: boolean;
  doomsdayClockWarnProgress: number;
  traitorRemainingTicks: number;
  allianceFraction: number;
  allianceRemainingTicks: number;
}

/** Ghost structure preview data for build-mode visualization. */
export interface GhostPreviewData {
  snapToPlacement?: boolean; // Keep displaced structure previews at the resolved build tile.
  ghostType: string; // UnitType string ("City", "Port", etc.)
  tileX: number; // Hover tile X
  tileY: number; // Hover tile Y
  radiusTileX: number;
  radiusTileY: number;
  canBuild: boolean; // Valid placement?
  canUpgrade: boolean; // Upgrading existing structure?
  cost: number; // Gold cost
  multiplier?: number; // Upgrade multiplier (e.g., 5 for x5)
  /** Whether to render the cost label under the ghost (user setting). */
  showCost: boolean;
  /** True if the player has enough gold to afford this build (drives label color). */
  canAfford: boolean;
  ghostRailPaths: TileRef[][]; // TileRef paths for City/Port/Factory previews
  overlappingRailroads: TileRef[]; // TileRefs containing rails in snap zone
  ownerID: number; // Player's smallID (for color)
  /** Tile position of existing structure being upgraded (null if fresh build). */
  upgradeTargetTile: number | null;
  /** Range radius in tiles for the placement circle (0 = no circle). */
  rangeRadius: number;
  /** What nuking here would do to your alliances (colors the range circle). */
  rangeWarning: RangeWarning;
}

/**
 * Range circle warning for a nuke preview: "breaksAlliance" (yellow)
 * breaks an alliance with a traitor or disconnected ally, which carries no
 * traitor mark; "traitor" (flashing red) betrays an ally and marks you a
 * traitor.
 */
export type RangeWarning = "none" | "breaksAlliance" | "traitor";

/** Nuke trajectory preview data — Bezier control points + color thresholds. */
export interface NukeTrajectoryData {
  /** Bezier control points (world-space tile coordinates). */
  p0x: number;
  p0y: number;
  p1x: number;
  p1y: number;
  p2x: number;
  p2y: number;
  p3x: number;
  p3y: number;
  /** t-value (0..1) where bomb leaves source's targetable range. -1 if ranges overlap. */
  tUntargetableStart: number;
  /** t-value (0..1) where bomb enters target's targetable range. -1 if ranges overlap. */
  tUntargetableEnd: number;
  /** t-value (0..1) of first SAM intercept point. 1.0 = no intercept. */
  tSamIntercept: number;
}

/**
 * A rectangular region of terrain texels to re-upload, with its bytes stored
 * row-major in a shared buffer (rects are concatenated in array order).
 * Water-nuke deltas use one-row rects (h = 1); a full re-upload (context
 * restore) is a single map-sized rect.
 */
export interface TerrainRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Input data for attack ring visualization. */
export interface AttackRingInput {
  x: number;
  y: number;
  unitId: number;
}

/** In-flight nuke target circle data. */
export interface NukeTelegraphData {
  x: number;
  y: number;
  innerRadius: number;
  outerRadius: number;
  /** Launcher vs local player: 0 = self, 1 = ally/teammate, 2 = enemy. */
  relation: number;
}

/** Lean config for constructing the GPU renderer — no replay-specific fields. */
export interface RendererConfig {
  mapWidth: number;
  mapHeight: number;
  unitTypes: string[];
  players: PlayerStatic[];
  /**
   * Pre-allocated player capacity for GPU textures.
   * Defaults to `players.length` when omitted. Set higher when players
   * arrive after construction (e.g. bots are created on tick 1).
   */
  maxPlayers?: number;
}
