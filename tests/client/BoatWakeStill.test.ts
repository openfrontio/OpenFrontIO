/**
 * The still picture of a boat wake on its card. WakePass.test.ts compares it with what
 * a match draws.
 */

import {
  effectStyle,
  maxColorsOf,
  WAKE_STYLES,
  type WakeStyle,
} from "@openfront/shared/EffectSettings";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { transitionWakeColor } from "../../src/client/render/gl/passes/fx-pass/BlastLimits";
import {
  COLOR_BITS,
  drawWake,
  isMovingWake,
  WAKE_COLUMNS,
  WAKE_ROWS,
} from "../../src/client/render/gl/passes/wake/WakePatterns";
import type { PaletteEffectAttributes } from "../../src/client/render/gl/utils/EffectPalette";
import {
  type BoatWakeStill,
  boatWakeStill,
} from "../../src/client/render/preview/BoatWakeStill";
import { placesOf } from "./WakeStillPlaces";

const COLORS = ["#401b30", "#a73527", "#f97c34", "#ffe18a"];
const item = (
  type: string,
  colors: readonly string[] = COLORS,
  settings: Record<string, number> = {},
) => ({ type, colors, ...settings }) as unknown as PaletteEffectAttributes;
const colorsFor = (style: WakeStyle) =>
  COLORS.slice(0, maxColorsOf("transportShipTrail", style));
const MOVING = WAKE_STYLES.filter(isMovingWake);
const LINES = WAKE_STYLES.filter((style) => !isMovingWake(style));

const EIGHT = ["10", "20", "30", "40", "50", "60", "70", "80"].map(
  (red) => `#${red}0000`,
);

const numbers = (at: string) => at.split(",").map(Number);

it.each(WAKE_STYLES)("has a picture of %s, all of it in view", (style) => {
  const still = boatWakeStill(item(style))!;
  const places = [...placesOf(still).keys()].map(numbers);
  expect(places.length).toBeGreaterThan(300);
  for (const at of places.flat()) {
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(still.tiles);
  }
  // With room for the whole boat, and wake from there to the edge.
  for (const at of [still.boat.x, still.boat.y]) {
    expect(at).toBeGreaterThanOrEqual(2);
    expect(at).toBeLessThan(still.tiles - 2);
  }
  expect(Math.min(...places.map(([x]) => x))).toBeLessThan(2);
  expect(Math.max(...places.map(([x]) => x))).toBeGreaterThan(16);
});

it.each(WAKE_STYLES)(
  "goes on beside the picture, for a wide card: %s",
  (style) => {
    const still = boatWakeStill(item(style))!;
    const beside = Math.ceil((3 / 16) * still.tiles);
    const places = [...placesOf({ layers: still.sides }).keys()].map(numbers);
    for (const [x, y] of places) {
      expect(x < 0 || x > still.tiles, `${x}`).toBe(true);
      expect(x).toBeGreaterThan(-beside);
      expect(x).toBeLessThan(still.tiles + beside);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(still.tiles);
    }
    // A line comes from out of view here too. A wake has faded before it gets there.
    if (!isMovingWake(style))
      expect(Math.min(...places.map(([x]) => x))).toBeLessThan(1 - beside);
  },
);

it("is different for each style", () => {
  const pictures = WAKE_STYLES.map((style) =>
    JSON.stringify(boatWakeStill(item(style, COLORS.slice(0, 2)))!.layers),
  );
  expect(new Set(pictures).size).toBe(WAKE_STYLES.length);
});

describe("of two items in one style", () => {
  const picture = (...args: Parameters<typeof item>) =>
    JSON.stringify(boatWakeStill(item(...args)));

  // Transition has one colour at a time, beside the glow's and the middle's.
  it.each(MOVING.filter((s) => s !== "wakeTransition"))(
    "shows every colour that it ever has: %s",
    (style) => {
      const colors = colorsFor(style);
      const settings = effectStyle("transportShipTrail", style)!.settings.map(
        (s) => s.default as number,
      );
      const ever = new Set<string>();
      for (let frame = 0; frame < 480; frame++) {
        const cells = new Uint8Array(WAKE_COLUMNS * WAKE_ROWS);
        drawWake({ style, colorCount: colors.length, settings }, frame, cells);
        for (const cell of cells)
          if (cell !== 0) ever.add(colors[(cell & COLOR_BITS) - 1]);
      }
      const { layers } = boatWakeStill(item(style))!;
      expect(new Set(layers.map((l) => l.color))).toEqual(ever);
    },
  );

  it("shows three colours of Transition", () => {
    const { layers } = boatWakeStill(item("wakeTransition"))!;
    expect(new Set(layers.map((l) => l.color)).size).toBe(3);
  });

  it("has the other colours of Transition as in a match, one after the other", () => {
    for (let count = 2; count <= EIGHT.length; count++) {
      const colors = EIGHT.slice(0, count);
      for (const frequency of [0.25, 2, 3]) {
        const { layers } = boatWakeStill(
          item("wakeTransition", colors, { frequency }),
        )!;
        const fading = layers.filter((l) => l.fade);
        expect(fading.length).toBeGreaterThan(5);
        const { fade } = fading[0];
        for (const layer of fading) {
          expect(layer.fade).toEqual(fade);
          expect(layer.color).toBe(fade!.colors[0]);
        }
        expect(fade!.frequency).toBe(frequency);
        // A moment after each change, from one where the wake has the card's colour.
        const inMatch = (change: number) =>
          colors[
            transitionWakeColor((change + 0.01) / frequency, frequency, count)
          ];
        const turn = fade!.colors.length;
        const start = fade!.colors.findIndex(
          (_, from) =>
            Array.from({ length: 2 * turn }, (_, i) =>
              inMatch(from + i),
            ).join() === [...fade!.colors, ...fade!.colors].join(),
        );
        expect(start, `${count} ${frequency}`).toBeGreaterThanOrEqual(0);
        // The glow and the middle keep theirs.
        const others = layers.filter((l) => !l.fade).map((l) => l.color);
        expect(new Set(others)).toEqual(
          new Set([colors[count < 3 ? 0 : 2], colors[count - 1]]),
        );
      }
    }
    for (const still of [
      boatWakeStill(item("wakeTransition", COLORS, { frequency: 0 })),
      boatWakeStill(item("wakeTransition", ["#401b30"])),
      boatWakeStill(item("wakeFlame")),
    ])
      expect(still!.layers.filter((l) => l.fade)).toEqual([]);
  });

  it.each(WAKE_STYLES)("is the same every time: %s", (style) => {
    expect(picture(style)).toBe(picture(style));
  });

  it("shows the settings of the shapes and the lines", () => {
    for (const [style, key] of [
      ["wakeGradient", "colorSize"],
      ["wakePaddles", "pitch"],
      ["wakeFlame", "spread"],
      ["wakeLine", "bandLength"],
      ["wakeFade", "fadeLength"],
    ] as const) {
      const { max } = effectStyle("transportShipTrail", style)!.settings.find(
        (s) => s.key === key,
      )!;
      expect(picture(style, COLORS, { [key]: max as number }), style).not.toBe(
        picture(style),
      );
    }
  });
});

describe("with long bands or a slow change", () => {
  /** What can be made out of it, on a card and in a match. */
  const CLEAR = 0.25;
  /** From there back, in half tiles, a wake is fainter than that. */
  const FAINT_COLUMN = 36;
  /** Each setting at its lowest and highest, alone and all together. */
  const settingsFor = (style: WakeStyle): number[][] => {
    const list = effectStyle("transportShipTrail", style)!.settings;
    const usual = list.map((s) => s.default as number);
    const ends = (["min", "max"] as const).map((end) =>
      list.map((s) => s[end] as number),
    );
    return [
      usual,
      ...ends,
      ...ends.flatMap((end) =>
        end.map((value, i) => usual.map((own, j) => (j === i ? value : own))),
      ),
    ];
  };

  it.each(WAKE_STYLES)("hides no colour that a match shows: %s", (style) => {
    const list = effectStyle("transportShipTrail", style)!.settings;
    const most = maxColorsOf("transportShipTrail", style);
    for (let count = 2; count <= most; count++) {
      for (const settings of settingsFor(style)) {
        const own = Object.fromEntries(
          list.map((s, i) => [s.key, settings[i]]),
        );
        const { layers } = boatWakeStill(
          item(style, EIGHT.slice(0, count), own),
        )!;
        const clear = new Set(
          layers
            .filter((l) => l.opacity >= CLEAR)
            .flatMap((l) => [l.color, ...(l.fade?.colors ?? [])]),
        );
        const inMatch = new Set<string>();
        if (!isMovingWake(style))
          for (const color of EIGHT.slice(0, count)) inMatch.add(color);
        else
          for (let frame = 0; frame < 720; frame += 5) {
            const cells = new Uint8Array(WAKE_COLUMNS * WAKE_ROWS);
            drawWake({ style, colorCount: count, settings }, frame, cells);
            cells.forEach((cell, i) => {
              if (cell !== 0 && i % WAKE_COLUMNS < FAINT_COLUMN)
                inMatch.add(EIGHT[(cell & COLOR_BITS) - 1]);
            });
          }
        const hidden = [...inMatch].filter((color) => !clear.has(color));
        expect(hidden, `${count} ${JSON.stringify(own)}`).toEqual([]);
      }
    }
  });

  it("has the colours of Gradient in order, from the last at the boat", () => {
    for (const count of [2, 3, 5, 8]) {
      for (const colorSize of [5, 20, 50]) {
        const colors = EIGHT.slice(0, count);
        const places = placesOf(
          boatWakeStill(item("wakeGradient", colors, { colorSize }))!,
        );
        /** Where each colour is nearest to the boat, which is at the right. */
        const nearest = colors.map((color) =>
          Math.max(
            ...[...places]
              .filter(([, place]) => place.color === color)
              .map(([at]) => numbers(at)[0]),
          ),
        );
        expect(nearest, `${count} ${colorSize}`).toEqual(
          [...nearest].sort((a, b) => a - b),
        );
      }
    }
  });
});

describe("of the wakes that are a line", () => {
  /** The tiles from the boat back, each with its colour. */
  const along = (still: BoatWakeStill) => {
    const places = placesOf(still);
    const at = (x: number, y: number) =>
      places.get(`${x + 0.125},${y + 0.125}`);
    const { boat } = still;
    const line = [];
    // From the boat to the right, down, and back to the left.
    let x = boat.x;
    let y = boat.y;
    for (; at(x, y); x++) line.push(at(x, y)!);
    for (x--, y++; at(x, y); y++) line.push(at(x, y)!);
    for (y--, x--; at(x, y); x--) line.push(at(x, y)!);
    expect(line.length * 16).toBe(places.size);
    return line;
  };

  it("is one tile wide and as strong as today's line, all the way", () => {
    for (const style of LINES) {
      const line = along(boatWakeStill(item(style))!);
      expect(line.length).toBeGreaterThan(40);
      for (const { opacity } of line) expect(opacity).toBeCloseTo(150 / 255, 2);
    }
  });

  it("has bands in turn from the boat on, and none in one colour", () => {
    const [a, b] = COLORS;
    const bands = (colors: string[], bandLength: number) =>
      along(boatWakeStill(item("wakeLine", colors, { bandLength }))!).map(
        ({ color }) => color,
      );
    expect(bands([a, b], 3).slice(0, 9)).toEqual([a, a, a, b, b, b, a, a, a]);
    expect(new Set(bands([a], 3))).toEqual(new Set([a]));
    expect(bands([a], 3)).not.toEqual(bands([a, b], 3));
  });

  it("goes from the first colour to the second, and stays there", () => {
    const colors = ["#000000", "#ff0000"];
    const line = along(
      boatWakeStill(item("wakeFade", colors, { fadeLength: 20 }))!,
    ).map(({ color }) => parseInt(color.slice(1, 3), 16));
    // The first colour for 0.29 of its length.
    expect(line.slice(0, 6)).toEqual([0, 0, 0, 0, 0, 0]);
    for (let i = 6; i < 20; i++)
      expect(Math.abs(line[i] - (255 * (i / 20 - 0.29)) / 0.71)).toBeLessThan(
        1,
      );
    expect(new Set(line.slice(20))).toEqual(new Set([255]));
  });
});

it("leaves out colours that can't be read, and is none without any", () => {
  const some = boatWakeStill(item("wakeFlame", ["nope", ...COLORS]));
  expect(some).toEqual(boatWakeStill(item("wakeFlame")));
  expect(boatWakeStill(item("wakeFlame", ["nope"]))).toBeNull();
  expect(boatWakeStill(item("wakeLine", []))).toBeNull();
});

it("is none for the older trails", () => {
  const settings = { colorSize: 2, movementSpeed: 3 };
  expect(boatWakeStill(item("gradient", COLORS, settings))).toBeNull();
});

it("loads nothing that draws with the graphics card", () => {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    expect(existsSync(file), file).toBe(true);
    expect(file).not.toMatch(/\.glsl|Pass\.ts$|initGL|GlUtils/);
    if (file.endsWith(".json")) return;
    for (const [statement, from] of readFileSync(file, "utf8").matchAll(
      /^(?:import|export)\b[^;]*?"(\.[^"]+)";/gm,
    )) {
      if (/^(?:import|export) type/.test(statement)) continue;
      const path = join(dirname(file), from);
      const index = join(path, "index.ts");
      visit(
        /\.(json|glsl\?raw)$/.test(path)
          ? path
          : existsSync(index)
            ? index
            : `${path}.ts`,
      );
    }
  };
  visit(join("src", "client", "render", "preview", "BoatWakeStill.ts"));
  expect(seen.size).toBeGreaterThan(10);
});
