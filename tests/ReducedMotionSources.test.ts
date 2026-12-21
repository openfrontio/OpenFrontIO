/**
 * The Reduce motion setting wins over the system's preference both ways, so
 * nothing in the client may ask the system directly: a raw
 * `@media (prefers-reduced-motion)` block or `matchMedia` call would disagree
 * with a player who turned motion back on. CSS uses the reduce-motion class
 * on <html> (or Tailwind's motion-reduce / motion-safe variants, redefined on
 * it in styles.css); script asks utilities/ReducedMotion.ts.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { describe, expect, test } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The helper is the one place that reads the system's preference.
const ALLOWED = new Set(["src/client/utilities/ReducedMotion.ts"]);

// The media feature with a value or without one (which means "reduce"), on
// one line or across several.
const MEDIA_FEATURE = /\(\s*prefers-reduced-motion\s*[:)]/g;
const SOURCE = /\.(ts|js|css|html)$/;

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return SOURCE.test(entry.name) ? [full] : [];
  });
}

describe("reduced motion sources", () => {
  test.each([
    "@media (prefers-reduced-motion: reduce) {",
    "@media (prefers-reduced-motion) {",
    "@media (\n  prefers-reduced-motion: reduce\n) {",
    'matchMedia("( prefers-reduced-motion : no-preference )")',
  ])("spots %j", (query) => {
    expect(query.match(MEDIA_FEATURE)).not.toBeNull();
  });

  test("only ReducedMotion.ts asks the system for reduced motion", () => {
    const files = [
      ...walk(path.join(ROOT, "src/client")),
      path.join(ROOT, "index.html"),
    ].map((file) => path.relative(ROOT, file).split(path.sep).join("/"));
    expect(files.length).toBeGreaterThan(100);

    const offenders = files
      .filter((file) => !ALLOWED.has(file))
      .flatMap((file) => {
        const text = fs.readFileSync(path.join(ROOT, file), "utf8");
        return [...text.matchAll(MEDIA_FEATURE)].map(
          (m) => `${file}:${text.slice(0, m.index).split("\n").length}`,
        );
      });
    expect(offenders).toEqual([]);
  });

  test("the helper still does", () => {
    for (const file of ALLOWED) {
      const text = fs.readFileSync(path.join(ROOT, file), "utf8");
      expect(text.match(MEDIA_FEATURE)).not.toBeNull();
    }
  });
});
