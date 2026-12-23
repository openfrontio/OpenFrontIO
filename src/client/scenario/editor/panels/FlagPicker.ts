/**
 * A nation's flag, picked from a searchable list that shows each flag, in
 * place of a select of a thousand bare names.
 */

import { html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { translateText } from "../../../Utils";
import { flagUrl } from "../../FlagUrl";
import { INPUT } from "../EditorControls";
import { nationFlag } from "./NationRow";

export interface FlagChoice {
  code: string;
  name: string;
}

/** Lower case, without accents, so "aland" finds "Åland". */
function folded(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

/**
 * The flags whose name or code holds `query`; those whose name starts with it
 * first. "No flag" (null) leads the list while nothing is typed.
 */
export function flagMatches(
  flags: readonly FlagChoice[],
  query: string,
): (FlagChoice | null)[] {
  const q = folded(query);
  if (q === "") return [null, ...flags];
  const starts: FlagChoice[] = [];
  const holds: FlagChoice[] = [];
  for (const flag of flags) {
    const name = folded(flag.name);
    if (name.startsWith(q)) starts.push(flag);
    else if (name.includes(q) || folded(flag.code).includes(q)) {
      holds.push(flag);
    }
  }
  return [...starts, ...holds];
}

@customElement("flag-picker")
export class FlagPicker extends LitElement {
  /** The picked flag's code; null for none. */
  @property({ attribute: false }) value: string | null = null;
  @property({ attribute: false }) flags: readonly FlagChoice[] = [];
  @property({ attribute: false }) onPick: (code: string | null) => void =
    () => {};
  @property() label = "";

  @state() private open = false;
  @state() private query = "";
  /** The highlighted entry of the list, which Enter picks. */
  @state() private active = 0;

  private readonly listId = `flag-list-${Math.random().toString(36).slice(2)}`;

  createRenderRoot() {
    return this;
  }

  private readonly onOutside = (e: PointerEvent) => {
    if (!e.composedPath().includes(this)) this.close();
  };

  /** Stops listening for a click outside, while the list is open. */
  private stopOutside: (() => void) | null = null;

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopOutside?.();
    this.stopOutside = null;
  }

  private results(): (FlagChoice | null)[] {
    return flagMatches(this.flags, this.query);
  }

  private async show() {
    this.open = true;
    this.query = "";
    const matches = this.results();
    this.active = Math.max(
      0,
      matches.findIndex((m) => (m?.code ?? null) === this.value),
    );
    this.stopOutside?.();
    document.addEventListener("pointerdown", this.onOutside, true);
    this.stopOutside = () =>
      document.removeEventListener("pointerdown", this.onOutside, true);
    await this.updateComplete;
    this.querySelector<HTMLInputElement>("input")?.focus();
    this.scrollActive("center");
  }

  private close(refocus = false) {
    if (!this.open) return;
    this.open = false;
    this.stopOutside?.();
    this.stopOutside = null;
    if (refocus) {
      void this.updateComplete.then(() =>
        this.querySelector<HTMLButtonElement>("button")?.focus(),
      );
    }
  }

  private pick(choice: FlagChoice | null) {
    this.onPick(choice?.code ?? null);
    this.close(true);
  }

  private scrollActive(block: ScrollLogicalPosition = "nearest") {
    this.querySelector(`#${this.listId}-${this.active}`)?.scrollIntoView?.({
      block,
    });
  }

  private onKeyDown(e: KeyboardEvent) {
    // Keys that confirm or move within IME input belong to the IME. Its
    // Escape still stops here, so the editor doesn't clear its selection.
    if (e.isComposing) {
      if (e.key === "Escape") e.stopPropagation();
      return;
    }
    const matches = this.results();
    const move = (to: number) => {
      e.preventDefault();
      this.active = Math.min(Math.max(to, 0), matches.length - 1);
      void this.updateComplete.then(() => this.scrollActive());
    };
    switch (e.key) {
      case "ArrowDown":
        return move(this.active + 1);
      case "ArrowUp":
        return move(this.active - 1);
      case "PageDown":
        return move(this.active + 8);
      case "PageUp":
        return move(this.active - 8);
      case "Enter":
        e.preventDefault();
        if (matches.length > 0) this.pick(matches[this.active]);
        return;
      case "Escape":
        // The editor's own Escape (clearing a selection) waits.
        e.preventDefault();
        e.stopPropagation();
        this.close(true);
        return;
      case "Tab":
        this.close();
    }
  }

  private nameOf(code: string | null): string {
    if (code === null) return translateText("scenario_editor.no_flag");
    return this.flags.find((f) => f.code === code)?.name ?? code;
  }

  render() {
    return html`
      <button
        type="button"
        class="${INPUT} flex w-full items-center gap-2 text-left hover:border-white/25"
        aria-label=${this.label}
        aria-haspopup="listbox"
        aria-expanded=${this.open}
        @click=${() => (this.open ? this.close() : this.show())}
      >
        ${nationFlag(this.value)}
        <span class="min-w-0 flex-1 truncate text-xs"
          >${this.nameOf(this.value)}</span
        >
        <svg
          class="h-4 w-4 shrink-0 text-white/60 transition-transform ${
            this.open ? "rotate-180" : ""
          }"
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            fill-rule="evenodd"
            d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 10.94l3.71-3.71a.75.75 0 1 1 1.06 1.06l-4.24 4.24a.75.75 0 0 1-1.06 0L5.21 8.29a.75.75 0 0 1 .02-1.08z"
            clip-rule="evenodd"
          />
        </svg>
      </button>
      ${this.open ? this.renderPanel() : nothing}
    `;
  }

  private renderPanel() {
    const matches = this.results();
    return html`<div
      class="mt-1 flex flex-col gap-1 rounded-lg border border-white/15 bg-black/60 p-1.5"
    >
      <input
        type="text"
        class="${INPUT} w-full text-xs"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded="true"
        aria-controls=${this.listId}
        aria-activedescendant=${
          matches.length > 0 ? `${this.listId}-${this.active}` : nothing
        }
        placeholder=${translateText("scenario_editor.search_flags")}
        autocomplete="off"
        spellcheck="false"
        .value=${this.query}
        @input=${(e: Event) => {
          this.query = (e.target as HTMLInputElement).value;
          this.active = 0;
          void this.updateComplete.then(() => this.scrollActive());
        }}
        @keydown=${(e: KeyboardEvent) => this.onKeyDown(e)}
      />
      ${
        matches.length === 0
          ? html`<p class="px-2 py-3 text-center text-xs text-white/60">
              ${translateText("scenario_editor.no_flags_found")}
            </p>`
          : html`<ul
              id=${this.listId}
              class="flex max-h-64 flex-col overflow-y-auto"
              role="listbox"
              aria-label=${this.label}
            >
              ${matches.map((m, i) => this.renderOption(m, i))}
            </ul>`
      }
    </div>`;
  }

  private renderOption(m: FlagChoice | null, i: number) {
    const code = m?.code ?? null;
    const picked = code === this.value;
    const active = i === this.active;
    return html`<li
      id="${this.listId}-${i}"
      role="option"
      aria-selected=${picked}
      class="flex h-8 shrink-0 cursor-pointer items-center gap-2.5 rounded-md px-2 text-xs ${
        active ? "bg-white/15" : ""
      } ${picked ? "text-aquarius" : "text-white"}"
      title=${m?.name ?? nothing}
      @pointerenter=${() => (this.active = i)}
      @click=${() => this.pick(m)}
    >
      ${
        m === null
          ? html`<span
              class="h-3 w-4.5 shrink-0 rounded-xs border border-dashed border-white/30"
              aria-hidden="true"
            ></span>`
          : html`<img
              class="h-4 w-6 shrink-0 rounded-xs object-cover"
              src=${flagUrl(m.code) ?? ""}
              alt=""
              loading="lazy"
            />`
      }
      <span class="min-w-0 flex-1 truncate"
        >${m?.name ?? translateText("scenario_editor.no_flag")}</span
      >
      ${picked ? html`<span aria-hidden="true">✓</span>` : nothing}
    </li>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "flag-picker": FlagPicker;
  }
}
