import fs from "fs";
import path from "path";
import {
  allCrowdControlEffectIds,
  CrowdControlScreenEffects,
} from "../src/client/crowdcontrol/CrowdControlEffects";

const pack = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "..", "docs", "crowd-control", "menu.json"),
    "utf8",
  ),
);
const effects: Record<string, { duration?: { value: number } }> =
  pack.effects.game;

// The pack is uploaded to Crowd Control by hand, so nothing else catches an
// effect the client handles but viewers can't buy, or the reverse.
test("the pack offers exactly the effects the client handles", () => {
  expect(Object.keys(effects).sort()).toEqual(
    allCrowdControlEffectIds().sort(),
  );
});

test("timed screen effects default to the pack's duration", () => {
  for (const [id, { durationSec }] of Object.entries(
    CrowdControlScreenEffects,
  )) {
    expect(effects[id].duration?.value ?? null).toBe(durationSec);
  }
});
