import { PlayerType } from "@openfront/engine-api/game/GameTypes";
import { assetUrl } from "@openfront/shared/AssetUrls";
import {
  type EffectAttributesFor,
  type EffectType,
  findEffectForSlot,
  isNukeExplosionEffect,
  NUKE_EXPLOSION_TYPES,
  type NukeExplosionAttributes,
} from "@openfront/shared/CosmeticSchemas";
import {
  type EffectSetting,
  effectStyle,
  isNewExplosionStyle,
  isPixelsStyle,
  type NewExplosionStyle,
  readSetting,
} from "@openfront/shared/EffectSettings";
import { STAFF_ROLES } from "@openfront/shared/StaffTag";
import type { PlayerCosmetics } from "@openfront/shared/WireSchemas";
import type { AmbientFx } from "./AmbientFx";
import { staffTagText } from "./components/StaffTag";
import { getCachedCosmetics } from "./CosmeticsCache";
import { explosionColors } from "./ExplosionColors";
import { buildTerrainRowSpans } from "./render/frame/derive/TerrainRowSpans";
import { uploadFrameData } from "./render/frame/Upload";
import { themeProvider } from "./theme/ThemeProvider";
// Type-only: a value import would pull GPURenderer and its `.glsl?raw` shader
// imports into any non-Vite consumer (e.g. the Node perf harness).
import type {
  MapRenderer,
  PlayerStatic,
  SpawnCenter,
  TeamMarker,
} from "./render/gl";
import {
  type NukeExplosionRenderParams,
  type PlayerNameStatic,
  type UnitState,
} from "./render/types";
// Value import from the leaf module (not the ./render/gl barrel) so non-Vite
// consumers don't pull in GPURenderer and its shaders — see note above.
import {
  EFFECT_PALETTE_BLOCKS,
  MAX_TRAIL_COLORS,
} from "./render/gl/utils/ColorUtils";
import type { PaletteEffectAttributes } from "./render/gl/utils/EffectPalette";
import {
  catalogEffectAttributes,
  PALETTE_SIZE,
  type PaletteEffectType,
  writePaletteEntry,
  writePatternEntry,
  writePlayerEffects,
} from "./render/gl/utils/PlayerPalette";
import { UNIT_TYPE_TO_NUKE_TYPE } from "./render/types/UnitType";
import type { GameView, PlayerView } from "./view";

// A human player counts as "small" (and glows) at or below this fraction of the
// map; the glow is suppressed for a grace window after the game starts.
const SMALL_PLAYER_MAX_MAP_FRACTION = 0.002; // 0.2%
const SMALL_PLAYER_GLOW_GRACE_SECONDS = 60;
// The set is a visual aid, not tick-critical, so rescan ~once a second
// (10 ticks) instead of every tick.
const SMALL_PLAYER_GLOW_RESCAN_TICKS = 10;
// Nation teammates' spawn stars are drawn at this fraction of a human's.
const NATION_MARKER_SCALE = 0.6;

// Attribute → render-param mappings:
//   size      = the ring's final WIDTH (diameter) in world tiles when it fades
//               out — absolute, so maxRadius = size / 2 regardless of bomb type.
//   speed     = world tiles/s the ring's width grows, so the effect lasts
//               size / speed seconds (the pass clamps the duration).
//   thickness = the ring band's thickness in world tiles.
//   transitionSpeed passes through as the palette step rate (colors/s).

/** Resolve a nuke-explosion cosmetic's catalog attributes into render params. */
export function attributesToExplosionParams(
  attrs: NukeExplosionAttributes,
): NukeExplosionRenderParams {
  const palette = explosionColors(attrs.colors);
  if (isNewExplosionStyle(attrs)) return newStyleParams(attrs, palette);
  // Owned items keep their values as written: no clamping here.
  const base = {
    colors: palette,
    maxRadius: attrs.size / 2,
    speed: attrs.speed,
    thickness: attrs.thickness,
    transitionSpeed: attrs.transitionSpeed ?? 0,
  };
  return attrs.type === "sparkles"
    ? { ...base, type: "sparkles", density: attrs.density }
    : attrs.type === "embers"
      ? { ...base, type: "embers", density: attrs.density }
      : { ...base, type: "shockwave" };
}

// What every style with knobs has besides them.
const SHARED_KEYS = ["size", "speed", "transitionSpeed", "pixelSize", "hold"];

function newStyleParams(
  attrs: Extract<NukeExplosionAttributes, { type: NewExplosionStyle }>,
  colors: NukeExplosionRenderParams["colors"],
): NukeExplosionRenderParams {
  const { type } = attrs;
  const { settings } = effectStyle("nukeExplosion", type)!;
  const read = (setting: EffectSetting) =>
    readSetting(setting, attrs[setting.key], attrs.nukeType);
  const named = (key: string) => read(settings.find((s) => s.key === key)!);
  const base = {
    colors,
    maxRadius: named("size") / 2,
    speed: named("speed"),
    transitionSpeed: named("transitionSpeed"),
  };
  if (type === "shockwaveRing") {
    return { ...base, type, thickness: named("thickness") };
  }
  if (type === "sparklesStars") {
    return {
      ...base,
      type,
      density: named("density"),
      starArm: named("starArm"),
    };
  }
  // Not every style offers Impact.
  const impact = settings.find((s) => s.key === "hold");
  const hold = impact ? { hold: read(impact) } : {};
  if (isPixelsStyle(type)) {
    return {
      ...base,
      ...hold,
      type,
      thickness: named("thickness"),
      density: named("density"),
      dither: named("dither"),
    };
  }
  // Thunder has only two.
  const [a, b, c = 0] = settings
    .filter((s) => !SHARED_KEYS.includes(s.key))
    .map(read);
  const pixelSize = named("pixelSize");
  return { ...base, ...hold, type, knobs: [a, b, c], pixelSize };
}

/**
 * The renderer-side glue between GameView (which already builds the full
 * FrameData each tick) and the WebGL view. Two responsibilities:
 *
 *   1. Palette management — translate PlayerView colors into a Float32Array
 *      the renderer uploads to a 1D texture, and call view.addPlayers() when
 *      new players appear (this is a renderer-side lifecycle event, not part
 *      of FrameData).
 *   2. Per-tick upload — pass the FrameData to the renderer's uploadFrameData
 *      helper, which dispatches to all the view.update*() methods.
 */
export class WebGLFrameBuilder {
  private readonly palette: Float32Array;
  // Per-player effect palette, keyed by smallID. Layout is
  // 4096×(MAX_TRAIL_COLORS·EFFECT_PALETTE_BLOCKS): block 0 (rows 0–7) =
  // transportShipTrail, block 1 (rows 8–15) = nukeTrail, block 2 (rows 16–23)
  // = structures, block 3 (rows 24–31) = warship, block 4 (rows 32–39) =
  // train, block 5 (rows 40–47) = railroad. Consumed by TrailPass (block from
  // the trail tile's nuke bit), StructurePass (block 2), UnitPass (blocks 3
  // and 4), and RailroadPass (block 5).
  private readonly effectPalette: Float32Array;
  private readonly patternMeta: Float32Array;
  private readonly patternData: Uint8Array;

  private readonly knownSmallIDs = new Set<number>();
  /**
   * smallIDs whose trail effect has been resolved into the effect palette.
   * Separate from knownSmallIDs because effect resolution depends on the
   * cosmetics catalog, which may not be loaded the tick a player is first seen
   * — keeping it separate lets us retry next tick instead of skipping forever.
   */
  private readonly effectResolved = new Set<number>();
  /** Whether the effects were resolved with the boat wakes on. */
  private boatWakes = false;
  /** Explosion styles, with their bomb, that the renderer has been told to get ready. */
  private readonly preparedExplosions = new Set<string>();
  /**
   * Effect-editor overrides (debug GUI): catalog-shaped attributes that
   * replace the LOCAL player's equipped effect per type — this client's
   * rendering only. Trail / structures / warship / train / railroad
   * overrides are applied by syncPlayerEffects (the
   * local player is re-resolved on change); the nukeExplosion override is
   * applied per detonation in resolveDeadUnitExplosions.
   */
  private readonly effectOverrides = new Map<
    EffectType,
    EffectAttributesFor<EffectType>
  >();
  /**
   * Set once any override has been applied: the local player then resolves
   * through the override path even after the last override is removed, so
   * the entries it wrote get cleared (also when no catalog is loaded).
   */
  private effectOverridesUsed = false;
  /**
   * Last spawn tile pushed to the renderer per smallID. Players can re-pick
   * spawn during the spawn phase, so this tracks the latest value rather than
   * just first-seen — re-uploads only when the tile actually changes.
   */
  private readonly lastSpawnTile = new Map<number, number>();
  /** Skin atlas allocated once on first syncPlayers — player set is locked at game start. */
  private skinsInitialized = false;
  // The renderer needs to know which player is "me" so affiliation tint,
  // unit colors, and SAM-radius perspective work. Push it once the local
  // player's update arrives (may take several ticks during join).
  private localPlayerSmallID = 0;

  constructor(
    private readonly view: MapRenderer,
    private readonly ambientFx?: AmbientFx,
  ) {
    this.palette = new Float32Array(PALETTE_SIZE * 2 * 4);
    this.effectPalette = new Float32Array(
      PALETTE_SIZE * MAX_TRAIL_COLORS * EFFECT_PALETTE_BLOCKS * 4,
    );
    this.patternMeta = new Float32Array(PALETTE_SIZE * 4);
    this.patternData = new Uint8Array(PALETTE_SIZE * 1024);
  }

  /** Drop internal caches to force a full re-upload of state on the next update(). */
  clearCaches(): void {
    this.knownSmallIDs.clear();
    this.effectResolved.clear();
    this.preparedExplosions.clear();
    // Effect uploads are change-driven against this mirror; the restored GPU
    // texture starts zeroed, so the mirror must too or nothing re-uploads.
    this.effectPalette.fill(0);
    this.lastSpawnTile.clear();
    this.localPlayerSmallID = 0;
    this.skinsInitialized = false;
  }

  /**
   * After the renderer's context is restored, WebGL has lost all textures
   * and geometry: upload the whole simulation state again.
   */
  restoreContext(gameView: GameView): void {
    this.clearCaches();
    const view = this.view;
    const mapWidth = gameView.width();
    const mapHeight = gameView.height();

    // Full upload of terrain, territory & trail state
    const mapSize = mapWidth * mapHeight;
    const allTerrain = new Uint8Array(mapSize);
    for (let i = 0; i < mapSize; i++) {
      allTerrain[i] = gameView.terrainByte(i);
    }
    view.applyTerrainRects(
      [{ x: 0, y: 0, w: mapWidth, h: mapHeight }],
      allTerrain,
    );

    const frameData = gameView.frameData();
    view.uploadTileAndTrailState(frameData.tileState, frameData.trailState);

    // Structures, railroads and relations normally skip GPU upload unless
    // marked dirty, now force
    view.updateStructures(frameData.units as Map<number, UnitState>);
    view.uploadRailroadState(frameData.railroadState);
    view.updateRelations(frameData.relationMatrix, frameData.relationSize);

    this.update(gameView);
  }

  /**
   * Re-write every player's palette entry from their current (possibly re-themed)
   * colors and re-upload just the palette texture. Used after a mid-game theme
   * change (e.g. toggling colorblind mode) so existing territories re-color
   * without re-syncing players, skins, or spawns.
   */
  refreshPalette(gameView: GameView): void {
    for (const p of gameView.players()) {
      writePaletteEntry(
        this.palette,
        p.smallID(),
        p.territoryColor(),
        p.borderColor(),
      );
    }
    this.view.updatePalette(this.palette);
  }

  /**
   * Re-resolve every player's display name (e.g. after toggling the
   * anonymous-names setting) and push it to the renderer so the names drawn on
   * the map switch live, matching the leaderboard.
   */
  refreshNames(gameView: GameView): void {
    const displayNames = new Map<string, PlayerNameStatic>();
    for (const p of gameView.players()) {
      displayNames.set(p.id(), playerNameStatic(p));
    }
    this.view.refreshNames(displayNames);
  }

  /**
   * Set (or clear with null) the effect-editor override for one effect type.
   * Takes effect on the next tick: the local player's effect entries are
   * re-resolved from overrides first, then the catalog.
   */
  setEffectOverride<T extends EffectType>(
    effectType: T,
    attrs: EffectAttributesFor<T> | null,
  ): void {
    if (attrs) this.effectOverrides.set(effectType, attrs);
    else this.effectOverrides.delete(effectType);
    this.effectOverridesUsed = true;
    if (this.localPlayerSmallID !== 0) {
      this.effectResolved.delete(this.localPlayerSmallID);
    }
  }

  private readonly highlightSetBuf = new Uint8Array(PALETTE_SIZE);
  private glowRescanTick = 0;

  update(gameView: GameView): void {
    this.syncPlayers(gameView);
    this.syncPlayerEffects(gameView);
    this.syncPlayerSpawns(gameView);
    this.syncLocalPlayer(gameView);
    this.syncSpawnOverlay(gameView);
    this.syncSmallPlayerGlow(gameView);
    this.syncTeamMarkers(gameView);
    this.syncTerrainDeltas(gameView);
    this.syncNukeImpacts(gameView);
    this.resolveDeadUnitExplosions(gameView);
    uploadFrameData(this.view, gameView.frameData());
    this.ambientFx?.update(performance.now());
  }

  /**
   * Attach the firing player's resolved nuke-explosion cosmetic to each dead
   * nuke event, so every client renders the shockwave in the owner's colors.
   * The effect is per-bomb-type: the detonating unit maps to a nukeType slot
   * (atom / hydro / mirvWarhead) and we resolve the player's selection for THAT
   * slot, so an atom effect only shows on atom bombs, etc. Runs before
   * uploadFrameData so the FX pass sees the params on the event; a player with no
   * selection for that bomb is left undefined (the shockwave falls back to default).
   */
  private resolveDeadUnitExplosions(gameView: GameView): void {
    const deadUnits = gameView.frameData().events.deadUnits;
    if (deadUnits.length === 0) return;
    const override = this.effectOverrides.get("nukeExplosion") as
      | NukeExplosionAttributes
      | undefined;
    const catalog = getCachedCosmetics();
    if (!catalog && !override) return; // Catalog not loaded yet — default FX this frame.
    for (const du of deadUnits) {
      if (!du.reachedTarget) continue; // SAM interceptions have no explosion cosmetic
      const nukeType = UNIT_TYPE_TO_NUKE_TYPE[du.unitType];
      if (!nukeType) continue; // not a shockwave-producing bomb
      // Effect-editor override: the local player's bombs of the edited type.
      if (
        override &&
        override.nukeType === nukeType &&
        du.ownerSmallID === this.localPlayerSmallID
      ) {
        du.explosion = attributesToExplosionParams(override);
        du.waitsForExplosion = true;
        continue;
      }
      if (!catalog) continue;
      // playerBySmallID throws on an unknown smallID; a stale/bad event must
      // not kill the frame builder — skip it (default FX).
      let player: ReturnType<GameView["playerBySmallID"]>;
      try {
        player = gameView.playerBySmallID(du.ownerSmallID);
      } catch {
        continue;
      }
      if (!player.isPlayer()) continue;
      const name = player.cosmetics.effects?.[nukeType]?.name;
      if (!name) continue;
      const effect = findEffectForSlot(catalog, nukeType, name);
      if (!effect || !isNukeExplosionEffect(effect)) continue;
      du.explosion = attributesToExplosionParams(effect.attributes);
    }
  }

  /**
   * Push each player's current spawn tile to the renderer as the skin anchor
   * (image center lines up with this tile). Players re-pick spawn during the
   * spawn phase, so we re-upload whenever the tile changes, not just on first
   * sighting. Once spawn phase ends, spawnTile is locked and this becomes a
   * no-op via the cache check.
   */
  private syncPlayerSpawns(gameView: GameView): void {
    for (const p of gameView.players()) {
      const smallID = p.smallID();
      const spawnTile = p.state.spawnTile;
      if (spawnTile === undefined) continue;
      if (this.lastSpawnTile.get(smallID) === spawnTile) continue;
      this.lastSpawnTile.set(smallID, spawnTile);
      this.view.setPlayerSpawn(
        smallID,
        gameView.x(spawnTile),
        gameView.y(spawnTile),
      );
    }
  }

  /**
   * Water-nuke conversions (land → water) mutate the underlying terrain.
   * Forward this tick's terrain-changed refs to the renderer so it can
   * re-upload those texels in both the RGBA color texture and the R8UI
   * water-detection texture used by railroads/bridges. Refs are batched into
   * per-row spans — a massive bomb changes tens of thousands of tiles, and
   * per-tile 1×1 uploads cost hundreds of ms of GL driver time.
   */
  private syncTerrainDeltas(gameView: GameView): void {
    const refs = gameView.recentlyUpdatedTerrainTiles();
    if (refs.length === 0) return;
    const { rects, bytes } = buildTerrainRowSpans(
      refs,
      gameView.width(),
      (ref) => gameView.terrainByte(ref),
    );
    this.view.applyTerrainRects(rects, bytes);
  }

  /**
   * Mark nukeable layer tiles as destroyed from this tick's nuke impacts.
   * Uses the full blast radius (both land and water tiles), not just the
   * terrain-changed subset.  Batches tile updates per layer for a single
   * GPU texture upload per nukeable layer.
   */
  private syncNukeImpacts(gameView: GameView): void {
    const nukedTiles = gameView.recentlyNukedTiles();
    if (nukedTiles.length === 0) return;
    const layers = gameView.layers();
    for (const layer of layers) {
      if (!layer.nukeable) continue;
      // Filter blast-radius tiles to only those matching this layer's
      // placement.  A water layer only needs water tiles destroyed; land
      // tiles in the blast radius are invisible to it (shader discards).
      const wantLand = layer.placement === "land";
      const tiles = nukedTiles.filter((t) => gameView.isLand(t) === wantLand);
      if (tiles.length === 0) continue;
      this.view.markLayerTilesDestroyed(layer.id, tiles);
    }
  }

  private syncLocalPlayer(gameView: GameView): void {
    const me = gameView.myPlayer();
    const sid = me?.smallID() ?? 0;
    if (sid === this.localPlayerSmallID) return;
    this.localPlayerSmallID = sid;
    this.view.setLocalPlayerID(sid);
    // Overrides set before the local player resolved apply to them now.
    if (sid !== 0 && this.effectOverridesUsed) {
      this.effectResolved.delete(sid);
    }
    // Players resolved before the local player couldn't tell who's a teammate.
    if (gameView.cosmeticVisibility().showFrom === "teammates") {
      this.refreshCosmetics(gameView);
    }
    if (me) {
      const rail = me.railColor().toRgb();
      this.view.setLocalRailColor(rail.r / 255, rail.g / 255, rail.b / 255);
    }
  }

  /**
   * Spawn-phase highlights: each already-spawned human player gets a colored
   * ring + tile glow around their starting territory. Pushed every tick
   * during spawn phase; the pass animates locally from the snapshot.
   */
  private syncSpawnOverlay(gameView: GameView): void {
    const inSpawnPhase = gameView.inSpawnPhase();
    // Past the spawn phase only the local ring can stay up (the tutorial
    // keeps it while a new player finds their territory).
    if (!inSpawnPhase && !gameView.ownSpawnRing()) {
      this.view.updateSpawnOverlay(false, []);
      return;
    }
    const me = gameView.myPlayer();
    const myTeam = me?.team() ?? null;
    const centers: SpawnCenter[] = [];
    for (const p of gameView.players()) {
      if (!p.isPlayer()) continue;
      const isSelf = me !== null && p.smallID() === me.smallID();
      const isTeammate = myTeam !== null && p.team() === myTeam && !isSelf;
      // Nations only take part as teammates (their ring), never as enemy
      // highlights.
      if (p.type() !== PlayerType.Human && !isTeammate) continue;
      const spawnTile = p.state.spawnTile;
      if (spawnTile === undefined) continue;
      if (!inSpawnPhase && !isSelf) continue;
      // myPlayer's ring pulses white→this color in SpawnOverlayPass: gold
      // when teamless, own territory tint in team games (matches teammates'
      // rings). Everyone else uses their territory tint directly.
      const c = p.territoryColor().toRgb();
      const useGold = isSelf && myTeam === null;
      centers.push({
        // spawnTile tracks the player's currently-selected spawn directly —
        // updates the same tick the player picks a new location (faster than
        // the nameData centroid which only refreshes every 2 ticks).
        x: gameView.x(spawnTile),
        y: gameView.y(spawnTile),
        r: useGold ? 1 : c.r / 255,
        g: useGold ? 0.84 : c.g / 255,
        b: useGold ? 0 : c.b / 255,
        isSelf,
        isTeammate,
      });
    }
    this.view.updateSpawnOverlay(inSpawnPhase, centers);
  }

  /**
   * Small-player glow: when the client "Highlight small players" setting is on,
   * collect the alive human players holding <=0.2% of the map and push their
   * smallIDs so the glow pass radiates around their territory. Skips the first
   * minute of play so everyone's tiny starting territory doesn't glow.
   * Client-only view — toggle it live in the settings.
   */
  private syncSmallPlayerGlow(gameView: GameView): void {
    // Strength (incl. off at 0) is read live in the glow pass; here we only
    // decide who qualifies. Skip spawn + the first minute.
    if (
      gameView.inSpawnPhase() ||
      gameView.elapsedGameSeconds() < SMALL_PLAYER_GLOW_GRACE_SECONDS
    ) {
      this.view.updateSmallPlayerGlow(null);
      return;
    }
    // Throttle the per-player scan + upload; the glow keeps rendering the last
    // set between rescans. The off/spawn/grace checks above run every tick, so
    // toggling off takes effect on the next tick (deferred while the game is
    // paused, since ticks stop; it clears on unpause).
    if (this.glowRescanTick++ % SMALL_PLAYER_GLOW_RESCAN_TICKS !== 0) return;
    // "% of the map" uses the same denominator the leaderboard/win-check use.
    const denom = gameView.numLandTiles() - gameView.numTilesWithFallout();
    if (denom <= 0) {
      this.view.updateSmallPlayerGlow(null);
      return;
    }
    const set = this.highlightSetBuf;
    set.fill(0);
    let any = false;
    for (const p of gameView.players()) {
      if (!p.isPlayer() || p.type() !== PlayerType.Human || !p.isAlive()) {
        continue;
      }
      if (p.numTilesOwned() / denom <= SMALL_PLAYER_MAX_MAP_FRACTION) {
        set[p.smallID()] = 1;
        any = true;
      }
    }
    this.view.updateSmallPlayerGlow(any ? set : null);
  }

  /**
   * Spawn phase in team games: a pulsing star over each teammate's spawn so
   * you can find your team while picking your own spot. Off once the spawn
   * phase ends and in games without teams.
   */
  private syncTeamMarkers(gameView: GameView): void {
    const me = gameView.myPlayer();
    if (!me || me.team() === null || !gameView.inSpawnPhase()) {
      this.view.updateTeamMarkers([]);
      return;
    }
    // The team's base color (not the per-player variation) so every star on
    // the map reads as "my team" at a glance.
    const c = themeProvider.current().teamColor(me.team()!).toRgb();
    const markers: TeamMarker[] = [];
    for (const p of gameView.players()) {
      if (!p.isPlayer() || p.smallID() === me.smallID()) continue;
      if (!p.isOnSameTeam(me)) continue;
      // spawnTile tracks the currently-selected spawn directly (see
      // syncSpawnOverlay); nameLocation lags it by a couple of ticks.
      const spawnTile = p.state.spawnTile;
      if (spawnTile === undefined) continue;
      markers.push({
        x: gameView.x(spawnTile),
        y: gameView.y(spawnTile),
        r: c.r / 255,
        g: c.g / 255,
        b: c.b / 255,
        // Human teammates get the full star; nations a smaller one so real
        // players stand out.
        scale: p.type() === PlayerType.Human ? 1 : NATION_MARKER_SCALE,
      });
    }
    this.view.updateTeamMarkers(markers);
  }

  private syncPlayers(gameView: GameView): void {
    if (!this.skinsInitialized) {
      this.skinsInitialized = true;
      // Hidden skins are registered too, so the cosmetics visibility settings
      // can reveal them mid-game.
      const urls = new Set<string>();
      for (const p of gameView.players()) {
        const url = p.equippedCosmetics.skin?.url;
        if (url) urls.add(assetUrl(url));
      }
      this.view.initSkinAtlas([...urls]);
    }
    const newPlayers: PlayerStatic[] = [];
    for (const p of gameView.players()) {
      const smallID = p.smallID();
      if (this.knownSmallIDs.has(smallID)) continue;
      this.knownSmallIDs.add(smallID);
      newPlayers.push(this.writePlayerCosmetics(p));
    }
    if (newPlayers.length > 0) {
      this.view.addPlayers(
        newPlayers,
        this.palette,
        this.patternMeta,
        this.patternData,
      );
    }
  }

  /**
   * Re-apply the cosmetics visibility settings mid-game: re-resolve which
   * cosmetics every player shows, rewrite their colors, skin, pattern, flag
   * and crown, and re-resolve their effects on the next update().
   */
  refreshCosmetics(gameView: GameView): void {
    gameView.refreshPlayerCosmetics();
    const players: PlayerStatic[] = [];
    for (const p of gameView.players()) {
      if (!this.knownSmallIDs.has(p.smallID())) continue;
      players.push(this.writePlayerCosmetics(p));
    }
    this.view.updatePlayerCosmetics(
      players,
      this.palette,
      this.patternMeta,
      this.patternData,
    );
    this.effectResolved.clear();
    // Ticks (and so update()) stop while the game is paused.
    this.syncPlayerEffects(gameView);
  }

  /**
   * Write a player's palette entry, skin and pattern for upload, and return
   * their renderer header. Also clears whatever a now-hidden cosmetic wrote.
   */
  private writePlayerCosmetics(p: PlayerView): PlayerStatic {
    const smallID = p.smallID();
    writePaletteEntry(
      this.palette,
      smallID,
      p.territoryColor(),
      p.borderColor(),
    );

    // p.cosmetics.flag has already been server-resolved to either a full URL
    // or a relative asset path (e.g. "/flags/US.svg" or a CDN URL for a
    // custom flag). assetUrl() passes URLs through and rewrites paths.
    const flagRef = p.cosmetics.flag;
    const flagUrl = flagRef ? assetUrl(flagRef) : undefined;

    // Crown cosmetic: already server-resolved to the catalog image URL.
    const crownRef = p.cosmetics.crown?.url;
    const crownUrl = crownRef ? assetUrl(crownRef) : undefined;

    if (p.equippedCosmetics.skin?.url) {
      const skinUrl = p.cosmetics.skin?.url;
      this.view.setPlayerSkin(smallID, skinUrl ? assetUrl(skinUrl) : null);
    }

    writePatternEntry(
      this.patternMeta,
      this.patternData,
      smallID,
      p.drawnPattern,
    );

    return {
      ...p.static,
      ...playerNameStatic(p),
      flag: flagUrl,
      crown: crownUrl,
      verified: p.cosmetics.verified === true,
      color: p.territoryColor().toHex(),
    };
  }

  /**
   * Resolve each player's transport-ship-trail effect into the effect palette.
   * A player's resolved cosmetic is just { name, effectType }; the style and
   * colors live in the catalog, so we look them up via the cached cosmetics.
   * Decoupled from syncPlayers' first-seen guard: if the catalog isn't loaded
   * yet we leave the player unresolved and retry next tick (the trail keeps its
   * territory color meanwhile). Re-uploads the effect texture only when a
   * recognized style was actually written.
   */
  private syncPlayerEffects(gameView: GameView): void {
    // There are no settings while the graphics context is lost: then it stays as it was.
    const { mapOverlay } = this.view.getSettings();
    const boatWakes = mapOverlay?.boatWakes ?? this.boatWakes;
    if (boatWakes !== this.boatWakes) {
      this.boatWakes = boatWakes;
      this.effectResolved.clear();
    }
    const catalog = getCachedCosmetics();
    let dirty = false;
    for (const p of gameView.players()) {
      const smallID = p.smallID();
      if (this.effectResolved.has(smallID)) continue;
      // Effect-editor overrides apply to the local player only and don't need
      // the catalog; everyone else waits for it (retry on a later tick).
      const overrides =
        smallID === this.localPlayerSmallID && this.effectOverridesUsed
          ? this.effectOverrides
          : null;
      if (!catalog && !overrides) continue;
      // An override-only player (catalog still loading) is re-checked each
      // tick so their real cosmetics resolve once the catalog arrives.
      if (catalog) this.effectResolved.add(smallID);

      const attrsFor = (effectType: PaletteEffectType) =>
        (overrides?.get(effectType) as PaletteEffectAttributes | undefined) ??
        (catalog
          ? catalogEffectAttributes(catalog, p.cosmetics.effects, effectType)
          : undefined);
      const changed = writePlayerEffects(
        this.effectPalette,
        smallID,
        attrsFor,
        gameView,
        boatWakes,
      );
      if (changed) {
        dirty = true;
      }

      this.prepareExplosion(
        overrides?.get("nukeExplosion") as NukeExplosionAttributes | undefined,
      );
      if (catalog) this.prepareExplosions([p.cosmetics]);
    }
    if (dirty) this.view.updateEffectPalette(this.effectPalette);
  }

  /**
   * Has the renderer get the explosions in these cosmetics ready before their
   * first blast. Without the catalog it does nothing: update() does it later.
   */
  prepareExplosions(cosmetics: Iterable<PlayerCosmetics>): void {
    const catalog = getCachedCosmetics();
    if (!catalog) return;
    for (const { effects } of cosmetics) {
      for (const nukeType of NUKE_EXPLOSION_TYPES) {
        const name = effects?.[nukeType]?.name;
        if (!name) continue;
        const effect = findEffectForSlot(catalog, nukeType, name);
        if (effect && isNukeExplosionEffect(effect)) {
          this.prepareExplosion(effect.attributes);
        }
      }
    }
  }

  /** The same for one item, once for each style and bomb. */
  private prepareExplosion(attrs: NukeExplosionAttributes | undefined): void {
    // The retired styles are drawn the old way, which needs nothing.
    if (attrs === undefined || !isNewExplosionStyle(attrs)) return;
    const { type, nukeType } = attrs;
    const key = `${type} ${nukeType}`;
    if (this.preparedExplosions.has(key)) return;
    this.preparedExplosions.add(key);
    this.view.prepareExplosion(type, nukeType);
  }
}

/**
 * A player's name as the name pass draws it. displayName() honors the
 * anonymous-names setting (static.displayName is always the real name) and
 * opens with the staff tag when staffRole() is set; the pass colours that
 * many glyphs.
 */
export function playerNameStatic(p: PlayerView): PlayerNameStatic {
  const staff = p.staffRole();
  return {
    displayName: p.displayName(),
    staff: staff === null ? 0 : STAFF_ROLES.indexOf(staff) + 1,
    staffTagLength: staff === null ? 0 : staffTagText(staff).length,
  };
}
