/**
 * The controls the editor's panels share, in the in-game HUD's style.
 */

import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { hudSwitch } from "../../hud/HudModal";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-aquarius";

/** A panel's ordinary button. Pressed, it's the one in use. */
export const BUTTON = `min-h-8 rounded-lg bg-white/10 px-3 py-1 transition-colors hover:bg-white/15 disabled:opacity-50 aria-pressed:bg-malibu-blue ${FOCUS}`;
/** Removes something: red text, not a red button. */
export const DANGER_BUTTON = `self-start rounded-sm text-red-400 hover:text-red-300 hover:underline ${FOCUS}`;
/** A button of the top bar. */
export const BAR_BUTTON = `inline-flex h-9 shrink-0 items-center rounded-lg bg-white/10 px-3 transition-colors hover:bg-white/15 disabled:opacity-50 lg:px-4 ${FOCUS}`;
/** The top bar's one highlighted button. */
export const BAR_BUTTON_MAIN = `inline-flex h-9 shrink-0 items-center rounded-lg bg-malibu-blue px-3 font-semibold transition-colors hover:bg-aquarius disabled:opacity-50 lg:px-4 ${FOCUS}`;

export const INPUT =
  "h-8 min-w-0 rounded-lg border border-white/10 bg-black/40 px-2 text-white focus:border-aquarius focus:outline-none disabled:opacity-50";

/** A window over the map, opened from the top bar, beside the panel. */
export const POPOVER =
  "hud-modal absolute top-16 right-2 z-10 flex max-h-[calc(100dvh-5rem)] flex-col gap-3 overflow-y-auto p-4 text-sm md:right-[20.75rem]";

/** A control with its label before it. */
export const field = (
  label: string,
  control: TemplateResult,
): TemplateResult => html`
  <label class="grid grid-cols-[6rem_1fr] items-center gap-2">
    <span class="text-white/80">${label}</span>
    ${control}
  </label>
`;

/**
 * A setting that is on or off. Relative, so the hidden checkbox stays in the
 * row when the list around it scrolls.
 */
export const switchRow = (
  label: string,
  checked: boolean,
  onChange: (checked: boolean) => void,
  title?: string,
): TemplateResult => html`
  <label
    class="relative flex min-h-6 cursor-pointer items-center justify-between gap-2 rounded-sm has-focus-visible:outline-2 has-focus-visible:outline-aquarius"
    title=${title ?? nothing}
  >
    <span class="min-w-0 truncate text-white/80" title=${label}>${label}</span>
    <input
      type="checkbox"
      class="sr-only"
      .checked=${live(checked)}
      @change=${(e: Event) => onChange((e.target as HTMLInputElement).checked)}
    />
    <span class="flex shrink-0">${hudSwitch(checked)}</span>
  </label>
`;

const NOTE_TONES = {
  info: "text-white/60",
  warning: "rounded-lg bg-amber-400/10 px-3 py-2 text-amber-200",
  problem: "rounded-lg bg-red-500/15 px-3 py-2 text-red-300",
} as const;

/** A line of help, or why something needs attention. */
export const note = (
  text: string,
  tone: keyof typeof NOTE_TONES = "info",
): TemplateResult =>
  html`<p
    class="text-[13px] leading-4.5 ${NOTE_TONES[tone]}"
    role=${tone === "info" ? nothing : "status"}
  >
    ${text}
  </p>`;
