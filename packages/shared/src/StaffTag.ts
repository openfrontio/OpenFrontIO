import { z } from "zod";

// The staff roles the API shows (lowest first). The API maps the admin panel
// role to one of these; null means not staff. Append new roles last: the wire
// encodes them by index (zbin enum), and the map name pass packs index + 1.
// "of_team" is the root panel role, shown as [OF TEAM].
export const STAFF_ROLES = [
  "jr_mod",
  "mod",
  "lead_mod",
  "admin",
  "of_team",
] as const;

export const StaffRoleSchema = z.enum(STAFF_ROLES);

export type StaffRole = z.infer<typeof StaffRoleSchema>;

export type StaffTagStyle = {
  // translateText key for the bracketed tag text (without the brackets).
  textKey: string;
  // One colour, or the two ends of a left-to-right gradient.
  colors: [string] | [string, string];
};

// Display only: the tag is drawn where the clan tag would be. The real clan
// still decides teams and grouping.
export const STAFF_TAG_STYLE: Record<StaffRole, StaffTagStyle> = {
  jr_mod: { textKey: "staff_tag.jr_mod", colors: ["#ff8000"] },
  mod: { textKey: "staff_tag.mod", colors: ["#e47f37"] },
  lead_mod: { textKey: "staff_tag.lead_mod", colors: ["#ffba26", "#ff0044"] },
  admin: { textKey: "staff_tag.admin", colors: ["#00f1ff", "#8d00ff"] },
  // White to the OpenFront logo's lighter blue.
  of_team: { textKey: "staff_tag.of_team", colors: ["#ffffff", "#0084d1"] },
};

/**
 * The staff tag an account shows: its role (from /users/@me), unless the
 * player turned the tag off (showStaffTag false).
 */
export function shownStaffRole(
  player:
    | {
        staffRole?: StaffRole | null;
        showStaffTag?: boolean | null;
      }
    | null
    | undefined,
): StaffRole | null {
  if (!player || player.showStaffTag === false) return null;
  return player.staffRole ?? null;
}
