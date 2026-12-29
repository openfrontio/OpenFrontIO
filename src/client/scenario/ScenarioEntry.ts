/**
 * How a scenario or custom map is shown wherever one is listed: as a card in
 * a grid (the scenario browser, the editor's start screen) or as a row (the
 * Solo and Host modals' lists). The lists own the button around it, since
 * what a click does differs; this draws what's in it.
 */

import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { translateText } from "../Utils";
import { scenarioThumbnailUrl } from "./ScenarioName";
import { ratingPercent } from "./ScenariosApi";

/** What is known about a published entry; older APIs leave some out. */
export interface ScenarioEntry {
  id: string;
  name: string;
  description: string;
  version: number;
  /** Null for one who never set a name; left out for the player's own. */
  author?: string | null;
  /** What it plays as ("scenario", "map"). */
  kinds?: string[];
  mapWidth?: number | null;
  mapHeight?: number | null;
  nations?: number | null;
  players?: number;
  upvotes?: number;
  downvotes?: number;
  publishedAt?: string | null;
}

const FRAME = "border border-white/10 bg-white/5";
const CLICKABLE = `${FRAME} text-left transition-colors hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-aquarius`;

/** The grid cards sit in. */
export const ENTRY_GRID =
  "grid gap-3 grid-cols-[repeat(auto-fill,minmax(13rem,1fr))]";
/** A card's frame, when the whole card is one button. */
export const ENTRY_CARD = `flex h-full w-full flex-col gap-2 rounded-xl p-2 ${CLICKABLE}`;
/** A card's frame, when it holds more than one control. */
export const ENTRY_CARD_FRAME = `relative flex h-full w-full flex-col gap-2 rounded-xl p-2 ${FRAME}`;
/** A row's frame, when the whole row is one button. */
export const ENTRY_ROW = `flex w-full items-center gap-3 rounded-xl p-2 ${CLICKABLE}`;
/** A row's frame, when it holds more than one control. */
export const ENTRY_ROW_FRAME = `flex w-full items-center gap-3 rounded-xl p-2 ${FRAME}`;

export const THUMBNAIL_CARD = "w-full aspect-[16/9]";
export const THUMBNAIL_ROW = "w-24 aspect-[16/9]";

/**
 * A scenario's picture, or a map icon when there is none or it fails to
 * load. Its size comes from the classes of the element itself.
 */
@customElement("scenario-thumbnail")
export class ScenarioThumbnail extends LitElement {
  @property({ type: String }) src: string | null = null;
  /** The `src` that failed, so another one is tried. */
  @state() private broken: string | null = null;

  createRenderRoot() {
    return this;
  }

  render() {
    if (this.src === null || this.src === this.broken) {
      return html`<div
        class="flex h-full w-full items-center justify-center text-white/30"
        data-thumbnail-placeholder
      >
        <svg
          class="size-8 max-h-3/5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          aria-hidden="true"
        >
          <path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14" />
        </svg>
      </div>`;
    }
    return html`<img
      class="h-full w-full object-cover"
      src=${this.src}
      alt=""
      loading="lazy"
      @error=${() => (this.broken = this.src)}
    />`;
  }
}

/** The picture at `src`, sized by `size`. */
export const thumbnail = (src: string | null, size: string): TemplateResult =>
  html`<scenario-thumbnail
    class="${size} block shrink-0 overflow-hidden rounded-md bg-black/30"
    .src=${src}
  ></scenario-thumbnail>`;

/** A published entry's picture. */
export const entryThumbnail = (
  entry: Pick<ScenarioEntry, "id" | "version">,
  size: string,
): TemplateResult =>
  thumbnail(scenarioThumbnailUrl(entry.id, entry.version), size);

/** The entry's rating, or null when its votes aren't known. */
export function entryRating(
  entry: Pick<ScenarioEntry, "upvotes" | "downvotes">,
): string | null {
  if (entry.upvotes === undefined || entry.downvotes === undefined) return null;
  const percent = ratingPercent(entry.upvotes, entry.downvotes);
  return percent === null
    ? translateText("scenario_browser.not_rated")
    : translateText("scenario_browser.rating", { percent });
}

/** The facts that are known about the entry, as short labels. */
export function entryFacts(entry: ScenarioEntry): string[] {
  const facts: string[] = [];
  if (entry.mapWidth && entry.mapHeight) {
    facts.push(`${entry.mapWidth}×${entry.mapHeight}`);
  }
  if (typeof entry.nations === "number") {
    facts.push(
      translateText("scenario_browser.nation_count", { count: entry.nations }),
    );
  }
  if (typeof entry.players === "number") {
    facts.push(
      translateText("scenario_browser.player_count", { count: entry.players }),
    );
  }
  const rating = entryRating(entry);
  if (rating !== null) facts.push(rating);
  if (entry.publishedAt) {
    facts.push(
      translateText("scenario_browser.published", {
        date: new Date(entry.publishedAt).toLocaleDateString(),
      }),
    );
  }
  return facts;
}

/** What the entry plays as, when that is known. */
export function entryBadges(entry: ScenarioEntry): TemplateResult[] {
  return (entry.kinds ?? [])
    .filter((k) => k === "scenario" || k === "map")
    .map(
      (k) =>
        html`<span
          class="shrink-0 rounded px-1.5 py-0.5 text-xs leading-4 ${
            k === "map"
              ? "bg-emerald-500/20 text-emerald-300"
              : "bg-sky-500/20 text-sky-300"
          }"
          data-kind=${k}
          >${translateText(`scenario_browser.badge_${k}`)}</span
        >`,
    );
}

/** Who made it; nothing for the player's own, which doesn't say. */
export function entryAuthor(
  entry: ScenarioEntry,
): TemplateResult | typeof nothing {
  if (entry.author === undefined) return nothing;
  return html`<div class="truncate text-[13px] leading-5 text-white/60">
    ${
      entry.author === null
        ? translateText("scenario_browser.unknown_author")
        : translateText("scenario_browser.by_author", { author: entry.author })
    }
  </div>`;
}

export function entryFactList(
  entry: ScenarioEntry,
): TemplateResult | typeof nothing {
  const facts = entryFacts(entry);
  if (facts.length === 0) return nothing;
  return html`<div
    class="flex flex-wrap gap-x-3 text-[13px] leading-5 text-white/60"
  >
    ${facts.map((f) => html`<span>${f}</span>`)}
  </div>`;
}

const nameLine = (entry: ScenarioEntry) =>
  html`<div class="flex min-w-0 items-center gap-2">
    <div class="min-w-0 flex-1 truncate font-semibold text-white">
      ${entry.name}
    </div>
    ${entryBadges(entry)}
  </div>`;

/** What an ENTRY_CARD holds. */
export const entryCard = (entry: ScenarioEntry): TemplateResult => html`
  ${entryThumbnail(entry, THUMBNAIL_CARD)}
  <div class="px-1 pb-1">
    ${nameLine(entry)} ${entryAuthor(entry)} ${entryFactList(entry)}
  </div>
`;

/** What an ENTRY_ROW holds. */
export const entryRow = (entry: ScenarioEntry): TemplateResult => html`
  ${entryThumbnail(entry, THUMBNAIL_ROW)}
  <div class="min-w-0 flex-1">
    ${nameLine(entry)} ${entryAuthor(entry)}
    ${
      entry.description === ""
        ? nothing
        : html`<div class="line-clamp-2 text-[13px] leading-5 text-white/60">
            ${entry.description}
          </div>`
    }
    ${entryFactList(entry)}
  </div>
`;

declare global {
  interface HTMLElementTagNameMap {
    "scenario-thumbnail": ScenarioThumbnail;
  }
}
