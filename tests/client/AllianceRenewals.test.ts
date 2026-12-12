import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { GameUpdates, MessageType } from "@openfront/engine-api/game/GameTypes";
import {
  AllianceView,
  GameUpdateType,
} from "@openfront/engine-api/game/GameUpdates";
import { EventBus } from "@openfront/shared/EventBus";
import en from "../../resources/lang/en.json";
// Side-effect imports: the @customElement decorators register the layers.
import "../../src/client/hud/layers/ActionableEvents";
import type { ActionableEvents } from "../../src/client/hud/layers/ActionableEvents";
import { allianceRenewals } from "../../src/client/hud/layers/AllianceRenewals";
import "../../src/client/hud/layers/EventsDisplay";
import type { EventsDisplay } from "../../src/client/hud/layers/EventsDisplay";
import type { GameView } from "../../src/client/view";

const ME = 1;
const ANNA = 2;

describe("alliance renewals", () => {
  let ticks: number;
  let alliances: AllianceView[];
  let game: GameView;

  const players = new Map(
    [ME, ANNA].map((id) => [
      `p${id}`,
      { id: () => `p${id}`, smallID: () => id },
    ]),
  );

  const asked = (playerID: number, allianceID = 7) =>
    ({
      [GameUpdateType.AllianceExtension]: [
        { type: GameUpdateType.AllianceExtension, playerID, allianceID },
      ],
    }) as unknown as GameUpdates;
  const alliance = () => alliances[0];

  beforeEach(() => {
    ticks = 1000;
    // In its window: it ends in 250 ticks, the window is the last 300.
    alliances = [
      {
        id: 7,
        other: `p${ANNA}`,
        createdAt: 0,
        expiresAt: 1250,
        hasExtensionRequest: true,
      },
    ];
    game = {
      ticks: () => ticks,
      myPlayer: () => ({ smallID: () => ME, alliances: () => alliances }),
      player: (id: string) => players.get(id),
      config: () => ({ allianceExtensionPromptOffset: () => 300 }),
    } as unknown as GameView;
  });

  it("is one per game", () => {
    expect(allianceRenewals(game)).toBe(allianceRenewals(game));
    expect(allianceRenewals({ ...game } as GameView)).not.toBe(
      allianceRenewals(game),
    );
  });

  it("counts a renewal card open only where the cards are shown", () => {
    const renewals = allianceRenewals(game);
    // The replay viewer runs the feed alone.
    expect(renewals.cardOpen(alliance())).toBe(false);

    renewals.showCards();
    expect(renewals.cardOpen(alliance())).toBe(true);
    renewals.ignore(7);
    expect(renewals.cardOpen(alliance())).toBe(false);
  });

  it("knows who asked to renew in the window", () => {
    const renewals = allianceRenewals(game);
    renewals.read(asked(ANNA));

    expect(renewals.allyAgreed(alliance())).toBe(true);
    expect(renewals.agreedBy(alliance(), ANNA)).toBe(true);
    expect(renewals.agreedBy(alliance(), ME)).toBe(false);
  });

  it("reads the same updates once, from either layer", () => {
    const renewals = allianceRenewals(game);
    const updates = asked(ANNA);
    renewals.read(updates);
    alliances = [{ ...alliance(), expiresAt: 4000 }];
    renewals.read(updates);
    alliances = [{ ...alliance(), expiresAt: 1250 }];

    expect(renewals.allyAgreed(alliance())).toBe(false);
  });

  it("forgets an ask that renewed the alliance on the same tick", () => {
    const renewals = allianceRenewals(game);
    // Both asked: the game extended the alliance on the tick it says so.
    alliances = [{ ...alliance(), expiresAt: ticks + 3000 }];
    renewals.read(asked(ANNA));

    expect(renewals.allyAgreed(alliance())).toBe(false);
    // Its next window starts afresh.
    ticks += 2800;
    renewals.read(null);
    expect(renewals.inWindow(alliance())).toBe(true);
    expect(renewals.allyAgreed(alliance())).toBe(false);
  });

  it("forgets an ask once the alliance is renewed", () => {
    const renewals = allianceRenewals(game);
    renewals.read(asked(ANNA));
    ticks++;
    alliances = [{ ...alliance(), expiresAt: ticks + 3000 }];
    renewals.read(asked(ME));

    ticks += 2800;
    renewals.read(null);
    expect(renewals.allyAgreed(alliance())).toBe(false);
  });

  it("does not count an ask from later in the game, after a replay seeks back", () => {
    const renewals = allianceRenewals(game);
    renewals.read(asked(ANNA));
    ticks = 990;
    renewals.read(null);

    expect(renewals.inWindow(alliance())).toBe(true);
    expect(renewals.allyAgreed(alliance())).toBe(false);
  });

  it("forgets an ask once the alliance breaks or expires", () => {
    const renewals = allianceRenewals(game);
    renewals.read(asked(ANNA));
    const ended = alliance();
    alliances = [];
    renewals.read(null);

    // Were it somehow back, it would not have been asked.
    alliances = [ended];
    expect(renewals.allyAgreed(alliance())).toBe(false);
  });

  it("finds my alliance with a player", () => {
    const renewals = allianceRenewals(game);
    expect(renewals.allianceWith(players.get(`p${ANNA}`) as never)?.id).toBe(7);
    expect(renewals.allianceWith(players.get(`p${ME}`) as never)).toBe(
      undefined,
    );
  });
});

// Both layers on one game, ticked in GameRenderer's order: the feed, then
// the cards.
describe("alliance renewals in the feed and on the cards", () => {
  const BORIS = 3;
  let ticks: number;
  let updates: Partial<Record<GameUpdateType, unknown[]>>;
  let alliances: AllianceView[];
  let feed: EventsDisplay;
  let cards: ActionableEvents;
  let langSelector: HTMLElement;

  function player(smallID: number, name: string) {
    return {
      id: () => `p${smallID}`,
      smallID: () => smallID,
      displayName: () => name,
      type: () => "HUMAN",
      isPlayer: () => true,
      isAlive: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
      isAlliedWith: () => true,
      isRequestingAllianceWith: () => false,
      getTraitorRemainingTicks: () => 0,
      alliances: () => (smallID === ME ? alliances : []),
    };
  }
  const players = new Map([
    [ME, player(ME, "Me")],
    [BORIS, player(BORIS, "Boris")],
  ]);

  async function tick(next: Partial<Record<GameUpdateType, unknown[]>> = {}) {
    ticks++;
    updates = next;
    feed.tick();
    cards.tick();
    await feed.updateComplete;
    await cards.updateComplete;
  }

  const borisAsks = (wants = true) => ({
    [GameUpdateType.AllianceExtension]: [
      {
        type: GameUpdateType.AllianceExtension,
        playerID: BORIS,
        allianceID: 7,
      },
    ],
    ...(wants
      ? {
          [GameUpdateType.DisplayEvent]: [
            {
              type: GameUpdateType.DisplayEvent,
              message: "events_display.wants_to_renew_alliance",
              messageType: MessageType.RENEW_ALLIANCE,
              playerID: ME,
              params: { name: "Boris" },
              focusPlayerID: BORIS,
            },
          ],
        }
      : {}),
  });
  const feedRows = () =>
    [...feed.querySelectorAll<HTMLElement>("[data-event-row]")].map((row) =>
      row.textContent?.trim(),
    );
  const card = () => cards.querySelector<HTMLElement>("[data-event-card]");
  const press = (action: string) =>
    card()!
      .querySelector<HTMLButtonElement>(`[data-card-action="${action}"]`)!
      .click();

  beforeEach(() => {
    document.body.innerHTML = "";
    langSelector = document.createElement("lang-selector");
    Object.assign(langSelector, {
      currentLang: "en",
      translations: {
        "events_display.about_to_expire": en.events_display.about_to_expire,
        "events_display.alliance_renewed": en.events_display.alliance_renewed,
        "events_display.renew_waiting": en.events_display.renew_waiting,
        "events_display.wants_to_renew_alliance":
          en.events_display.wants_to_renew_alliance,
      },
    });
    document.body.appendChild(langSelector);

    ticks = 999;
    updates = {};
    // The renewal window opens at 1000, the first tick.
    alliances = [
      {
        id: 7,
        other: `p${BORIS}`,
        createdAt: 0,
        expiresAt: 1300,
        hasExtensionRequest: true,
      },
    ];
    const game = {
      inSpawnPhase: () => false,
      ticks: () => ticks,
      isCatchingUp: () => false,
      myPlayer: () => players.get(ME),
      player: (id: string) => [...players.values()].find((p) => p.id() === id),
      playerBySmallID: (id: number) => players.get(id),
      updatesSinceLastTick: () => updates,
      config: () => ({
        isReplay: () => false,
        allianceRequestDuration: () => 200,
        allianceExtensionPromptOffset: () => 300,
        traitorDuration: () => 300,
      }),
    } as unknown as GameView;
    const eventBus = new EventBus();

    feed = document.createElement("events-display") as EventsDisplay;
    cards = document.createElement("actionable-events") as ActionableEvents;
    for (const layer of [feed, cards]) {
      layer.eventBus = eventBus;
      layer.game = game;
      document.body.appendChild(layer);
    }
    feed.init();
    cards.init();
  });

  afterEach(() => {
    feed.remove();
    cards.remove();
    langSelector.remove();
  });

  it("puts the ally's ask on the card that opens on the same tick, not in the feed", async () => {
    await tick(borisAsks());

    expect(card()?.dataset.cardKind).toBe("renewal");
    expect(card()?.hasAttribute("data-agreed")).toBe(true);
    expect(feedRows()).toEqual([]);
  });

  it("puts the ally's ask in the feed after I ignored the card", async () => {
    await tick();
    press("ignore");
    await tick(borisAsks());

    expect(feedRows()).toEqual(["Boris wants to renew your alliance"]);
  });

  it("waits for the ally after Renew on the card, then shows the renewal", async () => {
    await tick();
    press("renew");
    await tick();
    expect(feedRows()).toEqual([
      "You asked Boris to renew: waiting for their answer",
    ]);

    alliances = [{ ...alliances[0], expiresAt: ticks + 1 + 3000 }];
    await tick({
      ...borisAsks(false),
      [GameUpdateType.DisplayEvent]: [
        {
          type: GameUpdateType.DisplayEvent,
          message: "events_display.alliance_renewed",
          messageType: MessageType.ALLIANCE_ACCEPTED,
          playerID: ME,
          params: { name: "Boris" },
          focusPlayerID: BORIS,
        },
      ],
    });
    expect(feedRows()).toEqual(["Your alliance with Boris has been renewed"]);
  });

  it("adds no waiting line after Renew on a card the ally asked to renew", async () => {
    await tick(borisAsks());
    press("renew");
    await tick();

    expect(feedRows()).toEqual([]);
  });
});
