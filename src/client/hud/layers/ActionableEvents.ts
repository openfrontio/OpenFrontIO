import { MessageType, Tick } from "@openfront/engine-api/game/GameTypes";
import {
  AllianceExtensionUpdate,
  AllianceRequestReplyUpdate,
  AllianceRequestUpdate,
  BrokeAllianceUpdate,
  GameUpdateType,
} from "@openfront/engine-api/game/GameUpdates";
import { EventBus } from "@openfront/shared/EventBus";
import { html, LitElement } from "lit";
import { customElement, state } from "lit/decorators.js";
import { ifDefined } from "lit/directives/if-defined.js";
import { repeat } from "lit/directives/repeat.js";
import "../../components/OfIcon";
import type { OfIconName } from "../../components/OfIcon";
import { Controller } from "../../Controller";
import { PlaySoundEffectEvent } from "../../sound/Sounds";
import { GoToPlayerEvent } from "../../TransformHandler";
import {
  SendAllianceExtensionIntentEvent,
  SendAllianceRejectIntentEvent,
  SendAllianceRequestIntentEvent,
} from "../../Transport";
import { UIState } from "../../UIState";
import {
  clickAt,
  ClickAt,
  DOUBLE_CLICK_MS,
  isSecondClick,
} from "../../utilities/DoubleClick";
import { renderDuration, translateText } from "../../Utils";
import { GameView, PlayerView } from "../../view";
import { requestTicksLeft, ticksToSeconds } from "../GameTicks";
import { keepPressKeysFromGame, pressWithoutFocus } from "../HudKeys";
import { timeLeftLine } from "../TimeLeftLine";
import { TINT } from "../Tint";
import { allianceRenewals } from "./AllianceRenewals";
import { eventText } from "./EventText";

type CardAction = "focus" | "accept" | "reject" | "renew" | "ignore";

// Look. Sizes, colours, radii and spacing of each part live here, so a
// change of look is one edit. The templates below only hold structure.

// The same flat block as the events feed above. The sentence starts in the
// feed's 20px icon column, on the same edge as the event text.
const LIST =
  "flex flex-col w-full min-[1200px]:w-96 max-w-full pointer-events-auto";
// The cards scroll when they alone are taller than the room under the top
// HUD (index.html). The scroller reaches past them on the start side and the
// top, so their shadow is not cut; that margin lets clicks through to the
// map, except while the cards overflow. Not on the end side: the cards meet
// the screen's edge there, and the scrollbar must stay on screen.
const SCROLLER =
  "min-h-0 -ms-4 ps-4 -mt-2 pt-2 overflow-x-hidden overflow-y-auto pointer-events-none data-overflowing:pointer-events-auto [scrollbar-width:thin] [scrollbar-color:rgb(255_255_255_/_0.35)_transparent]";
// A new card opens its height, so the feed above glides instead of jumping.
// The card's space above it is a margin inside the opening part, so it
// opens with the card. Its one column never asks for more than the column
// it is in.
const SPACE = "grid grid-rows-[1fr] grid-cols-[minmax(0,1fr)]";
const OPENING = "animate-card-open motion-reduce:animate-none";
// Positioned and clipped for the time-left line on its bottom edge.
const CARD =
  "hud-panel relative overflow-hidden rounded-lg sm:max-lg:landscape:rounded-l-none mt-1 p-2 text-white animate-card-rise motion-reduce:animate-none";
// Positioned, so the content draws over a renewal's tint.
const HEAD = "relative grid grid-cols-[1.25rem_minmax(0,1fr)_auto] gap-x-2";
const ICON_SIZE = 16;
// One text line tall, so a wrapped sentence keeps the icon on its first line.
const MARK =
  "flex h-5 lg:h-6 items-center justify-center transition-colors duration-100";
const FOCUS_RING =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-aquarius";
// On a renewal card, the line saying the ally wants to renew takes the
// title's place.
const AGREED_TEXT = "font-normal text-white/80";
const AGREED_NAME = "font-semibold text-white";
const TITLE = `min-w-0 self-baseline cursor-pointer aria-disabled:cursor-default rounded-sm text-start text-sm/5 lg:text-base/6 font-semibold wrap-anywhere transition-colors duration-100 pointer-fine:hover:text-aquarius ${FOCUS_RING}`;
// On the title's first baseline. The minimum width keeps the title from
// shifting when the count drops a digit.
const SECONDS =
  "min-w-[3ch] self-baseline text-end text-[13px]/5 lg:text-sm/5 font-semibold tabular-nums text-white/70 transition-opacity duration-100 motion-reduce:transition-none";
// Labels keep today's 12px until the card takes its 384px width at 1200px
// (from 1024px it is only 262px wide), and the sides stay narrow, so the
// three buttons still share a line where they did before the icons.
// A button is never narrower than its label: one that does not fit wraps
// to the next line, and a label longer than the whole row wraps inside it.
// In a row under 15rem (a phone on its side, a tablet upright), where the
// three no longer fit, Focus takes a line of its own, so the two answers
// share the one under it, with narrower sides. The row is the container, as
// the card is as wide as its content where the column has room; as a
// container the row has no content width of its own, so it asks for 18rem,
// the width of the three buttons on one line at their largest, and a short
// title still leaves them that room where there is. It is only asked for:
// in a narrower column the card takes the column's width (SPACE).
// Once answered, the other buttons close up (inert) and the gap with them,
// so the chosen one takes the row.
const ACTIONS =
  "@container [contain-intrinsic-inline-size:18rem] relative mt-2 flex flex-wrap transition-[gap] duration-120 ease-out motion-reduce:transition-none";
const BUTTON = `inline-flex min-h-8 lg:min-h-9 min-w-fit max-w-full items-center justify-center gap-1 overflow-hidden text-center inert:whitespace-nowrap rounded-md px-2.5 py-1 @max-2xs:px-2 text-xs min-[1200px]:text-sm font-semibold cursor-pointer disabled:cursor-default aria-disabled:cursor-default transition-[color,background-color,flex-grow,max-width,padding,opacity] duration-120 ease-out motion-reduce:transition-none inert:min-w-0 inert:max-w-0 inert:grow-0 inert:px-0 inert:opacity-0 ${FOCUS_RING}`;
const QUIET = "bg-white/6 pointer-fine:hover:bg-white/10 active:bg-white/15";
// Hover darkens: the lighter shades hold white text under 4.5:1.
const YES = "flex-1 bg-green-700 pointer-fine:hover:bg-green-800";
const NO = "flex-1 bg-red-600 pointer-fine:hover:bg-red-700";
// The chosen button's icon pops once.
const POP = "animate-card-answer-pop motion-reduce:animate-none";
// An alliance about to end is the more urgent card: it carries the tint of
// the feed's warning rows, and an hourglass where a request has a handshake.
// Renew settles it, so the tint fades and the card shows the green of the
// answer alone, as an accepted request does. Ignore leaves it: the alliance
// still ends.
const RENEWAL_TINT =
  "text-yellow-400 transition-opacity duration-150 motion-reduce:transition-none in-data-[answered=renew]:opacity-0";
// The card's edge, over the panel's own hairline: a child, since the panel
// keeps its own shadow. It takes the answer's colour.
const EDGE =
  "pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset transition-shadow duration-100";

// A card whose question is gone (it lapsed, the game rejected it, or its
// alliance ended) greys out at once, then fades, and leaves an empty space of its
// height, so the cards above stay where the pointer expects them. The space
// still takes clicks: nothing under it hears them. It closes once the
// pointer is off the stack (holdsSlots).
const ENDED_CARD = "*:grayscale *:opacity-50";
const ENDING = "animate-card-ended motion-reduce:animate-card-ended-still";
// The fade leaves the space at 0 opacity: the close starts from there.
const CLOSING =
  "opacity-0 animate-card-close motion-reduce:animate-card-close-still";

// How an answer shows while the card holds it, and how long it holds: a yes
// longer than a no. Then it folds away, and the fold's end removes it. The
// time-left line refills in the answer's colour. A card only holds its
// answer when it is the one card open: with others waiting, it goes at once,
// so the next answer is a click away (answerCard). Either way the second
// click of a double click could land on the map, where a click attacks: it
// is dropped (guardSecondClick).
interface Answer {
  fold: string;
  edge: string;
  mark: string;
  title?: string;
  line?: string;
}
const ACCEPTED: Answer = {
  fold: "animate-card-accepted motion-reduce:animate-card-accepted-still",
  edge: "ring-green-400/55",
  mark: "text-green-400",
  line: "bg-green-400 transition-[width,background-color] duration-150 ease-out",
};
const REJECTED: Answer = {
  fold: "animate-card-declined motion-reduce:animate-card-declined-still",
  edge: "ring-red-400/50",
  mark: "text-red-400",
  title: "text-white/60",
  line: "bg-red-400 transition-[width,background-color] duration-150 ease-out",
};
// Ignore is no answer to the ally: no colour, the line runs on.
const IGNORED: Answer = {
  fold: "animate-card-declined motion-reduce:animate-card-declined-still",
  edge: "ring-transparent",
  mark: "text-yellow-400",
};

const CARD_BUTTON: Record<
  CardAction,
  { look: string; icon?: OfIconName; answer?: Answer }
> = {
  focus: { look: `flex-none @max-[15rem]:basis-full ${QUIET}`, icon: "focus" },
  accept: { look: YES, icon: "check", answer: ACCEPTED },
  reject: { look: NO, icon: "close", answer: REJECTED },
  renew: { look: YES, answer: ACCEPTED },
  ignore: { look: `flex-1 ${QUIET}`, answer: IGNORED },
};

interface ActionableEvent {
  id: number;
  description: string;
  /** The other player's name, for the line read out when the card ends. */
  name: string;
  type: MessageType;
  createdAt: number;
  focusID: number;
  buttons: {
    kind: CardAction;
    text: string;
    action: () => void;
    preventClose?: boolean;
  }[];
  allianceID?: number;
  duration?: Tick;
  requestorID: number;
  /** The line read out when the card arrived, with the time it gave. */
  spoken?: string;
  /** The button that answered the card, while the card shows the answer. */
  answered?: CardAction;
  /** When the card last moved for something other than an answer here. */
  movedAt?: number;
  /** Why the card's question is gone: it greys out, then leaves a space. */
  ended?: EndReason;
  /** The line read out when the card's question went. */
  endSpoken?: string;
  /** The card has faded: what is left is its empty space. */
  faded?: boolean;
  /** The empty space is closing. */
  closing?: boolean;
  /** The step whose animation was checked for (endsWithoutAnimation). */
  checked?: "fade" | "close";
  /** A renewal prompt's ally asked to renew: the title says so. */
  agreed?: boolean;
  /** The line read out when the ally asked after the card arrived. */
  agreedSpoken?: string;
}

// A request lapses. Otherwise the question is just gone: the game rejected
// the request for another reason, its sender died, or a renewal prompt's
// alliance ended.
type EndReason = "expired" | "closed";

// A lapsed request is read out with the requestor's name. Any other end is
// in the events feed already (the nuke or attack, the death, the alliance's
// end), which reads it out.
const END_LINE: Partial<Record<EndReason, string>> = {
  expired: "events_display.request_expired",
};

// After a touch on the stack, it counts as under the finger this long, as
// a touch screen has no hover to say when the finger has gone.
const TOUCH_HOLD_MS = 1500;

// A pointer's click on a card that moved under it this recently was aimed
// at what was there before.
const MOVED_CARD_MS = 500;

// The buttons that stand for the same answer on either kind of card, so
// focus can go from one card's answer to the same answer on the next.
const ROLE: Record<CardAction, CardAction[]> = {
  focus: ["focus"],
  accept: ["accept", "renew"],
  renew: ["accept", "renew"],
  reject: ["reject", "ignore"],
  ignore: ["reject", "ignore"],
};

const isPressKey = (e: KeyboardEvent) =>
  e.key === "Enter" || e.key === " " || e.code === "Space";

// An answered card stays until its fold ends: the reply, the expiry and a
// withdrawn request do not cut it short. An ended card waits for nothing.
const isOpen = (event: ActionableEvent) =>
  event.answered === undefined && event.ended === undefined;

@customElement("actionable-events")
export class ActionableEvents extends LitElement implements Controller {
  public eventBus: EventBus;
  public game: GameView;
  public uiState: UIState;

  private active = false;
  private events: ActionableEvent[] = [];
  private nextEventId = 0;
  // allianceID -> last checked at tick
  private alliancesCheckedAt = new Map<number, Tick>();
  @state() private _isVisible = false;
  // The click that last answered a card, and the end of the time its double
  // click's second click could still come.
  private answeredBy: ClickAt | null = null;
  private guardEnd: ReturnType<typeof setTimeout> | null = null;

  // Until a double click's time is over, the second click of one that began
  // on a card's answer is taken before anything under it sees it.
  private guardSecondClick(e: MouseEvent) {
    this.endGuard();
    this.answeredBy = clickAt(e);
    window.addEventListener("pointerdown", this.dropSecondClick, true);
    window.addEventListener("click", this.dropSecondClick, true);
    this.guardEnd = setTimeout(() => this.endGuard(), DOUBLE_CLICK_MS);
  }

  private dropSecondClick = (e: MouseEvent) => {
    if (e.type === "click" && e.detail === 0) return;
    if (!isSecondClick(this.answeredBy, e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    // A double click has one second click: a click after it is meant.
    if (e.type === "click") this.endGuard();
  };

  private endGuard() {
    window.removeEventListener("pointerdown", this.dropSecondClick, true);
    window.removeEventListener("click", this.dropSecondClick, true);
    if (this.guardEnd !== null) clearTimeout(this.guardEnd);
    this.guardEnd = null;
    this.answeredBy = null;
  }

  // The card the last press went down on, or null when it went down
  // anywhere else. A card can go and another slide under a press that is
  // still down; the browser then sends the click to the card under it.
  private pressedCard: number | null = null;

  private notePress = (e: PointerEvent) => {
    const card =
      e.target instanceof Element
        ? e.target.closest<HTMLElement>("[data-card-id]")
        : null;
    this.pressedCard =
      card && this.contains(card) ? Number(card.dataset.cardId) : null;
  };

  // Whether a click on one of the card's buttons is meant for it. A
  // keyboard's click is: it has no place. A pointer's is only if the press
  // went down on this card, and the card was not just moved under it.
  private meantFor(e: MouseEvent, event: ActionableEvent): boolean {
    if (e.detail === 0) return true;
    if (this.pressedCard !== event.id) return false;
    return (
      event.movedAt === undefined ||
      performance.now() - event.movedAt >= MOVED_CARD_MS
    );
  }

  // The cards above a card that leaves drop into its place: a pointer on
  // them was aiming at something else.
  private markMovedAbove(gone: ActionableEvent) {
    const now = performance.now();
    for (const event of this.events) {
      if (event.id > gone.id) event.movedAt = now;
    }
  }

  // Takes the cards out at once, outside an answer here: they leave a hole
  // that the cards above them close.
  private dropEvents(drop: (event: ActionableEvent) => boolean): boolean {
    const gone = this.events.filter(drop);
    if (gone.length === 0) return false;
    this.events = this.events.filter((event) => !drop(event));
    for (const event of gone) this.markMovedAbove(event);
    return true;
  }

  // Answers the card from one of its buttons. The one card open shows its
  // answer, then folds away. With others open, it goes at once, so the next
  // answer is a click away.
  private answerCard(
    e: MouseEvent,
    event: ActionableEvent,
    kind: CardAction,
  ): void {
    const open = this.events.filter(isOpen);
    if (open.length < 2) {
      event.answered = kind;
      // A keyboard's click has no place: it's never half of a double click.
      if (e.detail > 0) this.guardSecondClick(e);
      this.requestUpdate();
      return;
    }
    // In the bottom-anchored stack, the open card above drops into the
    // answered card's place, and a second click there answers it, as fast
    // clicking did before. With none above (the top card), nothing takes
    // the place: the second click would fall on the feed or the map. A
    // card of the other kind (a renewal after a request, or a request after
    // a renewal) is not the answer the player was clicking through: the
    // second click is dropped, and the card takes the pointer only once it
    // has been still for a moment.
    const above = open.filter((o) => o.id > event.id);
    const below = open.filter((o) => o.id < event.id);
    const dropsIn = above.reduce<ActionableEvent | null>(
      (a, b) => (a === null || b.id < a.id ? b : a),
      null,
    );
    const otherKind = dropsIn !== null && dropsIn.type !== event.type;
    if (otherKind) dropsIn.movedAt = performance.now();
    if (e.detail > 0 && (dropsIn === null || otherKind)) {
      this.guardSecondClick(e);
    }
    const card = this.querySelector(`[data-card-id="${event.id}"]`);
    const hadFocus = card?.contains(document.activeElement) ?? false;
    this.events = this.events.filter((o) => o !== event);
    this.requestUpdate();
    if (!hadFocus) return;
    // Focus goes to the same answer on the card that takes the place, or,
    // when the top card went, on the card below it.
    const next =
      dropsIn ??
      below.reduce<ActionableEvent | null>(
        (a, b) => (a === null || b.id > a.id ? b : a),
        null,
      );
    if (next === null) return;
    void this.updateComplete.then(() => {
      const nextCard = this.querySelector(`[data-card-id="${next.id}"]`);
      const target = ROLE[kind]
        .map((role) =>
          nextCard?.querySelector<HTMLElement>(`[data-card-action="${role}"]`),
        )
        .find((button) => button);
      target?.focus();
    });
  }

  private onCardClick(
    e: MouseEvent,
    event: ActionableEvent,
    btn: ActionableEvent["buttons"][number],
  ) {
    if (event.ended !== undefined || !this.meantFor(e, event)) return;
    btn.action();
    if (btn.preventClose) {
      this.requestUpdate();
      return;
    }
    this.answerCard(e, event, btn.kind);
  }

  // Holding Enter repeats its press, which would answer card after card as
  // each one takes the last one's place and focus. Space presses on its
  // release, but is held back the same way.
  private onListKeydown = (e: KeyboardEvent) => {
    if (e.repeat && isPressKey(e)) e.preventDefault();
    keepPressKeysFromGame(e);
  };

  // Whether new cards' lines and ended cards' lines are read out this tick.
  private speaking = false;

  // The card's question is gone: it greys out where it is, and its buttons
  // stop answering.
  private endCard(event: ActionableEvent, reason: EndReason) {
    event.ended = reason;
    const line = END_LINE[reason];
    if (this.speaking && line !== undefined) {
      event.endSpoken = translateText(line, { name: event.name });
    }
    this.requestUpdate();
  }

  // What keeps the empty spaces open: the pointer on the stack, focus in
  // it, or a touch on it, down or lifted within the last moment.
  private pointerOnStack = false;
  private touchDown = false;
  private touchHold: ReturnType<typeof setTimeout> | null = null;

  // Focus is read where it is, not followed: a focused button that goes
  // with its card sends no focusout to the stack.
  private holdsSlots(focusLeaving = false): boolean {
    const list = this.querySelector("[data-cards]");
    return (
      this.pointerOnStack ||
      this.touchDown ||
      this.touchHold !== null ||
      (!focusLeaving && (list?.contains(document.activeElement) ?? false))
    );
  }

  private closeSlots(focusLeaving = false) {
    if (this.holdsSlots(focusLeaving)) return;
    for (const event of this.events) {
      if (event.faded && !event.closing) this.startClose(event);
    }
  }

  // The space starts to close, so the cards above start to drop.
  private startClose(event: ActionableEvent) {
    event.closing = true;
    this.markMovedAbove(event);
    this.requestUpdate();
  }

  private onStackPointer = (e: PointerEvent) => {
    // A card can come under a mouse that has not moved, with no
    // pointerenter: a press or a move says the pointer is there.
    if (e.pointerType !== "touch") {
      this.pointerOnStack = true;
      return;
    }
    if (e.type !== "pointerdown") return;
    this.touchDown = true;
    this.endTouchHold();
  };

  private onStackLeave = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    this.pointerOnStack = false;
    this.closeSlots();
  };

  // The finger lifts, or the browser takes it over to scroll: the stack
  // stays held a moment longer.
  private onStackTouchEnd = (e: PointerEvent) => {
    if (e.pointerType !== "touch") return;
    this.touchDown = false;
    this.holdAfterTouch();
  };

  // A scroll the finger drives keeps the hold going.
  private onStackScroll = () => {
    if (this.touchHold !== null) this.holdAfterTouch();
  };

  private holdAfterTouch() {
    this.endTouchHold();
    this.touchHold = setTimeout(() => {
      this.touchHold = null;
      this.closeSlots();
    }, TOUCH_HOLD_MS);
  }

  private endTouchHold() {
    if (this.touchHold !== null) clearTimeout(this.touchHold);
    this.touchHold = null;
  }

  private onStackFocusOut = (e: FocusEvent) => {
    const list = e.currentTarget as HTMLElement;
    if (e.relatedTarget instanceof Node && list.contains(e.relatedTarget)) {
      return;
    }
    this.closeSlots(true);
  };

  // The fade is over: the card is an empty space, which closes at once
  // unless the stack is held.
  private fadeDone(event: ActionableEvent) {
    if (event.faded) return;
    event.faded = true;
    if (!this.holdsSlots()) this.startClose(event);
    this.requestUpdate();
  }

  // The space has closed: the cards above drop into it.
  private closeDone(event: ActionableEvent) {
    const index = this.events.indexOf(event);
    if (index === -1) return;
    this.removeEvent(index);
    this.markMovedAbove(event);
    this.requestUpdate();
  }

  // Where the browser runs no animation for a step (animations turned off),
  // no animationend would come: the step ends at once.
  private endsWithoutAnimation() {
    for (const event of this.events) {
      const step = event.closing ? "close" : event.ended ? "fade" : undefined;
      if (step === undefined || event.checked === step) continue;
      if (step === "fade" && event.faded) continue;
      event.checked = step;
      const space = this.querySelector<HTMLElement>(
        `[data-card-space="${event.id}"]`,
      );
      if (
        space === null ||
        typeof space.getAnimations !== "function" ||
        space.getAnimations().length > 0
      ) {
        continue;
      }
      if (step === "fade") this.fadeDone(event);
      else this.closeDone(event);
    }
  }

  private updateMap = [
    [GameUpdateType.AllianceRequest, this.onAllianceRequestEvent.bind(this)],
    [
      GameUpdateType.AllianceRequestReply,
      this.onAllianceRequestReplyEvent.bind(this),
    ],
    [GameUpdateType.BrokeAlliance, this.onBrokeAllianceEvent.bind(this)],
    [
      GameUpdateType.AllianceExtension,
      this.onAllianceExtensionEvent.bind(this),
    ],
  ] as const;

  createRenderRoot() {
    return this;
  }

  // Marks the scroller while the cards are taller than it.
  private scrollerResize: ResizeObserver | null = null;
  private observedScroller: HTMLElement | null = null;

  protected updated() {
    this.endsWithoutAnimation();
    const scroller = this.querySelector<HTMLElement>("[data-cards]");
    if (scroller === this.observedScroller) return;
    this.scrollerResize?.disconnect();
    this.observedScroller = scroller;
    if (scroller === null || typeof ResizeObserver === "undefined") return;
    this.scrollerResize ??= new ResizeObserver(() => {
      const el = this.observedScroller;
      el?.toggleAttribute(
        "data-overflowing",
        el.scrollHeight > el.clientHeight,
      );
    });
    // The list grows with the cards, the scroller with the room it has.
    this.scrollerResize.observe(scroller);
    if (scroller.firstElementChild) {
      this.scrollerResize.observe(scroller.firstElementChild);
    }
  }

  // Before the first tick, so the feed, which ticks first, knows from then
  // on that this game shows the renewal cards.
  init() {
    allianceRenewals(this.game).showCards();
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("pointerdown", this.notePress, true);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("pointerdown", this.notePress, true);
    this.endTouchHold();
    this.touchDown = false;
    this.scrollerResize?.disconnect();
    this.observedScroller = null;
    this.endGuard();
  }

  private addEvent(event: Omit<ActionableEvent, "id">) {
    this.events = [...this.events, { ...event, id: this.nextEventId++ }];
    this.requestUpdate();
  }

  private removeEvent(index: number) {
    this.events = [
      ...this.events.slice(0, index),
      ...this.events.slice(index + 1),
    ];
  }

  private removeAllianceRenewalEvents(allianceID: number) {
    this.dropEvents(
      (event) =>
        isOpen(event) &&
        event.type === MessageType.RENEW_ALLIANCE &&
        event.allianceID === allianceID,
    );
  }

  // The alliance is gone, and the renewal prompt's question with it.
  private endAllianceRenewalEvents(allianceID: number) {
    for (const event of this.events) {
      if (
        isOpen(event) &&
        event.type === MessageType.RENEW_ALLIANCE &&
        event.allianceID === allianceID
      ) {
        this.endCard(event, "closed");
      }
    }
  }

  // Why an open card's question is gone, if it is. The game's rejection
  // comes as a reply (onAllianceRequestReplyEvent); a request that is
  // simply no longer there, or whose sender died, closes.
  private endReason(event: ActionableEvent): EndReason | null {
    if (
      event.duration !== undefined &&
      requestTicksLeft(event.createdAt, this.game.ticks(), event.duration) <= 0
    ) {
      return "expired";
    }
    if (event.type !== MessageType.ALLIANCE_REQUEST) return null;
    const requestor = this.game.playerBySmallID(
      event.requestorID,
    ) as PlayerView;
    if (
      !requestor.isAlive() ||
      !requestor.isRequestingAllianceWith(this.game.myPlayer() as PlayerView)
    ) {
      return "closed";
    }
    return null;
  }

  tick() {
    this.active = true;

    if (!this._isVisible && !this.game.inSpawnPhase()) {
      this._isVisible = true;
      this.requestUpdate();
    }

    const myPlayer = this.game.myPlayer();
    if (!myPlayer || !myPlayer.isAlive()) {
      // The cards are not drawn, so an answered card's fold would never end,
      // nor an ended card's fade.
      this.events = this.events.filter(isOpen);
      if (this._isVisible) {
        this._isVisible = false;
        this.requestUpdate();
      }
      return;
    }

    const firstNewID = this.nextEventId;
    // A card asks for an answer within seconds, so it is read out at once,
    // with the time it gives. Not in a replay, nor while the game catches up
    // on missed turns: cards come and go many ticks at a time there.
    this.speaking =
      this._isVisible &&
      !this.game.config().isReplay() &&
      !this.game.isCatchingUp();
    const updates = this.game.updatesSinceLastTick();
    allianceRenewals(this.game).read(updates);
    this.checkForAllianceExpirations();

    if (updates) {
      for (const [ut, fn] of this.updateMap) {
        updates[ut]?.forEach(fn as (event: unknown) => void);
      }
    }

    this.noteAgreements(firstNewID);

    if (this.speaking) {
      for (const event of this.events) {
        if (event.id < firstNewID) continue;
        const time = this.timeLeft(event);
        const line = this.titleText(event);
        event.spoken = time
          ? `${line} ${translateText("events_display.time_to_answer", {
              seconds: Math.ceil(ticksToSeconds(time.left)),
            })}`
          : line;
      }
    }

    for (const event of this.events) {
      if (!isOpen(event)) continue;
      const reason = this.endReason(event);
      if (reason !== null) this.endCard(event, reason);
    }

    // Whatever held the empty spaces may have gone without a word (a
    // focused button that left with its card).
    this.closeSlots();

    // The time left on open cards moves with every tick.
    if (this.events.length > 0) this.requestUpdate();
  }

  // A renewal card says when the ally asked to renew. Asked after
  // the card arrived, that is read out once on its own; before, the card's
  // own line says it.
  private noteAgreements(firstNewID: number) {
    const renewals = allianceRenewals(this.game);
    for (const event of this.events) {
      if (
        event.agreed ||
        !isOpen(event) ||
        event.type !== MessageType.RENEW_ALLIANCE
      ) {
        continue;
      }
      const alliance = renewals.alliance(event.allianceID);
      if (alliance === undefined || !renewals.allyAgreed(alliance)) continue;
      event.agreed = true;
      if (this.speaking && event.id < firstNewID) {
        event.agreedSpoken = this.agreedLine(event);
      }
      this.requestUpdate();
    }
  }

  // The card's title: the ally's line once they asked to renew.
  private titleText(event: ActionableEvent): string {
    return event.agreed ? this.agreedLine(event) : event.description;
  }

  private agreedLine(event: ActionableEvent): string {
    return translateText("events_display.wants_to_renew_alliance", {
      name: event.name,
    });
  }

  private checkForAllianceExpirations() {
    const myPlayer = this.game.myPlayer();
    if (!myPlayer?.isAlive()) return;

    const renewals = allianceRenewals(this.game);
    const currentAllianceIds = new Set<number>();

    for (const alliance of myPlayer.alliances()) {
      currentAllianceIds.add(alliance.id);

      if (!renewals.inWindow(alliance)) continue;

      if (
        (this.alliancesCheckedAt.get(alliance.id) ?? 0) >=
        this.game.ticks() - this.game.config().allianceExtensionPromptOffset()
      ) {
        // Already prompted for this alliance in the current window.
        continue;
      }

      this.alliancesCheckedAt.set(alliance.id, this.game.ticks());

      const other = this.game.player(alliance.other) as PlayerView;

      this.addEvent({
        description: translateText("events_display.about_to_expire", {
          name: other.displayName(),
        }),
        name: other.displayName(),
        type: MessageType.RENEW_ALLIANCE,
        buttons: [
          {
            kind: "focus",
            text: translateText("events_display.focus"),
            action: () => this.eventBus.emit(new GoToPlayerEvent(other)),
            preventClose: true,
          },
          {
            kind: "renew",
            text: translateText("events_display.renew_alliance", {
              name: other.displayName(),
            }),
            action: () =>
              this.eventBus.emit(new SendAllianceExtensionIntentEvent(other)),
          },
          {
            kind: "ignore",
            text: translateText("events_display.ignore"),
            // The ally's ask now shows in the feed, as nothing else says it.
            action: () => renewals.ignore(alliance.id),
          },
        ],
        createdAt: this.game.ticks(),
        focusID: other.smallID(),
        allianceID: alliance.id,
        requestorID: other.smallID(),
      });
    }

    for (const [allianceId] of this.alliancesCheckedAt) {
      if (!currentAllianceIds.has(allianceId)) {
        this.endAllianceRenewalEvents(allianceId);
        this.alliancesCheckedAt.delete(allianceId);
        this.requestUpdate();
      }
    }
  }

  onAllianceRequestEvent(update: AllianceRequestUpdate) {
    const myPlayer = this.game.myPlayer();
    if (!myPlayer || update.recipientID !== myPlayer.smallID()) {
      return;
    }

    const requestor = this.game.playerBySmallID(
      update.requestorID,
    ) as PlayerView;
    const recipient = this.game.playerBySmallID(
      update.recipientID,
    ) as PlayerView;

    if (!requestor.isAlliedWith(recipient)) {
      this.eventBus.emit(new PlaySoundEffectEvent("alliance-suggested"));
    }
    this.addEvent({
      description: translateText("events_display.request_alliance", {
        name: requestor.displayName(),
      }),
      name: requestor.displayName(),
      buttons: [
        {
          kind: "focus",
          text: translateText("events_display.focus"),
          action: () => this.eventBus.emit(new GoToPlayerEvent(requestor)),
          preventClose: true,
        },
        {
          kind: "accept",
          text: translateText("events_display.accept_alliance"),
          action: () => {
            this.eventBus.emit(new PlaySoundEffectEvent("alliance-accepted"));
            this.eventBus.emit(
              new SendAllianceRequestIntentEvent(recipient, requestor),
            );
          },
        },
        {
          kind: "reject",
          text: translateText("events_display.reject_alliance"),
          action: () => {
            this.eventBus.emit(new PlaySoundEffectEvent("alliance-declined"));
            this.eventBus.emit(new SendAllianceRejectIntentEvent(requestor));
          },
        },
      ],
      type: MessageType.ALLIANCE_REQUEST,
      // The engine lets the request lapse from the tick it made it, which
      // an update that arrives late is already past.
      createdAt: update.createdAt,
      duration: this.game.config().allianceRequestDuration(),
      focusID: update.requestorID,
      requestorID: update.requestorID,
    });
  }

  private onAllianceRequestReplyEvent(update: AllianceRequestReplyUpdate) {
    const myPlayer = this.game.myPlayer();
    if (!myPlayer || update.request.recipientID !== myPlayer.smallID()) {
      return;
    }
    // The incoming alliance request was resolved. Accepted somewhere else
    // (an answer on the card itself has already closed it), the card goes. A
    // rejection the game made (the request lapsed, the requestor nuked me,
    // I attacked them) greys it out where it is, as a card the pointer may
    // be on.
    const requestorID = update.request.requestorID;
    const fromRequestor = (event: ActionableEvent) =>
      isOpen(event) &&
      event.type === MessageType.ALLIANCE_REQUEST &&
      event.focusID === requestorID;
    if (!update.accepted) {
      for (const event of this.events) {
        if (!fromRequestor(event)) continue;
        this.endCard(
          event,
          this.endReason(event) === "expired" ? "expired" : "closed",
        );
      }
    }
    if (this.dropEvents(fromRequestor)) this.requestUpdate();
  }

  onBrokeAllianceEvent(update: BrokeAllianceUpdate) {
    // Any open renewal prompt for this alliance is now moot.
    this.endAllianceRenewalEvents(update.allianceID);
    this.alliancesCheckedAt.delete(update.allianceID);
    this.requestUpdate();
  }

  private onAllianceExtensionEvent(update: AllianceExtensionUpdate) {
    const myPlayer = this.game.myPlayer();
    if (!myPlayer || myPlayer.smallID() !== update.playerID) return;
    this.removeAllianceRenewalEvents(update.allianceID);
    this.requestUpdate();
  }

  // Ticks until the card's question lapses, and the whole span it had.
  private timeLeft(event: ActionableEvent): { left: Tick; total: Tick } | null {
    if (event.duration !== undefined) {
      return {
        left: requestTicksLeft(
          event.createdAt,
          this.game.ticks(),
          event.duration,
        ),
        total: event.duration,
      };
    }
    // A renewal prompt lapses with the alliance itself.
    const alliance = allianceRenewals(this.game).alliance(event.allianceID);
    if (!alliance) return null;
    return {
      left: alliance.expiresAt - this.game.ticks(),
      total: this.game.config().allianceExtensionPromptOffset(),
    };
  }

  // The fold is an answered card's last moment, so the card goes when it
  // ends: no timer has to match it, and a paused game cannot hold it. An
  // ended card's fade and its space's close end the same way.
  private endAnimation(e: AnimationEvent, event: ActionableEvent) {
    // The card's own rise ends too and bubbles up here, and the opening
    // that an answer or an end cuts short is cancelled here.
    if (e.target !== e.currentTarget) return;
    if (event.closing) {
      if (e.animationName === "card-fold") this.closeDone(event);
      return;
    }
    if (event.ended !== undefined) {
      if (e.animationName === "card-ended") this.fadeDone(event);
      return;
    }
    if (e.animationName !== "card-fold") return;
    const index = this.events.indexOf(event);
    if (index === -1) return;
    this.removeEvent(index);
    // A card that came while this one held its answer drops into its place.
    this.markMovedAbove(event);
    this.requestUpdate();
  }

  private emitGoToPlayerEvent(focusID: number) {
    const target = this.game.playerBySmallID(focusID) as PlayerView;
    if (!target) return;
    this.eventBus.emit(new GoToPlayerEvent(target));
  }

  // In place of the card's sentence once the ally asks, in the feed's own
  // words: the next step is mine. The card's height follows the line. No
  // mark of its own: the card has its hourglass.
  private renderAgreed(event: ActionableEvent) {
    const parts = eventText(
      "events_display.wants_to_renew_alliance",
      { name: event.name },
      ["name"],
    );
    return html`<span data-card-agreed
      ><span class=${AGREED_TEXT}
        >${parts.map((part) =>
          part.strong
            ? html`<strong dir="auto" class=${AGREED_NAME}
                >${part.text}</strong
              >`
            : part.text,
        )}</span
      ></span
    >`;
  }

  render() {
    if (!this.active || !this._isVisible) {
      // No stack to be on: no pointerleave will say so later.
      this.pointerOnStack = false;
      this.touchDown = false;
      return html``;
    }

    // The newest card is on top, whatever its kind, and an arrival never
    // moves a card already open: the stack grows upwards from the bottom.
    // By arrival, not by createdAt: a request that arrives late was made on
    // a tick that is already past, and would slide in under the pointer.
    const sorted = [...this.events].sort((a, b) => b.id - a.id);

    // The region stays while the cards are shown, even with none open: a
    // screen reader may not read out a region that appears with its first line.
    return html`
      <div aria-live="assertive" class="sr-only">
        ${repeat(
          this.events.flatMap((event) => [
            ...(event.spoken !== undefined
              ? [{ key: `${event.id}`, line: event.spoken }]
              : []),
            ...(event.agreedSpoken !== undefined
              ? [{ key: `${event.id}-agreed`, line: event.agreedSpoken }]
              : []),
            ...(event.endSpoken !== undefined
              ? [{ key: `${event.id}-end`, line: event.endSpoken }]
              : []),
          ]),
          (spoken) => spoken.key,
          (spoken) => html`<p>${spoken.line}</p>`,
        )}
      </div>
      <div
        data-cards
        class=${SCROLLER}
        ?hidden=${sorted.length === 0}
        @scroll=${this.onStackScroll}
      >
        <div
          class=${LIST}
          @keydown=${this.onListKeydown}
          @keyup=${keepPressKeysFromGame}
          @pointerenter=${this.onStackPointer}
          @pointerdown=${this.onStackPointer}
          @pointermove=${this.onStackPointer}
          @pointerleave=${this.onStackLeave}
          @pointerup=${this.onStackTouchEnd}
          @pointercancel=${this.onStackTouchEnd}
          @focusout=${this.onStackFocusOut}
        >
          ${repeat(
            sorted,
            (event) => event.id,
            (event) => {
              const time = this.timeLeft(event);
              const answered = event.answered;
              const answer = answered && CARD_BUTTON[answered].answer;
              const renewal = event.type === MessageType.RENEW_ALLIANCE;
              const ended = event.ended !== undefined;
              const space = event.closing
                ? CLOSING
                : ended
                  ? ENDING
                  : answer
                    ? answer.fold
                    : OPENING;
              // Out of the tab order and out of answers, but still there to
              // take a click.
              const off = ended ? "-1" : undefined;
              return html`
                <div
                  data-card-space=${event.id}
                  class="${SPACE} ${space}"
                  @animationend=${(e: AnimationEvent) =>
                    this.endAnimation(e, event)}
                  @animationcancel=${(e: AnimationEvent) =>
                    this.endAnimation(e, event)}
                >
                  <div class="min-h-0">
                    <div
                      data-event-card
                      data-card-id=${event.id}
                      data-answered=${ifDefined(answered)}
                      data-ended=${ifDefined(event.ended)}
                      ?data-agreed=${event.agreed === true}
                      ?data-card-slot=${event.faded === true}
                      aria-hidden=${ifDefined(event.faded ? "true" : undefined)}
                      data-card-kind=${renewal ? "renewal" : "request"}
                      role="group"
                      aria-label=${this.titleText(event)}
                      aria-disabled=${ifDefined(ended ? "true" : undefined)}
                      class="${CARD} ${ended ? ENDED_CARD : ""}"
                    >
                      ${
                        renewal
                          ? html`<span
                              data-tint
                              class="${TINT} ${RENEWAL_TINT}"
                            ></span>`
                          : ""
                      }
                      <span
                        aria-hidden="true"
                        class="${EDGE} ${answer ? answer.edge : "ring-transparent"}"
                      ></span>
                      <div class=${HEAD}>
                        <span
                          class="${MARK} ${answer ? answer.mark : "text-yellow-400"}"
                        >
                          <of-icon
                            name=${renewal ? "hourglass" : "alliance"}
                            size=${ICON_SIZE}
                          ></of-icon>
                        </span>
                        <button
                          class="${TITLE} ${answer?.title ?? ""}"
                          tabindex=${ifDefined(off)}
                          aria-disabled=${ifDefined(ended ? "true" : undefined)}
                          @mousedown=${pressWithoutFocus}
                          @click=${(e: MouseEvent) => {
                            if (
                              event.ended === undefined &&
                              this.meantFor(e, event)
                            ) {
                              this.emitGoToPlayerEvent(event.focusID);
                            }
                          }}
                        >
                          ${
                            event.agreed
                              ? this.renderAgreed(event)
                              : event.description
                          }
                        </button>
                        ${
                          time
                            ? html`<span
                                data-card-seconds
                                aria-hidden="true"
                                class="${SECONDS} ${answered || ended ? "opacity-0" : ""}"
                                >${renderDuration(
                                  Math.ceil(ticksToSeconds(time.left)),
                                )}</span
                              >`
                            : ""
                        }
                      </div>
                      <div class="${ACTIONS} ${answered ? "gap-0" : "gap-1"}">
                        ${event.buttons.map(
                          (btn) => html`
                            <button
                              data-card-action=${btn.kind}
                              class="${BUTTON} ${CARD_BUTTON[btn.kind].look}"
                              ?inert=${answered !== undefined && btn.kind !== answered}
                              ?disabled=${answered !== undefined}
                              tabindex=${ifDefined(off)}
                              aria-disabled=${ifDefined(ended ? "true" : undefined)}
                              @mousedown=${pressWithoutFocus}
                              @click=${(e: MouseEvent) =>
                                this.onCardClick(e, event, btn)}
                            >
                              ${
                                CARD_BUTTON[btn.kind].icon
                                  ? html`<of-icon
                                      name=${CARD_BUTTON[btn.kind].icon}
                                      size=${ICON_SIZE}
                                      class=${btn.kind === answered ? POP : ""}
                                    ></of-icon>`
                                  : ""
                              }
                              ${btn.text}
                            </button>
                          `,
                        )}
                      </div>
                      ${
                        answer?.line
                          ? timeLeftLine(1, answer.line)
                          : time && !ended
                            ? timeLeftLine(time.left / time.total)
                            : ""
                      }
                    </div>
                  </div>
                </div>
              `;
            },
          )}
        </div>
      </div>
    `;
  }
}
