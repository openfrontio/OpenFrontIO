/**
 * A nation in either tab's list: its flag and name, and the picked one's
 * fields under them.
 */

import { html, nothing, type TemplateResult } from "lit";
import { flagUrl } from "../../FlagUrl";

/** A nation's flag; a blank of the same width for one without a usable one. */
export const nationFlag = (flag: string | null): TemplateResult => {
  const url = flagUrl(flag);
  return url === null
    ? html`<span class="h-3 w-4.5 shrink-0" aria-hidden="true"></span>`
    : html`<img
        class="h-3 w-4.5 shrink-0 rounded-xs object-cover"
        src=${url}
        alt=""
        loading="lazy"
      />`;
};

export function nationRow(props: {
  name: string;
  flag: string | null;
  /** The colour the map draws its land in; left out on the Terrain tab. */
  color?: string | null;
  picked: boolean;
  /** Shown at the end of the row. */
  aside: TemplateResult | typeof nothing;
  onPick: () => void;
  /** The picked one's fields. */
  fields: () => TemplateResult;
}): TemplateResult {
  const { picked } = props;
  return html`<li
    class="rounded-lg ${picked ? "bg-malibu-blue/20 ring-1 ring-aquarius/60 ring-inset" : ""}"
    ?data-picked-nation=${picked}
  >
    <div class="flex items-center">
      <button
        class="flex h-8.5 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 text-left transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-aquarius"
        aria-pressed=${picked}
        title=${props.name}
        @click=${props.onPick}
      >
        ${
          props.color === undefined
            ? nothing
            : html`<span
                class="size-3 shrink-0 rounded-xs bg-white/20"
                style=${props.color === null ? nothing : `background: ${props.color}`}
                aria-hidden="true"
              ></span>`
        }
        ${nationFlag(props.flag)}
        <span class="min-w-0 truncate">${props.name}</span>
      </button>
      <span class="shrink-0 px-2 text-xs text-white/60 tabular-nums"
        >${props.aside}</span
      >
    </div>
    ${
      picked
        ? html`<div class="flex flex-col gap-2 px-3 pt-1 pb-3">
            ${props.fields()}
          </div>`
        : nothing
    }
  </li>`;
}

/** Why a nation in the list needs attention. */
export const nationTag = (text: string): TemplateResult =>
  html`<span class="text-amber-300">${text}</span>`;
