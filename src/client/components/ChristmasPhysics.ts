export type LootRarity = "common" | "rare" | "epic" | "legendary";
export type LootKind = "plutonium" | "caps" | "skin" | "crown" | "coal";

export interface LootReward {
  id: string;
  kind: LootKind;
  rarity: LootRarity;
  titleKey: string;
  subtitleKey?: string;
  amount?: number;
  swatchColors?: [string, string, string];
}

export interface GiftWrapStyle {
  boxColor: string;
  boxShade: string;
  ribbonColor: string;
  striped?: boolean;
}

export interface GiftPackage {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  angularVelocity: number;
  size: number;
  baseSize: number;
  grounded: boolean;
  settled: boolean;
  opened: boolean;
  openedAt: number;
  bounceCount: number;
  wrap: GiftWrapStyle;
  reward: LootReward;
}

export interface BurstParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  maxLife: number;
  color: string;
  gravityScale: number;
  angle: number;
  angularVelocity: number;
  shape: "snow" | "confetti" | "star";
}

export interface VerletNode {
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  pinned: boolean;
  invMass: number;
}

export class VerletRope {
  public readonly nodes: VerletNode[] = [];
  public segmentLength: number;

  constructor(
    nodeCount: number,
    segmentLength: number,
    startX: number,
    startY: number,
  ) {
    this.segmentLength = segmentLength;
    for (let index = 0; index < nodeCount; index++) {
      this.nodes.push({
        x: startX,
        y: startY + index * segmentLength * 0.25,
        prevX: startX,
        prevY: startY + index * segmentLength * 0.25,
        pinned: index === 0,
        invMass: index === 0 ? 0 : 1,
      });
    }
  }

  public pinNode(index: number, x: number, y: number): void {
    const node = this.nodes[index];
    if (!node) return;
    node.pinned = true;
    node.invMass = 0;
    node.x = x;
    node.y = y;
    node.prevX = x;
    node.prevY = y;
  }

  public unpinNode(index: number, invMass = 1): void {
    const node = this.nodes[index];
    if (!node) return;
    node.pinned = false;
    node.invMass = invMass;
  }

  public setNodeVelocity(
    index: number,
    vx: number,
    vy: number,
    dt: number,
  ): void {
    const node = this.nodes[index];
    if (!node || node.pinned) return;
    node.prevX = node.x - vx * dt;
    node.prevY = node.y - vy * dt;
  }

  public addForce(index: number, fx: number, fy: number, dt: number): void {
    const node = this.nodes[index];
    if (!node || node.pinned) return;
    node.x += fx * node.invMass * dt * dt;
    node.y += fy * node.invMass * dt * dt;
  }

  public remap(transformX: (x: number) => number, dy: number): void {
    for (const node of this.nodes) {
      node.x = transformX(node.x);
      node.prevX = transformX(node.prevX);
      node.y += dy;
      node.prevY += dy;
    }
  }

  public step(
    dt: number,
    gravity: number,
    damping: number,
    getFloorY: (x: number) => number,
    iterations = 10,
    wallConstraint?: { x: number; side: -1 | 1 },
  ): void {
    const dtSquared = dt * dt;
    for (const node of this.nodes) {
      if (node.pinned) continue;
      const vx = (node.x - node.prevX) * damping;
      const vy = (node.y - node.prevY) * damping;
      node.prevX = node.x;
      node.prevY = node.y;
      node.x += vx;
      node.y += vy + gravity * dtSquared;
    }

    for (let iteration = 0; iteration < iterations; iteration++) {
      for (let index = 0; index < this.nodes.length - 1; index++) {
        const first = this.nodes[index];
        const second = this.nodes[index + 1];
        const dx = second.x - first.x;
        const dy = second.y - first.y;
        const distance = Math.hypot(dx, dy) || 0.0001;
        const difference = (distance - this.segmentLength) / distance;
        const totalInvMass = first.invMass + second.invMass;
        if (totalInvMass === 0) continue;

        const firstShare = first.invMass / totalInvMass;
        const secondShare = second.invMass / totalInvMass;
        first.x += dx * difference * firstShare;
        first.y += dy * difference * firstShare;
        second.x -= dx * difference * secondShare;
        second.y -= dy * difference * secondShare;
      }

      for (const node of this.nodes) {
        if (node.pinned) continue;
        if (wallConstraint) {
          if (wallConstraint.side === -1 && node.x > wallConstraint.x) {
            node.x = wallConstraint.x;
            node.prevX = node.x + Math.abs(node.x - node.prevX) * 0.25;
          } else if (wallConstraint.side === 1 && node.x < wallConstraint.x) {
            node.x = wallConstraint.x;
            node.prevX = node.x - Math.abs(node.x - node.prevX) * 0.25;
          }
        }
        const floorY = getFloorY(node.x);
        if (node.y > floorY) {
          node.y = floorY;
          const vx = node.x - node.prevX;
          node.prevX = node.x - vx * 0.72;
        }
      }
    }
  }
}

export class Snowbank {
  public readonly binWidth = 6;
  public heights: Float32Array = new Float32Array(0);
  public width = 0;
  public scale = 1;
  private readonly baseMaxHeight = 40;
  private readonly baseMinHeight = 8;

  public resize(viewportWidth: number, scale = 1): void {
    const safeWidth = Math.max(240, Math.ceil(viewportWidth));
    const safeScale = Math.max(0.55, Math.min(1, scale));
    const count = Math.ceil(safeWidth / this.binWidth) + 2;
    const prevScale = this.scale;
    const scaleChanged = Math.abs(safeScale - prevScale) > 0.005;
    if (this.heights.length === count && !scaleChanged) {
      this.width = safeWidth;
      return;
    }

    const previous = this.heights;
    const next = new Float32Array(count);
    const minHeight = this.baseMinHeight * safeScale;
    const maxHeight = this.baseMaxHeight * safeScale;

    if (previous.length > 0) {
      const ratioScale = safeScale / Math.max(0.1, prevScale);
      for (let index = 0; index < count; index++) {
        const ratio = (index / Math.max(1, count - 1)) * (previous.length - 1);
        const low = Math.floor(ratio);
        const high = Math.min(previous.length - 1, low + 1);
        const blend = ratio - low;
        const interpolated =
          (previous[low] * (1 - blend) + previous[high] * blend) * ratioScale;
        next[index] = Math.max(
          minHeight,
          Math.min(maxHeight + 12 * safeScale, interpolated),
        );
      }
    } else {
      // Sculpted low-profile winter snowbank along the footer: low in the center so buttons stay
      // completely clear, slightly deeper drifts in the margins where Santa plunges upside down.
      for (let index = 0; index < count; index++) {
        const ratio = index / Math.max(1, count - 1);
        const edgeDrift =
          Math.pow(Math.abs(ratio - 0.5) * 2, 1.8) * 14 * safeScale;
        const rollingDrift =
          (Math.sin(ratio * Math.PI * 3.4 + 0.6) * 3.2 +
            Math.cos(ratio * Math.PI * 7.8) * 1.6) *
          safeScale;
        next[index] = Math.max(
          12 * safeScale,
          Math.min(maxHeight, 15 * safeScale + edgeDrift + rollingDrift),
        );
      }
    }

    this.heights = next;
    this.width = safeWidth;
    this.scale = safeScale;
  }

  public surfaceY(x: number, footerTop: number): number {
    return footerTop - this.heightAt(x);
  }

  public heightAt(x: number): number {
    if (this.heights.length === 0) return 18 * this.scale;
    const exactIndex = Math.max(
      0,
      Math.min(this.heights.length - 1, x / this.binWidth),
    );
    const low = Math.floor(exactIndex);
    const high = Math.min(this.heights.length - 1, low + 1);
    const blend = exactIndex - low;
    return this.heights[low] * (1 - blend) + this.heights[high] * blend;
  }

  public slopeAt(x: number): number {
    const leftHeight = this.heightAt(x - this.binWidth);
    const rightHeight = this.heightAt(x + this.binWidth);
    return (leftHeight - rightHeight) / (this.binWidth * 2);
  }

  public deposit(x: number, amount: number): void {
    if (this.heights.length === 0) return;
    const maxHeight = this.baseMaxHeight * this.scale;
    const center = Math.round(x / this.binWidth);
    const spread = 3;
    for (let offset = -spread; offset <= spread; offset++) {
      const index = center + offset;
      if (index < 0 || index >= this.heights.length) continue;
      const weight = Math.exp(-(offset * offset) / 3.2) * 0.42;
      this.heights[index] = Math.min(
        maxHeight,
        this.heights[index] + amount * weight,
      );
    }
    this.relaxRange(center - 6, center + 6);
  }

  public crater(x: number, radiusPx: number, depthPx: number): void {
    if (this.heights.length === 0) return;
    const minHeight = this.baseMinHeight * this.scale;
    const maxHeight = this.baseMaxHeight * this.scale;
    const center = Math.round(x / this.binWidth);
    const radiusBins = Math.max(2, Math.round(radiusPx / this.binWidth));
    let displaced = 0;

    for (let offset = -radiusBins; offset <= radiusBins; offset++) {
      const index = center + offset;
      if (index < 0 || index >= this.heights.length) continue;
      const normalized = offset / radiusBins;
      const carve = Math.cos(normalized * Math.PI * 0.5) * depthPx;
      const before = this.heights[index];
      const after = Math.max(minHeight, before - carve);
      this.heights[index] = after;
      displaced += before - after;
    }

    // Push displaced snow up onto both crater rims
    const rimRadius = Math.max(2, Math.round(radiusBins * 0.6));
    const perSide = displaced * 0.48;
    for (const direction of [-1, 1]) {
      const rimCenter = center + direction * (radiusBins + 1);
      for (let offset = -rimRadius; offset <= rimRadius; offset++) {
        const index = rimCenter + offset;
        if (index < 0 || index >= this.heights.length) continue;
        const weight =
          Math.exp(-(offset * offset) / (rimRadius * rimRadius * 0.6)) /
          (rimRadius * 1.45);
        this.heights[index] = Math.min(
          maxHeight + 12 * this.scale,
          this.heights[index] + perSide * weight,
        );
      }
    }

    this.relaxRange(center - radiusBins - 6, center + radiusBins + 6);
  }

  public furrow(x: number, widthPx: number, depthPx: number): void {
    if (this.heights.length === 0) return;
    const minHeight = this.baseMinHeight * this.scale;
    const center = Math.round(x / this.binWidth);
    const radiusBins = Math.max(1, Math.round((widthPx * 0.5) / this.binWidth));
    for (let offset = -radiusBins; offset <= radiusBins; offset++) {
      const index = center + offset;
      if (index < 0 || index >= this.heights.length) continue;
      const falloff = 1 - Math.abs(offset) / (radiusBins + 1);
      this.heights[index] = Math.max(
        minHeight + 4 * this.scale,
        this.heights[index] - depthPx * falloff,
      );
    }
    this.relaxRange(center - radiusBins - 3, center + radiusBins + 3);
  }

  public stepRelaxation(): void {
    this.relaxRange(0, this.heights.length - 1);
  }

  private relaxRange(start: number, end: number): void {
    const maxSlope = 2.8;
    const from = Math.max(0, start);
    const to = Math.min(this.heights.length - 2, end);
    for (let index = from; index <= to; index++) {
      const delta = this.heights[index] - this.heights[index + 1];
      if (Math.abs(delta) > maxSlope) {
        const transfer = (delta - Math.sign(delta) * maxSlope) * 0.32;
        this.heights[index] -= transfer;
        this.heights[index + 1] += transfer;
      }
    }
  }
}

export interface LegOscillator {
  hipAngle: number;
  hipVelocity: number;
  kneeAngle: number;
  kneeVelocity: number;
}

export interface SantaPhysicsState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  angularVelocity: number;
  peekOffset: number;
  peekVelocity: number;
  eyeLookX: number;
  hatBob: number;
  hatBobVelocity: number;
  climbProgress: number;
  sackX: number;
  sackY: number;
  sackVx: number;
  sackVy: number;
  sackAngle: number;
  sackAngularVelocity: number;
  sackVisible: boolean;
  sackBurst: boolean;
  buriedDepth: number;
  stuckTilt: number;
  stuckTiltVelocity: number;
  leftLeg: LegOscillator;
  rightLeg: LegOscillator;
}

export interface RescueCharacter {
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: -1 | 1;
  stridePhase: number;
  bounceOffset: number;
  bounceVelocity: number;
  leanAngle: number;
}

export interface RescueTeamState {
  active: boolean;
  reindeer: RescueCharacter;
  elves: [RescueCharacter, RescueCharacter];
  harnessRope: VerletRope | null;
  tugCount: number;
  tugImpulseTimer: number;
  pullTension: number;
}

export type SkitPhase =
  | "waiting"
  | "lurking_peek"
  | "lurking_hide"
  | "throwing_rope"
  | "climbing"
  | "falling"
  | "stuck_flailing"
  | "rescue_approach"
  | "rescue_hitching"
  | "rescue_pulling"
  | "rescue_dragging"
  | "done";

export interface StageBounds {
  viewportWidth: number;
  viewportHeight: number;
  headerBottom: number;
  footerTop: number;
  anchorX: number;
  anchorY: number;
  containerSide: -1 | 1;
  hasSideGutter: boolean;
  scale: number;
}

const GRAVITY = 1160;
const PACKAGE_COUNT = 5;

const GIFT_WRAPS: GiftWrapStyle[] = [
  { boxColor: "#c41e2e", boxShade: "#8f1220", ribbonColor: "#f5c542" },
  { boxColor: "#197c48", boxShade: "#0f5430", ribbonColor: "#ffd966" },
  { boxColor: "#1d5fa8", boxShade: "#123e72", ribbonColor: "#eef6ff" },
  { boxColor: "#d99b1e", boxShade: "#a16e0c", ribbonColor: "#c41e2e" },
  {
    boxColor: "#fff4f5",
    boxShade: "#e3c5c8",
    ribbonColor: "#d62135",
    striped: true,
  },
];

const SKIN_POOL: {
  titleKey: string;
  rarity: LootRarity;
  swatchColors: [string, string, string];
}[] = [
  {
    titleKey: "christmas.loot_skin_frostbite",
    rarity: "rare",
    swatchColors: ["#0ea5e9", "#bae6fd", "#1e3a8a"],
  },
  {
    titleKey: "christmas.loot_skin_aurora",
    rarity: "epic",
    swatchColors: ["#10b981", "#8b5cf6", "#06b6d4"],
  },
  {
    titleKey: "christmas.loot_skin_candycane",
    rarity: "rare",
    swatchColors: ["#dc2626", "#ffffff", "#991b1b"],
  },
  {
    titleKey: "christmas.loot_skin_gingerbread",
    rarity: "epic",
    swatchColors: ["#b45309", "#fef3c7", "#78350f"],
  },
  {
    titleKey: "christmas.loot_skin_starlight",
    rarity: "legendary",
    swatchColors: ["#0f172a", "#f5c542", "#1d4ed8"],
  },
  {
    titleKey: "christmas.loot_skin_polar",
    rarity: "rare",
    swatchColors: ["#e2e8f0", "#94a3b8", "#334155"],
  },
  {
    titleKey: "christmas.loot_skin_evergreen",
    rarity: "common",
    swatchColors: ["#15803d", "#4ade80", "#052e16"],
  },
  {
    titleKey: "christmas.loot_skin_velvet",
    rarity: "rare",
    swatchColors: ["#9f1239", "#fb7185", "#f5c542"],
  },
];

const PLUTONIUM_TIERS: {
  amount: number;
  rarity: LootRarity;
  weight: number;
}[] = [
  { amount: 25, rarity: "common", weight: 32 },
  { amount: 50, rarity: "common", weight: 28 },
  { amount: 100, rarity: "rare", weight: 22 },
  { amount: 250, rarity: "epic", weight: 13 },
  { amount: 500, rarity: "legendary", weight: 5 },
];

const CAPS_TIERS: { amount: number; rarity: LootRarity; weight: number }[] = [
  { amount: 150, rarity: "common", weight: 34 },
  { amount: 300, rarity: "common", weight: 28 },
  { amount: 500, rarity: "rare", weight: 22 },
  { amount: 750, rarity: "epic", weight: 11 },
  { amount: 1250, rarity: "legendary", weight: 5 },
];

const secureRandom = (): number => {
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const buffer = new Uint32Array(1);
    crypto.getRandomValues(buffer);
    return buffer[0] / 0x100000000;
  }
  return Math.random();
};

const pickWeighted = <T extends { weight: number }>(items: T[]): T => {
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
  let roll = secureRandom() * totalWeight;
  for (const item of items) {
    roll -= item.weight;
    if (roll <= 0) return item;
  }
  return items[items.length - 1];
};

const shuffleCopy = <T>(items: T[]): T[] => {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(secureRandom() * (index + 1));
    const current = copy[index];
    copy[index] = copy[swapIndex];
    copy[swapIndex] = current;
  }
  return copy;
};

export const rollRandomLootRewards = (count = PACKAGE_COUNT): LootReward[] => {
  const usedSkinKeys = new Set<string>();
  const rewards: LootReward[] = [];

  for (let index = 0; index < count; index++) {
    const categoryRoll = secureRandom();
    if (categoryRoll < 0.34) {
      const tier = pickWeighted(PLUTONIUM_TIERS);
      rewards.push({
        id: `loot-${Date.now()}-${index}-${Math.floor(secureRandom() * 9999)}`,
        kind: "plutonium",
        rarity: tier.rarity,
        titleKey: "christmas.loot_plutonium",
        amount: tier.amount,
      });
    } else if (categoryRoll < 0.66) {
      const tier = pickWeighted(CAPS_TIERS);
      rewards.push({
        id: `loot-${Date.now()}-${index}-${Math.floor(secureRandom() * 9999)}`,
        kind: "caps",
        rarity: tier.rarity,
        titleKey: "christmas.loot_caps",
        amount: tier.amount,
      });
    } else if (categoryRoll < 0.88) {
      const availableSkins = SKIN_POOL.filter(
        (skin) => !usedSkinKeys.has(skin.titleKey),
      );
      const sourcePool = availableSkins.length > 0 ? availableSkins : SKIN_POOL;
      const chosenSkin =
        sourcePool[Math.floor(secureRandom() * sourcePool.length)];
      usedSkinKeys.add(chosenSkin.titleKey);
      rewards.push({
        id: `loot-${Date.now()}-${index}-${Math.floor(secureRandom() * 9999)}`,
        kind: "skin",
        rarity: chosenSkin.rarity,
        titleKey: chosenSkin.titleKey,
        subtitleKey: "christmas.loot_skin_badge",
        swatchColors: chosenSkin.swatchColors,
      });
    } else if (categoryRoll < 0.95) {
      rewards.push({
        id: `loot-${Date.now()}-${index}-${Math.floor(secureRandom() * 9999)}`,
        kind: "crown",
        rarity: "legendary",
        titleKey: "christmas.loot_crown",
        subtitleKey: "christmas.loot_cosmetic_badge",
      });
    } else {
      rewards.push({
        id: `loot-${Date.now()}-${index}-${Math.floor(secureRandom() * 9999)}`,
        kind: "coal",
        rarity: "common",
        titleKey: "christmas.loot_coal",
        subtitleKey: "christmas.loot_coal_sub",
        amount: 40,
      });
    }
  }

  return rewards;
};

const createInitialSanta = (bounds: StageBounds): SantaPhysicsState => ({
  x: bounds.anchorX,
  y: bounds.anchorY,
  vx: 0,
  vy: 0,
  angle: 0,
  angularVelocity: 0,
  peekOffset: -28 * bounds.scale,
  peekVelocity: 0,
  eyeLookX: 0,
  hatBob: 0,
  hatBobVelocity: 0,
  climbProgress: 0,
  sackX: bounds.anchorX,
  sackY: bounds.anchorY,
  sackVx: 0,
  sackVy: 0,
  sackAngle: 0,
  sackAngularVelocity: 0,
  sackVisible: false,
  sackBurst: false,
  buriedDepth: 0,
  stuckTilt: 0,
  stuckTiltVelocity: 0,
  leftLeg: { hipAngle: -0.22, hipVelocity: 0, kneeAngle: 0.2, kneeVelocity: 0 },
  rightLeg: {
    hipAngle: 0.24,
    hipVelocity: 0,
    kneeAngle: -0.2,
    kneeVelocity: 0,
  },
});

const createInitialRescue = (bounds: StageBounds): RescueTeamState => {
  const scale = bounds.scale;
  const spawnX = bounds.viewportWidth + 140 * scale;
  const makeChar = (offsetX: number): RescueCharacter => ({
    x: spawnX + offsetX * scale,
    y: bounds.footerTop - 22 * scale,
    vx: 0,
    vy: 0,
    facing: -1,
    stridePhase: Math.random() * Math.PI * 2,
    bounceOffset: 0,
    bounceVelocity: 0,
    leanAngle: 0,
  });

  return {
    active: false,
    reindeer: makeChar(0),
    elves: [makeChar(66), makeChar(104)],
    harnessRope: null,
    tugCount: 0,
    tugImpulseTimer: 0,
    pullTension: 0,
  };
};

export class ChristmasSimulation {
  public readonly snowbank = new Snowbank();
  public readonly particles: BurstParticle[] = [];
  public packages: GiftPackage[] = [];
  public climbRope: VerletRope | null = null;
  public climbRopeFade = 1;
  public santa: SantaPhysicsState;
  public rescue: RescueTeamState;
  public phase: SkitPhase = "waiting";
  public phaseTime = 0;
  public elapsedTime = 0;
  public bounds: StageBounds;

  private kickTimer = 0;
  private footprintTimer = 0;
  private dragExitDirection: -1 | 1 = 1;

  constructor(bounds: StageBounds) {
    this.bounds = bounds;
    this.snowbank.resize(bounds.viewportWidth, bounds.scale);
    this.santa = createInitialSanta(bounds);
    this.rescue = createInitialRescue(bounds);
  }

  public updateBounds(nextBounds: StageBounds): void {
    const prev = this.bounds;
    const scaleX = nextBounds.viewportWidth / Math.max(1, prev.viewportWidth);
    const scaleRatio = nextBounds.scale / Math.max(0.1, prev.scale);
    const anchorDx = nextBounds.anchorX - prev.anchorX;
    const anchorDy = nextBounds.anchorY - prev.anchorY;
    const footerDy = nextBounds.footerTop - prev.footerTop;
    const sideFlipped = nextBounds.containerSide !== prev.containerSide;
    const scale = nextBounds.scale;

    this.bounds = nextBounds;
    this.snowbank.resize(nextBounds.viewportWidth, scale);

    const remapAnchorX = (x: number): number =>
      sideFlipped ? nextBounds.anchorX - (x - prev.anchorX) : x + anchorDx;
    const remapStageX = (x: number): number => x * scaleX;
    const horizontalMargin = Math.max(36, 72 * scale);

    if (
      this.phase === "waiting" ||
      this.phase === "lurking_peek" ||
      this.phase === "lurking_hide" ||
      this.phase === "throwing_rope"
    ) {
      this.santa.x = nextBounds.anchorX;
      this.santa.y = nextBounds.anchorY;
      this.santa.peekOffset *= scaleRatio;
    } else if (this.phase === "climbing") {
      this.santa.x = Math.max(
        28 * scale,
        Math.min(
          nextBounds.viewportWidth - 28 * scale,
          remapAnchorX(this.santa.x),
        ),
      );
      this.santa.y = Math.min(
        this.snowbank.surfaceY(this.santa.x, nextBounds.footerTop) - 18 * scale,
        this.santa.y + anchorDy,
      );
      this.santa.sackX = remapAnchorX(this.santa.sackX);
      this.santa.sackY += anchorDy;
      if (sideFlipped) {
        this.santa.vx = -this.santa.vx;
        this.santa.sackVx = -this.santa.sackVx;
        this.santa.angle = -this.santa.angle;
        this.santa.sackAngle = -this.santa.sackAngle;
      }
    } else if (this.phase === "falling") {
      this.santa.x = Math.max(
        horizontalMargin,
        Math.min(
          nextBounds.viewportWidth - horizontalMargin,
          remapStageX(this.santa.x),
        ),
      );
      const snowY = this.snowbank.surfaceY(this.santa.x, nextBounds.footerTop);
      this.santa.y = Math.min(snowY - 8 * scale, this.santa.y + footerDy);
      if (this.santa.sackVisible && !this.santa.sackBurst) {
        this.santa.sackX = Math.max(
          horizontalMargin,
          Math.min(
            nextBounds.viewportWidth - horizontalMargin,
            remapStageX(this.santa.sackX),
          ),
        );
        const sackSnowY = this.snowbank.surfaceY(
          this.santa.sackX,
          nextBounds.footerTop,
        );
        this.santa.sackY = Math.min(
          sackSnowY - 16 * scale,
          this.santa.sackY + footerDy,
        );
      }
    } else if (
      this.phase === "stuck_flailing" ||
      this.phase === "rescue_approach" ||
      this.phase === "rescue_hitching" ||
      this.phase === "rescue_pulling"
    ) {
      this.santa.x = Math.max(
        horizontalMargin,
        Math.min(
          nextBounds.viewportWidth - horizontalMargin,
          remapStageX(this.santa.x),
        ),
      );
      this.santa.y =
        this.snowbank.surfaceY(this.santa.x, nextBounds.footerTop) + 10 * scale;
    } else if (this.phase === "rescue_dragging") {
      this.santa.x = remapStageX(this.santa.x);
      const snowY = this.snowbank.surfaceY(this.santa.x, nextBounds.footerTop);
      this.santa.y = Math.min(snowY - 12 * scale, this.santa.y + footerDy);
    }

    if (this.climbRope && this.climbRope.nodes.length > 0) {
      this.climbRope.remap(remapAnchorX, anchorDy);
      const dropHeight = Math.max(
        85 * scale,
        Math.min(
          340 * scale,
          nextBounds.footerTop - nextBounds.anchorY - 75 * scale,
        ),
      );
      this.climbRope.segmentLength = Math.max(
        8 * scale,
        Math.min(26 * scale, dropHeight / this.climbRope.nodes.length),
      );
      this.climbRope.pinNode(0, nextBounds.anchorX, nextBounds.anchorY);
    }

    if (this.rescue.active) {
      const characters: RescueCharacter[] = [
        this.rescue.reindeer,
        this.rescue.elves[0],
        this.rescue.elves[1],
      ];
      for (const character of characters) {
        character.x = remapStageX(character.x);
        character.y =
          this.snowbank.surfaceY(character.x, nextBounds.footerTop) -
          character.bounceOffset;
      }

      if (this.rescue.harnessRope && this.rescue.harnessRope.nodes.length > 1) {
        this.rescue.harnessRope.remap(remapStageX, footerDy);
        const harness = this.getReindeerHarnessPoint();
        const boots = this.getSantaBootPoint();
        this.rescue.harnessRope.pinNode(0, harness.x, harness.y);
        this.rescue.harnessRope.pinNode(
          this.rescue.harnessRope.nodes.length - 1,
          boots.x,
          boots.y,
        );
        const span = Math.hypot(boots.x - harness.x, boots.y - harness.y);
        const segmentCount = this.rescue.harnessRope.nodes.length - 1;
        this.rescue.harnessRope.segmentLength = Math.max(
          8 * scale,
          (span * 1.12) / segmentCount,
        );
      }
    }

    const edgePad = Math.max(24, 44 * scale);
    for (const pkg of this.packages) {
      pkg.size = Math.round(pkg.baseSize * scale);
      pkg.x = Math.max(
        edgePad,
        Math.min(nextBounds.viewportWidth - edgePad, remapStageX(pkg.x)),
      );
      if (pkg.grounded || pkg.settled) {
        pkg.y =
          this.snowbank.surfaceY(pkg.x, nextBounds.footerTop) - pkg.size * 0.36;
      } else {
        pkg.y += footerDy;
      }
    }

    for (const particle of this.particles) {
      particle.x = remapStageX(particle.x);
      particle.y += footerDy;
    }
  }

  public restartSkit(delaySeconds = 0.25): void {
    this.phase = "waiting";
    this.phaseTime = Math.max(0, 2.2 - delaySeconds);
    this.climbRope = null;
    this.climbRopeFade = 1;
    this.packages = [];
    this.santa = createInitialSanta(this.bounds);
    this.rescue = createInitialRescue(this.bounds);
    this.kickTimer = 0;
  }

  public openPackage(packageId: number): LootReward | null {
    const target = this.packages.find(
      (pkg) => pkg.id === packageId && !pkg.opened,
    );
    if (!target) return null;
    target.opened = true;
    target.openedAt = this.elapsedTime;
    this.spawnConfettiBurst(
      target.x,
      target.y - target.size * 0.4,
      target.reward.rarity,
    );
    return target.reward;
  }

  public step(rawDt: number): void {
    const clampedDt = Math.min(0.05, Math.max(0.001, rawDt));
    const substeps = 2;
    const dt = clampedDt / substeps;

    for (let substep = 0; substep < substeps; substep++) {
      this.elapsedTime += dt;
      this.phaseTime += dt;
      this.stepParticles(dt);
      this.stepSkit(dt);
      this.stepPackages(dt);
      if (substep === 0) {
        this.snowbank.stepRelaxation();
      }
    }
  }

  private stepParticles(dt: number): void {
    for (let index = this.particles.length - 1; index >= 0; index--) {
      const particle = this.particles[index];
      particle.life += dt;
      if (particle.life >= particle.maxLife) {
        this.particles.splice(index, 1);
        continue;
      }
      particle.vy += GRAVITY * particle.gravityScale * dt;
      particle.vx *= 1 - 0.85 * dt;
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.angle += particle.angularVelocity * dt;

      const floorY = this.snowbank.surfaceY(particle.x, this.bounds.footerTop);
      if (particle.shape === "snow" && particle.y > floorY) {
        this.snowbank.deposit(particle.x, particle.size * 0.18);
        this.particles.splice(index, 1);
      }
    }
  }

  public spawnSnowBurst(
    x: number,
    y: number,
    count: number,
    speedMin: number,
    speedMax: number,
  ): void {
    for (let index = 0; index < count; index++) {
      const angle = -Math.PI * (0.12 + Math.random() * 0.76);
      const speed = speedMin + Math.random() * (speedMax - speedMin);
      this.particles.push({
        x: x + (Math.random() - 0.5) * 28,
        y: y + (Math.random() - 0.5) * 10,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: 2.2 + Math.random() * 4.5,
        life: 0,
        maxLife: 0.55 + Math.random() * 0.65,
        color: Math.random() < 0.7 ? "#ffffff" : "#d8eeff",
        gravityScale: 0.72,
        angle: 0,
        angularVelocity: 0,
        shape: "snow",
      });
    }
  }

  private spawnConfettiBurst(x: number, y: number, rarity: LootRarity): void {
    const palette =
      rarity === "legendary"
        ? ["#ffd966", "#fff8cc", "#f59e0b", "#ffffff", "#ff3855"]
        : rarity === "epic"
          ? ["#c084fc", "#f5c542", "#60a5fa", "#ffffff", "#f472b6"]
          : ["#ff3855", "#22c55e", "#ffd966", "#ffffff", "#38bdf8"];

    for (let index = 0; index < 36; index++) {
      const angle = -Math.PI * (0.08 + Math.random() * 0.84);
      const speed = 130 + Math.random() * 290;
      this.particles.push({
        x: x + (Math.random() - 0.5) * 12,
        y: y + (Math.random() - 0.5) * 10,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 60,
        size: 3.5 + Math.random() * 4.2,
        life: 0,
        maxLife: 0.8 + Math.random() * 0.7,
        color: palette[index % palette.length],
        gravityScale: 0.42,
        angle: Math.random() * Math.PI * 2,
        angularVelocity: (Math.random() - 0.5) * 14,
        shape: index % 4 === 0 ? "star" : "confetti",
      });
    }
  }

  private transitionTo(next: SkitPhase): void {
    this.phase = next;
    this.phaseTime = 0;
  }

  private stepSkit(dt: number): void {
    const santa = this.santa;
    const side = this.bounds.containerSide;
    const scale = this.bounds.scale;
    const getFloorY = (x: number) =>
      this.snowbank.surfaceY(x, this.bounds.footerTop);

    // Secondary spring for Santa's hat pom-pom
    const hatForce = -95 * santa.hatBob - 9 * santa.hatBobVelocity;
    santa.hatBobVelocity += hatForce * dt;
    santa.hatBob += santa.hatBobVelocity * dt;

    switch (this.phase) {
      case "waiting": {
        santa.x = this.bounds.anchorX;
        santa.y = this.bounds.anchorY;
        santa.peekOffset = -28 * scale;
        if (this.phaseTime >= 2.2) {
          this.transitionTo("lurking_peek");
        }
        break;
      }

      case "lurking_peek": {
        santa.x = this.bounds.anchorX;
        santa.y = this.bounds.anchorY;
        const target = (this.bounds.hasSideGutter ? 44 : 30) * scale;
        const accel =
          135 * (target - santa.peekOffset) - 13 * santa.peekVelocity;
        santa.peekVelocity += accel * dt;
        santa.peekOffset += santa.peekVelocity * dt;
        santa.hatBobVelocity -= accel * 0.008 * dt;
        santa.eyeLookX =
          this.phaseTime < 0.65
            ? side * 2.4
            : Math.sin((this.phaseTime - 0.65) * 8) * 2.8;
        if (this.phaseTime >= 1.55) {
          this.transitionTo("lurking_hide");
        }
        break;
      }

      case "lurking_hide": {
        santa.x = this.bounds.anchorX;
        santa.y = this.bounds.anchorY;
        const target = -34 * scale;
        const accel =
          340 * (target - santa.peekOffset) - 24 * santa.peekVelocity;
        santa.peekVelocity += accel * dt;
        santa.peekOffset += santa.peekVelocity * dt;
        if (this.phaseTime >= 0.85) {
          this.launchClimbRope();
          this.transitionTo("throwing_rope");
        }
        break;
      }

      case "throwing_rope": {
        santa.x = this.bounds.anchorX;
        santa.y = this.bounds.anchorY;
        const target = (this.bounds.hasSideGutter ? 28 : 22) * scale;
        const accel =
          160 * (target - santa.peekOffset) - 16 * santa.peekVelocity;
        santa.peekVelocity += accel * dt;
        santa.peekOffset += santa.peekVelocity * dt;
        const ropeWall = {
          x: this.bounds.anchorX + side * 6 * scale,
          side,
        };
        this.climbRope?.step(
          dt,
          GRAVITY * 0.85,
          0.992,
          getFloorY,
          10,
          ropeWall,
        );

        if (this.phaseTime >= 1.15 && this.climbRope) {
          santa.climbProgress = 1.2;
          const gripNode = this.climbRope.nodes[1];
          santa.x = gripNode.x + side * 14 * scale;
          santa.y = gripNode.y + 18 * scale;
          santa.sackVisible = true;
          santa.sackBurst = false;
          santa.sackX = santa.x + side * 28 * scale;
          santa.sackY = santa.y + 12 * scale;
          santa.sackVx = side * 40 * scale;
          santa.sackVy = 20 * scale;
          santa.angle = side * 0.15;
          this.transitionTo("climbing");
        }
        break;
      }

      case "climbing": {
        if (!this.climbRope) {
          this.transitionTo("falling");
          break;
        }
        // Advance Santa down the Verlet rope
        santa.climbProgress += dt * 3.1;
        const maxNode = this.climbRope.nodes.length - 2;
        const clampedProgress = Math.min(maxNode, santa.climbProgress);
        const lowIndex = Math.floor(clampedProgress);
        const highIndex = Math.min(
          this.climbRope.nodes.length - 1,
          lowIndex + 1,
        );
        const blend = clampedProgress - lowIndex;

        // Heavy sack pulls the rope outward and downward with real inertia (away from the container!)
        const heavyPullX =
          side *
          (320 + Math.sin(this.elapsedTime * 5.2) * 120) *
          (0.65 + santa.climbProgress * 0.14) *
          scale;
        const heavyPullY = (1850 + santa.climbProgress * 280) * scale;
        this.climbRope.addForce(lowIndex, heavyPullX, heavyPullY, dt);
        this.climbRope.addForce(
          highIndex,
          heavyPullX * 0.8,
          heavyPullY * 0.9,
          dt,
        );

        const ropeWall = {
          x: this.bounds.anchorX + side * 6 * scale,
          side,
        };
        this.climbRope.step(dt, GRAVITY * 0.9, 0.989, getFloorY, 12, ropeWall);

        const nodeA = this.climbRope.nodes[lowIndex];
        const nodeB = this.climbRope.nodes[highIndex];
        const gripX = nodeA.x * (1 - blend) + nodeB.x * blend;
        const gripY = nodeA.y * (1 - blend) + nodeB.y * blend;

        const prevX = santa.x;
        const prevY = santa.y;
        santa.x = gripX + side * 14 * scale;
        santa.y = gripY + 24 * scale;
        santa.vx = (santa.x - prevX) / dt;
        santa.vy = (santa.y - prevY) / dt;

        // Coupled heavy gift sack tethered to Santa's back via spring-pendulum
        const tetherX = santa.x + side * 14 * scale;
        const tetherY = santa.y + 4 * scale;
        const sackDx = santa.sackX - tetherX;
        const sackDy = santa.sackY - tetherY;
        const sackDist = Math.hypot(sackDx, sackDy) || 1;
        const tetherLength = 30 * scale;
        if (sackDist > tetherLength) {
          const stretch = sackDist - tetherLength;
          santa.sackVx -= (sackDx / sackDist) * stretch * 52 * dt;
          santa.sackVy -= (sackDy / sackDist) * stretch * 52 * dt;
        }
        santa.sackVy += GRAVITY * 1.15 * dt;
        santa.sackVx *= 1 - 1.2 * dt;
        santa.sackVy *= 1 - 1.2 * dt;
        santa.sackX += santa.sackVx * dt;
        santa.sackY += santa.sackVy * dt;
        santa.sackAngle =
          Math.atan2(santa.sackX - tetherX, santa.sackY - tetherY) * -0.6;

        // Heavy sack drags Santa's body angle back
        const targetAngle =
          side * (0.2 + Math.min(0.65, santa.climbProgress * 0.08));
        santa.angle += (targetAngle - santa.angle) * Math.min(1, dt * 8);

        // Once halfway down (or nearing the snowbank on shorter screens), heavy sack pulls him right off the rope!
        const dropTriggerNode = Math.min(
          this.climbRope.nodes.length * 0.56,
          6.8,
        );
        const dropTriggerY =
          this.bounds.footerTop -
          Math.max(
            90 * scale,
            (this.bounds.footerTop - this.bounds.anchorY) * 0.36,
          );
        const shouldSlipOff =
          santa.climbProgress >= dropTriggerNode ||
          santa.y >= dropTriggerY ||
          this.phaseTime >= 2.15;
        if (shouldSlipOff) {
          // Whip rope slightly upward from sudden unload
          this.climbRope.addForce(
            lowIndex,
            -side * 550 * scale,
            -900 * scale,
            dt,
          );
          santa.vx = side * 125 * scale;
          santa.vy = 110 * scale;
          // Torque from the heavy sack flips him upside-down!
          santa.angularVelocity = side * -5.4;
          santa.sackVx = side * 175 * scale;
          santa.sackVy = -110 * scale;
          santa.sackAngularVelocity = side * 6.2;
          this.transitionTo("falling");
        }
        break;
      }

      case "falling": {
        if (this.climbRope) {
          const ropeWall = { x: this.bounds.anchorX + side * 6 * scale, side };
          this.climbRope.step(dt, GRAVITY * 0.85, 0.99, getFloorY, 8, ropeWall);
          this.climbRopeFade = Math.max(0, this.climbRopeFade - dt * 0.45);
        }

        // Rigid-body freefall for Santa
        santa.vy += GRAVITY * dt;
        santa.x += santa.vx * dt;
        santa.y += santa.vy * dt;

        // Keep Santa comfortably inside viewport horizontally
        const margin = Math.max(36, 72 * scale);
        if (santa.x < margin) {
          santa.x = margin;
          santa.vx = Math.abs(santa.vx) * 0.45;
        } else if (santa.x > this.bounds.viewportWidth - margin) {
          santa.x = this.bounds.viewportWidth - margin;
          santa.vx = -Math.abs(santa.vx) * 0.45;
        }

        // Rotate smoothly toward upside-down (PI radians) during freefall
        const upsideDownDelta = Math.PI - santa.angle;
        santa.angularVelocity += upsideDownDelta * 14 * dt;
        santa.angularVelocity *= 1 - 2.6 * dt;
        santa.angle += santa.angularVelocity * dt;

        // Heavy sack freefalls alongside until it bursts on/near impact
        if (santa.sackVisible && !santa.sackBurst) {
          santa.sackVy += GRAVITY * 1.15 * dt;
          santa.sackX += santa.sackVx * dt;
          santa.sackY += santa.sackVy * dt;
          santa.sackAngle += santa.sackAngularVelocity * dt;

          const sackFloor = getFloorY(santa.sackX);
          if (santa.sackY >= sackFloor - 14 * scale) {
            this.burstSackIntoPackages(santa.sackX, sackFloor - 18 * scale);
          }
        }

        // Check Santa crashing headfirst into the snowbank!
        const snowSurface = getFloorY(santa.x);
        if (santa.y >= snowSurface - 6 * scale) {
          santa.y = snowSurface + 10 * scale;
          santa.vx = 0;
          santa.vy = 0;
          santa.angle = Math.PI;
          santa.angularVelocity = 0;
          santa.buriedDepth = 26 * scale;
          santa.stuckTilt = side * 0.14;
          santa.stuckTiltVelocity = -side * 2.2;
          santa.leftLeg = {
            hipAngle: -0.32,
            hipVelocity: -5.8,
            kneeAngle: 0.42,
            kneeVelocity: 4.4,
          };
          santa.rightLeg = {
            hipAngle: 0.34,
            hipVelocity: 6.2,
            kneeAngle: -0.35,
            kneeVelocity: -5.1,
          };

          // Carve real crater & blast snow into the air!
          this.snowbank.crater(santa.x, 54 * scale, 20 * scale);
          this.spawnSnowBurst(
            santa.x,
            snowSurface,
            58,
            120 * scale,
            390 * scale,
          );

          // If the sack hasn't burst yet, burst it right on impact!
          if (!santa.sackBurst) {
            this.burstSackIntoPackages(
              santa.x + side * 24 * scale,
              snowSurface - 16 * scale,
            );
          }

          this.transitionTo("stuck_flailing");
        }
        break;
      }

      case "stuck_flailing": {
        if (this.climbRope) {
          this.climbRopeFade = Math.max(0, this.climbRopeFade - dt * 0.8);
          if (this.climbRopeFade <= 0) this.climbRope = null;
        }
        this.stepFlailingLegs(dt, 1);

        if (this.phaseTime >= 4.4) {
          this.startRescueApproach();
          this.transitionTo("rescue_approach");
        }
        break;
      }

      case "rescue_approach": {
        this.stepFlailingLegs(dt, 1.15);
        this.stepRescueApproach(dt, getFloorY);
        break;
      }

      case "rescue_hitching": {
        this.stepFlailingLegs(dt, 1.25);
        this.stepRescueHitching(dt, getFloorY);
        break;
      }

      case "rescue_pulling": {
        this.stepFlailingLegs(dt, 1.45);
        this.stepRescuePulling(dt, getFloorY);
        break;
      }

      case "rescue_dragging": {
        this.stepRescueDragging(dt, getFloorY);
        break;
      }

      case "done": {
        this.rescue.active = false;
        break;
      }
    }
  }

  private launchClimbRope(): void {
    const side = this.bounds.containerSide;
    const scale = this.bounds.scale;
    const dropHeight = Math.max(
      85 * scale,
      Math.min(
        340 * scale,
        this.bounds.footerTop - this.bounds.anchorY - 75 * scale,
      ),
    );
    const nodeCount = 14;
    const segmentLength = Math.max(
      8 * scale,
      Math.min(26 * scale, dropHeight / nodeCount),
    );
    const rope = new VerletRope(
      nodeCount,
      segmentLength,
      this.bounds.anchorX,
      this.bounds.anchorY,
    );

    const launchDt = 1 / 60;
    for (let index = 1; index < rope.nodes.length; index++) {
      const node = rope.nodes[index];
      node.x = this.bounds.anchorX + side * index * 4 * scale;
      node.y = this.bounds.anchorY + index * 2 * scale;
      const ratio = index / rope.nodes.length;
      const throwVx = side * (200 + ratio * 210) * scale;
      const throwVy = (-180 + ratio * 100) * scale;
      rope.setNodeVelocity(index, throwVx, throwVy, launchDt);
    }

    this.climbRope = rope;
    this.climbRopeFade = 1;
  }

  private burstSackIntoPackages(originX: number, originY: number): void {
    const scale = this.bounds.scale;
    this.santa.sackBurst = true;
    this.santa.sackVisible = false;
    this.spawnSnowBurst(originX, originY, 26, 90 * scale, 260 * scale);

    const rewards = rollRandomLootRewards(PACKAGE_COUNT);
    const wraps = shuffleCopy(GIFT_WRAPS);
    const width = this.bounds.viewportWidth;

    // Spread target landing zones across the snowbank while still driven by true ballistic physics
    const edgePad = Math.max(24, 44 * scale);
    const safeMinX = Math.max(edgePad, width * 0.08);
    const safeMaxX = Math.min(width - edgePad, width * 0.92);
    const span = Math.max(120, safeMaxX - safeMinX);
    const flightDurationEstimate = 0.88;
    const santaClearance = 68 * scale;

    this.packages = rewards.map((reward, index) => {
      const slotRatio = (index + 0.5) / PACKAGE_COUNT;
      const jitter = (secureRandom() - 0.5) * (span / PACKAGE_COUNT) * 0.42;
      let desiredLandX = Math.max(
        safeMinX,
        Math.min(safeMaxX, safeMinX + slotRatio * span + jitter),
      );
      // Keep gifts clear of Santa's buried boots so his flailing legs are unobstructed
      if (Math.abs(desiredLandX - this.santa.x) < santaClearance) {
        const shiftedX =
          this.santa.x < width * 0.5
            ? this.santa.x + santaClearance + 12 * scale
            : this.santa.x - santaClearance - 12 * scale;
        desiredLandX = Math.max(safeMinX, Math.min(safeMaxX, shiftedX));
      }
      const initialVx =
        (desiredLandX - originX) / flightDurationEstimate +
        (secureRandom() - 0.5) * 45 * scale;
      const initialVy = -(330 + secureRandom() * 220) * Math.max(0.75, scale);
      const baseSize = 25 + Math.floor(secureRandom() * 5);

      return {
        id: index + 1,
        x: originX + (secureRandom() - 0.5) * 18 * scale,
        y: originY - secureRandom() * 14 * scale,
        vx: initialVx,
        vy: initialVy,
        angle: (secureRandom() - 0.5) * 1.4,
        angularVelocity: (secureRandom() - 0.5) * 12,
        baseSize,
        size: Math.round(baseSize * scale),
        grounded: false,
        settled: false,
        opened: false,
        openedAt: 0,
        bounceCount: 0,
        wrap: wraps[index % wraps.length],
        reward,
      };
    });
  }

  private stepPackages(dt: number): void {
    const width = this.bounds.viewportWidth;
    const edgePad = Math.max(24, 44 * this.bounds.scale);
    for (const pkg of this.packages) {
      if (pkg.opened) continue;

      const floorY = this.snowbank.surfaceY(pkg.x, this.bounds.footerTop);
      const restY = floorY - pkg.size * 0.36;

      if (pkg.settled) {
        // Gently track snowbank height if more snow accumulates underneath
        pkg.y += (restY - pkg.y) * Math.min(1, dt * 6);
        const slopeAngle = Math.atan(this.snowbank.slopeAt(pkg.x)) * 0.65;
        pkg.angle += (slopeAngle - pkg.angle) * Math.min(1, dt * 5);
        continue;
      }

      pkg.vy += GRAVITY * dt;
      pkg.vx *= 1 - 0.25 * dt;
      pkg.x += pkg.vx * dt;
      pkg.y += pkg.vy * dt;
      pkg.angle += pkg.angularVelocity * dt;

      // Soft bounce off viewport edges so all 5 stay reachable
      if (pkg.x < edgePad) {
        pkg.x = edgePad;
        pkg.vx = Math.abs(pkg.vx) * 0.6;
        pkg.angularVelocity *= -0.7;
      } else if (pkg.x > width - edgePad) {
        pkg.x = width - edgePad;
        pkg.vx = -Math.abs(pkg.vx) * 0.6;
        pkg.angularVelocity *= -0.7;
      }

      if (pkg.y >= restY) {
        pkg.y = restY;
        const impactSpeed = Math.abs(pkg.vy);
        if (impactSpeed > 75 && pkg.bounceCount < 3) {
          pkg.vy = -impactSpeed * 0.42;
          pkg.vx *= 0.68;
          pkg.angularVelocity = pkg.vx * 0.032 + (Math.random() - 0.5) * 3;
          pkg.bounceCount += 1;
          this.snowbank.crater(
            pkg.x,
            pkg.size * 0.55,
            Math.min(6, impactSpeed * 0.015),
          );
          this.spawnSnowBurst(pkg.x, floorY, 8, 45, 130);
        } else {
          pkg.vy = 0;
          pkg.vx *= 1 - 9 * dt;
          pkg.angularVelocity *= 1 - 10 * dt;
          pkg.grounded = true;
          const slopeAngle = Math.atan(this.snowbank.slopeAt(pkg.x)) * 0.65;
          pkg.angle += (slopeAngle - pkg.angle) * Math.min(1, dt * 9);
          if (Math.abs(pkg.vx) < 8 && Math.abs(pkg.angularVelocity) < 0.2) {
            pkg.vx = 0;
            pkg.angularVelocity = 0;
            pkg.settled = true;
          }
        }
      }
    }
  }

  private stepFlailingLegs(dt: number, urgency: number): void {
    const santa = this.santa;

    // Periodic uneven kick impulses so legs flail organically via spring-pendulum physics
    this.kickTimer -= dt;
    if (this.kickTimer <= 0) {
      this.kickTimer = (0.14 + Math.random() * 0.16) / urgency;
      const kickLeft = Math.random() < 0.5;
      const kickStrength = (5.5 + Math.random() * 6.5) * urgency;
      if (kickLeft) {
        santa.leftLeg.hipVelocity +=
          (Math.random() < 0.5 ? -1 : 1) * kickStrength;
        santa.leftLeg.kneeVelocity +=
          (Math.random() - 0.5) * kickStrength * 1.4;
      } else {
        santa.rightLeg.hipVelocity +=
          (Math.random() < 0.5 ? -1 : 1) * kickStrength;
        santa.rightLeg.kneeVelocity +=
          (Math.random() - 0.5) * kickStrength * 1.4;
      }
      santa.stuckTiltVelocity += (Math.random() - 0.5) * 1.9 * urgency;

      // Occasional little snow kick puff
      if (Math.random() < 0.35) {
        const snowY = this.snowbank.surfaceY(santa.x, this.bounds.footerTop);
        this.spawnSnowBurst(santa.x, snowY - 4, 3, 35, 95);
      }
    }

    const updateLeg = (leg: LegOscillator, restHip: number) => {
      const hipAccel = 52 * (restHip - leg.hipAngle) - 3.6 * leg.hipVelocity;
      leg.hipVelocity += hipAccel * dt;
      leg.hipAngle = Math.max(
        -0.95,
        Math.min(0.95, leg.hipAngle + leg.hipVelocity * dt),
      );

      const kneeAccel =
        65 * (-leg.hipAngle * 0.45 - leg.kneeAngle) - 4.2 * leg.kneeVelocity;
      leg.kneeVelocity += kneeAccel * dt;
      leg.kneeAngle = Math.max(
        -1.05,
        Math.min(1.05, leg.kneeAngle + leg.kneeVelocity * dt),
      );
    };

    updateLeg(santa.leftLeg, -0.26);
    updateLeg(santa.rightLeg, 0.26);

    const tiltTarget =
      this.phase === "rescue_pulling"
        ? this.dragExitDirection * Math.min(0.58, this.rescue.pullTension * 0.6)
        : 0;
    const tiltAccel =
      48 * (tiltTarget - santa.stuckTilt) - 5.2 * santa.stuckTiltVelocity;
    santa.stuckTiltVelocity += tiltAccel * dt;
    santa.stuckTilt += santa.stuckTiltVelocity * dt;
  }

  private startRescueApproach(): void {
    const width = this.bounds.viewportWidth;
    const scale = this.bounds.scale;
    // Choose whichever side has more room for the reindeer & elves!
    this.dragExitDirection = this.santa.x < width * 0.5 ? 1 : -1;
    const enterFromRight = this.dragExitDirection === 1;
    const spawnX = enterFromRight ? width + 110 * scale : -110 * scale;
    const approachFacing: -1 | 1 = enterFromRight ? -1 : 1;

    const resetChar = (offsetX: number): RescueCharacter => {
      const x = spawnX + offsetX * scale * (enterFromRight ? 1 : -1);
      return {
        x,
        y: this.snowbank.surfaceY(x, this.bounds.footerTop),
        vx: 0,
        vy: 0,
        facing: approachFacing,
        stridePhase: Math.random() * Math.PI * 2,
        bounceOffset: 0,
        bounceVelocity: 0,
        leanAngle: 0,
      };
    };

    this.rescue = {
      active: true,
      reindeer: resetChar(0),
      elves: [resetChar(74), resetChar(114)],
      harnessRope: null,
      tugCount: 0,
      tugImpulseTimer: 0,
      pullTension: 0,
    };
  }

  private stepCharacterAlongSnow(
    character: RescueCharacter,
    targetX: number,
    maxSpeed: number,
    dt: number,
    getFloorY: (x: number) => number,
    strideFreq: number,
  ): number {
    const dx = targetX - character.x;
    const distance = Math.abs(dx);
    const desiredVx =
      distance > 6 ? Math.sign(dx) * Math.min(maxSpeed, distance * 3.4) : 0;
    character.vx += (desiredVx - character.vx) * Math.min(1, dt * 8);
    character.x += character.vx * dt;

    if (Math.abs(character.vx) > 12) {
      character.facing = character.vx > 0 ? 1 : -1;
      character.stridePhase +=
        dt * strideFreq * (Math.abs(character.vx) / maxSpeed);
      if (
        character.bounceOffset <= 0.5 &&
        Math.sin(character.stridePhase) > 0.72
      ) {
        character.bounceVelocity = 115;
      }
    }

    character.bounceVelocity -= 620 * dt;
    character.bounceOffset += character.bounceVelocity * dt;
    if (character.bounceOffset < 0) {
      character.bounceOffset = 0;
      character.bounceVelocity = 0;
    }

    const snowY = getFloorY(character.x);
    character.y = snowY - character.bounceOffset;
    character.leanAngle =
      Math.atan(this.snowbank.slopeAt(character.x)) * 0.5 +
      (character.vx / maxSpeed) * 0.08;
    return distance;
  }

  private stepRescueApproach(
    dt: number,
    getFloorY: (x: number) => number,
  ): void {
    const dir = this.dragExitDirection;
    const scale = this.bounds.scale;
    const width = this.bounds.viewportWidth;
    const availableRoom =
      dir === 1 ? width - this.santa.x - 46 * scale : this.santa.x - 46 * scale;
    const deerOffset = Math.max(
      76 * scale,
      Math.min(138 * scale, availableRoom),
    );
    const reindeerTargetX = this.santa.x + dir * deerOffset;
    const elf1TargetX = this.santa.x + dir * (deerOffset * 0.42);
    const elf2TargetX = this.santa.x + dir * (deerOffset * 0.68);
    const speedScale = Math.max(0.75, scale);

    const deerDist = this.stepCharacterAlongSnow(
      this.rescue.reindeer,
      reindeerTargetX,
      250 * speedScale,
      dt,
      getFloorY,
      11.5,
    );
    const elf1Dist = this.stepCharacterAlongSnow(
      this.rescue.elves[0],
      elf1TargetX,
      275 * speedScale,
      dt,
      getFloorY,
      15,
    );
    const elf2Dist = this.stepCharacterAlongSnow(
      this.rescue.elves[1],
      elf2TargetX,
      265 * speedScale,
      dt,
      getFloorY,
      14,
    );

    this.footprintTimer -= dt;
    if (this.footprintTimer <= 0) {
      this.footprintTimer = 0.12;
      this.spawnSnowBurst(
        this.rescue.reindeer.x,
        getFloorY(this.rescue.reindeer.x),
        3,
        35,
        90,
      );
    }

    if (deerDist < 12 && elf1Dist < 12 && elf2Dist < 12) {
      // Turn reindeer outward ready to pull!
      this.rescue.reindeer.facing = dir;
      this.rescue.reindeer.vx = 0;
      this.rescue.elves[0].facing = -dir as -1 | 1;
      this.rescue.elves[1].facing = -dir as -1 | 1;

      // Create Verlet harness rope between reindeer collar and Santa's flailing boots
      const harnessAnchor = this.getReindeerHarnessPoint();
      const bootAnchor = this.getSantaBootPoint();
      const span = Math.hypot(
        bootAnchor.x - harnessAnchor.x,
        bootAnchor.y - harnessAnchor.y,
      );
      const nodeCount = 10;
      const rope = new VerletRope(
        nodeCount,
        (span * 1.14) / (nodeCount - 1),
        harnessAnchor.x,
        harnessAnchor.y,
      );
      for (let index = 0; index < nodeCount; index++) {
        const ratio = index / (nodeCount - 1);
        const node = rope.nodes[index];
        node.x = harnessAnchor.x + (bootAnchor.x - harnessAnchor.x) * ratio;
        node.y =
          harnessAnchor.y +
          (bootAnchor.y - harnessAnchor.y) * ratio +
          Math.sin(ratio * Math.PI) * 18;
        node.prevX = node.x;
        node.prevY = node.y;
      }
      rope.pinNode(0, harnessAnchor.x, harnessAnchor.y);
      rope.pinNode(nodeCount - 1, bootAnchor.x, bootAnchor.y);
      this.rescue.harnessRope = rope;
      this.transitionTo("rescue_hitching");
    }
  }

  private stepRescueHitching(
    dt: number,
    getFloorY: (x: number) => number,
  ): void {
    const dir = this.dragExitDirection;
    const rope = this.rescue.harnessRope;
    if (!rope) return;

    // Elves hop busily while tying the harness onto Santa's boots!
    for (let index = 0; index < this.rescue.elves.length; index++) {
      const elf = this.rescue.elves[index];
      elf.stridePhase += dt * 11;
      elf.bounceOffset = Math.abs(Math.sin(elf.stridePhase + index * 1.4)) * 7;
      elf.y = getFloorY(elf.x) - elf.bounceOffset;
      elf.leanAngle = -dir * 0.14;
    }

    this.rescue.reindeer.facing = dir;
    this.rescue.reindeer.y = getFloorY(this.rescue.reindeer.x);

    const harness = this.getReindeerHarnessPoint();
    const boots = this.getSantaBootPoint();
    rope.pinNode(0, harness.x, harness.y);
    rope.pinNode(rope.nodes.length - 1, boots.x, boots.y);
    rope.step(dt, GRAVITY * 0.8, 0.96, getFloorY, 10);

    if (this.phaseTime >= 1.25) {
      this.rescue.tugCount = 0;
      this.rescue.tugImpulseTimer = 0.05;
      this.rescue.pullTension = 0;
      this.rescue.elves[0].facing = dir;
      this.rescue.elves[1].facing = dir;
      this.transitionTo("rescue_pulling");
    }
  }

  private stepRescuePulling(
    dt: number,
    getFloorY: (x: number) => number,
  ): void {
    const dir = this.dragExitDirection;
    const rope = this.rescue.harnessRope;
    if (!rope) return;

    this.rescue.tugImpulseTimer -= dt;
    if (this.rescue.tugImpulseTimer <= 0) {
      this.rescue.tugCount += 1;
      this.rescue.tugImpulseTimer = 0.85;
      // Reindeer & elves heave forward!
      this.rescue.reindeer.vx = dir * 135;
      this.rescue.reindeer.bounceVelocity = 85;
      this.rescue.elves[0].vx = dir * 110;
      this.rescue.elves[1].vx = dir * 115;

      const snowY = getFloorY(this.santa.x);
      this.spawnSnowBurst(this.santa.x, snowY, 16, 70, 195);
      this.spawnSnowBurst(
        this.rescue.reindeer.x,
        getFloorY(this.rescue.reindeer.x),
        10,
        55,
        150,
      );
    }

    // Reindeer pulls forward against elastic rope resistance
    const scale = this.bounds.scale;
    const width = this.bounds.viewportWidth;
    const availableRoom =
      dir === 1 ? width - this.santa.x - 40 * scale : this.santa.x - 40 * scale;
    const pullOffset = Math.max(
      84 * scale,
      Math.min(
        (152 + Math.min(34, this.rescue.tugCount * 14)) * scale,
        availableRoom,
      ),
    );
    const anchorTargetX = this.santa.x + dir * pullOffset;
    const speedScale = Math.max(0.75, scale);
    this.stepCharacterAlongSnow(
      this.rescue.reindeer,
      anchorTargetX,
      165 * speedScale,
      dt,
      getFloorY,
      13,
    );
    this.rescue.reindeer.facing = dir;
    this.rescue.reindeer.leanAngle = dir * 0.2;

    this.stepCharacterAlongSnow(
      this.rescue.elves[0],
      this.rescue.reindeer.x - dir * 52 * scale,
      150 * speedScale,
      dt,
      getFloorY,
      14,
    );
    this.stepCharacterAlongSnow(
      this.rescue.elves[1],
      this.rescue.reindeer.x - dir * 82 * scale,
      150 * speedScale,
      dt,
      getFloorY,
      14,
    );
    this.rescue.elves[0].facing = dir;
    this.rescue.elves[1].facing = dir;
    this.rescue.elves[0].leanAngle = dir * 0.24;
    this.rescue.elves[1].leanAngle = dir * 0.24;

    // Tension builds in the Verlet rope
    const harness = this.getReindeerHarnessPoint();
    const boots = this.getSantaBootPoint();
    const currentSpan = Math.hypot(boots.x - harness.x, boots.y - harness.y);
    const naturalLength = rope.segmentLength * (rope.nodes.length - 1);
    this.rescue.pullTension = Math.max(
      0,
      Math.min(1.5, (currentSpan - naturalLength * 0.85) / (28 * scale)),
    );

    rope.pinNode(0, harness.x, harness.y);
    rope.pinNode(rope.nodes.length - 1, boots.x, boots.y);
    rope.step(dt, GRAVITY * 0.65, 0.95, getFloorY, 12);

    // On heave 2, static friction gives way — POP Santa out of the snowbank!
    if (this.rescue.tugCount >= 2 && this.rescue.tugImpulseTimer < 0.55) {
      const snowY = getFloorY(this.santa.x);
      this.santa.y = snowY - 22 * scale;
      this.santa.vx = dir * 185 * speedScale;
      this.santa.vy = -310 * speedScale;
      this.santa.angle = dir === 1 ? -Math.PI * 0.55 : Math.PI * 0.55;
      this.santa.angularVelocity = dir * 3.8;
      this.santa.buriedDepth = 0;
      this.spawnSnowBurst(this.santa.x, snowY, 54, 110 * scale, 360 * scale);
      this.snowbank.crater(this.santa.x, 42 * scale, 8 * scale);
      this.transitionTo("rescue_dragging");
    }
  }

  private stepRescueDragging(
    dt: number,
    getFloorY: (x: number) => number,
  ): void {
    const dir = this.dragExitDirection;
    const width = this.bounds.viewportWidth;
    const scale = this.bounds.scale;
    const speedScale = Math.max(0.75, scale);
    const exitTargetX = dir === 1 ? width + 240 * scale : -240 * scale;

    this.stepCharacterAlongSnow(
      this.rescue.reindeer,
      exitTargetX,
      275 * speedScale,
      dt,
      getFloorY,
      14,
    );
    this.rescue.reindeer.facing = dir;
    this.rescue.reindeer.leanAngle = dir * 0.16;

    this.stepCharacterAlongSnow(
      this.rescue.elves[0],
      this.rescue.reindeer.x - dir * 56 * scale,
      280 * speedScale,
      dt,
      getFloorY,
      16,
    );
    this.stepCharacterAlongSnow(
      this.rescue.elves[1],
      this.rescue.reindeer.x - dir * 88 * scale,
      280 * speedScale,
      dt,
      getFloorY,
      16,
    );
    this.rescue.elves[0].facing = dir;
    this.rescue.elves[1].facing = dir;

    // Pull Santa with genuine spring-rope tension along the snowbank heightfield!
    const harness = this.getReindeerHarnessPoint();
    const desiredTether = Math.min(
      132 * scale,
      Math.max(78 * scale, width * 0.24),
    );
    const dx = harness.x - this.santa.x;
    const dy = harness.y - this.santa.y;
    const distance = Math.hypot(dx, dy) || 1;
    if (distance > desiredTether) {
      const stretch = distance - desiredTether;
      this.santa.vx += (dx / distance) * stretch * 44 * dt;
      this.santa.vy += (dy / distance) * stretch * 22 * dt;
    }

    this.santa.vy += GRAVITY * dt;
    this.santa.vx *= 1 - 1.8 * dt;
    this.santa.x += this.santa.vx * dt;
    this.santa.y += this.santa.vy * dt;

    const snowY = getFloorY(this.santa.x);
    if (this.santa.y > snowY - 12 * scale) {
      this.santa.y = snowY - 12 * scale;
      this.santa.vy = Math.min(0, this.santa.vy * -0.15);
      // Carve light drag furrow & spray snow trail!
      this.snowbank.furrow(this.santa.x, 34 * scale, 0.35 * scale);
      this.footprintTimer -= dt;
      if (this.footprintTimer <= 0) {
        this.footprintTimer = 0.07;
        this.spawnSnowBurst(
          this.santa.x - dir * 16 * scale,
          snowY,
          4,
          40 * scale,
          125 * scale,
        );
      }
    }

    // Santa settles horizontally (dragged by his boots!)
    const targetDragAngle = dir === 1 ? -Math.PI * 0.48 : Math.PI * 0.48;
    const angleDiff = targetDragAngle - this.santa.angle;
    this.santa.angularVelocity += angleDiff * 24 * dt;
    this.santa.angularVelocity *= 1 - 5.5 * dt;
    this.santa.angle += this.santa.angularVelocity * dt;

    // Update Verlet harness rope between reindeer & Santa's boots
    const rope = this.rescue.harnessRope;
    if (rope) {
      const bootPoint = this.getSantaBootPoint();
      rope.pinNode(0, harness.x, harness.y);
      rope.pinNode(rope.nodes.length - 1, bootPoint.x, bootPoint.y);
      rope.step(dt, GRAVITY * 0.7, 0.94, getFloorY, 10);
    }

    // Done once Santa has cleared the screen!
    const cleared =
      dir === 1
        ? this.santa.x > width + 110 * scale
        : this.santa.x < -110 * scale;
    if (cleared) {
      this.rescue.active = false;
      this.rescue.harnessRope = null;
      this.transitionTo("done");
    }
  }

  public getReindeerHarnessPoint(): { x: number; y: number } {
    const deer = this.rescue.reindeer;
    const scale = this.bounds.scale;
    return {
      x: deer.x - deer.facing * 20 * scale,
      y: deer.y - 26 * scale,
    };
  }

  public getSantaBootPoint(): { x: number; y: number } {
    const scale = this.bounds.scale;
    if (this.phase === "rescue_dragging") {
      const dir = this.dragExitDirection;
      return {
        x: this.santa.x + dir * 24 * scale,
        y: this.santa.y - 6 * scale,
      };
    }
    const tilt = this.santa.stuckTilt;
    return {
      x: this.santa.x + Math.sin(tilt) * 44 * scale,
      y: this.santa.y - 48 * scale + Math.abs(tilt) * 8 * scale,
    };
  }
}
