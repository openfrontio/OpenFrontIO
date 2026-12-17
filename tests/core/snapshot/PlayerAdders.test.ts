/**
 * A scenario bundle may only play players whose names the API screened. The
 * client checks the snapshot's players, nations and humans, and the players
 * Nation and Spawn execution records would add (readSnapshotHeader,
 * checkSnapshotNations). That holds only while nothing else in a restored
 * game adds players, so this fails when a new caller appears: the header and
 * the check must then cover it too.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { expect, test } from "vitest";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const ENGINE = path.join(ROOT, "packages/engine/src");

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return e.name.endsWith(".ts") ? [full] : [];
  });
}

test("only Nation and Spawn executions, and the editor, add players", () => {
  const callers: string[] = [];
  for (const file of sources(ENGINE)) {
    const rel = path.relative(ENGINE, file).split(path.sep).join("/");
    // The game itself: its constructor and the editor methods below.
    if (rel === "game/GameImpl.ts") continue;
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(/\.(addPlayer|addNation|restoreNation)\(/g)) {
      callers.push(`${rel} ${m[1]}`);
    }
  }
  expect(callers.sort()).toEqual([
    // Editor commands come from the editor, never from a snapshot.
    "editor/EditorCommands.ts addNation",
    "editor/EditorCommands.ts restoreNation",
    // Fixed names ("Crowd Control", "Rebels"), never read from the record.
    "execution/CrowdControlExecution.ts addNation",
    "execution/CrowdControlExecution.ts addPlayer",
    "execution/NationExecution.ts addPlayer",
    "execution/SpawnExecution.ts addPlayer",
  ]);
});
