import {
  Difficulty,
  GameMode,
  PlayerInfo,
  PlayerType,
  Tick,
} from "@openfront/engine-api/game/GameTypes";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { AllianceExtensionExecution } from "@openfront/engine/execution/alliance/AllianceExtensionExecution";
import { AllianceRequestExecution } from "@openfront/engine/execution/alliance/AllianceRequestExecution";
import { AttackExecution } from "@openfront/engine/execution/AttackExecution";
import { NationAllianceBehavior } from "@openfront/engine/execution/nation/NationAllianceBehavior";
import { NationAttackBehavior } from "@openfront/engine/execution/nation/NationAttackBehavior";
import { NationEmojiBehavior } from "@openfront/engine/execution/nation/NationEmojiBehavior";
import { findRunawayLeader } from "@openfront/engine/execution/nation/NationUtils";
import { NationWarshipBehavior } from "@openfront/engine/execution/nation/NationWarshipBehavior";
import { AllianceRequest, Game, Player } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";

/**
 * Full-height stripes, left to right: helper | leader | nation | runnerUp.
 * The nation borders the leader and the runner-up; the helper only borders
 * the leader. No unowned land, so nothing pre-empts the attack logic.
 * The game clock reads `minutes` past the spawn phase.
 */
async function setupStripes(
  difficulty: Difficulty,
  widths: [number, number, number, number] = [10, 140, 20, 30],
  gameMode: GameMode = GameMode.FFA,
  minutes = 8,
) {
  const game = await setup(
    "big_plains",
    { difficulty, gameMode, playerTeams: 2 },
    [
      new PlayerInfo("helper", PlayerType.Human, null, "helper_id"),
      new PlayerInfo("leader", PlayerType.Human, null, "leader_id"),
      new PlayerInfo("nation", PlayerType.Nation, null, "nation_id"),
      new PlayerInfo("runnerUp", PlayerType.Human, null, "runner_up_id"),
    ],
  );
  const players = ["helper_id", "leader_id", "nation_id", "runner_up_id"].map(
    (id) => game.player(id),
  );
  const [helper, leader, nation, runnerUp] = players;

  for (let x = 0; x < game.map().width(); x++) {
    let stripe = 0;
    let edge = widths[0];
    while (x >= edge && stripe < widths.length - 1) edge += widths[++stripe];
    for (let y = 0; y < game.map().height(); y++) {
      const tile = game.ref(x, y);
      if (game.map().isLand(tile)) players[stripe].conquer(tile);
    }
  }

  vi.spyOn(game, "ticks").mockReturnValue(
    game.config().numSpawnPhaseTurns() + minutes * 600,
  );

  const emojiBehavior = new NationEmojiBehavior(
    new PseudoRandom(42),
    game,
    nation,
  );
  const allianceBehavior = new NationAllianceBehavior(
    new PseudoRandom(42),
    game,
    nation,
    emojiBehavior,
  );
  const attackBehavior = new NationAttackBehavior(
    new PseudoRandom(42),
    game,
    nation,
    0.5, // triggerRatio
    0.3, // reserveRatio
    0.2, // expandRatio
    allianceBehavior,
    emojiBehavior,
    new NationWarshipBehavior(
      new PseudoRandom(42),
      game,
      nation,
      emojiBehavior,
    ),
  );

  return {
    game,
    helper,
    leader,
    nation,
    runnerUp,
    allianceBehavior,
    attackBehavior,
  };
}

describe("findRunawayLeader", () => {
  // The field is everyone but the leader: helper, nation and runner-up
  it.each([
    [Difficulty.Easy, false],
    [Difficulty.Medium, true],
    [Difficulty.Hard, true],
    [Difficulty.Impossible, true],
  ])(
    "%s: spots a leader with 7x the field's median land: %s",
    async (difficulty, expected) => {
      const { game, leader } = await setupStripes(difficulty);
      expect(findRunawayLeader(game) === leader).toBe(expected);
    },
  );

  it.each([
    [Difficulty.Medium, false],
    [Difficulty.Hard, true],
    [Difficulty.Impossible, true],
  ])(
    "%s: spots a leader with 5x the field's median land: %s",
    async (difficulty, expected) => {
      const { game, leader } = await setupStripes(
        difficulty,
        [20, 100, 20, 60],
      );
      expect(findRunawayLeader(game) === leader).toBe(expected);
    },
  );

  it.each([
    [Difficulty.Hard, false],
    [Difficulty.Impossible, true],
  ])(
    "%s: spots a leader with 3.4x the field's median land: %s",
    async (difficulty, expected) => {
      const { game, leader } = await setupStripes(difficulty, [25, 85, 25, 65]);
      expect(findRunawayLeader(game) === leader).toBe(expected);
    },
  );

  it("Impossible: 2.25x the field's median land is no runaway lead", async () => {
    const { game } = await setupStripes(
      Difficulty.Impossible,
      [30, 90, 40, 40],
    );
    expect(findRunawayLeader(game)).toBeNull();
  });

  it("Impossible: spots a leader racing one rival once it dwarfs everyone else", async () => {
    // Only 1.4x the runner-up's land, but 6.7x the field's median
    const { game, leader } = await setupStripes(
      Difficulty.Impossible,
      [15, 100, 15, 70],
    );
    expect(findRunawayLeader(game)).toBe(leader);
  });

  it("Impossible: nobody runs away in the first 8 minutes", async () => {
    const { game } = await setupStripes(
      Difficulty.Impossible,
      undefined,
      GameMode.FFA,
      7,
    );
    expect(findRunawayLeader(game)).toBeNull();
  });

  it("ignores team games", async () => {
    const { game } = await setupStripes(
      Difficulty.Impossible,
      undefined,
      GameMode.Team,
    );
    expect(findRunawayLeader(game)).toBeNull();
  });
});

describe("Alliances with the leader", () => {
  function requestFrom(game: Game, requestor: Player, recipient: Player) {
    const request = {
      requestor: () => requestor,
      recipient: () => recipient,
      createdAt: () =>
        (game.config().numSpawnPhaseTurns() + 2) as unknown as Tick,
      accept: vi.fn(),
      reject: vi.fn(),
    } as unknown as AllianceRequest;
    vi.spyOn(recipient, "incomingAllianceRequests").mockReturnValue([request]);
    return request;
  }

  it.each([
    [Difficulty.Easy, true],
    [Difficulty.Medium, false],
    [Difficulty.Hard, false],
    [Difficulty.Impossible, false],
  ])(
    "%s: accepts a request from the much stronger runaway leader: %s",
    async (difficulty, expected) => {
      const { game, leader, nation, allianceBehavior } =
        await setupStripes(difficulty);
      leader.setTroops(1_000_000);
      nation.setTroops(100_000);

      const request = requestFrom(game, leader, nation);
      allianceBehavior.handleAllianceRequests();

      expect(vi.mocked(request.accept).mock.calls.length > 0).toBe(expected);
    },
  );

  // 2.25x the field's median: the land leader, but no runaway
  const closeRace: [number, number, number, number] = [30, 90, 40, 40];

  it.each([
    [Difficulty.Medium, true],
    [Difficulty.Hard, false],
    [Difficulty.Impossible, false],
  ])(
    "%s: accepts a request from the much stronger land leader: %s",
    async (difficulty, expected) => {
      const { game, leader, nation, allianceBehavior } = await setupStripes(
        difficulty,
        closeRace,
      );
      leader.setTroops(1_000_000);
      nation.setTroops(100_000);

      const request = requestFrom(game, leader, nation);
      allianceBehavior.handleAllianceRequests();

      expect(vi.mocked(request.accept).mock.calls.length > 0).toBe(expected);
    },
  );

  it.each([Difficulty.Hard, Difficulty.Impossible])(
    "%s: still allies with a land leader it is friends with",
    async (difficulty) => {
      const { game, leader, nation, allianceBehavior } = await setupStripes(
        difficulty,
        closeRace,
      );
      leader.setTroops(1_000_000);
      nation.setTroops(100_000);
      nation.updateRelation(leader, 60);

      const request = requestFrom(game, leader, nation);
      allianceBehavior.handleAllianceRequests();

      expect(request.accept).toHaveBeenCalled();
    },
  );

  it("Impossible: still accepts a much stronger player that doesn't lead", async () => {
    const { game, runnerUp, nation, allianceBehavior } = await setupStripes(
      Difficulty.Impossible,
      closeRace,
    );
    runnerUp.setTroops(1_000_000);
    nation.setTroops(100_000);

    const request = requestFrom(game, runnerUp, nation);
    allianceBehavior.handleAllianceRequests();

    expect(request.accept).toHaveBeenCalled();
  });

  /**
   * Impossible, stripes left to right: leader (100) | big0 | big1 | big2 (25 each) | far (10).
   * Only big0 borders the runaway leader; far is the smallest, behind three bigger rivals.
   * `allied` forms the nation's alliance with the leader, then the clock passes its renewal prompt.
   */
  async function setupFarFromLeader(
    id: string,
    relation: number,
    allied = false,
  ) {
    const ids = ["leader", "big0", "big1", "big2", "far"];
    const game = await setup(
      "big_plains",
      { difficulty: Difficulty.Impossible },
      ids.map(
        (i) =>
          new PlayerInfo(
            i,
            i === "leader" ? PlayerType.Human : PlayerType.Nation,
            null,
            i,
          ),
      ),
    );
    const edges = [100, 125, 150, 175, 185];
    for (let x = 0; x < edges[edges.length - 1]; x++) {
      const owner = game.player(ids[edges.findIndex((e) => x < e)]);
      for (let y = 0; y < game.map().height(); y++) {
        owner.conquer(game.ref(x, y));
      }
    }
    const leader = game.player("leader");
    const nation = game.player(id);
    if (allied) {
      game.addExecution(new AllianceRequestExecution(nation, leader.id()));
      game.executeNextTick();
      game.addExecution(new AllianceRequestExecution(leader, nation.id()));
      game.executeNextTick();
    }
    vi.spyOn(game, "ticks").mockReturnValue(
      game.config().numSpawnPhaseTurns() + 8 * 600,
    );
    expect(findRunawayLeader(game)).toBe(leader);
    leader.setTroops(1_000_000);
    nation.setTroops(100_000);
    // Allying set it to 100
    nation.updateRelation(leader, relation - (allied ? 100 : 0));
    const random = new PseudoRandom(42);
    const allianceBehavior = new NationAllianceBehavior(
      random,
      game,
      nation,
      new NationEmojiBehavior(random, game, nation),
    );
    return { game, leader, nation, allianceBehavior };
  }

  it.each([
    ["far", 60, true],
    ["far", 0, false],
    ["big0", 60, false],
  ])(
    "Impossible: %s, at relation %i, accepts the runaway leader's request: %s",
    async (id, relation, expected) => {
      const { game, leader, nation, allianceBehavior } =
        await setupFarFromLeader(id, relation);

      const request = requestFrom(game, leader, nation);
      allianceBehavior.handleAllianceRequests();

      expect(vi.mocked(request.accept).mock.calls.length > 0).toBe(expected);
    },
  );

  it.each([
    ["far", true],
    ["big0", false],
  ])(
    "Impossible: %s renews its alliance with the runaway leader without friendship: %s",
    async (id, expected) => {
      const { game, leader, nation, allianceBehavior } =
        await setupFarFromLeader(id, 0, true);
      game.addExecution(new AllianceExtensionExecution(leader, nation.id()));
      game.executeNextTick();
      expect(nation.allianceWith(leader)!.onlyOneAgreedToExtend()).toBe(true);
      const spy = vi.spyOn(game, "addExecution");

      allianceBehavior.handleAllianceExtensionRequests();

      expect(
        spy.mock.calls.some((c) => c[0] instanceof AllianceExtensionExecution),
      ).toBe(expected);
    },
  );

  it("Impossible: in the first 8 minutes the land leader is just another player", async () => {
    const { game, leader, nation, allianceBehavior } = await setupStripes(
      Difficulty.Impossible,
      closeRace,
      GameMode.FFA,
      7,
    );
    leader.setTroops(1_000_000);
    nation.setTroops(100_000);

    const request = requestFrom(game, leader, nation);
    allianceBehavior.handleAllianceRequests();

    expect(request.accept).toHaveBeenCalled();
  });
});

describe("Attacking a runaway leader - end-to-end via maybeAttack", () => {
  function attacksOn(spy: { mock: { calls: any[][] } }, target: Player) {
    return spy.mock.calls
      .map((c) => c[0])
      .filter(
        (e): e is AttackExecution =>
          e instanceof AttackExecution && e.targetID() === target.id(),
      );
  }

  // The nation is well above its trigger ratio; the runner-up is too strong
  // to be a juicy target but still weaker than the nation.
  function setTroops(game: Game, nation: Player, runnerUp: Player) {
    nation.setTroops(Math.floor(game.config().maxTroops(nation) * 0.7));
    runnerUp.setTroops(Math.floor(nation.troops() * 0.8));
  }

  // The nation can send about 100k: with the helper's 200k already on the
  // leader, over half of 500k but under a third of 1M. Medium joins any attack.
  it.each([
    [Difficulty.Easy, 500_000, false],
    [Difficulty.Medium, 500_000, true],
    [Difficulty.Medium, 1_000_000, true],
    [Difficulty.Hard, 500_000, true],
    [Difficulty.Hard, 1_000_000, false],
    [Difficulty.Impossible, 500_000, true],
    [Difficulty.Impossible, 1_000_000, false],
  ])(
    "%s: joins a 200k attack on a runaway leader with %i troops at home: %s",
    async (difficulty, leaderTroops, expected) => {
      const { game, helper, leader, nation, runnerUp, attackBehavior } =
        await setupStripes(difficulty);
      setTroops(game, nation, runnerUp);
      leader.setTroops(leaderTroops);
      helper.setTroops(300_000);
      game.addExecution(new AttackExecution(200_000, helper, leader.id()));
      game.executeNextTick();

      const spy = vi.spyOn(game, "addExecution");
      attackBehavior.maybeAttack();

      expect(attacksOn(spy, leader).length > 0).toBe(expected);
    },
  );

  it.each([Difficulty.Medium, Difficulty.Hard, Difficulty.Impossible])(
    "%s: a neighbor smaller than three rivals doesn't join an attack on the runaway leader",
    async (difficulty) => {
      // helper | leader | nation (10 columns) | runnerUp | rival0 | rival1 (20 each)
      const { game, helper, leader, nation, runnerUp, attackBehavior } =
        await setupStripes(difficulty, [10, 120, 10, 60]);
      for (let i = 0; i < 2; i++) {
        const rival = game.addPlayer(
          new PlayerInfo(`rival${i}`, PlayerType.Human, null, `rival${i}_id`),
        );
        for (let x = 160 + 20 * i; x < 180 + 20 * i; x++) {
          for (let y = 0; y < game.map().height(); y++) {
            rival.conquer(game.ref(x, y));
          }
        }
      }
      expect(findRunawayLeader(game)).toBe(leader);
      setTroops(game, nation, runnerUp);
      leader.setTroops(1_000_000);
      helper.setTroops(300_000);
      game.addExecution(new AttackExecution(200_000, helper, leader.id()));
      game.executeNextTick();

      const spy = vi.spyOn(game, "addExecution");
      attackBehavior.maybeAttack();

      expect(attacksOn(spy, leader)).toHaveLength(0);
    },
  );

  it.each([Difficulty.Medium, Difficulty.Hard, Difficulty.Impossible])(
    "%s: won't attack the runaway leader alone with less than half its home troops",
    async (difficulty) => {
      const { game, helper, leader, nation, runnerUp, attackBehavior } =
        await setupStripes(difficulty);
      setTroops(game, nation, runnerUp);
      // Its army mostly away: about a quarter of what stays home is ours to send
      leader.setTroops(1_500_000);
      game.addExecution(new AttackExecution(1_100_000, leader, helper.id()));
      game.executeNextTick();
      expect(leader.troops()).toBeGreaterThan(nation.troops());

      const spy = vi.spyOn(game, "addExecution");
      attackBehavior.maybeAttack();

      expect(attacksOn(spy, leader)).toHaveLength(0);
    },
  );

  it.each([Difficulty.Medium, Difficulty.Hard, Difficulty.Impossible])(
    "%s: won't join once two others press the runaway leader",
    async (difficulty) => {
      const { game, helper, leader, nation, runnerUp, attackBehavior } =
        await setupStripes(difficulty);
      // A second helper takes the bottom half of the helper's stripe
      const helper2 = game.addPlayer(
        new PlayerInfo("helper2", PlayerType.Human, null, "helper2_id"),
      );
      const height = game.map().height();
      for (let x = 0; x < 10; x++) {
        for (let y = height / 2; y < height; y++) {
          helper2.conquer(game.ref(x, y));
        }
      }
      setTroops(game, nation, runnerUp);
      leader.setTroops(1_000_000);
      helper.setTroops(300_000);
      helper2.setTroops(300_000);
      game.addExecution(new AttackExecution(200_000, helper, leader.id()));
      game.addExecution(new AttackExecution(200_000, helper2, leader.id()));
      game.executeNextTick();

      const spy = vi.spyOn(game, "addExecution");
      attackBehavior.maybeAttack();

      expect(attacksOn(spy, leader)).toHaveLength(0);
    },
  );
});
