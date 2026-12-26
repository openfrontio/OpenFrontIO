import { assetUrl } from "@openfront/shared/AssetUrls";
import {
  type Effect,
  isNukeExplosionEffect,
  type NukeExplosionAttributes,
  type Pattern,
  type Skin,
} from "@openfront/shared/CosmeticSchemas";
import {
  html,
  LitElement,
  nothing,
  type PropertyValues,
  type TemplateResult,
} from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { ResolvedCosmetic } from "../../Cosmetics";
import {
  RAILROAD_EFFECT_BLOCK,
  STRUCTURES_EFFECT_BLOCK,
  TRAIN_EFFECT_BLOCK,
  WARSHIP_EFFECT_BLOCK,
} from "../../render/gl/utils/ColorUtils";
import { renderDpr } from "../../render/gl/utils/Dpr";
import {
  type PaletteEffectAttributes,
  parseEffectColors,
} from "../../render/gl/utils/EffectPalette";
import { CosmeticPreviewRenderer } from "../../render/preview/CosmeticPreviewRenderer";
import { loadPreviewMap } from "../../render/preview/loadPreviewMap";
import {
  LOOK_ANCHORS,
  LOOK_BOUNDS,
  LOOK_ENEMY_OWNER_ID,
  LOOK_FOCUS,
  type LookBounds,
  type LookConfig,
  type LookNamePlacement,
  lookPartAt,
} from "../../render/preview/LookScene";
import {
  UT_ATOM_BOMB,
  UT_HYDROGEN_BOMB,
  UT_MIRV,
} from "../../render/types/UnitType";
import { translateText } from "../../Utils";
import { attributesToExplosionParams } from "../../WebGLFrameBuilder";

/** What the player wears: their equipped items, by inventory slot. */
export interface MapLookEquipped {
  skin: ResolvedCosmetic | null;
  /** Effect slot (EFFECT_SLOTS) → the equipped effect, if any. */
  effects: Readonly<Record<string, ResolvedCosmetic | null>>;
}

/** A clickable part of the map: where it is (map tiles) and what it opens. */
export interface MapLookHotspot {
  key: string;
  label: string;
  x: number;
  y: number;
  active: boolean;
}

/** The player's name label, drawn over their territory as in a match. */
export interface MapLookName {
  name: string;
  flag: ResolvedCosmetic | null;
  crown: ResolvedCosmetic | null;
}

/** Which bomb the scene drops: the blast slot the player is looking at. */
export type MapLookNukeSlot = "atom" | "hydro" | "mirvWarhead";

const NUKE_UNIT: Readonly<Record<MapLookNukeSlot, string>> = {
  atom: UT_ATOM_BOMB,
  hydro: UT_HYDROGEN_BOMB,
  mirvWarhead: UT_MIRV,
};

/** The effect-palette block each palette effect slot lights up (as in-game). */
const EFFECT_BLOCKS: Readonly<Record<string, number>> = {
  transportShipTrail: 0,
  nukeTrail: 1,
  structures: STRUCTURES_EFFECT_BLOCK,
  warship: WARSHIP_EFFECT_BLOCK,
  train: TRAIN_EFFECT_BLOCK,
  railroad: RAILROAD_EFFECT_BLOCK,
};

/** How long the camera takes to fly to a part. */
const FLIGHT_MS = 700;

// Name plates, matched to the in-game name pass: Overpass Bold (the MSDF
// atlas's face), an outline 1.4px wide, flags at the atlas cell's aspect.
// Plates are laid out at NAME_PX per line, then scaled to their size on the
// map (LookNamePlacement.lineHeight).
const NAME_FONT = "OpenFrontNames, sans-serif";
const NAME_PX = 16;
// The tallest a name line gets on screen, in CSS pixels. Zoomed out, names
// scale with the map as in a match; zoomed in, they stop growing here so
// they never cover the part being changed.
const NAME_MAX_PX = 20;
// While the flag or crown is being changed the plate is the subject, so it
// may grow to this.
const NAME_MAX_PX_PLATE = 40;
const OUTLINE_PX = 1.4;
const FLAG_ASPECT = 128 / 85;
/** The preview player's default territory colour (CosmeticPreviewRenderer). */
const DEFAULT_PLAYER_COLOR = "#3399f2";
/** The neighbour's territory colour (CosmeticPreviewRenderer ENEMY_FILL). */
const NEIGHBOUR_COLOR = "#db6b6b";

function effectOf(item: ResolvedCosmetic | null | undefined): Effect | null {
  return item?.type === "effect" ? (item.cosmetic as Effect | null) : null;
}

/** The look scene for what the player wears; `nukeSlot` picks the bomb. */
export function buildLookConfig(
  equipped: MapLookEquipped,
  nukeSlot: MapLookNukeSlot,
): LookConfig {
  const look: {
    -readonly [K in keyof LookConfig]: LookConfig[K];
  } = { effects: new Map(), nukeUnitType: NUKE_UNIT[nukeSlot] };
  const skin = equipped.skin;
  if (skin?.type === "skin") {
    look.skinUrl = (skin.cosmetic as Skin | null)?.url;
  } else if (skin?.type === "pattern") {
    look.patternData = (skin.cosmetic as Pattern | null)?.pattern;
    if (skin.colorPalette) {
      look.territoryColors = [
        skin.colorPalette.primaryColor,
        skin.colorPalette.secondaryColor,
      ];
    }
  }
  const effects = new Map<number, PaletteEffectAttributes>();
  for (const [slot, block] of Object.entries(EFFECT_BLOCKS)) {
    const effect = effectOf(equipped.effects[slot]);
    if (effect) {
      effects.set(block, effect.attributes as PaletteEffectAttributes);
    }
  }
  look.effects = effects;
  const trail = effectOf(equipped.effects.nukeTrail);
  const trailAttrs = trail?.attributes as PaletteEffectAttributes | undefined;
  if (trailAttrs?.type === "spiral") {
    const colors = parseEffectColors(trailAttrs.colors);
    if (colors.length > 0) {
      look.spiralParams = {
        radius: trailAttrs.radius,
        strands: trailAttrs.strands,
        rotationSpeed: trailAttrs.rotationSpeed,
        colors,
      };
    }
  }
  const blast = effectOf(equipped.effects[nukeSlot]);
  if (blast && isNukeExplosionEffect(blast)) {
    look.explosionParams = attributesToExplosionParams(
      blast.attributes as NukeExplosionAttributes,
    );
  }
  return look;
}

/** The image of an equipped flag (a catalogue flag or a country flag). */
export function flagImageUrl(item: ResolvedCosmetic | null): string | null {
  if (item === null) return null;
  if (item.key.startsWith("country:")) {
    return assetUrl(`flags/${item.key.slice("country:".length)}.svg`);
  }
  return (item.cosmetic as { url?: string } | null)?.url ?? null;
}

interface CameraState {
  x: number;
  y: number;
  zoom: number;
}

/**
 * The inventory's map view: the player's whole look on a live map, drawn by
 * the same WebGL renderer as the Store's preview (CosmeticPreviewRenderer),
 * with a glowing hotspot on each part they can change. The camera flies to
 * the part being changed, so the cosmetic being picked is big on screen.
 */
function union(a: LookBounds, b: LookBounds): LookBounds {
  return {
    minX: Math.min(a.minX, b.minX),
    maxX: Math.max(a.maxX, b.maxX),
    minY: Math.min(a.minY, b.minY),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

/** `b` grown about its centre by `factor`. */
function pad(b: LookBounds, factor: number): LookBounds {
  const dx = ((b.maxX - b.minX) * (factor - 1)) / 2;
  const dy = ((b.maxY - b.minY) * (factor - 1)) / 2;
  return {
    minX: b.minX - dx,
    maxX: b.maxX + dx,
    minY: b.minY - dy,
    maxY: b.maxY + dy,
  };
}

/**
 * A part's name on the map, in the game's own label style: a small dark
 * tag, light text, square-ish corners. Shown while the part (or its chip in
 * the slot strip) is pointed at.
 */
function mapTag(
  label: string,
  active: boolean,
  hovered: boolean,
  position: string,
  style = "",
): TemplateResult {
  return html`<span
    class="pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded px-1.5 py-0.5 font-sans text-[11px] font-semibold leading-4 ${position} ${
      // The framed part is already marked by the light around it and its
      // chip: its tag shows only when pointed at, so it never covers the
      // effect being judged.
      hovered
        ? active
          ? "block bg-white text-slate-950"
          : "block bg-slate-950/90 text-white"
        : "hidden"
    }"
    style=${style}
    >${label}</span
  >`;
}

@customElement("inventory-map-look")
export class InventoryMapLook extends LitElement {
  /** Where each clickable part sits (map tiles), for hosts that load this lazily. */
  static readonly anchors: Readonly<Record<string, { x: number; y: number }>> =
    LOOK_ANCHORS;

  @property({ attribute: false }) equipped: MapLookEquipped | null = null;
  @property({ type: String }) nukeSlot: MapLookNukeSlot = "atom";
  /** The part being changed (a LOOK_FOCUS key): the camera flies to it. */
  @property({ type: String }) focusPart: string | null = null;
  @property({ attribute: false }) hotspots: readonly MapLookHotspot[] = [];
  @property({ attribute: false }) nameLabel: MapLookName | null = null;
  @property({ attribute: false }) onPick?: (key: string) => void;
  /** A part lit up from outside the map (its chip in the slot strip). */
  @property({ type: String }) hoverPart: string | null = null;
  /** Told when the pointer moves onto or off a part on the map. */
  @property({ attribute: false }) onHover?: (key: string | null) => void;

  @state() private failed = false;
  /** The part whose change just landed: a ring pulses on it for a moment. */
  @state() private pulse: { key: string; id: number } | null = null;
  private nameCapPx = NAME_MAX_PX;
  /** Where the game would put each name, once the scene's land is known. */
  @state() private namePlacements: {
    mine: LookNamePlacement;
    neighbour: LookNamePlacement;
    name: string;
  } | null = null;
  /** The part under the pointer, lit up on the map. */
  @state() private hovered: string | null = null;
  /** The framed part's box in map tiles; the rest of the map is dimmed. */
  private focusRect: LookBounds | null = null;

  private renderer: CosmeticPreviewRenderer | null = null;
  private rafId: number | null = null;
  private look: LookConfig | null = null;
  /** What the current look was built from, so an unchanged look keeps playing. */
  private lookKey = "";
  /** A camera move in progress. */
  private flight: { from: CameraState; to: CameraState; start: number } | null =
    null;
  private lastCanvasSize = "";
  private dragging: { x: number; y: number } | null = null;
  /** Where a press started, to tell a click (select) from a drag (pan). */
  private pressedAt: { x: number; y: number } | null = null;

  createRenderRoot() {
    return this;
  }

  willUpdate(changed: PropertyValues) {
    if (changed.has("nameLabel")) this.placeNames();
    if (
      changed.has("focusPart") ||
      (changed.has("nukeSlot") && this.focusPart === "atom")
    ) {
      this.flyTo(this.focusPart);
    }
    if (changed.has("hoverPart")) this.setHovered(this.hoverPart, false);
    if (!changed.has("equipped") && !changed.has("nukeSlot")) return;
    if (this.equipped === null) return;
    const e = this.equipped;
    const key = [
      e.skin?.key,
      e.skin?.colorPalette?.name,
      this.nukeSlot,
      ...Object.entries(e.effects).map(
        ([slot, item]) => `${slot}=${item?.key}`,
      ),
    ].join("|");
    if (key === this.lookKey) return;
    if (this.lookKey !== "" && this.focusPart !== null) {
      const id = (this.pulse?.id ?? 0) + 1;
      this.pulse = { key: this.focusPart, id };
      setTimeout(() => {
        if (this.pulse?.id === id) this.pulse = null;
      }, 1200);
    }
    this.lookKey = key;
    this.look = buildLookConfig(e, this.nukeSlot);
    this.renderer?.setLook(this.look);
  }

  async firstUpdated() {
    const canvas = this.querySelector<HTMLCanvasElement>("canvas");
    if (!canvas) return;
    try {
      const map = await loadPreviewMap();
      if (!this.isConnected) return;
      this.renderer = new CosmeticPreviewRenderer(canvas, map);
      if (this.look) this.renderer.setLook(this.look);
      // A slot hovered while the map loaded had no renderer to light up.
      if (this.hovered !== null) this.renderer.highlightLookPart(this.hovered);
      this.placeNames();
      this.startLoop();
    } catch (e) {
      console.warn("Failed to start the inventory map view:", e);
      this.failed = true;
    }
  }

  disconnectedCallback() {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.renderer?.dispose();
    this.renderer = null;
    super.disconnectedCallback();
  }

  /** The camera that frames `part`, or the whole look for null. */
  private framing(part: string | null): CameraState | null {
    const plate = this.namePlacements?.mine;
    const renderer = this.renderer;
    if (renderer === null) return null;
    // The name plate's box: the name (about 0.6 lines per letter in
    // Overpass Bold), the flag on its left, the crown above.
    const plateBox = (h: number): LookBounds | null => {
      if (!plate) return null;
      const half = (this.nameLabel?.name.length ?? 8) * 0.3 * h;
      return {
        minX: plate.x - half - h * 2,
        maxX: plate.x + half + h * 0.5,
        minY: plate.y - h * 1.6,
        maxY: plate.y + h * 1.8,
      };
    };
    if ((part === "flag" || part === "crown") && plate) {
      // Zoom until the plate's line is NAME_MAX_PX_PLATE tall on screen,
      // centred a little left (the flag) and up (the crown) of the name.
      const h = plate.lineHeight;
      this.focusRect = plateBox(h);
      renderer.hideBuildingsIn(this.focusRect);
      return {
        x: plate.x - h * 0.6,
        y: plate.y - h * 0.4,
        zoom: (NAME_MAX_PX_PLATE * renderDpr()) / h,
      };
    }
    renderer.hideBuildingsIn(null);
    if (part === null || !LOOK_FOCUS[part]) {
      this.focusRect = null;
      // The whole look, the plate included, with a little room around it
      // so nothing touches the map's edge.
      const box = plateBox(plate?.lineHeight ?? 0);
      const b = box ? union(LOOK_BOUNDS, box) : LOOK_BOUNDS;
      return renderer.fitBounds(pad(b, 1.08));
    }
    let bounds = LOOK_FOCUS[part];
    if (part === "atom") {
      // The blast itself, not the whole neighbour: an atom bomb's crater is
      // small, a hydrogen bomb's bigger, and a MIRV's warheads spread wide.
      const r =
        this.nukeSlot === "mirvWarhead"
          ? 0
          : this.nukeSlot === "hydro"
            ? 34
            : 22;
      if (r > 0) {
        const at = InventoryMapLook.anchors.atom;
        bounds = {
          minX: at.x - r * 1.3,
          maxX: at.x + r * 1.3,
          minY: at.y - r,
          maxY: at.y + r,
        };
      }
    }
    if (part === "skin") {
      // The plate sits on the territory: keep it inside the frame. On
      // screen it is capped at NAME_MAX_PX, so this is its largest size.
      const box = plateBox(plate?.lineHeight ?? 0);
      if (box) bounds = union(bounds, box);
    }
    this.focusRect = bounds;
    // The part fills about two thirds of the map; the rest is context.
    const cam = renderer.fitBounds(pad(bounds, part === "skin" ? 1.15 : 1.6));
    if (part === "skin" && plate) {
      // The skin is judged around the name: clear the buildings from under
      // the plate, at the size it is drawn (capped at NAME_MAX_PX).
      const drawn = (NAME_MAX_PX * renderDpr()) / cam.zoom;
      renderer.hideBuildingsIn(plateBox(Math.min(plate.lineHeight, drawn)));
    }
    return cam;
  }

  /** Fly the camera to frame `part` (null: the whole look). */
  private flyTo(part: string | null): void {
    const to = this.framing(part);
    if (this.renderer === null || to === null) return;
    this.flight = {
      from: this.renderer.camera.getState(),
      to,
      start: performance.now(),
    };
  }

  /** Place both names (again, if the player's name changed). */
  private placeNames(): void {
    const renderer = this.renderer;
    const name = this.nameLabel?.name ?? "";
    if (renderer === null || this.namePlacements?.name === name) return;
    const mine = renderer.placeLookName(1, name);
    const neighbour = renderer.placeLookName(
      LOOK_ENEMY_OWNER_ID,
      translateText("inventory.map_neighbour"),
    );
    if (mine && neighbour) this.namePlacements = { mine, neighbour, name };
  }

  private startLoop(): void {
    const loop = (now: number) => {
      const renderer = this.renderer;
      if (renderer) {
        renderer.render(now);
        this.followCanvasSize(renderer);
        this.advanceFlight(renderer, now);
        this.placeOverlays(renderer);
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  // The renderer re-fits the whole look when the canvas changes size: keep
  // the part being changed framed instead.
  private followCanvasSize(renderer: CosmeticPreviewRenderer): void {
    const canvas = this.querySelector("canvas");
    const size = canvas ? `${canvas.width}x${canvas.height}` : "";
    if (size === this.lastCanvasSize) return;
    this.lastCanvasSize = size;
    const to = this.framing(this.focusPart);
    if (to) renderer.camera.setCameraState(to.x, to.y, to.zoom);
    this.flight = null;
  }

  private advanceFlight(renderer: CosmeticPreviewRenderer, now: number): void {
    if (this.flight === null) return;
    const t = Math.min(1, (now - this.flight.start) / FLIGHT_MS);
    const ease =
      t < 0.5
        ? 4 * t * t * t
        : 1 - ((2 - 2 * t) * (2 - 2 * t) * (2 - 2 * t)) / 2;
    const { from, to } = this.flight;
    renderer.camera.setCameraState(
      from.x + (to.x - from.x) * ease,
      from.y + (to.y - from.y) * ease,
      from.zoom + (to.zoom - from.zoom) * ease,
    );
    if (t >= 1) this.flight = null;
  }

  // Pin each overlay (hotspots, name) to its map tile. The name grows and
  // shrinks with the zoom, like the in-game name.
  private placeOverlays(renderer: CosmeticPreviewRenderer): void {
    // CSS pixels per map tile: zoom is device pixels per tile.
    const pxPerTile = renderer.camera.getState().zoom / renderDpr();
    // Ease the name's size cap toward the current part's, so the plate
    // doesn't jump when the camera flies to or from the flag and crown.
    const capTarget =
      this.focusPart === "flag" || this.focusPart === "crown"
        ? NAME_MAX_PX_PLATE
        : NAME_MAX_PX;
    this.nameCapPx += (capTarget - this.nameCapPx) * 0.12;
    this.placeFocusHole(renderer);
    const canvas = this.querySelector("canvas");
    const w = canvas?.clientWidth ?? 0;
    const h = canvas?.clientHeight ?? 0;
    for (const el of this.querySelectorAll<HTMLElement>("[data-tile-x]")) {
      const p = renderer.camera.worldToScreen(
        Number(el.dataset.tileX),
        Number(el.dataset.tileY),
      );
      // A name plate is part of the map, as in a match: its line height is
      // fixed in map tiles, so it grows and shrinks with the zoom, up to
      // NAME_MAX_PX on screen.
      const lineTiles = el.dataset.lineHeight;
      if (lineTiles === undefined) {
        el.style.transform = `translate(${p.x}px, ${p.y}px)`;
        if (el.dataset.hotspot !== undefined) {
          // A dot the frame has cut off reads as a glitch: hide it.
          const inside = p.x > 10 && p.x < w - 10 && p.y > 10 && p.y < h - 10;
          el.style.visibility = inside ? "" : "hidden";
        }
        continue;
      }
      const scale =
        Math.min(Number(lineTiles) * pxPerTile, this.nameCapPx) / NAME_PX;
      el.style.transform = `translate(${p.x}px, ${p.y}px) scale(${scale})`;
      el.style.setProperty("--plate-scale", String(scale));
    }
  }

  /** Dim the map around the framed part, so it reads at a glance. */
  private placeFocusHole(renderer: CosmeticPreviewRenderer): void {
    const hole = this.querySelector<HTMLElement>("[data-focus-hole]");
    if (hole === null) return;
    const r = this.focusRect;
    if (r === null) {
      hole.style.opacity = "0";
      return;
    }
    const a = renderer.camera.worldToScreen(r.minX, r.minY);
    const b = renderer.camera.worldToScreen(r.maxX, r.maxY);
    // A little room around the part, so the soft edge never cuts it.
    const px = (b.x - a.x) * 0.08 + 8;
    const py = (b.y - a.y) * 0.08 + 8;
    // A part that fills most of the map needs no spotlight: the dim would
    // only be a frame around it.
    const canvas = this.querySelector("canvas");
    const wide =
      canvas !== null && b.x - a.x + px * 2 > canvas.clientWidth * 0.7;
    hole.style.opacity = wide ? "0" : "1";
    hole.style.transform = `translate(${a.x - px}px, ${a.y - py}px)`;
    hole.style.width = `${b.x - a.x + px * 2}px`;
    hole.style.height = `${b.y - a.y + py * 2}px`;
  }

  // Drag to pan, scroll to zoom, double-click for the whole look, like the
  // Store's preview. Hotspots follow, as they're placed every frame.
  private onPointerDown = (e: PointerEvent): void => {
    if ((e.target as HTMLElement).closest("button")) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    this.flight = null;
    this.dragging = { x: e.clientX, y: e.clientY };
    this.pressedAt = { x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  /** The part of the scene under a screen point, if any. */
  private partAt(e: PointerEvent): string | null {
    const renderer = this.renderer;
    if (renderer === null) return null;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const w = renderer.camera.screenToWorld(
      e.clientX - rect.left,
      e.clientY - rect.top,
    );
    return lookPartAt(w.x, w.y, renderer.lookOwnerAt(w.x, w.y));
  }

  private setHovered(part: string | null, tell = true): void {
    if (part === this.hovered) return;
    this.hovered = part;
    this.renderer?.highlightLookPart(part);
    if (tell) this.onHover?.(part);
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (this.dragging === null) {
      // Not dragging: light up whatever the pointer is over, and show that
      // it can be clicked.
      if ((e.target as HTMLElement).closest("button")) return;
      const part = this.partAt(e);
      this.setHovered(part);
      (e.currentTarget as HTMLElement).style.cursor = part ? "pointer" : "";
      return;
    }
    if (this.renderer === null) return;
    const zoom = this.renderer.zoom / renderDpr();
    this.renderer.pan(
      -(e.clientX - this.dragging.x) / zoom,
      -(e.clientY - this.dragging.y) / zoom,
    );
    this.dragging = { x: e.clientX, y: e.clientY };
  };

  private onPointerUp = (e: PointerEvent): void => {
    this.dragging = null;
    const start = this.pressedAt;
    this.pressedAt = null;
    // A press that didn't move is a click: select the part under it.
    if (
      start !== null &&
      e.type === "pointerup" &&
      Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5
    ) {
      const part = this.partAt(e);
      if (part !== null) this.onPick?.(part);
    }
    const target = e.currentTarget as HTMLElement;
    if (target.hasPointerCapture(e.pointerId)) {
      target.releasePointerCapture(e.pointerId);
    }
  };

  private onWheel = (e: WheelEvent): void => {
    if (this.renderer === null) return;
    e.preventDefault();
    this.flight = null;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.renderer.zoomAtScreen(
      e.deltaY < 0 ? 1.15 : 0.87,
      e.clientX - rect.left,
      e.clientY - rect.top,
    );
  };

  /** The player's territory colour, which outlines their name in a match. */
  private playerColor(): string {
    return this.look?.territoryColors?.[0] ?? DEFAULT_PLAYER_COLOR;
  }

  /**
   * One name plate, laid out like the in-game name pass (name.vert.glsl,
   * icon.vert.glsl, status-icon.vert.glsl), in units of the name's line
   * height (NAME_PX): the name centred on its tile; the flag 1.2 lines tall
   * against the name's left edge; the crown 1.1 lines wide, centred, its top
   * 1.4 lines above the name's middle; the troops at 0.6 size, 1.1 lines
   * below. A human's name is black outlined in their territory colour; a
   * nation's is dark grey.
   */
  private renderPlate(opts: {
    at: LookNamePlacement;
    name: string;
    troops: string;
    fill: string;
    outline: string;
    flag?: TemplateResult;
    crown?: TemplateResult;
  }) {
    const o = opts.outline;
    const w = OUTLINE_PX;
    const d = OUTLINE_PX * 0.7;
    // The game's outline is 1.4 screen pixels at any zoom, so it is divided
    // by the plate's current scale (--plate-scale, set every frame).
    const px = (n: number) => `calc(${n}px / var(--plate-scale, 1))`;
    const outline = [
      [w, 0],
      [-w, 0],
      [0, w],
      [0, -w],
      [d, d],
      [-d, -d],
      [d, -d],
      [-d, d],
    ]
      .map(([x, y]) => `${px(x)} ${px(y)} 0 ${o}`)
      .join(", ");
    return html`<div
      class="pointer-events-none absolute left-0 top-0 origin-top-left"
      data-tile-x=${opts.at.x}
      data-tile-y=${opts.at.y}
      data-line-height=${opts.at.lineHeight}
    >
      <div
        class="absolute left-0 top-0 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap"
        style="font-family: ${NAME_FONT}; font-size: ${NAME_PX}px; line-height: 1; color: ${opts.fill}; text-shadow: ${outline}"
      >
        ${opts.name} ${opts.flag ?? nothing} ${opts.crown ?? nothing}
        <span
          class="absolute left-1/2 -translate-x-1/2"
          style="top: ${NAME_PX * 1.3}px; font-size: ${NAME_PX * 0.6}px"
          >${opts.troops}</span
        >
      </div>
    </div>`;
  }

  /** A clickable flag or crown on the plate: the part itself is the hotspot. */
  private renderPlatePart(
    key: "flag" | "crown",
    imageUrl: string | null,
    style: string,
  ) {
    const spot = this.hotspots.find((h) => h.key === key);
    if (spot === undefined) return undefined;
    return html`<button
      type="button"
      class="group pointer-events-auto absolute flex items-center justify-center rounded-sm"
      style=${style}
      aria-label=${translateText("inventory.map_change", { part: spot.label })}
      aria-pressed=${spot.active ? "true" : "false"}
      @click=${() => this.onPick?.(key)}
      @mouseenter=${() => this.setHovered(key)}
      @mouseleave=${() => this.setHovered(null)}
      @focus=${() => this.setHovered(key)}
      @blur=${() => this.setHovered(null)}
    >
      ${
        imageUrl
          ? html`<img
              src=${imageUrl}
              alt=""
              class="h-full w-full ${key === "flag" ? "object-cover" : "object-contain"}"
            />`
          : html`<span
              class="flex h-full w-full items-center justify-center rounded-sm border-2 border-dashed border-white/70 bg-slate-950/40 text-[10px] font-black text-white"
              style="text-shadow: none"
              >+</span
            >`
      }
      <span
        class="pointer-events-none absolute -inset-1 rounded-md ring-2 ${
          spot.active
            ? "ring-white"
            : "ring-transparent group-hover:ring-white/70 group-focus-visible:ring-white/70"
        }"
      ></span>
      ${mapTag(
        spot.label,
        spot.active,
        this.hovered === key,
        "bottom-full mb-1",
        // Kept at screen size while the plate grows and shrinks.
        "text-shadow: none; scale: calc(1 / var(--plate-scale, 1)); transform-origin: bottom center",
      )}
    </button>`;
  }

  private renderName() {
    const label = this.nameLabel;
    const at = this.namePlacements?.mine;
    if (label === null || at === undefined) return nothing;
    const flagH = NAME_PX * 1.2;
    const flagW = flagH * FLAG_ASPECT;
    const crownSize = NAME_PX * 1.1;
    // The flag's right edge meets the name's left edge, centred on the line.
    const flag = this.renderPlatePart(
      "flag",
      flagImageUrl(label.flag),
      `right: 100%; top: 50%; width: ${flagW}px; height: ${flagH}px; transform: translateY(-50%)`,
    );
    // The crown's top is 1.4 lines above the line's middle (0.9 above its top).
    const crown = this.renderPlatePart(
      "crown",
      (label.crown?.cosmetic as { url?: string } | null)?.url ?? null,
      `left: 50%; top: ${-NAME_PX * 0.9}px; width: ${crownSize}px; height: ${crownSize}px; transform: translateX(-50%)`,
    );
    return this.renderPlate({
      at,
      name: label.name,
      troops: "48.2K",
      fill: "#000000",
      outline: this.playerColor(),
      flag,
      crown,
    });
  }

  /** The neighbour's plate, so it reads as a rival nation, as in a match. */
  private renderNeighbourName() {
    const at = this.namePlacements?.neighbour;
    if (at === undefined) return nothing;
    return this.renderPlate({
      at,
      name: translateText("inventory.map_neighbour"),
      troops: "31.7K",
      fill: "#4d4d4d",
      outline: NEIGHBOUR_COLOR,
    });
  }

  /** A ring on the part whose change just landed. */
  private renderPulse() {
    const pulse = this.pulse;
    const plate = this.namePlacements?.mine;
    const at =
      pulse && plate && (pulse.key === "flag" || pulse.key === "crown")
        ? plate
        : pulse
          ? InventoryMapLook.anchors[pulse.key]
          : undefined;
    if (!pulse || !at) return nothing;
    return html`<div
      class="pointer-events-none absolute left-0 top-0"
      data-tile-x=${at.x}
      data-tile-y=${at.y}
    >
      <span
        class="absolute -left-8 -top-8 block h-16 w-16 animate-[ping_0.9s_cubic-bezier(0,0,0.2,1)_1_forwards] rounded-full border-2 border-white"
      ></span>
    </div>`;
  }

  private renderHotspot(spot: MapLookHotspot) {
    return html`<div
      class="absolute left-0 top-0"
      data-hotspot
      data-tile-x=${spot.x}
      data-tile-y=${spot.y}
    >
      <button
        type="button"
        class="group relative flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full outline-none"
        aria-label=${translateText("inventory.map_change", {
          part: spot.label,
        })}
        aria-pressed=${spot.active ? "true" : "false"}
        @click=${() => this.onPick?.(spot.key)}
        @mouseenter=${() => this.setHovered(spot.key)}
        @mouseleave=${() => this.setHovered(null)}
        @focus=${() => this.setHovered(spot.key)}
        @blur=${() => this.setHovered(null)}
      >
        <span
          class="block h-2.5 w-2.5 rounded-full border-2 transition-colors ${
            spot.active
              ? // Framed already: no dot on top of what's being judged.
                this.hovered === spot.key
                ? "border-white bg-sky-400"
                : "opacity-0"
              : "border-slate-950 bg-white group-hover:bg-sky-300 group-focus-visible:bg-sky-300"
          }"
        ></span>
        ${mapTag(spot.label, spot.active, this.hovered === spot.key, "bottom-6")}
      </button>
    </div>`;
  }

  render() {
    if (this.failed) {
      return html`<div
        class="flex h-full w-full items-center justify-center rounded-xl border border-white/10 bg-zinc-950 p-6 text-center text-sm font-semibold text-white/70"
      >
        ${translateText("store.preview_error")}
      </div>`;
    }
    return html`<div
      class="group/map relative h-full w-full cursor-grab select-none overflow-hidden rounded-xl border border-white/10 bg-zinc-950 active:cursor-grabbing"
      @pointerdown=${this.onPointerDown}
      @pointermove=${this.onPointerMove}
      @pointerup=${this.onPointerUp}
      @pointercancel=${this.onPointerUp}
      @pointerleave=${() => this.setHovered(null)}
      @wheel=${this.onWheel}
      @dblclick=${(e: MouseEvent) => {
        if (!(e.target as HTMLElement).closest("button")) this.flyTo(null);
      }}
    >
      <style>
        @font-face {
          font-family: OpenFrontNames;
          src: url(${assetUrl("fonts/overpass-bold.woff")}) format("woff");
        }
      </style>
      <canvas class="pointer-events-none block h-full w-full"></canvas>
      <div
        data-focus-hole
        class="pointer-events-none absolute left-0 top-0 rounded-2xl opacity-0 shadow-[0_0_28px_9999px_rgba(2,6,23,0.4)] transition-opacity duration-300"
      ></div>
      ${this.renderNeighbourName()} ${this.renderName()} ${this.renderPulse()}
      ${this.hotspots
        // The flag and the crown are clickable on the name plate itself.
        .filter((spot) => spot.key !== "flag" && spot.key !== "crown")
        .map((spot) => this.renderHotspot(spot))}
      <button
        type="button"
        class="absolute bottom-2 right-2 min-h-9 rounded-lg border border-white/15 bg-slate-950/80 px-3 text-xs font-bold text-white/85 hover:text-white"
        @click=${() => this.flyTo(null)}
      >
        ${translateText("inventory.map_whole_look")}
      </button>
    </div>`;
  }
}
