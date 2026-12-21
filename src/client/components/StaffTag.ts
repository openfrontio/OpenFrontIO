import { STAFF_TAG_STYLE, type StaffRole } from "@openfront/shared/StaffTag";
import { html, TemplateResult } from "lit";
import { translateText } from "../Translate";

/** The staff tag as text, in brackets like a clan tag: `[MOD]`. */
export function staffTagText(role: StaffRole): string {
  return `[${translateText(STAFF_TAG_STYLE[role].textKey)}]`;
}

// Inline style for a role's colour: one colour, or gradient text.
function staffTagStyle(role: StaffRole): string {
  const colors = STAFF_TAG_STYLE[role].colors;
  if (colors.length === 1) return `color: ${colors[0]}`;
  return (
    `background-image: linear-gradient(90deg, ${colors[0]}, ${colors[1]}); ` +
    "-webkit-background-clip: text; background-clip: text; " +
    "color: transparent"
  );
}

/**
 * The staff tag, drawn where the clan tag goes (see clanTemplate): bracketed,
 * in the role's colour or gradient. The name beside it keeps its own colour.
 * `compact` keeps it on the name's line. `sizeClass` sets the type size; ""
 * takes the surrounding text's (a lobby row).
 */
export function staffTagTemplate(
  role: StaffRole,
  compact: boolean,
  sizeClass = "text-sm",
): TemplateResult {
  return html`<span
    data-staff-tag=${role}
    class="font-black tracking-wider ${
      compact ? "shrink-0" : "block w-fit"
    } ${sizeClass}"
    style=${staffTagStyle(role)}
    >${staffTagText(role)}</span
  >`;
}
