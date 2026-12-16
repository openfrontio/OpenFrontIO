/**
 * The HUD adapter, checked by rendering the game's own leaderboard against
 * a real recorded game. The point is that the component is untouched: if
 * it reaches for something the adapter doesn't have, this fails - which is
 * how a change to the HUD is meant to be caught.
 */

import {
  Cell,
  GameType,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { Config } from "@openfront/engine-lib/configuration/Config";
import { EventBus } from "@openfront/shared/EventBus";
import "../../../src/client/hud/layers/EventsDisplay";
import type { EventsDisplay } from "../../../src/client/hud/layers/EventsDisplay";
import "../../../src/client/hud/layers/PlayerInfoOverlay";
import type { PlayerInfoOverlay } from "../../../src/client/hud/layers/PlayerInfoOverlay";
import "../../../src/client/hud/layers/PlayerStats";
import type { PlayerStats } from "../../../src/client/hud/layers/PlayerStats";
import { visiblePlayerCard } from "../../../src/client/hud/layers/VisiblePlayerCard";
import { getPlayerIcons } from "../../../src/client/hud/PlayerIcons";
import type { UnitState } from "../../../src/client/render/types";
import type { ReplayReader } from "../../../src/client/replay/codec/decode/ReplayReader";
import type { ReplayFrame } from "../../../src/client/replay/codec/ReplayTypes";
import { ReplayGameView } from "../../../src/client/replay/ReplayGameAdapter";
import type { PlayerView } from "../../../src/client/view";
import { setup } from "../../util/Setup";
import { config as gameConfig } from "./util/ArchiveGame";
import { openReader, recordGame, type RecordedGame } from "./util/RecordGame";

const EMPTY = new Uint8Array(0);

/** A unit with the fields the HUD reads; the rest don't matter here. */
function unit(
  id: number,
  unitType: UnitType,
  ownerID: number,
  more: Partial<UnitState> = {},
): UnitState {
  return {
    id,
    unitType,
    ownerID,
    pos: 0,
    isActive: true,
    underConstruction: false,
    level: 1,
    troops: 0,
    health: null,
    targetTile: null,
    missileTimerQueue: [],
    ...more,
  } as UnitState;
}

/** A frame with its units swapped for the given ones. */
function withUnits(frame: ReplayFrame, units: UnitState[]): ReplayFrame {
  return { ...frame, units: new Map(units.map((u) => [u.id, u])) };
}

describe("ReplayGameAdapter", () => {
  let rec: RecordedGame;
  let reader: ReplayReader;
  let adapter: ReplayGameView;

  beforeAll(async () => {
    const game = await setup(
      "big_plains",
      { bots: 8, gameType: GameType.Singleplayer },
      [],
      undefined,
      undefined,
      false,
    );
    rec = await recordGame(game, {
      ticks: 120,
      keyframeInterval: 25,
      beforeTick: (g, t) => {
        if (t === 5) g.endSpawnPhase();
      },
    });
    reader = openReader(rec.replay);
    // The recorder stores a stub start info, so the config comes from the
    // same fixture the processor tests use.
    adapter = new ReplayGameView(
      reader.header.players,
      new Config(gameConfig(), true, false, true),
      reader.header.mapWidth,
      reader.header.mapHeight,
      reader.header.numLandTiles,
      new Uint8Array(reader.header.mapWidth * reader.header.mapHeight),
    );
  }, 60_000);

  test("reports what the frame says, player by player", () => {
    const frame = reader.seek(119);
    adapter.update(frame, new Uint8Array(0), 0, false);
    for (const view of adapter.playerViews()) {
      const state = frame.players.get(view.smallID());
      if (state === undefined) continue;
      expect(view.isAlive()).toBe(state.isAlive);
      expect(view.numTilesOwned()).toBe(state.tilesOwned);
      expect(view.troops()).toBe(state.troops);
      expect(Number(view.gold())).toBe(Math.round(state.gold));
      expect(view.goldEarned()).toBe(state.goldEarned);
      expect(view.betrayals()).toBe(state.betrayals);
      expect(
        view
          .allies()
          .map((a) => a.smallID())
          .sort(),
      ).toEqual([...state.allies].sort());
    }
    // A spectator's view: the replay belongs to nobody.
    expect(adapter.myPlayer()).toBeNull();
    expect(adapter.ticks()).toBe(frame.tick);
  });

  test("unit levels are totalled per type, finished units only", () => {
    const frame = reader.seek(119);
    const [a, b] = adapter.playerViews();
    adapter.update(
      withUnits(frame, [
        unit(1, UnitType.City, a.smallID(), { level: 3 }),
        unit(2, UnitType.City, a.smallID(), { level: 2 }),
        // Still being built: live leaves it out, so the replay does too.
        unit(3, UnitType.City, a.smallID(), {
          level: 4,
          underConstruction: true,
        }),
        unit(4, UnitType.Port, a.smallID(), { level: 1 }),
        unit(5, UnitType.City, b.smallID(), { level: 7 }),
        unit(6, UnitType.City, a.smallID(), { level: 9, isActive: false }),
      ]),
      EMPTY,
      0,
      false,
    );
    expect(a.totalUnitLevels(UnitType.City)).toBe(5);
    expect(a.totalUnitLevels(UnitType.Port)).toBe(1);
    expect(a.totalUnitLevels(UnitType.Warship)).toBe(0);
    expect(b.totalUnitLevels(UnitType.City)).toBe(7);
  });

  test("tile ownership and land come from the frame and the terrain", () => {
    const frame = reader.seek(60);
    const terrain = new Uint8Array(
      reader.header.mapWidth * reader.header.mapHeight,
    );
    terrain[5] = 1 << 7; // land
    adapter.update(frame, terrain, 0, false);
    expect(adapter.isLand(5)).toBe(true);
    expect(adapter.isLand(6)).toBe(false);

    const owned = [...frame.players.keys()].find((id) =>
      [...frame.tileState].some((t) => (t & 0xfff) === id),
    );
    if (owned !== undefined) {
      const ref = [...frame.tileState].findIndex((t) => (t & 0xfff) === owned);
      expect(adapter.owner(ref).isPlayer()).toBe(true);
      expect((adapter.owner(ref) as { smallID(): number }).smallID()).toBe(
        owned,
      );
    }
    const empty = [...frame.tileState].findIndex((t) => (t & 0xfff) === 0);
    expect(adapter.owner(empty).isPlayer()).toBe(false);
  });

  test("land and fallout follow the game, like GameMap's counts", () => {
    const frame = reader.seek(60);
    adapter.update(
      { ...frame, falloutTiles: 12 },
      EMPTY,
      -30, // water nukes sank 30 land tiles
      false,
    );
    expect(adapter.numLandTiles()).toBe(reader.header.numLandTiles - 30);
    expect(adapter.numTilesWithFallout()).toBe(12);
  });

  test("counts the ticks since the spawn phase ended, as GameView does", () => {
    const startTick = 5;
    adapter.startTick = () => startTick;
    try {
      adapter.update(reader.seek(2), EMPTY, 0, true);
      expect(adapter.ticksSinceStart()).toBe(0);

      const frame = reader.seek(119);
      adapter.update(frame, EMPTY, 0, false);
      expect(adapter.ticksSinceStart()).toBe(frame.tick - startTick);
      expect(adapter.ticksSinceStart()).toBeGreaterThan(0);
    } finally {
      adapter.startTick = () => null;
    }
  });

  test("a player's name location is where the frame placed it", () => {
    const frame = reader.seek(119);
    const [playerID, placed] = [...frame.names].find(([, n]) => n.size > 0)!;
    adapter.update(frame, EMPTY, 0, false);
    expect(adapter.player(playerID)!.nameLocation()).toEqual(placed);
  });

  test("the game's own leaderboard renders from it", async () => {
    adapter.update(reader.seek(119), new Uint8Array(0), 0, false);
    const table = document.createElement("player-stats") as PlayerStats;
    table.game = adapter.asGameView();
    table.visible = true;
    document.body.appendChild(table);
    try {
      await table.updateComplete;
      table.refresh();
      await table.updateComplete;

      const text = table.textContent ?? "";
      const alive = adapter
        .playerViews()
        .filter((p) => p.isAlive())
        .map((p) => p.name());
      expect(alive.length).toBeGreaterThan(1);
      // Every living player is on the board, by name.
      for (const name of alive) expect(text).toContain(name);
      expect(table.querySelectorAll(".stats-table-row").length).toBeGreaterThan(
        0,
      );
      // Each with the player's colour by the name.
      expect(table.querySelectorAll("[data-chip]").length).toBe(
        table.querySelectorAll(".stats-table-row").length,
      );
    } finally {
      table.remove();
    }
  }, 30_000);

  test("the game's own hover card renders from it", async () => {
    const frame = reader.seek(119);
    adapter.update(frame, new Uint8Array(0), 0, false);
    // A tile somebody owns, and the player who owns it.
    const ref = [...frame.tileState].findIndex((t) => (t & 0xfff) !== 0);
    expect(ref).toBeGreaterThanOrEqual(0);
    const owner = adapter.playerBySmallID(frame.tileState[ref] & 0xfff)!;

    const overlay = document.createElement(
      "player-info-overlay",
    ) as PlayerInfoOverlay;
    overlay.game = adapter.asGameView();
    overlay.eventBus = new EventBus();
    overlay.transform = {
      screenToWorldCoordinates: () => new Cell(adapter.x(ref), adapter.y(ref)),
    } as never;
    document.body.appendChild(overlay);
    try {
      overlay.init();
      overlay.maybeShow(10, 10);
      await overlay.updateComplete;
      // Give profile() (a promise, as in the live client) a turn.
      await Promise.resolve();
      overlay.tick();
      await overlay.updateComplete;
      expect(overlay.textContent ?? "").toContain(owner.displayName());
    } finally {
      overlay.remove();
    }
  }, 30_000);

  test("targets, embargoes and units read like PlayerView's", () => {
    const frame = reader.seek(119);
    const [a, b, c, d] = adapter.playerViews();
    const players = new Map(frame.players);
    const at = (p: typeof a) => players.get(p.smallID())!;
    // a is allied with b; a targets c, b targets d; b embargoes a.
    players.set(a.smallID(), {
      ...at(a),
      allies: [b.smallID()],
      targets: [c.smallID()],
      embargoes: [],
    });
    players.set(b.smallID(), {
      ...at(b),
      allies: [a.smallID()],
      targets: [d.smallID()],
      embargoes: [a.smallID()],
    });
    adapter.update(
      withUnits({ ...frame, players }, [
        unit(1, UnitType.Warship, b.smallID(), { health: 800, targetTile: 7 }),
      ]),
      EMPTY,
      0,
      false,
    );

    expect(a.transitiveTargets().map((p) => p.smallID())).toEqual([
      c.smallID(),
      d.smallID(),
    ]);
    // Either side's embargo counts, as in PlayerView.hasEmbargo.
    expect(a.hasEmbargo(b)).toBe(true);
    expect(b.hasEmbargo(a)).toBe(true);
    expect(a.hasEmbargo(c)).toBe(false);
    expect(a.isLobbyCreator()).toBe(a.info.isLobbyCreator);

    const ship = adapter.unit(1)!;
    expect(ship.owner()).toBe(b);
    expect(ship.hasHealth()).toBe(true);
    expect(ship.health()).toBe(800);
    expect(ship.targetTile()).toBe(7);
    const city = unit(2, UnitType.City, a.smallID());
    adapter.update(withUnits(frame, [city]), EMPTY, 0, false);
    expect(adapter.unit(2)!.hasHealth()).toBe(false);
    expect(adapter.unit(2)!.targetTile()).toBeUndefined();
  });

  test("the hover card renders while a player is followed", async () => {
    const frame = reader.seek(119);
    adapter.update(frame, EMPTY, 0, false);
    // Two living players who own land: one followed, one hovered.
    const owners = adapter
      .playerViews()
      .filter((p) => p.isAlive() && p.numTilesOwned() > 0);
    expect(owners.length).toBeGreaterThan(1);
    const [followed, hovered] = owners;
    const ownedBy = (p: typeof followed) =>
      [...frame.tileState].findIndex((t) => (t & 0xfff) === p.smallID());
    const hoverTile = ownedBy(hovered);
    const players = new Map(frame.players);
    players.set(followed.smallID(), {
      ...players.get(followed.smallID())!,
      targets: [hovered.smallID()],
      embargoes: [hovered.smallID()],
    });
    // The hovered player has a nuke in flight at the followed player.
    adapter.update(
      withUnits({ ...frame, players }, [
        unit(1, UnitType.AtomBomb, hovered.smallID(), {
          pos: hoverTile,
          targetTile: ownedBy(followed),
        }),
      ]),
      EMPTY,
      0,
      false,
    );
    adapter.focus = followed;

    const overlay = document.createElement(
      "player-info-overlay",
    ) as PlayerInfoOverlay;
    overlay.game = adapter.asGameView();
    overlay.eventBus = new EventBus();
    let at = hoverTile;
    overlay.transform = {
      screenToWorldCoordinates: () => new Cell(adapter.x(at), adapter.y(at)),
    } as never;
    document.body.appendChild(overlay);
    try {
      overlay.init();
      overlay.maybeShow(10, 10);
      await overlay.updateComplete;
      await Promise.resolve();
      overlay.tick();
      await overlay.updateComplete;
      expect(overlay.textContent ?? "").toContain(hovered.displayName());

      // Water next to a warship shows the ship's card.
      // (Not tile 0: maybeShow skips a falsy ref.)
      const water = [...frame.tileState].findIndex(
        (t, ref) => ref > 0 && (t & 0xfff) === 0,
      );
      at = water;
      adapter.update(
        withUnits(frame, [
          unit(2, UnitType.Warship, hovered.smallID(), {
            pos: water,
            health: 800,
          }),
        ]),
        new Uint8Array(reader.header.mapWidth * reader.header.mapHeight),
        0,
        false,
      );
      overlay.maybeShow(10, 10);
      overlay.tick();
      await overlay.updateComplete;
      const text = overlay.textContent ?? "";
      expect(text).toContain(hovered.displayName());
      expect(text).toContain("800");
    } finally {
      overlay.remove();
      adapter.focus = null;
    }
  }, 30_000);

  test("a nuke at unowned land gets the plain icon while a player is followed", () => {
    const frame = reader.seek(119);
    adapter.update(frame, EMPTY, 0, false);
    const owners = adapter
      .playerViews()
      .filter((p) => p.isAlive() && p.numTilesOwned() > 0);
    const [followed, hovered] = owners;
    const unowned = [...frame.tileState].findIndex(
      (t, ref) => ref > 0 && (t & 0xfff) === 0,
    );
    const ownedByFollowed = [...frame.tileState].findIndex(
      (t) => (t & 0xfff) === followed.smallID(),
    );
    const nukeIcon = (targetTile: number) => {
      adapter.update(
        withUnits(frame, [
          unit(1, UnitType.AtomBomb, hovered.smallID(), { targetTile }),
        ]),
        EMPTY,
        0,
        false,
      );
      return getPlayerIcons({
        game: adapter.asGameView(),
        player: hovered as never,
        firstPlace: null,
      }).find((i) => i.id === "nuke");
    };
    adapter.focus = followed;
    try {
      expect(adapter.owner(unowned).isPlayer()).toBe(false);
      expect(nukeIcon(unowned)?.src).toContain("NukeIconWhite");
      expect(nukeIcon(ownedByFollowed)?.src).toContain("NukeIconRed");
    } finally {
      adapter.focus = null;
    }
  });

  test("players follow the latest frame, read when the HUD asks", () => {
    const early = reader.seek(0);
    const late = reader.seek(119);
    adapter.update(early, EMPTY, 0, true);
    expect(adapter.inSpawnPhase()).toBe(true);
    // Frames in between are never read; the HUD sees the last one.
    adapter.update(reader.seek(60), EMPTY, 0, false);
    adapter.update(late, EMPTY, 0, false);
    expect(adapter.inSpawnPhase()).toBe(false);
    for (const view of adapter.playerViews()) {
      const state = late.players.get(view.smallID());
      expect(view.troops()).toBe(state?.troops ?? 0);
    }
  });

  test("the HUD's flags and crowns follow a restyle", () => {
    const view = adapter.playerViews()[0];
    const before = view.info;
    try {
      adapter.restyle([{ ...before, flag: "/f.svg", crown: "/c.svg" }]);
      expect(view.cosmetics).toEqual({
        flag: "/f.svg",
        crown: { url: "/c.svg" },
      });
      adapter.restyle([{ ...before, flag: undefined, crown: undefined }]);
      expect(view.cosmetics).toEqual({});
    } finally {
      adapter.restyle([before]);
    }
  });

  test("events are kept until the HUD asks, and dropped on a seek", () => {
    // The HUD ticks about once a second; frames arrive ten times faster.
    const withEvents = (tick: number, misc: Record<string, unknown[]>) =>
      ({ ...reader.seek(tick), miscUpdates: misc }) as never;
    adapter.update(
      withEvents(10, { DonateEvent: [{ a: 1 }] }),
      EMPTY,
      0,
      false,
    );
    adapter.update(
      withEvents(11, { DonateEvent: [{ a: 2 }] }),
      EMPTY,
      0,
      false,
    );
    const drained = adapter.updatesSinceLastTick();
    expect(drained[GameUpdateType.DonateEvent]).toEqual([{ a: 1 }, { a: 2 }]);
    // Drained: the same events are not shown twice.
    expect(adapter.updatesSinceLastTick()[GameUpdateType.DonateEvent]).toEqual(
      [],
    );

    adapter.update(
      withEvents(12, { DonateEvent: [{ a: 3 }] }),
      EMPTY,
      0,
      false,
    );
    adapter.update(
      withEvents(99, { Emoji: [{ e: 1 }] }),
      EMPTY,
      0,
      false,
      true,
    );
    const afterSeek = adapter.updatesSinceLastTick();
    expect(afterSeek[GameUpdateType.DonateEvent]).toEqual([]);
    expect(afterSeek[GameUpdateType.Emoji]).toEqual([{ e: 1 }]);
  });

  test("events the HUD didn't read are dropped when its tick ends", async () => {
    const frame = reader.seek(119);
    adapter.update(frame, EMPTY, 0, false, true);
    const alive = adapter.playerViews().find((p) => p.isAlive())!;
    const dead = adapter.playerViews().find((p) => !p.isAlive())!;
    const message = (n: number, playerID: number) =>
      ({
        ...frame,
        miscUpdates: {
          DisplayEvent: [
            {
              messageType: 0,
              message: `message ${n}`,
              playerID,
              gold: undefined,
              params: {},
            },
          ],
        },
      }) as never;

    const feed = document.createElement("events-display") as EventsDisplay;
    feed.game = adapter.asGameView();
    feed.eventBus = new EventBus();
    document.body.appendChild(feed);
    try {
      feed.init();
      // Following a dead player, the feed reads nothing for a while.
      adapter.focus = dead;
      for (let n = 0; n < 3; n++) {
        adapter.update(message(n, alive.smallID()), EMPTY, 0, false);
        feed.tick();
        adapter.endHudTick();
      }
      // Then a living one: only what's new shows, not the backlog.
      adapter.focus = alive;
      adapter.update(message(3, alive.smallID()), EMPTY, 0, false);
      feed.tick();
      await feed.updateComplete;
      const text = feed.textContent ?? "";
      expect(text).toContain("message 3");
      expect(text).not.toContain("message 0");
      expect(text).not.toContain("message 2");
    } finally {
      feed.remove();
    }
  }, 30_000);

  test("a backward seek clears later events from the feed", async () => {
    const late = reader.seek(119);
    adapter.update(late, EMPTY, 0, false, true);
    const alive = adapter.playerViews().find((p) => p.isAlive())!;
    adapter.focus = alive;
    const feed = document.createElement("events-display") as EventsDisplay;
    feed.game = adapter.asGameView();
    feed.eventBus = new EventBus();
    document.body.appendChild(feed);
    try {
      feed.init();
      adapter.update(
        {
          ...late,
          miscUpdates: {
            DisplayEvent: [
              {
                messageType: 0,
                message: "from later on",
                playerID: alive.smallID(),
                gold: undefined,
                params: {},
              },
            ],
          },
        } as never,
        EMPTY,
        0,
        false,
      );
      feed.tick();
      await feed.updateComplete;
      expect(feed.textContent ?? "").toContain("from later on");

      // Back to a point before that message was sent.
      adapter.update(reader.seek(100), EMPTY, 0, false, true);
      feed.tick();
      await feed.updateComplete;
      expect(feed.textContent ?? "").not.toContain("from later on");
    } finally {
      feed.remove();
    }
  }, 30_000);

  test("the game's own event feed renders for the followed player", async () => {
    const frame = reader.seek(119);
    const alive = adapter.playerViews().find((p) => {
      adapter.update(frame, EMPTY, 0, false);
      return p.isAlive();
    })!;
    adapter.focus = alive;

    const feed = document.createElement("events-display") as EventsDisplay;
    feed.game = adapter.asGameView();
    feed.eventBus = new EventBus();
    document.body.appendChild(feed);
    try {
      feed.init();
      // A message the game would send this player.
      adapter.update(
        {
          ...frame,
          miscUpdates: {
            DisplayEvent: [
              {
                messageType: 0,
                message: "replay feed works",
                playerID: alive.smallID(),
                gold: undefined,
                params: {},
              },
            ],
          },
        } as never,
        EMPTY,
        0,
        false,
      );
      feed.tick();
      await feed.updateComplete;
      expect(feed.textContent ?? "").toContain("replay feed works");
    } finally {
      feed.remove();
    }
  }, 30_000);

  test("exposes playerCardOf and myClientID for visiblePlayerCard", () => {
    const frame = reader.seek(119);
    const prevFocus = adapter.focus;
    try {
      adapter.focus = null;
      adapter.update(frame, EMPTY, 0, false);
      expect(adapter.playerCardOf("client-1")).toEqual({
        card: undefined,
      });
      expect(adapter.myClientID()).toBeNull();

      adapter.focus = {
        clientID: () => "client-1",
      } as unknown as typeof adapter.focus;
      expect(adapter.myClientID()).toBe("client-1");

      const human = {
        type: () => PlayerType.Human,
        clientID: () => "client-1",
      } as unknown as PlayerView;
      expect(
        visiblePlayerCard(adapter.asGameView(), human, false),
      ).toBeUndefined();
      expect(
        visiblePlayerCard(adapter.asGameView(), human, true),
      ).toBeUndefined();
    } finally {
      adapter.focus = prevFocus;
    }
  });
});
