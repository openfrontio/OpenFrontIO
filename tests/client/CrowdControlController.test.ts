import { PlayerType, UnitType } from "@openfront/engine-api/game/GameTypes";
import { EventBus } from "@openfront/shared/EventBus";
import { CrowdControlController } from "../../src/client/crowdcontrol/CrowdControlController";
import {
  CrowdControlEffectHandler,
  CrowdControlService,
} from "../../src/client/crowdcontrol/CrowdControlService";
import { TransformHandler } from "../../src/client/TransformHandler";
import { SendCrowdControlIntentEvent } from "../../src/client/Transport";
import { GameView } from "../../src/client/view";

// A tile across the streamer's single border tile.
interface Tile {
  land?: boolean;
  ocean?: boolean;
  owner?: number;
}

interface Other {
  smallID: number;
  gold?: bigint;
  friendly?: boolean;
  team?: boolean;
  nation?: boolean;
}

const ME = 1;

function harness(
  opts: {
    crowdControl?: boolean;
    across?: Tile[];
    others?: Other[];
    tiles?: number;
    troops?: number;
    gold?: bigint;
    attacks?: { retreating: boolean }[];
    structures?: { type: UnitType; markedForDeletion?: boolean }[];
    disabled?: string[];
  } = {},
) {
  let tick = 0;
  let acceptsIntents = true;
  let immunity = false;
  let nationImmunity = false;
  let paused = false;
  let spawned = true;
  let spawnPhase = false;
  // Tile 0 is the streamer's border tile; tiles 1.. are across it.
  const across = opts.across ?? [];
  const tile = (t: number) => across[t - 1];
  const others = (opts.others ?? []).map((o) => ({
    ...o,
    isPlayer: () => true,
    isAlive: () => true,
    gold: () => o.gold ?? 0n,
    type: () => (o.nation === true ? PlayerType.Nation : PlayerType.Human),
  }));
  const me = {
    smallID: () => ME,
    type: () => PlayerType.Human,
    hasSpawned: () => spawned,
    isAlive: () => true,
    troops: () => opts.troops ?? 10_000,
    numTilesOwned: () => opts.tiles ?? 1_000,
    gold: () => opts.gold ?? 100_000n,
    units: () =>
      (opts.structures ?? []).map((u) => ({
        type: () => u.type,
        isUnderConstruction: () => false,
        markedForDeletion: () => (u.markedForDeletion === true ? 300 : false),
      })),
    alliances: () => [],
    outgoingAttacks: () => opts.attacks ?? [],
    isFriendly: (p: Other) => p.friendly === true || p.team === true,
    isOnSameTeam: (p: Other) => p.team === true,
    borderTiles: () => Promise.resolve({ borderTiles: new Set([0]) }),
  };
  const gameView = {
    config: () => ({
      isReplay: () => false,
      isIntentionalSpectator: () => false,
      gameConfig: () => ({ crowdControl: opts.crowdControl }),
      isUnitDisabled: (t: string) => opts.disabled?.includes(t) === true,
      msPerTick: () => 100,
      maxTroops: () => 100_000,
      nukeMagnitudes: () => ({ inner: 12, outer: 30 }),
    }),
    ticks: () => tick,
    isSpawnImmunityActive: () => immunity,
    isNationSpawnImmunityActive: () => nationImmunity,
    myPlayer: () => me,
    players: () => [me, ...others],
    playerBySmallID: (id: number) => others.find((o) => o.smallID === id),
    forEachNeighbor: (t: number, cb: (n: number) => void) => {
      if (t === 0) across.forEach((_, i) => cb(i + 1));
    },
    isLand: (t: number) => tile(t).land === true,
    isOcean: (t: number) => tile(t).ocean === true,
    isImpassable: () => false,
    hasFallout: () => false,
    hasOwner: (t: number) => tile(t).owner !== undefined,
    ownerID: (t: number) => tile(t).owner ?? 0,
    isPaused: () => paused,
    inSpawnPhase: () => spawnPhase,
  } as unknown as GameView;

  let handler: CrowdControlEffectHandler | null = null;
  const reports: [string, string, number | undefined][] = [];
  const games: string[] = [];
  const available: Record<string, boolean> = {};
  const service = {
    enterGame: () => games.push("entered"),
    leaveGame: () => games.push("left"),
    setAvailable: (group: string, value: boolean) => (available[group] = value),
    setEffectHandler: (h: CrowdControlEffectHandler | null) => (handler = h),
    reportTimed: (id: string, status: string, ms?: number) =>
      reports.push([id, status, ms]),
  } as unknown as CrowdControlService;

  const eventBus = new EventBus();
  const intents: string[] = [];
  const durations: (number | undefined)[] = [];
  eventBus.on(SendCrowdControlIntentEvent, (e) => {
    intents.push(e.stop === true ? `stop:${e.effect}` : e.effect);
    durations.push(e.durationSec);
  });
  const transform = { centerAll: vi.fn() } as unknown as TransformHandler;
  const canvas = document.createElement("canvas");

  const controller = new CrowdControlController(
    service,
    gameView,
    eventBus,
    transform,
    canvas,
    () => acceptsIntents,
  );
  controller.start();
  const apply = (effectID: string, durationSec: number | null = null) =>
    handler!.apply({
      requestID: effectID,
      effectID,
      durationSec,
      requester: null,
    });
  return {
    controller,
    apply,
    canvas,
    reports,
    games,
    available,
    intents,
    durations,
    transform,
    advanceGame: (ticks: number) => (tick += ticks),
    eventBus,
    setAcceptsIntents: (a: boolean) => (acceptsIntents = a),
    setImmunity: (i: boolean) => (immunity = i),
    setNationImmunity: (i: boolean) => (nationImmunity = i),
    setPaused: (p: boolean) => (paused = p),
    setSpawned: (s: boolean) => (spawned = s),
    setSpawnPhase: (s: boolean) => (spawnPhase = s),
    handler: () => handler,
  };
}

describe("CrowdControlController", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("sends gameplay effects as intents only in opted-in games", () => {
    const off = harness();
    expect(off.apply("plague").status).toBe("failTemporary");
    expect(off.intents).toEqual([]);
    off.controller.stop();

    const on = harness({ crowdControl: true });
    expect(on.apply("plague")).toEqual({ status: "success" });
    expect(on.intents).toEqual(["plague"]);
    on.controller.stop();
  });

  test("holds a Crowd Control session for the length of the game", () => {
    const h = harness();
    h.apply("blur", 20);
    h.controller.stop();
    expect(h.games).toEqual(["entered", "left"]);
    // Running effects are ended before the session closes.
    expect(h.reports).toEqual([["blur", "timedEnd", undefined]]);
  });

  test("offers each group only while its effects can run", () => {
    const h = harness({ crowdControl: true });
    h.setSpawned(false);
    h.setSpawnPhase(true);
    vi.advanceTimersByTime(250);
    expect(h.available).toEqual({ screen: false, gameplay: false });

    h.setSpawned(true);
    vi.advanceTimersByTime(250);
    expect(h.available).toEqual({ screen: true, gameplay: false });

    h.setSpawnPhase(false);
    vi.advanceTimersByTime(250);
    expect(h.available).toEqual({ screen: true, gameplay: true });

    h.setPaused(true);
    vi.advanceTimersByTime(250);
    expect(h.available).toEqual({ screen: false, gameplay: false });
    h.controller.stop();

    const off = harness();
    expect(off.available).toEqual({ screen: true, gameplay: false });
    off.controller.stop();
  });

  test("runs timed gameplay effects for the requested time, one at a time", () => {
    const h = harness({ crowdControl: true });
    expect(h.apply("gold_rush", 12)).toEqual({
      status: "timed",
      durationMs: 12_000,
    });
    expect(h.durations).toEqual([12]);
    expect(h.apply("gold_rush").status).toBe("failTemporary");

    // Wall-clock time alone doesn't end it: the engine counts game ticks.
    vi.advanceTimersByTime(12_250);
    expect(h.reports).toEqual([]);
    h.advanceGame(120);
    vi.advanceTimersByTime(250);
    expect(h.reports).toEqual([["gold_rush", "timedEnd", undefined]]);
    h.apply("gold_rush");
    expect(h.durations).toEqual([12, 30]);
    h.controller.stop();
  });

  test("a streamer cancel stops a timed gameplay effect in the game", () => {
    const h = harness({ crowdControl: true });
    h.apply("famine", 20);
    h.handler()!.cancel("famine");
    expect(h.intents).toEqual(["famine", "stop:famine"]);
    expect(h.reports).toEqual([]);
    h.controller.stop();
  });

  test("a cancel while paused sends the stop at once, ahead of later effects", () => {
    const h = harness({ crowdControl: true });
    h.apply("famine", 20);
    h.setPaused(true);
    vi.advanceTimersByTime(250);
    h.handler()!.cancel("famine");
    expect(h.intents).toEqual(["famine", "stop:famine"]);
    h.setPaused(false);
    vi.advanceTimersByTime(250);
    h.apply("famine", 20);
    expect(h.intents).toEqual(["famine", "stop:famine", "famine"]);
    h.controller.stop();
  });

  test("a mystery box sends a random effect that would do something", () => {
    const h = harness({ crowdControl: true });
    for (let i = 0; i < 20; i++) {
      h.apply("mystery_box");
    }
    expect(h.intents).toHaveLength(20);
    // No buildings, alliances or attacks to hit.
    for (const banned of [
      "earthquake",
      "renovation",
      "backstab",
      "cold_feet",
    ]) {
      expect(h.intents).not.toContain(banned);
    }
    h.controller.stop();

    expect(harness().apply("mystery_box").status).toBe("failTemporary");
  });

  test("refunds an effect that would do nothing", () => {
    const h = harness({ crowdControl: true });
    expect(h.apply("earthquake").status).toBe("failTemporary");
    expect(h.apply("cold_feet").status).toBe("failTemporary");
    expect(h.intents).toEqual([]);
    h.controller.stop();
  });

  test("refunds effects the streamer's border can't support", async () => {
    const h = harness({
      crowdControl: true,
      across: [{ land: true, owner: 2 }],
      others: [{ smallID: 2, friendly: true }],
    });
    await vi.advanceTimersByTimeAsync(250);
    for (const effect of [
      "land_grab",
      "airstrike",
      "berserk",
      "pirate_warship",
    ]) {
      expect(h.apply(effect).status).toBe("failTemporary");
    }
    expect(h.intents).toEqual([]);
    h.controller.stop();
  });

  test("sends border effects once there's something across it", async () => {
    const h = harness({
      crowdControl: true,
      across: [{ land: true }, { ocean: true }, { land: true, owner: 2 }],
      others: [{ smallID: 2 }],
    });
    await vi.advanceTimersByTimeAsync(250);
    for (const effect of [
      "land_grab",
      "airstrike",
      "berserk",
      "pirate_warship",
    ]) {
      expect(h.apply(effect)).toEqual({ status: "success" });
    }
    h.controller.stop();
  });

  test("lets border effects through before the first border read", () => {
    const h = harness({ crowdControl: true });
    expect(h.apply("airstrike")).toEqual({ status: "success" });
    h.controller.stop();
  });

  test("robin_hood needs someone with gold to rob", () => {
    const poor = harness({ crowdControl: true, others: [{ smallID: 2 }] });
    expect(poor.apply("robin_hood").status).toBe("failTemporary");
    poor.controller.stop();

    const rich = harness({
      crowdControl: true,
      others: [{ smallID: 2, gold: 100n }],
    });
    expect(rich.apply("robin_hood")).toEqual({ status: "success" });
    rich.controller.stop();
  });

  test("rebel_nation needs more land than the rebels would take", () => {
    const small = harness({ crowdControl: true, tiles: 50 });
    expect(small.apply("rebel_nation").status).toBe("failTemporary");
    small.controller.stop();

    const big = harness({ crowdControl: true, tiles: 51 });
    expect(big.apply("rebel_nation")).toEqual({ status: "success" });
    big.controller.stop();
  });

  test("border_dispute needs a rival on the land border", async () => {
    const team = harness({
      crowdControl: true,
      across: [{ land: true, owner: 2 }],
      others: [{ smallID: 2, team: true }],
    });
    await vi.advanceTimersByTimeAsync(250);
    expect(team.apply("border_dispute").status).toBe("failTemporary");
    team.controller.stop();

    const rival = harness({
      crowdControl: true,
      across: [{ land: true, owner: 2 }],
      others: [{ smallID: 2 }],
    });
    await vi.advanceTimersByTimeAsync(250);
    expect(rival.apply("border_dispute")).toEqual({ status: "success" });
    rival.controller.stop();
  });

  test("nuke_strike waits until the streamer can survive one", () => {
    const small = harness({ crowdControl: true, tiles: 2_800 });
    expect(small.apply("nuke_strike").status).toBe("failTemporary");
    small.controller.stop();

    const big = harness({ crowdControl: true, tiles: 2_900 });
    expect(big.apply("nuke_strike")).toEqual({ status: "success" });
    big.controller.stop();
  });

  test("strikes are refunded while spawn immunity lasts", () => {
    const h = harness({ crowdControl: true, tiles: 6_000 });
    h.setImmunity(true);
    expect(h.apply("nuke_strike").status).toBe("failTemporary");
    expect(h.apply("airstrike").status).toBe("failTemporary");
    h.setImmunity(false);
    expect(h.apply("nuke_strike")).toEqual({ status: "success" });
    h.controller.stop();
  });

  test("berserk is refunded when every neighbour is spawn immune", async () => {
    const h = harness({
      crowdControl: true,
      across: [
        { land: true, owner: 2 },
        { land: true, owner: 3 },
      ],
      others: [{ smallID: 2 }, { smallID: 3, nation: true }],
    });
    await vi.advanceTimersByTimeAsync(250);
    h.setImmunity(true);
    h.setNationImmunity(true);
    expect(h.apply("berserk").status).toBe("failTemporary");
    h.setNationImmunity(false);
    expect(h.apply("berserk")).toEqual({ status: "success" });
    h.controller.stop();

    const open = harness({
      crowdControl: true,
      across: [{ land: true }, { land: true, owner: 2 }],
      others: [{ smallID: 2 }],
    });
    await vi.advanceTimersByTimeAsync(250);
    open.setImmunity(true);
    expect(open.apply("berserk")).toEqual({ status: "success" });
    open.controller.stop();
  });

  test("cold_feet needs an attack that isn't already retreating", () => {
    const retreating = harness({
      crowdControl: true,
      attacks: [{ retreating: true }],
    });
    expect(retreating.apply("cold_feet").status).toBe("failTemporary");
    retreating.controller.stop();

    const h = harness({
      crowdControl: true,
      attacks: [{ retreating: true }, { retreating: false }],
    });
    expect(h.apply("cold_feet")).toEqual({ status: "success" });
    h.controller.stop();
  });

  test("building effects skip a building marked for deletion", () => {
    const deleting = harness({
      crowdControl: true,
      structures: [{ type: UnitType.City, markedForDeletion: true }],
    });
    expect(deleting.apply("earthquake").status).toBe("failTemporary");
    expect(deleting.apply("renovation").status).toBe("failTemporary");
    deleting.controller.stop();

    const h = harness({
      crowdControl: true,
      structures: [{ type: UnitType.City }],
    });
    expect(h.apply("earthquake")).toEqual({ status: "success" });
    expect(h.apply("renovation")).toEqual({ status: "success" });
    h.controller.stop();
  });

  test("quarter effects need at least four to take a quarter of", () => {
    const h = harness({
      crowdControl: true,
      gold: 3n,
      troops: 3,
      others: [{ smallID: 2, gold: 3n }],
    });
    expect(h.apply("tax_gold").status).toBe("failTemporary");
    expect(h.apply("plague").status).toBe("failTemporary");
    expect(h.apply("robin_hood").status).toBe("failTemporary");
    h.controller.stop();

    const rich = harness({
      crowdControl: true,
      gold: 4n,
      troops: 4,
      others: [{ smallID: 2, gold: 4n }],
    });
    expect(rich.apply("tax_gold")).toEqual({ status: "success" });
    expect(rich.apply("plague")).toEqual({ status: "success" });
    expect(rich.apply("robin_hood")).toEqual({ status: "success" });
    rich.controller.stop();
  });

  test("troop boosts are refunded at the troop cap", () => {
    const h = harness({ crowdControl: true, troops: 100_000 });
    expect(h.apply("reinforcements").status).toBe("failTemporary");
    expect(h.apply("adrenaline").status).toBe("failTemporary");
    h.controller.stop();
  });

  test("relation effects need a nation", () => {
    const none = harness({ crowdControl: true, others: [{ smallID: 2 }] });
    expect(none.apply("charm_offensive").status).toBe("failTemporary");
    expect(none.apply("diplomatic_incident").status).toBe("failTemporary");
    none.controller.stop();

    const h = harness({
      crowdControl: true,
      others: [{ smallID: 2, nation: true }],
    });
    expect(h.apply("charm_offensive")).toEqual({ status: "success" });
    h.controller.stop();
  });

  test("refunds gameplay effects once the game connection is gone", () => {
    const h = harness({ crowdControl: true });
    h.setAcceptsIntents(false);
    expect(h.apply("plague").status).toBe("failTemporary");
    expect(h.apply("blur").status).toBe("timed");
    expect(h.intents).toEqual([]);
    h.controller.stop();
  });

  test("building effects are refunded when the building is disabled", () => {
    const h = harness({
      crowdControl: true,
      disabled: ["City", "Defense Post"],
    });
    expect(h.apply("boomtown").status).toBe("failTemporary");
    expect(h.apply("fortify").status).toBe("failTemporary");
    h.controller.stop();
  });

  test("refuses effects it does not know", () => {
    const h = harness();
    expect(h.apply("explode").status).toBe("failPermanent");
    h.controller.stop();
  });

  test("runs a timed screen effect for the requested time", () => {
    const h = harness();
    expect(h.apply("grayscale", 2)).toEqual({
      status: "timed",
      durationMs: 2_000,
    });
    expect(h.canvas.style.filter).toBe("grayscale(1)");
    expect(h.apply("grayscale").status).toBe("failTemporary");

    vi.advanceTimersByTime(2_250);
    expect(h.canvas.style.filter).toBe("");
    expect(h.reports).toEqual([["grayscale", "timedEnd", undefined]]);
    h.controller.stop();
  });

  test("holds timed effects while the game is paused", () => {
    const h = harness();
    h.apply("blur", 2);
    vi.advanceTimersByTime(1_000);
    h.setPaused(true);
    vi.advanceTimersByTime(5_000);
    expect(h.reports.map((r) => r[1])).toEqual(["timedPause"]);
    expect(h.canvas.style.filter).toBe("blur(4px)");
    expect(h.apply("grayscale").status).toBe("failTemporary");

    h.setPaused(false);
    vi.advanceTimersByTime(1_500);
    expect(h.reports.map((r) => r[1])).toEqual([
      "timedPause",
      "timedResume",
      "timedEnd",
    ]);
    h.controller.stop();
  });

  test("a streamer cancel ends the effect without reporting back", () => {
    const h = harness();
    h.apply("invert_colors", 20);
    h.handler()!.cancel("invert_colors");
    expect(h.canvas.style.filter).toBe("");
    expect(h.reports).toEqual([]);
    h.controller.stop();
  });

  test("stopping the game ends running effects", () => {
    const h = harness();
    h.apply("blur", 20);
    h.controller.stop();
    expect(h.reports).toEqual([["blur", "timedEnd", undefined]]);
    expect(h.handler()).toBeNull();
    expect(h.canvas.style.filter).toBe("");
  });

  test("zoom_out recentres the camera at once", () => {
    const h = harness();
    expect(h.apply("zoom_out")).toEqual({ status: "success" });
    expect(h.transform.centerAll).toHaveBeenCalled();
    h.controller.stop();
  });
});
