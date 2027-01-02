/**
 * Coverage for the EventsDisplay update handlers: the tick() dispatch loop
 * over updateMap, and the alliance/target/unit handlers' myPlayer guards.
 */

vi.mock("lit", () => ({
  html: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    strings,
    values,
  }),
  LitElement: class extends EventTarget {
    requestUpdate() {}
  },
}));

vi.mock("lit/decorators.js", () => ({
  customElement: () => (clazz: unknown) => clazz,
  state: () => () => {},
  property: () => () => {},
  query: () => () => {},
}));

vi.mock("lit/directive.js", () => ({}));
vi.mock("lit/directives/unsafe-html.js", () => ({
  unsafeHTML: (s: string) => s,
}));

vi.mock("../../../../src/client/Utils", () => ({
  // Include params in the output so descriptions are assertable.
  translateText: vi.fn((key: string, params?: Record<string, unknown>) => {
    const translations: Record<string, string> = {
      "unit_type.atom_bomb": "Atom Bomb",
      "unit_type.boat": "Boat",
    };
    const text = translations[key] ?? key;
    return params ? `${text} ${JSON.stringify(params)}` : text;
  }),
  getMessageTypeClasses: vi.fn(() => ""),
  severityColors: {},
}));
vi.mock("@openfront/engine-lib/Format", () => ({
  renderNumber: vi.fn(),
  renderTroops: vi.fn((troops: number) => String(troops)),
}));

import { MessageType } from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EventsDisplay } from "../../../../src/client/hud/layers/EventsDisplay";
import { PlaySoundEffectEvent } from "../../../../src/client/sound/Sounds";

interface Ed {
  events: { description: string; type: MessageType; focusID?: number }[];
  game: unknown;
  eventBus: unknown;
}

describe("EventsDisplay handlers", () => {
  let ed: EventsDisplay;
  let emit: ReturnType<typeof vi.fn>;
  const myPlayer = {
    smallID: () => 1,
    displayName: () => "Me",
    isAlive: () => true,
    isFriendly: (p: { smallID: () => number }) => p.smallID() === 2,
    isRequestingAllianceWith: () => true,
  };
  const friend = {
    smallID: () => 2,
    displayName: () => "Friend",
    isAlive: () => true,
    isDisconnected: () => false,
    isTraitor: () => false,
  };
  const stranger = {
    smallID: () => 3,
    displayName: () => "Stranger",
    isAlive: () => true,
    isDisconnected: () => false,
    isTraitor: () => false,
  };
  const byID: Record<number, unknown> = { 1: myPlayer, 2: friend, 3: stranger };

  const events = () => (ed as unknown as Ed).events;
  let game: Record<string, unknown>;

  beforeEach(() => {
    ed = new EventsDisplay();
    emit = vi.fn();
    (ed as unknown as Ed).eventBus = { emit };
    game = {
      myPlayer: () => myPlayer,
      playerBySmallID: (id: number) => byID[id],
      unit: (id: number) => ({
        id,
        isActive: () => true,
        owner: () => stranger,
        troops: () => 5000,
      }),
      ticks: () => 0,
      inSpawnPhase: () => false,
      isCatchingUp: () => false,
      config: () => ({
        isReplay: () => false,
        traitorDefenseDebuff: () => 0.5,
        traitorDuration: () => 25, // ticks -> floor(2.5) = 2 seconds
      }),
      updatesSinceLastTick: () => null,
    };
    (ed as unknown as Ed).game = game;
  });

  describe("tick", () => {
    it("dispatches queued updates through updateMap", () => {
      game.updatesSinceLastTick = () => ({
        [GameUpdateType.DisplayEvent]: [
          {
            type: GameUpdateType.DisplayEvent,
            message: "hello world",
            messageType: MessageType.ATTACK_FAILED,
            playerID: 1,
          },
        ],
        [GameUpdateType.UnitIncoming]: [
          {
            type: GameUpdateType.UnitIncoming,
            unitID: 7,
            message: "incoming!",
            messageType: MessageType.NUKE_INBOUND,
            playerID: 1,
          },
        ],
      });

      ed.tick();

      expect(events().map((e) => e.description)).toEqual([
        "hello world",
        "incoming!",
      ]);
    });

    it("adds nothing when there are no updates", () => {
      ed.tick();
      expect(events()).toHaveLength(0);
    });

    it("shows the panel after spawn and hides it when the player dies", () => {
      ed.tick();
      expect((ed as unknown as { _isVisible: boolean })._isVisible).toBe(true);

      game.myPlayer = () => ({ ...myPlayer, isAlive: () => false });
      ed.tick();
      expect((ed as unknown as { _isVisible: boolean })._isVisible).toBe(false);
      // render() must short-circuit to an empty template while hidden.
      const rendered = (
        ed as unknown as { render: () => { values: unknown[] } }
      ).render();
      expect(rendered.values).toHaveLength(0);
    });
  });

  describe("onAllianceRequestReplyEvent", () => {
    const reply = (requestorID: number, accepted: boolean) => ({
      type: GameUpdateType.AllianceRequestReply,
      request: { requestorID, recipientID: 2, createdAt: 0 },
      accepted,
    });

    it("shows the reply to my own request", () => {
      ed.onAllianceRequestReplyEvent(reply(1, true) as never);
      expect(events()).toHaveLength(1);
      expect(events()[0].type).toBe(MessageType.ALLIANCE_ACCEPTED);
      expect(events()[0].focusID).toBe(2);
      expect(events()[0].description).toContain("Friend");
    });

    it("ignores replies to other players' requests", () => {
      ed.onAllianceRequestReplyEvent(reply(3, true) as never);
      expect(events()).toHaveLength(0);
    });
  });

  describe("my own pending alliance request", () => {
    let now: number;
    const request = {
      type: GameUpdateType.AllianceRequest,
      requestorID: 1,
      recipientID: 2,
      createdAt: 0,
    };

    beforeEach(() => {
      now = 0;
      game.ticks = () => now;
      game.config = () => ({
        isReplay: () => false,
        allianceRequestDuration: () => 50,
      });
    });

    it("lasts as long as the game's config gives a request", () => {
      game.updatesSinceLastTick = () => ({
        [GameUpdateType.AllianceRequest]: [request],
      });
      ed.tick();
      game.updatesSinceLastTick = () => null;
      expect(events()).toHaveLength(1);
      expect(events()[0].type).toBe(MessageType.ALLIANCE_REQUEST);
      expect(events()[0].focusID).toBe(2);

      now = 51;
      ed.tick();
      expect(events()).toHaveLength(1);

      now = 52;
      ed.tick();
      expect(events()).toHaveLength(0);
    });

    it("gives way to an answer that comes on the same tick", () => {
      game.updatesSinceLastTick = () => ({
        [GameUpdateType.AllianceRequestReply]: [
          {
            type: GameUpdateType.AllianceRequestReply,
            request,
            accepted: true,
          },
        ],
        [GameUpdateType.AllianceRequest]: [request],
      });
      ed.tick();

      expect(events().map((e) => e.type)).toEqual([
        MessageType.ALLIANCE_ACCEPTED,
      ]);
    });
  });

  describe("onBrokeAllianceEvent", () => {
    it("shows the betrayal malus and duration when I am the traitor", () => {
      ed.onBrokeAllianceEvent({
        type: GameUpdateType.BrokeAlliance,
        traitorID: 1,
        betrayedID: 2,
        allianceID: 0,
      } as never);

      expect(events()).toHaveLength(1);
      expect(events()[0].type).toBe(MessageType.ALLIANCE_BROKEN);
      // malus = (1 - 0.5) * 100; duration = floor(25 * 0.1) = 2 -> plural text
      expect(events()[0].description).toContain('"malusPercent":50');
      expect(events()[0].description).toContain(
        "events_display.duration_seconds_plural",
      );
      expect(events()[0].description).toContain(String.raw`\"seconds\":2`);
      expect(emit).toHaveBeenCalledWith(expect.any(PlaySoundEffectEvent));
    });

    it("shows nothing for a betrayal between other players", () => {
      ed.onBrokeAllianceEvent({
        type: GameUpdateType.BrokeAlliance,
        traitorID: 3,
        betrayedID: 2,
        allianceID: 0,
      } as never);
      expect(events()).toHaveLength(0);
    });
  });

  describe("onAllianceExpiredEvent", () => {
    it("shows the expiry when I am one of the parties", () => {
      ed.onAllianceExpiredEvent({
        type: GameUpdateType.AllianceExpired,
        player1ID: 1,
        player2ID: 2,
      } as never);

      expect(events()).toHaveLength(1);
      expect(events()[0].type).toBe(MessageType.ALLIANCE_EXPIRED);
      expect(events()[0].focusID).toBe(2);
      expect(events()[0].description).toContain("Friend");
    });

    it("ignores expiries between other players", () => {
      ed.onAllianceExpiredEvent({
        type: GameUpdateType.AllianceExpired,
        player1ID: 2,
        player2ID: 3,
      } as never);
      expect(events()).toHaveLength(0);
    });
  });

  describe("onTargetPlayerEvent", () => {
    it("shows an ally's attack request", () => {
      ed.onTargetPlayerEvent({
        type: GameUpdateType.TargetPlayer,
        playerID: 2,
        targetID: 3,
      } as never);

      expect(events()).toHaveLength(1);
      expect(events()[0].type).toBe(MessageType.ATTACK_REQUEST);
      expect(events()[0].focusID).toBe(3);
      expect(events()[0].description).toContain("Friend");
      expect(events()[0].description).toContain("Stranger");
    });

    it("ignores my own request in a team game", () => {
      // PlayerView counts a player as on their own team.
      const isFriendly = vi.spyOn(myPlayer, "isFriendly");
      isFriendly.mockReturnValue(true);
      ed.onTargetPlayerEvent({
        type: GameUpdateType.TargetPlayer,
        playerID: 1,
        targetID: 3,
      } as never);
      isFriendly.mockRestore();
      expect(events()).toHaveLength(0);
    });

    it("ignores requests from non-friendly players", () => {
      ed.onTargetPlayerEvent({
        type: GameUpdateType.TargetPlayer,
        playerID: 3,
        targetID: 2,
      } as never);
      expect(events()).toHaveLength(0);
    });
  });

  describe("onUnitIncomingEvent", () => {
    const incoming = (
      playerID: number,
      message = "nuke inbound",
      messageType = MessageType.NUKE_INBOUND,
    ) => ({
      type: GameUpdateType.UnitIncoming,
      unitID: 7,
      message,
      messageType,
      playerID,
    });

    it("shows incoming-unit warnings addressed to me", () => {
      ed.onUnitIncomingEvent(incoming(1) as never);
      expect(events()).toHaveLength(1);
      expect(events()[0].description).toBe("nuke inbound");
      expect(events()[0].type).toBe(MessageType.NUKE_INBOUND);
    });

    it("ignores warnings addressed to other players", () => {
      ed.onUnitIncomingEvent(incoming(2) as never);
      expect(events()).toHaveLength(0);
    });

    it("translates incoming-unit keys with the owner's display name and troops", () => {
      ed.onUnitIncomingEvent(
        incoming(1, "events_display.atom_bomb_inbound") as never,
      );
      ed.onUnitIncomingEvent(
        incoming(
          1,
          "events_display.hydrogen_bomb_inbound",
          MessageType.HYDROGEN_BOMB_INBOUND,
        ) as never,
      );
      ed.onUnitIncomingEvent(
        incoming(
          1,
          "events_display.mirv_inbound_alarm",
          MessageType.MIRV_INBOUND,
        ) as never,
      );
      ed.onUnitIncomingEvent(
        incoming(
          1,
          "events_display.naval_invasion_inbound",
          MessageType.NAVAL_INVASION_INBOUND,
        ) as never,
      );

      expect(events().map((event) => event.description)).toEqual([
        'events_display.atom_bomb_inbound {"name":"Stranger"}',
        'events_display.hydrogen_bomb_inbound {"name":"Stranger"}',
        'events_display.mirv_inbound_alarm {"name":"Stranger"}',
        'events_display.naval_invasion_inbound {"name":"Stranger","troops":"5000"}',
      ]);
    });
  });

  describe("grouped missile warnings", () => {
    let now: number;
    let units: Record<number, { active: boolean; owner: unknown }>;

    const unitView = (id: number) => ({
      id: () => id,
      isActive: () => units[id].active,
      owner: () => units[id].owner,
      troops: () => 5000,
    });

    const launch = (
      unitID: number,
      owner: unknown = stranger,
      message = "events_display.atom_bomb_inbound",
      messageType = MessageType.NUKE_INBOUND,
    ) => {
      units[unitID] = { active: true, owner };
      ed.onUnitIncomingEvent({
        type: GameUpdateType.UnitIncoming,
        unitID,
        message,
        messageType,
        playerID: 1,
      } as never);
    };

    const descriptions = () => events().map((event) => event.description);

    beforeEach(() => {
      now = 0;
      units = {};
      game.ticks = () => now;
      game.unit = (id: number) => (units[id] ? unitView(id) : undefined);
    });

    it("shows one line with a count for bombs from the same sender", () => {
      launch(10);
      launch(11);
      launch(12);

      expect(descriptions()).toEqual([
        'events_display.atom_bomb_inbound_count {"name":"Stranger","count":3}',
      ]);
    });

    it("keeps different senders on separate lines", () => {
      launch(10, stranger);
      launch(11, friend);

      expect(descriptions()).toEqual([
        'events_display.atom_bomb_inbound {"name":"Stranger"}',
        'events_display.atom_bomb_inbound {"name":"Friend"}',
      ]);
    });

    it("keeps different bomb types on separate lines", () => {
      launch(10);
      launch(
        11,
        stranger,
        "events_display.hydrogen_bomb_inbound",
        MessageType.HYDROGEN_BOMB_INBOUND,
      );
      launch(
        12,
        stranger,
        "events_display.mirv_inbound_alarm",
        MessageType.MIRV_INBOUND,
      );

      expect(events().map((event) => event.type)).toEqual([
        MessageType.NUKE_INBOUND,
        MessageType.HYDROGEN_BOMB_INBOUND,
        MessageType.MIRV_INBOUND,
      ]);
    });

    it("lowers the count as bombs land or get shot down", () => {
      launch(10);
      launch(11);
      launch(12);

      units[10].active = false;
      ed.tick();
      expect(descriptions()).toEqual([
        'events_display.atom_bomb_inbound_count {"name":"Stranger","count":2}',
      ]);

      units[11].active = false;
      ed.tick();
      expect(descriptions()).toEqual([
        'events_display.atom_bomb_inbound {"name":"Stranger"}',
      ]);
    });

    it("removes the line once every bomb is gone", () => {
      launch(10);
      launch(11);

      units[10].active = false;
      units[11].active = false;
      ed.tick();

      expect(events()).toHaveLength(0);
    });

    it("restarts the timer when another bomb joins the line", () => {
      launch(10);
      now = 60;
      launch(11);
      now = 100;
      ed.tick();

      expect(descriptions()).toEqual([
        'events_display.atom_bomb_inbound_count {"name":"Stranger","count":2}',
      ]);

      now = 140;
      ed.tick();
      expect(events()).toHaveLength(0);
    });

    it("counts the same bomb only once", () => {
      launch(10);
      launch(10);

      expect(descriptions()).toEqual([
        'events_display.atom_bomb_inbound {"name":"Stranger"}',
      ]);
    });

    it("still shows one line per naval invasion", () => {
      launch(
        10,
        stranger,
        "events_display.naval_invasion_inbound",
        MessageType.NAVAL_INVASION_INBOUND,
      );
      launch(
        11,
        stranger,
        "events_display.naval_invasion_inbound",
        MessageType.NAVAL_INVASION_INBOUND,
      );

      expect(events()).toHaveLength(2);
    });
  });

  describe("onDisplayMessageEvent", () => {
    it("translates unit names in event parameters", () => {
      ed.onDisplayMessageEvent({
        type: GameUpdateType.DisplayEvent,
        message: "events_display.unit_destroyed",
        messageType: MessageType.UNIT_DESTROYED,
        playerID: 1,
        params: { unit: "unit_type.boat" },
      });
      ed.onDisplayMessageEvent({
        type: GameUpdateType.DisplayEvent,
        message: "events_display.missile_intercepted",
        messageType: MessageType.SAM_HIT,
        playerID: 1,
        params: { unit: "unit_type.atom_bomb" },
      });

      expect(events().map((event) => event.description)).toEqual([
        'events_display.unit_destroyed {"unit":"Boat"}',
        'events_display.missile_intercepted {"unit":"Atom Bomb"}',
      ]);
    });
  });
});
