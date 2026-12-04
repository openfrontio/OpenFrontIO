import { colord } from "colord";
import { PlayerStats } from "../../src/client/hud/layers/PlayerStats";
import {
  LEADERBOARD_NEIGHBOURS_KEY,
  LEADERBOARD_ROWS_KEY,
  UserSettings,
} from "../../src/client/UserSettings";
import type { GameView, PlayerView } from "../../src/client/view";

function clearSettings() {
  localStorage.clear();
  (
    UserSettings as unknown as { cache: Map<string, string | null> }
  ).cache.clear();
}

function player(id: string, tiles: number): PlayerView {
  return {
    id: () => id,
    smallID: () => 0,
    name: () => id,
    displayName: () => id,
    clanTag: () => null,
    numTilesOwned: () => tiles,
    gold: () => BigInt(tiles),
    tradeGold: () => 0,
    trainGold: () => 0,
    piracyGold: () => 0,
    goldEarned: () => 0,
    troops: () => tiles,
    totalUnitLevels: () => tiles,
    isAlive: () => true,
    isOnSameTeam: () => false,
    territoryColor: () => colord("#4a90d9"),
    incomingAttacks: () => [],
    isTraitor: () => false,
    isAlliedWith: () => false,
    hasEmbargoAgainst: () => false,
    isDisconnected: () => false,
  } as unknown as PlayerView;
}

// 300 players by land, yours at `myRank`.
function game(myRank: number): GameView {
  const players = Array.from({ length: 300 }, (_, i) =>
    player(i + 1 === myRank ? "me" : `p${i + 1}`, 300 - i),
  );
  const me = players[myRank - 1];
  return {
    myPlayer: () => me,
    playerViews: () => players,
    config: () => ({ maxTroops: () => 100 }),
    ticks: () => 600,
    inSpawnPhase: () => false,
    numLandTiles: () => 100,
    numTilesWithFallout: () => 0,
  } as unknown as GameView;
}

async function mountTable(myRank: number): Promise<PlayerStats> {
  const table = new PlayerStats();
  table.game = game(myRank);
  table.visible = true;
  document.body.append(table);
  table.refresh();
  await table.updateComplete;
  // The first render measures the list; the second holds rows by it.
  await table.updateComplete;
  return table;
}

const ranksOf = (table: PlayerStats, attribute: string) =>
  [...table.querySelectorAll(`.stats-table-row[${attribute}]`)].map((row) =>
    row.querySelector('[data-column="rank"]')?.textContent?.trim(),
  );

const scroller = (table: PlayerStats) =>
  table.querySelector<HTMLElement>(".stats-table-scroll")!;

// The list's room, as `rows` 24px rows.
function listOf(rows: number) {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(24);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(rows * 24);
}

describe("Leaderboard settings storage", () => {
  beforeEach(clearSettings);

  it("defaults to fitting the window, with neighbours shown", () => {
    const settings = new UserSettings();
    expect(settings.leaderboardRows()).toBeNull();
    expect(settings.leaderboardNeighbours()).toBe(true);
  });

  it("persists both settings across instances", () => {
    new UserSettings().setLeaderboardRows(6);
    new UserSettings().setLeaderboardNeighbours(false);
    expect(localStorage.getItem(LEADERBOARD_ROWS_KEY)).toBe("6");
    expect(localStorage.getItem(LEADERBOARD_NEIGHBOURS_KEY)).toBe("false");

    // A new session reads them back from storage.
    (
      UserSettings as unknown as { cache: Map<string, string | null> }
    ).cache.clear();
    const settings = new UserSettings();
    expect(settings.leaderboardRows()).toBe(6);
    expect(settings.leaderboardNeighbours()).toBe(false);
  });

  it("keeps the row count between 3 and 10", () => {
    const settings = new UserSettings();
    settings.setLeaderboardRows(1);
    expect(settings.leaderboardRows()).toBe(3);
    settings.setLeaderboardRows(42);
    expect(settings.leaderboardRows()).toBe(10);
    settings.setLeaderboardRows(3);
    expect(settings.leaderboardRows()).toBe(3);
    settings.setLeaderboardRows(10);
    expect(settings.leaderboardRows()).toBe(10);
  });

  it("reads a stored count out of range into range, and junk as unset", () => {
    const settings = new UserSettings();
    localStorage.setItem(LEADERBOARD_ROWS_KEY, "15");
    (
      UserSettings as unknown as { cache: Map<string, string | null> }
    ).cache.clear();
    expect(settings.leaderboardRows()).toBe(10);
    localStorage.setItem(LEADERBOARD_ROWS_KEY, "abc");
    (
      UserSettings as unknown as { cache: Map<string, string | null> }
    ).cache.clear();
    expect(settings.leaderboardRows()).toBeNull();
  });

  it("goes back to fitting the window when the count is cleared", () => {
    const settings = new UserSettings();
    settings.setLeaderboardRows(5);
    settings.setLeaderboardRows(null);
    expect(settings.leaderboardRows()).toBeNull();
    expect(localStorage.getItem(LEADERBOARD_ROWS_KEY)).toBeNull();
  });
});

describe("Leaderboard rows and neighbours", () => {
  beforeEach(clearSettings);

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("leaves the list's height to the window by default", async () => {
    const table = await mountTable(200);
    const list = scroller(table);
    expect(list.getAttribute("style")).not.toContain("--stats-rows");
    expect(list.hasAttribute("data-rows")).toBe(false);
    expect(list.className).not.toContain("--stats-room");
  });

  it("asks the list for the rows chosen", async () => {
    new UserSettings().setLeaderboardRows(4);
    const table = await mountTable(200);
    const list = scroller(table);
    expect(list.getAttribute("style")).toContain("--stats-rows: 4;");
    expect(list.dataset.rows).toBe("4");
    expect(list.className).toContain("[--stats-room:50dvh]");
  });

  it("holds the rows either side of yours by default, as before", async () => {
    // jsdom falls back to 24px rows in 180px: eight rows.
    const table = await mountTable(200);
    expect(ranksOf(table, "data-me")).toEqual(["200"]);
    expect(ranksOf(table, "data-near")).toEqual(["199", "201"]);
    expect(ranksOf(table, "data-gap")).toEqual(["199"]);
  });

  it("holds only your row, after a gap, with neighbours off", async () => {
    new UserSettings().setLeaderboardNeighbours(false);
    const table = await mountTable(200);
    expect(ranksOf(table, "data-me")).toEqual(["200"]);
    expect(ranksOf(table, "data-near")).toEqual([]);
    expect(ranksOf(table, "data-gap")).toEqual(["200"]);
    // Neither neighbour is drawn at all.
    const drawn = [...table.querySelectorAll(".stats-table-row")].map((row) =>
      row.querySelector('[data-column="rank"]')?.textContent?.trim(),
    );
    expect(drawn).not.toContain("199");
    expect(drawn).not.toContain("201");
  });

  it("changes nothing with neighbours off when you rank within the list", async () => {
    new UserSettings().setLeaderboardNeighbours(false);
    const table = await mountTable(3);
    expect(ranksOf(table, "data-me")).toEqual(["3"]);
    expect(ranksOf(table, "data-near")).toEqual([]);
    expect(ranksOf(table, "data-gap")).toEqual([]);
  });

  it("holds no neighbour on a list of three rows, keeping two top rows", async () => {
    listOf(3);
    const table = await mountTable(200);
    await table.updateComplete;
    expect(ranksOf(table, "data-near")).toEqual([]);
    expect(ranksOf(table, "data-gap")).toEqual(["200"]);
  });

  it("holds the row above yours from a list of four rows", async () => {
    listOf(4);
    const table = await mountTable(200);
    await table.updateComplete;
    expect(ranksOf(table, "data-near")).toEqual(["199"]);
    expect(ranksOf(table, "data-gap")).toEqual(["199"]);
  });

  it("holds the row below yours too from a list of seven rows", async () => {
    listOf(7);
    const table = await mountTable(200);
    await table.updateComplete;
    expect(ranksOf(table, "data-near")).toEqual(["199", "201"]);
  });
});
