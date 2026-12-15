/// <reference lib="es2021.intl" />
import {
  getCurrentLanguage,
  hasOwnTranslation,
  translateText,
} from "../../Utils";

export interface EventTextPart {
  text: string;
  /** A filled-in value (a name, an amount), drawn in bold. */
  strong: boolean;
  /** An emoji, drawn larger than the text. */
  emoji?: boolean;
}

// Private-use characters around each marked value: one opens a bold value,
// one opens an emoji, one closes either. The translation puts the value where
// its language wants it, so the marks show where it ended up without
// searching the sentence for it.
const STRONG = "";
const CLOSE = "";
const EMOJI = "";
const MARKS = /[-]/g;
// The opening mark stays in the captured piece, to tell its kind.
const MARKED_VALUE = /([][^-]*)/;

/**
 * A list of values for one param, joined as the language joins a list
 * ("A, B and C"). Its values are marked when the param is; `rest` ends the
 * list unmarked, for what the list leaves out ("3 others").
 */
export interface EventList {
  values: readonly string[];
  rest?: string;
}

export type EventParam = string | number | EventList;

// In the language the sentence is shown in: a key not yet translated
// falls back to English, and translateText formats it in English too.
function joinList(items: string[], key: string): string {
  const language = hasOwnTranslation(key) ? getCurrentLanguage() : "en";
  try {
    return new Intl.ListFormat(language, {
      type: "conjunction",
    }).format(items);
  } catch {
    // A language code the browser does not know.
    return items.join(", ");
  }
}

/**
 * Translates `key` and returns the sentence in parts, with the values of the
 * params named in `strong` marked, and the value of the param named `emoji`
 * marked as an emoji. Only string values can be marked: a number goes to the
 * translation as a number, so its plural forms keep working.
 */
export function eventText(
  key: string,
  params: Record<string, EventParam>,
  strong: readonly string[],
  emoji?: string,
): EventTextPart[] {
  const wrap = (value: string, open: string) =>
    open + value.replace(MARKS, "") + CLOSE;
  const marked: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(params)) {
    const open =
      name === emoji ? EMOJI : strong.includes(name) ? STRONG : undefined;
    if (typeof value === "number") {
      marked[name] = value;
    } else if (typeof value === "string") {
      marked[name] = open ? wrap(value, open) : value;
    } else {
      const values = value.values.map((item) =>
        open ? wrap(item, open) : item,
      );
      marked[name] = joinList(
        value.rest === undefined ? values : [...values, value.rest],
        key,
      );
    }
  }
  // split() with a capture group: odd pieces are the marked values.
  return translateText(key, marked)
    .split(MARKED_VALUE)
    .map((piece, i): EventTextPart => {
      if (i % 2 === 0) {
        return { text: piece, strong: false };
      }
      const text = piece.slice(1);
      return piece[0] === EMOJI
        ? { text, strong: false, emoji: true }
        : { text, strong: true };
    })
    .filter((part) => part.text !== "");
}
