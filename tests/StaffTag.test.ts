import {
  STAFF_ROLES,
  STAFF_TAG_STYLE,
  StaffRoleSchema,
} from "@openfront/shared/StaffTag";
import en from "../resources/lang/en.json";

describe("STAFF_TAG_STYLE", () => {
  it("lists the roles lowest first, in wire order", () => {
    expect(STAFF_ROLES).toEqual([
      "jr_mod",
      "mod",
      "lead_mod",
      "admin",
      "of_team",
    ]);
  });

  it("has the agreed keys and colours", () => {
    expect(STAFF_TAG_STYLE).toEqual({
      jr_mod: { textKey: "staff_tag.jr_mod", colors: ["#ff8000"] },
      mod: { textKey: "staff_tag.mod", colors: ["#e47f37"] },
      lead_mod: {
        textKey: "staff_tag.lead_mod",
        colors: ["#ffba26", "#ff0044"],
      },
      admin: { textKey: "staff_tag.admin", colors: ["#00f1ff", "#8d00ff"] },
      of_team: {
        textKey: "staff_tag.of_team",
        colors: ["#ffffff", "#0084d1"],
      },
    });
  });

  it("has an English text for every role", () => {
    expect((en as any).staff_tag).toEqual({
      jr_mod: "JR MOD",
      mod: "MOD",
      lead_mod: "LEAD MOD",
      admin: "CM",
      of_team: "OF TEAM",
    });
  });

  it("rejects a role it doesn't know", () => {
    expect(StaffRoleSchema.safeParse("root").success).toBe(false);
  });
});
