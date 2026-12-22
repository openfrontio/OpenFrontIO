import { describe, expect, it } from "vitest";
import { NamePass } from "../../../src/client/render/gl/passes/name-pass";
import { PLAYER_DATA_COLS } from "../../../src/client/render/gl/passes/name-pass/DataTextures";
import { MAX_CHARS } from "../../../src/client/render/gl/passes/name-pass/Types";

// col8 +35 carries the staff tag for the name shader: staff * 256 +
// tagGlyphCount, where staff is STAFF_ROLES index + 1 and tagGlyphCount the
// length of "[TEXT]" at the start of the name.
function col8w(staticData: Record<string, unknown>): number {
  const pass = Object.create(NamePass.prototype) as any;
  Object.assign(pass, {
    cpuPlayerData: new Float32Array(PLAYER_DATA_COLS * 4),
    playerColors: new Map(),
    settings: { name: { nameShadeNation: 0.2, nameShadeBot: 0.4 } },
  });
  pass.writePlayerDataRow({
    index: 0,
    playerID: "p1",
    static: { smallID: 1, playerType: 0, ...staticData },
    nameLen: 0,
    troopLen: 0,
    nameHalfWidth: 0,
  });
  return pass.cpuPlayerData[35];
}

describe("NamePass staff tag", () => {
  it("packs a Lead Mod's role and tag length", () => {
    expect(
      col8w({ displayName: "[LEAD MOD] bob", staff: 3, staffTagLength: 10 }),
    ).toBe(3 * 256 + 10);
  });

  it("packs 0 for a player who isn't staff", () => {
    expect(col8w({ displayName: "[ABC] bob" })).toBe(0);
  });

  it("fits a 20-character name with the longest tag without a cut", () => {
    expect("[LEAD MOD] ".length + 20).toBeLessThanOrEqual(MAX_CHARS);
  });
});

describe("name shader staff colours", () => {
  it("match STAFF_TAG_STYLE, in STAFF_ROLES order", async () => {
    const fs = await import("fs");
    const { STAFF_TAG_STYLE } = await import("@openfront/shared/StaffTag");
    const src = fs.readFileSync(
      "src/client/render/gl/shaders/name/name.frag.glsl",
      "utf8",
    );
    const hexOf = (name: string) => {
      const m = src.match(
        new RegExp(`const vec3 ${name}\\s*= vec3\\(([^)]*)\\)`),
      );
      if (!m) throw new Error(`${name} missing`);
      return (
        "#" +
        m[1]
          .split(",")
          .map((c) =>
            Math.round(parseFloat(c) * 255)
              .toString(16)
              .padStart(2, "0"),
          )
          .join("")
      );
    };
    expect([hexOf("STAFF_JR_MOD")]).toEqual(STAFF_TAG_STYLE.jr_mod.colors);
    expect([hexOf("STAFF_MOD")]).toEqual(STAFF_TAG_STYLE.mod.colors);
    expect([hexOf("STAFF_LEAD_MOD_A"), hexOf("STAFF_LEAD_MOD_B")]).toEqual(
      STAFF_TAG_STYLE.lead_mod.colors,
    );
    expect([hexOf("STAFF_ADMIN_A"), hexOf("STAFF_ADMIN_B")]).toEqual(
      STAFF_TAG_STYLE.admin.colors,
    );
  });
});
