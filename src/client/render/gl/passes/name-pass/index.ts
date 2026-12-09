/**
 * NamePass — GPU-rendered player names + troop counts using MSDF text.
 *
 * All text layout, interpolation, and sizing runs on the GPU via instanced
 * rendering. CPU cost per frame is effectively zero: one uniform update and
 * one instanced draw call. Data changes (position/size targets, troop counts)
 * are pushed as tiny texture sub-updates.
 *
 * Submodules:
 *   - text-program   — MSDF text shader (names + troop counts)
 *   - icon-program   — instanced flag + emoji icons
 *   - debug-program  — wireframe bounding boxes for layout debugging
 *   - atlas-data     — font/atlas parsing + glyph lookup tables
 *   - text-layout    — pure CPU text shaping (cursor positions)
 *   - data-textures  — GL data texture factories
 *   - types          — shared interfaces + constants
 */

import type { Config } from "@openfront/engine-lib/configuration/Config";
import type {
  NameEntry,
  PlayerState,
  PlayerStatic,
  PlayerStatusData,
  RendererConfig,
} from "../../../types";
import { PlayerTypeEnum } from "../../../types";
import type { RenderSettings } from "../../RenderSettings";
import { renderDpr } from "../../utils/Dpr";
import { createFullscreenQuad } from "../../utils/GlUtils";

import { renderTroops } from "@openfront/engine-lib/Format";
import type { GlyphTables } from "./AtlasData";
import {
  buildEmojiLookup,
  buildGlyphTables,
  buildKernTable,
  parseAtlasData,
} from "./AtlasData";
import {
  buildCursorTex,
  buildGlyphMetricsTex,
  buildPlayerDataTex,
  buildStringTex,
  PLAYER_DATA_COLS,
  resizeDataTexture,
} from "./DataTextures";
import { DebugProgram } from "./DebugProgram";
import { FlagAtlasArray } from "./FlagAtlasArray";
import { IconProgram } from "./IconProgram";
import { StatusIconProgram } from "./StatusIconProgram";
import { layoutString } from "./TextLayout";
import { TextProgram } from "./TextProgram";
import type { PlayerSlot } from "./Types";
import { LINES_PER_PLAYER, MAX_CHARS } from "./Types";

/** Small IDs are 12-bit (GameImpl caps them at 0xfff), so no game has more. */
const MAX_NAMEPLATE_PLAYERS = 0x1000;

// Flag quad aspect ratio — must match FLAG_CELL_W / FLAG_CELL_H in FlagAtlasArray.ts.
const FLAG_ASPECT = 128 / 85;

// Crown cosmetics use square cells (must match the crownAtlas cell size below).
const CROWN_CELL = 128;

// Initial unique-crown capacity. Crowns are a rare cosmetic, so start small
// (32 × 128×128 RGBA8 + mips ≈ 2.8 MB vs ~43 MB at the 512 flag default);
// the atlas doubles itself if a game exceeds it.
const CROWN_INITIAL_LAYERS = 32;

// A targeted plate is never drawn smaller than this, whatever the zoom: its
// target mark is then about 12 CSS px tall, a little over the bare cull
// threshold's 8 at 1920px. The status row draws each icon 1.1 line heights
// tall (status-icon.vert.glsl).
const TARGET_MARK_MIN_PX = 12;
const STATUS_ICON_LINE_HEIGHTS = 1.1;

/**
 * The smallest line height of a targeted name plate, in the unit the name
 * shaders measure it in (clip space, 2 across the canvas width), for a canvas
 * `canvasWidth` device pixels wide at `dpr`. Never below the cull threshold,
 * so a targeted plate always survives the cull.
 */
export function targetPlateFloor(
  cullThreshold: number,
  canvasWidth: number,
  dpr: number,
): number {
  if (!(canvasWidth > 0)) return cullThreshold;
  const lineCssPx = TARGET_MARK_MIN_PX / STATUS_ICON_LINE_HEIGHTS;
  return Math.max(cullThreshold, (lineCssPx * dpr * 2) / canvasWidth);
}

export class NamePass {
  private gl: WebGL2RenderingContext;
  private settings: RenderSettings;

  // Shared geometry
  private vao: WebGLVertexArrayObject;

  // Shared data textures
  private glyphMetricsTex: WebGLTexture;
  private cursorTex: WebGLTexture;
  private stringTex: WebGLTexture;
  private playerDataTex: WebGLTexture;

  // Sub-programs
  private textProgram: TextProgram;
  private iconProgram: IconProgram;
  private statusIconProgram: StatusIconProgram;
  private debugProgram: DebugProgram;

  // Atlas + glyph data
  private glyph: GlyphTables;
  private kernTable: Int8Array;
  private fontSize: number;
  private fontBase: number;

  // Player management
  private playerByID: Map<string, PlayerStatic>;
  private slots: Map<string, PlayerSlot> = new Map();
  private maxPlayers: number;
  private playerColors: Map<string, [number, number, number]> = new Map();
  private flagAtlas: FlagAtlasArray;
  private crownAtlas: FlagAtlasArray;
  private emojiCharToIndex: Map<string, number>;
  /** Slots waiting on a flag URL → set of slots that want that URL's layer. */
  private slotsWaitingForFlag = new Map<string, Set<PlayerSlot>>();
  /** Slots waiting on a crown URL → set of slots that want that URL's layer. */
  private slotsWaitingForCrown = new Map<string, Set<PlayerSlot>>();

  // CPU-side mirrors — batched upload in draw()
  private cpuPlayerData: Float32Array;
  private cpuStringData: Uint8Array;
  private cpuCursorData: Float32Array;
  private playerDataDirty = false;
  private stringDataDirty = false;
  private cursorDataDirty = false;

  // Reusable buffers for text layout
  private stringRow: Uint8Array;
  private cursorRow: Float32Array;

  /** Slots refreshed per updateNames call: index % UPDATE_SLICES === phase. */
  private static readonly UPDATE_SLICES = 4;
  private slicePhase = 0;

  // Hovered player's small ID (0 = no highlight, matches TerritoryPass).
  private highlightOwnerID = 0;
  // Cursor in world coords — fades names under it (far off-map = no fade).
  private mouseWorldX = -1e9;
  private mouseWorldY = -1e9;

  constructor(
    gl: WebGL2RenderingContext,
    header: RendererConfig,
    paletteData: Float32Array,
    settings: RenderSettings,
    config: Config,
  ) {
    this.gl = gl;
    this.settings = settings;
    this.maxPlayers = header.maxPlayers ?? header.players.length;

    // Parse atlas + build CPU lookup tables
    const atlas = parseAtlasData();
    this.fontSize = atlas.fontSize;
    this.fontBase = atlas.base;
    this.glyph = buildGlyphTables(atlas.chars);
    this.kernTable = buildKernTable(atlas.kernings);
    this.emojiCharToIndex = buildEmojiLookup();

    // Runtime flag-image manager (TEXTURE_2D_ARRAY of player flags, fetched
    // on demand from URLs). When a flag finishes loading, flip every slot
    // that wanted that URL from layer -1 to the resolved layer.
    this.flagAtlas = new FlagAtlasArray(gl, (url, layer) => {
      const waiting = this.slotsWaitingForFlag.get(url);
      if (!waiting) return;
      this.slotsWaitingForFlag.delete(url);
      for (const slot of waiting) {
        if (slot.flagUrl !== url) continue; // player changed flag while we waited
        slot.flagLayerIdx = layer;
        this.writePlayerDataRow(slot);
      }
    });

    // Crown cosmetics share the flag-atlas mechanism but use their own array
    // (square cells so crown quads carry no letterbox margins). The crown
    // image skins the first-place status crown (StatusIconProgram slot 0).
    this.crownAtlas = new FlagAtlasArray(
      gl,
      (url, layer) => {
        const waiting = this.slotsWaitingForCrown.get(url);
        if (!waiting) return;
        this.slotsWaitingForCrown.delete(url);
        for (const slot of waiting) {
          if (slot.crownUrl !== url) continue;
          slot.crownLayerIdx = layer;
          this.writePlayerDataRow(slot);
        }
      },
      CROWN_CELL,
      CROWN_CELL,
      CROWN_INITIAL_LAYERS,
    );

    // Build player lookups and extract territory colors from palette
    this.playerByID = new Map();
    for (const p of header.players) {
      this.playerByID.set(p.id, p);
      const off = p.smallID * 4;
      this.playerColors.set(p.id, [
        paletteData[off],
        paletteData[off + 1],
        paletteData[off + 2],
      ]);
    }

    // CPU-side texture mirrors + reusable layout buffers
    const textRows = this.maxPlayers * LINES_PER_PLAYER;
    this.cpuPlayerData = new Float32Array(
      PLAYER_DATA_COLS * this.maxPlayers * 4,
    );
    this.cpuStringData = new Uint8Array(MAX_CHARS * textRows);
    this.cpuCursorData = new Float32Array(MAX_CHARS * textRows);
    this.stringRow = new Uint8Array(MAX_CHARS);
    this.cursorRow = new Float32Array(MAX_CHARS);

    // Shared VAO (unit [0,1]² quad)
    this.vao = createFullscreenQuad(gl);

    // Data textures
    this.glyphMetricsTex = buildGlyphMetricsTex(gl, atlas);
    this.cursorTex = buildCursorTex(gl, this.maxPlayers);
    this.stringTex = buildStringTex(gl, this.maxPlayers);
    this.playerDataTex = buildPlayerDataTex(gl, this.maxPlayers);

    // Sub-programs
    this.textProgram = new TextProgram(gl, atlas, {
      glyphMetrics: this.glyphMetricsTex,
      cursor: this.cursorTex,
      strings: this.stringTex,
      playerData: this.playerDataTex,
    });
    this.iconProgram = new IconProgram(
      gl,
      atlas,
      this.playerDataTex,
      this.flagAtlas,
      this.maxPlayers,
    );
    this.statusIconProgram = new StatusIconProgram(
      gl,
      atlas,
      this.playerDataTex,
      this.crownAtlas,
      this.maxPlayers,
      config.allianceExtensionPromptOffset(),
    );
    this.debugProgram = new DebugProgram(
      gl,
      atlas,
      this.playerDataTex,
      this.maxPlayers,
    );
  }

  // -------------------------------------------------------------------------
  // Late player registration (bots arrive on tick 1)
  // -------------------------------------------------------------------------

  /** Register players that arrived after construction (palette already updated). */
  addPlayers(players: PlayerStatic[], paletteData: Float32Array): void {
    for (const p of players) {
      if (this.playerByID.has(p.id)) continue;
      this.playerByID.set(p.id, p);
      const off = p.smallID * 4;
      this.playerColors.set(p.id, [
        paletteData[off],
        paletteData[off + 1],
        paletteData[off + 2],
      ]);
    }
  }

  /**
   * Re-read every known player's territory color from the palette and rewrite
   * the live slot rows. Called after a mid-game palette refresh (e.g. toggling
   * colorblind mode) so name fills/outlines pick up the re-themed colors.
   */
  refreshPlayerColors(paletteData: Float32Array): void {
    for (const [id, p] of this.playerByID) {
      const off = p.smallID * 4;
      this.playerColors.set(id, [
        paletteData[off],
        paletteData[off + 1],
        paletteData[off + 2],
      ]);
    }
    for (const slot of this.slots.values()) {
      this.writePlayerDataRow(slot);
    }
  }

  /**
   * Replace cached name strings (e.g. after the anonymous-names setting toggles)
   * and force a re-upload on the next updateNames pass. slot.static is the same
   * object as the playerByID entry, so updating displayName here is what the
   * nameLen === 0 re-upload branch reads.
   */
  refreshNames(displayNames: Map<string, string>): void {
    for (const [id, name] of displayNames) {
      const p = this.playerByID.get(id);
      if (p === undefined) continue;
      p.displayName = name;
      const slot = this.slots.get(id);
      if (slot !== undefined) slot.nameLen = 0;
    }
  }

  /**
   * Swap known players' flag and crown images (e.g. after the cosmetics
   * visibility settings change). slot.static is the playerByID entry, so a
   * slot created later picks the new URLs up too.
   */
  updatePlayerCosmetics(players: PlayerStatic[]): void {
    for (const p of players) {
      const known = this.playerByID.get(p.id);
      if (known === undefined) continue;
      known.flag = p.flag;
      known.crown = p.crown;
      const slot = this.slots.get(p.id);
      if (slot === undefined) continue;
      if (slot.flagUrl !== p.flag) {
        slot.flagUrl = p.flag;
        slot.flagLayerIdx = -1;
        this.resolveSlotFlag(slot);
      }
      if (slot.crownUrl !== p.crown) {
        slot.crownUrl = p.crown;
        slot.crownLayerIdx = -1;
        this.resolveSlotCrown(slot);
      }
      this.writePlayerDataRow(slot);
    }
  }

  /**
   * Request the texture layer for a slot's flag (called once at slot creation).
   * If the image is already loaded the layer index is set immediately; otherwise
   * the slot joins a wait list and is updated when the image arrives.
   */
  private resolveSlotFlag(slot: PlayerSlot): void {
    const url = slot.flagUrl;
    if (!url) return;
    this.flagAtlas.request(url);
    const layer = this.flagAtlas.getLayer(url);
    if (layer >= 0) {
      slot.flagLayerIdx = layer;
      return;
    }
    let waiting = this.slotsWaitingForFlag.get(url);
    if (!waiting) {
      waiting = new Set();
      this.slotsWaitingForFlag.set(url, waiting);
    }
    waiting.add(slot);
  }

  /** Same as resolveSlotFlag, for the slot's crown cosmetic. */
  private resolveSlotCrown(slot: PlayerSlot): void {
    const url = slot.crownUrl;
    if (!url) return;
    this.crownAtlas.request(url);
    const layer = this.crownAtlas.getLayer(url);
    if (layer >= 0) {
      slot.crownLayerIdx = layer;
      return;
    }
    let waiting = this.slotsWaitingForCrown.get(url);
    if (!waiting) {
      waiting = new Set();
      this.slotsWaitingForCrown.set(url, waiting);
    }
    waiting.add(slot);
  }

  // -------------------------------------------------------------------------
  // Name updates — called by GPURenderer
  // -------------------------------------------------------------------------

  updateNames(
    names: Map<string, NameEntry>,
    players: Map<number, PlayerState>,
    snap: boolean,
    statusData?: Map<number, PlayerStatusData>,
  ): void {
    const now = performance.now() / 1000;

    // Assign slot indices to players (stable ordering by header index).
    // Both maps only ever grow, and every assignment pass leaves them the
    // same size — equal sizes means every player already has a slot.
    if (this.slots.size !== this.playerByID.size) {
      let nextSlotIndex = 0;
      for (const p of this.playerByID.values()) {
        if (!this.slots.has(p.id)) {
          // More players than the textures hold (e.g. 1000 tribes plus
          // nations plus humans): grow them. Past what the GPU allows, the
          // rest go without a nameplate rather than overflow the buffers.
          if (nextSlotIndex >= this.maxPlayers) {
            this.growCapacity(nextSlotIndex + 1);
            if (nextSlotIndex >= this.maxPlayers) break;
          }
          const slot: PlayerSlot = {
            index: nextSlotIndex++,
            playerID: p.id,
            static: p,
            srcX: 0,
            srcY: 0,
            srcScale: 0,
            tgtX: 0,
            tgtY: 0,
            tgtScale: 0,
            startTime: now,
            alive: false,
            nameLen: 0,
            troopLen: 0,
            lastTroopStr: "",
            lastTroopBucket: -1,
            flagUrl: p.flag,
            flagLayerIdx: -1,
            crownUrl: p.crown,
            crownLayerIdx: -1,
            emojiAtlasIdx: -1,
            nameHalfWidth: 0,
            crown: false,
            traitor: false,
            disconnected: false,
            alliance: false,
            allianceReq: false,
            target: false,
            embargo: false,
            nukeActive: false,
            nukeTargetsMe: false,
            inDoomsdayClock: false,
            doomsdayClockDraining: false,
            doomsdayClockDecaying: false,
            doomsdayClockWarnProgress: 0,
            traitorRemainingTicks: 0,
            allianceFraction: 0,
            allianceRemainingTicks: 0,
          };
          this.slots.set(p.id, slot);
          this.resolveSlotFlag(slot);
          this.resolveSlotCrown(slot);
        } else {
          nextSlotIndex = Math.max(
            nextSlotIndex,
            this.slots.get(p.id)!.index + 1,
          );
        }
      }
    }

    // Round-robin time slicing: each call refreshes 1/UPDATE_SLICES of the
    // slots, spreading the per-player diff work across game ticks (full
    // refresh every UPDATE_SLICES ticks ≈ 400 ms — under the 500 ms troop
    // text cadence, and name positions lerp continuously anyway). Slots
    // without a written name (new player, refreshNames reset) and snap
    // passes (seek) are always processed so nothing pops in late.
    const phase = this.slicePhase;
    this.slicePhase = (phase + 1) % NamePass.UPDATE_SLICES;

    for (const [playerID, entry] of names) {
      const slot = this.slots.get(playerID);
      if (!slot) continue;

      const shouldSnap = snap || slot.tgtScale === 0;

      if (
        !shouldSnap &&
        slot.nameLen !== 0 &&
        slot.index % NamePass.UPDATE_SLICES !== phase
      ) {
        continue;
      }

      // Per-player state straight from the caller's map — smallID is the key.
      const ps = players.get(slot.static.smallID);
      const alive = ps?.isAlive ?? false;

      // Skip dead players already marked dead — no work needed
      if (!alive && !slot.alive) continue;

      // Newly dead: mark and write once, then skip expensive work
      if (!alive && slot.alive) {
        slot.alive = false;
        this.writePlayerDataRow(slot);
        continue;
      }

      // Track whether anything changed that requires a GPU write
      let dirty = !slot.alive; // first time alive → must write
      slot.alive = alive;

      // Write name string (only on first encounter)
      if (slot.nameLen === 0) {
        const name = slot.static.displayName;
        slot.nameLen = Math.min(name.length, MAX_CHARS);
        slot.nameHalfWidth = this.uploadStringRow(
          slot.index * LINES_PER_PLAYER,
          name,
        );
        dirty = true;
      }

      // Write troop count string (refreshed per slot every 500ms, staggered by
      // slot index so updates spread across the window instead of bursting).
      const troopBucket = Math.floor((now + (slot.index % 5) * 0.1) / 0.5);
      if (
        shouldSnap ||
        slot.troopLen === 0 ||
        troopBucket !== slot.lastTroopBucket
      ) {
        slot.lastTroopBucket = troopBucket;
        const troops = ps?.troops ?? 0;
        const troopStr = renderTroops(troops);
        if (troopStr !== slot.lastTroopStr) {
          slot.troopLen = Math.min(troopStr.length, MAX_CHARS);
          slot.lastTroopStr = troopStr;
          this.uploadStringRow(slot.index * LINES_PER_PLAYER + 1, troopStr);
          dirty = true;
        }
      }

      // Check if target position changed — only then recompute lerp source
      if (
        entry.x !== slot.tgtX ||
        entry.y !== slot.tgtY ||
        entry.size !== slot.tgtScale
      ) {
        if (!shouldSnap) {
          const elapsed = now - slot.startTime;
          const t = Math.min(
            1 - Math.exp(-this.settings.name.lerpSpeed * elapsed),
            1,
          );
          slot.srcX = slot.srcX + (slot.tgtX - slot.srcX) * t;
          slot.srcY = slot.srcY + (slot.tgtY - slot.srcY) * t;
          slot.srcScale = slot.srcScale + (slot.tgtScale - slot.srcScale) * t;
        } else {
          slot.srcX = entry.x;
          slot.srcY = entry.y;
          slot.srcScale = entry.size;
        }
        slot.tgtX = entry.x;
        slot.tgtY = entry.y;
        slot.tgtScale = entry.size;
        slot.startTime = now;
        dirty = true;
      } else if (
        snap &&
        (slot.srcX !== slot.tgtX ||
          slot.srcY !== slot.tgtY ||
          slot.srcScale !== slot.tgtScale)
      ) {
        slot.srcX = slot.tgtX;
        slot.srcY = slot.tgtY;
        slot.srcScale = slot.tgtScale;
        slot.startTime = now;
        dirty = true;
      }

      // Resolve active broadcast emoji for this player
      let newEmoji = -1;
      if (ps?.outgoingEmojis && ps.outgoingEmojis.length > 0) {
        for (const e of ps.outgoingEmojis) {
          if (e.recipientID === "AllPlayers") {
            const idx = this.emojiCharToIndex.get(e.message);
            if (idx !== undefined) {
              newEmoji = idx;
              break;
            }
          }
        }
      }
      if (newEmoji !== slot.emojiAtlasIdx) {
        slot.emojiAtlasIdx = newEmoji;
        dirty = true;
      }

      // Resolve status data from per-player map — diff each field
      const sd = statusData?.get(slot.static.smallID);
      const crown = sd?.crown ?? false;
      const traitor = sd?.traitor ?? false;
      const disconnected = sd?.disconnected ?? false;
      const inDoomsdayClock = sd?.inDoomsdayClock ?? false;
      const doomsdayClockDraining = sd?.doomsdayClockDraining ?? false;
      const doomsdayClockDecaying = sd?.doomsdayClockDecaying ?? false;
      const doomsdayClockWarnProgress = sd?.doomsdayClockWarnProgress ?? 0;
      const alliance = sd?.alliance ?? false;
      const allianceReq = sd?.allianceReq ?? false;
      const target = sd?.target ?? false;
      const embargo = sd?.embargo ?? false;
      const nukeActive = sd?.nukeActive ?? false;
      const nukeTargetsMe = sd?.nukeTargetsMe ?? false;
      const traitorRemainingTicks = sd?.traitorRemainingTicks ?? 0;
      const allianceFraction = sd?.allianceFraction ?? 0;
      const allianceRemainingTicks = sd?.allianceRemainingTicks ?? 0;

      if (
        crown !== slot.crown ||
        traitor !== slot.traitor ||
        disconnected !== slot.disconnected ||
        inDoomsdayClock !== slot.inDoomsdayClock ||
        doomsdayClockDraining !== slot.doomsdayClockDraining ||
        doomsdayClockDecaying !== slot.doomsdayClockDecaying ||
        doomsdayClockWarnProgress !== slot.doomsdayClockWarnProgress ||
        alliance !== slot.alliance ||
        allianceReq !== slot.allianceReq ||
        target !== slot.target ||
        embargo !== slot.embargo ||
        nukeActive !== slot.nukeActive ||
        nukeTargetsMe !== slot.nukeTargetsMe ||
        traitorRemainingTicks !== slot.traitorRemainingTicks ||
        allianceFraction !== slot.allianceFraction ||
        allianceRemainingTicks !== slot.allianceRemainingTicks
      ) {
        slot.crown = crown;
        slot.traitor = traitor;
        slot.disconnected = disconnected;
        slot.inDoomsdayClock = inDoomsdayClock;
        slot.doomsdayClockDraining = doomsdayClockDraining;
        slot.doomsdayClockDecaying = doomsdayClockDecaying;
        slot.doomsdayClockWarnProgress = doomsdayClockWarnProgress;
        slot.alliance = alliance;
        slot.allianceReq = allianceReq;
        slot.target = target;
        slot.embargo = embargo;
        slot.nukeActive = nukeActive;
        slot.nukeTargetsMe = nukeTargetsMe;
        slot.traitorRemainingTicks = traitorRemainingTicks;
        slot.allianceFraction = allianceFraction;
        slot.allianceRemainingTicks = allianceRemainingTicks;
        dirty = true;
      }

      if (dirty) this.writePlayerDataRow(slot);
    }

    // Update alive/dead status for players not in the names map
    for (const [pid, slot] of this.slots) {
      if (!names.has(pid) && slot.alive) {
        slot.alive = false;
        this.writePlayerDataRow(slot);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Capacity
  // -------------------------------------------------------------------------

  /**
   * Grow the per-player CPU mirrors and data textures to hold at least
   * `needed` players (doubling, so a stream of late joiners reallocates
   * rarely). Capped at the 12-bit small-ID range and at what the tallest
   * texture (LINES_PER_PLAYER rows per player) may be on this GPU. Rows keep
   * their slot index, so existing contents are copied as a prefix.
   */
  private growCapacity(needed: number): void {
    const gl = this.gl;
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const limit = Math.min(
      MAX_NAMEPLATE_PLAYERS,
      Math.floor(maxTex / LINES_PER_PLAYER),
    );
    if (this.maxPlayers >= limit) return;
    const next = Math.min(limit, Math.max(needed, this.maxPlayers * 2));
    const textRows = next * LINES_PER_PLAYER;

    const playerData = new Float32Array(PLAYER_DATA_COLS * next * 4);
    playerData.set(this.cpuPlayerData);
    this.cpuPlayerData = playerData;
    const stringData = new Uint8Array(MAX_CHARS * textRows);
    stringData.set(this.cpuStringData);
    this.cpuStringData = stringData;
    const cursorData = new Float32Array(MAX_CHARS * textRows);
    cursorData.set(this.cpuCursorData);
    this.cpuCursorData = cursorData;

    resizeDataTexture(
      gl,
      this.stringTex,
      MAX_CHARS,
      textRows,
      gl.R8UI,
      gl.RED_INTEGER,
      gl.UNSIGNED_BYTE,
      stringData,
    );
    resizeDataTexture(
      gl,
      this.cursorTex,
      MAX_CHARS,
      textRows,
      gl.R32F,
      gl.RED,
      gl.FLOAT,
      cursorData,
    );
    resizeDataTexture(
      gl,
      this.playerDataTex,
      PLAYER_DATA_COLS,
      next,
      gl.RGBA32F,
      gl.RGBA,
      gl.FLOAT,
      playerData,
    );

    this.maxPlayers = next;
    this.iconProgram.setMaxPlayers(next);
    this.statusIconProgram.setMaxPlayers(next);
    this.debugProgram.setMaxPlayers(next);
  }

  // -------------------------------------------------------------------------
  // Texture sub-update helpers
  // -------------------------------------------------------------------------

  /** Lay out a string into CPU buffers (flushed to GPU in draw). Returns halfWidth. */
  private uploadStringRow(row: number, text: string): number {
    const halfWidth = layoutString(
      text,
      this.glyph,
      this.kernTable,
      this.stringRow,
      this.cursorRow,
    );

    const off = row * MAX_CHARS;
    this.cpuStringData.set(this.stringRow, off);
    this.cpuCursorData.set(this.cursorRow, off);
    this.stringDataDirty = true;
    this.cursorDataDirty = true;

    return halfWidth;
  }

  /** Pack player data into the CPU buffer (flushed to GPU in draw). */
  private writePlayerDataRow(slot: PlayerSlot): void {
    const d = this.cpuPlayerData;
    const off = slot.index * (PLAYER_DATA_COLS * 4); // 4 floats per RGBA texel

    // Column 0: srcX, srcY, srcScale, startTime
    d[off + 0] = slot.srcX;
    d[off + 1] = slot.srcY;
    d[off + 2] = slot.srcScale;
    d[off + 3] = slot.startTime;

    // Column 1: tgtX, tgtY, tgtScale, alive
    d[off + 4] = slot.tgtX;
    d[off + 5] = slot.tgtY;
    d[off + 6] = slot.tgtScale;
    d[off + 7] = slot.alive ? 1.0 : 0.0;

    // Column 2: player territory color (r, g, b) + alpha
    const color = this.playerColors.get(slot.playerID) ?? [0, 0, 0];
    d[off + 8] = color[0];
    d[off + 9] = color[1];
    d[off + 10] = color[2];
    d[off + 11] = 1.0;

    // Column 3: nameLen, troopLen, nameShade, nameHalfWidth
    // Name fill darkens by type: human black, nation a bit gray, bot greyer.
    const ns = this.settings.name;
    let nameShade = 0.0;
    if (slot.static.playerType === PlayerTypeEnum.Nation) {
      nameShade = ns.nameShadeNation;
    } else if (slot.static.playerType === PlayerTypeEnum.Bot) {
      nameShade = ns.nameShadeBot;
    }
    d[off + 12] = slot.nameLen;
    d[off + 13] = slot.troopLen;
    d[off + 14] = nameShade;
    d[off + 15] = slot.nameHalfWidth;

    // Column 4: flagLayerIdx, emojiAtlasIdx, smallID, doomsdayClock state
    // (0 none, 1.0-1.49 danger -> blinking skull, 2 draining -> steady skull,
    // 3 decaying -> steady RED skull, i.e. territory is rotting away).
    // The warn-countdown progress (0->1) is packed into the danger value's
    // fraction so the shader can blink faster as drain nears; it stays < 1.5 so
    // the draining threshold is untouched.
    d[off + 16] = slot.flagLayerIdx;
    d[off + 17] = slot.emojiAtlasIdx;
    d[off + 18] = slot.static.smallID;
    d[off + 19] = slot.doomsdayClockDecaying
      ? 3.0
      : slot.doomsdayClockDraining
        ? 2.0
        : slot.inDoomsdayClock
          ? 1.0 + slot.doomsdayClockWarnProgress * 0.49
          : 0.0;

    // Column 5: crown, traitor, disconnected, alliance
    d[off + 20] = slot.crown ? 1.0 : 0.0;
    d[off + 21] = slot.traitor ? 1.0 : 0.0;
    d[off + 22] = slot.disconnected ? 1.0 : 0.0;
    d[off + 23] = slot.alliance ? 1.0 : 0.0;

    // Column 6: allianceReq, target, embargo, nukeActive
    d[off + 24] = slot.allianceReq ? 1.0 : 0.0;
    d[off + 25] = slot.target ? 1.0 : 0.0;
    d[off + 26] = slot.embargo ? 1.0 : 0.0;
    d[off + 27] = slot.nukeActive ? 1.0 : 0.0;

    // Column 7: nukeTargetsMe, traitorRemainingTicks, allianceFraction, allianceRemainingTicks
    d[off + 28] = slot.nukeTargetsMe ? 1.0 : 0.0;
    d[off + 29] = slot.traitorRemainingTicks;
    d[off + 30] = slot.allianceFraction;
    d[off + 31] = slot.allianceRemainingTicks;

    // Column 8: crownLayerIdx (crown cosmetic), verified badge, statusIconCount, free
    d[off + 32] = slot.crownLayerIdx;
    d[off + 33] = slot.static.verified === true ? 1.0 : 0.0;
    // Count of active status-row icons so shaders don't recompute it independently.
    d[off + 34] = [
      slot.crown,
      slot.traitor,
      slot.disconnected,
      slot.alliance,
      slot.allianceReq,
      slot.target,
      slot.embargo,
      slot.nukeActive,
      slot.inDoomsdayClock || slot.doomsdayClockDraining,
    ].filter(Boolean).length;
    d[off + 35] = 0.0;

    this.playerDataDirty = true;
  }

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  setHighlightOwner(ownerID: number): void {
    this.highlightOwnerID = ownerID;
  }

  setMouseWorldPos(x: number, y: number): void {
    this.mouseWorldX = x;
    this.mouseWorldY = y;
  }

  /**
   * Find the player whose name plate (name + troops + flag + emoji/status row
   * + verified badge) is under the cursor, so the whole plate can fade as a
   * unit. Mirrors the lerp + sizing math in name.vert.glsl and
   * status-icon.vert.glsl. `targetFloor` is the targeted plates' floor
   * (targetPlateFloor). Returns the smallID, or 0 for none.
   */
  private hitTestNamePlate(
    now: number,
    cameraMatrix: Float32Array,
    targetFloor: number,
  ): number {
    const mx = this.mouseWorldX;
    const my = this.mouseWorldY;
    const ns = this.settings.name;
    // Match the camera-scale calculation in the name shaders.
    const cameraScale = Math.hypot(cameraMatrix[0], cameraMatrix[3]);
    // The scale a targeted plate is boosted to (see below).
    const targetWorldScale = targetFloor / (this.fontBase * cameraScale);
    // How far a plate reaches from where it stands, in line heights: up to
    // its highest row, down past its troops, and sideways past the name to
    // the flag or the verified badge.
    const reachUp = Math.max(0.775, ns.emojiRowOffset, ns.statusRowOffset);
    const reachDown = 1.1 + 0.5 * ns.troopSizeMultiplier;
    const reachSide = 1.2 * FLAG_ASPECT;
    for (const slot of this.slots.values()) {
      if (!slot.alive) continue;
      // Plates far from the cursor are passed over at once: wherever its
      // glide has it this frame, and however large, a plate stays in this
      // box (one world unit wider, for rounding).
      let largest = this.nameWorldScale(Math.max(slot.srcScale, slot.tgtScale));
      if (slot.target) largest = Math.max(largest, targetWorldScale);
      const largestLineH = this.fontBase * largest;
      const sideways = slot.nameHalfWidth * largest + largestLineH * reachSide;
      if (
        mx < Math.min(slot.srcX, slot.tgtX) - sideways - 1 ||
        mx > Math.max(slot.srcX, slot.tgtX) + sideways + 1 ||
        my < Math.min(slot.srcY, slot.tgtY) - largestLineH * reachUp - 1 ||
        my > Math.max(slot.srcY, slot.tgtY) + largestLineH * reachDown + 1
      ) {
        continue;
      }
      const t = Math.min(
        1 - Math.exp(-ns.lerpSpeed * (now - slot.startTime)),
        1,
      );
      const wx = slot.srcX + (slot.tgtX - slot.srcX) * t;
      const wy = slot.srcY + (slot.tgtY - slot.srcY) * t;
      const ws = slot.srcScale + (slot.tgtScale - slot.srcScale) * t;
      let nameWorldScale = this.nameWorldScale(ws);
      let lineH = this.fontBase * nameWorldScale;
      const screenSize = lineH * cameraScale;
      // The shaders enlarge targeted nameplates to the target floor so they
      // stay visible at any zoom. Apply the same boost to the hit-test bounds.
      if (slot.target && screenSize < targetFloor) {
        const boost = targetFloor / screenSize;
        nameWorldScale *= boost;
        lineH = this.fontBase * nameWorldScale;
      }

      const halfW = slot.nameHalfWidth * nameWorldScale;
      let left = wx - halfW;
      let right = wx + halfW;
      if (slot.flagLayerIdx >= 0) left -= lineH * 1.2 * FLAG_ASPECT;

      // Name line (flag is slightly taller); emoji/status rows sit above it.
      let top = wy - lineH * 0.6;
      const hasStatus =
        slot.crown ||
        slot.traitor ||
        slot.disconnected ||
        slot.alliance ||
        slot.allianceReq ||
        slot.target ||
        slot.embargo ||
        slot.nukeActive ||
        slot.inDoomsdayClock ||
        slot.doomsdayClockDraining ||
        slot.doomsdayClockDecaying;
      if (slot.emojiAtlasIdx >= 0) {
        top = wy - lineH * ns.emojiRowOffset;
      } else if (hasStatus) {
        top = wy - lineH * ns.statusRowOffset;
      }
      if (slot.static.verified === true) {
        right += lineH * 0.51;
        top = Math.min(top, wy - lineH * 0.775);
      }
      const bottom = wy + lineH * (1.1 + 0.5 * ns.troopSizeMultiplier);

      if (mx >= left && mx <= right && my >= top && my <= bottom) {
        return slot.static.smallID;
      }
    }
    return 0;
  }

  /**
   * A plate's name scale in world units when its player's size is `ws`,
   * before any target boost. Grows with `ws`. Mirrors name.vert.glsl.
   */
  private nameWorldScale(ws: number): number {
    const ns = this.settings.name;
    const baseSize = Math.max(1, Math.floor(ws));
    const nameSize = Math.max(4, Math.floor(baseSize * ns.nameScaleFactor));
    const nameScale = Math.min(baseSize * 0.25, ns.nameScaleCap);
    return (nameSize * nameScale) / this.fontSize;
  }

  draw(cameraMatrix: Float32Array, ambient: number): void {
    if (!this.textProgram.ready) return;
    if (this.slots.size === 0) return;

    const gl = this.gl;
    if (this.stringDataDirty) {
      gl.bindTexture(gl.TEXTURE_2D, this.stringTex);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        MAX_CHARS,
        this.maxPlayers * LINES_PER_PLAYER,
        gl.RED_INTEGER,
        gl.UNSIGNED_BYTE,
        this.cpuStringData,
      );
      this.stringDataDirty = false;
    }
    if (this.cursorDataDirty) {
      gl.bindTexture(gl.TEXTURE_2D, this.cursorTex);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        MAX_CHARS,
        this.maxPlayers * LINES_PER_PLAYER,
        gl.RED,
        gl.FLOAT,
        this.cpuCursorData,
      );
      this.cursorDataDirty = false;
    }
    if (this.playerDataDirty) {
      gl.bindTexture(gl.TEXTURE_2D, this.playerDataTex);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        PLAYER_DATA_COLS,
        this.maxPlayers,
        gl.RGBA,
        gl.FLOAT,
        this.cpuPlayerData,
      );
      this.playerDataDirty = false;
    }

    // From the canvas width the Camera's matrix is built on, not the drawing
    // buffer's, which the GPU may clamp below it on a huge canvas.
    const targetFloor = targetPlateFloor(
      this.settings.name.cullThreshold,
      gl.canvas.width,
      renderDpr(),
    );
    const fadeOwnerID = this.hitTestNamePlate(
      performance.now() / 1000,
      cameraMatrix,
      targetFloor,
    );

    this.textProgram.draw(
      cameraMatrix,
      this.settings,
      this.vao,
      this.maxPlayers,
      ambient,
      this.highlightOwnerID,
      fadeOwnerID,
      targetFloor,
    );
    this.statusIconProgram.draw(
      cameraMatrix,
      this.settings,
      this.vao,
      fadeOwnerID,
      targetFloor,
    );
    this.iconProgram.draw(
      cameraMatrix,
      this.settings,
      this.vao,
      fadeOwnerID,
      targetFloor,
    );

    if (this.settings.passEnabled.nameDebug) {
      this.debugProgram.draw(cameraMatrix, this.settings, this.vao);
    }
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  dispose(): void {
    const gl = this.gl;
    this.textProgram.dispose();
    this.iconProgram.dispose();
    this.flagAtlas.dispose();
    this.crownAtlas.dispose();
    this.statusIconProgram.dispose();
    this.debugProgram.dispose();
    gl.deleteTexture(this.glyphMetricsTex);
    gl.deleteTexture(this.cursorTex);
    gl.deleteTexture(this.stringTex);
    gl.deleteTexture(this.playerDataTex);
    gl.deleteVertexArray(this.vao);
  }
}
