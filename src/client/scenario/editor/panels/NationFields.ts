/**
 * A nation's name and flag, which both nation lists edit.
 */

import { html } from "lit";
import { live } from "lit/directives/live.js";
import Countries from "resources/countries.json" with { type: "json" };
import { translateText } from "../../../Utils";
import { field, INPUT } from "../EditorControls";
import type { MapNationFields } from "../EditorTools";
import "./FlagPicker";

/** The flags a nation can take, as the flag picker lists them. */
export const FLAGS = Countries.filter(
  (c) => c.code !== "xx" && c.restricted !== true,
);

/** A nation's name and flag inputs, which `set` changes. */
export function renderNameAndFlag(
  n: { name: string; flag: string | null },
  set: (fields: MapNationFields) => void,
) {
  const flags =
    n.flag === null || FLAGS.some((c) => c.code === n.flag)
      ? FLAGS
      : [{ code: n.flag, name: n.flag }, ...FLAGS];
  const flag = translateText("scenario_editor.flag");
  return html`
    ${field(
      translateText("scenario_editor.name"),
      html`<input
        class=${INPUT}
        maxlength="64"
        .value=${live(n.name)}
        @change=${(e: Event) =>
          set({ name: (e.target as HTMLInputElement).value.trim() })}
      />`,
    )}
    <div class="grid grid-cols-[6rem_1fr] items-start gap-2">
      <span class="flex h-8 items-center text-white/80">${flag}</span>
      <flag-picker
        class="block min-w-0"
        .label=${flag}
        .value=${n.flag}
        .flags=${flags}
        .onPick=${(code: string | null) => set({ flag: code })}
      ></flag-picker>
    </div>
  `;
}
