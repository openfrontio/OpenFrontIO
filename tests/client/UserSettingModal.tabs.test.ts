import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "../../resources/lang/en.json";
import { modalRouter } from "../../src/client/ModalRouter";
import type { UIState } from "../../src/client/UIState";
import "../../src/client/UserSettingModal";
import type { UserSettingModal } from "../../src/client/UserSettingModal";
import { UserSettings } from "../../src/client/UserSettings";

type TestModal = UserSettingModal & {
  updateComplete: Promise<unknown>;
  activeTab: string;
  modalConfig(): { tabs?: { key: string; label: string }[] };
};

async function mount(inline: boolean): Promise<TestModal> {
  const el = document.createElement("user-setting") as TestModal;
  if (inline) el.setAttribute("inline", "");
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function installEnglishTranslations() {
  const selector = document.createElement("lang-selector") as HTMLElement & {
    currentLang: string;
    translations: Record<string, string>;
    defaultTranslations: Record<string, string>;
  };
  selector.currentLang = "en";
  selector.translations = {};
  selector.defaultTranslations = {
    "user_setting.performance_overlay_desc":
      en.user_setting.performance_overlay_desc,
    "user_setting.performance_overlay_keybind_desc":
      en.user_setting.performance_overlay_keybind_desc,
    "user_setting.keybind_shift_prefix": "Shift+",
  };
  document.body.appendChild(selector);
}

describe("user-setting tabs", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
    const statics = UserSettings as unknown as {
      cache: Map<string, string | null>;
      playerId: string | null;
    };
    statics.cache.clear();
    statics.playerId = null;
    location.hash = "";
    // Main.ts registers this at boot; the URL sync is a no-op without it.
    modalRouter.register("settings", {
      tag: "user-setting",
      pageId: "page-settings",
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("groups the settings as Gameplay, Graphics, Audio, Keybinds and Crowd Control, in that order", async () => {
    const el = await mount(false);
    expect(el.modalConfig().tabs?.map((t) => t.key)).toEqual([
      "gameplay",
      "graphics",
      "audio",
      "keybinds",
      "crowd_control",
    ]);
  });

  it("has an en.json label for every tab, so none renders as a raw key", async () => {
    const el = await mount(false);
    const strings = en.user_setting as Record<string, string | undefined>;
    for (const tab of el.modalConfig().tabs ?? []) {
      expect(strings[`tab_${tab.key}`]).toBeTruthy();
    }
    expect(strings.tab_graphics).toBe("Graphics");
  });

  it("saves the random-name style chosen on Gameplay", async () => {
    const el = await mount(false);
    el.open({ tab: "gameplay" });
    await el.updateComplete;
    const select = el.querySelector(
      "#random-name-style-select",
    ) as HTMLElement & {
      value: string;
      options: { value: string }[];
    };
    expect(select.value).toBe("anon");
    expect(select.options.map((option) => option.value)).toEqual([
      "tribe",
      "anon",
    ]);
    const input = select.querySelector("select")!;
    input.value = "tribe";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await el.updateComplete;
    expect(new UserSettings().randomNameStyle()).toBe("tribe");
    expect(select.value).toBe("tribe");
  });

  it("opens on the requested tab", async () => {
    const el = await mount(false);
    el.open({ tab: "audio" });
    await el.updateComplete;
    expect(el.activeTab).toBe("audio");
  });

  it("lands an old tab=basic bookmark on Gameplay", async () => {
    // BaseModal validates the requested tab against tabs[] and falls back to
    // the first one, so no alias for the retired "basic" key is needed.
    const el = await mount(false);
    el.open({ tab: "basic" });
    await el.updateComplete;
    expect(el.activeTab).toBe("gameplay");
  });

  it("shows the toggles that moved out of the in-game menu on Gameplay", async () => {
    const el = await mount(false);
    el.open({ tab: "gameplay" });
    await el.updateComplete;
    expect(el.querySelector("#help-messages-toggle")).not.toBeNull();
    expect(el.querySelector("#attacking-troops-overlay-toggle")).not.toBeNull();
  });

  // The visual switches live on Graphics and nowhere else. Each selector is
  // asserted on both tabs, so moving one back to Gameplay fails the second
  // half of the pair rather than silently passing.
  const GRAPHICS_CONTROLS = [
    "graphics-preset-selector",
    "#emoji-toggle",
    "#performance-overlay-toggle",
  ];

  // Everything that changes how the game is played, or what the game tells
  // you, stays on Gameplay.
  const GAMEPLAY_CONTROLS = [
    "#alert-frame-toggle",
    "#cursor_cost_label-toggle",
    "#left-click-toggle",
    "#anonymous-names-toggle",
    "#lobby-id-visibility-toggle",
    "#lobby-start-alerts-toggle",
    "#go-to-player-toggle",
    "#help-messages-toggle",
    "#attacking-troops-overlay-toggle",
    "#attack-ratio-slider",
  ];

  it("persists the lobby alert default and requests permission only when enabling", async () => {
    const requestPermission = vi.fn().mockResolvedValue("denied");
    vi.stubGlobal("Notification", {
      permission: "default",
      requestPermission,
    });
    const el = await mount(false);
    el.open({ tab: "gameplay" });
    await el.updateComplete;

    const input = el.querySelector<HTMLInputElement>(
      "#lobby-start-alerts-toggle input[type=checkbox]",
    )!;
    expect(input.checked).toBe(false);

    input.click();
    await el.updateComplete;
    expect(new UserSettings().lobbyStartAlerts()).toBe(true);
    expect(requestPermission).toHaveBeenCalledOnce();

    input.click();
    await el.updateComplete;
    expect(new UserSettings().lobbyStartAlerts()).toBe(false);
    expect(requestPermission).toHaveBeenCalledOnce();
  });

  it.each(GRAPHICS_CONTROLS)("renders %s on Graphics", async (selector) => {
    const el = await mount(false);
    el.open({ tab: "graphics" });
    await el.updateComplete;
    expect(el.querySelector(selector)).not.toBeNull();
  });

  it("updates the performance overlay toggle when its visibility changes elsewhere", async () => {
    const userSettings = new UserSettings();
    userSettings.setPerformanceOverlay(true);

    const el = await mount(false);
    el.open({ tab: "graphics" });
    await el.updateComplete;

    const getToggleInput = () =>
      el.querySelector<HTMLInputElement>(
        "#performance-overlay-toggle input[type=checkbox]",
      );
    expect(getToggleInput()?.checked).toBe(true);

    userSettings.setPerformanceOverlay(false);
    await el.updateComplete;

    expect(getToggleInput()?.checked).toBe(false);
  });

  it("uses the configured performance overlay key in its Graphics description", async () => {
    installEnglishTranslations();
    const el = await mount(false);
    el.open({ tab: "graphics" });
    await el.updateComplete;

    const description = () =>
      el
        .querySelector("#performance-overlay-toggle")
        ?.getAttribute("description");
    expect(description()).toBe(
      "Toggles the in-game performance overlay. Press Shift+D during game to toggle.",
    );

    el.setActiveTab("keybinds");
    await el.updateComplete;
    const keybind = el.querySelector(
      'setting-keybind[action="performanceOverlay"]',
    );
    expect(keybind).not.toBeNull();
    expect(keybind?.getAttribute("defaultkey")).toBe("Shift+KeyD");
    expect(keybind?.getAttribute("description")).toBe(
      "Toggles the in-game performance overlay.",
    );

    keybind!.dispatchEvent(
      new CustomEvent("change", {
        detail: {
          action: "performanceOverlay",
          value: "Shift+KeyF",
          key: "Shift+F",
        },
        bubbles: true,
        composed: true,
      }),
    );
    await el.updateComplete;

    el.setActiveTab("graphics");
    await el.updateComplete;
    expect(description()).toBe(
      "Toggles the in-game performance overlay. Press Shift+F during game to toggle.",
    );
  });

  it("omits the keybind hint from the Graphics description when unbound", async () => {
    installEnglishTranslations();
    new UserSettings().setKeybinds({
      performanceOverlay: { value: "Null", key: "" },
    });

    const el = await mount(false);
    el.open({ tab: "graphics" });
    await el.updateComplete;

    expect(
      el
        .querySelector("#performance-overlay-toggle")
        ?.getAttribute("description"),
    ).toBe("Toggles the in-game performance overlay.");
  });

  it.each(GRAPHICS_CONTROLS)(
    "does not render %s on Gameplay",
    async (selector) => {
      const el = await mount(false);
      el.open({ tab: "gameplay" });
      await el.updateComplete;
      expect(el.querySelector(selector)).toBeNull();
    },
  );

  it.each(GAMEPLAY_CONTROLS)("keeps %s on Gameplay", async (selector) => {
    const el = await mount(false);
    el.open({ tab: "gameplay" });
    await el.updateComplete;
    expect(el.querySelector(selector)).not.toBeNull();
  });

  it.each(GAMEPLAY_CONTROLS)(
    "does not render %s on Graphics",
    async (selector) => {
      const el = await mount(false);
      el.open({ tab: "graphics" });
      await el.updateComplete;
      expect(el.querySelector(selector)).toBeNull();
    },
  );

  it("opens on Graphics when asked", async () => {
    const el = await mount(false);
    el.open({ tab: "graphics" });
    await el.updateComplete;
    expect(el.activeTab).toBe("graphics");
  });

  it("re-reads keybinds on every open, so two instances never diverge", async () => {
    const el = await mount(false);
    el.open({ tab: "keybinds" });
    await el.updateComplete;
    const before = el
      .querySelector('setting-keybind[action="zoomIn"]')
      ?.getAttribute("defaultkey");
    el.close();
    await el.updateComplete;

    // Stand in for the same setting being edited from the other instance.
    // UserSettings' cache is static and shared, so write through it rather
    // than straight to localStorage.
    new UserSettings().setKeybinds({ zoomIn: { value: "KeyJ", key: "J" } });

    el.open({ tab: "keybinds" });
    await el.updateComplete;
    const keybind = el.querySelector('setting-keybind[action="zoomIn"]') as
      | (HTMLElement & { value: string })
      | null;
    expect(keybind).not.toBeNull();
    expect(keybind!.value).toBe("KeyJ");
    expect(keybind!.value).not.toBe(before);
  });

  it("shows the ratio the player is attacking with, not the stored one", async () => {
    // The HUD's own attack ratio slider is session-only: it never writes
    // UserSettings. Without this, a player who nudged it to 50% mid-match
    // would open Settings on the stored 20% and silently reset themselves.
    new UserSettings().setAttackRatio(0.2);
    const el = await mount(false);
    // A float the HUD slider can actually produce: attackRatio is nudged by
    // AttackRatioEvent deltas, so it accumulates representation noise and
    // would render as "30.000000000000004%" unrounded.
    el.uiState = { attackRatio: 0.30000000000000004 } as UIState;
    el.open({ tab: "gameplay" });
    await el.updateComplete;

    const slider = el.querySelector("#attack-ratio-slider") as HTMLElement & {
      value: number;
    };
    expect(slider.value).toBe(30);
    expect(new UserSettings().attackRatio()).toBeCloseTo(0.2);
  });

  it("falls back to the stored ratio on the page instance", async () => {
    new UserSettings().setAttackRatio(0.35);
    const el = await mount(true);
    el.open({ tab: "gameplay" });
    await el.updateComplete;

    const slider = el.querySelector("#attack-ratio-slider") as HTMLElement & {
      value: number;
    };
    expect(el.uiState).toBeUndefined();
    expect(slider.value).toBe(35);
  });

  it("keeps the URL out of it on the non-inline in-game instance", async () => {
    // Main.ts's popstate handler treats a hash change during a match as a
    // request to leave the game, so #game-settings must never sync the URL.
    const el = await mount(false);
    const hashBefore = location.hash;
    el.open({ tab: "audio" });
    await el.updateComplete;
    expect(location.hash).toBe(hashBefore);
    el.close();
    await el.updateComplete;
    expect(location.hash).toBe(hashBefore);
  });

  it("still syncs the URL from the inline page instance", async () => {
    const el = await mount(true);
    el.open({ tab: "audio" });
    await el.updateComplete;
    expect(location.hash).toContain("modal=settings");
  });

  it("calls onReturn once, when the modal closes", async () => {
    const el = await mount(false);
    let returns = 0;
    el.open({ tab: "gameplay", onReturn: () => returns++ });
    await el.updateComplete;
    expect(returns).toBe(0);

    el.close();
    await el.updateComplete;
    expect(returns).toBe(1);

    // A later open with no callback must not inherit the previous one.
    el.open({ tab: "gameplay" });
    el.close();
    await el.updateComplete;
    expect(returns).toBe(1);
  });
});
