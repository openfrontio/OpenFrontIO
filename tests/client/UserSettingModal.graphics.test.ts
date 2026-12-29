import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MapLayer } from "@openfront/engine-api/game/MapFiles";
import "../../src/client/UserSettingModal";
import type { GraphicsPresetTools } from "../../src/client/components/GraphicsPresetTools";
import type { GraphicsSettingsModal } from "../../src/client/components/GraphicsSettingsModal";
import type { UserSettingModal } from "../../src/client/UserSettingModal";
import {
  GRAPHICS_KEY,
  MAP_LAYERS_KEY,
  USER_SETTINGS_CHANGED_EVENT,
  UserSettings,
} from "../../src/client/UserSettings";
import { applyReducedMotion } from "../../src/client/utilities/ReducedMotion";

type TestModal = UserSettingModal & {
  updateComplete: Promise<unknown>;
  activeTab: string;
};

const LAYERS: MapLayer[] = [
  { id: "forest", placement: "land", nukeable: true, alpha: 0.8 },
  { id: "reef", placement: "water" },
];

/**
 * Open the Graphics tab and its dedicated tuning panel. The preset tools
 * remain on the tab, so pass `advanced: false` to test them with the panel closed.
 */
async function mountGraphics(
  wire?: Partial<
    Pick<
      UserSettingModal,
      "mapLayers" | "onLayerVisibilityChange" | "onLayerAlphaChange"
    >
  > & { advanced?: boolean },
): Promise<TestModal> {
  const el = document.createElement("user-setting") as TestModal;
  if (wire?.mapLayers) el.mapLayers = wire.mapLayers;
  if (wire?.onLayerVisibilityChange) {
    el.onLayerVisibilityChange = wire.onLayerVisibilityChange;
  }
  if (wire?.onLayerAlphaChange) {
    el.onLayerAlphaChange = wire.onLayerAlphaChange;
  }
  document.body.appendChild(el);
  el.open({ tab: "graphics" });
  await el.updateComplete;
  if (wire?.advanced !== false) {
    el.querySelector<HTMLButtonElement>("[data-open-graphics-panel]")!.click();
    await graphicsPanel(el).updateComplete;
  }
  await el.updateComplete;
  // The advanced body is a child component with its own update cycle, and the
  // modal only hands it the map layers once it exists.
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  return el;
}

function graphicsPanel(el: TestModal): GraphicsSettingsModal {
  const panel = el.querySelector<GraphicsSettingsModal>(
    "graphics-settings-modal",
  )!;
  expect(panel.isOpen()).toBe(true);
  return panel;
}

function control(el: TestModal, id: string): Element {
  const found = el.querySelector(`#${id}`);
  expect(found, `missing control #${id}`).not.toBeNull();
  return found!;
}

function slide(el: TestModal, id: string, value: number) {
  control(el, id).dispatchEvent(
    new CustomEvent("change", { detail: { value }, bubbles: true }),
  );
}

function pickColor(el: TestModal, id: string, value: string) {
  control(el, id).dispatchEvent(
    new CustomEvent("change", { detail: { value }, bubbles: true }),
  );
}

function flip(el: TestModal, id: string) {
  control(el, id).dispatchEvent(new Event("change", { bubbles: true }));
}

function overrides() {
  return new UserSettings().graphicsOverrides();
}

/**
 * UserSettings caches reads in a static map, so clearing localStorage alone
 * leaves the previous test's graphics state visible. Write both keys back to
 * empty through the public API instead. Storing "{}" for presets also marks
 * the legacy migration as done, so it cannot fire mid-test.
 */
function resetGraphicsSettings() {
  localStorage.clear();
  const settings = new UserSettings();
  settings.setGraphicsOverrides({});
  settings.setGraphicsPresets({});
  settings.removeCached(MAP_LAYERS_KEY);
}

describe("Graphics tab: advanced options in the graphics panel", () => {
  beforeEach(resetGraphicsSettings);

  it("offers everyone, my team, only me and nobody, and persists the selection", async () => {
    const el = await mountGraphics();
    const select = control(el, "cosmetics-show-from-select") as HTMLElement & {
      options: { value: string }[];
      value: string;
    };
    expect(select.options.map(({ value }) => value)).toEqual([
      "everyone",
      "teammates",
      "self",
      "none",
    ]);
    select.dispatchEvent(
      new CustomEvent("change", { detail: { value: "none" }, bubbles: true }),
    );
    expect(overrides().cosmetics?.showFrom).toBe("none");
    expect(
      JSON.parse(localStorage.getItem(GRAPHICS_KEY)!).cosmetics.showFrom,
    ).toBe("none");
    el.remove();
    const reopened = await mountGraphics();
    expect(
      (control(reopened, "cosmetics-show-from-select") as typeof select).value,
    ).toBe("none");
    expect(
      control(reopened, "cosmetics-territorySkins-toggle").hasAttribute(
        "disabled",
      ),
    ).toBe(true);
  });

  it("allows switching from nobody back to my team", async () => {
    new UserSettings().setGraphicsOverrides({
      cosmetics: { showFrom: "none" },
    });
    const el = await mountGraphics();
    const select = control(el, "cosmetics-show-from-select") as HTMLElement & {
      options: { value: string }[];
      value: string;
    };
    expect(select.value).toBe("none");
    expect(select.options.some(({ value }) => value === "teammates")).toBe(
      true,
    );
    select.dispatchEvent(
      new CustomEvent("change", {
        detail: { value: "teammates" },
        bubbles: true,
      }),
    );
    expect(overrides().cosmetics?.showFrom).toBe("teammates");
  });

  it("renders every advanced control", async () => {
    const el = await mountGraphics();
    for (const id of [
      "ambient-light-slider",
      "unit-glow-slider",
      "name-scale-slider",
      "name-cull-slider",
      "hover-fade-slider",
      "hover-glow-width-slider",
      "hover-glow-alpha-slider",
      "colored-names-toggle",
      "icon-size-slider",
      "classic-icons-toggle",
      "classic-numbers-toggle",
      "structure-dots-toggle",
      "naval-highlight-toggle",
      "highlight-fill-slider",
      "highlight-brighten-slider",
      "highlight-thicken-slider",
      "territory-saturation-slider",
      "territory-alpha-slider",
      "alt-view-fill-alpha-slider",
      "coordinate-grid-opacity-slider",
      "rail-distance-slider",
      "rail-thickness-slider",
      "background-color-picker",
      "ocean-color-picker",
      "sand-color-picker",
      "plains-color-picker",
      "highland-color-picker",
      "mountain-color-picker",
      "nuke-color-picker",
      "special-effects-toggle",
      "fallout-toggle",
      "glow-strength-slider",
      "graphics-reset",
    ]) {
      expect(
        el.querySelector(`#${id}`),
        `missing control #${id}`,
      ).not.toBeNull();
    }
  });

  it("writes each option into the same settings.graphics shape the old modal used", async () => {
    const el = await mountGraphics();
    slide(el, "hud-opacity-slider", 50);
    expect(new UserSettings().hudOpacity()).toBe(0.5);
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--hud-opacity")).toBe("0.5");
    // Glass below 100%: the panels keep their blur.
    const root = document.documentElement;
    expect(root.classList.contains("hud-opaque")).toBe(false);
    slide(el, "hud-opacity-slider", 100);
    expect(root.classList.contains("hud-opaque")).toBe(true);
    slide(el, "hud-opacity-slider", 50);
    expect(root.classList.contains("hud-opaque")).toBe(false);

    // Lighting: both sliders are presented inverted/remapped, so the stored
    // value is not the slider value.
    slide(el, "ambient-light-slider", 10);
    expect(overrides().lighting?.ambient).toBeCloseTo(0.2);
    slide(el, "unit-glow-slider", 10);
    expect(overrides().lighting?.falloffPower).toBeCloseTo(1);

    slide(el, "name-scale-slider", 0.75);
    slide(el, "name-cull-slider", 0.012);
    slide(el, "hover-fade-slider", 0.4);
    slide(el, "hover-glow-width-slider", 2.5);
    slide(el, "hover-glow-alpha-slider", 0.3);
    expect(overrides().name).toMatchObject({
      nameScaleFactor: 0.75,
      cullThreshold: 0.012,
      hoverFadeAlpha: 0.4,
      hoverGlowWidth: 2.5,
      hoverGlowAlpha: 0.3,
    });

    slide(el, "icon-size-slider", 65);
    expect(overrides().structure?.iconSize).toBe(65);

    slide(el, "highlight-fill-slider", 0.42);
    slide(el, "highlight-brighten-slider", 0.21);
    slide(el, "highlight-thicken-slider", 3);
    slide(el, "territory-saturation-slider", 0.55);
    slide(el, "territory-alpha-slider", 0.66);
    slide(el, "coordinate-grid-opacity-slider", 0.11);
    expect(overrides().mapOverlay).toMatchObject({
      highlightFillBrighten: 0.42,
      highlightBrighten: 0.21,
      highlightThicken: 3,
      territorySaturation: 0.55,
      territoryAlpha: 0.66,
      coordinateGridOpacity: 0.11,
    });

    slide(el, "alt-view-fill-alpha-slider", 0.33);
    expect(overrides().altView?.fillAlpha).toBe(0.33);

    // Draw distance is stored inverted: further out = a lower railMinZoom.
    slide(el, "rail-distance-slider", 7);
    slide(el, "rail-thickness-slider", 2.5);
    expect(overrides().railroad).toMatchObject({
      railMinZoom: 3,
      railThickness: 2.5,
    });

    // Glow strength is shown as a percentage and stored 0-1.
    slide(el, "glow-strength-slider", 40);
    expect(overrides().smallPlayerGlow?.strength).toBeCloseTo(0.4);

    pickColor(el, "background-color-picker", "#112233");
    pickColor(el, "ocean-color-picker", "#223344");
    pickColor(el, "sand-color-picker", "#334455");
    pickColor(el, "plains-color-picker", "#445566");
    pickColor(el, "highland-color-picker", "#556677");
    pickColor(el, "mountain-color-picker", "#667788");
    expect(overrides().terrain).toMatchObject({
      backgroundColor: "#112233",
      oceanColor: "#223344",
      sandColor: "#334455",
      plainsColor: "#445566",
      highlandColor: "#556677",
      mountainColor: "#667788",
    });

    pickColor(el, "nuke-color-picker", "#AABBCC");
    expect(overrides().mapOverlay?.staleNukeColor).toBe("#aabbcc");
  });

  it("flips each advanced toggle away from its default", async () => {
    const el = await mountGraphics();

    // Names are black by default, so the toggle turns player color on.
    flip(el, "colored-names-toggle");
    expect(overrides().name?.darkNames).toBe(false);

    flip(el, "classic-icons-toggle");
    flip(el, "classic-numbers-toggle");
    flip(el, "structure-dots-toggle");
    expect(overrides().structure).toMatchObject({
      classicIcons: false,
      classicNumbers: false,
      showDots: false,
    });

    // Off by default, unlike the others.
    flip(el, "naval-highlight-toggle");
    expect(overrides().mapOverlay?.navalHighlight).toBe(true);

    flip(el, "special-effects-toggle");
    flip(el, "fallout-toggle");
    expect(overrides().passEnabled).toMatchObject({
      fx: false,
      fallout: false,
    });
  });

  it("ignores a partial hex, as the old picker did while typing", async () => {
    const el = await mountGraphics();
    pickColor(el, "ocean-color-picker", "#12");
    expect(overrides().terrain?.oceanColor).toBeUndefined();
  });

  it("resets every override from the graphics panel", async () => {
    const el = await mountGraphics();
    slide(el, "territory-alpha-slider", 0.5);
    expect(overrides()).not.toEqual({});

    el.querySelector<HTMLButtonElement>("#graphics-reset")!.click();
    expect(overrides()).toEqual({});
  });
});

describe("Graphics presets: tools on the page and in the panel", () => {
  beforeEach(resetGraphicsSettings);

  function typeInto(el: ParentNode, id: string, value: string) {
    const field = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[id="${id}"]`,
    )!;
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }

  it("offers save, copy and import without expanding Advanced", async () => {
    // Hiding "save the look you just built" behind a disclosure is the kind of
    // control players never find.
    const el = await mountGraphics({ advanced: false });

    expect(el.querySelector("#graphics-preset-name")).not.toBeNull();
    expect(el.querySelector("#graphics-save-preset")).not.toBeNull();
    expect(el.querySelector("#graphics-copy-json")).not.toBeNull();
    expect(el.querySelector("#graphics-import-json")).not.toBeNull();
    expect(el.querySelector("#graphics-import-apply")).not.toBeNull();
    // The tuning controls are still behind it.
    expect(el.querySelector("#territory-alpha-slider")).toBeNull();
  });

  describe("copy settings JSON", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      // The tests shadow the prototype's execCommand on the instance.
      Reflect.deleteProperty(document, "execCommand");
    });

    async function clickCopy(el: TestModal) {
      el.querySelector<HTMLButtonElement>("#graphics-copy-json")!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const tools = el.querySelector<GraphicsPresetTools>(
        "graphics-preset-tools",
      )!;
      await tools.updateComplete;
      return el.querySelector("#graphics-copy-json")!.textContent!;
    }

    it("puts the current configuration on the clipboard", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      new UserSettings().setGraphicsOverrides({
        name: { nameScaleFactor: 1.1 },
      });
      const el = await mountGraphics({ advanced: false });

      expect(await clickCopy(el)).toContain("common.copied");
      expect(JSON.parse(writeText.mock.calls[0][0])).toEqual({
        name: { nameScaleFactor: 1.1 },
      });
    });

    it("falls back to the copy command when the clipboard API is refused", async () => {
      // Frames that don't delegate clipboard-write (some game portals) reject
      // writeText; the button used to give up without a word.
      vi.stubGlobal("navigator", {
        ...navigator,
        clipboard: {
          writeText: vi.fn().mockRejectedValue(new Error("NotAllowedError")),
        },
      });
      let copied = "";
      document.execCommand = vi.fn(() => {
        copied =
          document.body.querySelector<HTMLTextAreaElement>(
            ":scope > textarea",
          )!.value;
        return true;
      });
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const el = await mountGraphics({ advanced: false });

      expect(await clickCopy(el)).toContain("common.copied");
      expect(document.execCommand).toHaveBeenCalledWith("copy");
      expect(copied).toBe("{}");
    });

    it("says so when no way of copying works", async () => {
      vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
      document.execCommand = vi.fn(() => false);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const el = await mountGraphics({ advanced: false });

      expect(await clickCopy(el)).toContain("common.failed_copy");
    });
  });

  it("saves the current configuration under a name", async () => {
    const el = await mountGraphics();
    const panel = graphicsPanel(el);
    slide(el, "territory-alpha-slider", 0.5);

    typeInto(panel, "graphics-preset-name", "Mine");
    await panel.querySelector<GraphicsPresetTools>("graphics-preset-tools")!
      .updateComplete;
    panel
      .querySelector<HTMLButtonElement>('[id="graphics-save-preset"]')!
      .click();

    expect(new UserSettings().graphicsPresets().Mine).toMatchObject({
      mapOverlay: { territoryAlpha: 0.5 },
    });
  });

  it.each([false, true])(
    "applies an imported configuration (panel open: %s)",
    async (advanced) => {
      const el = await mountGraphics({ advanced });
      const scope = advanced ? graphicsPanel(el) : el;
      typeInto(
        scope,
        "graphics-import-json",
        '{"name":{"nameScaleFactor":1.1}}',
      );
      await scope.querySelector<GraphicsPresetTools>("graphics-preset-tools")!
        .updateComplete;
      scope
        .querySelector<HTMLButtonElement>('[id="graphics-import-apply"]')!
        .click();

      expect(overrides()).toEqual({ name: { nameScaleFactor: 1.1 } });
    },
  );

  it("flags an unparseable import instead of applying it", async () => {
    const el = await mountGraphics({ advanced: false });
    typeInto(el, "graphics-import-json", "not json");
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>("#graphics-import-apply")!.click();
    await el.updateComplete;

    expect(el.querySelector("#graphics-import-error")).not.toBeNull();
    expect(overrides()).toEqual({});
  });

  it("flags a pathologically nested import instead of throwing", async () => {
    // Deep enough to survive JSON.parse and the schema — which strips what it
    // does not know — and blow the stack in the structural comparison behind
    // them. A RangeError, not a parse failure, but the same answer is owed.
    const depth = 40000;
    const el = await mountGraphics({ advanced: false });
    typeInto(
      el,
      "graphics-import-json",
      `${'{"a":'.repeat(depth)}1${"}".repeat(depth)}`,
    );
    await el.updateComplete;

    expect(() =>
      el.querySelector<HTMLButtonElement>("#graphics-import-apply")!.click(),
    ).not.toThrow();
    await el.updateComplete;

    expect(el.querySelector("#graphics-import-error")).not.toBeNull();
    expect(overrides()).toEqual({});
  });
});

describe("Graphics tab: live apply from the in-game instance", () => {
  beforeEach(resetGraphicsSettings);

  it("fires the settings.graphics change event a running game listens for", async () => {
    // ClientGameRunner re-resolves the render settings and rebuilds the
    // GPU-derived state on this event. It is the whole of the live-apply path
    // for every option except the map layers below — the old modal reached the
    // renderer the same way.
    const el = await mountGraphics();
    const seen: string[] = [];
    const listener = () => seen.push("changed");
    globalThis.addEventListener(
      `${USER_SETTINGS_CHANGED_EVENT}:${GRAPHICS_KEY}`,
      listener,
    );
    try {
      slide(el, "territory-alpha-slider", 0.25);
      flip(el, "fallout-toggle");
      pickColor(el, "ocean-color-picker", "#010203");
    } finally {
      globalThis.removeEventListener(
        `${USER_SETTINGS_CHANGED_EVENT}:${GRAPHICS_KEY}`,
        listener,
      );
    }
    expect(seen).toHaveLength(3);
  });

  it("follows a preset applied from the dropdown, and re-pushes the layers", async () => {
    // The preset selector writes the graphics key itself. Nothing tells this
    // component, so it listens: without that, the sliders would keep showing
    // the old values and the renderer would never learn the preset's layer
    // state, which it does not re-read from settings.
    const visibility: [string, boolean][] = [];
    const alphas: [string, number][] = [];
    const el = await mountGraphics({
      mapLayers: LAYERS,
      onLayerVisibilityChange: (id, visible) => visibility.push([id, visible]),
      onLayerAlphaChange: (id, alpha) => alphas.push([id, alpha]),
    });
    flip(el, "map-layer-forest-toggle");
    visibility.length = 0;
    alphas.length = 0;

    const dropdown = graphicsPanel(el).querySelector<HTMLSelectElement>(
      "graphics-preset-selector select",
    )!;
    dropdown.value = "builtin:graphics_setting.preset_night";
    dropdown.dispatchEvent(new Event("change", { bubbles: true }));
    await el.updateComplete;
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Night is ambient 0.36, which is level 8 on the slider.
    const ambient = el.querySelector("#ambient-light-slider") as HTMLElement & {
      value: number;
    };
    expect(ambient.value).toBe(8);
    // Night carries no layer overrides, so every layer goes back to visible at
    // its manifest opacity.
    expect(visibility).toEqual([
      ["forest", true],
      ["reef", true],
    ]);
    expect(alphas).toEqual([
      ["forest", 0.8],
      ["reef", 1],
    ]);
  });

  it("applies a map-layer toggle to the renderer, and stores it", async () => {
    const visibility: [string, boolean][] = [];
    const el = await mountGraphics({
      mapLayers: LAYERS,
      onLayerVisibilityChange: (id, visible) => visibility.push([id, visible]),
    });

    flip(el, "map-layer-forest-toggle");

    // One owner pushes the whole layer set on any graphics change, rather than
    // each control pushing the layer it happens to know about.
    expect(visibility).toEqual([
      ["forest", false],
      ["reef", true],
    ]);
    expect(overrides().mapLayerVisibility).toEqual({ forest: false });
  });

  it("applies a map-layer opacity to the renderer, and stores it", async () => {
    const alphas: [string, number][] = [];
    const el = await mountGraphics({
      mapLayers: LAYERS,
      onLayerAlphaChange: (id, alpha) => alphas.push([id, alpha]),
    });

    slide(el, "map-layer-reef-alpha-slider", 0.4);

    expect(alphas).toEqual([
      ["forest", 0.8],
      ["reef", 0.4],
    ]);
    expect(overrides().mapLayerAlpha).toEqual({ reef: 0.4 });
  });

  it("greys out each layer's own toggle while the Map Layers switch is off", async () => {
    const el = await mountGraphics({ mapLayers: LAYERS });

    flip(el, "map-layers-toggle");
    await el.updateComplete;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(
      control(el, "map-layer-forest-toggle").hasAttribute("disabled"),
    ).toBe(true);
    expect(el.querySelector("#map-layer-forest-alpha-slider")).toBeNull();
  });

  it("re-pushes every layer to the renderer after a reset, as the old modal did", async () => {
    const visibility: [string, boolean][] = [];
    const alphas: [string, number][] = [];
    const el = await mountGraphics({
      mapLayers: LAYERS,
      onLayerVisibilityChange: (id, visible) => visibility.push([id, visible]),
      onLayerAlphaChange: (id, alpha) => alphas.push([id, alpha]),
    });

    flip(el, "map-layer-forest-toggle");
    visibility.length = 0;
    alphas.length = 0;

    el.querySelector<HTMLButtonElement>("#graphics-reset")!.click();

    // Back to visible, and back to the manifest default alpha.
    expect(visibility).toEqual([
      ["forest", true],
      ["reef", true],
    ]);
    expect(alphas).toEqual([
      ["forest", 0.8],
      ["reef", 1],
    ]);
  });
});

describe("Graphics tab: layer state reaches the renderer with the graphics panel closed", () => {
  beforeEach(resetGraphicsSettings);

  /** Everything the renderer was told, in order. */
  function wire() {
    const visibility: [string, boolean][] = [];
    const alphas: [string, number][] = [];
    return {
      visibility,
      alphas,
      mapLayers: LAYERS,
      onLayerVisibilityChange: (id: string, visible: boolean) =>
        visibility.push([id, visible]),
      onLayerAlphaChange: (id: string, alpha: number) =>
        alphas.push([id, alpha]),
    };
  }

  it("pushes an imported configuration's layer state", async () => {
    // The advanced body is the only thing that draws layer rows, and it does
    // not exist while the panel is closed. Nothing else about an import
    // changes, so the layers would be stored and never applied.
    const w = wire();
    const el = await mountGraphics({ ...w, advanced: false });
    w.visibility.length = 0;
    w.alphas.length = 0;

    const box = el.querySelector<HTMLTextAreaElement>("#graphics-import-json")!;
    box.value =
      '{"mapLayerVisibility":{"forest":false},"mapLayerAlpha":{"reef":0.25}}';
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>("#graphics-import-apply")!.click();

    expect(w.visibility).toEqual([
      ["forest", false],
      ["reef", true],
    ]);
    expect(w.alphas).toEqual([
      ["forest", 0.8],
      ["reef", 0.25],
    ]);
  });

  it("pushes a preset's layer state when picked from the dropdown", async () => {
    const w = wire();
    const el = await mountGraphics({ ...w, advanced: false });
    // Hide a layer first, so the preset has something to undo.
    new UserSettings().setGraphicsOverrides({
      mapLayerVisibility: { forest: false },
    });
    w.visibility.length = 0;
    w.alphas.length = 0;

    const dropdown = el.querySelector<HTMLSelectElement>(
      "graphics-preset-selector select",
    )!;
    dropdown.value = "builtin:graphics_setting.preset_night";
    dropdown.dispatchEvent(new Event("change", { bubbles: true }));

    // Night carries no layer overrides, so every layer returns to visible at
    // its manifest opacity.
    expect(w.visibility).toEqual([
      ["forest", true],
      ["reef", true],
    ]);
    expect(w.alphas).toEqual([
      ["forest", 0.8],
      ["reef", 1],
    ]);
  });

  it("hides every layer from the Map Layers switch, and restores their own toggles", async () => {
    const w = wire();
    new UserSettings().setGraphicsOverrides({
      mapLayerVisibility: { forest: false },
    });
    const el = await mountGraphics({ ...w, advanced: false });
    w.visibility.length = 0;

    flip(el, "map-layers-toggle");
    expect(w.visibility).toEqual([
      ["forest", false],
      ["reef", false],
    ]);
    expect(new UserSettings().mapLayers()).toBe(false);

    w.visibility.length = 0;
    flip(el, "map-layers-toggle");
    expect(w.visibility).toEqual([
      ["forest", false],
      ["reef", true],
    ]);
    expect(overrides().mapLayerVisibility).toEqual({ forest: false });
  });

  it("keeps every layer hidden when a preset is picked with the switch off", async () => {
    // The switch is kept out of the preset overrides, so picking a look does
    // not bring back layers the player turned off on every map.
    const w = wire();
    const el = await mountGraphics({ ...w, advanced: false });
    flip(el, "map-layers-toggle");
    w.visibility.length = 0;

    const dropdown = el.querySelector<HTMLSelectElement>(
      "graphics-preset-selector select",
    )!;
    dropdown.value = "builtin:graphics_setting.preset_night";
    dropdown.dispatchEvent(new Event("change", { bubbles: true }));

    expect(w.visibility).toEqual([
      ["forest", false],
      ["reef", false],
    ]);
  });

  it("stops pushing once the modal is torn down", async () => {
    // The in-game instance is destroyed when the match ends. A listener left
    // on globalThis would keep calling back into a dead component, holding the
    // renderer it closed over alive with it.
    const w = wire();
    const el = await mountGraphics({ ...w, advanced: false });
    el.remove();
    await el.updateComplete;
    w.visibility.length = 0;
    w.alphas.length = 0;

    new UserSettings().setGraphicsOverrides({
      mapLayerVisibility: { forest: false },
    });

    expect(w.visibility).toEqual([]);
    expect(w.alphas).toEqual([]);
  });

  it("does not throw on the page instance, which has no renderer to push to", async () => {
    const el = await mountGraphics({ advanced: false });
    const box = el.querySelector<HTMLTextAreaElement>("#graphics-import-json")!;
    box.value = '{"mapLayerVisibility":{"forest":false}}';
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;

    expect(() =>
      el.querySelector<HTMLButtonElement>("#graphics-import-apply")!.click(),
    ).not.toThrow();
    expect(overrides().mapLayerVisibility).toEqual({ forest: false });
  });
});

describe("Graphics tab: the page instance has no game", () => {
  beforeEach(resetGraphicsSettings);

  it("hides the map-layer section, because the rows come from the running map", async () => {
    const el = await mountGraphics();
    expect(el.querySelector("[data-map-layers]")).toBeNull();
    expect(el.querySelector("#map-layer-forest-toggle")).toBeNull();
    // Everything that is pure preference is still there.
    expect(el.querySelector("#territory-alpha-slider")).not.toBeNull();
  });

  it("shows the Map Layers switch, which applies to every map", async () => {
    const el = await mountGraphics({ advanced: false });
    expect(el.querySelector("#map-layers-toggle")).not.toBeNull();
  });

  it("shows the map-layer section once a game hands its layers over", async () => {
    const el = await mountGraphics({ mapLayers: LAYERS });
    expect(el.querySelector("[data-map-layers]")).not.toBeNull();
    expect(el.querySelector("#map-layer-forest-toggle")).not.toBeNull();
    expect(el.querySelector("#map-layer-reef-toggle")).not.toBeNull();
  });
});

describe("Graphics tab: Reduce motion", () => {
  beforeEach(resetGraphicsSettings);

  afterEach(() => {
    const settings = new UserSettings();
    settings.setReduceMotion(null);
    applyReducedMotion(settings);
    document.documentElement.classList.remove("reduce-motion");
    vi.unstubAllGlobals();
  });

  function reduceMotionToggle(el: TestModal) {
    const toggle = el.querySelector("setting-toggle#reduce-motion-toggle")!;
    expect(toggle, "missing the Reduce motion toggle").not.toBeNull();
    return { toggle, input: toggle.querySelector("input")! };
  }

  it("comes first in the tab and starts from the system", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
    }));
    const el = await mountGraphics({ advanced: false });
    const { toggle, input } = reduceMotionToggle(el);
    expect(toggle.parentElement!.firstElementChild).toBe(toggle);
    expect(input.checked).toBe(true);
    expect(new UserSettings().reduceMotion()).toBeNull();
  });

  it("stores the player's choice and marks the page on a click", async () => {
    const el = await mountGraphics({ advanced: false });
    const { input } = reduceMotionToggle(el);
    expect(input.checked).toBe(false);
    input.click();
    expect(new UserSettings().reduceMotion()).toBe(true);
    expect(document.documentElement.classList).toContain("reduce-motion");
    input.click();
    expect(new UserSettings().reduceMotion()).toBe(false);
    expect(document.documentElement.classList).not.toContain("reduce-motion");
  });
});
