/**
 * Runs a blast shader in JavaScript, a pixel at a time, so that a test can compare
 * what two blasts look like. It knows the GLSL these shaders use and no more, and it
 * counts more exactly than a graphics card: random pieces fall elsewhere.
 */

import { parseSync } from "oxc-parser";
import { vi } from "vitest";
import commonSrc from "../../../../src/client/render/gl/shaders/fx/blast/common.glsl?raw";
import type { readBlast } from "./BlastFixtures";

// Point by point takes seconds on a busy computer. This goes for every test file that
// draws with this one.
vi.setConfig({ testTimeout: 60_000 });

const AXES = "xyzw";
const CHANNELS = "rgba";

class Vec {
  constructor(readonly v: number[]) {}
}
for (const [i, name] of [...AXES, ...CHANNELS].map(
  (name, i) => [i % 4, name] as const,
))
  Object.defineProperty(Vec.prototype, name, {
    get(this: Vec) {
      return this.v[i];
    },
    set(this: Vec, value: number) {
      this.v[i] = value;
    },
  });
for (const name of [
  ...["xy", "yx", "yz", "zw", "wz", "xyz", "xyw", "yzx", "xxx"],
  ...["rg", "bg", "gb", "rgb"],
]) {
  const places = [...name].map((axis) => (AXES + CHANNELS).indexOf(axis) % 4);
  Object.defineProperty(Vec.prototype, name, {
    get(this: Vec) {
      return new Vec(places.map((place) => this.v[place]));
    },
    set(this: Vec, value: Vec) {
      places.forEach((place, i) => (this.v[place] = value.v[i]));
    },
  });
}

/**
 * A graphics card may divide by multiplying with 1/n. Unless n is a power of two, a
 * whole number of n's can then come out just under, and mod() gives n instead of 0.
 */
export const card = { dividesBadly: false };

type Value = number | Vec;
type Sum = (...args: number[]) => number;

/** Does a sum with numbers on each part of the vectors it is given. */
const each =
  (sum: Sum) =>
  (...args: Value[]): Value => {
    const vec = args.find((arg) => arg instanceof Vec);
    if (!vec) return sum(...(args as number[]));
    return new Vec(
      vec.v.map((_, i) =>
        sum(...args.map((arg) => (arg instanceof Vec ? arg.v[i] : arg))),
      ),
    );
  };

const vector =
  (size: number, whole = false) =>
  (...args: Value[]) => {
    const all = args.flatMap((arg) => (arg instanceof Vec ? arg.v : [arg]));
    const v = all.length === 1 ? Array<number>(size).fill(all[0]) : all;
    return new Vec(whole ? v.map(Math.trunc) : v);
  };
/** Two columns, as GLSL has them. */
class Mat2 {
  constructor(readonly m: number[]) {}
}

const dot = (a: Vec, b: Vec) => a.v.reduce((sum, x, i) => sum + x * b.v[i], 0);
const clamp = (x: number, low: number, high: number) =>
  Math.min(Math.max(x, low), high);
const OPERATORS: Record<string, (a: Value, b: Value) => Value> = {
  "+": each((a, b) => a + b),
  "-": each((a, b) => a - b),
  "/": each((a, b) => a / b),
  "*": each((a, b) => a * b),
};

const GLSL = {
  ...{ vec2: vector(2), vec3: vector(3), vec4: vector(4), uvec4: vector(4) },
  ...{ ivec2: vector(2, true), float: Number, int: Math.trunc },
  uint: Math.trunc,
  mat2: (...m: number[]) => new Mat2(m),
  list: <T>(...items: T[]) => items,
  length: (v: Vec) => Math.hypot(...v.v),
  dot,
  atan: Math.atan2,
  round: Math.round,
  inversesqrt: (x: number) => 1 / Math.sqrt(x),
  ...{ abs: each(Math.abs), floor: each(Math.floor), ceil: each(Math.ceil) },
  ...{ sin: each(Math.sin), cos: each(Math.cos), sqrt: each(Math.sqrt) },
  ...{ min: each(Math.min), max: each(Math.max), pow: each(Math.pow) },
  step: each((edge, x) => (x < edge ? 0 : 1)),
  ...{ sign: each(Math.sign), fract: each((x) => x - Math.floor(x)) },
  mod: each((x, y) => {
    const times = x / y;
    const isUnder =
      card.dividesBadly &&
      times !== 0 &&
      Number.isInteger(times) &&
      !Number.isInteger(Math.log2(y));
    return x - y * (Math.floor(times) - +isUnder);
  }),
  clamp: each(clamp),
  mix: each((x, y, part) => x + (y - x) * part),
  smoothstep: each((low, high, x) => {
    const t = clamp((x - low) / (high - low), 0, 1);
    return t * t * (3 - 2 * t);
  }),
  /** An operator that may get vectors. */
  op(sign: string, a: Value | Mat2, b: Value): Value {
    if (!(a instanceof Mat2)) return OPERATORS[sign](a, b);
    const [p, q, r, s] = a.m;
    const { v } = b as Vec;
    return new Vec([p * v[0] + r * v[1], q * v[0] + s * v[1]]);
  },
  copy: (value: unknown) =>
    value instanceof Vec ? new Vec([...value.v]) : value,
};

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}
const isNode = (value: unknown): value is Node =>
  typeof (value as Node | null)?.type === "string";

/** Writes a syntax tree out again, with op() for the operators. */
function rewrite(source: string, node: Node): string {
  const write = (child: unknown) => rewrite(source, child as Node);
  const { operator, left, right } = node;
  if (node.type === "BinaryExpression" && (operator as string) in OPERATORS)
    return `op("${operator}", ${write(left)}, ${write(right)})`;
  if (node.type === "AssignmentExpression" && operator !== "=")
    return `${write(left)} = op("${(operator as string)[0]}", ${write(left)}, ${write(right)})`;
  if (node.type === "UnaryExpression" && operator === "-")
    return `op("-", 0, ${write(node.argument)})`;
  // Or a change to one vector would also change the other.
  if (node.type === "VariableDeclarator" && isNode(node.init))
    return `${write(node.id)} = copy(${write(node.init)})`;

  const children = Object.values(node)
    .flat()
    .filter(isNode)
    .sort((a, b) => a.start - b.start);
  let out = "";
  let at = node.start;
  for (const child of children) {
    out += source.slice(at, child.start) + write(child);
    at = child.end;
  }
  return out + source.slice(at, node.end);
}

const TYPE = "(?:highp )?(?:float|int|bool|uint|[iu]?vec[234]|mat2)";

/** The shader with JavaScript's own words, though not yet with its operators. */
function inJavaScript(glsl: string): string {
  let code = glsl
    .replace(/\/\/.*/g, "")
    // The colors: only which one it is matters here.
    .replace(/^void paint\([^]*?^\}/m, "")
    // Nor does JavaScript have arguments that a function can set.
    .replace(/^bool (sprite|structures)EffectColor\([^]*?^\}/m, "")
    .replace(
      /(?:sprite|structures)EffectColor\(([^;]+), (\w+)\)\)/g,
      "($2 = effectColor($1)) !== null)",
    )
    .replace(
      /^(#version|precision|layout\(.*?\)|in|flat in|flat out|out|uniform) .*$/gm,
      "",
    );
  // One at a time, as a later one can use an earlier one.
  for (let define; (define = code.match(/^#define (\w+) (.+)$/m));)
    code = code
      .replace(define[0], "")
      .replace(new RegExp(`\\b${define[1]}\\b`, "g"), define[2].trim());
  return code
    .replace(
      new RegExp(`^(?:void|${TYPE}) (\\w+)\\(([^)]*)\\) \\{`, "gm"),
      (_, name: string, args: string) =>
        `function ${name}(${args.replace(new RegExp(`${TYPE} `, "g"), "")}) {`,
    )
    .replace(new RegExp(`${TYPE}\\[\\d+\\]\\(`, "g"), "list(")
    .replace(
      new RegExp(`(?:const )?${TYPE} (\\w+)(?:\\[\\d+\\])?(?= *[=;,])`, "g"),
      "let $1",
    )
    .replace(/\b(0x[\da-f]+|\d+)u\b/gi, "$1")
    .replace(/\bdiscard\b/g, "throw NOTHING");
}

/** What the shader is given for each blast. BURST_*: only for the normal burst. */
const GIVEN = [
  ...["uv", "age", "seed", "tiles", "lite", "pixelSize", "big", "kind"],
  ...["solid", "knobs"],
];
const NOTHING = Symbol("nothing drawn");

type Shader = (...given: unknown[]) => void;
const built = new Map<string, Shader>();
let painted = -1;
/** Every number a shader gave to watch(), which a test can add to its source. */
export const watched = new Set<number>();

/**
 * The shader's main() as a function of its inputs, named in `given`. It returns what
 * the shader leaves in `out`, one of them. `known` is whatever else it uses.
 */
function compile(
  glsl: string,
  known: Record<string, unknown>,
  given: readonly string[],
  out = given[0],
  run = "main();",
): (...values: unknown[]) => unknown {
  const code = inJavaScript(glsl);
  const { program, errors } = parseSync("blast.js", code);
  if (errors.length > 0) throw new Error(errors[0].message);
  const all = { ...GLSL, NOTHING, ...known };
  const body = rewrite(code, program as unknown as Node);
  const names = given.join(", ");
  // oxlint-disable-next-line typescript/no-implied-eval
  const make = new Function(
    ...Object.keys(all),
    `let ${names};\n${body}\nreturn (...given) => { [${names}] = given; ${run} return ${out}; };`,
  );
  return make(...Object.values(all)) as (...values: unknown[]) => unknown;
}

function build(source: string): Shader {
  let shader = built.get(source);
  if (shader === undefined) {
    const known = {
      paint: (col: number) => (painted = col),
      watch: (value: number) => watched.add(value),
      ...{ BURST_FRAMES: 0, BURST_SIZE: 0, BURST_TOP: 0 },
    };
    shader = compile(`${commonSrc}\n${source}`, known, GIVEN);
    built.set(source, shader);
  }
  return shader;
}

/**
 * Another shader, ready to run for one pixel after the other. It gives red, green, blue
 * and alpha, 0 to 1, or null when the shader discards the pixel. `names` are those of
 * the uniforms, textures and varyings it gets, with an array for a vector, and
 * `functions` stands in for any of its own or GLSL's.
 */
export function pixelShader<Name extends string>(
  source: string,
  names: readonly Name[],
  functions: Record<string, (...args: never[]) => unknown>,
): (inputs: Record<Name, unknown>) => number[] | null {
  const known = Object.fromEntries(
    Object.entries(functions).map(([name, stand]) => [
      name,
      (...args: unknown[]) => {
        const result = (stand as (...args: unknown[]) => unknown)(...args);
        return Array.isArray(result) ? new Vec(result as number[]) : result;
      },
    ]),
  );
  const draw = compile(source, known, ["fragColor", ...names], "fragColor");
  return (inputs) => {
    const values = names.map((name) => {
      const value = inputs[name];
      return Array.isArray(value) ? new Vec(value as number[]) : value;
    });
    try {
      return (draw(undefined, ...values) as Vec).v;
    } catch (e) {
      if (e !== NOTHING) throw e;
      return null;
    }
  };
}

/** The same for one pixel, which the shader has to draw. */
export function drawPixel(
  source: string,
  inputs: Record<string, unknown>,
  functions: Record<string, (...args: never[]) => unknown>,
): number[] {
  const color = pixelShader(source, Object.keys(inputs), functions)(inputs);
  if (color === null) throw new Error("the shader discards this pixel");
  return color;
}

const toShader = (value: unknown) =>
  Array.isArray(value) ? new Vec([...(value as number[])]) : value;
const fromShader = (value: unknown) => (value instanceof Vec ? value.v : value);

/**
 * Any shader, vertex or fragment, to run as often as you like: give it its uniforms and
 * inputs by name, with an array for a vector and a typed array for a list. It returns
 * the variables named in `results`. With `call`, such as "badgeSlot(look, p)", it runs
 * only that, whose words can be `values` of your own, and returns what it gives.
 */
export function shaderRunner(
  source: string,
  functions: Record<string, (...args: never[]) => unknown>,
  { results = [], call = "", values = [] }: ShaderResult,
): (given: Record<string, unknown>) => Record<string, unknown> {
  const own = source
    .replace(/\/\/.*/g, "")
    .matchAll(
      /^(?:layout\(.*?\) )?(?:flat )?(?:in|out|uniform) .*?(\w+)(?:\[\w+\])?;/gm,
    );
  const names = [
    ...new Set([
      ...[...own].map((m) => m[1]),
      "gl_Position",
      "gl_FragCoord",
      ...values,
    ]),
  ];
  const known = Object.fromEntries(
    Object.entries(functions).map(([name, stand]) => [
      name,
      (...args: unknown[]) =>
        toShader((stand as (...args: unknown[]) => unknown)(...args)),
    ]),
  );
  const out =
    call === "" ? `({ ${results.join(", ")} })` : `({ call: ${call} })`;
  const run = compile(source, known, names, out, call === "" ? "main();" : "");
  return (given) => {
    const result = run(...names.map((name) => toShader(given[name])));
    return Object.fromEntries(
      Object.entries(result as object).map(([k, v]) => [k, fromShader(v)]),
    );
  };
}

interface ShaderResult {
  results?: readonly string[];
  call?: string;
  values?: readonly string[];
}

/**
 * What a blast looks like on a square of side x side points: for each the number of
 * its color, or -1. Points nearer the middle than `from` (0 to 1) are left out.
 */
export function drawBlast(
  source: string,
  blast: ReturnType<typeof readBlast>,
  side: number,
  from = 0,
): number[] {
  const colorAt = blastPainter(source, blast);
  return Array.from({ length: side * side }, (_, i) => {
    const x = (2 * (i % side) + 1) / side - 1;
    const y = (2 * Math.floor(i / side) + 1) / side - 1;
    return Math.hypot(x, y) < from ? -1 : colorAt(x, y);
  });
}

/** The number of a blast's color at any point, -1 to 1 each way, or -1 for none. */
export function blastPainter(
  source: string,
  blast: ReturnType<typeof readBlast>,
): (x: number, y: number) => number {
  const shader = build(source);
  const { age, seed, radius, lite, pixelSize, big, kind } = blast;
  const solid = new Vec([blast.solidRadius, blast.solidPace, blast.plain]);
  const knobs = new Vec(blast.knobs);
  return (x, y) => {
    painted = -1;
    const uv = new Vec([x, y]);
    try {
      shader(uv, age, seed, radius, lite, pixelSize, big, kind, solid, knobs);
    } catch (e) {
      if (e !== NOTHING) throw e;
    }
    return painted;
  };
}
