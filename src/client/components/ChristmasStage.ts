import { assetUrl } from "@openfront/shared/AssetUrls";
import { html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { translateText } from "../Utils";
import {
  ChristmasSimulation,
  type GiftPackage,
  type LegOscillator,
  type LootRarity,
  type LootReward,
  type RescueCharacter,
  type StageBounds,
  type VerletRope,
} from "./ChristmasPhysics";
import "./CapIcon";
import "./PlutoniumIcon";

interface RevealedLootEntry {
  reward: LootReward;
  x: number;
  y: number;
}

const RARITY_BADGE_CLASSES: Record<LootRarity, string> = {
  common: "bg-slate-600/80 text-slate-100 border-slate-400/50",
  rare: "bg-sky-600/85 text-sky-50 border-sky-300/60",
  epic: "bg-purple-600/85 text-purple-50 border-purple-300/70",
  legendary: "bg-amber-500/90 text-amber-950 border-amber-200/80",
};

const drawVerletRope = (
  ctx: CanvasRenderingContext2D,
  rope: VerletRope,
  alpha: number,
  color = "#d6b078",
  accent = "#9a713d",
  scale = 1,
): void => {
  if (rope.nodes.length < 2 || alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  ctx.beginPath();
  ctx.moveTo(rope.nodes[0].x, rope.nodes[0].y);
  for (let index = 1; index < rope.nodes.length; index++) {
    ctx.lineTo(rope.nodes[index].x, rope.nodes[index].y);
  }
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4.6 * scale;
  ctx.stroke();

  ctx.strokeStyle = color;
  ctx.lineWidth = 2.6 * scale;
  ctx.setLineDash([5 * scale, 3 * scale]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
};

// Deterministic pseudo-random helper so overhanging eaves & icicles stay rock-steady across frames
const hashUnit = (seed: number): number => {
  const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return value - Math.floor(value);
};

// Unified foreground snowbank + overhanging scalloped snow eaves + hanging translucent icicles.
// Drawn as ONE continuous snow shape so there is zero band/seam between the snowdrift and chalet wood.
const drawForegroundSnowAndIcicles = (
  ctx: CanvasRenderingContext2D,
  sim: ChristmasSimulation,
): void => {
  const { snowbank, bounds } = sim;
  const heights = snowbank.heights;
  if (heights.length < 2) return;

  const width = bounds.viewportWidth;
  const edgeY = bounds.footerTop;
  const scale = bounds.scale;

  ctx.save();

  // 1. Translucent crystal icicles hanging beneath the scalloped snow eaves onto the chalet wood
  const icicleSpacing = Math.max(16, 22 * scale);
  for (let x = 10 * scale; x < width; x += icicleSpacing) {
    const seed = Math.floor(x / icicleSpacing);
    if (hashUnit(seed * 1.7) < 0.24) continue;

    const jitterX = x + (hashUnit(seed * 3.1) - 0.5) * 11 * scale;
    const icicleLength =
      (9 +
        Math.pow(hashUnit(seed * 5.3), 1.45) * 23 +
        (seed % 5 === 0 ? 7 : 0)) *
      scale;
    const halfWidth = (1.7 + hashUnit(seed * 7.9) * 2.1) * scale;
    const tipDrift = (hashUnit(seed * 11.3) - 0.5) * 2.2 * scale;
    const startY = edgeY + (1 + hashUnit(seed * 13.7) * 3.5) * scale;

    ctx.fillStyle = "rgba(12, 6, 2, 0.28)";
    ctx.beginPath();
    ctx.moveTo(jitterX - halfWidth + 1.2, startY);
    ctx.lineTo(jitterX + halfWidth + 1.2, startY);
    ctx.quadraticCurveTo(
      jitterX + halfWidth * 0.45 + 1.2,
      startY + icicleLength * 0.55,
      jitterX + tipDrift + 1.2,
      startY + icicleLength + 1,
    );
    ctx.closePath();
    ctx.fill();

    const iceGrad = ctx.createLinearGradient(
      jitterX,
      startY,
      jitterX,
      startY + icicleLength,
    );
    iceGrad.addColorStop(0, "rgba(182, 212, 240, 0.68)");
    iceGrad.addColorStop(0.55, "rgba(136, 178, 218, 0.48)");
    iceGrad.addColorStop(1, "rgba(104, 152, 198, 0.16)");
    ctx.fillStyle = iceGrad;
    ctx.beginPath();
    ctx.moveTo(jitterX - halfWidth, startY);
    ctx.lineTo(jitterX + halfWidth, startY);
    ctx.quadraticCurveTo(
      jitterX + halfWidth * 0.35,
      startY + icicleLength * 0.52,
      jitterX + tipDrift,
      startY + icicleLength,
    );
    ctx.quadraticCurveTo(
      jitterX - halfWidth * 0.35,
      startY + icicleLength * 0.52,
      jitterX - halfWidth,
      startY,
    );
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "rgba(220, 238, 255, 0.48)";
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(jitterX - halfWidth * 0.42, startY + 1.5);
    ctx.lineTo(jitterX + tipDrift * 0.65 - 0.3, startY + icicleLength * 0.72);
    ctx.stroke();
  }

  // 2. Single continuous snowbank + scalloped overhang path (top = heightfield, bottom = soft eaves)
  const lobes: { startX: number; midX: number; endX: number; droop: number }[] =
    [];
  let cursorX = -4;
  let lobeIndex = 0;
  while (cursorX < width + 24) {
    const lobeWidth = (26 + hashUnit(lobeIndex * 4.3 + 2) * 30) * scale;
    const droop = (3.5 + hashUnit(lobeIndex * 8.9 + 5) * 7.5) * scale;
    const endX = cursorX + lobeWidth;
    lobes.push({
      startX: cursorX,
      midX: (cursorX + endX) * 0.5,
      endX,
      droop,
    });
    cursorX = endX;
    lobeIndex += 1;
  }

  ctx.save();
  ctx.shadowColor = "rgba(18, 9, 4, 0.52)";
  ctx.shadowBlur = 5 * scale;
  ctx.shadowOffsetY = 2.5 * scale;

  ctx.beginPath();
  ctx.moveTo(-4, edgeY - heights[0]);
  for (let index = 0; index < heights.length - 1; index++) {
    const x0 = index * snowbank.binWidth;
    const y0 = edgeY - heights[index];
    const x1 = (index + 1) * snowbank.binWidth;
    const y1 = edgeY - heights[index + 1];
    ctx.quadraticCurveTo(x0, y0, (x0 + x1) * 0.5, (y0 + y1) * 0.5);
  }
  const lastX = Math.max(width + 24, (heights.length - 1) * snowbank.binWidth);
  ctx.lineTo(lastX, edgeY - heights[heights.length - 1]);
  ctx.lineTo(lobes[lobes.length - 1].endX, edgeY + 1.5 * scale);

  // Trace scalloped underside right-to-left so it forms one continuous snow blanket
  for (let index = lobes.length - 1; index >= 0; index--) {
    const lobe = lobes[index];
    ctx.quadraticCurveTo(
      lobe.midX,
      edgeY + lobe.droop,
      lobe.startX,
      edgeY + 1.5 * scale,
    );
  }
  ctx.closePath();

  // Soft moonlit winter-night snow palette so the bottom frame recedes behind the center UI
  const snowGrad = ctx.createLinearGradient(
    0,
    edgeY - 36 * scale,
    0,
    edgeY + 12 * scale,
  );
  snowGrad.addColorStop(0, "#c8dcf2");
  snowGrad.addColorStop(0.6, "#a6c2df");
  snowGrad.addColorStop(1, "#85a6c9");
  ctx.fillStyle = snowGrad;
  ctx.fill();
  ctx.restore();

  // Gentle moonlit frost edge along the top snow crest
  ctx.beginPath();
  ctx.moveTo(0, edgeY - heights[0]);
  for (let index = 0; index < heights.length - 1; index++) {
    const x0 = index * snowbank.binWidth;
    const y0 = edgeY - heights[index];
    const x1 = (index + 1) * snowbank.binWidth;
    const y1 = edgeY - heights[index + 1];
    ctx.quadraticCurveTo(x0, y0, (x0 + x1) * 0.5, (y0 + y1) * 0.5);
  }
  ctx.strokeStyle = "rgba(224, 240, 255, 0.55)";
  ctx.lineWidth = 1.6;
  ctx.stroke();

  ctx.restore();
};

const drawLurkingSanta = (
  ctx: CanvasRenderingContext2D,
  sim: ChristmasSimulation,
): void => {
  const { santa, bounds } = sim;
  const side = bounds.containerSide;
  const scale = bounds.scale;
  const offset = santa.peekOffset;
  if (offset <= -24 * scale) return;

  const normalizedOffset = offset / Math.max(0.5, scale);

  ctx.save();
  ctx.translate(santa.x + side * offset, santa.y);
  ctx.scale(side * scale, scale);
  // Slight cheeky lean outward as he peeks
  ctx.rotate(Math.max(-0.08, Math.min(0.22, normalizedOffset * 0.004)));

  // Peeking red shoulder/coat
  ctx.fillStyle = "#c41e2e";
  ctx.beginPath();
  ctx.ellipse(-18, 22, 22, 26, 0, 0, Math.PI * 2);
  ctx.fill();

  // White coat fur collar
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.ellipse(-8, 8, 16, 7, 0.15, 0, Math.PI * 2);
  ctx.fill();

  // Head
  ctx.fillStyle = "#ffd3b6";
  ctx.beginPath();
  ctx.arc(0, -4, 15.5, 0, Math.PI * 2);
  ctx.fill();

  // Rosy nose & cheek
  ctx.fillStyle = "#f48a8a";
  ctx.beginPath();
  ctx.arc(10.5, -2, 3.3, 0, Math.PI * 2);
  ctx.fill();

  // Bushy white beard + mustache
  ctx.fillStyle = "#f8fbff";
  ctx.beginPath();
  ctx.moveTo(-10, -2);
  ctx.quadraticCurveTo(2, 24, 15, 4);
  ctx.quadraticCurveTo(10, -2, 0, 0);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.ellipse(5, 2, 7.5, 3.6, -0.1, 0, Math.PI * 2);
  ctx.fill();

  // Mischievous glancing eyes (lurking meme energy!)
  const lookShift = santa.eyeLookX * side;
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.ellipse(4, -7.5, 3.4, 3.6, 0, 0, Math.PI * 2);
  ctx.ellipse(11, -7.5, 3.0, 3.4, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#162033";
  ctx.beginPath();
  ctx.arc(4.8 + lookShift * 0.5, -7.4, 1.7, 0, Math.PI * 2);
  ctx.arc(11.4 + lookShift * 0.5, -7.4, 1.6, 0, Math.PI * 2);
  ctx.fill();

  // Expressive white eyebrows
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2.6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(0.5, -12.4);
  ctx.lineTo(7, -11.4);
  ctx.moveTo(8.5, -11.4);
  ctx.lineTo(14, -12.6);
  ctx.stroke();

  // Santa hat + spring-bobbing pom-pom
  ctx.fillStyle = "#c41e2e";
  ctx.beginPath();
  ctx.moveTo(-14, -13);
  ctx.quadraticCurveTo(-4, -36, 16, -24 + santa.hatBob);
  ctx.quadraticCurveTo(8, -14, 14, -13);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.roundRect(-16, -17, 32, 6.5, 3.2);
  ctx.fill();

  ctx.beginPath();
  ctx.arc(17, -23 + santa.hatBob, 4.6, 0, Math.PI * 2);
  ctx.fill();

  // Red mittens gripping the container edge
  ctx.fillStyle = "#b51929";
  ctx.beginPath();
  ctx.ellipse(
    -18 + Math.min(8, normalizedOffset * 0.2),
    -2,
    5.5,
    6.5,
    -0.2,
    0,
    Math.PI * 2,
  );
  ctx.ellipse(
    -16 + Math.min(8, normalizedOffset * 0.2),
    18,
    5.5,
    6.5,
    0.2,
    0,
    Math.PI * 2,
  );
  ctx.fill();

  ctx.restore();
};

const drawHeavySack = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  scale = 1,
): void => {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.rotate(angle);

  // Bulging heavy gift sack body
  ctx.fillStyle = "#7c1320";
  ctx.beginPath();
  ctx.ellipse(2, 6, 25, 29, 0.08, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#a81c2c";
  ctx.beginPath();
  ctx.ellipse(0, 5, 23, 27, 0.05, 0, Math.PI * 2);
  ctx.fill();

  // Subtle fabric highlight & lumps from toys inside
  ctx.fillStyle = "rgba(255, 210, 215, 0.14)";
  ctx.beginPath();
  ctx.ellipse(-8, -2, 8, 12, -0.3, 0, Math.PI * 2);
  ctx.fill();

  // Ruffled sack neck + gold tie cord
  ctx.fillStyle = "#8f1523";
  ctx.beginPath();
  ctx.moveTo(-10, -18);
  ctx.lineTo(-14, -29);
  ctx.lineTo(12, -29);
  ctx.lineTo(9, -18);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = "#f5c542";
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(-11, -19);
  ctx.lineTo(10, -19);
  ctx.stroke();

  // Tiny colorful gift corner poking out top!
  ctx.fillStyle = "#197c48";
  ctx.fillRect(-7, -33, 9, 7);
  ctx.fillStyle = "#f5c542";
  ctx.fillRect(-3.5, -33, 2, 7);

  ctx.restore();
};

const drawArticulatedLeg = (
  ctx: CanvasRenderingContext2D,
  hipX: number,
  hipY: number,
  leg: LegOscillator,
  mirrorFoot: number,
): void => {
  ctx.save();
  ctx.translate(hipX, hipY);
  ctx.rotate(leg.hipAngle);

  // Upper leg (pointing UP when Santa is upside down!)
  ctx.strokeStyle = "#c41e2e";
  ctx.lineWidth = 11;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, -21);
  ctx.stroke();

  // Knee joint
  ctx.translate(0, -21);
  ctx.rotate(leg.kneeAngle);

  // Lower shin
  ctx.strokeStyle = "#d42435";
  ctx.lineWidth = 9.5;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, -18);
  ctx.stroke();

  // White fur cuff
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.roundRect(-6.5, -21, 13, 6, 3);
  ctx.fill();

  // Black Santa boot with gold buckle
  ctx.fillStyle = "#151b26";
  ctx.beginPath();
  ctx.roundRect(-5.5, -33, 11, 13, 3);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(mirrorFoot * 4.5, -30.5, 7.5, 4.6, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#f5c542";
  ctx.fillRect(-3, -26, 6, 3);

  ctx.restore();
};

const drawFullSanta = (
  ctx: CanvasRenderingContext2D,
  sim: ChristmasSimulation,
): void => {
  const { santa, bounds, phase } = sim;
  const scale = bounds.scale;

  if (phase === "climbing" && santa.sackVisible) {
    // Strap connecting Santa to the heavy sack
    ctx.save();
    ctx.strokeStyle = "#5c3917";
    ctx.lineWidth = 3 * scale;
    ctx.beginPath();
    ctx.moveTo(santa.x, santa.y - 4 * scale);
    ctx.lineTo(santa.sackX, santa.sackY - 18 * scale);
    ctx.stroke();
    ctx.restore();
    drawHeavySack(ctx, santa.sackX, santa.sackY, santa.sackAngle, scale);
  } else if (phase === "falling" && santa.sackVisible && !santa.sackBurst) {
    drawHeavySack(ctx, santa.sackX, santa.sackY, santa.sackAngle, scale);
  }

  // Stuck upside-down in the snowbank!
  if (
    phase === "stuck_flailing" ||
    phase === "rescue_approach" ||
    phase === "rescue_hitching" ||
    phase === "rescue_pulling"
  ) {
    ctx.save();
    ctx.translate(santa.x, santa.y);
    ctx.scale(scale, scale);
    ctx.rotate(santa.stuckTilt);

    // Flailing articulated legs sticking straight UP out of the snow!
    drawArticulatedLeg(ctx, -9, -12, santa.leftLeg, -1);
    drawArticulatedLeg(ctx, 9, -12, santa.rightLeg, 1);

    // Upside-down red coat hips + white fur trim + gold belt peeking out of the crater
    ctx.fillStyle = "#c41e2e";
    ctx.beginPath();
    ctx.ellipse(0, -5, 22, 16, 0, Math.PI, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.roundRect(-22, -11, 44, 6.5, 3.2);
    ctx.fill();

    ctx.fillStyle = "#161b26";
    ctx.fillRect(-19, -2, 38, 6);
    ctx.strokeStyle = "#f5c542";
    ctx.lineWidth = 2;
    ctx.strokeRect(-5, -2.5, 10, 7);

    ctx.restore();

    // Seamless foreground snow mound overlapping Santa's buried torso (matched to moonlit snow palette)
    const rimY = sim.snowbank.surfaceY(santa.x, bounds.footerTop);
    const baseBottom = bounds.footerTop + 2 * scale;
    ctx.save();
    const lipGradient = ctx.createLinearGradient(
      0,
      rimY - 12 * scale,
      0,
      baseBottom,
    );
    lipGradient.addColorStop(0, "#c8dcf2");
    lipGradient.addColorStop(0.65, "#a6c2df");
    lipGradient.addColorStop(1, "#85a6c9");
    ctx.fillStyle = lipGradient;
    ctx.beginPath();
    ctx.moveTo(santa.x - 42 * scale, baseBottom);
    ctx.quadraticCurveTo(
      santa.x - 28 * scale,
      rimY - 8 * scale,
      santa.x - 13 * scale,
      rimY - 5 * scale,
    );
    ctx.quadraticCurveTo(
      santa.x,
      rimY + 4 * scale,
      santa.x + 13 * scale,
      rimY - 6 * scale,
    );
    ctx.quadraticCurveTo(
      santa.x + 28 * scale,
      rimY - 8 * scale,
      santa.x + 42 * scale,
      baseBottom,
    );
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(santa.x - 34 * scale, rimY + 1 * scale);
    ctx.quadraticCurveTo(
      santa.x - 15 * scale,
      rimY - 8 * scale,
      santa.x,
      rimY + 2 * scale,
    );
    ctx.quadraticCurveTo(
      santa.x + 15 * scale,
      rimY - 8 * scale,
      santa.x + 34 * scale,
      rimY + 1 * scale,
    );
    ctx.strokeStyle = "rgba(224, 240, 255, 0.55)";
    ctx.lineWidth = 1.6 * scale;
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Climbing, Falling, or Being Dragged out!
  ctx.save();
  ctx.translate(santa.x, santa.y);
  ctx.scale(scale, scale);
  ctx.rotate(santa.angle);

  const kickWave = Math.sin(sim.elapsedTime * 12) * 0.25;

  // Legs
  ctx.save();
  ctx.strokeStyle = "#c41e2e";
  ctx.lineWidth = 9.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-7, 16);
  ctx.lineTo(-10 + kickWave * 12, 36);
  ctx.moveTo(7, 16);
  ctx.lineTo(10 - kickWave * 12, 36);
  ctx.stroke();

  // Boots
  ctx.fillStyle = "#151b26";
  ctx.beginPath();
  ctx.ellipse(-11 + kickWave * 12, 38, 7, 4.5, 0, 0, Math.PI * 2);
  ctx.ellipse(11 - kickWave * 12, 38, 7, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Jolly round red torso
  ctx.fillStyle = "#c41e2e";
  ctx.beginPath();
  ctx.ellipse(0, 2, 20, 21, 0, 0, Math.PI * 2);
  ctx.fill();

  // White coat fur trim & black belt with gold buckle
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(-4, -14, 8, 32);
  ctx.beginPath();
  ctx.roundRect(-20, 14, 40, 6.5, 3);
  ctx.fill();

  ctx.fillStyle = "#151b26";
  ctx.fillRect(-19, 4, 38, 6);
  ctx.strokeStyle = "#f5c542";
  ctx.lineWidth = 2.2;
  ctx.strokeRect(-5, 3.5, 10, 7);

  // Arms (gripping rope when climbing, flailing wide when falling/dragged!)
  ctx.strokeStyle = "#c41e2e";
  ctx.lineWidth = 8.5;
  ctx.lineCap = "round";
  if (phase === "climbing") {
    const reachSide = -bounds.containerSide;
    ctx.beginPath();
    ctx.moveTo(reachSide * 8, -8);
    ctx.lineTo(reachSide * 15, -24);
    ctx.moveTo(reachSide * 5, 0);
    ctx.lineTo(reachSide * 15, -14);
    ctx.stroke();
    ctx.fillStyle = "#1a2232";
    ctx.beginPath();
    ctx.arc(reachSide * 15, -24, 4.5, 0, Math.PI * 2);
    ctx.arc(reachSide * 15, -14, 4.5, 0, Math.PI * 2);
    ctx.fill();
  } else {
    const armWave = Math.sin(sim.elapsedTime * 18) * 10;
    ctx.beginPath();
    ctx.moveTo(-16, -6);
    ctx.lineTo(-30, -18 + armWave);
    ctx.moveTo(16, -6);
    ctx.lineTo(30, -18 - armWave);
    ctx.stroke();
    ctx.fillStyle = "#1a2232";
    ctx.beginPath();
    ctx.arc(-31, -18 + armWave, 4.5, 0, Math.PI * 2);
    ctx.arc(31, -18 - armWave, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Head
  ctx.fillStyle = "#ffd3b6";
  ctx.beginPath();
  ctx.arc(0, -23, 13, 0, Math.PI * 2);
  ctx.fill();

  // Fluffy beard
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(-12, -21);
  ctx.quadraticCurveTo(0, -4, 12, -21);
  ctx.quadraticCurveTo(0, -16, -12, -21);
  ctx.fill();

  // Surprised eyes & rosy nose
  ctx.fillStyle = "#151b26";
  const eyeRadius = phase === "falling" ? 2.4 : 1.7;
  ctx.beginPath();
  ctx.arc(-4.5, -26, eyeRadius, 0, Math.PI * 2);
  ctx.arc(4.5, -26, eyeRadius, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#f48a8a";
  ctx.beginPath();
  ctx.arc(0, -23, 2.6, 0, Math.PI * 2);
  ctx.fill();

  // Hat
  ctx.fillStyle = "#c41e2e";
  ctx.beginPath();
  ctx.moveTo(-12, -31);
  ctx.quadraticCurveTo(0, -52, 16, -40 + santa.hatBob);
  ctx.lineTo(12, -31);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.roundRect(-14, -34, 28, 5.5, 2.8);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(17, -40 + santa.hatBob, 4.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
};

const drawReindeer = (
  ctx: CanvasRenderingContext2D,
  deer: RescueCharacter,
  scale = 1,
): void => {
  ctx.save();
  ctx.translate(deer.x, deer.y);
  ctx.scale(deer.facing * scale, scale);
  ctx.rotate(deer.leanAngle * deer.facing);

  const swingA = Math.sin(deer.stridePhase) * 0.48;
  const swingB = Math.sin(deer.stridePhase + Math.PI) * 0.48;

  const drawDeerLeg = (
    hipX: number,
    hipY: number,
    angle: number,
    shade: string,
  ) => {
    ctx.save();
    ctx.translate(hipX, hipY);
    ctx.rotate(angle);
    ctx.strokeStyle = shade;
    ctx.lineWidth = 4.6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 22);
    ctx.stroke();
    ctx.fillStyle = "#261a12";
    ctx.beginPath();
    ctx.roundRect(-2.8, 20, 6.2, 4.5, 1.5);
    ctx.fill();
    ctx.restore();
  };

  // Back legs (darker)
  drawDeerLeg(-14, -22, swingB, "#6f4425");
  drawDeerLeg(13, -22, swingA, "#6f4425");

  // Little white-tipped tail
  ctx.fillStyle = "#f4e6d2";
  ctx.beginPath();
  ctx.ellipse(-25, -31, 5.5, 3.2, -0.5, 0, Math.PI * 2);
  ctx.fill();

  // Body
  ctx.fillStyle = "#8f5932";
  ctx.beginPath();
  ctx.ellipse(0, -28, 24, 12.5, 0, 0, Math.PI * 2);
  ctx.fill();

  // Lighter belly
  ctx.fillStyle = "#c99a6b";
  ctx.beginPath();
  ctx.ellipse(1, -22, 16, 5.5, 0, 0, Math.PI);
  ctx.fill();

  // Red leather harness saddle + gold jingle bells!
  ctx.fillStyle = "#c41e2e";
  ctx.beginPath();
  ctx.roundRect(-10, -40.5, 16, 22, 4);
  ctx.fill();
  ctx.strokeStyle = "#f5c542";
  ctx.lineWidth = 2;
  ctx.strokeRect(-9, -39.5, 14, 20);
  ctx.fillStyle = "#ffd966";
  ctx.beginPath();
  ctx.arc(-6, -24, 2.3, 0, Math.PI * 2);
  ctx.arc(2, -24, 2.3, 0, Math.PI * 2);
  ctx.fill();

  // Front legs
  drawDeerLeg(-10, -22, swingA, "#8f5932");
  drawDeerLeg(16, -22, swingB, "#8f5932");

  // Neck & head
  ctx.fillStyle = "#8f5932";
  ctx.beginPath();
  ctx.moveTo(14, -33);
  ctx.lineTo(24, -50);
  ctx.lineTo(32, -46);
  ctx.lineTo(24, -26);
  ctx.closePath();
  ctx.fill();

  // Head oval
  ctx.beginPath();
  ctx.ellipse(30, -49, 11, 7.2, 0.12, 0, Math.PI * 2);
  ctx.fill();

  // Ear
  ctx.beginPath();
  ctx.ellipse(22, -55, 5.5, 2.8, -0.55, 0, Math.PI * 2);
  ctx.fill();

  // Branching antlers
  ctx.strokeStyle = "#52321b";
  ctx.lineWidth = 2.6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(25, -55);
  ctx.lineTo(22, -70);
  ctx.moveTo(23, -63);
  ctx.lineTo(16, -67);
  ctx.moveTo(23, -66);
  ctx.lineTo(28, -71);
  ctx.moveTo(29, -55);
  ctx.lineTo(31, -69);
  ctx.moveTo(30, -63);
  ctx.lineTo(36, -66);
  ctx.stroke();

  // Eye
  ctx.fillStyle = "#161d29";
  ctx.beginPath();
  ctx.arc(32, -50.5, 1.8, 0, Math.PI * 2);
  ctx.fill();

  // Glowing Rudolph red nose!
  const glow = ctx.createRadialGradient(41, -47, 1, 41, -47, 11);
  glow.addColorStop(0, "rgba(255, 70, 90, 0.95)");
  glow.addColorStop(0.45, "rgba(255, 30, 55, 0.45)");
  glow.addColorStop(1, "rgba(255, 30, 55, 0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(41, -47, 11, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#ff243c";
  ctx.beginPath();
  ctx.arc(40.5, -47.5, 3.6, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
};

const drawElf = (
  ctx: CanvasRenderingContext2D,
  elf: RescueCharacter,
  variant: 0 | 1,
  scale = 1,
): void => {
  ctx.save();
  ctx.translate(elf.x, elf.y);
  ctx.scale(elf.facing * scale, scale);
  ctx.rotate(elf.leanAngle * elf.facing);

  const tunicColor = variant === 0 ? "#1a884f" : "#c41e2e";
  const accentColor = variant === 0 ? "#c41e2e" : "#1a884f";
  const stride = Math.sin(elf.stridePhase) * 0.45;

  // Running legs + curly boots
  const drawElfLeg = (angle: number) => {
    ctx.save();
    ctx.translate(0, -14);
    ctx.rotate(angle);
    ctx.strokeStyle = "#f8fafc";
    ctx.lineWidth = 4.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 12);
    ctx.stroke();
    ctx.fillStyle = accentColor;
    ctx.beginPath();
    ctx.ellipse(2.5, 13, 5.2, 3, -0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };
  drawElfLeg(-stride);
  drawElfLeg(stride);

  // Tunic body
  ctx.fillStyle = tunicColor;
  ctx.beginPath();
  ctx.moveTo(-9, -12);
  ctx.lineTo(-6, -28);
  ctx.lineTo(6, -28);
  ctx.lineTo(9, -12);
  ctx.closePath();
  ctx.fill();

  // Gold belt
  ctx.fillStyle = "#1a2232";
  ctx.fillRect(-7.5, -19, 15, 3.5);
  ctx.fillStyle = "#f5c542";
  ctx.fillRect(-2.5, -19.5, 5, 4.5);

  // Arms reaching forward (holding reins / tugging rope)
  ctx.strokeStyle = tunicColor;
  ctx.lineWidth = 4.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(4, -24);
  ctx.lineTo(13, -21);
  ctx.stroke();

  // Head + pointy ear
  ctx.fillStyle = "#ffd6ba";
  ctx.beginPath();
  ctx.arc(0, -34, 7.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-7, -35);
  ctx.lineTo(-12.5, -37.5);
  ctx.lineTo(-6.5, -31.5);
  ctx.closePath();
  ctx.fill();

  // Eye & happy smile
  ctx.fillStyle = "#162033";
  ctx.beginPath();
  ctx.arc(3.5, -35, 1.35, 0, Math.PI * 2);
  ctx.fill();

  // Pointy elf hat with golden bell
  ctx.fillStyle = tunicColor;
  ctx.beginPath();
  ctx.moveTo(-8, -39);
  ctx.lineTo(-2, -55);
  ctx.lineTo(8, -39);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.roundRect(-9, -41.5, 18, 4, 2);
  ctx.fill();
  ctx.fillStyle = "#ffd966";
  ctx.beginPath();
  ctx.arc(-2, -56, 2.7, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
};

const drawGiftPackage = (
  ctx: CanvasRenderingContext2D,
  pkg: GiftPackage,
  elapsedTime: number,
  hovered: boolean,
): void => {
  if (pkg.opened) return;

  ctx.save();
  ctx.translate(pkg.x, pkg.y);
  ctx.rotate(pkg.angle);

  const half = pkg.size * 0.5;
  const pulse = pkg.settled
    ? 1 + Math.sin(elapsedTime * 3.6 + pkg.id * 1.4) * 0.04
    : 1;
  const scale = hovered ? pulse * 1.12 : pulse;
  ctx.scale(scale, scale);

  // Subtle golden gleam under settled packages so players notice they are clickable!
  if (pkg.settled) {
    const aura = ctx.createRadialGradient(0, 0, half * 0.3, 0, 0, half * 1.65);
    aura.addColorStop(
      0,
      hovered ? "rgba(255, 224, 112, 0.55)" : "rgba(255, 217, 102, 0.24)",
    );
    aura.addColorStop(1, "rgba(255, 217, 102, 0)");
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(0, 0, half * 1.65, 0, Math.PI * 2);
    ctx.fill();
  }

  // Drop shadow on snow
  ctx.fillStyle = "rgba(7, 20, 43, 0.28)";
  ctx.beginPath();
  ctx.ellipse(0, half + 2, half * 0.9, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();

  // Box base
  ctx.fillStyle = pkg.wrap.boxColor;
  ctx.beginPath();
  ctx.roundRect(-half, -half + 4, pkg.size, pkg.size - 4, 4);
  ctx.fill();

  // Candy stripes for striped wrap
  if (pkg.wrap.striped) {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(-half, -half + 4, pkg.size, pkg.size - 4, 4);
    ctx.clip();
    ctx.strokeStyle = "#d62135";
    ctx.lineWidth = 4.5;
    for (let offset = -pkg.size; offset <= pkg.size; offset += 10) {
      ctx.beginPath();
      ctx.moveTo(offset, -half);
      ctx.lineTo(offset + pkg.size, half);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Bottom shading
  ctx.fillStyle = pkg.wrap.boxShade;
  ctx.globalAlpha = 0.28;
  ctx.fillRect(-half, half - 7, pkg.size, 7);
  ctx.globalAlpha = 1;

  // Slightly wider lid
  const unit = pkg.size / 27;
  ctx.fillStyle = pkg.wrap.boxColor;
  ctx.beginPath();
  ctx.roundRect(
    -half - 1.5 * unit,
    -half,
    pkg.size + 3 * unit,
    7 * unit,
    2.5 * unit,
  );
  ctx.fill();

  // Vertical & horizontal ribbons
  ctx.fillStyle = pkg.wrap.ribbonColor;
  ctx.fillRect(-2.6 * unit, -half, 5.2 * unit, pkg.size);
  ctx.fillRect(-half, -1 * unit, pkg.size, 4.4 * unit);

  // Festive bow loops on top
  ctx.strokeStyle = pkg.wrap.ribbonColor;
  ctx.lineWidth = 2.4 * unit;
  ctx.beginPath();
  ctx.ellipse(
    -5 * unit,
    -half - 2.8 * unit,
    5 * unit,
    3.2 * unit,
    -0.35,
    0,
    Math.PI * 2,
  );
  ctx.ellipse(
    5 * unit,
    -half - 2.8 * unit,
    5 * unit,
    3.2 * unit,
    0.35,
    0,
    Math.PI * 2,
  );
  ctx.stroke();
  ctx.fillStyle = pkg.wrap.ribbonColor;
  ctx.beginPath();
  ctx.arc(0, -half - 1.6 * unit, 2.5 * unit, 0, Math.PI * 2);
  ctx.fill();

  // Crisp highlight edge
  ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(-half, -half + 4, pkg.size, pkg.size - 4, 4);
  ctx.stroke();

  ctx.restore();
};

const drawBurstParticles = (
  ctx: CanvasRenderingContext2D,
  sim: ChristmasSimulation,
): void => {
  ctx.save();
  for (const particle of sim.particles) {
    const fade = Math.max(0, 1 - particle.life / particle.maxLife);
    ctx.globalAlpha = fade;
    ctx.fillStyle = particle.color;
    if (particle.shape === "snow") {
      ctx.beginPath();
      ctx.arc(particle.x, particle.y, particle.size, 0, Math.PI * 2);
      ctx.fill();
    } else if (particle.shape === "confetti") {
      ctx.save();
      ctx.translate(particle.x, particle.y);
      ctx.rotate(particle.angle);
      ctx.fillRect(
        -particle.size * 0.6,
        -particle.size * 0.35,
        particle.size * 1.2,
        particle.size * 0.7,
      );
      ctx.restore();
    } else {
      ctx.save();
      ctx.translate(particle.x, particle.y);
      ctx.rotate(particle.angle);
      const r = particle.size;
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.lineTo(r * 0.35, -r * 0.35);
      ctx.lineTo(r, 0);
      ctx.lineTo(r * 0.35, r * 0.35);
      ctx.lineTo(0, r);
      ctx.lineTo(-r * 0.35, r * 0.35);
      ctx.lineTo(-r, 0);
      ctx.lineTo(-r * 0.35, -r * 0.35);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }
  ctx.restore();
};

@customElement("christmas-stage")
export class ChristmasStage extends LitElement {
  @state() private interactivePackages: {
    id: number;
    x: number;
    y: number;
    size: number;
    angle: number;
    opened: boolean;
  }[] = [];
  @state() private hoveredPackageId: number | null = null;
  @state() private activeReveal: RevealedLootEntry | null = null;
  @state() private collectedRewards: LootReward[] = [];

  private backCanvas: HTMLCanvasElement | null = null;
  private frontCanvas: HTMLCanvasElement | null = null;
  private simulation: ChristmasSimulation | null = null;
  private rafId: number | null = null;
  private resumeSyncRafId: number | null = null;
  private lastFrameTime = 0;
  private pausedByVisibility = false;
  private revealHideTimer: number | undefined;
  private resizeObserver: ResizeObserver | null = null;
  private observedTargets = new Set<Element>();
  private fallbackObserver: IntersectionObserver | null = null;
  private bodyObserver: MutationObserver | null = null;
  private packageDomSyncCounter = 0;
  private lastCanvasWidth = 0;
  private lastCanvasHeight = 0;
  private lastCanvasDpr = 0;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("resize", this.handleResize);
    window.visualViewport?.addEventListener("resize", this.handleResize);
    window.addEventListener("showPage", this.handleShowPage);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    this.addEventListener(
      "contentvisibilityautostatechange",
      this.handleContentVisibilityChange as EventListener,
    );

    this.bodyObserver = new MutationObserver(() => this.syncEnvironmentState());
    this.bodyObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ["class"],
    });
    this.bodyObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }

  firstUpdated() {
    this.backCanvas = this.querySelector<HTMLCanvasElement>(".xmas-stage-back");
    this.frontCanvas =
      this.querySelector<HTMLCanvasElement>(".xmas-stage-front");

    const initialBounds = this.measureBounds() ?? this.createFallbackBounds();
    this.simulation = new ChristmasSimulation(initialBounds);
    this.resizeCanvases(
      initialBounds.viewportWidth,
      initialBounds.viewportHeight,
    );

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.ensureObservedTargets();
    }

    // Modern Web Guidance fallback for browsers without content-visibility events
    if (!("contentVisibility" in document.documentElement.style)) {
      this.fallbackObserver = new IntersectionObserver((entries) => {
        const visible = entries.some((entry) => entry.isIntersecting);
        this.pausedByVisibility = !visible;
        this.syncEnvironmentState();
      });
      if (this.frontCanvas) this.fallbackObserver.observe(this.frontCanvas);
    }

    this.syncEnvironmentState();
  }

  disconnectedCallback() {
    this.stopLoop();
    if (this.resumeSyncRafId !== null) {
      window.cancelAnimationFrame(this.resumeSyncRafId);
      this.resumeSyncRafId = null;
    }
    window.clearTimeout(this.revealHideTimer);
    window.removeEventListener("resize", this.handleResize);
    window.visualViewport?.removeEventListener("resize", this.handleResize);
    window.removeEventListener("showPage", this.handleShowPage);
    document.removeEventListener(
      "visibilitychange",
      this.handleVisibilityChange,
    );
    this.removeEventListener(
      "contentvisibilityautostatechange",
      this.handleContentVisibilityChange as EventListener,
    );
    this.resizeObserver?.disconnect();
    this.observedTargets.clear();
    this.fallbackObserver?.disconnect();
    this.bodyObserver?.disconnect();
    super.disconnectedCallback();
  }

  private ensureObservedTargets(): void {
    if (!this.resizeObserver) return;
    const candidates = [
      this.parentElement,
      document.querySelector("page-footer footer"),
      document.getElementById("page-play"),
      document.querySelector("#page-play game-mode-selector"),
    ];
    for (const target of candidates) {
      if (target && !this.observedTargets.has(target)) {
        this.resizeObserver.observe(target);
        this.observedTargets.add(target);
      }
    }
  }

  private isReducedMotion(): boolean {
    return (
      document.documentElement.classList.contains("reduce-motion") ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  private isStageActive(): boolean {
    const body = document.body.classList;
    return (
      body.contains("christmas-theme") &&
      !body.contains("in-game") &&
      !body.contains("page-open")
    );
  }

  private syncEnvironmentState(): void {
    if (!this.simulation) return;

    const shouldRun =
      this.isStageActive() && !document.hidden && !this.pausedByVisibility;

    if (!shouldRun) {
      this.stopLoop();
      if (!this.isStageActive() && this.activeReveal) {
        this.activeReveal = null;
      }
      return;
    }

    // Re-sync layout on the next frame after returning from another page so
    // #page-play and page-footer have finished unhiding and reflowing.
    if (this.resumeSyncRafId !== null) {
      window.cancelAnimationFrame(this.resumeSyncRafId);
    }
    this.resumeSyncRafId = window.requestAnimationFrame(() => {
      this.resumeSyncRafId = null;
      if (!this.isStageActive() || !this.simulation) return;
      this.syncLayoutIfChanged(true);
      if (this.isReducedMotion()) {
        this.renderStaticSnowbank();
      }
    });

    if (this.isReducedMotion()) {
      this.stopLoop();
      this.syncLayoutIfChanged(true);
      this.renderStaticSnowbank();
      return;
    }

    this.startLoop();
  }

  private handleShowPage = (event: Event): void => {
    const pageId = (event as CustomEvent<string>).detail;
    if (pageId === "page-play") {
      this.syncEnvironmentState();
    }
  };

  private handleVisibilityChange = (): void => {
    this.syncEnvironmentState();
  };

  private handleContentVisibilityChange = (event: Event): void => {
    const skipped = Boolean((event as Event & { skipped?: boolean }).skipped);
    this.pausedByVisibility = skipped;
    this.syncEnvironmentState();
  };

  private handleResize = (): void => {
    if (!this.simulation || !this.isStageActive()) return;
    this.syncLayoutIfChanged(false);
    if (this.isReducedMotion()) {
      this.renderStaticSnowbank();
    }
  };

  private createFallbackBounds(): StageBounds {
    const stageWidth = Math.max(320, window.innerWidth);
    const stageHeight = Math.max(320, window.innerHeight);
    const scale = Math.max(
      0.68,
      Math.min(1, Math.min(stageWidth / 1024, stageHeight / 680)),
    );
    const footerTop = stageHeight - 72;
    return {
      viewportWidth: stageWidth,
      viewportHeight: stageHeight,
      headerBottom: 60,
      footerTop,
      anchorX: Math.max(80, stageWidth * 0.2),
      anchorY: Math.max(
        120,
        Math.min(footerTop - 150 * scale, stageHeight * 0.34),
      ),
      containerSide: -1,
      hasSideGutter: stageWidth >= 960,
      scale,
    };
  }

  private measureBounds(): StageBounds | null {
    if (!this.isStageActive()) return null;

    // Measure in parent-wrapper local coordinates so the snowbank & Santa stay
    // locked to the footer and containers on scroll, resize, and rubber-band overscroll.
    const wrapper = this.parentElement;
    const wrapperRect = wrapper?.getBoundingClientRect();
    const wrapperLeft = wrapperRect?.left ?? 0;
    const wrapperTop = wrapperRect?.top ?? 0;
    const rawWidth = wrapper?.clientWidth ?? 0;
    const rawHeight = wrapper?.clientHeight ?? 0;
    const stageWidth = rawWidth > 0 ? rawWidth : window.innerWidth;
    const stageHeight = rawHeight > 0 ? rawHeight : window.innerHeight;
    if (stageWidth < 240 || stageHeight < 240) return null;

    const scale = Math.max(
      0.68,
      Math.min(1, Math.min(stageWidth / 1024, stageHeight / 680)),
    );

    const desktopHeader = document.querySelector("desktop-nav-bar nav");
    const mobileHeader = document.querySelector("#page-play > div.fixed");
    const desktopHeaderRect = desktopHeader?.getBoundingClientRect();
    const mobileHeaderRect = mobileHeader?.getBoundingClientRect();
    const visibleHeaderRect =
      desktopHeaderRect && desktopHeaderRect.height > 0
        ? desktopHeaderRect
        : mobileHeaderRect && mobileHeaderRect.height > 0
          ? mobileHeaderRect
          : null;
    const headerBottom = visibleHeaderRect ? visibleHeaderRect.height : 0;

    const footer = document.querySelector("page-footer footer");
    const footerRect = footer?.getBoundingClientRect();
    const footerTop =
      footerRect && footerRect.height > 0
        ? footerRect.top - wrapperTop
        : stageHeight - 72;

    const container =
      document.querySelector("#page-play game-mode-selector") ??
      document.getElementById("page-play");
    const containerRect = container?.getBoundingClientRect();
    const containerReady =
      Boolean(containerRect) &&
      (containerRect?.width ?? 0) > 160 &&
      (containerRect?.height ?? 0) > 80;

    // Skip overwriting valid bounds during transient hidden/unmounted layout frames
    if (!containerReady || !containerRect) {
      return null;
    }

    const containerLeft = containerRect.left - wrapperLeft;
    const containerRight = containerRect.right - wrapperLeft;
    const containerTop = containerRect.top - wrapperTop;
    const leftSpace = containerLeft;
    const rightSpace = stageWidth - containerRight;
    const minGutter = Math.round(84 * scale);

    let hasSideGutter = false;
    let containerSide: -1 | 1 = -1;
    let anchorX = 0;

    if (leftSpace >= minGutter) {
      hasSideGutter = true;
      containerSide = -1;
      anchorX = containerLeft;
    } else if (rightSpace >= minGutter) {
      hasSideGutter = true;
      containerSide = 1;
      anchorX = containerRight;
    } else {
      // Narrow/mobile layout where the lobby card fills the viewport width:
      // peek cleanly inward from the left screen edge instead of hiding behind the card.
      hasSideGutter = false;
      containerSide = 1;
      anchorX = 0;
    }

    const minAnchorY = headerBottom + 56 * scale;
    const maxAnchorY = Math.max(minAnchorY, footerTop - 145 * scale);
    const desiredAnchorY =
      containerTop + Math.min(containerRect.height * 0.28, 135 * scale);
    const anchorY = Math.max(minAnchorY, Math.min(maxAnchorY, desiredAnchorY));

    return {
      viewportWidth: stageWidth,
      viewportHeight: stageHeight,
      headerBottom,
      footerTop,
      anchorX,
      anchorY,
      containerSide,
      hasSideGutter,
      scale,
    };
  }

  private syncLayoutIfChanged(force: boolean): boolean {
    if (!this.simulation || !this.isStageActive()) return false;
    this.ensureObservedTargets();

    const nextBounds = this.measureBounds();
    if (!nextBounds) return false;

    const current = this.simulation.bounds;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const boundsChanged =
      Math.abs(nextBounds.viewportWidth - current.viewportWidth) >= 0.5 ||
      Math.abs(nextBounds.viewportHeight - current.viewportHeight) >= 0.5 ||
      Math.abs(nextBounds.headerBottom - current.headerBottom) >= 0.5 ||
      Math.abs(nextBounds.footerTop - current.footerTop) >= 0.5 ||
      Math.abs(nextBounds.anchorX - current.anchorX) >= 0.5 ||
      Math.abs(nextBounds.anchorY - current.anchorY) >= 0.5 ||
      Math.abs(nextBounds.scale - current.scale) >= 0.005 ||
      nextBounds.containerSide !== current.containerSide ||
      nextBounds.hasSideGutter !== current.hasSideGutter;
    const canvasChanged =
      Math.round(nextBounds.viewportWidth) !== this.lastCanvasWidth ||
      Math.round(nextBounds.viewportHeight) !== this.lastCanvasHeight ||
      dpr !== this.lastCanvasDpr;

    if (!force && !boundsChanged && !canvasChanged) {
      return false;
    }

    if (canvasChanged || force) {
      this.resizeCanvases(nextBounds.viewportWidth, nextBounds.viewportHeight);
    }

    if (boundsChanged || force) {
      if (this.activeReveal) {
        const scaleX =
          nextBounds.viewportWidth / Math.max(1, current.viewportWidth);
        const footerDy = nextBounds.footerTop - current.footerTop;
        const toastMargin = Math.min(148, nextBounds.viewportWidth * 0.44);
        this.activeReveal = {
          ...this.activeReveal,
          x: Math.max(
            toastMargin,
            Math.min(
              nextBounds.viewportWidth - toastMargin,
              this.activeReveal.x * scaleX,
            ),
          ),
          y: Math.max(
            nextBounds.headerBottom + 72,
            this.activeReveal.y + footerDy,
          ),
        };
      }
      this.simulation.updateBounds(nextBounds);
      this.syncInteractivePackages(this.simulation, true);
    }

    return true;
  }

  private resizeCanvases(width: number, height: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const roundedWidth = Math.max(240, Math.round(width));
    const roundedHeight = Math.max(240, Math.round(height));
    if (
      roundedWidth === this.lastCanvasWidth &&
      roundedHeight === this.lastCanvasHeight &&
      dpr === this.lastCanvasDpr
    ) {
      return;
    }
    this.lastCanvasWidth = roundedWidth;
    this.lastCanvasHeight = roundedHeight;
    this.lastCanvasDpr = dpr;
    for (const canvas of [this.backCanvas, this.frontCanvas]) {
      if (!canvas) continue;
      canvas.width = Math.round(roundedWidth * dpr);
      canvas.height = Math.round(roundedHeight * dpr);
    }
  }

  private startLoop(): void {
    if (this.rafId !== null) return;
    this.lastFrameTime = performance.now();
    this.rafId = window.requestAnimationFrame(this.tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private renderStaticSnowbank(): void {
    if (!this.simulation || !this.frontCanvas || !this.backCanvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { viewportWidth, viewportHeight } = this.simulation.bounds;
    const backCtx = this.backCanvas.getContext("2d");
    const frontCtx = this.frontCanvas.getContext("2d");
    if (backCtx) {
      backCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      backCtx.clearRect(0, 0, viewportWidth, viewportHeight);
    }
    if (frontCtx) {
      frontCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      frontCtx.clearRect(0, 0, viewportWidth, viewportHeight);
      drawForegroundSnowAndIcicles(frontCtx, this.simulation);
    }
  }

  private tick = (now: number): void => {
    this.rafId = null;
    if (
      !this.simulation ||
      !this.isStageActive() ||
      document.hidden ||
      this.pausedByVisibility
    ) {
      return;
    }

    // Track live responsive layout changes (async banners, lobby cards, zoom, page switches)
    this.syncLayoutIfChanged(false);

    const dt = Math.min(
      0.05,
      Math.max(0.001, (now - this.lastFrameTime) / 1000),
    );
    this.lastFrameTime = now;

    this.simulation.step(dt);
    this.drawFrame(this.simulation);

    // Sync lightweight clickable button transforms for any active packages
    this.packageDomSyncCounter += 1;
    if (this.packageDomSyncCounter % 2 === 0) {
      this.syncInteractivePackages(this.simulation, false);
    }

    this.rafId = window.requestAnimationFrame(this.tick);
  };

  private syncInteractivePackages(
    sim: ChristmasSimulation,
    force: boolean,
  ): void {
    const unopened = sim.packages.filter((pkg) => !pkg.opened && pkg.grounded);
    if (unopened.length === 0 && this.interactivePackages.length === 0) return;

    if (!force && unopened.length === this.interactivePackages.length) {
      let changed = false;
      for (let index = 0; index < unopened.length; index++) {
        const nextPkg = unopened[index];
        const prevPkg = this.interactivePackages[index];
        if (
          nextPkg.id !== prevPkg.id ||
          Math.abs(nextPkg.x - prevPkg.x) > 0.25 ||
          Math.abs(nextPkg.y - prevPkg.y) > 0.25 ||
          Math.abs(nextPkg.size - prevPkg.size) > 0.25 ||
          Math.abs(nextPkg.angle - prevPkg.angle) > 0.01
        ) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
    }

    this.interactivePackages = unopened.map((pkg) => ({
      id: pkg.id,
      x: pkg.x,
      y: pkg.y,
      size: pkg.size,
      angle: pkg.angle,
      opened: pkg.opened,
    }));
  }

  private drawFrame(sim: ChristmasSimulation): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = sim.bounds.viewportWidth;
    const height = sim.bounds.viewportHeight;
    const scale = sim.bounds.scale;
    const isLurkingPhase =
      sim.phase === "lurking_peek" ||
      sim.phase === "lurking_hide" ||
      sim.phase === "throwing_rope";

    const backCtx = this.backCanvas?.getContext("2d");
    if (backCtx) {
      backCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      backCtx.clearRect(0, 0, width, height);

      // Behind homepage container (z-0) when there is a desktop side gutter
      if (sim.bounds.hasSideGutter && isLurkingPhase) {
        drawLurkingSanta(backCtx, sim);
        if (sim.climbRope && sim.phase === "throwing_rope") {
          drawVerletRope(
            backCtx,
            sim.climbRope,
            sim.climbRopeFade,
            "#d6b078",
            "#9a713d",
            scale,
          );
        }
      }
    }

    const frontCtx = this.frontCanvas?.getContext("2d");
    if (frontCtx) {
      frontCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      frontCtx.clearRect(0, 0, width, height);

      // On narrow/mobile screens without side gutters, peek inward from the viewport edge in front
      if (!sim.bounds.hasSideGutter && isLurkingPhase) {
        drawLurkingSanta(frontCtx, sim);
        if (sim.climbRope && sim.phase === "throwing_rope") {
          drawVerletRope(
            frontCtx,
            sim.climbRope,
            sim.climbRopeFade,
            "#d6b078",
            "#9a713d",
            scale,
          );
        }
      }

      // Foreground snowbank, scalloped chalet snow eaves, and hanging translucent icicles
      drawForegroundSnowAndIcicles(frontCtx, sim);

      // Climbing rope (when climbing/falling)
      if (sim.climbRope && sim.phase !== "throwing_rope") {
        drawVerletRope(
          frontCtx,
          sim.climbRope,
          sim.climbRopeFade,
          "#d6b078",
          "#9a713d",
          scale,
        );
      }

      // Santa (climbing, falling, upside-down flailing, or being dragged!)
      if (
        sim.phase === "climbing" ||
        sim.phase === "falling" ||
        sim.phase === "stuck_flailing" ||
        sim.phase === "rescue_approach" ||
        sim.phase === "rescue_hitching" ||
        sim.phase === "rescue_pulling" ||
        sim.phase === "rescue_dragging"
      ) {
        drawFullSanta(frontCtx, sim);
      }

      // Rescue crew: reindeer + 2 elves + live Verlet harness rope!
      if (sim.rescue.active) {
        if (sim.rescue.harnessRope) {
          drawVerletRope(
            frontCtx,
            sim.rescue.harnessRope,
            1,
            "#f5c542",
            "#a81c2c",
            scale,
          );
        }
        drawReindeer(frontCtx, sim.rescue.reindeer, scale);
        drawElf(frontCtx, sim.rescue.elves[0], 0, scale);
        drawElf(frontCtx, sim.rescue.elves[1], 1, scale);
      }

      // Strewn clickable gift packages
      for (const pkg of sim.packages) {
        drawGiftPackage(
          frontCtx,
          pkg,
          sim.elapsedTime,
          this.hoveredPackageId === pkg.id,
        );
      }

      // Snow impact bursts & loot confetti
      drawBurstParticles(frontCtx, sim);
    }
  }

  private handleOpenPackage(packageId: number): void {
    if (!this.simulation) return;
    const pkg = this.simulation.packages.find((item) => item.id === packageId);
    const reward = this.simulation.openPackage(packageId);
    if (!reward || !pkg) return;

    const bounds = this.simulation.bounds;
    const toastMargin = Math.min(148, bounds.viewportWidth * 0.44);
    this.collectedRewards = [...this.collectedRewards, reward];
    this.hoveredPackageId = null;
    this.activeReveal = {
      reward,
      x: Math.max(
        toastMargin,
        Math.min(bounds.viewportWidth - toastMargin, pkg.x),
      ),
      y: Math.max(bounds.headerBottom + 72, pkg.y - 46 * bounds.scale),
    };
    this.syncInteractivePackages(this.simulation, true);

    window.clearTimeout(this.revealHideTimer);
    this.revealHideTimer = window.setTimeout(() => {
      this.activeReveal = null;
    }, 4200);
  }

  private renderLootVisual(reward: LootReward) {
    if (reward.kind === "plutonium") {
      return html`<plutonium-icon .size=${34}></plutonium-icon>`;
    }
    if (reward.kind === "caps") {
      return html`<cap-icon .size=${34}></cap-icon>`;
    }
    if (reward.kind === "crown") {
      return html`
        <img
          src=${assetUrl("images/CrownIcon.svg")}
          alt=""
          class="w-8 h-8 object-contain drop-shadow-[0_0_8px_rgba(245,197,66,0.7)]"
          draggable="false"
        />
      `;
    }
    if (reward.kind === "skin" && reward.swatchColors) {
      const [first, second, third] = reward.swatchColors;
      return html`
        <div
          class="w-9 h-9 rounded-lg border border-white/40 shadow-inner shrink-0"
          style=${`background: linear-gradient(135deg, ${first} 0%, ${second} 52%, ${third} 100%);`}
        ></div>
      `;
    }
    return html`
      <div
        class="w-8 h-8 rounded-md bg-zinc-800 border border-zinc-500/70 flex items-center justify-center text-xs font-bold text-amber-300"
      >
        #${reward.amount ?? 40}
      </div>
    `;
  }

  private renderLootLabel(reward: LootReward): string {
    const title = translateText(reward.titleKey);
    if (
      reward.amount &&
      (reward.kind === "plutonium" || reward.kind === "caps")
    ) {
      return `+${reward.amount.toLocaleString()} ${title}`;
    }
    return title;
  }

  render() {
    const totalPackages = this.simulation?.packages.length ?? 0;
    const openedCount = this.collectedRewards.length;

    return html`
      <canvas
        class="xmas-stage-back absolute inset-0 w-full h-full z-0 pointer-events-none"
        aria-hidden="true"
      ></canvas>
      <canvas
        class="xmas-stage-front absolute inset-0 w-full h-full z-[55] pointer-events-none"
        aria-hidden="true"
      ></canvas>

      <div class="absolute inset-0 z-[56] pointer-events-none overflow-hidden">
        ${this.interactivePackages.map(
          (pkg) => html`
            <button
              type="button"
              class="xmas-gift-btn absolute left-0 top-0 rounded-lg"
              style=${`width: ${pkg.size + 14}px; height: ${pkg.size + 14}px; transform: translate3d(${pkg.x - (pkg.size + 14) * 0.5}px, ${pkg.y - (pkg.size + 14) * 0.5}px, 0) rotate(${pkg.angle}rad);`}
              aria-label=${translateText("christmas.gift_open_label")}
              title=${translateText("christmas.gift_open_label")}
              @mouseenter=${() => {
                this.hoveredPackageId = pkg.id;
              }}
              @mouseleave=${() => {
                if (this.hoveredPackageId === pkg.id) {
                  this.hoveredPackageId = null;
                }
              }}
              @click=${() => this.handleOpenPackage(pkg.id)}
            ></button>
          `,
        )}
        ${
          this.activeReveal
            ? html`
                <div
                  class="xmas-loot-toast ${
                    this.activeReveal.reward.rarity === "legendary"
                      ? "xmas-loot-toast--legendary"
                      : this.activeReveal.reward.rarity === "epic"
                        ? "xmas-loot-toast--epic"
                        : ""
                  } pointer-events-auto absolute -translate-x-1/2 -translate-y-full rounded-xl px-3.5 py-2.5 flex items-center gap-3 min-w-[200px] max-w-[min(280px,calc(100%-24px))]"
                  style=${`left: ${this.activeReveal.x}px; top: ${this.activeReveal.y}px;`}
                  role="status"
                  aria-live="polite"
                >
                  ${this.renderLootVisual(this.activeReveal.reward)}
                  <div class="flex flex-col min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                      <span
                        class="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border ${
                          RARITY_BADGE_CLASSES[this.activeReveal.reward.rarity]
                        }"
                      >
                        ${translateText(
                          `christmas.rarity_${this.activeReveal.reward.rarity}`,
                        )}
                      </span>
                      <span class="text-[10px] text-amber-200/80 font-semibold">
                        ${openedCount}/${totalPackages}
                      </span>
                    </div>
                    <span class="text-sm font-bold text-white truncate mt-0.5">
                      ${this.renderLootLabel(this.activeReveal.reward)}
                    </span>
                    ${
                      this.activeReveal.reward.subtitleKey
                        ? html`
                            <span class="text-[11px] text-sky-200/80 truncate">
                              ${translateText(
                                this.activeReveal.reward.subtitleKey,
                              )}
                            </span>
                          `
                        : nothing
                    }
                  </div>
                  <button
                    type="button"
                    class="text-white/60 hover:text-white text-xs px-1 cursor-pointer self-start"
                    aria-label=${translateText("christmas.loot_dismiss")}
                    @click=${() => {
                      this.activeReveal = null;
                    }}
                  >
                    ✕
                  </button>
                </div>
              `
            : nothing
        }
      </div>
    `;
  }
}
