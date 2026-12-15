import {
  Duos,
  GameMode,
  HumansVsNations,
  Quads,
  RankedType,
  Trios,
} from "@openfront/engine-api/game/GameTypes";
import { describe, expect, it } from "vitest";
import {
  clanOverflowApplies,
  countSeated,
  demoteClanOverflow,
  dropOneBatchCandidate,
  findClanOverflowKicks,
  isClanBlockedAtMaxPlayers,
  isClanOverflowBlocked,
  projectedSeatedCount,
  promoteClanOverflowBatch,
  reconcileClanOverflow,
  SeatEntry,
  tryPromoteClanOverflow,
  wouldNewcomerOverflow,
} from "../../src/server/ClanOverflow";

function entry(
  item: string,
  overrides: Partial<SeatEntry<string>> = {},
): SeatEntry<string> {
  return {
    item,
    seatOrder: 0,
    clanTag: null,
    teamIndex: undefined,
    canJoinPool: true,
    spectator: false,
    spectatorReason: null,
    ...overrides,
  };
}

const noNations = (): number => 0;

describe("clanOverflowApplies", () => {
  it("returns true for Team mode with valid playerTeams and clan tags enabled", () => {
    expect(
      clanOverflowApplies({
        gameMode: GameMode.Team,
        playerTeams: 2,
        disableClanTags: false,
      }),
    ).toBe(true);
    expect(
      clanOverflowApplies({
        gameMode: GameMode.Team,
        playerTeams: Duos,
        disableClanTags: undefined,
      }),
    ).toBe(true);
    expect(
      clanOverflowApplies({
        gameMode: GameMode.Team,
        playerTeams: Trios,
        disableClanTags: false,
      }),
    ).toBe(true);
  });

  it("returns false for a matchmade game, whose teams the matcher pinned", () => {
    expect(
      clanOverflowApplies(
        { gameMode: GameMode.Team, playerTeams: 2, disableClanTags: false },
        { matchmade: true },
      ),
    ).toBe(false);
  });

  it("returns false for FFA, HumansVsNations, disableClanTags: true, undefined playerTeams, or ranked", () => {
    expect(
      clanOverflowApplies({
        gameMode: GameMode.FFA,
        playerTeams: 2,
        disableClanTags: false,
      }),
    ).toBe(false);
    expect(
      clanOverflowApplies({
        gameMode: GameMode.Team,
        playerTeams: HumansVsNations,
        disableClanTags: false,
      }),
    ).toBe(false);
    expect(
      clanOverflowApplies({
        gameMode: GameMode.Team,
        playerTeams: Duos,
        disableClanTags: true,
      }),
    ).toBe(false);
    expect(
      clanOverflowApplies({
        gameMode: GameMode.Team,
        playerTeams: undefined,
        disableClanTags: false,
      }),
    ).toBe(false);
    expect(
      clanOverflowApplies({
        gameMode: GameMode.Team,
        playerTeams: Duos,
        disableClanTags: false,
        rankedType: RankedType.TwoVTwo,
      }),
    ).toBe(false);
  });
});

describe("countSeated", () => {
  it("counts only non-spectator entries", () => {
    const entries = [
      entry("a", { spectator: false }),
      entry("b", { spectator: true, spectatorReason: "clan_overflow" }),
      entry("c", { spectator: false }),
      entry("d", { spectator: true, spectatorReason: "voluntary" }),
    ];
    expect(countSeated(entries)).toBe(2);
  });
});

describe("findClanOverflowKicks", () => {
  it("delegates to packPinsAndClans for non-spectators and respects valid pins", () => {
    const entries = [
      entry("a1", { clanTag: "AAA", teamIndex: 0 }),
      entry("a2", { clanTag: "AAA" }),
      entry("a3", { clanTag: "AAA" }),
      entry("a4", { clanTag: "AAA" }),
      entry("spec", { clanTag: "AAA", spectator: true }),
      entry("outOfBounds", { clanTag: "BBB", teamIndex: 9 }),
      entry("b2", { clanTag: "BBB" }),
      entry("b3", { clanTag: "BBB" }),
    ];
    // 2 teams, maxTeamSize 2:
    // team 0 seeded with a1 (size 1); unpinned AAA (3) placed on minIdx=team 1 (size 0 -> 2, a4 kicked);
    // outOfBounds pin=9 is treated as unpinned, so BBB (3) goes to team 0 (size 1 -> 2, b2 & b3 kicked).
    const kicks = findClanOverflowKicks(entries, 2, 2);
    expect(kicks).toEqual(new Set(["a4", "b2", "b3"]));
  });

  it("returns empty set when numTeams <= 0 or no unpinned clan members exist", () => {
    const entries = [entry("p1", { clanTag: "AAA", teamIndex: 0 })];
    expect(findClanOverflowKicks(entries, 0, 2)).toEqual(new Set());
    expect(findClanOverflowKicks(entries, 2, 2)).toEqual(new Set());
  });
});

describe("demoteClanOverflow", () => {
  it("demotes overflowing clan members and prioritizes unpinned newcomer without displacing seated players", () => {
    const entries = [
      entry("n1", { seatOrder: 1, clanTag: "AAA" }),
      entry("a1", { seatOrder: 2, clanTag: "AAA" }),
      entry("a2", { seatOrder: 3, clanTag: "AAA" }),
      entry("s1", { seatOrder: 4 }),
    ];
    demoteClanOverflow(entries, 2, noNations, "n1");
    expect(entries.find((e) => e.item === "n1")!.spectator).toBe(true);
    expect(entries.find((e) => e.item === "n1")!.spectatorReason).toBe(
      "clan_overflow",
    );
    expect(entries.find((e) => e.item === "a1")!.spectator).toBe(false);
    expect(entries.find((e) => e.item === "a2")!.spectator).toBe(false);
  });

  it("includes nationCountFor(playingCount) when checking whether newcomer has a valid team pin", () => {
    // Quads with 4 nations:
    // At playingCount=5 (4 unpinned AAA + pinned newcomer n1 at teamIndex=2):
    //   playingCount + nationCount = 9 -> 3 teams (valid pin 2!), maxTeamSize = ceil(9/3) = 3 -> a4 overflows.
    // Without + nationCountFor(playingCount): playingCount=5 -> 2 teams -> pin 2 looked invalid,
    //   which would wrongly demote n1 (dropping playingCount to 4 -> 4+4=8 -> maxTeamSize=4, 0 kicks).
    const entries = [
      entry("a1", { seatOrder: 1, clanTag: "AAA" }),
      entry("a2", { seatOrder: 2, clanTag: "AAA" }),
      entry("a3", { seatOrder: 3, clanTag: "AAA" }),
      entry("a4", { seatOrder: 4, clanTag: "AAA" }),
      entry("n1", { seatOrder: 5, clanTag: "BBB", teamIndex: 2 }),
    ];
    demoteClanOverflow(entries, Quads, () => 4, "n1");

    expect(entries.find((e) => e.item === "n1")!.spectator).toBe(false);
    expect(entries.find((e) => e.item === "n1")!.spectatorReason).toBeNull();
    expect(entries.find((e) => e.item === "a4")!.spectator).toBe(true);
    expect(entries.find((e) => e.item === "a4")!.spectatorReason).toBe(
      "clan_overflow",
    );
  });
});

describe("wouldNewcomerOverflow", () => {
  it("returns true when newcomer overflows without mutating input entries, and false when fitting or pinned", () => {
    const seated = [
      entry("a1", { seatOrder: 2, clanTag: "AAA" }),
      entry("a2", { seatOrder: 3, clanTag: "AAA" }),
      entry("s1", { seatOrder: 4 }),
    ];
    const newcomer = entry("n1", { seatOrder: 1, clanTag: "AAA" });

    expect(wouldNewcomerOverflow(seated, 2, noNations, newcomer)).toBe(true);
    expect(seated.every((e) => !e.spectator)).toBe(true);
    expect(newcomer.spectator).toBe(false);

    const pinnedNewcomer = entry("n2", {
      seatOrder: 5,
      clanTag: "AAA",
      teamIndex: 1,
    });
    expect(wouldNewcomerOverflow(seated, 2, noNations, pinnedNewcomer)).toBe(
      false,
    );

    const spectatorNewcomer = entry("n3", {
      seatOrder: 5,
      clanTag: "AAA",
      spectator: true,
      spectatorReason: "voluntary",
    });
    expect(wouldNewcomerOverflow(seated, 2, noNations, spectatorNewcomer)).toBe(
      false,
    );
  });
});

describe("dropOneBatchCandidate", () => {
  it("drops latest candidate matching kick item, else matching kicked clanTag, else last candidate", () => {
    const c1 = entry("c1", { clanTag: "AAA" });
    const c2 = entry("c2", { clanTag: "BBB" });
    const c3 = entry("c3", { clanTag: "AAA" });
    const candidates1 = [c1, c2, c3];
    dropOneBatchCandidate(candidates1, new Set(["c1", "c2"]));
    expect(c2.spectator).toBe(true);
    expect(candidates1.map((c) => c.item)).toEqual(["c1", "c3"]);

    // Fallback by clanTag when kick item is an already-seated entry in `entries`
    const sA = entry("sA", { clanTag: "AAA" });
    const cA = entry("cA", { clanTag: "AAA" });
    const cB = entry("cB", { clanTag: "BBB" });
    const candidates2 = [cA, cB];
    dropOneBatchCandidate(candidates2, new Set(["sA"]), [sA, cA, cB]);
    expect(cA.spectator).toBe(true);
    expect(candidates2.map((c) => c.item)).toEqual(["cB"]);

    // Fallback to last candidate when no match
    const x1 = entry("x1", { clanTag: "XXX" });
    const x2 = entry("x2", { clanTag: "YYY" });
    const candidates3 = [x1, x2];
    dropOneBatchCandidate(candidates3, new Set(["unknown"]), [x1, x2]);
    expect(x2.spectator).toBe(true);
    expect(candidates3.map((c) => c.item)).toEqual(["x1"]);
  });
});

describe("promoteClanOverflowBatch", () => {
  it("runs both batch pass across multi-team threshold and greedy pass for singletons", () => {
    // 3 teams, 0 nations: at N=3 maxTeamSize=1; seating [a2, b2] reaches N=5 -> maxTeamSize=2.
    // Then greedy pass promotes pinned c2 on team 2? Or another waiting eligible candidate.
    const entries = [
      entry("a1", { seatOrder: 1, clanTag: "AAA" }),
      entry("b1", { seatOrder: 2, clanTag: "BBB" }),
      entry("s1", { seatOrder: 3 }),
      entry("a2", {
        seatOrder: 4,
        clanTag: "AAA",
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
      entry("b2", {
        seatOrder: 5,
        clanTag: "BBB",
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
      entry("vol", {
        seatOrder: 6,
        clanTag: "CCC",
        spectator: true,
        spectatorReason: "voluntary",
      }),
    ];
    promoteClanOverflowBatch(entries, 3, undefined, noNations);
    expect(entries.find((e) => e.item === "a2")!.spectator).toBe(false);
    expect(entries.find((e) => e.item === "a2")!.spectatorReason).toBeNull();
    expect(entries.find((e) => e.item === "b2")!.spectator).toBe(false);
    expect(entries.find((e) => e.item === "vol")!.spectator).toBe(true);

    // Greedy pass handles single waiting candidate (< 2 batch threshold)
    const singleWait = [
      entry("p1", { seatOrder: 1, clanTag: "AAA" }),
      entry("p2", { seatOrder: 2 }),
      entry("p3", { seatOrder: 3 }),
      entry("p4", {
        seatOrder: 4,
        clanTag: "AAA",
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
    ];
    promoteClanOverflowBatch(singleWait, 2, undefined, noNations);
    expect(singleWait.find((e) => e.item === "p4")!.spectator).toBe(false);
  });

  it("handles Quads N=9 non-monotonic dip by batch-jumping N=8 -> N=10", () => {
    // 8 seated (3 CLANA + 3 CLANB + 2 solos), 2 waiting (qda3 CLANA, qdb3 CLANB).
    // Greedy alone fails at N=9 (ceil(9/3) = 3), while batch seats both -> N=10 (ceil(10/3) = 4).
    const entries = [
      entry("a1", { seatOrder: 1, clanTag: "CLANA" }),
      entry("a2", { seatOrder: 2, clanTag: "CLANA" }),
      entry("a3", { seatOrder: 3, clanTag: "CLANA" }),
      entry("b1", { seatOrder: 4, clanTag: "CLANB" }),
      entry("b2", { seatOrder: 5, clanTag: "CLANB" }),
      entry("b3", { seatOrder: 6, clanTag: "CLANB" }),
      entry("s1", { seatOrder: 7 }),
      entry("s2", { seatOrder: 8 }),
      entry("qda3", {
        seatOrder: 9,
        clanTag: "CLANA",
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
      entry("qdb3", {
        seatOrder: 10,
        clanTag: "CLANB",
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
    ];
    promoteClanOverflowBatch(entries, Quads, undefined, noNations);
    expect(entries.find((e) => e.item === "qda3")!.spectator).toBe(false);
    expect(entries.find((e) => e.item === "qdb3")!.spectator).toBe(false);
    expect(countSeated(entries)).toBe(10);
  });

  it("handles unlimited lobbies (maxPlayers: undefined) without O(Q^2) regression in Duos", () => {
    const entries: SeatEntry<string>[] = [
      entry("s1", { seatOrder: 1 }),
      entry("s2", { seatOrder: 2 }),
    ];
    for (let i = 0; i < 200; i++) {
      entries.push(
        entry(`aaa${i}`, {
          seatOrder: 3 + i,
          clanTag: "AAA",
          spectator: true,
          spectatorReason: "clan_overflow",
        }),
      );
    }
    for (let i = 0; i < 50; i++) {
      entries.push(
        entry(`bbb${i}`, {
          seatOrder: 300 + i,
          clanTag: "BBB",
          spectator: true,
          spectatorReason: "clan_overflow",
        }),
      );
    }
    promoteClanOverflowBatch(entries, Duos, undefined, noNations);
    const seatedAAA = entries.filter(
      (e) => !e.spectator && e.clanTag === "AAA",
    );
    const seatedBBB = entries.filter(
      (e) => !e.spectator && e.clanTag === "BBB",
    );
    expect(seatedAAA).toHaveLength(2);
    expect(seatedBBB).toHaveLength(2);
  });

  it("treats out-of-bounds teamIndex as unpinned via isValidTeamPin", () => {
    // 2 teams, Trios? Use numeric 2 with maxPlayers=4 (perClanCap=2):
    // a1 is seated with invalid teamIndex=5 (must count toward AAA's seatedClanCounts=1).
    // Two waiting AAA candidates (a2 with invalid pin 7, a3 unpinned): at most 1 more AAA can be admitted.
    const entries = [
      entry("a1", { seatOrder: 1, clanTag: "AAA", teamIndex: 5 }),
      entry("b1", { seatOrder: 2, clanTag: "BBB" }),
      entry("a2", {
        seatOrder: 3,
        clanTag: "AAA",
        teamIndex: 7,
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
      entry("a3", {
        seatOrder: 4,
        clanTag: "AAA",
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
      entry("b2", {
        seatOrder: 5,
        clanTag: "BBB",
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
    ];
    promoteClanOverflowBatch(entries, 2, 4, noNations);
    expect(entries.find((e) => e.item === "a2")!.spectator).toBe(false);
    expect(entries.find((e) => e.item === "a3")!.spectator).toBe(true);
    expect(entries.find((e) => e.item === "b2")!.spectator).toBe(false);
  });

  it("classifies pins against post-batch numTeams when crossing a team-count boundary", () => {
    // Quads, 7 seated (4 CLANA + 3 CLANB -> numTeams=2) and 3 waiting (a5 & b4 pinned to teamIndex=2, plus s1).
    // Post-batch N=10 yields numTeams=3 (maxTeamSize=4), so teamIndex=2 is valid and not capped by perClanCap=4.
    const entries = [
      entry("a1", { seatOrder: 1, clanTag: "CLANA" }),
      entry("a2", { seatOrder: 2, clanTag: "CLANA" }),
      entry("a3", { seatOrder: 3, clanTag: "CLANA" }),
      entry("a4", { seatOrder: 4, clanTag: "CLANA" }),
      entry("b1", { seatOrder: 5, clanTag: "CLANB" }),
      entry("b2", { seatOrder: 6, clanTag: "CLANB" }),
      entry("b3", { seatOrder: 7, clanTag: "CLANB" }),
      entry("a5", {
        seatOrder: 8,
        clanTag: "CLANA",
        teamIndex: 2,
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
      entry("b4", {
        seatOrder: 9,
        clanTag: "CLANB",
        teamIndex: 2,
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
      entry("s1", {
        seatOrder: 10,
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
    ];
    promoteClanOverflowBatch(entries, Quads, undefined, noNations);
    expect(entries.find((e) => e.item === "a5")!.spectator).toBe(false);
    expect(entries.find((e) => e.item === "b4")!.spectator).toBe(false);
    expect(entries.find((e) => e.item === "s1")!.spectator).toBe(false);
    expect(countSeated(entries)).toBe(10);
  });
});

describe("tryPromoteClanOverflow", () => {
  it("treats invalid out-of-bounds pin as unpinned and skips remaining failedTags", () => {
    const entries = [
      entry("a1", { seatOrder: 1, clanTag: "AAA" }),
      entry("a2", { seatOrder: 2, clanTag: "AAA" }),
      entry("b1", { seatOrder: 3, clanTag: "BBB" }),
      // Out-of-bounds pin (teamIndex: 4 in 2-team game) -> unpinned -> fails at N=4 (maxTeamSize=2) and adds AAA to failedTags
      entry("a3", {
        seatOrder: 4,
        clanTag: "AAA",
        teamIndex: 4,
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
      entry("a4", {
        seatOrder: 5,
        clanTag: "AAA",
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
      entry("b2", {
        seatOrder: 6,
        clanTag: "BBB",
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
    ];
    expect(tryPromoteClanOverflow(entries, 2, undefined, noNations)).toBe(true);
    expect(entries.find((e) => e.item === "a3")!.spectator).toBe(true);
    expect(entries.find((e) => e.item === "a4")!.spectator).toBe(true);
    expect(entries.find((e) => e.item === "b2")!.spectator).toBe(false);
    expect(entries.find((e) => e.item === "b2")!.spectatorReason).toBeNull();
  });

  it("promotes waiting clan_overflow spectator when playerTeams is undefined", () => {
    const entries = [
      entry("s1", { seatOrder: 1 }),
      entry("w1", {
        seatOrder: 2,
        clanTag: "AAA",
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
    ];
    expect(tryPromoteClanOverflow(entries, undefined, 2, noNations)).toBe(true);
    expect(entries[1].spectator).toBe(false);
    expect(entries[1].spectatorReason).toBeNull();
  });
});

describe("reconcileClanOverflow and projectedSeatedCount", () => {
  it("respects demoteOnly: true vs false", () => {
    const makeRoster = () => [
      entry("a1", { seatOrder: 1, clanTag: "AAA" }),
      entry("a2", { seatOrder: 2, clanTag: "AAA" }),
      entry("a3", { seatOrder: 3, clanTag: "AAA" }),
      entry("b1", { seatOrder: 4, clanTag: "BBB" }),
      entry("b2", {
        seatOrder: 5,
        clanTag: "BBB",
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
    ];

    const demoteOnlyRoster = makeRoster();
    reconcileClanOverflow(demoteOnlyRoster, {
      playerTeams: Duos,
      maxPlayers: undefined,
      nationCountFor: noNations,
      demoteOnly: true,
    });
    expect(demoteOnlyRoster.find((e) => e.item === "a3")!.spectator).toBe(true);
    expect(demoteOnlyRoster.find((e) => e.item === "b2")!.spectator).toBe(true);

    const fullRoster = makeRoster();
    reconcileClanOverflow(fullRoster, {
      playerTeams: Duos,
      maxPlayers: undefined,
      nationCountFor: noNations,
      demoteOnly: false,
    });
    expect(fullRoster.find((e) => e.item === "a3")!.spectator).toBe(true);
    expect(fullRoster.find((e) => e.item === "b2")!.spectator).toBe(false);
  });

  it("projectedSeatedCount simulates maxPlayers without mutating entries", () => {
    const entries = [
      entry("a1", { seatOrder: 1, clanTag: "AAA" }),
      entry("b1", { seatOrder: 2, clanTag: "BBB" }),
      entry("a2", {
        seatOrder: 3,
        clanTag: "AAA",
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
      entry("b2", {
        seatOrder: 4,
        clanTag: "BBB",
        spectator: true,
        spectatorReason: "clan_overflow",
      }),
    ];
    expect(
      projectedSeatedCount(entries, {
        playerTeams: 2,
        maxPlayers: 4,
        nationCountFor: noNations,
      }),
    ).toBe(4);
    expect(
      projectedSeatedCount(entries, {
        playerTeams: 2,
        maxPlayers: undefined,
        nationCountFor: noNations,
      }),
    ).toBe(2);
    expect(countSeated(entries)).toBe(2);
  });
});

describe("isClanOverflowBlocked and isClanBlockedAtMaxPlayers", () => {
  it("returns false for non-overflow, ineligible, no-tag, or validly pinned targets", () => {
    const seated = [
      entry("a1", { seatOrder: 1, clanTag: "AAA" }),
      entry("b1", { seatOrder: 2, clanTag: "BBB" }),
    ];
    expect(
      isClanOverflowBlocked(
        seated,
        entry("w1", {
          seatOrder: 3,
          clanTag: "AAA",
          spectator: true,
          spectatorReason: "voluntary",
        }),
        { playerTeams: 2, maxPlayers: undefined, nationCountFor: noNations },
      ),
    ).toBe(false);

    expect(
      isClanOverflowBlocked(
        seated,
        entry("w2", {
          seatOrder: 3,
          clanTag: "AAA",
          teamIndex: 1,
          spectator: true,
          spectatorReason: "clan_overflow",
        }),
        { playerTeams: 2, maxPlayers: undefined, nationCountFor: noNations },
      ),
    ).toBe(false);

    expect(
      isClanOverflowBlocked(
        seated,
        entry("w3", {
          seatOrder: 3,
          clanTag: "AAA",
          spectator: true,
          spectatorReason: "clan_overflow",
        }),
        { playerTeams: 2, maxPlayers: undefined, nationCountFor: noNations },
      ),
    ).toBe(true);
  });

  it("inserts target at its seatOrder position preserving entry order", () => {
    // 2 teams, maxPlayers=4 -> maxTeamSize=2.
    // Team 0 has 1 pinned solo (seatOrder 1). Team 1 has 0 pinned.
    // BBB (size 2 at seatOrders 3,4) and AAA (a1 at seatOrder 5 + target at seatOrder 2).
    // Inserted at seatOrder 2, AAA appears BEFORE BBB in entries -> AAA gets empty team 1 (not blocked!).
    // If target were wrongly appended at the end, BBB would appear before AAA and AAA would be blocked.
    const entries = [
      entry("pin0", { seatOrder: 1, teamIndex: 0 }),
      entry("b1", { seatOrder: 3, clanTag: "BBB" }),
      entry("b2", { seatOrder: 4, clanTag: "BBB" }),
      entry("a1", { seatOrder: 5, clanTag: "AAA" }),
    ];
    const target = entry("a2", {
      seatOrder: 2,
      clanTag: "AAA",
      spectator: true,
      spectatorReason: "clan_overflow",
    });
    expect(isClanBlockedAtMaxPlayers(entries, target, 2, 4, noNations)).toBe(
      false,
    );
    expect(
      isClanOverflowBlocked(entries, target, {
        playerTeams: 2,
        maxPlayers: 4,
        nationCountFor: noNations,
      }),
    ).toBe(false);
  });

  it("uses fixed bounds from max + nationCountFor(max) rather than combined.length", () => {
    // playerTeams=3, maxPlayers=7, 0 nations -> maxTeamSize = ceil(7/3) = 3.
    // Even if only 4 players are seated (combined.length=5 -> ceil(5/3)=2),
    // fixed bounds allow 3 AAA on a team -> not blocked!
    const entries = [
      entry("a1", { seatOrder: 1, clanTag: "AAA" }),
      entry("a2", { seatOrder: 2, clanTag: "AAA" }),
      entry("b1", { seatOrder: 3, clanTag: "BBB" }),
      entry("b2", { seatOrder: 4, clanTag: "BBB" }),
    ];
    const target = entry("a3", {
      seatOrder: 5,
      clanTag: "AAA",
      spectator: true,
      spectatorReason: "clan_overflow",
    });
    expect(isClanBlockedAtMaxPlayers(entries, target, 3, 7, noNations)).toBe(
      false,
    );

    // At maxPlayers=7 with nationCountFor=() => 0, if seatedClanCount >= 3 it IS blocked.
    const fullClanEntries = [
      ...entries,
      entry("a3seated", { seatOrder: 5, clanTag: "AAA" }),
    ];
    const fourthA = entry("a4", {
      seatOrder: 6,
      clanTag: "AAA",
      spectator: true,
      spectatorReason: "clan_overflow",
    });
    expect(
      isClanBlockedAtMaxPlayers(fullClanEntries, fourthA, 3, 7, noNations),
    ).toBe(true);
  });

  it("reconcileClanOverflow returns { changed, demoted } accurately across no-op, demotion, and waiting overflow states", () => {
    const clean = [
      entry("a1", { seatOrder: 1, clanTag: "AAA" }),
      entry("b1", { seatOrder: 2, clanTag: "BBB" }),
    ];
    expect(
      reconcileClanOverflow(clean, {
        playerTeams: Duos,
        maxPlayers: undefined,
        nationCountFor: noNations,
      }),
    ).toEqual({ changed: false, demoted: [] });

    const overflowing = [
      entry("a1", { seatOrder: 1, clanTag: "AAA" }),
      entry("b1", { seatOrder: 2, clanTag: "BBB" }),
      entry("a2", { seatOrder: 3, clanTag: "AAA" }),
      entry("a3", { seatOrder: 4, clanTag: "AAA" }),
    ];
    expect(
      reconcileClanOverflow(overflowing, {
        playerTeams: Duos,
        maxPlayers: undefined,
        nationCountFor: noNations,
      }),
    ).toEqual({ changed: true, demoted: ["a3"] });

    // Waiting clan_overflow spectator keeps changed=true (for clanOverflowBlocked refresh) with empty demoted.
    expect(
      reconcileClanOverflow(overflowing, {
        playerTeams: Duos,
        maxPlayers: undefined,
        nationCountFor: noNations,
      }),
    ).toEqual({ changed: true, demoted: [] });
  });
});
