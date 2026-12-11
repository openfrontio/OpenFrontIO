import fs from "fs";
import path from "path";
import {
  allCrowdControlEffectIds,
  CrowdControlScreenEffects,
  CrowdControlTimedGameEffects,
} from "../src/client/crowdcontrol/CrowdControlEffects";

const pack = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "..", "docs", "crowd-control", "menu.json"),
    "utf8",
  ),
);
const effects: Record<
  string,
  { duration?: { value: number }; image?: string }
> = pack.effects.game;

// The pack is uploaded to Crowd Control by hand, so nothing else catches an
// effect the client handles but viewers can't buy, or the reverse.
test("the pack offers exactly the effects the client handles", () => {
  expect(Object.keys(effects).sort()).toEqual(
    allCrowdControlEffectIds().sort(),
  );
});

test("timed effects default to the pack's duration", () => {
  for (const [id, { durationSec }] of Object.entries({
    ...CrowdControlScreenEffects,
    ...CrowdControlTimedGameEffects,
  })) {
    expect(effects[id].duration?.value ?? null).toBe(durationSec);
  }
});

test("every effect has a name for the in-game toast", () => {
  const en = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, "..", "resources", "lang", "en.json"),
      "utf8",
    ),
  );
  for (const id of allCrowdControlEffectIds()) {
    expect(en.crowd_control.effect[id], id).toBeTypeOf("string");
  }
});

test("every effect has its icon in the pack", () => {
  for (const [id, { image }] of Object.entries(effects)) {
    expect(image, id).toBe(`${id}.png`);
    expect(
      fs.existsSync(
        path.join(
          __dirname,
          "..",
          "docs",
          "crowd-control",
          "assets",
          "icons",
          image!,
        ),
      ),
      id,
    ).toBe(true);
  }
});
