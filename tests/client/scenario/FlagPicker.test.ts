/**
 * The scenario editor's flag picker: what a search finds, and picking a flag
 * with the mouse or the keyboard.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type FlagPicker,
  flagMatches,
} from "../../../src/client/scenario/editor/panels/FlagPicker";

const FLAGS = [
  { code: "Aland", name: "Åland" },
  { code: "fr", name: "France" },
  { code: "Circassia", name: "Adygea" },
  { code: "gb", name: "United Kingdom" },
  { code: "ua", name: "Ukraine" },
];

describe("flagMatches", () => {
  it("leads with No flag while nothing is typed", () => {
    expect(flagMatches(FLAGS, "  ")).toEqual([null, ...FLAGS]);
  });

  it("ignores case and accents, and finds a flag by its code", () => {
    expect(flagMatches(FLAGS, "ALAND").map((f) => f?.code)).toEqual(["Aland"]);
    expect(flagMatches(FLAGS, "circass").map((f) => f?.code)).toEqual([
      "Circassia",
    ]);
  });

  it("puts names that start with the search first", () => {
    expect(flagMatches(FLAGS, "u").map((f) => f?.code)).toEqual(["gb", "ua"]);
    expect(flagMatches(FLAGS, "a").map((f) => f?.name)).toEqual([
      "Åland",
      "Adygea",
      "France",
      "Ukraine",
    ]);
  });

  it("finds nothing for a search no flag holds", () => {
    expect(flagMatches(FLAGS, "zzz")).toEqual([]);
  });
});

describe("<flag-picker>", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  async function mount(value: string | null) {
    const onPick = vi.fn();
    const picker = document.createElement("flag-picker") as FlagPicker;
    picker.flags = FLAGS;
    picker.value = value;
    picker.label = "Flag";
    picker.onPick = onPick;
    document.body.append(picker);
    await picker.updateComplete;
    const open = async () => {
      picker.querySelector("button")!.click();
      await picker.updateComplete;
      await picker.updateComplete;
      return picker.querySelector<HTMLInputElement>("input")!;
    };
    return { picker, onPick, open };
  }

  const options = (picker: FlagPicker) =>
    [...picker.querySelectorAll('[role="option"]')].map((o) =>
      o.textContent!.replace(/\s+/g, " ").trim(),
    );

  it("shows the picked flag and opens a searchable list", async () => {
    const { picker, open } = await mount("fr");
    expect(picker.querySelector("button")!.textContent).toContain("France");
    expect(picker.querySelector("button img")).not.toBeNull();

    const input = await open();
    expect(document.activeElement).toBe(input);
    expect(options(picker)).toHaveLength(FLAGS.length + 1);
    expect(
      picker.querySelector('[aria-selected="true"]')!.textContent,
    ).toContain("France");

    input.value = "uk";
    input.dispatchEvent(new Event("input"));
    await picker.updateComplete;
    expect(options(picker)).toEqual(["Ukraine"]);
  });

  it("picks a flag on click and closes", async () => {
    const { picker, onPick, open } = await mount(null);
    await open();
    const ukraine = [
      ...picker.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((o) => o.textContent!.includes("Ukraine"))!;
    ukraine.click();
    await picker.updateComplete;
    expect(onPick).toHaveBeenCalledWith("ua");
    expect(picker.querySelector('[role="listbox"]')).toBeNull();
  });

  it("moves with the arrows, picks with Enter, and No flag gives null", async () => {
    const { picker, onPick, open } = await mount("fr");
    const input = await open();
    const key = async (k: string) => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: k }));
      await picker.updateComplete;
    };
    // France is highlighted when the list opens; one down is Adygea.
    await key("ArrowDown");
    await key("Enter");
    expect(onPick).toHaveBeenLastCalledWith("Circassia");

    await open();
    const again = picker.querySelector<HTMLInputElement>("input")!;
    for (let i = 0; i < 10; i++) {
      again.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
    }
    again.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(onPick).toHaveBeenLastCalledWith(null);
  });

  it("leaves keys to the IME while it is composing", async () => {
    const { picker, onPick, open } = await mount("fr");
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    const input = await open();
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    // The IME's Escape keeps its default, but the editor doesn't see it.
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(escape);
    await picker.updateComplete;
    window.removeEventListener("keydown", onWindowKey);
    expect(escape.defaultPrevented).toBe(false);
    expect(onWindowKey).toHaveBeenCalledTimes(1);
    expect(onWindowKey.mock.calls[0][0].key).toBe("Enter");
    expect(onPick).not.toHaveBeenCalled();
    expect(picker.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it("closes on Escape without the editor seeing it, and on a click outside", async () => {
    const { picker, onPick, open } = await mount("fr");
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    const input = await open();
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await picker.updateComplete;
    window.removeEventListener("keydown", onWindowKey);
    expect(onWindowKey).not.toHaveBeenCalled();
    expect(picker.querySelector('[role="listbox"]')).toBeNull();

    await open();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await picker.updateComplete;
    expect(picker.querySelector('[role="listbox"]')).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("says so when a search finds nothing", async () => {
    const { picker, open } = await mount(null);
    const input = await open();
    input.value = "zzz";
    input.dispatchEvent(new Event("input"));
    await picker.updateComplete;
    expect(picker.querySelector('[role="listbox"]')).toBeNull();
    expect(picker.textContent).toContain("scenario_editor.no_flags_found");
  });
});
