import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";

export interface HudSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  onInput: (value: number) => void;
  title?: string;
  /** A CSS background for the whole track, in place of the filled line. */
  track?: string;
}

/**
 * A slider in the HUD's style, its label and value above it. The track is
 * inset by half the thumb (1rem, hud-range), so it ends under the thumb's
 * centre.
 */
export const hudSlider = ({
  label,
  value,
  min,
  max,
  onInput,
  title,
  track,
}: HudSliderProps): TemplateResult => {
  const percent = ((value - min) / (max - min)) * 100;
  return html`
    <label class="block" title=${title ?? nothing}>
      <span class="flex justify-between gap-2">
        <span class="text-white/80">${label}</span>
        <span class="tabular-nums" aria-hidden="true">${value}</span>
      </span>
      <span class="relative mt-1 block h-5">
        ${
          track === undefined
            ? html`<span
                class="absolute inset-x-2 top-1/2 h-1 -translate-y-1/2 rounded-full bg-white/15"
                ><span
                  class="block h-full rounded-full bg-aquarius"
                  style="width: ${percent}%"
                ></span
              ></span>`
            : html`<span
                class="absolute inset-x-0 top-1/2 h-3.5 -translate-y-1/2 rounded-sm"
                style="background: ${track}"
              ></span>`
        }
        <input
          type="range"
          min=${min}
          max=${max}
          class="hud-range absolute inset-0 h-full w-full cursor-pointer rounded-sm"
          .value=${live(String(value))}
          @input=${(e: Event) =>
            onInput(Number((e.target as HTMLInputElement).value))}
        />
      </span>
    </label>
  `;
};
