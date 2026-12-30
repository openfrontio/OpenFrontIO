import { GameMode, GameType } from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { PlayerCard } from "@openfront/shared/PlayerCardSchemas";
import {
  GameInfo,
  ServerMessage,
  WireGameStartInfo,
} from "@openfront/shared/WireSchemas";
import {
  decodeServerMessage,
  encodeServerMessage,
} from "@openfront/shared/ZbinWire";
import { describe, expect, it } from "vitest";
import { NameVisibility } from "../../src/server/NameVisibility";
import {
  FailOpenPrivilegeChecker,
  PrivilegeCheckerImpl,
} from "../../src/server/Privilege";
import { makeClient, makeGame } from "../util/GameServerHarness";

const item = { product: null, rarity: "epic" };
const cosmetics = {
  patterns: {},
  flags: {},
  playerCards: { standard: { ...item, name: "standard" } },
  cardTrackers: {
    wins: { ...item, name: "wins", stat: "wins" },
    best_elo: { ...item, name: "best_elo", stat: "best_elo" },
  },
  cardBackgrounds: {
    bg_pacific: { ...item, name: "bg_pacific", url: "/bg.webp" },
  },
  cardTitles: { warmonger: { ...item, name: "warmonger", text: "Warmonger" } },
  taunts: {
    salute: { ...item, name: "salute", tauntKind: "icon", preset: "salute" },
  },
} as unknown as Cosmetics;

const checker = new PrivilegeCheckerImpl(cosmetics, () => new Uint8Array());

const refs = {
  background: "bg_pacific",
  title: "warmonger",
  taunt: "salute",
  trackers: [
    { stat: "wins" as const, value: 1204 },
    { stat: "best_elo" as const, value: 1840 },
  ],
};

const ALL = [
  "playerCard:standard",
  "cardBackground:bg_pacific",
  "cardTitle:warmonger",
  "taunt:salute",
  "cardTracker:wins",
  "cardTracker:best_elo",
];

describe("resolveCard", () => {
  it("keeps a fully owned loadout and adds the publicId", () => {
    expect(checker.resolveCard(ALL, refs, "pub1")).toEqual({
      ...refs,
      publicId: "pub1",
    });
  });

  it("no card and no background gives undefined even with a loadout", () => {
    const flares = ALL.filter(
      (f) => !f.startsWith("playerCard:") && !f.startsWith("cardBackground:"),
    );
    expect(checker.resolveCard(flares, refs, "pub1")).toBeUndefined();
  });

  it("a background alone is the card: the loadout is kept", () => {
    const flares = ALL.filter((f) => !f.startsWith("playerCard:"));
    expect(checker.resolveCard(flares, refs, "pub1")).toEqual({
      ...refs,
      publicId: "pub1",
    });
  });

  it("an owner with no background equipped has no card, whatever else is saved", () => {
    expect(
      checker.resolveCard(ALL, { ...refs, background: undefined }, "pub1"),
    ).toBeUndefined();
    expect(checker.resolveCard(ALL, null, "pub1")).toBeUndefined();
    // One saved that they no longer own is no card either.
    expect(
      checker.resolveCard(
        ["cardBackground:bg_pacific"],
        { background: "bg_alps", trackers: [] },
        "pub1",
      ),
    ).toBeUndefined();
  });

  it("drops an unowned paid tracker, keeps the rest", () => {
    const flares = ALL.filter((f) => f !== "cardTracker:best_elo");
    expect(checker.resolveCard(flares, refs, "pub1")?.trackers).toEqual([
      { stat: "wins", value: 1204 },
    ]);
  });

  it("keeps owned background, drops unowned title", () => {
    const flares = ALL.filter((f) => f !== "cardTitle:warmonger");
    const card = checker.resolveCard(flares, refs, "pub1");
    expect(card?.background).toBe("bg_pacific");
    expect(card?.title).toBeUndefined();
  });

  it("a background that has left the catalogue is no card", () => {
    expect(
      checker.resolveCard(
        ["cardBackground:bg_gone", ...ALL],
        { ...refs, background: "bg_gone" },
        "pub1",
      ),
    ).toBeUndefined();
  });

  it("no refs and no card gives undefined", () => {
    expect(checker.resolveCard([], undefined, undefined)).toBeUndefined();
  });

  it("drops an owned tracker that is no longer in the catalogue", () => {
    const noTrackers = new PrivilegeCheckerImpl(
      { ...cosmetics, cardTrackers: {} } as unknown as Cosmetics,
      () => new Uint8Array(),
    );
    // Wins is free, so it needs no catalogue entry.
    expect(noTrackers.resolveCard(ALL, refs, "pub1")?.trackers).toEqual([
      { stat: "wins", value: 1204 },
    ]);
    const winsGone = new PrivilegeCheckerImpl(
      {
        ...cosmetics,
        cardTrackers: { best_elo: cosmetics.cardTrackers!.best_elo },
      } as unknown as Cosmetics,
      () => new Uint8Array(),
    );
    expect(winsGone.resolveCard(ALL, refs, "pub1")?.trackers).toEqual(
      refs.trackers,
    );
    const eloGone = new PrivilegeCheckerImpl(
      {
        ...cosmetics,
        cardTrackers: { wins: cosmetics.cardTrackers!.wins },
      } as unknown as Cosmetics,
      () => new Uint8Array(),
    );
    expect(eloGone.resolveCard(ALL, refs, "pub1")?.trackers).toEqual([
      { stat: "wins", value: 1204 },
    ]);
  });

  it("free trackers need no flare and no catalogue entry; paid ones still do", () => {
    const free = {
      background: "bg_pacific",
      trackers: [
        { stat: "win_rate" as const },
        { stat: "games_played" as const, value: 40 },
        { stat: "best_elo" as const, value: 1840 },
      ],
    };
    expect(
      checker.resolveCard(["cardBackground:bg_pacific"], free, "pub1")
        ?.trackers,
    ).toEqual([{ stat: "win_rate" }, { stat: "games_played", value: 40 }]);
    expect(
      checker.resolveCard(
        ["cardBackground:bg_pacific", "cardTracker:best_elo"],
        free,
        "pub1",
      )?.trackers,
    ).toEqual(free.trackers);
  });

  it("drops a tracker whose catalogue entry isn't named by its stat", () => {
    const renamed = new PrivilegeCheckerImpl(
      {
        ...cosmetics,
        cardTrackers: {
          wins: cosmetics.cardTrackers!.wins,
          best_elo: { ...item, name: "best_elo", stat: "wins" },
        },
      } as unknown as Cosmetics,
      () => new Uint8Array(),
    );
    expect(renamed.resolveCard(ALL, refs, "pub1")?.trackers).toEqual([
      { stat: "wins", value: 1204 },
    ]);
  });

  it("fail-open checker still requires the card flare", () => {
    const open = new FailOpenPrivilegeChecker();
    expect(open.resolveCard([], refs, "pub1")).toBeUndefined();
    expect(open.resolveCard(ALL, refs, "pub1")).toEqual({
      trackers: [],
      publicId: "pub1",
    });
    // None equipped is none, with or without the catalogue.
    expect(
      open.resolveCard(ALL, { ...refs, background: undefined }, "pub1"),
    ).toBeUndefined();
  });
});

describe("startInfoFor: the card follows name visibility", () => {
  const card: PlayerCard = { trackers: [], title: "warmonger", publicId: "p" };
  const clients = [
    makeClient({ clientID: "alice", publicId: "alice-pub" }),
    makeClient({ clientID: "bob", publicId: "bob-pub" }),
  ];
  const info = {
    gameID: "g1000000",
    lobbyCreatedAt: 0,
    config: {},
    players: [
      { clientID: "alice", username: "Alice", clanTag: null, card },
      { clientID: "bob", username: "Bob", clanTag: null, card },
    ],
  } as unknown as WireGameStartInfo;
  const names = (anonymizeNames: boolean, nameReveals?: string[]) =>
    new NameVisibility({
      gameID: "g1000000",
      config: () => ({ gameMode: GameMode.FFA, anonymizeNames, nameReveals }),
      clients: () => new Map(clients.map((c) => [c.clientID, c])),
      teamIndex: () => undefined,
    });
  const cardOf = (s: WireGameStartInfo, id: string) =>
    s.players.find((p) => p.clientID === id)!.card;

  it("anonymised viewer gets no card", () => {
    const view = names(true).startInfoFor("alice", false, info, info);
    expect(cardOf(view, "bob")).toBeUndefined();
    expect(cardOf(view, "alice")).toEqual(card);
  });

  it("names on: every card is sent", () => {
    const view = names(false).startInfoFor("alice", false, info, info);
    expect(cardOf(view, "bob")).toEqual(card);
  });

  it("nameReveals viewer keeps card", () => {
    const view = names(true, ["alice"]).startInfoFor(
      "alice",
      false,
      info,
      info,
    );
    expect(cardOf(view, "bob")).toEqual(card);
  });
});

// The lobby roster carries the equipped card background's cosmetic name
// (ClientInfo.cardBackground), read from the card resolved at join — the same
// /users/@me lookup as levelBadge (Worker.ts -> resolveCard -> Client.card ->
// NameVisibility.lobbyClients). Never from the join message.
describe("lobby roster: the card background", () => {
  const byId = (info: GameInfo, id: string) =>
    info.clients!.find((c) => c.clientID === id)!;

  function lobby(config: Partial<GameConfig> = {}, impl = checker) {
    const game = makeGame({
      config: { gameType: GameType.Private, ...config },
    });
    const join = (id: string, flares: string[], r = refs) =>
      game.joinClient(
        makeClient({
          clientID: id,
          username: `N_${id}`,
          publicId: `${id}-pub`,
          card: impl.resolveCard(flares, r, `${id}-pub`),
        }),
      );
    join("owner001", ALL);
    // Owns the background but not the card flare: the background is the card.
    join(
      "bgonly01",
      ALL.filter((f) => !f.startsWith("playerCard:")),
    );
    // Owns neither the card nor a background.
    join(
      "nocard01",
      ALL.filter(
        (f) => !f.startsWith("playerCard:") && !f.startsWith("cardBackground:"),
      ),
    );
    // Owns the card but not the background.
    join(
      "nobg0001",
      ALL.filter((f) => f !== "cardBackground:bg_pacific"),
    );
    // Owns the card, nothing equipped.
    join("bare0001", ["playerCard:standard"], {
      ...refs,
      background: undefined,
    } as never);
    // A guest: no /users/@me lookup, so no card.
    game.joinClient(
      makeClient({ clientID: "guest001", username: "Guest", publicId: "g" }),
    );
    return game;
  }

  it("stamps only a card owner who owns the background", () => {
    const info = lobby().gameInfo("guest001");
    expect(byId(info, "owner001").cardBackground).toBe("bg_pacific");
    expect(byId(info, "bgonly01").cardBackground).toBe("bg_pacific");
    for (const id of ["nocard01", "nobg0001", "bare0001", "guest001"]) {
      expect(byId(info, id).cardBackground).toBeUndefined();
    }
  });

  it("catalogue unavailable at join (fail-open checker): no background", () => {
    const info = lobby({}, new FailOpenPrivilegeChecker() as never).gameInfo(
      "guest001",
    );
    expect(byId(info, "owner001").cardBackground).toBeUndefined();
  });

  it("never comes from the join message's cosmetics", () => {
    const game = makeGame({ config: { gameType: GameType.Private } });
    game.joinClient(
      makeClient({
        clientID: "liar0001",
        username: "Liar",
        publicId: "liar-pub",
        cosmetics: { cardBackground: "bg_pacific" } as never,
      }),
    );
    const info = game.gameInfo("liar0001");
    expect(byId(info, "liar0001").cardBackground).toBeUndefined();
  });

  it("anonymised entries never carry it; the player still sees their own", () => {
    const game = lobby({ anonymizeNames: true });
    const forGuest = game.gameInfo("guest001");
    expect(byId(forGuest, "owner001").username).not.toBe("N_owner001");
    expect(byId(forGuest, "owner001").cardBackground).toBeUndefined();
    const forOwner = game.gameInfo("owner001");
    expect(byId(forOwner, "owner001").cardBackground).toBe("bg_pacific");
    // The public HTTP view (no viewer) anonymises everyone.
    for (const c of game.gameInfo().clients!) {
      expect(c.cardBackground).toBeUndefined();
    }
  });

  it("a viewer granted real names sees it", () => {
    const info = lobby({
      anonymizeNames: true,
      nameReveals: ["guest001"],
    }).gameInfo("guest001");
    expect(byId(info, "owner001").cardBackground).toBe("bg_pacific");
  });

  it("survives the lobby_info encoding end to end", () => {
    const game = lobby();
    const msg: ServerMessage = {
      type: "lobby_info",
      lobby: game.gameInfo("guest001"),
      myClientID: "guest001",
    };
    const back = decodeServerMessage(
      encodeServerMessage(msg, undefined),
      undefined,
    );
    if (back.type !== "lobby_info") throw new Error("wrong type");
    expect(byId(back.lobby, "owner001").cardBackground).toBe("bg_pacific");
    expect(byId(back.lobby, "nobg0001")).not.toHaveProperty("cardBackground");
  });
});

describe("archiveGame: player card background and title", () => {
  it("records only background and title on archived PlayerRecord", () => {
    const archive = vi.fn().mockResolvedValue(undefined);
    const game = makeGame();
    (game as any).deps = { ...(game as any).deps, archive };
    (game as any).clients = {
      get: (id: string) => (id === "hidden" ? { hideCard: true } : undefined),
    };
    (game as any).gameStartInfo = {
      gameID: "g1",
      lobbyCreatedAt: 1,
      visibleAt: 1,
      config: { gameType: GameType.Private, gameMap: "World" },
      players: [
        {
          clientID: "alice",
          username: "Alice",
          clanTag: null,
          card: {
            background: "bg_pacific",
            title: "t_veteran",
            taunt: "taunt_wave",
            publicId: "alice-pub",
            trackers: [{ stat: "cases_resolved", value: 42 }],
          },
        },
        {
          clientID: "hidden",
          username: "Anon1",
          clanTag: null,
          card: { background: "bg_pacific", title: "t_veteran", trackers: [] },
        },
        { clientID: "bob", username: "Bob", clanTag: null },
      ],
      tribes: [],
    };
    (game as any).archiveGame(null, false);
    const players = archive.mock.calls[0][0].info.players;
    expect(players[0].card).toEqual({
      background: "bg_pacific",
      title: "t_veteran",
      trackers: [],
    });
    expect(players[1].card).toBeUndefined();
    expect(players[2].card).toBeUndefined();
  });
});
