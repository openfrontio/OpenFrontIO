import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isNewYearSeason,
  newYearEffectsActive,
} from "../../src/client/SeasonalFx";
import "../../src/client/UserSettingModal";
import type { UserSettingModal } from "../../src/client/UserSettingModal";
import { UserSettings } from "../../src/client/UserSettings";

const NEW_YEARS_DAY = new Date(2027, 0, 1, 12, 0);
const AFTER_SEASON = new Date(2027, 0, 3, 0, 0);

function resetUserSettings() {
  localStorage.clear();
  (
    UserSettings as unknown as { cache: Map<string, string | null> }
  ).cache.clear();
}

beforeEach(resetUserSettings);
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("isNewYearSeason", () => {
  it.each([
    [new Date(2026, 11, 30, 23, 59), false],
    [new Date(2026, 11, 31, 0, 0), true],
    [new Date(2027, 0, 1, 12, 0), true],
    [new Date(2027, 0, 2, 23, 59), true],
    [new Date(2027, 0, 3, 0, 0), false],
    [new Date(2027, 6, 1, 0, 0), false],
  ])("%s -> %s", (now, expected) => {
    expect(isNewYearSeason(now)).toBe(expected);
  });
});

describe("newYearEffectsActive", () => {
  it("is on by default in season", () => {
    expect(newYearEffectsActive(new UserSettings(), NEW_YEARS_DAY, false)).toBe(
      true,
    );
  });

  it("is off outside the season", () => {
    expect(newYearEffectsActive(new UserSettings(), AFTER_SEASON, false)).toBe(
      false,
    );
  });

  it("is off when the player turned it off", () => {
    const settings = new UserSettings();
    settings.toggleNewYearEffects();
    expect(settings.newYearEffects()).toBe(false);
    expect(newYearEffectsActive(settings, NEW_YEARS_DAY, false)).toBe(false);
  });
});

describe("newYearEffectsActive in a replay", () => {
  it("is off, so replays keep the normal look", () => {
    expect(newYearEffectsActive(new UserSettings(), NEW_YEARS_DAY, true)).toBe(
      false,
    );
  });
});

describe("settings toggle", () => {
  async function mountAt(now: Date): Promise<UserSettingModal> {
    vi.useFakeTimers({ now, toFake: ["Date"] });
    const el = document.createElement("user-setting") as UserSettingModal;
    document.body.appendChild(el);
    await (el as unknown as { updateComplete: Promise<unknown> })
      .updateComplete;
    return el;
  }

  it("shows in season and flips the setting", async () => {
    const el = await mountAt(NEW_YEARS_DAY);
    const toggle = el.querySelector("#new-year-effects-toggle");
    expect(toggle).not.toBeNull();
    toggle!.dispatchEvent(new CustomEvent("change"));
    expect(new UserSettings().newYearEffects()).toBe(false);
  });

  it("is hidden outside the season", async () => {
    const el = await mountAt(AFTER_SEASON);
    expect(el.querySelector("#christmas-theme-toggle")).not.toBeNull();
    expect(el.querySelector("#new-year-effects-toggle")).toBeNull();
  });
});
