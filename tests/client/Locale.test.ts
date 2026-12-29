import { afterEach, describe, expect, it } from "vitest";
import { pageLocale, timeAgo } from "../../src/client/Locale";

const NOW = new Date("2026-12-17T12:00:00Z");
const ago = (seconds: number, locale = "en") =>
  timeAgo(new Date(NOW.getTime() - seconds * 1000), NOW, locale);
const DAY = 24 * 3600;

describe("timeAgo", () => {
  it("says how long ago in the largest whole unit", () => {
    expect(ago(59)).toBe("now");
    expect(ago(60)).toBe("1 minute ago");
    expect(ago(2 * 3600 + 5)).toBe("2 hours ago");
    expect(ago(DAY)).toBe("yesterday");
    expect(ago(4 * DAY)).toBe("4 days ago");
    expect(ago(400 * DAY)).toBe("last year");
  });

  it("never says the future, for a clock behind the server's", () => {
    expect(ago(-90)).toBe("now");
  });

  it("speaks the language given", () => {
    expect(ago(2 * 3600, "de")).toBe("vor 2 Stunden");
  });
});

describe("pageLocale", () => {
  afterEach(() => document.body.replaceChildren());

  function selector(currentLang: string) {
    const el = document.createElement("lang-selector");
    Object.assign(el, { currentLang });
    document.body.replaceChildren(el);
  }

  it("is the picked language, or the browser's for one Intl doesn't know", () => {
    expect(pageLocale()).toBeUndefined();
    selector("pt-BR");
    expect(pageLocale()).toBe("pt-BR");
    selector("debug");
    expect(pageLocale()).toBeUndefined();
    selector("not_a_tag!");
    expect(pageLocale()).toBeUndefined();
  });
});
