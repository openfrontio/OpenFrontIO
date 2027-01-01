/**
 * Whose colours a ship's hull has, with the units' own shader and sprites: its owner's,
 * so in a team game its team's. A warship's effect takes only the light band.
 */

import type { Config } from "@openfront/engine-lib/configuration/Config";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PREVIEW_TEAMS } from "../../../../src/client/cosmetic-preview/checks";
import { teamView } from "../../../../src/client/cosmetic-preview/teamView";
import { UnitPass } from "../../../../src/client/render/gl/passes/UnitPass";
import { createRenderSettings } from "../../../../src/client/render/gl/RenderSettings";
import { getPaletteSize } from "../../../../src/client/render/gl/utils/ColorUtils";
import type { RendererConfig } from "../../../../src/client/render/types/Renderer";
import { drawPixel } from "./runBlastShader";

const OWNER = 1;
const EFFECT = [0.9, 0.1, 0.6];
/** The sprites' places in the atlas. */
const TRANSPORT = 0;
const WARSHIP = 2;
const COLUMNS = 12;

let shader = "";
/** Each sprite's pixels, 0 to 1, without the empty ones. */
const sprites: Record<number, number[][]> = {};

/** The pixels of a PNG with 8 bits for each of red, green, blue and alpha. */
function readPng(path: string): { width: number; pixels: Uint8Array } {
  const file = readFileSync(path);
  const width = file.readUInt32BE(16);
  expect([...file.subarray(24, 29)]).toEqual([8, 6, 0, 0, 0]);
  const parts: Buffer[] = [];
  for (let at = 8; at < file.length;) {
    const size = file.readUInt32BE(at);
    if (file.toString("latin1", at + 4, at + 8) === "IDAT")
      parts.push(file.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const data = inflateSync(Buffer.concat(parts));
  const stride = width * 4;
  const pixels = new Uint8Array((data.length / (stride + 1)) * stride);
  for (let i = 0; i < pixels.length; i++) {
    const row = Math.floor(i / stride);
    const isFirst = i % stride < 4;
    // Each byte is what it differs by from the ones to its left and above it.
    const left = isFirst ? 0 : pixels[i - 4];
    const up = row === 0 ? 0 : pixels[i - stride];
    const corner = isFirst || row === 0 ? 0 : pixels[i - stride - 4];
    const near = [left, up, corner].map((v) =>
      Math.abs(left + up - corner - v),
    );
    const paeth =
      near[0] <= near[1] && near[0] <= near[2]
        ? left
        : near[1] <= near[2]
          ? up
          : corner;
    const filter = data[row * (stride + 1)];
    pixels[i] =
      data[i + row + 1] + [0, left, up, (left + up) >> 1, paeth][filter];
  }
  return { width, pixels };
}

beforeAll(() => {
  // The pass fills in the shader's numbers itself: take what it hands to WebGL.
  const gl = new Proxy(
    {
      isContextLost: () => false,
      shaderSource: (_: unknown, source: string) => {
        if (source.includes("out vec4 fragColor")) shader = source;
      },
    },
    {
      get: (own, name) =>
        own[name as keyof typeof own] ??
        (/^[A-Z_\d]+$/.test(String(name)) ? 1 : () => ({})),
    },
  );
  // It also starts loading its sprites, which jsdom can't do. The test reads them itself.
  vi.stubGlobal(
    "Image",
    class {
      decode = () => Promise.resolve();
    },
  );
  new UnitPass(
    gl as unknown as WebGL2RenderingContext,
    { mapWidth: 10, unitTypes: [] } as unknown as RendererConfig,
    {},
    {},
    createRenderSettings(),
    { msPerTick: () => 100 } as Config,
  );
  vi.unstubAllGlobals();
  expect(shader).not.toBe("");

  const { width, pixels } = readPng("resources/atlases/unit-atlas.png");
  const side = width / COLUMNS;
  for (const column of [TRANSPORT, WARSHIP]) {
    sprites[column] = [];
    for (let i = 0; i < pixels.length; i += 4)
      if (pixels[i + 3] > 0 && Math.floor(((i / 4) % width) / side) === column)
        sprites[column].push([...pixels.slice(i, i + 4)].map((v) => v / 255));
  }
});

/** The colours that a ship is drawn in, and how many of its pixels have each. */
function hull(column: number, team: (typeof PREVIEW_TEAMS)[number]) {
  const { fill, border } = teamView(team).owner;
  const inputs = {
    ...{ uPalette: "palette", uAtlas: "atlas", uEffect: "effect" },
    ...{ uAffiliation: "none", uTime: 0, uTick: 0, uFlickerSpeed: 1 },
    ...{ uAltView: 0, uPaintedArt: 0, uAngryColor: [1, 0, 0] },
    ...{ uUntargetableAlpha: 0.5, vQuadPos: [0.5, 0.5], vCellUV: [0.5, 0.5] },
    ...{ vWorldPos: [0, 0], vAtlasCol: column, vOwnerID: OWNER },
    ...{ vFlags: 0, vHash: 0, vGlow: 0 },
  };
  const drawn = new Map<string, number>();
  for (const texel of sprites[column]) {
    const color = drawPixel(shader, inputs, {
      texture: (from: string, at: { x: number; y: number }) => {
        if (from === "atlas") return texel;
        expect(Math.floor(at.x * getPaletteSize())).toBe(OWNER);
        return [...(at.y < 0.5 ? fill : border), 1];
      },
      // Everybody has one flat colour, for whatever asks for it.
      effectColor: (_block: number, owner: number) => {
        expect(owner).toBe(OWNER);
        return EFFECT;
      },
    });
    const key = color.slice(0, 3).join();
    drawn.set(key, (drawn.get(key) ?? 0) + 1);
  }
  const share = (color: readonly number[]) =>
    (drawn.get(color.join()) ?? 0) / sprites[column].length;
  return { fill: share(fill), border: share(border), effect: share(EFFECT) };
}

describe.each(PREVIEW_TEAMS)("a ship of %s", (team) => {
  it("keeps the team's colour round a warship's effect", () => {
    const { fill, border, effect } = hull(WARSHIP, team);
    expect(border).toBeGreaterThan(0.2);
    expect(effect).toBeGreaterThan(0.2);
    expect(border + effect).toBeCloseTo(1);
    expect(fill).toBe(0);
  });

  it("has the team's colours all over a transport", () => {
    const { fill, border, effect } = hull(TRANSPORT, team);
    expect(fill).toBeGreaterThan(0.2);
    expect(border).toBeGreaterThan(0.2);
    expect(fill + border).toBeCloseTo(1);
    expect(effect).toBe(0);
  });
});
