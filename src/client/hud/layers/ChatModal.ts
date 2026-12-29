import { LitElement, html } from "lit";
import { customElement, state } from "lit/decorators.js";

import {
  formatPlayerDisplayName,
  PlayerType,
} from "@openfront/engine-api/game/GameTypes";
import { GameView, PlayerView } from "../../view";

import { EventBus, GameEvent } from "@openfront/shared/EventBus";
import quickChatData from "resources/QuickChat.json";
import { CloseViewEvent, ShowChatMenuEvent } from "../../InputHandler";
import "../../components/OfIcon";
import { TransformHandler } from "../../TransformHandler";
import { SendQuickChatEvent } from "../../Transport";
import { hasOwnTranslation, translateText } from "../../Utils";
import {
  HUD_ICON_BUTTON,
  HUD_LABEL,
  hudModalHeader,
  hudSwitch,
} from "../HudModal";

export type QuickChatPhrase = {
  key: string;
  requiresPlayer: boolean;
};

export type QuickChatPhrases = Record<string, QuickChatPhrase[]>;

export const quickChatPhrases: QuickChatPhrases = quickChatData;

/** Opens quick chat aimed at a specific player. */
export class ShowPlayerChatEvent implements GameEvent {
  constructor(public readonly player: PlayerView) {}
}

// Where a phrase names a player; shown as a blank until one is picked.
const PLAYER_PLACEHOLDER = "[P1]";

// The phrases the chat panel shows unless "All phrases" is on.
const CORE_PHRASES = new Set([
  "help.troops",
  "help.gold",
  "help.alliance",
  "help.no_attack",
  "help.sorry_attack",
  "help.help_defend",
  "attack.attack",
  "attack.mirv",
  "attack.crown",
  "defend.defend",
  "defend.dont_attack",
  "greet.hello",
  "greet.good_luck",
  "greet.gg",
  "greet.thanks",
  "greet.oops",
  "misc.go",
  "misc.team_up",
  "warnings.betrayed",
  "warnings.mirv_ready",
  "warnings.renew_or_nuke",
]);

// Phrases the panel shows under another category than their key's. Display
// only: a phrase's key (its category included) goes over the wire and names
// its translations, so moving it for real would change both.
const SHOWN_UNDER: Record<string, string> = {
  "greet.oops": "misc",
  "misc.team_up": "attack",
};

const allPhrases = Object.entries(quickChatPhrases).flatMap(
  ([category, phrases]) => phrases.map((phrase) => ({ category, phrase })),
);

const fullKey = (category: string, phrase: QuickChatPhrase) =>
  `${category}.${phrase.key}`;

const phraseByKey = new Map(
  allPhrases.map((p) => [fullKey(p.category, p.phrase), p]),
);

const RECENT_KEY = "quick-chat-recent";
const MAX_RECENT = 10;

function loadRecent(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((k): k is string => typeof k === "string" && phraseByKey.has(k))
      .slice(0, MAX_RECENT);
  } catch (error) {
    console.warn("Failed to read recent quick chats from localStorage:", error);
    return [];
  }
}

type PhraseEntry = { category: string; phrase: QuickChatPhrase };

@customElement("chat-modal")
export class ChatModal extends LitElement {
  @state() public isOpen = false;
  /** A picked phrase that names a player, waiting for that player. */
  @state() private pending: {
    category: string;
    phrase: QuickChatPhrase;
  } | null = null;
  @state() private search = "";
  @state() private phraseSearch = "";
  /** Kept across opens: a player who wants every phrase keeps seeing them. */
  @state() private showAll = false;
  /** Full keys of the last phrases sent, newest first. */
  @state() private recent = loadRecent();

  createRenderRoot() {
    return this;
  }

  private recipient: PlayerView;
  private sender: PlayerView;
  public eventBus: EventBus;

  public g: GameView;
  public transformHandler: TransformHandler;

  public categories = [
    { id: "help" },
    { id: "attack" },
    { id: "defend" },
    { id: "greet" },
    { id: "misc" },
    { id: "warnings" },
  ];

  render() {
    if (!this.isOpen) {
      return null;
    }
    return html`
      <div
        class="fixed inset-0 z-10002 flex items-start justify-center bg-black/15 pt-4 sm:items-center sm:pt-0"
        @click=${(e: MouseEvent) =>
          e.target === e.currentTarget && this.close()}
      >
        <div
          class="hud-modal flex max-h-[calc(100dvh/var(--hud-zoom,1)-48px)] w-[min(44rem,calc(100vw/var(--hud-zoom,1)-24px))] flex-col overflow-hidden text-white"
          role="dialog"
          aria-labelledby="quick-chat-title"
          @contextmenu=${(e: MouseEvent) => e.preventDefault()}
          @wheel=${(e: WheelEvent) => e.stopPropagation()}
        >
          ${hudModalHeader({
            title: translateText("chat.title"),
            titleId: "quick-chat-title",
            subtitle: this.recipient?.displayName(),
            actions: this.pending ? null : this.renderAllPhrasesSwitch(),
            onClose: () => this.close(),
          })}
          <div class="flex flex-col gap-3 overflow-y-auto p-4">
            ${this.pending ? this.renderPlayerPicker() : this.renderPhrases()}
          </div>
        </div>
      </div>
    `;
  }

  private renderAllPhrasesSwitch() {
    return html`
      <button
        class="flex shrink-0 items-center gap-2 rounded-sm text-xs text-white/70 hover:text-white cursor-pointer
               focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-aquarius"
        role="switch"
        aria-checked=${this.showAll}
        @click=${() => (this.showAll = !this.showAll)}
      >
        ${translateText("chat.all_phrases")} ${hudSwitch(this.showAll)}
      </button>
    `;
  }

  private renderPhrases() {
    const sections = this.sections();
    const query = this.phraseQuery();
    return html`
      ${
        this.showAll
          ? html`<input
              class="h-8 shrink-0 rounded-lg px-3 text-sm text-white bg-white/6 ring-1 ring-inset ring-white/15 outline-none placeholder:text-white/55 focus:ring-aquarius"
              type="text"
              placeholder=${translateText("chat.search_phrases")}
              .value=${this.phraseSearch}
              @input=${(e: Event) =>
                (this.phraseSearch = (e.target as HTMLInputElement).value)}
              @keydown=${(e: KeyboardEvent) => {
                const first = sections[0]?.phrases[0];
                if (e.key === "Enter" && !e.isComposing && query && first) {
                  this.pickPhrase(first.category, first.phrase);
                }
              }}
            />`
          : null
      }
      ${
        sections.length === 0
          ? html`<p class="text-sm text-white/70">
              ${translateText("chat.no_phrases")}
            </p>`
          : sections.map(
              ({ id, phrases }) => html`
                <section>
                  <h3 class="mb-2 ${HUD_LABEL}">
                    ${translateText(`chat.cat.${id}`)}
                  </h3>
                  <div class="flex flex-wrap gap-1">
                    ${phrases.map((entry) => this.renderChip(entry))}
                  </div>
                </section>
              `,
            )
      }
    `;
  }

  private phraseQuery(): string {
    return this.showAll ? this.phraseSearch.trim().toLowerCase() : "";
  }

  /** Recent, then each category's core or all phrases; a search drops Recent. */
  private sections(): { id: string; phrases: PhraseEntry[] }[] {
    const query = this.phraseQuery();
    const sections = this.categories.map(({ id }) => ({
      id,
      phrases: allPhrases
        .filter((entry) => {
          const key = fullKey(entry.category, entry.phrase);
          return (
            (SHOWN_UNDER[key] ?? entry.category) === id &&
            (this.showAll || CORE_PHRASES.has(key)) &&
            (!query || this.matchesQuery(entry, query))
          );
        })
        // Core phrases first, so they keep their place when "All phrases"
        // is on; within each, phrases moved in from another category last.
        .sort(
          (a, b) =>
            Number(!CORE_PHRASES.has(fullKey(a.category, a.phrase))) -
              Number(!CORE_PHRASES.has(fullKey(b.category, b.phrase))) ||
            Number(a.category !== id) - Number(b.category !== id),
        ),
    }));
    if (!query) {
      sections.unshift({
        id: "recent",
        phrases: this.recent.flatMap((key) => phraseByKey.get(key) ?? []),
      });
    }
    return sections.filter(({ phrases }) => phrases.length > 0);
  }

  private matchesQuery({ category, phrase }: PhraseEntry, query: string) {
    const full = translateText(`chat.${category}.${phrase.key}`);
    return [full, this.chipLabel(category, phrase.key, full)].some((text) =>
      text.replace(PLAYER_PLACEHOLDER, "").toLowerCase().includes(query),
    );
  }

  private renderChip({ category, phrase }: PhraseEntry) {
    const full = translateText(`chat.${category}.${phrase.key}`);
    return html`
      <button
        class="max-w-[15rem] truncate rounded-lg px-3 py-1 text-start text-sm text-white
               bg-white/8 ring-1 ring-inset ring-white/20 transition-colors hover:bg-white/15 hover:ring-white/35
               active:bg-malibu-blue cursor-pointer
               focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-aquarius"
        title=${full.replace(PLAYER_PLACEHOLDER, "___")}
        @click=${() => this.pickPhrase(category, phrase)}
      >
        ${this.renderWithBlank(this.chipLabel(category, phrase.key, full))}
      </button>
    `;
  }

  // Long phrases have a short label for their chip; the rest show in full.
  // A language without its own short label shows the full phrase, which is
  // translated, rather than the English short label.
  private chipLabel(category: string, key: string, full: string): string {
    const shortKey = `chat.short.${category}.${key}`;
    return hasOwnTranslation(shortKey) ? translateText(shortKey) : full;
  }

  private renderWithBlank(text: string) {
    const [before, ...after] = text.split(PLAYER_PLACEHOLDER);
    if (after.length === 0) {
      return text;
    }
    return html`${before}<span
        class="inline-block w-6 mx-0.5 translate-y-0.5 border-b-[1.5px] border-white/80 align-baseline"
      ></span
      >${after.join(PLAYER_PLACEHOLDER)}`;
  }

  private renderPlayerPicker() {
    const { category, phrase } = this.pending!;
    const players = this.targetChoices();
    return html`
      <div class="flex items-center gap-2">
        <button
          class=${HUD_ICON_BUTTON}
          aria-label=${translateText("common.back")}
          @click=${() => (this.pending = null)}
        >
          <of-icon name="back" size="16"></of-icon>
        </button>
        <span class="font-medium">
          ${this.renderWithBlank(
            translateText(`chat.${category}.${phrase.key}`),
          )}
        </span>
      </div>
      <input
        class="h-8 shrink-0 rounded-lg px-3 text-sm text-white bg-white/6 ring-1 ring-inset ring-white/15 outline-none placeholder:text-white/55 focus:ring-aquarius"
        type="text"
        placeholder=${translateText("chat.search")}
        .value=${this.search}
        @input=${(e: Event) =>
          (this.search = (e.target as HTMLInputElement).value)}
        @keydown=${(e: KeyboardEvent) => {
          // Enter that confirms an IME composition isn't a pick.
          if (e.key === "Enter" && !e.isComposing && players.length > 0) {
            this.sendPending(players[0]);
          }
        }}
      />
      <div class="grid grid-cols-2 sm:grid-cols-3 gap-1">
        ${players.map(
          (player) => html`
            <button
              class="flex min-w-0 items-center gap-2 rounded-lg px-3 py-1.5 text-start text-sm
                     bg-white/6 ring-1 ring-inset ring-white/15 transition-colors hover:bg-white/10 cursor-pointer
                     focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-aquarius"
              @click=${() => this.sendPending(player)}
            >
              <span
                class="size-2.5 shrink-0 rounded-xs ring-1 ring-black/40"
                style="background: ${player.territoryColor().toHex()}"
              ></span>
              <span class="truncate">${player.displayName()}</span>
            </button>
          `,
        )}
      </div>
    `;
  }

  // Players already fighting me or the recipient are the likely subject of
  // the message, so they come first; then the biggest.
  private targetChoices(): PlayerView[] {
    const fighting = new Set<number>();
    for (const p of [this.sender, this.recipient]) {
      for (const a of [...p.incomingAttacks(), ...p.outgoingAttacks()]) {
        fighting.add(a.attackerID);
        fighting.add(a.targetID);
      }
    }
    fighting.delete(this.sender.smallID());
    fighting.delete(this.recipient.smallID());

    const query = this.search.trim().toLowerCase();
    return this.g
      .players()
      .filter(
        (p) =>
          p.isAlive() &&
          p.type() !== PlayerType.Bot &&
          // displayName() shows a staff tag in place of the clan tag, so
          // the real clan (null behind anonymous names) is searched too, as
          // "[CLAN] name".
          `${p.displayName()}\n${formatPlayerDisplayName(p.name(), p.clanTag())}`
            .toLowerCase()
            .includes(query),
      )
      .sort(
        (a, b) =>
          Number(fighting.has(b.smallID())) -
            Number(fighting.has(a.smallID())) ||
          b.numTilesOwned() - a.numTilesOwned(),
      );
  }

  protected updated() {
    // Ready to type a name as soon as the picker shows.
    if (this.pending) {
      const input = this.querySelector("input");
      if (input && document.activeElement !== input) input.focus();
    }
  }

  initEventBus(eventBus: EventBus) {
    this.eventBus = eventBus;
    eventBus.on(CloseViewEvent, () => {
      if (this.isOpen) {
        this.close();
      }
    });
    // The quick chat key: closes the modal if it's open, otherwise opens it
    // for the player under the cursor.
    eventBus.on(ShowChatMenuEvent, (e) => {
      if (this.isOpen) {
        this.close();
        return;
      }
      const myPlayer = this.g.myPlayer();
      if (!myPlayer?.isAlive()) return;
      const cell = this.transformHandler.screenToWorldCoordinates(e.x, e.y);
      if (!this.g.isValidCoord(cell.x, cell.y)) return;
      const owner = this.g.owner(this.g.ref(cell.x, cell.y));
      if (!owner.isPlayer() || owner === myPlayer) return;
      this.open(myPlayer, owner as PlayerView);
    });
    eventBus.on(ShowPlayerChatEvent, (e) => {
      const myPlayer = this.g.myPlayer();
      if (myPlayer?.isAlive()) this.open(myPlayer, e.player);
    });
  }

  private remember(key: string) {
    this.recent = [key, ...this.recent.filter((k) => k !== key)].slice(
      0,
      MAX_RECENT,
    );
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
    } catch (error) {
      console.warn("Failed to save recent quick chats to localStorage:", error);
    }
  }

  // A phrase without a player sends right away; one that names a player
  // asks for the player first.
  private pickPhrase(category: string, phrase: QuickChatPhrase) {
    if (phrase.requiresPlayer) {
      this.search = "";
      this.pending = { category, phrase };
      return;
    }
    this.send(`${category}.${phrase.key}`);
  }

  private sendPending(target: PlayerView) {
    const { category, phrase } = this.pending!;
    this.send(`${category}.${phrase.key}`, target);
  }

  private send(quickChatKey: string, target?: PlayerView) {
    if (this.sender && this.recipient) {
      this.eventBus.emit(
        new SendQuickChatEvent(this.recipient, quickChatKey, target?.id()),
      );
      this.remember(quickChatKey);
    }
    this.close();
  }

  public open(sender?: PlayerView, recipient?: PlayerView) {
    if (sender && recipient) {
      this.recipient = recipient;
      this.sender = sender;
    }
    this.pending = null;
    this.search = "";
    this.phraseSearch = "";
    this.isOpen = true;
  }

  public close() {
    this.isOpen = false;
    this.pending = null;
    this.search = "";
    this.phraseSearch = "";
  }

  public setRecipient(value: PlayerView) {
    this.recipient = value;
  }

  public setSender(value: PlayerView) {
    this.sender = value;
  }

  /** Opens straight to the player picker for a phrase (radial menu). */
  public openWithSelection(
    categoryId: string,
    phraseKey: string,
    sender?: PlayerView,
    recipient?: PlayerView,
  ) {
    this.open(sender, recipient);
    const phrase = quickChatPhrases[categoryId]?.find(
      (p) => p.key === phraseKey,
    );
    if (phrase) {
      this.pickPhrase(categoryId, phrase);
    }
  }
}
