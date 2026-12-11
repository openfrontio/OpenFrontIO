import { afterEach, describe, expect, it, vi } from "vitest";

import { HelpModal } from "../../src/client/HelpModal";
import { resetKeyboardLayoutForTests } from "../../src/client/KeyboardLayout";
import { compactKeyLabel, resolveKeybindLabel } from "../../src/client/Utils";

describe("compactKeyLabel", () => {
  it("keeps digits and upper-cases letters", () => {
    expect(compactKeyLabel("1")).toBe("1");
    expect(compactKeyLabel("0")).toBe("0");
    expect(compactKeyLabel("q")).toBe("Q");
    expect(compactKeyLabel("É")).toBe("É");
  });

  it("draws Shift as ⇧", () => {
    expect(compactKeyLabel("Shift+1")).toBe("⇧1");
    expect(compactKeyLabel("Shift+a")).toBe("⇧A");
    expect(compactKeyLabel("Shift+ArrowUp")).toBe("⇧↑");
  });

  /** Runs with the French strings, where Shift is "Maj+". */
  function inFrench(run: () => void) {
    const selector = document.createElement("lang-selector") as HTMLElement & {
      currentLang: string;
      translations: Record<string, string>;
      defaultTranslations: Record<string, string>;
    };
    selector.currentLang = "fr";
    selector.translations = { "user_setting.keybind_shift_prefix": "Maj+" };
    selector.defaultTranslations = {
      "user_setting.keybind_shift_prefix": "Shift+",
    };
    document.body.appendChild(selector);
    try {
      run();
    } finally {
      selector.remove();
    }
  }

  it("reads Shift in the player's language, and in English", () => {
    inFrench(() => {
      expect(compactKeyLabel("Maj+1")).toBe("⇧1");
      expect(compactKeyLabel("Maj+e")).toBe("⇧E");
      // A Shift bind's saved key starts with "Shift+" in every language.
      expect(compactKeyLabel("Shift+1")).toBe("⇧1");
      expect(compactKeyLabel("Shift+Q")).toBe("⇧Q");
    });
  });

  it("finds the symbol whatever the case of the key's name", () => {
    expect(compactKeyLabel("ARROWUP")).toBe("↑");
    expect(compactKeyLabel("Shift+ARROWUP")).toBe("⇧↑");
    expect(compactKeyLabel("Shift+ENTER")).toBe("⇧↵");
    expect(compactKeyLabel("Shift+BACKSPACE")).toBe("⇧⌫");
  });

  // The settings save a Shift bind as { value: "Shift+<code>", key:
  // "Shift+<KEY>" } (SettingKeybind), with the key upper-cased and the
  // English prefix whatever the language.
  it("shortens what a saved Shift bind resolves to", () => {
    const shown = (value: string, key: string, layoutMap = null) =>
      compactKeyLabel(resolveKeybindLabel({ value, key }, "Digit1", layoutMap));

    expect(shown("Shift+ArrowUp", "Shift+ARROWUP")).toBe("⇧↑");
    expect(shown("Shift+Enter", "Shift+ENTER")).toBe("⇧↵");
    expect(shown("Shift+Backspace", "Shift+BACKSPACE")).toBe("⇧⌫");
    expect(shown("Shift+Digit1", "Shift+!")).toBe("⇧1");
    expect(shown("Shift+KeyQ", "Shift+Q")).toBe("⇧Q");
    inFrench(() => {
      // Without a layout map (Firefox, Safari) the saved key is shown.
      expect(shown("Shift+KeyQ", "Shift+Q")).toBe("⇧Q");
      expect(shown("Shift+ArrowUp", "Shift+ARROWUP")).toBe("⇧↑");
      // The digits are rebuilt with the translated prefix.
      expect(shown("Shift+Digit1", "Shift+!")).toBe("⇧1");
      // With a layout map the letter is rebuilt with it too.
      expect(
        compactKeyLabel(
          resolveKeybindLabel(
            { value: "Shift+KeyQ", key: "Shift+Q" },
            "Digit1",
            new Map([["KeyQ", "a"]]),
          ),
        ),
      ).toBe("⇧A");
    });
  });

  it("draws the arrows, Space, Enter, Backspace and Tab as symbols", () => {
    expect(compactKeyLabel("ArrowUp")).toBe("↑");
    expect(compactKeyLabel("ArrowDown")).toBe("↓");
    expect(compactKeyLabel("ArrowLeft")).toBe("←");
    expect(compactKeyLabel("ArrowRight")).toBe("→");
    expect(compactKeyLabel(" ")).toBe("␣");
    expect(compactKeyLabel("Space")).toBe("␣");
    expect(compactKeyLabel("Enter")).toBe("↵");
    expect(compactKeyLabel("Backspace")).toBe("⌫");
    expect(compactKeyLabel("Tab")).toBe("⇥");
  });

  it("upper-cases other long names, which the keycap cuts short", () => {
    expect(compactKeyLabel("CapsLock")).toBe("CAPSLOCK");
    expect(compactKeyLabel("Numpad1")).toBe("NUMPAD1");
  });

  it("leaves a bare Shift and an empty label alone", () => {
    expect(compactKeyLabel("Shift+")).toBe("SHIFT+");
    expect(compactKeyLabel("")).toBe("");
  });
});

describe("resolveKeybindLabel", () => {
  it("handles legacy array-valued keybinds without throwing", () => {
    expect(
      resolveKeybindLabel({ value: ["Digit1"], key: "1" }, "Digit2", null),
    ).toBe("1");
  });

  it("uses the first string from a legacy array when the layout map is available", () => {
    const layoutMap = new Map([["KeyQ", "A"]]);

    expect(
      resolveKeybindLabel({ value: ["KeyQ"], key: "Q" }, "KeyW", layoutMap),
    ).toBe("A");
  });

  it("returns an empty label for unbound keybinds", () => {
    expect(
      resolveKeybindLabel({ value: "Null", key: "" }, "Digit2", null),
    ).toBe("");
  });

  it("falls back to the default code for malformed saved values", () => {
    expect(
      resolveKeybindLabel({ value: [123 as any], key: "1" }, "Digit2", null),
    ).toBe("2");
  });

  it("preserves Shift+ when resolving layout-specific labels", () => {
    const layoutMap = new Map([["KeyQ", "a"]]);
    expect(
      resolveKeybindLabel({ value: "Shift+KeyQ", key: "A" }, "KeyQ", layoutMap),
    ).toBe("Shift+A");
  });

  it("keeps the numeric label when a saved AZERTY key is a symbol", () => {
    const layoutMap = new Map([["Digit2", "é"]]);
    expect(
      resolveKeybindLabel({ value: "Digit2", key: "é" }, "Digit2", layoutMap),
    ).toBe("2");
  });
});

describe("HelpModal keyboard layout refresh", () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    Navigator.prototype,
    "keyboard",
  );

  afterEach(() => {
    resetKeyboardLayoutForTests();
    if (originalDescriptor) {
      Object.defineProperty(
        Navigator.prototype,
        "keyboard",
        originalDescriptor,
      );
    } else {
      delete (Navigator.prototype as unknown as { keyboard?: unknown })
        .keyboard;
    }
    vi.restoreAllMocks();
  });

  it("refreshes its layout map when the keyboard emits layoutchange", async () => {
    const firstMap = new Map([["KeyQ", "a"]]);
    const secondMap = new Map([["KeyQ", "q"]]);
    const keyboard = new EventTarget() as EventTarget & {
      getLayoutMap: ReturnType<typeof vi.fn>;
    };
    let resolveFirst!: (map: Map<string, string>) => void;
    let resolveSecond!: (map: Map<string, string>) => void;

    keyboard.getLayoutMap = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Map<string, string>>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Map<string, string>>((resolve) => {
            resolveSecond = resolve;
          }),
      );

    Object.defineProperty(Navigator.prototype, "keyboard", {
      configurable: true,
      value: keyboard,
    });

    const modal = new HelpModal();
    const state = modal as unknown as {
      keyboardLayout: { map: Map<string, string> | null };
      connectedCallback: () => void;
      disconnectedCallback: () => void;
    };

    state.connectedCallback();

    expect(keyboard.getLayoutMap).toHaveBeenCalledTimes(1);

    resolveFirst(firstMap);
    await vi.waitFor(() => {
      expect(state.keyboardLayout.map).toBe(firstMap);
    });

    keyboard.dispatchEvent(new Event("layoutchange"));
    expect(keyboard.getLayoutMap).toHaveBeenCalledTimes(2);

    resolveSecond(secondMap);
    await vi.waitFor(() => {
      expect(state.keyboardLayout.map).toBe(secondMap);
    });

    state.disconnectedCallback();
  });

  it("keeps the newest layout when refresh requests resolve out of order", async () => {
    const firstMap = new Map([["KeyQ", "a"]]);
    const secondMap = new Map([["KeyQ", "q"]]);
    const keyboard = new EventTarget() as EventTarget & {
      getLayoutMap: ReturnType<typeof vi.fn>;
    };
    let resolveInitial!: (map: Map<string, string>) => void;
    let resolveChanged!: (map: Map<string, string>) => void;

    keyboard.getLayoutMap = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Map<string, string>>((resolve) => {
            resolveInitial = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Map<string, string>>((resolve) => {
            resolveChanged = resolve;
          }),
      );

    Object.defineProperty(Navigator.prototype, "keyboard", {
      configurable: true,
      value: keyboard,
    });

    const modal = new HelpModal();
    const state = modal as unknown as {
      keyboardLayout: { map: Map<string, string> | null };
      connectedCallback: () => void;
      disconnectedCallback: () => void;
    };

    state.connectedCallback();
    keyboard.dispatchEvent(new Event("layoutchange"));
    expect(keyboard.getLayoutMap).toHaveBeenCalledTimes(2);

    resolveChanged(secondMap);
    await vi.waitFor(() => {
      expect(state.keyboardLayout.map).toBe(secondMap);
    });

    resolveInitial(firstMap);
    await Promise.resolve();
    expect(state.keyboardLayout.map).toBe(secondMap);

    state.disconnectedCallback();
  });

  it("loads the layout map when the keyboard is not an EventTarget", async () => {
    const map = new Map([["KeyQ", "a"]]);
    const keyboard = { getLayoutMap: vi.fn().mockResolvedValue(map) };

    Object.defineProperty(Navigator.prototype, "keyboard", {
      configurable: true,
      value: keyboard,
    });

    const modal = new HelpModal();
    const state = modal as unknown as {
      keyboardLayout: { map: Map<string, string> | null };
      connectedCallback: () => void;
      disconnectedCallback: () => void;
    };

    expect(() => state.connectedCallback()).not.toThrow();
    await vi.waitFor(() => {
      expect(state.keyboardLayout.map).toBe(map);
    });

    state.disconnectedCallback();
  });
});
