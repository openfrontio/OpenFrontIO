/**
 * A nation's name and flag, which both nation lists edit.
 */

import { html } from "lit";
import { live } from "lit/directives/live.js";
import Countries from "resources/countries.json" with { type: "json" };
import { translateText } from "../../../Utils";
import type { ScenarioEditor } from "../../ScenarioEditor";
import type { MapNationFields } from "../EditorTools";

/** The flags a nation can take, as the flag picker lists them. */
export const FLAGS = Countries.filter(
  (c) => c.code !== "xx" && c.restricted !== true,
);

/** A nation's name and flag inputs, which `set` changes. */
export function renderNameAndFlag(
  ed: ScenarioEditor,
  n: { name: string; flag: string | null },
  set: (fields: MapNationFields) => void,
) {
  const input = "rounded bg-zinc-800 px-2 py-1 text-white";
  const flags =
    n.flag === null || FLAGS.some((c) => c.code === n.flag)
      ? FLAGS
      : [{ code: n.flag, name: n.flag }, ...FLAGS];
  return html`
    <label class="flex flex-col gap-1">
      ${translateText("scenario_editor.name")}
      <input
        class=${input}
        maxlength="64"
        .value=${live(n.name)}
        @change=${(e: Event) =>
          set({ name: (e.target as HTMLInputElement).value.trim() })}
      />
    </label>
    <label class="flex flex-col gap-1">
      ${translateText("scenario_editor.flag")}
      <select
        class=${input}
        @change=${(e: Event) =>
          set({ flag: (e.target as HTMLSelectElement).value || null })}
      >
        <option value="" .selected=${n.flag === null}>
          ${translateText("scenario_editor.no_flag")}
        </option>
        ${flags.map(
          (c) =>
            html`<option value=${c.code} .selected=${c.code === n.flag}>
              ${c.name}
            </option>`,
        )}
      </select>
    </label>
  `;
}
