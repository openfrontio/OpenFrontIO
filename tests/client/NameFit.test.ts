import { colord } from "colord";
import { fitNames, textWidth } from "../../src/client/components/NameFit";
import { PlayerStats } from "../../src/client/hud/layers/PlayerStats";
import { UserSettings } from "../../src/client/UserSettings";
import type { GameView, PlayerView } from "../../src/client/view";

const ascending = (n: number, from = 1) =>
  Array.from({ length: n }, (_, i) => from + i);

describe("fitNames", () => {
  const rule = { share: 0.9, min: 72, max: 120 };

  it("has nothing to fit before there are names", () => {
    expect(fitNames([], rule)).toBeNull();
  });

  it("fits the share of names asked for", () => {
    // 100 names 1..100px wide, plus room: the 90th is 90px.
    expect(fitNames(ascending(100, 1), rule)).toBe(90);
    expect(fitNames(ascending(100, 1), { ...rule, share: 0.99 })).toBe(99);
  });

  it("keeps the width between the floor and the cap", () => {
    expect(fitNames([10, 20, 30], rule)).toBe(72);
    expect(fitNames(ascending(100, 200), rule)).toBe(120);
  });

  it("takes the longest of a few names as their 90th percentile", () => {
    expect(fitNames([80, 90, 100], rule)).toBe(100);
  });
});

describe("textWidth without a canvas", () => {
  it("takes half an em a character", () => {
    expect(textWidth("abcd", "500 14px sans-serif", 14)).toBe(28);
  });
});

// jsdom has no canvas: a name is 7px a character at 14px.
function player(id: string, name: string, tiles: number): PlayerView {
  return {
    id: () => id,
    smallID: () => 0,
    name: () => name,
    displayName: () => name,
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

function gameOf(players: PlayerView[]): GameView {
  return {
    myPlayer: () => null,
    playerViews: () => players,
    config: () => ({ maxTroops: () => 100 }),
    ticks: () => 600,
    inSpawnPhase: () => false,
    numLandTiles: () => 100,
    numTilesWithFallout: () => 0,
  } as unknown as GameView;
}

// `count` players whose names are 1 to `count` characters long, so their
// widths are 7px to 7*count px. Each name gets room for a mark after it.
const MARK = 15;
function namesUpTo(count: number): PlayerView[] {
  return Array.from({ length: count }, (_, i) =>
    player(`p${i}`, "n".repeat(i + 1), 100 - i),
  );
}

async function mount(players: PlayerView[]): Promise<PlayerStats> {
  const table = new PlayerStats();
  table.game = gameOf(players);
  table.visible = true;
  document.body.append(table);
  table.refresh();
  await table.updateComplete;
  return table;
}

const fit = (table: PlayerStats) =>
  Number(table.querySelector<HTMLElement>(".stats-table")?.dataset.nameFit);

describe("PlayerStats name column", () => {
  beforeEach(() => {
    localStorage.clear();
    (
      UserSettings as unknown as { cache: Map<string, string | null> }
    ).cache.clear();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("gives the name column room for nearly every name with few columns", async () => {
    // 18 names, 7 to 126px: the 99th percentile is the longest, 126px, with
    // room for a mark after it under the 153px cap, plus the cell's 7px.
    const table = await mount(namesUpTo(18));
    expect(fit(table)).toBe(126 + MARK + 7);
    const style = table.querySelector(".stats-table")?.getAttribute("style");
    expect(style).toContain("--stats-name-fit: 148px");
  });

  it("fits nine names in ten from five chosen columns, and cuts the rest", async () => {
    new UserSettings().setStatsColumns("player", [
      "tiles",
      "gold",
      "troops",
      "maxtroops",
      "cities",
    ]);
    // 20 names: the 90th percentile is the 18th, 126px and a mark, over the
    // 120px cap.
    const table = await mount(namesUpTo(20));
    expect(fit(table)).toBe(120 + 7);
    // Six names: the 6th is 42px and a mark, under the 72px floor.
    const short = await mount(namesUpTo(6));
    expect(fit(short)).toBe(72 + 7);
  });

  it("caps the column however long every name is", async () => {
    const long = Array.from({ length: 30 }, (_, i) =>
      player(`p${i}`, "n".repeat(27), 100 - i),
    );
    const table = await mount(long);
    expect(fit(table)).toBe(153 + 7);
  });

  it("keeps a player's name counted once they are out, so the column holds", async () => {
    const players = namesUpTo(20);
    const alive = new Set(players);
    for (const p of players) {
      (p as unknown as { isAlive: () => boolean }).isAlive = () => alive.has(p);
    }
    const table = await mount(players);
    const before = fit(table);
    // The longest names are out.
    alive.delete(players[19]);
    alive.delete(players[18]);
    table.refresh();
    await table.updateComplete;
    expect(fit(table)).toBe(before);
  });

  it("measures the names again when they change", async () => {
    // Anonymous Names turned on mid-game: every name changes.
    const players = namesUpTo(20);
    let anonymous = false;
    players.forEach((p, i) => {
      (p as unknown as { name: () => string }).name = () =>
        anonymous ? "n".repeat(5) : "n".repeat(i + 1);
    });
    const table = await mount(players);
    expect(fit(table)).toBe(153 + 7);

    anonymous = true;
    table.refresh();
    await table.updateComplete;
    // Twenty 35px names, with a mark: under the 72px floor.
    expect(fit(table)).toBe(72 + 7);
  });

  it("leaves the name column at its default until there are names", async () => {
    const table = await mount([]);
    expect(table.querySelector(".stats-table")?.hasAttribute("style")).toBe(
      false,
    );
  });
});
