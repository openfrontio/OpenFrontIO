import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isChristmasSeason,
  isHalloweenSeason,
  isNewYearSeason,
} from "../../src/client/SeasonalFx";
import "../../src/client/UserSettingModal";
import type { UserSettingModal } from "../../src/client/UserSettingModal";
import { UserSettings } from "../../src/client/UserSettings";
import { applyReducedMotion } from "../../src/client/utilities/ReducedMotion";

// The home page picks its seasonal look in an inline script at the top of
// <body>, before the first paint. Run the real one.
const page = readFileSync(path.join(__dirname, "../../index.html"), "utf8");
const body = page.slice(page.search(/^\s*<body$/m));
const themeScript = body.slice(
  body.indexOf("<script>") + "<script>".length,
  body.indexOf("</script>"),
);

function loadPageAt(now: Date): string[] {
  vi.useFakeTimers({ now, toFake: ["Date"] });
  // oxlint-disable-next-line typescript/no-implied-eval -- our own page script
  new Function(themeScript)();
  return themes();
}

function themes(): string[] {
  return [...document.body.classList].filter((c) => c.endsWith("-theme"));
}

async function openSettings(): Promise<UserSettingModal> {
  const el = document.createElement("user-setting") as UserSettingModal;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function reset() {
  localStorage.clear();
  (
    UserSettings as unknown as { cache: Map<string, string | null> }
  ).cache.clear();
  document.body.className = "";
  document.documentElement.classList.remove("reduce-motion");
  for (const key of Object.keys(document.body.dataset)) {
    delete document.body.dataset[key];
  }
  document.body.replaceChildren();
}

beforeEach(reset);
afterEach(() => {
  vi.useRealTimers();
  reset();
});

describe("home page theme by date", () => {
  it.each<[string, Date, string[]]>([
    ["Halloween", new Date(2026, 9, 31, 12), ["halloween-theme"]],
    ["end of November", new Date(2026, 10, 30, 23, 59), []],
    ["Christmas start", new Date(2026, 11, 1, 0, 0), ["christmas-theme"]],
    ["Christmas end", new Date(2026, 11, 30, 23, 59), ["christmas-theme"]],
    ["New Year start", new Date(2026, 11, 31, 0, 0), ["new-year-theme"]],
    ["New Year end", new Date(2027, 0, 2, 23, 59), ["new-year-theme"]],
    ["after New Year", new Date(2027, 0, 3, 0, 0), []],
    ["summer", new Date(2027, 6, 1), []],
  ])("%s", (_name, now, expected) => {
    expect(loadPageAt(now)).toEqual(expected);
  });

  it("uses the same dates as the settings screen all year", () => {
    for (let day = 1; day <= 366; day++) {
      const now = new Date(2027, 0, day, 12);
      document.body.className = "";
      loadPageAt(now);
      const on = document.body.classList;
      expect(on.contains("halloween-theme")).toBe(isHalloweenSeason(now));
      expect(on.contains("christmas-theme")).toBe(isChristmasSeason(now));
      expect(on.contains("new-year-theme")).toBe(isNewYearSeason(now));
    }
  });

  it("respects each season's off switch", () => {
    localStorage.setItem("settings.christmasTheme", "false");
    localStorage.setItem("settings.newYearEffects", "false");
    expect(loadPageAt(new Date(2026, 11, 25))).toEqual([]);
    expect(loadPageAt(new Date(2027, 0, 1))).toEqual([]);
  });

  it("keeps the look on when storage is blocked", () => {
    const blocked = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    try {
      expect(loadPageAt(new Date(2027, 0, 1))).toEqual(["new-year-theme"]);
    } finally {
      blocked.mockRestore();
    }
  });
});

describe("Reduce motion", () => {
  const still = () =>
    document.documentElement.classList.contains("reduce-motion");

  it.each<[string | null, boolean]>([
    [null, false],
    ["true", true],
    ["false", false],
  ])("starts still, then follows the setting (%s)", (setting, expected) => {
    if (setting !== null)
      localStorage.setItem("settings.reduceMotion", setting);
    loadPageAt(new Date(2027, 0, 1));
    expect(still()).toBe(true);
    applyReducedMotion(new UserSettings());
    expect(still()).toBe(expected);
  });

  it("leaves the normal home page alone", () => {
    loadPageAt(new Date(2027, 0, 5));
    expect(still()).toBe(false);
  });
});

describe("a page left open past midnight", () => {
  it.each<[string, Date, Date, string[]]>([
    [
      "from Halloween to Christmas",
      new Date(2026, 10, 1),
      new Date(2026, 11, 1),
      ["christmas-theme"],
    ],
    [
      "into New Year",
      new Date(2026, 11, 30, 23),
      new Date(2026, 11, 31, 1),
      ["new-year-theme"],
    ],
    ["out of New Year", new Date(2027, 0, 2, 23), new Date(2027, 0, 3, 1), []],
  ])("follows the date %s", async (_name, loaded, opened, expected) => {
    loadPageAt(loaded);
    const el = await openSettings();
    el.open();
    await el.updateComplete;
    el.close();
    await el.updateComplete;
    vi.setSystemTime(opened);
    el.open();
    await el.updateComplete;
    expect(themes()).toEqual(expected);
    const switches = {
      "halloween-theme": "#halloween-theme-toggle",
      "christmas-theme": "#christmas-theme-toggle",
      "new-year-theme": "#new-year-effects-toggle",
    };
    for (const [theme, id] of Object.entries(switches)) {
      expect(el.querySelector(id) !== null).toBe(expected.includes(theme));
    }
  });
});

describe("settings toggles", () => {
  it.each<[string, Date, string, string]>([
    [
      "Christmas",
      new Date(2026, 11, 25),
      "#christmas-theme-toggle",
      "christmas-theme",
    ],
    [
      "New Year",
      new Date(2027, 0, 1),
      "#new-year-effects-toggle",
      "new-year-theme",
    ],
  ])("%s switches the look off and on", async (_name, now, id, theme) => {
    loadPageAt(now);
    const el = await openSettings();
    const toggle = el.querySelector(id)!;
    toggle.dispatchEvent(new CustomEvent("change"));
    expect(themes()).toEqual([]);
    toggle.dispatchEvent(new CustomEvent("change"));
    expect(themes()).toEqual([theme]);
  });

  it("hides the Christmas toggle out of season", async () => {
    loadPageAt(new Date(2027, 0, 1));
    const el = await openSettings();
    expect(el.querySelector("#christmas-theme-toggle")).toBeNull();
  });
});
