/**
 * The dialog that asks what to publish the next version as, takes its
 * description, and lists what to fix first.
 */

import { html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import "../../../components/OfIcon";
import { desktopWorkshop } from "../../../DesktopShell";
import { translateText } from "../../../Utils";
import { MAX_DESCRIPTION } from "../../DocumentEditor";
import { type PublishCheck, publishChecks } from "../../PublishChecks";
import type { ScenarioEditor } from "../../ScenarioEditor";
import { BAR_BUTTON, BAR_BUTTON_MAIN } from "../EditorControls";
import { publish, publishKinds } from "../EditorPublish";

/** What to publish the next version as, and whether to the Workshop too. */
export function renderPublishDialog(ed: ScenarioEditor) {
  const kind = (
    checked: boolean,
    set: (checked: boolean) => void,
    label: string,
    hint: string,
  ) => html`
    <label class="flex items-start gap-3">
      <input
        type="checkbox"
        class="mt-1 accent-malibu-blue"
        .checked=${live(checked)}
        @change=${(e: Event) => set((e.target as HTMLInputElement).checked)}
      />
      <span>
        <span class="font-semibold">${translateText(label)}</span>
        <span class="block text-white/60">${translateText(hint)}</span>
      </span>
    </label>
  `;
  const doc = ed.doc!;
  const kinds = publishKinds(ed);
  // The description as typed: the check on it goes as soon as there is one,
  // not as the field is left, which would move Publish from under the press.
  const typed = ed.typedDescription ?? doc.meta.description;
  const checks =
    kinds.length === 0
      ? []
      : publishChecks(
          { ...doc, meta: { ...doc.meta, description: typed } },
          kinds,
          ed.landless(),
        );
  const blocked = kinds.length === 0 || checks.some((c) => c.blocks);
  const description = translateText("scenario_editor.description");
  return html`
    <div
      class="absolute inset-0 z-10 flex items-center justify-center bg-black/60"
      @pointerdown=${(e: Event) => {
        ed.pressedBeside = e.target === e.currentTarget;
      }}
      @click=${(e: Event) => {
        // Not a drag out of the description, whose click lands here too.
        if (e.target === e.currentTarget && ed.pressedBeside) {
          ed.closePublishDialog();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="scenario-editor-publish-title"
        class="flex max-h-[calc(100%-2rem)] w-[26rem] max-w-[calc(100%-2rem)] flex-col gap-4 overflow-y-auto hud-modal p-6 text-sm"
      >
        <h2
          id="scenario-editor-publish-title"
          class="text-lg leading-6 font-semibold break-words"
        >
          ${translateText("scenario_editor.publish_title", {
            name: doc.meta.name,
          })}
        </h2>
        ${kind(
          ed.publishScenario,
          (c) => (ed.publishScenario = c),
          "scenario_editor.publish_scenario",
          "scenario_editor.publish_scenario_hint",
        )}
        ${kind(
          ed.publishMap,
          (c) => (ed.publishMap = c),
          "scenario_editor.publish_map",
          "scenario_editor.publish_map_hint",
        )}
        ${
          desktopWorkshop() !== null
            ? html`<label class="flex items-center gap-3">
                <input
                  type="checkbox"
                  class="accent-malibu-blue"
                  .checked=${live(ed.alsoWorkshop)}
                  @change=${(e: Event) =>
                    (ed.alsoWorkshop = (e.target as HTMLInputElement).checked)}
                />
                ${translateText("scenario_editor.publish_workshop")}
              </label>`
            : nothing
        }
        <label class="flex flex-col gap-1.5">
          <span class="font-semibold">${description}</span>
          <textarea
            class="max-h-60 min-h-18 rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-white placeholder-white/50 focus:border-aquarius focus:outline-none"
            maxlength=${MAX_DESCRIPTION}
            placeholder=${translateText("scenario_editor.description_hint")}
            ?disabled=${ed.starting}
            data-description
            .value=${live(typed)}
            @input=${(e: Event) =>
              (ed.typedDescription = (e.target as HTMLTextAreaElement).value)}
            @change=${() => ed.keepDescription()}
          ></textarea>
        </label>
        ${
          checks.length === 0
            ? nothing
            : html`<ul class="flex flex-col gap-2" data-publish-checks>
                ${checks.map((c) => renderCheck(ed, c))}
              </ul>`
        }
        ${
          ed.published
            ? nothing
            : html`<p class="text-[13px] leading-4.5 text-white/60">
                ${translateText("scenario_editor.publish_final")}
              </p>`
        }
        <div class="flex justify-end gap-2">
          <button class=${BAR_BUTTON} @click=${() => ed.closePublishDialog()}>
            ${translateText("common.cancel")}
          </button>
          <button
            class=${BAR_BUTTON_MAIN}
            ?disabled=${ed.starting || blocked}
            @click=${() => void publish(ed)}
          >
            ${translateText("scenario_editor.publish")}
          </button>
        </div>
      </div>
    </div>
  `;
}

const CHECK_TEXT: Record<PublishCheck["type"], string> = {
  no_playable: "scenario_editor.check_no_playable",
  map_name: "scenario_editor.map_name_invalid",
  map_no_land: "scenario_editor.check_map_no_land",
  no_spawn: "scenario_editor.check_no_spawn",
  nations_differ: "scenario_editor.map_nations_mismatch",
  no_land: "scenario_editor.check_no_land",
  no_description: "scenario_editor.check_no_description",
};

/** How many nations a check names before it only counts the rest. */
const MAX_NAMES = 3;

/**
 * Something to fix, in red if it blocks publishing, with a button that goes
 * to where it's fixed.
 */
function renderCheck(ed: ScenarioEditor, check: PublishCheck) {
  const ids = "nations" in check ? check.nations : [];
  // A nation and a map nation can have the same id.
  const all = check.type === "no_spawn" ? ed.doc!.mapNations : ed.doc!.nations;
  const names = ids
    .slice(0, MAX_NAMES)
    .map((id) => all.find((n) => n.id === id)?.name ?? "")
    .join(", ");
  const fix = fixFor(ed, check);
  return html`<li
    class="flex items-center gap-3 rounded-lg px-3 py-2 ${
      check.blocks
        ? "bg-red-500/15 text-red-200"
        : "bg-amber-400/10 text-amber-200"
    }"
    data-check=${check.type}
  >
    <of-icon class="shrink-0" name="warning" size="16"></of-icon>
    <span class="min-w-0 flex-1 text-[13px] leading-4.5">
      ${translateText(CHECK_TEXT[check.type], {
        count: ids.length,
        names: ids.length > MAX_NAMES ? `${names}…` : names,
      })}
    </span>
    ${
      fix === null
        ? nothing
        : html`<button
            class="shrink-0 rounded-sm text-aquarius hover:underline focus-visible:outline-2 focus-visible:outline-aquarius"
            data-fix
            @click=${fix}
          >
            ${translateText("scenario_editor.check_fix")}
          </button>`
    }
  </li>`;
}

/** Goes to where a check is fixed; null when that is in the dialog itself. */
function fixFor(ed: ScenarioEditor, check: PublishCheck): (() => void) | null {
  switch (check.type) {
    case "no_description":
      return null;
    case "map_name":
      // The bar's name field; a published scenario keeps its name.
      if (ed.published) return null;
      return () => {
        ed.closePublishDialog();
        void ed.startRename();
      };
    case "no_playable":
    case "no_land":
      return () => {
        ed.closePublishDialog();
        ed.showTool("scenario", "territory");
        const id =
          check.type === "no_land" ? check.nations[0] : ed.doc!.nations[0]?.id;
        if (id !== undefined) ed.pickNation(id);
        void ed.showPickedNation();
      };
    case "no_spawn":
      return () => {
        ed.closePublishDialog();
        ed.showTool("terrain", "spawn");
        ed.pickMapNation(check.nations[0]);
        ed.placingSpawn = true;
        void ed.showPickedNation();
      };
    case "nations_differ":
      return () => {
        ed.closePublishDialog();
        ed.showTool("terrain", "spawn");
      };
    case "map_no_land":
      return () => {
        ed.closePublishDialog();
        ed.showTool("terrain", "terrain");
      };
  }
}
