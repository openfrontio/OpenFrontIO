/**
 * Counts, per file, the two things the UI standard (docs/UI.md) replaces:
 *
 * - Tailwind palette colour classes (`bg-red-500`, `hover:text-slate-300`,
 *   `border-blue-400/50`...): any utility followed by a default palette colour
 *   and a shade. Use the named `--ui-*` colours instead. `white`/`black` have
 *   no shade and don't count, and neither do CSS variables such as
 *   `var(--color-red-500)` or class names built at runtime (`bg-${c}-500`).
 * - Hand-built full-screen pop-ups: a class string holding both `fixed` and
 *   `inset-0`. Use the shared dialog instead.
 *
 * Every count must equal tests/UiStandardCounts.json. Adding one fails;
 * removing one fails too, so the stored number drops with it and a cleaned
 * file can't slip back. To rewrite the JSON from the current source:
 *
 *   UPDATE_UI_COUNTS=1 npx vitest tests/UiStandardCounts.test.ts --run
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { describe, expect, test } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = path.join(ROOT, "tests/UiStandardCounts.json");
const UPDATE_COMMAND =
  "UPDATE_UI_COUNTS=1 npx vitest tests/UiStandardCounts.test.ts --run";

const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";

/**
 * A utility name (`bg`, `text`, `border-t`, `ring-offset`, `from`...) that
 * starts a class, then a palette colour and a shade. Variants (`hover:`),
 * `!` and an opacity (`/50`) around it don't change the count.
 */
const PALETTE_CLASS = new RegExp(
  `(?<![\\w-])[a-z]+(?:-[a-z]+)*-(?:${PALETTE})-(?:50|[1-9]00|950)(?![\\w-])`,
  "g",
);

type Kind = "paletteClasses" | "fixedInset0";
type Counts = Record<Kind, Record<string, number>>;

function countPaletteClasses(source: string): number {
  return source.match(PALETTE_CLASS)?.length ?? 0;
}

/**
 * Class strings (the text between two quotes) with `fixed` and `inset-0`.
 * A `${...}` is counted on its own and its place left blank, so the classes
 * on both sides of it stay one string. Quotes inside an arbitrary value
 * (`[&[data-state='open']]:block`, never any whitespace) don't end a string.
 */
function countFixedInset0(source: string): number {
  let n = 0;
  let rest = "";
  for (let i = 0; i < source.length; i++) {
    if (source.startsWith("${", i)) {
      let depth = 0;
      let j = i + 1;
      for (; j < source.length; j++) {
        if (source[j] === "{") depth++;
        else if (source[j] === "}" && --depth === 0) break;
      }
      n += countFixedInset0(source.slice(i + 2, j));
      rest += " ";
      i = j;
    } else {
      rest += source[i];
    }
  }
  rest = rest.replace(/\[[^\s[\]]*(?:\[[^\s[\]]*\][^\s[\]]*)*\]/g, (value) =>
    value.replace(/["'`]/g, ""),
  );
  for (const segment of rest.split(/["'`]/)) {
    const classes = new Set(
      segment
        .split(/\s+/)
        .map((token) => token.slice(token.lastIndexOf(":") + 1))
        .map((token) => token.replace(/^!|!$/g, "")),
    );
    if (classes.has("fixed") && classes.has("inset-0")) n++;
  }
  return n;
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const ent of fs.readdirSync(path.join(ROOT, dir), {
    withFileTypes: true,
  })) {
    const p = `${dir}/${ent.name}`;
    if (ent.isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|html|css)$/.test(ent.name)) out.push(p);
  }
  return out;
}

function currentCounts(): Counts {
  const counts: Counts = { paletteClasses: {}, fixedInset0: {} };
  const files = [...sourceFiles("src/client"), "index.html"].sort();
  for (const file of files) {
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    const palette = countPaletteClasses(source);
    const fixed = countFixedInset0(source);
    if (palette > 0) counts.paletteClasses[file] = palette;
    if (fixed > 0) counts.fixedInset0[file] = fixed;
  }
  return counts;
}

const WHAT: Record<Kind, string> = {
  paletteClasses: "Tailwind palette colour classes",
  fixedInset0: "hand-built full-screen pop-ups (fixed inset-0)",
};

const FIX: Record<Kind, string> = {
  paletteClasses: "use the named --ui-* colours",
  fixedInset0: "use the shared dialog",
};

describe("UI standard counts", () => {
  const counts = currentCounts();

  if (process.env.UPDATE_UI_COUNTS === "1") {
    fs.writeFileSync(BASELINE, `${JSON.stringify(counts, null, 2)}\n`);
  }
  const baseline: Counts = JSON.parse(fs.readFileSync(BASELINE, "utf8"));

  for (const kind of ["paletteClasses", "fixedInset0"] as Kind[]) {
    test(`${WHAT[kind]} only go down`, () => {
      const files = new Set([
        ...Object.keys(counts[kind]),
        ...Object.keys(baseline[kind]),
      ]);
      const up: string[] = [];
      const down: string[] = [];
      for (const file of [...files].sort()) {
        const now = counts[kind][file] ?? 0;
        const was = baseline[kind][file] ?? 0;
        if (now > was) up.push(`  ${file}: ${was} -> ${now}`);
        if (now < was) down.push(`  ${file}: ${was} -> ${now}`);
      }
      const problems: string[] = [];
      if (up.length > 0) {
        problems.push(
          `More ${WHAT[kind]} than tests/UiStandardCounts.json allows:`,
          ...up,
          `New UI code should ${FIX[kind]} instead (see docs/UI.md).`,
        );
      }
      if (down.length > 0) {
        problems.push(
          `Fewer ${WHAT[kind]} than tests/UiStandardCounts.json stores:`,
          ...down,
          `Lower the stored counts so these can't come back: ${UPDATE_COMMAND}`,
        );
      }
      if (problems.length > 0) throw new Error(problems.join("\n"));
    });
  }
});

describe("countPaletteClasses", () => {
  test.each([
    ["bg-red-500", 1],
    ["text-slate-300", 1],
    ["border-blue-400/50", 1],
    ["hover:bg-red-500 focus:ring-sky-400/[0.3]", 2],
    ["md:hover:border-t-emerald-950", 1],
    ["!bg-gray-50 bg-gray-50!", 2],
    ["from-amber-600 via-black/20 to-amber-700", 2],
    ["ring-offset-zinc-900 shadow-red-500/10", 2],
    ["placeholder-zinc-500 scrollbar-thumb-gray-600", 2],
    [".bg-blue-500.border-blue-500 {", 2],
    ['class="text-red-500"', 1],
    ["`bg-${color}-500 text-neutral-100`", 1],
  ])("%s has %i", (source, n) => {
    expect(countPaletteClasses(source)).toBe(n);
  });

  test.each([
    "text-xl text-left text-[#f87171] text-white bg-black/60",
    "bg-gradient-to-r bg-origin-border border-white/10",
    "color: var(--color-red-500);",
    "// red-400 (#f87171) for incoming",
    "bg-red-5000 bg-red-550 bg-red-500x bg-red-500-foo bg-reddish-500",
    "text-red bg-blue",
  ])("%s has none", (source) => {
    expect(countPaletteClasses(source)).toBe(0);
  });
});

describe("countFixedInset0", () => {
  test.each([
    ['class="fixed inset-0 z-50"', 1],
    ['class="inset-0 bg-black/60 fixed"', 1],
    ['class="fixed\n  inset-0\n  flex"', 1],
    ['class="[&.open]:fixed [&.open]:inset-0"', 1],
    ['class="!fixed inset-0"', 1],
    ['a = "fixed inset-0"; b = `fixed inset-0 ${x}`', 2],
    ["class=\"fixed [&[data-state='open']]:block inset-0\"", 1],
    ["class=\"fixed ${open ? 'flex' : 'hidden'} inset-0\"", 1],
    ['class="${open ? "fixed inset-0" : ""} flex"', 1],
    ['class="fixed ${x}" style="inset-0"', 0],
    ['class="absolute inset-0"', 0],
    ['class="fixed top-0 left-0"', 0],
    ['class="fixed" other="inset-0"', 0],
    ["position: fixed; inset: 0;", 0],
  ])("%j has %i", (source, n) => {
    expect(countFixedInset0(source)).toBe(n);
  });
});
