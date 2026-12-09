import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AllianceRequestUpdate,
  GameUpdateType,
} from "@openfront/engine-api/game/GameUpdates";
import { EventBus } from "@openfront/shared/EventBus";
// Side-effect import: the @customElement decorator registers <actionable-events>.
import "../../src/client/hud/layers/ActionableEvents";
import type { ActionableEvents } from "../../src/client/hud/layers/ActionableEvents";
import { allianceRenewals } from "../../src/client/hud/layers/AllianceRenewals";
import { PlaySoundEffectEvent } from "../../src/client/sound/Sounds";
import { GoToPlayerEvent } from "../../src/client/TransformHandler";
import {
  SendAllianceExtensionIntentEvent,
  SendAllianceRejectIntentEvent,
  SendAllianceRequestIntentEvent,
} from "../../src/client/Transport";
import type { GameView } from "../../src/client/view";

const ME = 1;
const ANNA = 2;
const BORIS = 3;

// My alliances, as the renewal prompt reads them.
let myAlliances: { id: number; other: number; expiresAt: number }[] = [];

function player(smallID: number, name: string) {
  return {
    id: () => smallID,
    smallID: () => smallID,
    displayName: () => name,
    isAlive: () => true,
    isAlliedWith: () => false,
    isRequestingAllianceWith: () => true,
    alliances: () => (smallID === ME ? myAlliances : []),
  };
}

const players = new Map([
  [ME, player(ME, "Me")],
  [ANNA, player(ANNA, "Anna")],
  [BORIS, player(BORIS, "Boris")],
]);

describe("actionable-events", () => {
  let display: ActionableEvents;
  let langSelector: HTMLElement;
  let events: unknown[];
  let ticks: number;
  let updates: Partial<Record<GameUpdateType, unknown[]>>;
  let replay: boolean;
  let catchingUp: boolean;

  // Runs one game tick carrying the given updates.
  async function tick(next: Partial<Record<GameUpdateType, unknown[]>> = {}) {
    ticks++;
    updates = next;
    display.tick();
    await display.updateComplete;
  }

  // Moves the game n ticks on; the HUD sees the last of them.
  async function advance(n: number) {
    ticks += n - 1;
    await tick();
  }

  // Made by the game on the tick it last ran, one behind the view's clock,
  // unless it arrives late.
  const requestFrom = (
    requestorID: number,
    createdAt = ticks,
  ): AllianceRequestUpdate => ({
    type: GameUpdateType.AllianceRequest,
    requestorID,
    recipientID: ME,
    createdAt,
  });

  const cards = () => [
    ...display.querySelectorAll<HTMLElement>("[data-event-card]"),
  ];
  const cardOf = (name: string) =>
    cards().find((card) => card.textContent?.includes(`${name} asks`));
  const actions = (card: HTMLElement) => [
    ...card.querySelectorAll<HTMLButtonElement>("[data-card-action]"),
  ];
  const button = (card: HTMLElement, action: string) =>
    card.querySelector<HTMLButtonElement>(`[data-card-action="${action}"]`)!;
  const seconds = (card: HTMLElement) =>
    card.querySelector<HTMLElement>("[data-card-seconds]")!;
  const line = (card: HTMLElement) =>
    card.querySelector<HTMLElement>("[data-time-left]")!;
  const timeLeft = (card: HTMLElement) => ({
    seconds: seconds(card).textContent,
    line: Number(line(card).dataset.timeLeft),
  });
  // An answered card's fold ends (it runs on the card's outer wrapper).
  const endFold = (card: HTMLElement, animationName = "card-fold") => {
    const e = new Event("animationend", { bubbles: true });
    Object.defineProperty(e, "animationName", { value: animationName });
    card.parentElement!.parentElement!.dispatchEvent(e);
  };
  const icons = (card: HTMLElement) =>
    [...card.querySelectorAll("of-icon")].map((icon) =>
      icon.getAttribute("name"),
    );
  const tint = (card: HTMLElement) => card.querySelector("[data-tint]");
  const sounds = () =>
    events
      .filter((e) => e instanceof PlaySoundEffectEvent)
      .map((e) => e.effect);
  const intents = () =>
    events.filter((e) => !(e instanceof PlaySoundEffectEvent));

  beforeEach(() => {
    document.body.innerHTML = "";
    langSelector = document.createElement("lang-selector");
    (langSelector as any).translations = {
      "events_display.request_alliance": "{name} asks for an alliance",
      "events_display.about_to_expire": "Your alliance with {name} ends soon",
      "events_display.wants_to_renew_alliance":
        "{name} wants to renew your alliance",
      "events_display.request_expired":
        "The alliance request from {name} expired",
      "common.duration_second_short": "s",
      "events_display.time_to_answer":
        "{seconds, plural, one {# second} other {# seconds}} to answer",
    };
    document.body.appendChild(langSelector);

    ticks = 0;
    updates = {};
    events = [];
    myAlliances = [];
    replay = false;
    catchingUp = false;
    const eventBus = new EventBus();
    const record = (e: unknown) => events.push(e);
    eventBus.on(GoToPlayerEvent, record);
    eventBus.on(SendAllianceRequestIntentEvent, record);
    eventBus.on(SendAllianceRejectIntentEvent, record);
    eventBus.on(SendAllianceExtensionIntentEvent, record);
    eventBus.on(PlaySoundEffectEvent, record);

    display = document.createElement("actionable-events") as ActionableEvents;
    display.eventBus = eventBus;
    display.game = {
      inSpawnPhase: () => false,
      ticks: () => ticks,
      isCatchingUp: () => catchingUp,
      myPlayer: () => players.get(ME),
      player: (id: number) => players.get(id),
      playerBySmallID: (id: number) => players.get(id),
      config: () => ({
        isReplay: () => replay,
        allianceRequestDuration: () => 200,
        allianceExtensionPromptOffset: () => 300,
      }),
      updatesSinceLastTick: () => updates,
    } as unknown as GameView;
    document.body.appendChild(display);
  });

  afterEach(() => {
    display.remove();
    langSelector.remove();
  });

  it("keeps an open card's element when a newer card arrives above it", async () => {
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
    const anna = cardOf("Anna");
    expect(anna).toBeDefined();

    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(BORIS)] });

    // The newest card goes on top, so Anna's card moves down a place.
    expect(cards()).toHaveLength(2);
    expect(cards()[0]).toBe(cardOf("Boris"));
    expect(cards()[1]).toBe(anna);
  });

  // The stack grows from the bottom: the newest card on top, so an arrival
  // never moves a card the pointer may be on.
  describe("order", () => {
    const names = () =>
      cards().map((card) => card.getAttribute("aria-label")!.split(" ")[0]);
    const renewalCard = () =>
      cards().find((card) => card.dataset.cardKind === "renewal");

    it("puts a request that arrives after a renewal above it", async () => {
      ticks = 1000;
      myAlliances = [{ id: 7, other: BORIS, expiresAt: ticks + 250 }];
      await tick();
      const renewal = renewalCard()!;

      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });

      expect(cards()).toEqual([cardOf("Anna"), renewal]);
    });

    it("puts a renewal that arrives after a request above it", async () => {
      ticks = 1000;
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      const anna = cardOf("Anna")!;

      myAlliances = [{ id: 7, other: BORIS, expiresAt: ticks + 250 }];
      await tick();

      expect(cards()).toEqual([renewalCard(), anna]);
    });

    it("puts a request that arrives late on top all the same", async () => {
      ticks = 100;
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      const anna = cardOf("Anna")!;

      // Made 50 ticks before Anna's, but it arrives after it.
      await tick({
        [GameUpdateType.AllianceRequest]: [requestFrom(BORIS, ticks - 50)],
      });

      expect(cards()).toEqual([cardOf("Boris"), anna]);
    });

    it("puts the later of two cards from one tick on top", async () => {
      await tick({
        [GameUpdateType.AllianceRequest]: [
          requestFrom(ANNA),
          requestFrom(BORIS),
        ],
      });

      expect(names()).toEqual(["Boris", "Anna"]);
    });

    it("keeps every open card's element as cards arrive", async () => {
      ticks = 1000;
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      const anna = cardOf("Anna")!;
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(BORIS)] });
      const boris = cardOf("Boris")!;
      myAlliances = [{ id: 7, other: ANNA, expiresAt: ticks + 250 }];
      await tick();

      expect(cards()).toEqual([renewalCard(), boris, anna]);
    });
  });

  it("keeps the cards in one list, hidden while none is open", async () => {
    const list = () => display.querySelector<HTMLElement>("[data-cards]")!;
    await tick();
    expect(list().hidden).toBe(true);

    await tick({
      [GameUpdateType.AllianceRequest]: [requestFrom(ANNA), requestFrom(BORIS)],
    });
    expect(list().hidden).toBe(false);
    expect(cards().every((card) => list().contains(card))).toBe(true);
  });

  it("keeps an open card's element when the card above it leaves", async () => {
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(BORIS)] });
    const anna = cardOf("Anna");

    const boris = cardOf("Boris")!;
    button(boris, "reject").click();
    await display.updateComplete;
    endFold(boris);
    await display.updateComplete;

    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toBe(anna);
  });

  it("keeps a card's buttons on its own player as cards come and go", async () => {
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(BORIS)] });
    const anna = cardOf("Anna")!;

    button(anna, "focus").click();
    button(anna, "accept").click();
    await display.updateComplete;
    endFold(anna);
    await display.updateComplete;

    const [focus, accept] = intents() as [
      GoToPlayerEvent,
      SendAllianceRequestIntentEvent,
    ];
    expect(focus).toBeInstanceOf(GoToPlayerEvent);
    expect(focus.player).toBe(players.get(ANNA));
    expect(accept).toBeInstanceOf(SendAllianceRequestIntentEvent);
    expect(accept.recipient).toBe(players.get(ANNA));
    expect(cards()).toHaveLength(1);
    expect(cardOf("Anna")).toBeUndefined();
  });

  it("shows a request as a named group with Focus, Accept and Reject in that order", async () => {
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
    const anna = cardOf("Anna")!;

    expect(anna.dataset.cardKind).toBe("request");
    expect(anna.getAttribute("role")).toBe("group");
    expect(anna.getAttribute("aria-label")).toBe("Anna asks for an alliance");
    expect(actions(anna).map((b) => b.dataset.cardAction)).toEqual([
      "focus",
      "accept",
      "reject",
    ]);
    expect(actions(anna).map((b) => b.textContent?.trim())).toEqual([
      "events_display.focus",
      "events_display.accept_alliance",
      "events_display.reject_alliance",
    ]);
  });

  it("marks a request with the handshake and leaves it untinted", async () => {
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
    const anna = cardOf("Anna")!;

    expect(icons(anna)).toContain("alliance");
    expect(icons(anna)).not.toContain("hourglass");
    expect(tint(anna)).toBeNull();
  });

  it("plays the request sound when a request arrives", async () => {
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });

    expect(sounds()).toEqual(["alliance-suggested"]);
  });

  it("focuses the requestor from the title and from Focus, and keeps the card", async () => {
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
    const anna = cardOf("Anna")!;
    const title = [...anna.querySelectorAll("button")].find(
      (b) => !b.dataset.cardAction,
    )!;

    title.click();
    button(anna, "focus").click();
    await display.updateComplete;

    expect(intents()).toHaveLength(2);
    for (const e of intents()) {
      expect(e).toBeInstanceOf(GoToPlayerEvent);
      expect((e as GoToPlayerEvent).player).toBe(players.get(ANNA));
    }
    expect(cardOf("Anna")).toBe(anna);
  });

  it("accepts with its sound and shows the answer", async () => {
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
    events = [];

    button(cardOf("Anna")!, "accept").click();
    await display.updateComplete;

    expect(sounds()).toEqual(["alliance-accepted"]);
    expect(intents()).toHaveLength(1);
    expect(intents()[0]).toBeInstanceOf(SendAllianceRequestIntentEvent);
    expect(cardOf("Anna")!.dataset.answered).toBe("accept");
  });

  it("rejects with its sound and shows the answer", async () => {
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
    events = [];

    button(cardOf("Anna")!, "reject").click();
    await display.updateComplete;

    expect(sounds()).toEqual(["alliance-declined"]);
    expect(intents()).toHaveLength(1);
    expect(intents()[0]).toBeInstanceOf(SendAllianceRejectIntentEvent);
    expect((intents()[0] as SendAllianceRejectIntentEvent).requestor).toBe(
      players.get(ANNA),
    );
    expect(cardOf("Anna")!.dataset.answered).toBe("reject");
  });

  it("counts a request's 20 seconds down with the game and ends it at 0", async () => {
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
    const anna = cardOf("Anna")!;
    expect(timeLeft(anna)).toEqual({ seconds: "20s", line: 1 });

    await advance(100);
    expect(timeLeft(anna)).toEqual({ seconds: "10s", line: 0.5 });

    await advance(99);
    expect(timeLeft(anna)).toEqual({ seconds: "1s", line: 0.005 });

    await advance(1);
    expect(cards()).toEqual([anna]);
    expect(anna.dataset.ended).toBe("expired");
  });

  it("counts from when the engine made a request that arrives late", async () => {
    ticks = 100;
    await tick({
      [GameUpdateType.AllianceRequest]: [requestFrom(ANNA, ticks - 30)],
    });
    const anna = cardOf("Anna")!;
    expect(timeLeft(anna)).toEqual({ seconds: "17s", line: 0.85 });

    await advance(169);
    expect(timeLeft(anna)).toEqual({ seconds: "1s", line: 0.005 });

    await advance(1);
    expect(cards()).toEqual([anna]);
    expect(anna.dataset.ended).toBe("expired");
  });

  it("holds the time left while the game does not tick", async () => {
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
    await advance(50);
    const anna = cardOf("Anna")!;

    // Paused: the HUD keeps drawing, the game's tick count stays.
    for (let i = 0; i < 3; i++) {
      display.requestUpdate();
      await display.updateComplete;
    }

    expect(timeLeft(anna)).toEqual({ seconds: "15s", line: 0.75 });
  });

  it("keeps the seconds and the line away from screen readers", async () => {
    await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
    const anna = cardOf("Anna")!;

    expect(seconds(anna).getAttribute("aria-hidden")).toBe("true");
    expect(line(anna).getAttribute("aria-hidden")).toBe("true");
  });

  // The scroller lets clicks through its margin to the map, but not while
  // its scrollbar is there to drag.
  describe("the scroller", () => {
    let resized: () => void;
    let observed: Element[];

    beforeEach(() => {
      observed = [];
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            resized = callback;
          }
          observe(el: Element) {
            observed.push(el);
          }
          disconnect() {
            observed = [];
          }
        },
      );
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    // jsdom lays nothing out: the cards' height and the scroller's own.
    function layOut(scroller: HTMLElement, content: number, height: number) {
      Object.defineProperty(scroller, "scrollHeight", {
        configurable: true,
        value: content,
      });
      Object.defineProperty(scroller, "clientHeight", {
        configurable: true,
        value: height,
      });
    }

    it("takes the pointer only while the cards overflow", async () => {
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      const scroller = display.querySelector<HTMLElement>("[data-cards]")!;
      expect(observed).toEqual([scroller, scroller.firstElementChild]);

      layOut(scroller, 120, 120);
      resized();
      expect(scroller.hasAttribute("data-overflowing")).toBe(false);

      layOut(scroller, 300, 120);
      resized();
      expect(scroller.hasAttribute("data-overflowing")).toBe(true);
      expect(scroller.className).toContain(
        "data-overflowing:pointer-events-auto",
      );

      layOut(scroller, 300, 400);
      resized();
      expect(scroller.hasAttribute("data-overflowing")).toBe(false);
    });

    it("lets go of the scroller when it leaves the page", async () => {
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      expect(observed).toHaveLength(2);

      display.remove();

      expect(observed).toEqual([]);
    });
  });

  describe("keys", () => {
    // What a browser does with a key on a focused button: Enter presses it on
    // keydown, Space on keyup, unless the page cancelled that event.
    function pressKey(target: HTMLElement, key: "Enter" | " ") {
      for (const type of ["keydown", "keyup"] as const) {
        const event = new KeyboardEvent(type, {
          key,
          code: key === " " ? "Space" : "Enter",
          bubbles: true,
          cancelable: true,
        });
        target.dispatchEvent(event);
        const presses = key === "Enter" ? type === "keydown" : type === "keyup";
        if (presses && !event.defaultPrevented) target.click();
      }
    }

    let onWindow: string[];
    const listen = (e: KeyboardEvent) => onWindow.push(`${e.type} ${e.code}`);
    beforeEach(() => {
      onWindow = [];
      window.addEventListener("keydown", listen);
      window.addEventListener("keyup", listen);
    });
    afterEach(() => {
      window.removeEventListener("keydown", listen);
      window.removeEventListener("keyup", listen);
    });

    it.each([
      { name: "Space", key: " " },
      { name: "Enter", key: "Enter" },
    ] as const)(
      "keeps $name on Accept from the game, and accepts",
      async ({ key }) => {
        await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
        const accept = button(cardOf("Anna")!, "accept");
        accept.focus();

        pressKey(accept, key);
        await display.updateComplete;

        expect(onWindow).toEqual([]);
        expect(intents()).toHaveLength(1);
        expect(intents()[0]).toBeInstanceOf(SendAllianceRequestIntentEvent);
        expect(cardOf("Anna")!.dataset.answered).toBe("accept");
      },
    );

    it("lets the game have the release of a Space held elsewhere", async () => {
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      const focus = button(cardOf("Anna")!, "focus");

      // The alternate view is held from the map; then a card gets focus.
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Space",
          key: " ",
          bubbles: true,
        }),
      );
      focus.focus();
      focus.dispatchEvent(
        new KeyboardEvent("keyup", { code: "Space", key: " ", bubbles: true }),
      );

      expect(onWindow).toEqual(["keydown Space", "keyup Space"]);
    });

    it("leaves no focus on a card's buttons pressed with the mouse", async () => {
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      const anna = cardOf("Anna")!;
      const title = [...anna.querySelectorAll("button")].find(
        (b) => !b.dataset.cardAction,
      )!;
      button(anna, "accept").focus();

      // Focus left on Accept would make the next Space accept the card.
      for (const target of [title, button(anna, "reject")]) {
        const mousedown = new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
        });
        target.dispatchEvent(mousedown);
        expect(mousedown.defaultPrevented).toBe(true);
      }
      expect(anna.contains(document.activeElement)).toBe(false);
    });
  });

  describe("screen readers", () => {
    const region = () =>
      display.querySelector<HTMLElement>('[aria-live="assertive"]')!;
    const said = () =>
      [...region().querySelectorAll("p")].map((p) => p.textContent);

    it("keeps the region while no card is open", async () => {
      await tick();

      expect(region()).not.toBeNull();
      expect(said()).toEqual([]);
      expect(cards()).toHaveLength(0);
    });

    it("reads a new request out once, with the time to answer", async () => {
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      expect(said()).toEqual([
        "Anna asks for an alliance 20 seconds to answer",
      ]);

      // The card redraws every tick for its seconds; the region must not.
      const changes: MutationRecord[] = [];
      new MutationObserver((records) => changes.push(...records)).observe(
        region(),
        { childList: true, characterData: true, subtree: true },
      );
      await advance(10);
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(BORIS)] });

      expect(said()).toEqual([
        "Anna asks for an alliance 20 seconds to answer",
        "Boris asks for an alliance 20 seconds to answer",
      ]);
      // Only Boris's line went in (Lit adds comment markers around it).
      const added = changes.flatMap((r) => [...r.addedNodes]);
      expect(added.filter((n) => n.nodeType !== Node.COMMENT_NODE)).toEqual([
        region().querySelectorAll("p")[1],
      ]);
      expect(changes.every((r) => r.type === "childList")).toBe(true);
      expect(changes.flatMap((r) => [...r.removedNodes])).toEqual([]);
    });

    it("reads a renewal prompt out with the time left in the alliance", async () => {
      ticks = 1000;
      myAlliances = [{ id: 7, other: BORIS, expiresAt: ticks + 250 }];
      await tick();

      expect(said()).toEqual([
        "Your alliance with Boris ends soon 25 seconds to answer",
      ]);
    });

    it("drops the line when the card goes, and says nothing on the answer", async () => {
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      const anna = cardOf("Anna")!;

      button(anna, "reject").click();
      await display.updateComplete;
      expect(said()).toEqual([
        "Anna asks for an alliance 20 seconds to answer",
      ]);

      endFold(anna);
      await display.updateComplete;
      expect(said()).toEqual([]);
    });

    it("stays silent in a replay and while the game catches up", async () => {
      replay = true;
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      replay = false;
      catchingUp = true;
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(BORIS)] });
      catchingUp = false;
      await tick();

      expect(cards()).toHaveLength(2);
      expect(said()).toEqual([]);
    });
  });

  describe("answered card", () => {
    async function answerAnna(action = "accept") {
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      const anna = cardOf("Anna")!;
      button(anna, action).click();
      await display.updateComplete;
      events = [];
      return anna;
    }

    it("keeps only the answer, inert, with the line full", async () => {
      const anna = await answerAnna();

      // The others close up rather than vanish, and are out of reach at once.
      expect(actions(anna).filter((b) => !b.hasAttribute("inert"))).toEqual([
        button(anna, "accept"),
      ]);
      expect(actions(anna).every((b) => b.disabled && !b.hidden)).toBe(true);
      expect(line(anna).dataset.timeLeft).toBe("1");

      // The second click of a double click lands on the same card.
      button(anna, "accept").click();
      await display.updateComplete;
      expect(events).toEqual([]);
    });

    // A click must never reach the map, where it attacks, nor answer a card
    // it did not start on.
    describe("clicks", () => {
      let map: HTMLElement;
      let mapHeard: string[];

      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["performance"] });
        map = document.createElement("canvas");
        document.body.appendChild(map);
        mapHeard = [];
        for (const type of ["pointerdown", "click"])
          map.addEventListener(type, () => mapHeard.push(type));
      });
      afterEach(() => {
        map.remove();
        vi.useRealTimers();
      });

      // A pointer's press and click at one spot; detail 0 is a keyboard's
      // click, which has no press.
      const press = (target: HTMLElement, clientX: number, detail = 1) => {
        if (detail > 0) {
          target.dispatchEvent(
            new PointerEvent("pointerdown", {
              bubbles: true,
              clientX,
              clientY: 0,
            }),
          );
        }
        target.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            clientX,
            clientY: 0,
            detail,
          }),
        );
      };
      const pressMap = (clientX: number) => {
        map.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, clientX }),
        );
        map.dispatchEvent(
          new MouseEvent("click", { bubbles: true, clientX, detail: 2 }),
        );
      };

      // Anna's card below, Boris's above it.
      async function annaThenBoris() {
        await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
        await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(BORIS)] });
        events = [];
        return { anna: cardOf("Anna")!, boris: cardOf("Boris")! };
      }

      describe("with other cards open", () => {
        it("takes the answered card out at once and keeps the other's element", async () => {
          const { anna, boris } = await annaThenBoris();

          press(button(anna, "reject"), 100);
          await display.updateComplete;

          expect(cards()).toEqual([boris]);
          expect(boris.dataset.answered).toBeUndefined();
          expect(sounds()).toEqual(["alliance-declined"]);
          expect(intents()).toHaveLength(1);
          expect(intents()[0]).toBeInstanceOf(SendAllianceRejectIntentEvent);
        });

        it("sends the top card's answer and plays its sound once", async () => {
          const { anna, boris } = await annaThenBoris();

          press(button(boris, "accept"), 100);
          await display.updateComplete;

          expect(cards()).toEqual([anna]);
          expect(sounds()).toEqual(["alliance-accepted"]);
          expect(intents()).toHaveLength(1);
          expect(
            (intents()[0] as SendAllianceRequestIntentEvent).recipient,
          ).toBe(players.get(BORIS));
        });

        it("does not count a card holding its answer as open", async () => {
          await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
          const anna = cardOf("Anna")!;
          press(button(anna, "accept"), 100);
          await tick({
            [GameUpdateType.AllianceRequest]: [requestFrom(BORIS)],
          });
          const boris = cardOf("Boris")!;

          // Boris's is the one card open: it shows its answer too.
          press(button(boris, "reject"), 300);
          await display.updateComplete;

          expect(cards()).toEqual([boris, anna]);
          expect(boris.dataset.answered).toBe("reject");
          expect(anna.dataset.answered).toBe("accept");
        });

        it("keeps the answering click itself from the map", async () => {
          const { anna } = await annaThenBoris();

          press(button(anna, "reject"), 100);
          await display.updateComplete;

          expect(mapHeard).toEqual([]);
        });

        it("answers the card above with the second click after the lower card's answer", async () => {
          const { anna, boris } = await annaThenBoris();
          press(button(anna, "reject"), 100);
          await display.updateComplete;
          events = [];

          // Boris's card dropped into Anna's place.
          vi.advanceTimersByTime(450);
          press(button(boris, "reject"), 104);
          await display.updateComplete;

          expect(intents()).toHaveLength(1);
          expect(
            (intents()[0] as SendAllianceRejectIntentEvent).requestor,
          ).toBe(players.get(BORIS));
          expect(boris.dataset.answered).toBe("reject");
        });

        // A renewal under a request, or a request under a renewal: the
        // newer card drops into the older one's place when it is answered.
        async function olderThenNewer(older: "request" | "renewal") {
          ticks = 1000;
          const request = () =>
            tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
          const renewal = async () => {
            myAlliances = [{ id: 7, other: BORIS, expiresAt: ticks + 250 }];
            await tick();
          };
          if (older === "request") {
            await request();
            await renewal();
          } else {
            await renewal();
            await request();
          }
          events = [];
          return {
            request: cardOf("Anna")!,
            renewal: cards().find((c) => c.dataset.cardKind === "renewal")!,
          };
        }

        it("keeps a quick second click from a renewal that drops into a request's place", async () => {
          const { request, renewal } = await olderThenNewer("request");
          press(button(request, "accept"), 100);
          await display.updateComplete;
          events = [];

          vi.advanceTimersByTime(450);
          press(button(renewal, "renew"), 104);
          await display.updateComplete;
          expect(events).toEqual([]);
          expect(renewal.dataset.answered).toBeUndefined();
          expect(mapHeard).toEqual([]);

          // Still for 500 ms, it takes a click.
          vi.advanceTimersByTime(50);
          press(button(renewal, "renew"), 104);
          await display.updateComplete;
          expect(renewal.dataset.answered).toBe("renew");
        });

        it("keeps a quick second click from a request that drops into a renewal's place", async () => {
          const { request, renewal } = await olderThenNewer("renewal");
          press(button(renewal, "renew"), 100);
          await display.updateComplete;
          events = [];

          vi.advanceTimersByTime(450);
          press(button(request, "accept"), 104);
          await display.updateComplete;
          expect(events).toEqual([]);
          expect(request.dataset.answered).toBeUndefined();

          vi.advanceTimersByTime(50);
          press(button(request, "accept"), 104);
          await display.updateComplete;
          expect(request.dataset.answered).toBe("accept");
        });

        it("answers renewal after renewal with quick clicks", async () => {
          ticks = 1000;
          myAlliances = [
            { id: 7, other: ANNA, expiresAt: ticks + 250 },
            { id: 8, other: BORIS, expiresAt: ticks + 250 },
          ];
          await tick();
          const [upper, lower] = cards();
          expect(upper.dataset.cardKind).toBe("renewal");
          expect(lower.dataset.cardKind).toBe("renewal");
          press(button(lower, "renew"), 100);
          await display.updateComplete;
          events = [];

          vi.advanceTimersByTime(450);
          press(button(upper, "renew"), 104);
          await display.updateComplete;
          expect(intents()).toHaveLength(1);
          expect(upper.dataset.answered).toBe("renew");
        });

        it("keeps the second click after the top card's answer from the map", async () => {
          const { boris } = await annaThenBoris();
          press(button(boris, "reject"), 100);
          await display.updateComplete;
          events = [];

          // Nothing took the top card's place.
          vi.advanceTimersByTime(450);
          pressMap(104);

          expect(mapHeard).toEqual([]);
        });

        it("keeps the second click after the top card's answer from any card", async () => {
          const { anna, boris } = await annaThenBoris();
          press(button(boris, "reject"), 100);
          await display.updateComplete;
          events = [];

          vi.advanceTimersByTime(450);
          press(button(anna, "accept"), 104);
          await display.updateComplete;

          expect(events).toEqual([]);
          expect(anna.dataset.answered).toBeUndefined();
          expect(mapHeard).toEqual([]);
        });

        it("guards nothing after the top card's answer from the keyboard", async () => {
          const { boris } = await annaThenBoris();
          press(button(boris, "reject"), 0, 0);
          await display.updateComplete;

          pressMap(0);
          expect(mapHeard).toEqual(["pointerdown", "click"]);
        });
      });

      describe("with no other card open", () => {
        async function rejectAnna(detail = 1) {
          await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
          press(button(cardOf("Anna")!, "reject"), 100, detail);
          await display.updateComplete;
        }

        it("keeps the second click of a double click from the map", async () => {
          await rejectAnna();
          vi.advanceTimersByTime(450);
          pressMap(104);
          expect(mapHeard).toEqual([]);
        });

        it.each([
          { what: "after a double click's time", ms: 500, x: 100 },
          { what: "17px away", ms: 100, x: 117 },
        ])("lets a click $what through", async ({ ms, x }) => {
          await rejectAnna();
          vi.advanceTimersByTime(ms);
          pressMap(x);
          expect(mapHeard).toEqual(["pointerdown", "click"]);
        });

        it("lets a click after the second one through", async () => {
          await rejectAnna();
          vi.advanceTimersByTime(300);
          pressMap(104);
          vi.advanceTimersByTime(100);
          pressMap(104);
          expect(mapHeard).toEqual(["pointerdown", "click"]);
        });

        it("guards nothing after an answer from the keyboard", async () => {
          await rejectAnna(0);
          pressMap(0);
          expect(mapHeard).toEqual(["pointerdown", "click"]);
        });

        it("stops guarding when the cards leave the page", async () => {
          await rejectAnna();
          display.remove();
          pressMap(100);
          expect(mapHeard).toEqual(["pointerdown", "click"]);
        });

        // The new card goes on top and drops into the answered card's place
        // when its fold ends, with what is left of the guard's time.
        describe("then a card arriving while it holds the answer", () => {
          async function borisDuringTheHold() {
            await rejectAnna();
            vi.advanceTimersByTime(100);
            await tick({
              [GameUpdateType.AllianceRequest]: [requestFrom(BORIS)],
            });
            const anna = cardOf("Anna")!;
            const boris = cardOf("Boris")!;
            expect(cards()).toEqual([boris, anna]);
            vi.advanceTimersByTime(380);
            endFold(anna);
            await display.updateComplete;
            expect(cards()).toEqual([boris]);
            events = [];
            return boris;
          }

          it("keeps the second click within the guard's time from it", async () => {
            const boris = await borisDuringTheHold();

            vi.advanceTimersByTime(10);
            press(button(boris, "accept"), 104);
            await display.updateComplete;

            expect(events).toEqual([]);
            expect(boris.dataset.answered).toBeUndefined();
          });

          it("takes a click once the card has been still for 500 ms", async () => {
            const boris = await borisDuringTheHold();

            // Past the guard, but the card only just dropped into place.
            vi.advanceTimersByTime(200);
            press(button(boris, "accept"), 104);
            await display.updateComplete;
            expect(events).toEqual([]);

            vi.advanceTimersByTime(300);
            press(button(boris, "accept"), 104);
            await display.updateComplete;
            expect(intents()).toHaveLength(1);
            expect(boris.dataset.answered).toBe("accept");
          });
        });
      });

      describe("on a card that moved under the pointer", () => {
        // A reply sent from somewhere else takes Anna's card out on a tick.
        const annaAnsweredElsewhere = () =>
          tick({
            [GameUpdateType.AllianceRequestReply]: [
              {
                type: GameUpdateType.AllianceRequestReply,
                request: requestFrom(ANNA),
                accepted: true,
              },
            ],
          });

        it("ignores a click that went down on another card", async () => {
          const { anna, boris } = await annaThenBoris();

          // The press goes down on Boris's card, which goes on a tick.
          button(boris, "reject").dispatchEvent(
            new PointerEvent("pointerdown", { bubbles: true, clientX: 100 }),
          );
          await tick({
            [GameUpdateType.AllianceRequestReply]: [
              {
                type: GameUpdateType.AllianceRequestReply,
                request: requestFrom(BORIS),
                accepted: true,
              },
            ],
          });
          expect(cards()).toEqual([anna]);
          button(anna, "reject").dispatchEvent(
            new MouseEvent("click", { bubbles: true, clientX: 100, detail: 1 }),
          );
          await display.updateComplete;

          expect(events).toEqual([]);
          expect(anna.dataset.answered).toBeUndefined();
        });

        it("ignores a click that went down off the cards", async () => {
          const { anna } = await annaThenBoris();

          pressMap(100);
          button(anna, "reject").dispatchEvent(
            new MouseEvent("click", { bubbles: true, clientX: 100, detail: 1 }),
          );
          await display.updateComplete;

          expect(events).toEqual([]);
        });

        it("ignores the pointer for 500 ms after the card dropped into place", async () => {
          const { boris } = await annaThenBoris();
          await annaAnsweredElsewhere();
          expect(cards()).toEqual([boris]);

          vi.advanceTimersByTime(499);
          press(button(boris, "reject"), 100);
          press([...boris.querySelectorAll("button")][0], 100);
          await display.updateComplete;
          expect(events).toEqual([]);

          vi.advanceTimersByTime(1);
          press(button(boris, "reject"), 100);
          await display.updateComplete;
          expect(intents()).toHaveLength(1);
        });

        it("still takes the keyboard at once", async () => {
          const { boris } = await annaThenBoris();
          await annaAnsweredElsewhere();

          press(button(boris, "reject"), 0, 0);
          await display.updateComplete;
          expect(intents()).toHaveLength(1);
        });

        it("leaves the cards below it alone", async () => {
          const { anna, boris } = await annaThenBoris();
          button(boris, "reject").dispatchEvent(
            new PointerEvent("pointerdown", { bubbles: true }),
          );
          await tick({
            [GameUpdateType.AllianceRequestReply]: [
              {
                type: GameUpdateType.AllianceRequestReply,
                request: requestFrom(BORIS),
                accepted: true,
              },
            ],
          });

          press(button(anna, "reject"), 100);
          await display.updateComplete;
          expect(intents()).toHaveLength(1);
        });
      });

      describe("from the keyboard", () => {
        const key = (
          target: HTMLElement,
          type: "keydown" | "keyup",
          repeat = false,
        ) => {
          const event = new KeyboardEvent(type, {
            key: "Enter",
            code: "Enter",
            repeat,
            bubbles: true,
            cancelable: true,
          });
          target.dispatchEvent(event);
          // Enter presses a focused button on keydown, unless cancelled.
          if (type === "keydown" && !event.defaultPrevented) {
            (document.activeElement as HTMLElement | null)?.click();
          }
          return event;
        };

        it("answers one card for a held Enter", async () => {
          const { anna, boris } = await annaThenBoris();
          button(boris, "accept").focus();

          key(button(boris, "accept"), "keydown");
          await display.updateComplete;
          const repeated = key(
            document.activeElement as HTMLElement,
            "keydown",
            true,
          );
          await display.updateComplete;

          expect(repeated.defaultPrevented).toBe(true);
          expect(intents()).toHaveLength(1);
          expect(cards()).toEqual([anna]);
          expect(anna.dataset.answered).toBeUndefined();
        });

        it("moves focus to the same answer on the card that takes the place", async () => {
          const { anna, boris } = await annaThenBoris();
          button(anna, "reject").focus();

          key(button(anna, "reject"), "keydown");
          await display.updateComplete;
          await display.updateComplete;

          expect(cards()).toEqual([boris]);
          expect(document.activeElement).toBe(button(boris, "reject"));
        });

        it("moves focus to the card below when the top card went", async () => {
          const { anna, boris } = await annaThenBoris();
          button(boris, "accept").focus();

          key(button(boris, "accept"), "keydown");
          await display.updateComplete;
          await display.updateComplete;

          expect(document.activeElement).toBe(button(anna, "accept"));
        });

        it("moves focus from a request's yes to a renewal's", async () => {
          ticks = 1000;
          await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
          myAlliances = [{ id: 7, other: BORIS, expiresAt: ticks + 250 }];
          await tick();
          const renewal = cards().find(
            (card) => card.dataset.cardKind === "renewal",
          )!;
          const anna = cardOf("Anna")!;
          expect(cards()).toEqual([renewal, anna]);
          button(anna, "accept").focus();

          key(button(anna, "accept"), "keydown");
          await display.updateComplete;
          await display.updateComplete;

          expect(document.activeElement).toBe(button(renewal, "renew"));
        });

        it("moves focus nowhere when no card is left open", async () => {
          await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
          const anna = cardOf("Anna")!;
          button(anna, "reject").focus();

          key(button(anna, "reject"), "keydown");
          await display.updateComplete;

          // It holds its answer: nothing took its place.
          expect(cards()).toEqual([anna]);
          expect(anna.dataset.answered).toBe("reject");
        });
      });
    });

    it("stays through the reply and its own expiry, and goes when it has folded", async () => {
      const anna = await answerAnna("reject");

      await tick({
        [GameUpdateType.AllianceRequestReply]: [
          {
            type: GameUpdateType.AllianceRequestReply,
            request: requestFrom(ANNA),
            accepted: false,
          },
        ],
      });
      await advance(300);
      expect(cards()).toEqual([anna]);

      endFold(anna);
      await display.updateComplete;
      expect(cards()).toEqual([]);
    });

    it("ignores the end of any other animation on the card", async () => {
      const anna = await answerAnna();

      // The opening the answer cut short, and the card's own rise.
      endFold(anna, "card-open");
      const rise = new Event("animationend", { bubbles: true });
      Object.defineProperty(rise, "animationName", { value: "card-fold" });
      anna.dispatchEvent(rise);
      await display.updateComplete;

      expect(cards()).toEqual([anna]);
    });

    it("keeps the rejected card's other buttons out of reach too", async () => {
      const anna = await answerAnna("reject");

      expect(anna.dataset.answered).toBe("reject");
      expect(actions(anna).filter((b) => !b.hasAttribute("inert"))).toEqual([
        button(anna, "reject"),
      ]);
      expect(line(anna).dataset.timeLeft).toBe("1");
    });

    it("ends on its fold, not on the end of its button's motion", async () => {
      const anna = await answerAnna();

      // The chosen icon's pop and the buttons closing up end first.
      const pop = new Event("animationend", { bubbles: true });
      Object.defineProperty(pop, "animationName", {
        value: "card-answer-pop",
      });
      button(anna, "accept").querySelector("of-icon")!.dispatchEvent(pop);
      button(anna, "reject").dispatchEvent(
        new Event("transitionend", { bubbles: true }),
      );
      await display.updateComplete;
      expect(cards()).toEqual([anna]);

      endFold(anna);
      await display.updateComplete;
      expect(cards()).toEqual([]);
    });

    it("is never answered by Focus", async () => {
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      const anna = cardOf("Anna")!;

      button(anna, "focus").click();
      await display.updateComplete;

      expect(anna.dataset.answered).toBeUndefined();
      expect(actions(anna).every((b) => !b.disabled)).toBe(true);
    });

    it("goes at once when the player dies, since it is no longer drawn", async () => {
      await answerAnna();
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(BORIS)] });

      const me = players.get(ME)!;
      me.isAlive = () => false;
      try {
        await tick();
        me.isAlive = () => true;
        await tick();
      } finally {
        me.isAlive = () => true;
      }

      // Boris's card was still open: it is back with the player.
      expect(cards()).toEqual([cardOf("Boris")]);
    });
  });

  // A card whose question went greys out where it is, fades, and leaves an
  // empty space while the pointer is on the stack, so the cards above stay
  // where the pointer expects them.
  describe("ended card", () => {
    let map: HTMLElement;
    let mapHeard: string[];

    beforeEach(() => {
      vi.useFakeTimers({
        toFake: ["performance", "setTimeout", "clearTimeout"],
      });
      map = document.createElement("canvas");
      document.body.appendChild(map);
      mapHeard = [];
      for (const type of ["pointerdown", "click"])
        map.addEventListener(type, () => mapHeard.push(type));
    });
    afterEach(() => {
      map.remove();
      vi.useRealTimers();
    });

    const list = () =>
      display.querySelector<HTMLElement>("[data-cards]")!.firstElementChild!;
    const slot = (card: HTMLElement) => card.hasAttribute("data-card-slot");
    const pointer = (type: string, pointerType = "mouse") =>
      list().dispatchEvent(
        new PointerEvent(type, {
          bubbles: type === "pointerdown",
          pointerType,
        }),
      );
    const press = (target: HTMLElement, clientX = 100, detail = 1) => {
      if (detail > 0) {
        target.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, clientX }),
        );
      }
      target.dispatchEvent(
        new MouseEvent("click", { bubbles: true, clientX, detail }),
      );
    };
    // The fade, then the close of the space.
    const endFade = async (card: HTMLElement) => {
      endFold(card, "card-ended");
      await display.updateComplete;
    };
    const endClose = async (card: HTMLElement) => {
      endFold(card, "card-fold");
      await display.updateComplete;
    };
    const region = () =>
      display.querySelector<HTMLElement>('[aria-live="assertive"]')!;
    const said = () =>
      [...region().querySelectorAll("p")].map((p) => p.textContent);

    // Anna's card below, Boris's above it; Anna's lapses.
    async function annaLapsesUnderBoris() {
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      await advance(50);
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(BORIS)] });
      const anna = cardOf("Anna")!;
      const boris = cardOf("Boris")!;
      await advance(149);
      expect(anna.dataset.ended).toBe("expired");
      events = [];
      return { anna, boris };
    }

    it("greys out in place when it lapses, out of reach", async () => {
      const { anna, boris } = await annaLapsesUnderBoris();

      expect(cards()).toEqual([boris, anna]);
      expect(boris.dataset.ended).toBeUndefined();
      expect(anna.getAttribute("aria-disabled")).toBe("true");
      for (const b of anna.querySelectorAll("button")) {
        expect(b.getAttribute("aria-disabled")).toBe("true");
        expect(b.getAttribute("tabindex")).toBe("-1");
        expect(b.disabled).toBe(false);
      }
      expect(anna.querySelector("[data-time-left]")).toBeNull();
    });

    it("answers nothing, from the pointer or the keyboard", async () => {
      const { anna } = await annaLapsesUnderBoris();

      // Its title, Focus, Accept and Reject.
      for (const b of anna.querySelectorAll("button")) {
        press(b);
        press(b, 0, 0);
      }
      await display.updateComplete;

      expect(events).toEqual([]);
      expect(anna.dataset.answered).toBeUndefined();
      expect(mapHeard).toEqual([]);
    });

    // The game's answer to a request, as GameImpl sends it.
    const replyTo = (
      requestorID: number,
      accepted: boolean,
      createdAt = 1,
    ) => ({
      [GameUpdateType.AllianceRequestReply]: [
        {
          type: GameUpdateType.AllianceRequestReply,
          request: requestFrom(requestorID, createdAt),
          accepted,
        },
      ],
    });

    // Anna's and Boris's requests, 5 s in.
    async function twoRequests() {
      await tick({
        [GameUpdateType.AllianceRequest]: [
          requestFrom(ANNA),
          requestFrom(BORIS),
        ],
      });
      await advance(50);
      events = [];
      return { anna: cardOf("Anna")!, boris: cardOf("Boris")! };
    }

    // Every rejection the game makes with time left on the request:
    // NukeExecution:186-193 when the requestor nukes me, and, when I strike
    // at the requestor, AttackExecution:411-417, TransportShipExecution:
    // 345-351 and NukeExecution:173-178. The feed tells of the strike.
    it.each([
      "the requestor nukes me",
      "I attack the requestor",
      "I send a boat to the requestor",
      "my bomb hits the requestor",
    ])(
      "greys out, with nothing read out, when the game rejects it as %s",
      async () => {
        const { anna, boris } = await twoRequests();
        const before = said();

        await tick(replyTo(ANNA, false));

        expect(cards()).toEqual([boris, anna]);
        expect(anna.dataset.ended).toBe("closed");
        expect(boris.dataset.ended).toBeUndefined();
        expect(said()).toEqual(before);
      },
    );

    it("closes, with nothing read out, when the requestor dies", async () => {
      const { anna, boris } = await twoRequests();
      const borisPlayer = players.get(BORIS)!;
      borisPlayer.isAlive = () => false;
      try {
        await tick();
      } finally {
        borisPlayer.isAlive = () => true;
      }

      expect(cards()).toEqual([boris, anna]);
      expect(boris.dataset.ended).toBe("closed");
      expect(said()).toEqual([
        "Anna asks for an alliance 20 seconds to answer",
        "Boris asks for an alliance 20 seconds to answer",
      ]);
    });

    it("goes at once when I accept it from somewhere else", async () => {
      const { boris } = await twoRequests();

      await tick(replyTo(ANNA, true));

      expect(cards()).toEqual([boris]);
    });

    it("greys out when the game rejects the lapsed request on the same tick", async () => {
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      const anna = cardOf("Anna")!;
      ticks += 199;
      await tick({
        [GameUpdateType.AllianceRequestReply]: [
          {
            type: GameUpdateType.AllianceRequestReply,
            request: requestFrom(ANNA, 1),
            accepted: false,
          },
        ],
      });

      expect(cards()).toEqual([anna]);
      expect(anna.dataset.ended).toBe("expired");
    });

    describe("a renewal prompt", () => {
      async function renewal() {
        ticks = 1000;
        myAlliances = [{ id: 7, other: BORIS, expiresAt: ticks + 250 }];
        await tick();
        return cards()[0];
      }

      it("greys out when the alliance breaks", async () => {
        const card = await renewal();
        myAlliances = [];
        await tick({
          [GameUpdateType.BrokeAlliance]: [
            { type: GameUpdateType.BrokeAlliance, allianceID: 7 },
          ],
        });

        expect(cards()).toEqual([card]);
        expect(card.dataset.ended).toBe("closed");
      });

      it("greys out when the alliance ends, and leaves the line to the feed", async () => {
        const card = await renewal();
        myAlliances = [];
        await tick();

        expect(card.dataset.ended).toBe("closed");
        expect(said()).toEqual([
          "Your alliance with Boris ends soon 25 seconds to answer",
        ]);
      });
    });

    describe("its space", () => {
      it("closes at once after the fade when the pointer is not on the cards", async () => {
        const { anna, boris } = await annaLapsesUnderBoris();

        await endFade(anna);
        expect(slot(anna)).toBe(true);
        await endClose(anna);

        expect(cards()).toEqual([boris]);
      });

      it("stays while the pointer is on the cards, and closes when it leaves", async () => {
        const { anna, boris } = await annaLapsesUnderBoris();
        pointer("pointerenter");

        await endFade(anna);
        await advance(20);
        expect(cards()).toEqual([boris, anna]);
        expect(slot(anna)).toBe(true);
        // Nothing asks the space to close: its close never ends.
        await endClose(anna);
        expect(cards()).toEqual([boris, anna]);

        pointer("pointerleave");
        await display.updateComplete;
        await endClose(anna);
        expect(cards()).toEqual([boris]);
      });

      it("keeps the card above out of the pointer's reach for a moment once it closes", async () => {
        const { anna, boris } = await annaLapsesUnderBoris();
        await endFade(anna);
        await endClose(anna);

        press(button(boris, "accept"));
        await display.updateComplete;
        expect(events).toEqual([]);

        vi.advanceTimersByTime(500);
        press(button(boris, "accept"));
        await display.updateComplete;
        expect(intents()).toHaveLength(1);
      });

      it("takes a click and lets nothing under it hear it", async () => {
        const { anna } = await annaLapsesUnderBoris();
        pointer("pointerenter");
        await endFade(anna);

        press(anna);
        for (const b of anna.querySelectorAll("button")) press(b);
        await display.updateComplete;

        expect(mapHeard).toEqual([]);
        expect(events).toEqual([]);
        expect(anna.hasAttribute("inert")).toBe(false);
        expect(
          [...anna.querySelectorAll("*")].some((el) =>
            el.hasAttribute("inert"),
          ),
        ).toBe(false);
      });

      it("stays while focus is in the cards", async () => {
        const { anna, boris } = await annaLapsesUnderBoris();
        button(boris, "focus").focus();

        await endFade(anna);
        await endClose(anna);
        expect(cards()).toEqual([boris, anna]);

        // The pointer passes over the cards and leaves; focus is still in.
        pointer("pointerenter");
        pointer("pointerleave");
        await display.updateComplete;
        await endClose(anna);
        expect(cards()).toEqual([boris, anna]);

        // Focus moves within the cards, then leaves them.
        button(boris, "accept").focus();
        await endClose(anna);
        expect(cards()).toEqual([boris, anna]);
        button(boris, "accept").blur();
        await display.updateComplete;
        await endClose(anna);
        expect(cards()).toEqual([boris]);
      });

      it("stays while a finger is down, and 1.5 s after it lifts", async () => {
        const { anna, boris } = await annaLapsesUnderBoris();
        // A finger has no hover: it leaves as soon as it lifts.
        pointer("pointerenter", "touch");
        pointer("pointerdown", "touch");

        // A long press.
        await endFade(anna);
        vi.advanceTimersByTime(3000);
        await tick();
        await endClose(anna);
        expect(cards()).toEqual([boris, anna]);

        pointer("pointerup", "touch");
        pointer("pointerleave", "touch");
        vi.advanceTimersByTime(1499);
        await tick();
        await endClose(anna);
        expect(cards()).toEqual([boris, anna]);

        vi.advanceTimersByTime(1);
        await display.updateComplete;
        await endClose(anna);
        expect(cards()).toEqual([boris]);
      });

      it("stays while the finger scrolls the cards", async () => {
        const { anna, boris } = await annaLapsesUnderBoris();
        const scroller = display.querySelector<HTMLElement>("[data-cards]")!;
        pointer("pointerdown", "touch");
        // The browser takes the finger over to scroll.
        pointer("pointercancel", "touch");
        await endFade(anna);

        for (let i = 0; i < 4; i++) {
          vi.advanceTimersByTime(1000);
          scroller.dispatchEvent(new Event("scroll"));
        }
        await tick();
        await endClose(anna);
        expect(cards()).toEqual([boris, anna]);

        vi.advanceTimersByTime(1500);
        await display.updateComplete;
        await endClose(anna);
        expect(cards()).toEqual([boris]);
      });

      it.each(["pointerdown", "pointermove"])(
        "stays for a mouse that gives a %s on the cards without entering them",
        async (type) => {
          const { anna, boris } = await annaLapsesUnderBoris();
          pointer(type);
          await endFade(anna);
          await tick();
          await endClose(anna);
          expect(cards()).toEqual([boris, anna]);

          pointer("pointerleave");
          await display.updateComplete;
          await endClose(anna);
          expect(cards()).toEqual([boris]);
        },
      );

      it("hides the empty space from screen readers, but still takes clicks", async () => {
        const { anna } = await annaLapsesUnderBoris();
        pointer("pointerenter");
        expect(anna.hasAttribute("aria-hidden")).toBe(false);

        await endFade(anna);
        expect(anna.getAttribute("aria-hidden")).toBe("true");
        expect(anna.hasAttribute("inert")).toBe(false);
      });

      it("closes once focus left with a card answered from the keyboard", async () => {
        const { anna, boris } = await annaLapsesUnderBoris();
        button(boris, "accept").focus();
        await endFade(anna);
        expect(slot(anna)).toBe(true);
        // Boris's card is the one card open: it holds its answer, then folds.
        button(boris, "accept").click();
        await display.updateComplete;
        await endClose(anna);
        expect(cards()).toEqual([boris, anna]);

        // Its focused button goes with it, with no focusout on the cards.
        endFold(boris);
        await display.updateComplete;
        await tick();
        await endClose(anna);
        expect(cards()).toEqual([]);
      });

      it("keeps the cards above out of the pointer's reach from the moment it starts closing", async () => {
        const { anna, boris } = await annaLapsesUnderBoris();
        pointer("pointerenter");
        await endFade(anna);
        pointer("pointerleave");
        await display.updateComplete;

        // The space is closing, and Boris's card drops with it.
        vi.advanceTimersByTime(100);
        press(button(boris, "accept"));
        await display.updateComplete;
        expect(events).toEqual([]);
      });
    });

    describe("without animations", () => {
      let running: Animation[];
      beforeEach(() => {
        running = [];
        (
          HTMLElement.prototype as { getAnimations?: () => Animation[] }
        ).getAnimations = () => running;
      });
      afterEach(() => {
        delete (HTMLElement.prototype as { getAnimations?: unknown })
          .getAnimations;
      });

      it("fades and closes without waiting for an animation's end", async () => {
        const { boris } = await annaLapsesUnderBoris();
        await display.updateComplete;
        await display.updateComplete;

        expect(cards()).toEqual([boris]);
      });

      it("waits for the animation that runs", async () => {
        running = [{} as Animation];
        const { anna, boris } = await annaLapsesUnderBoris();
        await display.updateComplete;

        expect(cards()).toEqual([boris, anna]);
        expect(slot(anna)).toBe(false);
      });
    });

    it("does not count as open", async () => {
      const { boris } = await annaLapsesUnderBoris();

      // Boris's is the one card open: it holds its answer.
      press(button(boris, "accept"));
      await display.updateComplete;
      expect(boris.dataset.answered).toBe("accept");
    });

    it("lets the guard keep the second click from the map when it is all that is above", async () => {
      // A renewal at the bottom, Anna's request, and Boris's on top, which
      // arrives late and lapses first.
      ticks = 1000;
      myAlliances = [{ id: 7, other: ANNA, expiresAt: ticks + 250 }];
      await tick();
      await tick({ [GameUpdateType.AllianceRequest]: [requestFrom(ANNA)] });
      await tick({
        [GameUpdateType.AllianceRequest]: [requestFrom(BORIS, ticks - 190)],
      });
      await advance(10);
      const anna = cardOf("Anna")!;
      expect(cardOf("Boris")!.dataset.ended).toBe("expired");
      expect(cards()).toHaveLength(3);

      // Two cards are open: Anna's goes at once, and no open card drops
      // into its place.
      press(button(anna, "reject"));
      await display.updateComplete;
      expect(cards()).not.toContain(anna);
      vi.advanceTimersByTime(100);
      map.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, clientX: 100 }),
      );
      expect(mapHeard).toEqual([]);
    });

    describe("screen readers", () => {
      it("reads out once that a request lapsed", async () => {
        const { anna } = await annaLapsesUnderBoris();
        await advance(5);

        expect(said()).toEqual([
          "Anna asks for an alliance 20 seconds to answer",
          "The alliance request from Anna expired",
          "Boris asks for an alliance 20 seconds to answer",
        ]);

        await endFade(anna);
        await endClose(anna);
        expect(said()).toEqual([
          "Boris asks for an alliance 20 seconds to answer",
        ]);
      });

      it("stays silent in a replay", async () => {
        replay = true;
        await annaLapsesUnderBoris();

        expect(said()).toEqual([]);
      });
    });

    it("goes at once when the player dies, since it is no longer drawn", async () => {
      await annaLapsesUnderBoris();
      const me = players.get(ME)!;
      me.isAlive = () => false;
      try {
        await tick();
      } finally {
        me.isAlive = () => true;
      }
      await tick();

      expect(cards()).toEqual([cardOf("Boris")]);
    });
  });

  describe("renewal card", () => {
    async function renewalWith(other: number) {
      // Late in the game: the prompt skips alliances checked within the
      // last prompt window, and an unchecked one counts as checked at 0.
      ticks = 1000;
      myAlliances = [{ id: 7, other, expiresAt: ticks + 250 }];
      await tick();
      return cards().find((card) => card.dataset.cardKind === "renewal")!;
    }

    it("shows Focus, Renew and Ignore in that order", async () => {
      const card = await renewalWith(BORIS);

      expect(card.getAttribute("role")).toBe("group");
      expect(card.getAttribute("aria-label")).toBe(
        "Your alliance with Boris ends soon",
      );
      expect(actions(card).map((b) => b.dataset.cardAction)).toEqual([
        "focus",
        "renew",
        "ignore",
      ]);
    });

    it("stands out from a request with an hourglass and a tint", async () => {
      const card = await renewalWith(BORIS);

      expect(icons(card)).toContain("hourglass");
      expect(icons(card)).not.toContain("alliance");
      expect(tint(card)).not.toBeNull();
    });

    it("counts down to the end of the alliance", async () => {
      const card = await renewalWith(BORIS);

      // The alliance ends at 1250 and the prompt opened at 1001.
      expect(timeLeft(card)).toEqual({ seconds: "25s", line: 249 / 300 });

      await advance(150);
      expect(timeLeft(card)).toEqual({ seconds: "10s", line: 99 / 300 });
    });

    it("renews and shows the answer", async () => {
      const card = await renewalWith(BORIS);

      button(card, "renew").click();
      await display.updateComplete;

      expect(intents()).toHaveLength(1);
      expect(intents()[0]).toBeInstanceOf(SendAllianceExtensionIntentEvent);
      expect((intents()[0] as SendAllianceExtensionIntentEvent).recipient).toBe(
        players.get(BORIS),
      );
      expect(card.dataset.answered).toBe("renew");
    });

    it("ignores without sending anything and shows the answer", async () => {
      const card = await renewalWith(BORIS);

      button(card, "ignore").click();
      await display.updateComplete;

      expect(events).toEqual([]);
      expect(card.dataset.answered).toBe("ignore");
    });

    it("still goes when the alliance breaks while it shows the answer", async () => {
      const card = await renewalWith(BORIS);
      button(card, "renew").click();
      await display.updateComplete;

      myAlliances = [];
      await tick({
        [GameUpdateType.BrokeAlliance]: [
          { type: GameUpdateType.BrokeAlliance, allianceID: 7 },
        ],
      });
      expect(cards()).toEqual([card]);

      endFold(card);
      await display.updateComplete;
      expect(cards()).toEqual([]);
    });

    it("focuses the ally and keeps the card", async () => {
      const card = await renewalWith(BORIS);

      button(card, "focus").click();
      await display.updateComplete;

      expect(intents()).toHaveLength(1);
      expect((intents()[0] as GoToPlayerEvent).player).toBe(players.get(BORIS));
      expect(cards()).toEqual([card]);
    });

    describe("when the ally asked to renew", () => {
      const asks = (playerID: number, allianceID = 7) => ({
        [GameUpdateType.AllianceExtension]: [
          { type: GameUpdateType.AllianceExtension, playerID, allianceID },
        ],
      });
      const region = () =>
        display.querySelector<HTMLElement>('[aria-live="assertive"]')!;
      const said = () =>
        [...region().querySelectorAll("p")].map((p) => p.textContent);
      const agreedLine = (card: HTMLElement) =>
        card.querySelector<HTMLElement>("[data-card-agreed]");
      // The card's own sentence, which the ally's line replaces.
      const showsExpiry = (card: HTMLElement) =>
        card.textContent?.includes("Your alliance with Boris ends soon");

      it("says so in place of its sentence when they asked as it opened", async () => {
        ticks = 1000;
        myAlliances = [{ id: 7, other: BORIS, expiresAt: ticks + 250 }];
        await tick(asks(BORIS));
        const card = cards()[0];

        expect(card.hasAttribute("data-agreed")).toBe(true);
        expect(showsExpiry(card)).toBe(false);
        expect(agreedLine(card)?.textContent?.trim()).toBe(
          "Boris wants to renew your alliance",
        );
        expect(agreedLine(card)?.querySelector("strong")?.textContent).toBe(
          "Boris",
        );
        // No mark of its own: the card's hourglass stays the only one.
        expect(icons(card)).not.toContain("check");
        expect(icons(card)).toContain("hourglass");
        // The card's own line says it, in place of its sentence.
        expect(said()).toEqual([
          "Boris wants to renew your alliance 25 seconds to answer",
        ]);
        expect(card.getAttribute("aria-label")).toBe(
          "Boris wants to renew your alliance",
        );
      });

      it("says so, and reads it out once, when they ask while it is open", async () => {
        const card = await renewalWith(BORIS);
        expect(card.hasAttribute("data-agreed")).toBe(false);
        expect(showsExpiry(card)).toBe(true);
        expect(agreedLine(card)).toBeNull();

        await tick(asks(BORIS));
        expect(card.hasAttribute("data-agreed")).toBe(true);
        expect(agreedLine(card)).not.toBeNull();
        expect(showsExpiry(card)).toBe(false);

        await advance(10);
        await tick(asks(BORIS));
        expect(said()).toEqual([
          "Your alliance with Boris ends soon 25 seconds to answer",
          "Boris wants to renew your alliance",
        ]);
      });

      it("replaces the expiry sentence with the line, on screen and for screen readers", async () => {
        const card = await renewalWith(BORIS);
        expect(card.getAttribute("aria-label")).toBe(
          "Your alliance with Boris ends soon",
        );

        await tick(asks(BORIS));
        // One line in the title, not the two one over the other.
        const title = agreedLine(card)!.parentElement!;
        expect(title.textContent?.trim()).toBe(
          "Boris wants to renew your alliance",
        );
        expect(showsExpiry(card)).toBe(false);
        expect(card.getAttribute("aria-label")).toBe(
          "Boris wants to renew your alliance",
        );
      });

      it("ignores an ask for another alliance", async () => {
        const card = await renewalWith(BORIS);
        await tick(asks(BORIS, 8));

        expect(card.hasAttribute("data-agreed")).toBe(false);
      });

      it("stays silent in a replay", async () => {
        replay = true;
        const card = await renewalWith(BORIS);
        await tick(asks(BORIS));

        expect(card.hasAttribute("data-agreed")).toBe(true);
        expect(said()).toEqual([]);
      });

      it("starts the next window afresh once the alliance is renewed", async () => {
        const card = await renewalWith(BORIS);
        await tick(asks(BORIS));
        button(card, "renew").click();
        await display.updateComplete;

        // My ask renews it on the next tick, for another 3000 ticks.
        myAlliances = [{ id: 7, other: BORIS, expiresAt: ticks + 1 + 3000 }];
        await tick(asks(ME));
        endFold(card);
        await display.updateComplete;
        expect(cards()).toEqual([]);

        await advance(2800);
        const next = cards()[0];
        expect(next.dataset.cardKind).toBe("renewal");
        expect(next.hasAttribute("data-agreed")).toBe(false);
        expect(agreedLine(next)).toBeNull();
        expect(showsExpiry(next)).toBe(true);
      });

      it("tells the feed when I ignore the card, so it says their ask itself", async () => {
        display.init();
        const card = await renewalWith(BORIS);
        const renewals = allianceRenewals(display.game);
        expect(renewals.cardOpen(myAlliances[0] as never)).toBe(true);

        button(card, "ignore").click();
        await display.updateComplete;

        expect(renewals.cardOpen(myAlliances[0] as never)).toBe(false);
      });
    });
  });
});
