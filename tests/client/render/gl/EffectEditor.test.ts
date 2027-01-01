import {
  type NukeExplosionType,
  NUKE_EXPLOSION_TYPES,
} from "@openfront/shared/CosmeticSchemas";
import {
  effectStyle,
  NEW_EXPLOSION_STYLES,
  offersBomb,
  perBomb,
} from "@openfront/shared/EffectSettings";
import GUI from "lil-gui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildEffectEditor } from "../../../../src/client/render/gl/debug/EffectEditor";
import { saveExplosionCardSheet } from "../../../../src/client/render/gl/debug/ExplosionCardSheet";

vi.mock("../../../../src/client/render/gl/debug/ExplosionCardSheet", () => ({
  saveExplosionCardSheet: vi.fn(async () => {}),
}));

/** The explosion's part of a real panel, and what it last put in the game. */
function openEditor() {
  const setOverride = vi.fn();
  const gui = new GUI({ autoPlace: false });
  buildEffectEditor(gui, { setOverride });
  const folder = gui.folders.find((f) => f._title === "Nuke Explosion")!;
  const set = (name: string, value: unknown) =>
    folder.controllers.find((c) => c._name === name)!.setValue(value);
  return { set, folder, shown: () => setOverride.mock.lastCall![1] };
}

describe("the effect editor", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
  });

  const offered = NEW_EXPLOSION_STYLES.flatMap((type) =>
    NUKE_EXPLOSION_TYPES.filter((bomb) =>
      offersBomb(effectStyle("nukeExplosion", type)!, bomb),
    ).map((bomb): [string, NukeExplosionType] => [type, bomb]),
  );

  it("saves the card pictures from the explosion's folder", () => {
    const { folder } = openEditor();
    const save = folder.controllers.find(
      (c) => c._name === "Save card pictures",
    )!;
    save.domElement.querySelector("button")!.click();
    expect(saveExplosionCardSheet).toHaveBeenCalledOnce();
  });

  it("logs why the card pictures could not be saved", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const why = new Error("no WebGL");
    vi.mocked(saveExplosionCardSheet).mockRejectedValueOnce(why);
    const { folder } = openEditor();
    folder.controllers
      .find((c) => c._name === "Save card pictures")!
      .domElement.querySelector("button")!
      .click();
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith(expect.any(String), why),
    );
    error.mockRestore();
  });

  // Whorl's curl starts at 2.18 on a slider that goes in steps of 0.05.
  it.each(offered)("keeps the exact defaults of %s, %s", (type, bomb) => {
    const { set, folder, shown } = openEditor();
    set("Bomb", bomb);
    set("Type", type);
    set("Enabled", true);
    const sliders = folder.folders[0].controllers;
    const settings = effectStyle("nukeExplosion", type)!.settings.filter((s) =>
      offersBomb(s, bomb),
    );
    expect(sliders.map((c) => c._name)).toEqual(settings.map((s) => s.label));
    // Looking at a value, or changing something else, doesn't round it.
    for (const slider of sliders) {
      const input = slider.domElement.querySelector("input")!;
      input.dispatchEvent(new Event("focus"));
      input.dispatchEvent(new Event("blur"));
    }
    set("Colors", 3);
    expect(shown()).toMatchObject(
      Object.fromEntries(
        settings.map((s) => [s.key, perBomb(s.default, bomb)]),
      ),
    );
  });
});
