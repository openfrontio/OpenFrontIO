import type { SpiralRibbon } from "../frame/SpiralTrails";
import type { TrailPath } from "../frame/TrailPaths";
import type { TrailSteps } from "../frame/TrailSteps";
import type { FrameEvents } from "./FrameEvents";
import type {
  AttackRingInput,
  NameEntry,
  NukeTelegraphData,
  PlayerState,
  PlayerStatusData,
  UnitState,
} from "./Renderer";

/**
 * FrameData — the boundary contract between game integration and the
 * renderer. Built once per tick by GameView; the renderer reads from this
 * interface and never touches game internals directly.
 *
 * Arrays are long-lived and mutated in place each tick (zero-copy refs).
 */
export interface FrameData {
  // ── Core accumulated state ────────────────────────────────────────────

  readonly tick: number;
  /** True during spawn phase (before gameplay begins). */
  readonly inSpawnPhase: boolean;
  /** True when name positions should snap instantly without lerping (e.g. spawn phase end or seek). */
  readonly namesSnap?: boolean;
  readonly tileState: Uint16Array;
  readonly trailState: Uint16Array;
  readonly railroadState: Uint8Array;
  readonly units: ReadonlyMap<number, UnitState>;
  readonly players: ReadonlyMap<number, PlayerState>;
  readonly names: ReadonlyMap<string, NameEntry>;

  // ── Per-frame events ──────────────────────────────────────────────────

  /** Everything that happened this frame — rendering FX and stats events. */
  readonly events: FrameEvents;

  // ── Upload hints ──────────────────────────────────────────────────────

  /**
   * Changed tile refs this frame for delta uploads.
   * - `null` → no delta info; full upload needed (first tick)
   * - array → only these tiles changed (empty = skip upload)
   */
  readonly changedTiles: readonly number[] | null;
  readonly railroadDirty: boolean;
  readonly revealedRailTiles: number[];

  /**
   * Trail dirty row range for partial GPU upload.
   * - `dirtyRowMin > dirtyRowMax` → no trail changes (skip upload)
   * - Otherwise → upload rows [min, max] from trailState
   */
  readonly trailDirtyRowMin: number;
  readonly trailDirtyRowMax: number;
  /** The tiles whose trail changed. Without it, those rows are uploaded whole. */
  readonly changedTrailTiles?: readonly number[];

  /**
   * Which path the line on a tile belongs to and how far along it the tile is. Null
   * until a player has a boat wake. Changes together with trailState.
   */
  readonly trailSteps: TrailSteps | null;

  /**
   * Live spiral nukeTrail ribbons (helix polylines from SpiralTrails) —
   * empty while no spiral-cosmetic nuke is in flight. Live ref, mutated in
   * place each tick like the state buffers above.
   */
  readonly spiralRibbons: readonly SpiralRibbon[];

  /**
   * Where boats with a wake have just been, from TrailPaths. A path stays for a while
   * after its boat is gone. Live ref, like spiralRibbons. It says nothing of what the
   * wake looks like: the effect palette has that.
   */
  readonly wakePaths: readonly TrailPath<unknown>[];

  // ── Derived (computed once by producer) ────────────────────────────────

  readonly playerStatus: ReadonlyMap<number, PlayerStatusData>;
  readonly relationMatrix: Uint8Array;
  readonly relationSize: number;
  /**
   * True when relationMatrix was rebuilt this tick (alliance/embargo change).
   * Consumers skip the GPU upload — and the full-map border recompute it
   * triggers — when false.
   */
  readonly relationsDirty: boolean;
  readonly allianceClusters: ReadonlyMap<number, number>;
  readonly nukeTelegraphs: NukeTelegraphData[];
  readonly attackRings: AttackRingInput[];
  /** True when structures changed this tick (added/removed/level change). */
  readonly structuresDirty: boolean;
}
