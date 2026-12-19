import type { LangSelector } from "./LangSelector";

/**
 * The page's language, for Intl's formatters; undefined (the browser's) when
 * it isn't one Intl knows, as the debug language isn't.
 */
export function pageLocale(): string | undefined {
  const lang =
    document.querySelector<LangSelector>("lang-selector")?.currentLang;
  if (lang === undefined || lang === "debug") return undefined;
  try {
    return Intl.getCanonicalLocales(lang)[0];
  } catch {
    return undefined;
  }
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/**
 * How long ago `date` was, in the page's language: "2 hours ago",
 * "yesterday", "now" under a minute.
 */
export function timeAgo(
  date: Date,
  now: Date = new Date(),
  locale: string | undefined = pageLocale(),
): string {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  // A clock a little behind the server's isn't "in 3 seconds".
  const seconds = Math.max(0, (now.getTime() - date.getTime()) / 1000);
  for (const [unit, size] of UNITS) {
    if (seconds >= size)
      return format.format(-Math.floor(seconds / size), unit);
  }
  return format.format(0, "second");
}
