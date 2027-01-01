/**
 * Effect Editor — the debug GUI folder for tuning cosmetic effects live in
 * a running game. Each sub-folder edits one effect slot (trails, structures,
 * warship, train, railroad, nuke explosion) in the catalog's own attribute
 * shape; enabling a slot overrides the local player's equipped effect of that
 * type via WebGLFrameBuilder.setEffectOverride, so the result shows on your
 * own units / bombs / rails (client-side rendering only — nobody else sees
 * it). "Copy catalog JSON" puts a paste-ready entry on the clipboard.
 */

import {
  EFFECT_TYPES,
  type EffectAttributesFor,
  type EffectType,
  NUKE_EXPLOSION_TYPES,
} from "@openfront/shared/CosmeticSchemas";
import { perBomb } from "@openfront/shared/EffectSettings";
import type GUI from "lil-gui";
import type { Controller } from "lil-gui";
import {
  catalogSnippet,
  defaultSlotState,
  EFFECT_EDITOR_TYPES,
  type EffectSlotState,
  maxColorsFor,
  settingsFor,
  slotAttributes,
  styleValues,
} from "./EffectEditorState";
import { saveExplosionCardSheet } from "./ExplosionCardSheet";

export interface EffectEditorHooks {
  setOverride<T extends EffectType>(
    effectType: T,
    attrs: EffectAttributesFor<T> | null,
  ): void;
}

const SLOT_LABELS: Record<EffectType, string> = {
  transportShipTrail: "Transport Ship Trail",
  nukeTrail: "Nuke Trail",
  structures: "Structures",
  warship: "Warship",
  train: "Train",
  railroad: "Railroad",
  nukeExplosion: "Nuke Explosion",
};

/**
 * Populate `gui` (the "Effect Editor" folder) with one sub-folder per effect
 * slot. Returns a function that disables every slot (clearing its override)
 * — call it before the panel is destroyed so no override outlives the GUI.
 */
export function buildEffectEditor(
  gui: GUI,
  hooks: EffectEditorHooks,
): () => void {
  const slots: { effectType: EffectType; state: EffectSlotState }[] = [];

  for (const effectType of EFFECT_TYPES) {
    const state = defaultSlotState(effectType);
    slots.push({ effectType, state });
    const folder = gui.addFolder(SLOT_LABELS[effectType]);
    const colorCtrls: Controller[] = [];
    let settingsFolder: GUI | undefined;

    const apply = () => {
      const attrs = state.enabled ? slotAttributes(effectType, state) : null;
      if (state.enabled && !attrs) {
        console.warn(`Effect editor: ${effectType} attributes are invalid`);
      }
      hooks.setOverride(effectType, attrs);
    };
    // Rebuilt on a type or bomb change: each has its own values and ranges.
    const buildSettings = () => {
      const target = settingsFolder!;
      for (const ctrl of [...target.controllers]) ctrl.destroy();
      const values = styleValues(effectType, state);
      for (const setting of settingsFor(
        effectType,
        state.type,
        state.nukeType,
      )) {
        target
          .add(
            values,
            setting.key,
            perBomb(setting.min, state.nukeType),
            perBomb(setting.max, state.nukeType),
            setting.step,
          )
          .name(setting.label)
          .onChange(apply);
      }
    };
    const showColors = () => {
      colorCtrls.forEach((ctrl, i) => ctrl.show(i < state.colorCount));
    };

    folder.add(state, "enabled").name("Enabled").onChange(apply);
    folder
      .add(state, "type", [...EFFECT_EDITOR_TYPES[effectType]])
      .name("Type")
      .onChange(() => {
        buildSettings();
        apply();
      });
    if (effectType === "nukeExplosion") {
      folder
        .add(state, "nukeType", [...NUKE_EXPLOSION_TYPES])
        .name("Bomb")
        .onChange(() => {
          buildSettings();
          apply();
        });
    }
    settingsFolder = folder.addFolder("Settings");
    folder
      .add(state, "colorCount", 0, maxColorsFor(effectType), 1)
      .name("Colors")
      .onChange(() => {
        showColors();
        apply();
      });
    for (let i = 0; i < maxColorsFor(effectType); i++) {
      colorCtrls.push(
        folder
          .addColor(
            state.colors as unknown as Record<string, string>,
            String(i),
          )
          .name(`Color ${i}`)
          .onChange(apply),
      );
    }
    folder
      .add(
        {
          copy: () => {
            const snippet = catalogSnippet(effectType, state);
            if (snippet) void navigator.clipboard.writeText(snippet);
            else console.warn(`Effect editor: ${effectType} is invalid`);
          },
        },
        "copy",
      )
      .name("Copy catalog JSON");
    if (effectType === "nukeExplosion") {
      folder
        .add(
          {
            save: () => {
              saveExplosionCardSheet().catch((e) =>
                console.error("Effect editor: card pictures not saved:", e),
              );
            },
          },
          "save",
        )
        .name("Save card pictures");
    }

    buildSettings();
    showColors();
    folder.close();
  }

  const disableAll = () => {
    for (const { effectType, state } of slots) {
      if (!state.enabled) continue;
      state.enabled = false;
      hooks.setOverride(effectType, null);
    }
    gui.controllersRecursive().forEach((c) => c.updateDisplay());
  };
  gui.add({ disableAll }, "disableAll").name("Disable All");
  return disableAll;
}
