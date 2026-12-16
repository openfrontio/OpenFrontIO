/**
 * A nation's name and flag, which both nation lists edit.
 */

import { html } from "lit";
import { live } from "lit/directives/live.js";
import Countries from "resources/countries.json" with { type: "json" };
import { styledSelect } from "../../../components/ui/StyledSelect";
import { translateText } from "../../../Utils";
import { field, INPUT } from "../EditorControls";
import type { MapNationFields } from "../EditorTools";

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
    ${field(
      flag,
      styledSelect({
        ariaLabel: flag,
        value: n.flag ?? "",
        options: [
          { value: "", label: translateText("scenario_editor.no_flag") },
          ...flags.map((c) => ({ value: c.code, label: c.name })),
        ],
        onChange: (code) => set({ flag: code || null }),
      }),
    )}
  `;
}
