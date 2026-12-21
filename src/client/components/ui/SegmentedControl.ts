import { html, type TemplateResult } from "lit";

export interface SegmentedControlProps<T> {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
}

/** A row of joined buttons that picks one of a few options. */
export const segmentedControl = <T>({
  options,
  value,
  onChange,
  ariaLabel,
}: SegmentedControlProps<T>): TemplateResult => html`
  <div
    class="flex rounded-lg bg-black/30 p-1"
    role="group"
    aria-label=${ariaLabel}
  >
    ${options.map(
      (option) =>
        html`<button
          type="button"
          class="min-h-7 min-w-0 flex-1 rounded-sm px-1 leading-4 text-white/60 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-aquarius aria-pressed:bg-white/15 aria-pressed:text-white"
          aria-pressed=${option.value === value}
          @click=${() => onChange(option.value)}
        >
          ${option.label}
        </button>`,
    )}
  </div>
`;
