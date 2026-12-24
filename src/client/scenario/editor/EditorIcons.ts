/**
 * The icons of the editor's tools, undo and redo, and the map menu.
 */

import "../../components/OfIcon";
import { type TemplateResult, html, svg } from "lit";
import type { Tool } from "./EditorTools";

export const icon = (paths: TemplateResult) =>
  html`<svg
    viewBox="0 0 24 24"
    class="size-5"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    ${paths}
  </svg>`;

export const NATIONS_ICON = icon(
  svg`<path d="M5 21V4" /><path d="M5 4h11l-2 4 2 4H5" />`,
);

export const TOOL_ICONS: Record<Tool, TemplateResult> = {
  terrain: icon(
    svg`<path d="M18 3l3 3-9 9-3-3z" /><path d="M9 12c-3 0-5 2-5 5 0 1-1 2-2 2 2 2 7 2 9-1 1-1 1-3 1-3" />`,
  ),
  select: icon(
    svg`<rect x="4" y="4" width="16" height="16" stroke-dasharray="3 2" />`,
  ),
  territory: NATIONS_ICON,
  units: html`<of-icon name="warship" size="20"></of-icon>`,
  spawn: NATIONS_ICON,
};

export const UNDO_ICON = icon(
  svg`<path d="M9 14L4 9l5-5" /><path d="M4 9h11a5 5 0 010 10h-3" />`,
);

export const REDO_ICON = icon(
  svg`<path d="M15 14l5-5-5-5" /><path d="M20 9H9a5 5 0 000 10h3" />`,
);

export const MAP_ICON = icon(
  svg`<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Z" /><path d="M9 4v14" /><path d="M15 6v14" />`,
);
