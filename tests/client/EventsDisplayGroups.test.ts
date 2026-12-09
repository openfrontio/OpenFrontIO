import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MessageType, PlayerType } from "@openfront/engine-api/game/GameTypes";
import {
  AllianceRequestReplyUpdate,
  DisplayMessageUpdate,
  EmojiUpdate,
  GameUpdateType,
  UnitIncomingUpdate,
} from "@openfront/engine-api/game/GameUpdates";
import { renderNumber } from "@openfront/engine-lib/Format";
import { EventBus } from "@openfront/shared/EventBus";
import en from "../../resources/lang/en.json";
// Side-effect import: the @customElement decorator registers <events-display>.
import "../../src/client/hud/layers/EventsDisplay";
import type { EventsDisplay } from "../../src/client/hud/layers/EventsDisplay";
import {
  GoToPlayerEvent,
  GoToUnitEvent,
} from "../../src/client/TransformHandler";
import { UserSettings } from "../../src/client/UserSettings";
import type { GameView } from "../../src/client/view";

// Grouped rows in the events feed: several events of one kind close
// together share one row that keeps count.

const ME = 1;
const ENEMY = 2;
const OTHER = 3;

// The English strings, flat, as the language selector holds them.
function flatten(
  value: Record<string, unknown>,
  prefix = "",
  out: Record<string, string> = {},
): Record<string, string> {
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === "string") out[prefix + key] = child;
    else flatten(child as Record<string, unknown>, `${prefix}${key}.`, out);
  }
  return out;
}
const ENGLISH = flatten(en as Record<string, unknown>);

function player(smallID: number, type = PlayerType.Human) {
  return {
    smallID: () => smallID,
    id: () => `p${smallID}`,
    type: () => type,
    displayName: () => `Player${smallID}`,
    isPlayer: () => true,
    isAlive: () => true,
    isTraitor: () => false,
    getTraitorRemainingTicks: () => 0,
    isRequestingAllianceWith: () => false,
  };
}

describe("events-display groups", () => {
  let display: EventsDisplay;
  let langSelector: HTMLElement;
  let ticks: number;
  let updates: Partial<Record<GameUpdateType, unknown[]>> | null;
  let replay: boolean;
  let viewer: number;
  let players: Map<number, ReturnType<typeof player>>;
  let goTo: number[];
  let goToUnit: number[];
  // The units the game knows, by ID: boats at sea while active.
  let units: Map<number, { active: boolean; owner: number; troops: number }>;

  // The rows in the feed, not those folding away after it.
  const rows = () => [
    ...display.querySelectorAll<HTMLElement>(
      "[data-event-row]:not([data-leaving])",
    ),
  ];
  const texts = () => rows().map((row) => row.textContent?.trim());
  const rowSaying = (text: string) =>
    rows().find((r) => r.textContent?.includes(text)) as HTMLElement;
  const strong = (row: HTMLElement) =>
    [...row.querySelectorAll("strong")].map((el) => el.textContent);
  const log = () => display.querySelector<HTMLElement>('[role="log"]')!;
  const said = () =>
    [...log().querySelectorAll("p")].map((line) => line.textContent);
  // The rows in the same block as `row`, in order.
  const inBlock = (row: HTMLElement) =>
    rows().filter((other) => other.dataset.tier === row.dataset.tier);
  const newerRoutine = () =>
    message(
      "events_display.unit_voluntarily_deleted",
      MessageType.UNIT_DESTROYED,
      {},
    );
  const newerImportant = () =>
    message("events_display.attack_request", MessageType.ATTACK_REQUEST, {
      name: "Player2",
      target: "Player3",
    });
  // Runs the game to `tick`, the HUD getting these updates on the way.
  async function arrive(
    tick: number,
    list: Partial<Record<GameUpdateType, unknown[]>> = {},
  ) {
    ticks = tick;
    updates = list;
    display.tick();
    await display.updateComplete;
  }
  const shown = (...list: DisplayMessageUpdate[]) => ({
    [GameUpdateType.DisplayEvent]: list,
  });

  function message(
    key: string,
    messageType: MessageType,
    params: Record<string, string>,
    extra: Partial<DisplayMessageUpdate> = {},
  ): DisplayMessageUpdate {
    return {
      type: GameUpdateType.DisplayEvent,
      message: key,
      messageType,
      playerID: viewer,
      params,
      ...extra,
    };
  }

  beforeEach(() => {
    document.body.innerHTML = "";
    langSelector = document.createElement("lang-selector");
    Object.assign(langSelector, { currentLang: "en", translations: ENGLISH });
    document.body.appendChild(langSelector);

    players = new Map([
      [ME, player(ME)],
      [ENEMY, player(ENEMY)],
      [OTHER, player(OTHER)],
    ]);
    ticks = 0;
    updates = null;
    replay = false;
    viewer = ME;
    goTo = [];
    goToUnit = [];
    units = new Map();
    const eventBus = new EventBus();
    eventBus.on(GoToPlayerEvent, (e) => goTo.push(e.player.smallID()));
    eventBus.on(GoToUnitEvent, (e) => goToUnit.push(e.unit.id()));

    display = document.createElement("events-display") as EventsDisplay;
    display.eventBus = eventBus;
    display.game = {
      inSpawnPhase: () => false,
      ticks: () => ticks,
      isCatchingUp: () => false,
      myPlayer: () => players.get(viewer),
      playerBySmallID: (id: number) => players.get(id),
      player: (id: string) => [...players.values()].find((p) => p.id() === id),
      unit: (id: number) => {
        const unit = units.get(id);
        return {
          id: () => id,
          isActive: () => unit?.active ?? false,
          owner: () => players.get(unit?.owner ?? ENEMY),
          troops: () => unit?.troops ?? 0,
        };
      },
      updatesSinceLastTick: () => {
        const since = updates;
        updates = null;
        return since;
      },
      config: () => ({
        isReplay: () => replay,
        traitorDuration: () => 300,
        allianceRequestDuration: () => 200,
      }),
    } as unknown as GameView;
    document.body.appendChild(display);
  });

  afterEach(() => {
    display.remove();
    langSelector.remove();
  });

  describe("conquests", () => {
    // The engine sends the gold the conqueror received, as a number, and
    // the same amount already rendered in the sentence.
    const conquered = (who: number, gold: bigint) =>
      message(
        "events_display.received_gold_from_conquest",
        MessageType.CONQUERED_PLAYER,
        { name: `Real${who}`, gold: renderNumber(gold) },
        { goldAmount: gold, focusPlayerID: who },
      );
    const conqueredNoGold = (who: number) =>
      message(
        "events_display.conquered_no_gold",
        MessageType.CONQUERED_PLAYER,
        { name: `Real${who}` },
        { focusPlayerID: who },
      );

    beforeEach(() => {
      for (const id of [4, 5]) players.set(id, player(id));
    });

    it("keeps one conquest's sentence, in this viewer's names", async () => {
      await arrive(1, shown(conquered(ENEMY, 380_000n)));

      expect(texts()).toEqual(["Conquered Player2, received 380K gold"]);
    });

    it("counts conquests on one row and adds up their gold", async () => {
      await arrive(1, shown(conquered(ENEMY, 380_000n)));
      await arrive(20, shown(conquered(OTHER, 120_000n)));
      await arrive(45, shown(conquered(4, 700_000n)));

      expect(texts()).toEqual(["Conquered 3 players, received 1.20M gold"]);
      expect(strong(rows()[0])).toEqual(["1.20M"]);
    });

    it("adds up only the gold of the conquests that brought any", async () => {
      await arrive(1, shown(conqueredNoGold(ENEMY)));
      await arrive(2, shown(conquered(OTHER, 50_000n)));

      expect(texts()).toEqual(["Conquered 2 players, received 50.0K gold"]);
    });

    it("says no gold came when none of them brought any", async () => {
      await arrive(1, shown(conqueredNoGold(ENEMY)));
      expect(texts()).toEqual([
        "Conquered Player2 (didn't play, no gold awarded)",
      ]);

      await arrive(2, shown(conqueredNoGold(OTHER)));
      expect(texts()).toEqual([
        "Conquered 2 players (they didn't play, no gold awarded)",
      ]);
    });

    it("goes to the last player conquered", async () => {
      await arrive(1, shown(conquered(ENEMY, 1_000n)));
      await arrive(2, shown(conquered(OTHER, 1_000n)));

      rows()[0].querySelector("button")!.click();
      expect(goTo).toEqual([OTHER]);
    });

    it("takes a conquest 79 ticks after the last one, and starts over at 80", async () => {
      await arrive(0, shown(conquered(ENEMY, 1_000n)));
      await arrive(79, shown(conquered(OTHER, 1_000n)));
      expect(texts()).toEqual(["Conquered 2 players, received 2.00K gold"]);

      // 80 ticks after the last join, the row is gone and a new one starts.
      await arrive(159, shown(conquered(4, 1_000n)));
      expect(texts()).toEqual(["Conquered Player4, received 1.00K gold"]);
    });

    it("adds up gold a replay gives as a number, and runs the rest of the tick", async () => {
      // A replay stores updates as JSON: the bigint comes back a number,
      // or null.
      const fromReplay = (who: number, gold: number | null) => ({
        ...conquered(who, 0n),
        goldAmount: gold as unknown as bigint,
      });
      replay = true;
      await arrive(1, {
        [GameUpdateType.DisplayEvent]: [
          fromReplay(ENEMY, 380_000),
          fromReplay(OTHER, 120_000),
          fromReplay(4, null),
          newerImportant(),
        ],
        // Handled after the engine messages.
        [GameUpdateType.Emoji]: [
          {
            type: GameUpdateType.Emoji,
            emoji: {
              message: "😂",
              senderID: ENEMY,
              recipientID: ME,
              createdAt: 0,
            },
          },
        ],
      });

      expect(texts()).toContain("Conquered 3 players, received 500K gold");
      expect(texts()).toContain("Player2 requests you attack Player3");
      expect(texts()).toContain("Player2: 😂");
    });

    it("keeps its place and its element as conquests join it", async () => {
      await arrive(1, shown(conquered(ENEMY, 1_000n)));
      const row = rowSaying("Conquered");
      // A newer row in each block, whichever block the conquest is in.
      await arrive(2, shown(newerRoutine(), newerImportant()));
      await arrive(3, shown(conquered(OTHER, 1_000n)));

      expect(rowSaying("Conquered")).toBe(row);
      expect(inBlock(row).indexOf(row)).toBe(0);
      expect(row.textContent).toContain("2 players");
    });
  });

  describe("SAM interceptions", () => {
    const intercepted = (unit: string) =>
      message("events_display.missile_intercepted", MessageType.SAM_HIT, {
        unit,
      });

    it("keeps one interception's sentence", async () => {
      await arrive(1, shown(intercepted("unit_type.atom_bomb")));

      expect(texts()).toEqual(["SAM intercepted Atom Bomb"]);
    });

    it("counts interceptions on one row per bomb type", async () => {
      await arrive(
        1,
        shown(
          intercepted("unit_type.atom_bomb"),
          intercepted("unit_type.hydrogen_bomb"),
        ),
      );
      await arrive(
        6,
        shown(
          intercepted("unit_type.atom_bomb"),
          intercepted("unit_type.mirv"),
          intercepted("unit_type.mirv"),
        ),
      );
      await arrive(12, shown(intercepted("unit_type.atom_bomb")));

      expect(texts().sort()).toEqual([
        "SAM intercepted 2 MIRV warheads",
        "SAM intercepted 3 atom bombs",
        "SAM intercepted Hydrogen Bomb",
      ]);
    });
  });

  describe("my ships lost", () => {
    const lost = (unit: "unit_type.warship" | "unit_type.boat") =>
      message("events_display.unit_destroyed", MessageType.UNIT_DESTROYED, {
        unit,
      });
    const captured = (by: number) =>
      message(
        "events_display.trade_ship_captured",
        MessageType.UNIT_DESTROYED,
        { name: `Real${by}` },
        { focusPlayerID: by },
      );
    const feedRows = () =>
      (display as unknown as { events: unknown[] }).events.length;

    it("keeps one ship's sentence", async () => {
      await arrive(1, shown(lost("unit_type.boat")));

      expect(texts()).toEqual(["Your Boat was destroyed"]);
    });

    it("counts warships, boats, and both", async () => {
      await arrive(
        1,
        shown(lost("unit_type.warship"), lost("unit_type.warship")),
      );
      expect(texts()).toEqual(["Lost 2 warships"]);

      await arrive(100, shown(lost("unit_type.boat"), lost("unit_type.boat")));
      expect(texts()).toEqual(["Lost 2 boats"]);

      await arrive(101, shown(lost("unit_type.warship")));
      expect(texts()).toEqual(["Lost 1 warship and 2 boats"]);
    });

    it("keeps trade ships taken from me on their own row", async () => {
      // Both come as UNIT_DESTROYED; only the message tells them apart.
      await arrive(1, shown(lost("unit_type.warship"), captured(ENEMY)));
      await arrive(2, shown(captured(ENEMY), lost("unit_type.boat")));

      expect(texts().sort()).toEqual([
        "Lost 1 warship and 1 boat",
        "Lost 2 trade ships to Player2",
      ]);
    });

    it("keeps the rows of each player the replay follows apart", async () => {
      replay = true;
      await arrive(1, shown(lost("unit_type.warship")));
      viewer = OTHER;
      await arrive(2, shown(lost("unit_type.warship")));

      expect(texts()).toEqual([
        "Your Warship was destroyed",
        "Your Warship was destroyed",
      ]);
    });

    it("goes when a replay seeks back before its last ship", async () => {
      replay = true;
      await arrive(10, shown(lost("unit_type.warship")));
      await arrive(50, shown(lost("unit_type.warship")));
      expect(texts()).toEqual(["Lost 2 warships"]);

      // Its first ship was lost by then, but the row as it stands was not.
      await arrive(30);
      expect(rows()).toHaveLength(0);
    });

    it("stays among the newest four routine rows, in its place, while ships join it", async () => {
      await arrive(1, shown(lost("unit_type.warship")));
      for (let tick = 2; tick <= 5; tick++)
        await arrive(tick, shown(newerRoutine()));
      await arrive(6, shown(lost("unit_type.boat")));

      expect(rows()).toHaveLength(4);
      expect(texts()[0]).toBe("Lost 1 warship and 1 boat");
    });

    it("keeps a row ships keep joining when the feed is full", async () => {
      await arrive(1, shown(lost("unit_type.warship")));
      await arrive(5, shown(...Array.from({ length: 29 }, newerRoutine)));
      await arrive(
        10,
        shown(newerRoutine(), newerRoutine(), lost("unit_type.boat")),
      );

      // 32 rows: the 30 with the newest news stay, the ship row among them
      // though it came first.
      expect(feedRows()).toBe(30);
      expect(texts()).toContain("Lost 1 warship and 1 boat");
    });
  });

  describe("bombs that landed", () => {
    const detonated = (sender: number, key = "atom_bomb_detonated") =>
      message(
        `events_display.${key}`,
        MessageType.NUKE_DETONATED,
        { name: `Real${sender}` },
        { focusPlayerID: sender },
      );

    it("keeps one bomb's sentence", async () => {
      await arrive(1, shown(detonated(ENEMY)));

      expect(texts()).toEqual(["Player2 - atom bomb detonated"]);
    });

    it("counts bombs on one row per sender and bomb type, in this viewer's names", async () => {
      await arrive(1, shown(detonated(ENEMY), detonated(OTHER)));
      await arrive(
        8,
        shown(
          detonated(ENEMY),
          detonated(ENEMY, "hydrogen_bomb_detonated"),
          detonated(ENEMY),
        ),
      );

      expect(texts()).toEqual([
        "Player2 - 3 atom bombs detonated",
        "Player3 - atom bomb detonated",
        "Player2 - hydrogen bomb detonated",
      ]);
      expect(strong(rowSaying("3 atom bombs"))).toEqual(["Player2"]);
    });

    it("keeps the threat mark on the counted row, on the same element", async () => {
      await arrive(1, shown(detonated(ENEMY)));
      const row = rows()[0];
      await arrive(2, shown(detonated(ENEMY)));

      expect(rows()).toEqual([row]);
      expect(row.dataset.tier).toBe("important");
      expect(row.hasAttribute("data-threat")).toBe(true);
      expect(row.querySelector("[data-threat-mark]")).not.toBeNull();
    });

    it("reads the row out once, not again as bombs join it", async () => {
      await arrive(1, shown(detonated(ENEMY)));
      await arrive(2, shown(detonated(ENEMY)));
      await arrive(3, shown(detonated(ENEMY)));

      expect(texts()).toEqual(["Player2 - 3 atom bombs detonated"]);
      expect(said()).toEqual(["Player2 - atom bomb detonated"]);
    });

    it("goes to the sender of the last bomb", async () => {
      await arrive(1, shown(detonated(ENEMY), detonated(ENEMY)));

      rows()[0].querySelector("button")!.click();
      expect(goTo).toEqual([ENEMY]);
    });
  });

  describe("naval invasions", () => {
    // A boat sets out for me: the game knows it, then warns me.
    function sent(id: number, owner: number, troops: number) {
      units.set(id, { active: true, owner, troops });
      const warning: UnitIncomingUpdate = {
        type: GameUpdateType.UnitIncoming,
        unitID: id,
        message: "events_display.naval_invasion_inbound",
        messageType: MessageType.NAVAL_INVASION_INBOUND,
        playerID: viewer,
      };
      return warning;
    }
    const incoming = (...list: UnitIncomingUpdate[]) => ({
      [GameUpdateType.UnitIncoming]: list,
    });
    const landed = (id: number) => (units.get(id)!.active = false);

    it("keeps one boat's sentence", async () => {
      await arrive(1, incoming(sent(10, ENEMY, 21_000)));

      expect(texts()).toEqual(["Naval invasion incoming from Player2 (2.10K)"]);
    });

    it("counts one sender's boats on one row and adds up their troops", async () => {
      await arrive(1, incoming(sent(10, ENEMY, 21_000)));
      await arrive(15, incoming(sent(11, OTHER, 31_000)));
      await arrive(25, incoming(sent(12, ENEMY, 24_000)));
      await arrive(85, incoming(sent(13, ENEMY, 30_000)));

      expect(texts()).toEqual([
        "Player2: 3 naval invasions, 7.50K",
        "Naval invasion incoming from Player3 (3.10K)",
      ]);
      const row = rowSaying("3 naval invasions");
      expect(row.dataset.tier).toBe("important");
      expect(strong(row)).toEqual(["Player2", "7.50K"]);
    });

    it("keeps its count as boats land, and goes when the last one lands", async () => {
      await arrive(
        1,
        incoming(sent(10, ENEMY, 10_000), sent(11, ENEMY, 10_000)),
      );
      landed(10);
      await arrive(2);
      expect(texts()).toEqual(["Player2: 2 naval invasions, 2.00K"]);

      landed(11);
      await arrive(3);
      expect(rows()).toHaveLength(0);

      // The next boat starts a row of its own.
      await arrive(4, incoming(sent(12, ENEMY, 10_000)));
      expect(texts()).toEqual(["Naval invasion incoming from Player2 (1.00K)"]);
    });

    it("goes a row's life after the last boat sent, even with boats at sea", async () => {
      await arrive(1, incoming(sent(10, ENEMY, 10_000)));
      await arrive(30, incoming(sent(11, ENEMY, 10_000)));
      await arrive(109);
      expect(rows()).toHaveLength(1);

      await arrive(110);
      expect(rows()).toHaveLength(0);
    });

    it("goes to the newest boat still at sea", async () => {
      await arrive(1, incoming(sent(10, ENEMY, 10_000)));
      await arrive(2, incoming(sent(11, ENEMY, 10_000)));
      rows()[0].querySelector("button")!.click();
      expect(goToUnit).toEqual([11]);

      landed(11);
      await arrive(3);
      rows()[0].querySelector("button")!.click();
      expect(goToUnit).toEqual([11, 10]);
    });

    it("adds up the troops a replay's boats give, and runs the rest of the tick", async () => {
      replay = true;
      // A replay keeps troops as plain numbers, not always whole, and a
      // boat it has no record of has none.
      const missing = sent(11, ENEMY, 0);
      units.get(11)!.troops = undefined as unknown as number;
      await arrive(1, {
        [GameUpdateType.UnitIncoming]: [
          sent(10, ENEMY, 21_000.5),
          missing,
          sent(12, ENEMY, 9_000),
        ],
        [GameUpdateType.Emoji]: [
          {
            type: GameUpdateType.Emoji,
            emoji: {
              message: "😂",
              senderID: OTHER,
              recipientID: ME,
              createdAt: 0,
            },
          },
        ],
      });

      expect(texts()).toContain("Player2: 3 naval invasions, 3.00K");
      expect(texts()).toContain("Player3: 😂");
    });

    it("reads the row out once, not again as boats join it", async () => {
      await arrive(1, incoming(sent(10, ENEMY, 10_000)));
      const line = log().querySelector("p");
      await arrive(2, incoming(sent(11, ENEMY, 10_000)));

      expect(said()).toEqual(["Naval invasion incoming from Player2 (1.00K)"]);
      expect(log().querySelector("p")).toBe(line);
    });
  });

  describe("received emojis", () => {
    const emoji = (senderID: number, message: string): EmojiUpdate => ({
      type: GameUpdateType.Emoji,
      emoji: { message, senderID, recipientID: viewer, createdAt: 0 },
    });
    const received = (...list: EmojiUpdate[]) => ({
      [GameUpdateType.Emoji]: list,
    });
    const emojiParts = (row: HTMLElement) =>
      [...row.querySelectorAll("[data-emoji]")].map((el) => el.textContent);
    function setEmojisEnabled(enabled: boolean) {
      localStorage.setItem("settings.emojis", String(enabled));
      (
        UserSettings as unknown as { cache: Map<string, string | null> }
      ).cache.clear();
    }

    afterEach(() => {
      localStorage.removeItem("settings.emojis");
      (
        UserSettings as unknown as { cache: Map<string, string | null> }
      ).cache.clear();
    });

    it("keeps one emoji's row", async () => {
      await arrive(1, received(emoji(ENEMY, "😂")));

      expect(texts()).toEqual(["Player2: 😂"]);
      expect(strong(rows()[0])).toEqual(["Player2"]);
      expect(emojiParts(rows()[0])).toEqual(["😂"]);
    });

    it("shows one sender's emojis on one row, in order, a run counted", async () => {
      await arrive(1, received(emoji(ENEMY, "👋")));
      await arrive(5, received(emoji(OTHER, "😈"), emoji(ENEMY, "😂")));
      await arrive(9, received(emoji(ENEMY, "😂"), emoji(ENEMY, "😂")));
      await arrive(12, received(emoji(ENEMY, "🤝")));

      expect(texts()).toEqual(["Player2: 👋 😂×3 🤝", "Player3: 😈"]);
      expect(emojiParts(rowSaying("Player2"))).toEqual(["👋", "😂", "🤝"]);
    });

    it("shows the last six runs", async () => {
      const sent = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "7️⃣"];
      for (const [i, message] of sent.entries()) {
        await arrive(i + 1, received(emoji(ENEMY, message)));
      }

      expect(texts()).toEqual(["Player2: 2️⃣ 3️⃣ 4️⃣ 5️⃣ 6️⃣ 7️⃣×2"]);
    });

    it("shows none with emojis disabled, and does not count them", async () => {
      await arrive(1, received(emoji(ENEMY, "😂")));
      setEmojisEnabled(false);
      await arrive(2, received(emoji(ENEMY, "😂"), emoji(OTHER, "😈")));
      setEmojisEnabled(true);
      await arrive(3, received(emoji(ENEMY, "👋")));

      expect(texts()).toEqual(["Player2: 😂 👋"]);
    });

    it("reads a player's row out once, not again as emojis join it", async () => {
      await arrive(1, received(emoji(ENEMY, "😂")));
      const line = log().querySelector("p");
      await arrive(2, received(emoji(ENEMY, "😂")));
      await arrive(3, received(emoji(ENEMY, "👋")));

      expect(rows()[0].dataset.tier).toBe("important");
      expect(texts()).toEqual(["Player2: 😂×2 👋"]);
      expect(said()).toEqual(["Player2: 😂"]);
      expect(log().querySelector("p")).toBe(line);

      // Another player's emoji is a new row, read out.
      await arrive(4, received(emoji(OTHER, "😈")));
      expect(said()).toEqual(["Player2: 😂", "Player3: 😈"]);
    });

    it("goes to the sender", async () => {
      await arrive(1, received(emoji(ENEMY, "😂"), emoji(ENEMY, "👋")));

      rows()[0].querySelector("button")!.click();
      expect(goTo).toEqual([ENEMY]);
    });
  });

  describe("tiers", () => {
    const tierOf = (text: string) => rowSaying(text).dataset.tier;
    const emoji = (senderID: number): EmojiUpdate => ({
      type: GameUpdateType.Emoji,
      emoji: { message: "😂", senderID, recipientID: viewer, createdAt: 0 },
    });

    it("puts conquests in the small feed, one or many", async () => {
      const conquered = (who: number) =>
        message(
          "events_display.received_gold_from_conquest",
          MessageType.CONQUERED_PLAYER,
          { name: `Real${who}`, gold: "1K" },
          { goldAmount: 1_000n, focusPlayerID: who },
        );
      await arrive(1, shown(conquered(ENEMY)));
      expect(tierOf("Conquered Player2")).toBe("routine");
      expect(rowSaying("Conquered").hasAttribute("data-quiet")).toBe(false);

      await arrive(2, shown(conquered(OTHER)));
      expect(tierOf("Conquered 2 players")).toBe("routine");
      expect(said()).toEqual([]);
    });

    it("puts a nation's and a bot's emojis in the small feed, a player's in the important one", async () => {
      players.set(4, player(4, PlayerType.Nation));
      players.set(5, player(5, PlayerType.Bot));
      await arrive(1, {
        [GameUpdateType.Emoji]: [emoji(ENEMY), emoji(4), emoji(5), emoji(4)],
      });

      expect(tierOf("Player2")).toBe("important");
      expect(tierOf("Player4")).toBe("routine");
      expect(tierOf("Player5")).toBe("routine");
      expect(rowSaying("Player4").textContent?.trim()).toBe("Player4: 😂×2");
      expect(said()).toEqual(["Player2: 😂"]);
    });

    it("puts a renewed alliance in the small feed, and keeps an accepted request important", async () => {
      await arrive(
        1,
        shown(
          message(
            "events_display.alliance_renewed",
            MessageType.ALLIANCE_ACCEPTED,
            { name: "Real2" },
            { focusPlayerID: ENEMY },
          ),
        ),
      );
      expect(tierOf("renewed")).toBe("routine");

      display.onAllianceRequestReplyEvent({
        type: GameUpdateType.AllianceRequestReply,
        request: { requestorID: ME, recipientID: OTHER, createdAt: 0 },
        accepted: true,
      } as AllianceRequestReplyUpdate);
      await arrive(2);
      expect(tierOf("accepted your alliance request")).toBe("important");
    });
  });
});
