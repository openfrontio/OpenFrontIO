import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { EventBus } from "@openfront/shared/EventBus";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  BuildPreviewController,
  samThreatensNukePreview,
  shouldPreserveGhostAfterBuild,
} from "../../../src/client/controllers/BuildPreviewController";
import {
  ConfirmGhostStructureEvent,
  MouseMoveEvent,
  MouseUpEvent,
  TouchGhostPlacementDragStartEvent,
  TouchGhostPlacementEvent,
  TouchGhostPlacementMoveEvent,
  TouchGhostPlacementSelectEvent,
  ToggleStructureEvent,
} from "../../../src/client/InputHandler";
import {
  BuildUnitIntentEvent,
  SendUpgradeStructureIntentEvent,
} from "../../../src/client/Transport";

describe("BuildPreviewController ghost preservation (locked nuke / Enter confirm)", () => {
  describe("shouldPreserveGhostAfterBuild", () => {
    test("returns true for AtomBomb so ghost is not cleared after placement", () => {
      expect(shouldPreserveGhostAfterBuild(UnitType.AtomBomb)).toBe(true);
    });

    test("returns true for HydrogenBomb so ghost is not cleared after placement", () => {
      expect(shouldPreserveGhostAfterBuild(UnitType.HydrogenBomb)).toBe(true);
    });

    test("returns false for City so ghost is cleared after placement", () => {
      expect(shouldPreserveGhostAfterBuild(UnitType.City)).toBe(false);
    });

    test("returns false for Factory so ghost is cleared after placement", () => {
      expect(shouldPreserveGhostAfterBuild(UnitType.Factory)).toBe(false);
    });

    test("returns false for other buildable types (Port, DefensePost, MissileSilo, SAMLauncher, Warship, MIRV)", () => {
      expect(shouldPreserveGhostAfterBuild(UnitType.Port)).toBe(false);
      expect(shouldPreserveGhostAfterBuild(UnitType.DefensePost)).toBe(false);
      expect(shouldPreserveGhostAfterBuild(UnitType.MissileSilo)).toBe(false);
      expect(shouldPreserveGhostAfterBuild(UnitType.SAMLauncher)).toBe(false);
      expect(shouldPreserveGhostAfterBuild(UnitType.Warship)).toBe(false);
      expect(shouldPreserveGhostAfterBuild(UnitType.MIRV)).toBe(false);
    });
  });
});

describe("samThreatensNukePreview (nuke trajectory threat set, #4226)", () => {
  const teammates = new Set([7, 8]);
  const allies = new Set([2, 3]);

  test("non-friendly SAM threatens the trajectory", () => {
    expect(samThreatensNukePreview(5, teammates, allies, new Set())).toBe(true);
  });

  test("allied SAM does not threaten when the strike breaks no alliance", () => {
    expect(samThreatensNukePreview(2, teammates, allies, new Set())).toBe(
      false,
    );
  });

  test("would-be-betrayed ally's SAM threatens (alliance breaks at launch)", () => {
    expect(samThreatensNukePreview(2, teammates, allies, new Set([2]))).toBe(
      true,
    );
  });

  test("other allies' SAMs still excluded when a different ally is betrayed", () => {
    expect(samThreatensNukePreview(3, teammates, allies, new Set([2]))).toBe(
      false,
    );
  });

  test("teammate SAM does not threaten the trajectory", () => {
    expect(samThreatensNukePreview(7, teammates, new Set(), new Set())).toBe(
      false,
    );
  });

  test("teammate SAM stays excluded even if listed as betrayed (a strike never breaks a team)", () => {
    expect(
      samThreatensNukePreview(7, teammates, new Set([7]), new Set([7])),
    ).toBe(false);
  });
});

describe("BuildPreviewController nuke range warning", () => {
  // Each ally owns a structure inside the blast, so the strike breaks every
  // alliance; the warning level depends on whether that marks us a traitor.
  function checkRangeWarning(
    allies: { isTraitor: boolean; isDisconnected: boolean }[],
  ) {
    const allyPlayers = allies.map((ally, i) => ({
      smallID: () => i + 2,
      isPlayer: () => true,
      isTraitor: () => ally.isTraitor,
      isDisconnected: () => ally.isDisconnected,
    }));
    const game = {
      myPlayer: () => ({ smallID: () => 1, allies: () => allyPlayers }),
      config: () => ({
        nukeMagnitudes: () => ({ inner: 1, outer: 2 }),
        nukeAllianceBreakThreshold: () => 0,
      }),
      anyUnitNearby: (
        _tile: number,
        _radius: number,
        _types: unknown,
        predicate: (unit: unknown) => boolean,
      ) => allyPlayers.some((owner) => predicate({ owner: () => owner })),
      circleSearch: () => {},
      forEachTileInCircle: () => {},
    };
    const controller = new BuildPreviewController(
      game as any,
      new EventBus(),
      { ghostStructure: UnitType.AtomBomb } as any,
      {} as any,
      {} as any,
      {} as any,
    ) as any;
    controller.ghostUnit = { buildableUnit: { type: UnitType.AtomBomb } };
    return controller.checkRangeWarning(0);
  }

  const loyal = { isTraitor: false, isDisconnected: false };
  const traitor = { isTraitor: true, isDisconnected: false };
  const disconnected = { isTraitor: false, isDisconnected: true };

  test("no warning when no ally is hit", () => {
    expect(checkRangeWarning([])).toBe("none");
  });

  test("betraying a connected, non-traitor ally marks us a traitor", () => {
    expect(checkRangeWarning([loyal])).toBe("traitor");
  });

  test("hitting a traitor ally only breaks the alliance", () => {
    expect(checkRangeWarning([traitor])).toBe("breaksAlliance");
  });

  test("hitting a disconnected ally only breaks the alliance", () => {
    expect(checkRangeWarning([disconnected])).toBe("breaksAlliance");
  });

  test("the traitor mark wins when both kinds of ally are hit", () => {
    expect(checkRangeWarning([traitor, loyal])).toBe("traitor");
  });
});

describe("BuildPreviewController MIRV betrayal confirmation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Tiles 0-9 start with ally 2, 10-19 with ally 3, 20-29 with an enemy, the
  // rest with nobody.
  function makeController() {
    const mkPlayer = (id: number) => ({
      smallID: () => id,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    });
    const players = new Map([
      [2, mkPlayer(2)],
      [3, mkPlayer(3)],
      [4, mkPlayer(4)],
    ]);
    const nobody = { isPlayer: () => false };
    const owners = new Map<number, number>();
    const ownerID = (tile: number) =>
      owners.get(tile) ?? (tile < 10 ? 2 : tile < 20 ? 3 : tile < 30 ? 4 : 0);
    const width = 10;
    const game = {
      myPlayer: () => ({
        smallID: () => 1,
        isAlive: () => true,
        gold: () => 100n,
        units: () => [],
        alliances: () => [],
        isAlliedWith: (p: { smallID: () => number }) => p.smallID() !== 4,
      }),
      owner: (tile: number) => players.get(ownerID(tile)) ?? nobody,
      isImpassable: () => false,
      isValidCoord: (x: number, y: number) =>
        x >= 0 && y >= 0 && x < width && y < width,
      ref: (x: number, y: number) => y * width + x,
      x: (t: number) => t % width,
      y: (t: number) => Math.floor(t / width),
    };
    let world = { x: 0, y: 0 };
    const eventBus = new EventBus();
    const emitted: unknown[] = [];
    vi.spyOn(eventBus, "emit").mockImplementation((e) => {
      emitted.push(e);
    });
    const controller = new BuildPreviewController(
      game as any,
      eventBus,
      { ghostStructure: UnitType.MIRV } as any,
      { screenToWorldCoordinates: () => world } as any,
      { updateGhostPreview: () => {}, updateNukeTrajectory: () => {} } as any,
      { nukeAllianceSafetyDuration: () => 0 } as any,
    ) as any;
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const showWarning = (tile: number, warning = "traitor") =>
      controller.recordRenderedWarningState(
        { ghostType: UnitType.MIRV, rangeWarning: warning },
        tile,
      );
    const click = (tile: number) =>
      controller.computeClickAllowBetrayal(UnitType.MIRV, tile, 0, 0);
    return {
      controller,
      emitted,
      showWarning,
      click,
      advance: (ms: number) => {
        now += ms;
      },
      setFrameMs: (ms: number) => {
        controller.lastFrameMs = ms;
      },
      setOwner: (tile: number, id: number) => owners.set(tile, id),
      pointAt: (tile: number) => {
        world = { x: game.x(tile), y: game.y(tile) };
      },
    };
  }

  test("a click with no warning ever shown is not confirmed", () => {
    const { click } = makeController();
    expect(click(1)).toBe(false);
  });

  test("a click right after the warning was shown on the same tile is confirmed", () => {
    const { showWarning, click } = makeController();
    showWarning(1);
    expect(click(1)).toBe(true);
  });

  test("a click on another tile of the same ally is confirmed, however far the cursor moved", () => {
    const { showWarning, click } = makeController();
    showWarning(1);
    expect(click(8)).toBe(true);
  });

  test("a cursor drifting off the ally's land keeps the confirmation for a moment", () => {
    const { showWarning, click, advance } = makeController();
    showWarning(1);
    showWarning(35, "none");
    advance(100);
    expect(click(2)).toBe(true);
  });

  test("moving onto an enemy forgets the warning, even if the ally's border reaches the cursor", () => {
    const { showWarning, click, advance, setOwner } = makeController();
    showWarning(1);
    showWarning(21, "none");
    advance(50);
    setOwner(21, 2);
    expect(click(21)).toBe(false);
  });

  test.each([
    [21, false],
    [35, true],
  ])(
    "crossing tile %i between two frames keeps the confirmation: %s",
    (crossed, kept) => {
      const { controller, showWarning, click, pointAt } = makeController();
      controller.ghostUnit = {
        buildableUnit: { type: UnitType.MIRV, canBuild: 5, canUpgrade: false },
      };
      controller.renderGhost = () => {};
      showWarning(1);
      pointAt(crossed);
      controller.moveGhost(new MouseMoveEvent(0, 0));
      pointAt(8);
      controller.moveGhost(new MouseMoveEvent(0, 0));
      expect(click(8)).toBe(kept);
    },
  );

  test("the confirmation expires", () => {
    const { showWarning, click, advance } = makeController();
    showWarning(1);
    advance(300);
    expect(click(1)).toBe(false);
  });

  test("slow frames stretch the window", () => {
    const { showWarning, click, advance, setFrameMs } = makeController();
    setFrameMs(200);
    showWarning(1);
    advance(500);
    expect(click(1)).toBe(true);
    advance(200);
    expect(click(1)).toBe(false);
  });

  test("a slow frame after the warning doesn't stretch its window", () => {
    const { showWarning, click, advance, setFrameMs } = makeController();
    setFrameMs(16);
    showWarning(1);
    advance(500);
    setFrameMs(250);
    expect(click(1)).toBe(false);
  });

  test("a different ally than the one warned is not confirmed", () => {
    const { showWarning, click } = makeController();
    showWarning(1);
    expect(click(11)).toBe(false);
  });

  test("a warning for one ally never confirms a click on a non-ally", () => {
    const { showWarning, click } = makeController();
    showWarning(1);
    expect(click(21)).toBe(false);
  });

  test("a warning is not remembered when none was shown", () => {
    const { showWarning, click } = makeController();
    showWarning(1, "none");
    expect(click(1)).toBe(false);
  });

  test("moving onto an ally and clicking in the same frame is not confirmed", () => {
    const { showWarning, click } = makeController();
    showWarning(35, "none");
    expect(click(1)).toBe(false);
  });

  test.each([
    [true, 1],
    [false, 0],
  ])(
    "a confirmed click sends the launch with allowBetrayal (warning seen: %s)",
    (seen, warnedTile) => {
      const { controller, emitted, showWarning, pointAt } = makeController();
      controller.ghostUnit = {
        buildableUnit: { type: UnitType.MIRV, canBuild: 5, canUpgrade: false },
      };
      controller.ghostResolved = true;
      controller.resolvedGhostTile = 8;
      if (seen) showWarning(warnedTile);
      pointAt(8);
      controller.requestConfirmStructure(new MouseUpEvent(0, 0));
      const intent = emitted.find((e) => e instanceof BuildUnitIntentEvent) as
        | BuildUnitIntentEvent
        | undefined;
      expect(intent?.tile).toBe(8);
      expect(intent?.allowBetrayal).toBe(seen);
    },
  );
});

describe("BuildPreviewController confirm with the pointer off the map", () => {
  function makeController(worldX: number, worldY: number, snap = false) {
    const width = 10;
    const height = 10;
    const game = {
      isImpassable: () => false,
      isValidCoord: (x: number, y: number) =>
        x >= 0 && y >= 0 && x < width && y < height,
      ref: (x: number, y: number) => {
        if (x < 0 || y < 0 || x >= width || y >= height) {
          throw new Error(`Invalid coordinates: ${x},${y}`);
        }
        return y * width + x;
      },
      myPlayer: () => ({
        gold: () => 100n,
        smallID: () => 1,
        isAlive: () => true,
        units: () => [],
      }),
      x: (t: number) => t % width,
      y: (t: number) => Math.floor(t / width),
    };
    const transformHandler = {
      screenToWorldCoordinates: () => ({ x: worldX, y: worldY }),
    };
    const userSettings = {
      nukeAllianceSafetyDuration: () => 0,
      cursorCostLabel: () => false,
      snapBuildPreview: () => snap,
    };
    const eventBus = new EventBus();
    const emitted: unknown[] = [];
    vi.spyOn(eventBus, "emit").mockImplementation((e) => {
      emitted.push(e);
    });
    const controller = new BuildPreviewController(
      game as any,
      eventBus,
      { ghostStructure: UnitType.City } as any,
      transformHandler as any,
      { updateGhostPreview: () => {}, updateNukeTrajectory: () => {} } as any,
      userSettings as any,
    );
    (controller as any).ghostUnit = {
      buildableUnit: { type: UnitType.City, canBuild: 1, canUpgrade: false },
    };
    (controller as any).ghostResolved = true;
    (controller as any).resolvedGhostTile = worldY * width + worldX;
    return { controller, emitted };
  }

  test.each([UnitType.City, UnitType.Port, UnitType.Warship])(
    "snapped preview for %s",
    (type) => {
      const { controller } = makeController(3, 4, true);
      const buildable = (controller as any).ghostUnit.buildableUnit;
      Object.assign(buildable, { type, canBuild: 0, cost: 1n });
      const data = (controller as any).buildGhostPreviewData(43, "none");
      const position = type === UnitType.Warship ? [3, 4] : [0, 0];
      expect([data.tileX, data.tileY]).toEqual(position);
      expect([data.radiusTileX, data.radiusTileY]).toEqual(position);
      expect(data.snapToPlacement).toBe(type !== UnitType.Warship);
    },
  );

  test("preview stays under the cursor when snapping is off", () => {
    const { controller } = makeController(3, 4);
    const buildable = (controller as any).ghostUnit.buildableUnit;
    Object.assign(buildable, { type: UnitType.City, canBuild: 0, cost: 1n });
    const data = (controller as any).buildGhostPreviewData(43, "none");
    expect([data.tileX, data.tileY]).toEqual([3, 4]);
    expect([data.radiusTileX, data.radiusTileY]).toEqual([3, 4]);
    expect(data.snapToPlacement).toBe(false);
  });

  test.each([false, true])(
    "rail preview follows effective build mode (held: %s)",
    (held) => {
      const { controller } = makeController(3, 4);
      const c = controller as any;
      c.game.unit = () => ({ tile: () => 21 });
      c.uiState.preventStacking = held;
      const rails = {
        ghostRailPaths: [[1, 2, 3]],
        overlappingRailroads: [4, 5],
      };
      Object.assign(c.ghostUnit.buildableUnit, rails, {
        canUpgrade: 7,
        cost: 1n,
      });
      const preview = c.buildGhostPreviewData(43, "none");
      expect(preview.ghostRailPaths).toEqual(held ? rails.ghostRailPaths : []);
      expect(preview.overlappingRailroads).toEqual(
        held ? rails.overlappingRailroads : [],
      );
      expect(preview.canUpgrade).toBe(!held);
      expect(c.ghostUnit.buildableUnit.canUpgrade).toBe(7);
    },
  );

  test("a click on an invalid held preview keeps the tool and queues no build", () => {
    const { controller, emitted } = makeController(3, 4);
    const c = controller as any;
    c.uiState.preventStacking = true;
    c.ghostResolved = true;
    Object.assign(c.ghostUnit.buildableUnit, {
      canBuild: false,
      canUpgrade: 7,
    });
    expect(c.isGhostReadyForConfirm()).toBe(false);
    c.requestConfirmStructure(new MouseUpEvent(0, 0));
    expect(emitted).toEqual([]);
    expect(c.uiState.ghostStructure).toBe(UnitType.City);
    expect(c.ghostUnit).not.toBeNull();
    expect(c.pendingConfirmations).toHaveLength(0);
    c.createStructure(43);
    expect(c.ghostUnit).not.toBeNull();
    c.uiState.preventStacking = false;
    expect(c.isGhostReadyForConfirm()).toBe(true);
  });

  test("valid spawn tile zero builds while upgrading is prevented", () => {
    const { controller, emitted } = makeController(0, 0);
    const c = controller as any;
    c.uiState.preventStacking = true;
    Object.assign(c.ghostUnit.buildableUnit, { canBuild: 0, canUpgrade: 7 });
    c.requestConfirmStructure(new MouseUpEvent(0, 0));
    expect(emitted[0]).toBeInstanceOf(BuildUnitIntentEvent);
    expect((emitted[0] as BuildUnitIntentEvent).tile).toBe(0);
  });

  test("held placement uses the single-build cost rather than bulk upgrades", () => {
    const { controller } = makeController(3, 4);
    const c = controller as any;
    c.uiState.preventStacking = true;
    c.uiState.upgradeMultiplier = 5;
    Object.assign(c.ghostUnit.buildableUnit, {
      canUpgrade: 7,
      cost: 2n,
      upgradeCosts: [20n],
    });
    const preview = c.buildGhostPreviewData(43, "none");
    expect(preview.cost).toBe(2);
    expect(preview.multiplier).toBe(1);
  });

  test.each([1, 5, 50])(
    "keeps the build selection only after a bulk upgrade (x%s)",
    (amount) => {
      const { controller, emitted } = makeController(3, 4);
      const c = controller as any;
      c.uiState.upgradeMultiplier = amount;
      Object.assign(c.ghostUnit.buildableUnit, {
        canBuild: false,
        canUpgrade: 7,
      });
      c.requestConfirmStructure(new MouseUpEvent(0, 0));
      const upgrade = emitted.find(
        (e) => e instanceof SendUpgradeStructureIntentEvent,
      ) as SendUpgradeStructureIntentEvent | undefined;
      expect(upgrade).toMatchObject({ unitId: 7, amount });
      expect(c.uiState.ghostStructure).toBe(amount > 1 ? UnitType.City : null);
      expect(c.uiState.upgradeMultiplier).toBe(amount);
    },
  );

  test("a queued bulk upgrade sends the multiplier captured at click time", async () => {
    const { controller, emitted } = makeController(3, 4);
    const c = controller as any;
    const buildables = vi
      .fn()
      .mockResolvedValue([
        { type: UnitType.City, canBuild: false, canUpgrade: 7 },
      ]);
    c.game.myPlayer = () => ({
      buildables,
      isAlive: () => true,
      units: () => [],
    });
    c.ghostResolved = false;
    c.uiState.upgradeMultiplier = 5;
    Object.assign(c.ghostUnit.buildableUnit, {
      canBuild: false,
      canUpgrade: 7,
    });
    c.requestConfirmStructure(new MouseUpEvent(0, 0));
    c.uiState.upgradeMultiplier = 50;
    await new Promise((resolve) => setTimeout(resolve, 0));
    const upgrade = emitted.find(
      (e) => e instanceof SendUpgradeStructureIntentEvent,
    ) as SendUpgradeStructureIntentEvent | undefined;
    expect(upgrade?.amount).toBe(5);
    expect(c.uiState.ghostStructure).toBe(UnitType.City);
  });

  test("a pending confirmation on an invalid held tile keeps the tool", async () => {
    const { controller, emitted } = makeController(3, 4);
    const c = controller as any;
    c.uiState.preventStacking = true;
    c.ghostResolved = false;
    Object.assign(c.ghostUnit.buildableUnit, {
      canBuild: false,
      canUpgrade: false,
    });
    const buildables = vi
      .fn()
      .mockResolvedValue([
        { type: UnitType.City, canBuild: false, canUpgrade: 7 },
      ]);
    c.game.myPlayer = () => ({
      buildables,
      isAlive: () => true,
      units: () => [],
    });
    c.requestConfirmStructure(new MouseUpEvent(0, 0));
    expect(c.pendingConfirmations).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(c.pendingConfirmations).toHaveLength(0);
    expect(c.uiState.ghostStructure).toBe(UnitType.City);
    expect(c.ghostUnit).not.toBeNull();
    expect(emitted).toEqual([]);
  });

  test("a click on a new tile waits for that tile even if the pointer or camera moves", async () => {
    const { controller, emitted } = makeController(3, 4);
    const c = controller as any;
    const pending: ((units: unknown[]) => void)[] = [];
    const buildables = vi.fn(
      () => new Promise((resolve) => pending.push(resolve)),
    );
    c.game.myPlayer = () => ({
      buildables,
      isAlive: () => true,
      units: () => [],
    });
    const coordinates = vi.fn().mockReturnValue({ x: 3, y: 4 });
    c.transformHandler.screenToWorldCoordinates = coordinates;
    vi.spyOn(c, "emitGhostPreview").mockImplementation(() => {});
    c.ghostUnit.buildableUnit.canBuild = false;
    c.lastGhostQueryAt = -Infinity;
    c.renderGhost(); // The old hover query is still in flight for tile 43.
    coordinates.mockReturnValue({ x: 5, y: 4 });
    c.requestConfirmStructure(new MouseUpEvent(0, 0));
    expect(c.pendingConfirmations).toHaveLength(1);
    expect(c.pendingConfirmations[0]).toEqual({
      tile: 45,
      ghostType: UnitType.City,
      preventStacking: false,
      ghostGeneration: c.ghostGeneration,
      endsPlacement: false,
      upgradeMultiplier: 1,
    });
    expect(buildables).toHaveBeenNthCalledWith(1, 43, [UnitType.City], false);
    expect(buildables).toHaveBeenNthCalledWith(2, 45, [UnitType.City], false);
    expect(emitted).toEqual([]);
    coordinates.mockReturnValue({ x: 8, y: 8 }); // Move away before either reply.
    pending[0]([{ type: UnitType.City, canBuild: false, canUpgrade: false }]);
    await Promise.resolve();
    expect(emitted).toEqual([]);
    pending[1]([{ type: UnitType.City, canBuild: 45, canUpgrade: false }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const intents = emitted.filter(
      (event): event is BuildUnitIntentEvent =>
        event instanceof BuildUnitIntentEvent,
    );
    expect(intents).toHaveLength(1);
    expect(intents[0].tile).toBe(45);
    expect(c.pendingConfirmations).toHaveLength(0);
  });

  test.each([false, true])(
    "a queued click keeps its hold mode after key release (held: %s)",
    async (held) => {
      const { controller, emitted } = makeController(3, 4);
      const c = controller as any;
      let reply: (units: unknown[]) => void = () => {};
      c.game.myPlayer = () => ({
        isAlive: () => true,
        units: () => [],
        buildables: () =>
          new Promise((resolve) => {
            reply = resolve;
          }),
      });
      c.uiState.preventStacking = held;
      c.ghostResolved = false;
      vi.spyOn(c, "emitGhostPreview").mockImplementation(() => {});
      c.requestConfirmStructure(new MouseUpEvent(0, 0));
      c.uiState.preventStacking = !held;
      reply([{ type: UnitType.City, canBuild: 43, canUpgrade: 7 }]);
      await Promise.resolve();
      const intents = emitted.filter(
        (event): event is BuildUnitIntentEvent =>
          event instanceof BuildUnitIntentEvent,
      );
      expect(intents).toHaveLength(held ? 1 : 0);
    },
  );

  test("a hold change during a hover request immediately requeries rail metadata", async () => {
    const { controller } = makeController(3, 4);
    const c = controller as any;
    let reply: (units: unknown[]) => void = () => {};
    const fresh = {
      type: UnitType.City,
      canBuild: 43,
      canUpgrade: 7,
      ghostRailPaths: [[43, 44]],
    };
    const buildables = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            reply = resolve;
          }),
      )
      .mockResolvedValue([fresh]);
    c.game.myPlayer = () => ({
      buildables,
      isAlive: () => true,
      units: () => [],
    });
    vi.spyOn(c, "emitGhostPreview").mockImplementation(() => {});
    c.renderGhost();
    c.uiState.preventStacking = true;
    reply([
      { type: UnitType.City, canBuild: 43, canUpgrade: 7, ghostRailPaths: [] },
    ]);
    await Promise.resolve();
    expect(buildables).toHaveBeenNthCalledWith(1, 43, [UnitType.City], false);
    expect(buildables).toHaveBeenNthCalledWith(2, 43, [UnitType.City], true);
    await Promise.resolve();
    expect(c.ghostUnit.buildableUnit.ghostRailPaths).toEqual([[43, 44]]);
  });

  test("clearing the ghost before confirmation validation cannot build", async () => {
    const { controller, emitted } = makeController(3, 4);
    const c = controller as any;
    let reply: (units: unknown[]) => void = () => {};
    const buildables = vi.fn(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    );
    c.game.myPlayer = () => ({
      buildables,
      isAlive: () => true,
      units: () => [],
    });
    c.ghostResolved = false;
    c.requestConfirmStructure(new MouseUpEvent(0, 0));
    c.uiState.ghostStructure = null; // Escape arrives before the next tick.
    reply([{ type: UnitType.City, canBuild: 43, canUpgrade: false }]);
    await Promise.resolve();
    expect(c.ghostUnit).toBeNull();
    expect(c.pendingConfirmations).toHaveLength(0);
    expect(
      emitted.filter((event) => event instanceof BuildUnitIntentEvent),
    ).toEqual([]);
    expect(emitted).toEqual([
      expect.objectContaining({ structureTypes: null }),
    ]);
  });

  test("renderGhost requests rails without flooding a slow worker or reviving canceled ghosts", async () => {
    const { controller } = makeController(3, 4);
    const c = controller as any;
    const pending: ((units: unknown[]) => void)[] = [];
    const buildables = vi.fn(
      () => new Promise((resolve) => pending.push(resolve)),
    );
    c.game.myPlayer = () => ({
      gold: () => 100n,
      smallID: () => 1,
      isAlive: () => true,
      units: () => [],
      buildables,
    });
    c.game.isImpassable = () => false;
    c.uiState.preventStacking = true;
    const preview = vi
      .spyOn(c, "emitGhostPreview")
      .mockImplementation(() => {});
    c.lastGhostQueryAt = -Infinity;
    c.renderGhost();
    expect(buildables).toHaveBeenLastCalledWith(43, [UnitType.City], true);
    c.lastGhostQueryAt = -Infinity;
    c.renderGhost();
    expect(buildables).toHaveBeenCalledTimes(1);
    pending[0]([{ type: UnitType.City, canBuild: 2, canUpgrade: 7 }]);
    await Promise.resolve();
    expect(c.ghostUnit.buildableUnit.canBuild).toBe(2);
    expect(preview).toHaveBeenCalledTimes(1);
    c.uiState.preventStacking = false;
    c.lastGhostQueryAt = -Infinity;
    c.renderGhost();
    expect(buildables).toHaveBeenLastCalledWith(43, [UnitType.City], false);
    c.clearGhostStructure();
    c.createGhostStructure(UnitType.Factory);
    pending[1]([{ type: UnitType.City, canBuild: 3, canUpgrade: 7 }]);
    await Promise.resolve();
    expect(c.ghostUnit.buildableUnit.type).toBe(UnitType.Factory);
    expect(c.ghostResolved).toBe(false);
    expect(preview).toHaveBeenCalledTimes(1);
  });

  test("does not throw or emit a build intent when released off the map edge", () => {
    const { controller, emitted } = makeController(-1, 4);
    expect(() =>
      (controller as any).requestConfirmStructure(new MouseUpEvent(0, 0)),
    ).not.toThrow();
    expect(emitted.some((e) => e instanceof BuildUnitIntentEvent)).toBe(false);
  });

  test("emits a build intent when released on the map", () => {
    const { controller, emitted } = makeController(3, 4);
    (controller as any).requestConfirmStructure(new MouseUpEvent(0, 0));
    const intent = emitted.find((e) => e instanceof BuildUnitIntentEvent) as
      | BuildUnitIntentEvent
      | undefined;
    expect(intent?.tile).toBe(43);
  });
  test.each([true, false])("prevent stacking held: %s", (held) => {
    const { controller, emitted } = makeController(3, 4);
    const c = controller as any;
    c.uiState.preventStacking = held;
    c.ghostUnit.buildableUnit.canUpgrade = 7;
    c.requestConfirmStructure(new MouseUpEvent(0, 0));
    expect(emitted[0] instanceof BuildUnitIntentEvent).toBe(held);
  });
});

describe("BuildPreviewController idle diffing optimization", () => {
  function createTestFixture(initialWorldX = 5, initialWorldY = 5) {
    let currentX = initialWorldX;
    let currentY = initialWorldY;

    const mockSilos: any[] = [];
    const mockSams: any[] = [];
    const mockPlayers: any[] = [];
    let playerGold = 100n;

    const mockMyPlayer = {
      gold: () => playerGold,
      smallID: () => 1,
      isAlive: () => true,
      readyMissileCount: () => 5,
      units: (type: UnitType) => {
        if (type === UnitType.MissileSilo) return mockSilos;
        return [];
      },
      allies: () => [],
      isOnSameTeam: () => false,
    };

    const game = {
      isValidCoord: (x: number, y: number) =>
        x >= 0 && y >= 0 && x < 20 && y < 20,
      ref: (x: number, y: number) => y * 20 + x,
      x: (t: number) => t % 20,
      y: (t: number) => Math.floor(t / 20),
      height: () => 20,
      manhattanDist: (a: number, b: number) =>
        Math.abs((a % 20) - (b % 20)) +
        Math.abs(Math.floor(a / 20) - Math.floor(b / 20)),
      ticks: () => 0,
      isImpassable: (_tile: number) => false,
      myPlayer: () => mockMyPlayer,
      players: () => mockPlayers,
      units: (type: UnitType) => {
        if (type === UnitType.SAMLauncher) return mockSams;
        if (type === UnitType.MissileSilo) return mockSilos;
        return [];
      },
      config: () => ({
        samRange: (_lvl: number) => 10,
        nukeSpeed: (_type: UnitType) => 10,
        nukeMagnitudes: (_type: UnitType) => ({ inner: 5, outer: 10 }),
        nukeAllianceBreakThreshold: () => 100,
        trainStationMaxRange: () => 10,
        defensePostRange: () => 10,
      }),
    };

    const transformHandler = {
      screenToWorldCoordinates: () => ({
        x: Math.floor(currentX),
        y: Math.floor(currentY),
      }),
      screenToWorldCoordinatesFloat: () => ({ x: currentX, y: currentY }),
    };

    const updateGhostPreview = vi.fn();
    const updateNukeTrajectory = vi.fn();
    const view = {
      updateGhostPreview,
      updateNukeTrajectory,
    };

    const uiState: any = {
      ghostStructure: UnitType.AtomBomb,
      rocketDirectionUp: true,
      upgradeMultiplier: 1,
    };

    const userSettings: any = {
      nukeAllianceSafetyDuration: () => 0,
      cursorCostLabel: () => true,
      snapBuildPreview: () => false,
    };

    const eventBus = new EventBus();
    const controller = new BuildPreviewController(
      game as any,
      eventBus,
      uiState,
      transformHandler as any,
      view as any,
      userSettings,
    );

    (controller as any).ghostUnit = {
      buildableUnit: {
        type: UnitType.AtomBomb,
        canBuild: 100,
        canUpgrade: false,
        cost: 10n,
        overlappingRailroads: [],
        ghostRailPaths: [],
      },
    };

    return {
      controller,
      view,
      updateGhostPreview,
      updateNukeTrajectory,
      mockSilos,
      mockSams,
      mockMyPlayer,
      setPlayerGold: (g: bigint) => {
        playerGold = g;
      },
      setCoords: (x: number, y: number) => {
        currentX = x;
        currentY = y;
      },
      stepFrame: () => {
        (controller as any).cursorLoop();
      },
    };
  }

  test("buildGhostPreviewData preserves object reference when underlying data matches", () => {
    const { controller, setPlayerGold } = createTestFixture();

    const data1 = (controller as any).buildGhostPreviewData(100, "none");
    (controller as any).lastGhostData = data1;

    // Second call with identical data should return exact same object reference
    const data2 = (controller as any).buildGhostPreviewData(100, "none");
    expect(data2).toBe(data1);

    // Call after state change (gold dropped below cost) should return new object reference
    setPlayerGold(5n);
    const data3 = (controller as any).buildGhostPreviewData(100, "none");
    expect(data3).not.toBe(data1);
    expect(data3.canAfford).toBe(false);
  });

  test("hovering over water does not set ghost preview to null", () => {
    const { controller } = createTestFixture();
    // In OpenFront, water is a valid tile where isImpassable is false
    const waterTile = 100;
    const data = (controller as any).buildGhostPreviewData(waterTile, "none");
    expect(data).not.toBeNull();
    expect(data.tileX).toBe(0);
    expect(data.tileY).toBe(5);
  });

  test("updateNukeTrajectoryPreview performs O(N) search and preserves reference when inputs match", () => {
    const { controller, mockSilos, mockSams } = createTestFixture();

    // Setup candidate silos:
    // Silo 0: active, at tile 0 (x=0, y=0). Distance to target tile 100 (x=0, y=5) is 5.
    mockSilos.push({
      isActive: () => true,
      isInCooldown: () => false,
      isUnderConstruction: () => false,
      lastDeparture: () => 0,
      tile: () => 0,
    });
    // Silo 1: active, at tile 19 (x=19, y=0). Distance is 19 + 5 = 24.
    mockSilos.push({
      isActive: () => true,
      isInCooldown: () => false,
      isUnderConstruction: () => false,
      lastDeparture: () => 0,
      tile: () => 19,
    });
    // Silo 2: at tile 100 (dist 0), but in cooldown -> must be ignored!
    mockSilos.push({
      isActive: () => true,
      isInCooldown: () => true,
      isUnderConstruction: () => false,
      lastDeparture: () => 0,
      tile: () => 100,
    });
    // Silo 3: at tile 100 (dist 0), but inactive -> must be ignored!
    mockSilos.push({
      isActive: () => false,
      isInCooldown: () => false,
      isUnderConstruction: () => false,
      lastDeparture: () => 0,
      tile: () => 100,
    });

    (controller as any).updateNukeTrajectoryPreview(100);
    const traj1 = (controller as any).nukeTrajectoryStatic;
    expect(traj1).not.toBeNull();
    expect(traj1.srcX).toBe(0);
    expect(traj1.srcY).toBe(0);
    expect(traj1.sams).toHaveLength(0);

    // Call again with same target tile -> reference preserved!
    (controller as any).updateNukeTrajectoryPreview(100);
    const traj2 = (controller as any).nukeTrajectoryStatic;
    expect(traj2).toBe(traj1);

    // Call with different target tile -> new reference!
    (controller as any).updateNukeTrajectoryPreview(101);
    const traj3 = (controller as any).nukeTrajectoryStatic;
    expect(traj3).not.toBe(traj1);
    expect(traj3.targetTile).toBe(101);

    // Add a threatening SAM launcher
    mockSams.push({
      isActive: () => true,
      owner: () => ({ smallID: () => 99 }),
      tile: () => 50,
      level: () => 1,
    });
    (controller as any).updateNukeTrajectoryPreview(101);
    const traj4 = (controller as any).nukeTrajectoryStatic;
    expect(traj4).not.toBe(traj3);
    expect(traj4.sams).toHaveLength(1);

    // Call again with same SAM and target -> reference preserved!
    (controller as any).updateNukeTrajectoryPreview(101);
    const traj5 = (controller as any).nukeTrajectoryStatic;
    expect(traj5).toBe(traj4);
  });

  test("nuke trajectory preview starts at the silo the next nuke launches from", () => {
    const { controller, mockSilos } = createTestFixture();

    // Silo 0 is 5 tiles from target tile 100 but has 5 launches queued from
    // tick 0: its next nuke waits 5 ticks, worth 50 tiles at speed 10.
    mockSilos.push({
      isActive: () => true,
      isInCooldown: () => false,
      isUnderConstruction: () => false,
      lastDeparture: () => 5,
      tile: () => 0,
    });
    // Silo 1 is idle, 24 tiles away.
    mockSilos.push({
      isActive: () => true,
      isInCooldown: () => false,
      isUnderConstruction: () => false,
      lastDeparture: () => 0,
      tile: () => 19,
    });

    (controller as any).updateNukeTrajectoryPreview(100);
    const traj = (controller as any).nukeTrajectoryStatic;
    expect(traj.srcX).toBe(19);
    expect(traj.srcY).toBe(0);
  });

  test.each([UnitType.AtomBomb, UnitType.HydrogenBomb, UnitType.MIRV])(
    "%s ghost clears when the last missile silo is lost",
    (type) => {
      const f = createTestFixture();
      const c = f.controller as any;
      c.uiState.ghostStructure = type;
      c.ghostUnit.buildableUnit.type = type;
      f.mockSilos.push({});
      c.syncGhostState();
      expect(c.ghostUnit).not.toBeNull();
      f.mockSilos.length = 0;
      c.isQueryInFlight = true;
      f.controller.tick();

      expect(c.ghostUnit).toBeNull();
      expect(c.uiState.ghostStructure).toBeNull();
      expect(f.updateGhostPreview).toHaveBeenLastCalledWith(null);
      expect(f.updateNukeTrajectory).toHaveBeenLastCalledWith(null);
    },
  );

  test("cursorLoop skips calculations and WebGL updates while cursor is idle", () => {
    const {
      controller,
      mockSilos,
      updateGhostPreview,
      updateNukeTrajectory,
      setCoords,
      stepFrame,
    } = createTestFixture(5, 5);

    mockSilos.push({
      isActive: () => true,
      isInCooldown: () => false,
      isUnderConstruction: () => false,
      lastDeparture: () => 0,
      tile: () => 0,
    });

    // Populate initial ghost data and trajectory
    const ghostData = (controller as any).buildGhostPreviewData(100, "none");
    (controller as any).lastGhostData = ghostData;
    (controller as any).updateNukeTrajectoryPreview(100);

    // Frame 1: initial render
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(1);
    expect(updateNukeTrajectory).toHaveBeenCalledTimes(1);

    // Frame 2: mouse stationary (idle) with same data references -> zero dispatches!
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(1);
    expect(updateNukeTrajectory).toHaveBeenCalledTimes(1);

    // Frame 3: mouse still stationary -> still zero dispatches!
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(1);
    expect(updateNukeTrajectory).toHaveBeenCalledTimes(1);

    // Frame 4: mouse moves
    setCoords(5.5, 5.5);
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(2);
    expect(updateNukeTrajectory).toHaveBeenCalledTimes(2);

    // Frame 5: mouse stationary at new position -> idle bypass again
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(2);
    expect(updateNukeTrajectory).toHaveBeenCalledTimes(2);
  });

  test("cursorLoop independently updates ghost when ghost data changes while cursor is idle", () => {
    const {
      controller,
      mockSilos,
      updateGhostPreview,
      updateNukeTrajectory,
      stepFrame,
    } = createTestFixture(5, 5);

    mockSilos.push({
      isActive: () => true,
      isInCooldown: () => false,
      isUnderConstruction: () => false,
      lastDeparture: () => 0,
      tile: () => 0,
    });

    (controller as any).lastGhostData = (
      controller as any
    ).buildGhostPreviewData(100, "none");
    (controller as any).updateNukeTrajectoryPreview(100);

    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(1);
    expect(updateNukeTrajectory).toHaveBeenCalledTimes(1);

    // Update ghost preview data reference (e.g. buildability or cost changed)
    (controller as any).lastGhostData = {
      ...(controller as any).lastGhostData,
      canBuild: false,
    };

    // Step frame while cursor is stationary: ghost updates, trajectory bypassed!
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(2);
    expect(updateNukeTrajectory).toHaveBeenCalledTimes(1);
  });

  test("cursorLoop independently updates trajectory when trajectory data changes while cursor is idle", () => {
    const {
      controller,
      mockSilos,
      mockSams,
      updateGhostPreview,
      updateNukeTrajectory,
      stepFrame,
    } = createTestFixture(5, 5);

    mockSilos.push({
      isActive: () => true,
      isInCooldown: () => false,
      isUnderConstruction: () => false,
      lastDeparture: () => 0,
      tile: () => 0,
    });

    (controller as any).lastGhostData = (
      controller as any
    ).buildGhostPreviewData(100, "none");
    (controller as any).updateNukeTrajectoryPreview(100);

    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(1);
    expect(updateNukeTrajectory).toHaveBeenCalledTimes(1);

    // New SAM appears on tick while cursor is idle
    mockSams.push({
      isActive: () => true,
      owner: () => ({ smallID: () => 42 }),
      tile: () => 25,
      level: () => 1,
    });
    (controller as any).updateNukeTrajectoryPreview(100);

    // Step frame while cursor is stationary: trajectory updates, ghost bypassed!
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(1);
    expect(updateNukeTrajectory).toHaveBeenCalledTimes(2);
  });

  test("cache references are reset when ghost structure is cleared", () => {
    const { controller, mockSilos } = createTestFixture(5, 5);
    mockSilos.push({
      isActive: () => true,
      isInCooldown: () => false,
      isUnderConstruction: () => false,
      lastDeparture: () => 0,
      tile: () => 0,
    });

    (controller as any).lastGhostData = (
      controller as any
    ).buildGhostPreviewData(100, "none");
    (controller as any).updateNukeTrajectoryPreview(100);
    (controller as any).cursorLoop();

    expect((controller as any).prevGhostDataRef).not.toBeNull();
    expect((controller as any).prevTrajRef).not.toBeNull();
    expect((controller as any).lastWorldX).toBe(5);
    expect((controller as any).lastWorldY).toBe(5);

    (controller as any).clearGhostStructure();

    expect((controller as any).lastGhostData).toBeNull();
    expect((controller as any).nukeTrajectoryStatic).toBeNull();
    expect((controller as any).prevGhostDataRef).toBeNull();
    expect((controller as any).prevTrajRef).toBeNull();
    expect((controller as any).lastWorldX).toBeNull();
    expect((controller as any).lastWorldY).toBeNull();
    expect((controller as any).renderedGhostBuffer).toBeNull();
  });

  test("buildGhostPreviewData invalidates cache when railroad properties change", () => {
    const { controller } = createTestFixture();
    const data1 = (controller as any).buildGhostPreviewData(100, "none");
    (controller as any).lastGhostData = data1;

    // Mutate overlapping railroads
    (controller as any).ghostUnit.buildableUnit.overlappingRailroads = [10, 11];
    const data2 = (controller as any).buildGhostPreviewData(100, "none");
    expect(data2).not.toBe(data1);

    (controller as any).lastGhostData = data2;
    // Mutate ghost rail paths
    (controller as any).ghostUnit.buildableUnit.ghostRailPaths = [[10, 11, 12]];
    const data3 = (controller as any).buildGhostPreviewData(100, "none");
    expect(data3).not.toBe(data2);
  });

  test("updateNukeTrajectoryPreview invalidates cache when rocketDirectionUp changes", () => {
    const { controller, mockSilos } = createTestFixture();
    mockSilos.push({
      isActive: () => true,
      isInCooldown: () => false,
      isUnderConstruction: () => false,
      lastDeparture: () => 0,
      tile: () => 0,
    });

    (controller as any).updateNukeTrajectoryPreview(100);
    const traj1 = (controller as any).nukeTrajectoryStatic;
    expect(traj1).not.toBeNull();

    // Toggle rocketDirectionUp
    controller.uiState.rocketDirectionUp =
      !controller.uiState.rocketDirectionUp;
    (controller as any).updateNukeTrajectoryPreview(100);
    const traj2 = (controller as any).nukeTrajectoryStatic;
    expect(traj2).not.toBe(traj1);
    expect(traj2.directionUp).toBe(controller.uiState.rocketDirectionUp);
  });

  test("cursorLoop handles trajectory-only mode over impassable terrain with idle bypass", () => {
    const {
      controller,
      mockSilos,
      updateGhostPreview,
      updateNukeTrajectory,
      setCoords,
      stepFrame,
    } = createTestFixture(5, 5);

    mockSilos.push({
      isActive: () => true,
      isInCooldown: () => false,
      isUnderConstruction: () => false,
      lastDeparture: () => 0,
      tile: () => 0,
    });

    // Destination tile is impassable, ensuring T_BLOCKED_DST clamp runs
    (controller as any).game.isImpassable = () => true;

    // Ghost data is null (e.g. over impassable mountain), but trajectory is active
    (controller as any).lastGhostData = null;
    (controller as any).updateNukeTrajectoryPreview(100);

    // Frame 1: renders trajectory only with blocked intercept marker
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(0);
    expect(updateNukeTrajectory).toHaveBeenCalledTimes(1);
    expect(updateNukeTrajectory.mock.calls[0][0].tSamIntercept).toBe(0.9999);

    // Frame 2: mouse stationary (idle) -> bypasses WebGL update
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(0);
    expect(updateNukeTrajectory).toHaveBeenCalledTimes(1);

    // Frame 3: mouse moves -> trajectory updates with blocked intercept marker
    setCoords(6, 6);
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(0);
    expect(updateNukeTrajectory).toHaveBeenCalledTimes(2);
    expect(updateNukeTrajectory.mock.calls[1][0].tSamIntercept).toBe(0.9999);
  });

  test("createGhostStructure resets diffing caches", () => {
    const { controller, mockSilos } = createTestFixture(5, 5);
    mockSilos.push({
      isActive: () => true,
      isInCooldown: () => false,
      isUnderConstruction: () => false,
      lastDeparture: () => 0,
      tile: () => 0,
    });

    (controller as any).lastGhostData = (
      controller as any
    ).buildGhostPreviewData(100, "none");
    (controller as any).updateNukeTrajectoryPreview(100);
    (controller as any).cursorLoop();

    expect((controller as any).prevGhostDataRef).not.toBeNull();
    expect((controller as any).lastWorldX).toBe(5);

    // Creating a new ghost structure resets all diffing caches
    (controller as any).createGhostStructure(UnitType.Factory);
    expect((controller as any).prevGhostDataRef).toBeNull();
    expect((controller as any).prevTrajRef).toBeNull();
    expect((controller as any).lastWorldX).toBeNull();
    expect((controller as any).lastWorldY).toBeNull();
    expect((controller as any).renderedGhostBuffer).toBeNull();
  });
});

describe("BuildPreviewController 0-allocation mutable render buffer", () => {
  function createFixture(initialWorldX = 5, initialWorldY = 5) {
    let currentX = initialWorldX;
    let currentY = initialWorldY;

    const mockMyPlayer = {
      gold: () => 1000n,
      smallID: () => 1,
      isAlive: () => true,
      readyMissileCount: () => 5,
      units: () => [],
      allies: () => [],
      isOnSameTeam: () => false,
    };

    const game = {
      isValidCoord: (x: number, y: number) =>
        x >= 0 && y >= 0 && x < 20 && y < 20,
      ref: (x: number, y: number) => y * 20 + x,
      x: (t: number) => t % 20,
      y: (t: number) => Math.floor(t / 20),
      height: () => 20,
      manhattanDist: (a: number, b: number) =>
        Math.abs((a % 20) - (b % 20)) +
        Math.abs(Math.floor(a / 20) - Math.floor(b / 20)),
      ticks: () => 0,
      isImpassable: (_tile: number) => false,
      myPlayer: () => mockMyPlayer,
      players: () => [],
      units: () => [],
      config: () => ({
        samRange: () => 10,
        nukeMagnitudes: () => ({ inner: 5, outer: 10 }),
        nukeAllianceBreakThreshold: () => 100,
        trainStationMaxRange: () => 10,
        defensePostRange: () => 10,
      }),
    };

    const transformHandler = {
      screenToWorldCoordinates: () => ({
        x: Math.floor(currentX),
        y: Math.floor(currentY),
      }),
      screenToWorldCoordinatesFloat: () => ({ x: currentX, y: currentY }),
    };

    const updateGhostPreview = vi.fn();
    const updateNukeTrajectory = vi.fn();
    const view = {
      updateGhostPreview,
      updateNukeTrajectory,
    };

    const uiState: any = {
      ghostStructure: UnitType.AtomBomb,
      rocketDirectionUp: true,
      upgradeMultiplier: 1,
    };

    const userSettings: any = {
      nukeAllianceSafetyDuration: () => 0,
      cursorCostLabel: () => true,
      snapBuildPreview: () => false,
    };

    const eventBus = new EventBus();
    const controller = new BuildPreviewController(
      game as any,
      eventBus,
      uiState,
      transformHandler as any,
      view as any,
      userSettings,
    );

    (controller as any).ghostUnit = {
      buildableUnit: {
        type: UnitType.AtomBomb,
        canBuild: 100,
        canUpgrade: false,
        cost: 10n,
        overlappingRailroads: [],
        ghostRailPaths: [],
      },
    };

    return {
      controller,
      updateGhostPreview,
      setCoords: (x: number, y: number) => {
        currentX = x;
        currentY = y;
      },
      stepFrame: () => {
        (controller as any).cursorLoop();
      },
    };
  }

  test("renderedGhostBuffer is updated in-place across frames without re-allocating object reference", () => {
    const { controller, updateGhostPreview, setCoords, stepFrame } =
      createFixture(5.0, 5.0);

    const ghostData = (controller as any).buildGhostPreviewData(100, "none");
    (controller as any).lastGhostData = ghostData;

    // Frame 1
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(1);
    const bufferRef1 = (controller as any).renderedGhostBuffer;
    expect(bufferRef1).not.toBeNull();
    expect(bufferRef1).not.toBe(ghostData);
    expect(bufferRef1.tileX).toBe(4.5);
    expect(bufferRef1.tileY).toBe(4.5);
    expect(bufferRef1.radiusTileX).toBe(4.5);
    expect(bufferRef1.radiusTileY).toBe(4.5);

    // Frame 2: mouse moves to (6.2, 7.8)
    setCoords(6.2, 7.8);
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(2);
    const bufferRef2 = (controller as any).renderedGhostBuffer;
    // Exactly the same object reference (0 allocations during RAF motion)
    expect(bufferRef2).toBe(bufferRef1);
    expect(bufferRef2.tileX).toBeCloseTo(5.7);
    expect(bufferRef2.tileY).toBeCloseTo(7.3);
    expect(bufferRef2.radiusTileX).toBeCloseTo(5.7);
    expect(bufferRef2.radiusTileY).toBeCloseTo(7.3);
  });

  test("lastGhostData remains strictly immutable with canonical integer coordinates", () => {
    const { controller, setCoords, stepFrame } = createFixture(5.2, 5.8);

    const ghostData = (controller as any).buildGhostPreviewData(100, "none");
    (controller as any).lastGhostData = ghostData;

    expect(ghostData.tileX).toBe(0);
    expect(ghostData.tileY).toBe(5);
    expect(ghostData.radiusTileX).toBe(0);
    expect(ghostData.radiusTileY).toBe(5);

    // Run frame with fractional sub-tile coords
    stepFrame();
    setCoords(8.4, 9.1);
    stepFrame();

    // lastGhostData must NOT be mutated!
    expect(ghostData.tileX).toBe(0);
    expect(ghostData.tileY).toBe(5);
    expect(ghostData.radiusTileX).toBe(0);
    expect(ghostData.radiusTileY).toBe(5);
  });

  test("snapping rules preserve canonical tileX and tileY on renderedGhostBuffer when snapToPlacement is true", () => {
    const { controller, setCoords, stepFrame } = createFixture(5.2, 5.8);

    const ghostData = (controller as any).buildGhostPreviewData(100, "none");
    // Force snapToPlacement to true (like city or defense post placement)
    const snappedGhost = {
      ...ghostData,
      snapToPlacement: true,
      tileX: 12,
      tileY: 15,
      radiusTileX: 12,
      radiusTileY: 15,
    };
    (controller as any).lastGhostData = snappedGhost;

    stepFrame();
    const buf = (controller as any).renderedGhostBuffer;
    expect(buf.tileX).toBe(12);
    expect(buf.tileY).toBe(15);
    expect(buf.radiusTileX).toBe(12);
    expect(buf.radiusTileY).toBe(15);

    // Move cursor - tileX/tileY stay snapped to placement
    setCoords(7.5, 9.5);
    stepFrame();
    expect(buf.tileX).toBe(12);
    expect(buf.tileY).toBe(15);
    expect(buf.radiusTileX).toBe(12);
    expect(buf.radiusTileY).toBe(15);
  });

  test("renderedGhostBuffer is set to null when ghost becomes null", () => {
    const { controller, stepFrame } = createFixture(5.0, 5.0);

    (controller as any).lastGhostData = (
      controller as any
    ).buildGhostPreviewData(100, "none");
    stepFrame();
    expect((controller as any).renderedGhostBuffer).not.toBeNull();

    // Clear ghost data
    (controller as any).lastGhostData = null;
    stepFrame();
    expect((controller as any).renderedGhostBuffer).toBeNull();
  });

  test("renderedGhostBuffer synchronizes with new ghost reference", () => {
    const { controller, stepFrame } = createFixture(5.0, 5.0);

    const ghost1 = (controller as any).buildGhostPreviewData(100, "none");
    (controller as any).lastGhostData = ghost1;
    stepFrame();
    const buf1 = (controller as any).renderedGhostBuffer;
    expect(buf1.canBuild).toBe(true);

    // Ghost state changes (e.g. invalid placement)
    const ghost2 = { ...ghost1, canBuild: false };
    (controller as any).lastGhostData = ghost2;
    stepFrame();
    const buf2 = (controller as any).renderedGhostBuffer;
    expect(buf2.canBuild).toBe(false);
  });

  test("anchors radiusTileX and radiusTileY to upgradeTargetTile for upgrade previews across motion", () => {
    const { controller, setCoords, stepFrame, updateGhostPreview } =
      createFixture(5.0, 5.0);

    const ghostData = (controller as any).buildGhostPreviewData(100, "none");
    // Simulate an upgrade ghost targeting tile 42 (x=2, y=2 in 20-wide grid)
    const upgradeGhost = {
      ...ghostData,
      canUpgrade: true,
      upgradeTargetTile: 42,
      snapToPlacement: false,
      tileX: 0,
      tileY: 5,
      radiusTileX: 2,
      radiusTileY: 2,
    };
    (controller as any).lastGhostData = upgradeGhost;

    // Frame 1
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(1);
    const buf1 = (controller as any).renderedGhostBuffer;
    expect(buf1.tileX).toBe(4.5);
    expect(buf1.tileY).toBe(4.5);
    // Radius remains anchored to upgradeTargetTile coordinates (2, 2)
    expect(buf1.radiusTileX).toBe(2);
    expect(buf1.radiusTileY).toBe(2);

    // Frame 2: mouse moves to (8.8, 12.4)
    setCoords(8.8, 12.4);
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(2);
    const buf2 = (controller as any).renderedGhostBuffer;
    expect(buf2).toBe(buf1);
    expect(buf2.tileX).toBeCloseTo(8.3);
    expect(buf2.tileY).toBeCloseTo(11.9);
    // Radius must still be locked at (2, 2)
    expect(buf2.radiusTileX).toBe(2);
    expect(buf2.radiusTileY).toBe(2);

    // Frame 3: mouse stationary at (8.8, 12.4) -> 0 dispatches
    stepFrame();
    expect(updateGhostPreview).toHaveBeenCalledTimes(2);
  });
});

describe("BuildPreviewController Single-Flight Coalescing Guard with Tile-Change Triggering", () => {
  function createCoalescingFixture() {
    const width = 10;
    const height = 10;
    let mouseWorldX = 0;
    let mouseWorldY = 0;
    const playerGold = 100n;
    const buildablesCalls: Array<{ tile: number | undefined; types: any }> = [];
    const pendingPromises: Array<{
      resolve: (val: any) => void;
      reject: (err: any) => void;
      tile: number | undefined;
    }> = [];

    const mockMyPlayer = {
      gold: () => playerGold,
      smallID: () => 1,
      isAlive: () => true,
      units: () => [],
      allies: () => [],
      buildables: vi.fn((tileRef: number | undefined, types: any) => {
        buildablesCalls.push({ tile: tileRef, types });
        return new Promise((resolve, reject) => {
          pendingPromises.push({ resolve, reject, tile: tileRef });
        });
      }),
    };

    const game = {
      isValidCoord: (x: number, y: number) =>
        x >= 0 && y >= 0 && x < width && y < height,
      ref: (x: number, y: number) => y * width + x,
      x: (t: number) => t % width,
      y: (t: number) => Math.floor(t / width),
      isImpassable: (_tile: number) => false,
      myPlayer: () => mockMyPlayer,
      players: () => [mockMyPlayer],
      units: () => [],
      config: () => ({
        samRange: () => 10,
        nukeMagnitudes: () => ({ inner: 5, outer: 10 }),
        nukeAllianceBreakThreshold: () => 100,
        trainStationMaxRange: () => 10,
        defensePostRange: () => 10,
      }),
    };

    const transformHandler = {
      screenToWorldCoordinates: (x: number, y: number) => {
        if (Number.isFinite(x) && Number.isFinite(y)) {
          if (x < 0 || y < 0) return { x: -1, y: -1 };
          return { x: Math.floor(x / 10), y: Math.floor(y / 10) };
        }
        return { x: mouseWorldX, y: mouseWorldY };
      },
      screenToWorldCoordinatesFloat: (x: number, y: number) => {
        if (Number.isFinite(x) && Number.isFinite(y)) {
          if (x < 0 || y < 0) return { x: -1, y: -1 };
          return { x: x / 10, y: y / 10 };
        }
        return { x: mouseWorldX, y: mouseWorldY };
      },
    };

    const userSettings = {
      nukeAllianceSafetyDuration: () => 0,
      cursorCostLabel: () => false,
      snapBuildPreview: () => false,
    };

    const eventBus = new EventBus();
    const emitted: unknown[] = [];
    eventBus.on(BuildUnitIntentEvent, (e) => {
      emitted.push(e);
    });

    const uiState = {
      ghostStructure: UnitType.City,
      upgradeMultiplier: 1,
      rocketDirectionUp: true,
    };

    const view = {
      updateGhostPreview: vi.fn(),
      updateNukeTrajectory: vi.fn(),
      triggerBlockedFlash: vi.fn(),
    };

    const controller = new BuildPreviewController(
      game as any,
      eventBus,
      uiState as any,
      transformHandler as any,
      view as any,
      userSettings as any,
    );

    controller.init();

    return {
      controller,
      eventBus,
      game,
      mockMyPlayer,
      buildablesCalls,
      pendingPromises,
      emitted,
      view,
      uiState,
      setMousePos: (x: number, y: number) => {
        mouseWorldX = x;
        mouseWorldY = y;
      },
      resolveNextQuery: async (canBuild = true) => {
        const p = pendingPromises.shift();
        if (!p) throw new Error("No pending query to resolve");
        p.resolve([
          {
            type: UnitType.City,
            canBuild: canBuild ? p.tile : false,
            canUpgrade: false,
            cost: 10n,
          },
        ]);
        await new Promise((r) => setTimeout(r, 0));
      },
    };
  }

  test("does not re-query when mouse moves within the same tile", async () => {
    const fixture = createCoalescingFixture();
    fixture.setMousePos(1, 1);
    fixture.eventBus.emit(new MouseMoveEvent(10, 10));

    expect(fixture.buildablesCalls.length).toBe(1);
    expect(fixture.buildablesCalls[0].tile).toBe(11);

    // Move slightly, still within tile (1, 1)
    fixture.setMousePos(1, 1);
    fixture.eventBus.emit(new MouseMoveEvent(15, 15));
    expect(fixture.buildablesCalls.length).toBe(1);

    await fixture.resolveNextQuery(true);
    await Promise.resolve();
  });

  test("single-flight coalesces multiple intermediate tile moves into the latest tile", async () => {
    let renderCb: FrameRequestCallback | null = null;
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      renderCb = cb;
      return 1;
    };
    try {
      const fixture = createCoalescingFixture();
      fixture.setMousePos(1, 1);
      fixture.eventBus.emit(new MouseMoveEvent(10, 10));
      expect(fixture.buildablesCalls.length).toBe(1);
      expect(fixture.buildablesCalls[0].tile).toBe(11);

      // While query for tile 11 is in-flight, cursor traverses tiles 22, 33, 44
      fixture.setMousePos(2, 2);
      fixture.eventBus.emit(new MouseMoveEvent(20, 20));
      fixture.setMousePos(3, 3);
      fixture.eventBus.emit(new MouseMoveEvent(30, 30));
      fixture.setMousePos(4, 4);
      fixture.eventBus.emit(new MouseMoveEvent(40, 40));

      // No extra queries dispatched yet
      expect(fixture.buildablesCalls.length).toBe(1);

      // Resolve first query (tile 11)
      await fixture.resolveNextQuery(true);
      await Promise.resolve();

      // Now query for tile 44 should be dispatched, skipping 22 and 33
      expect(fixture.buildablesCalls.length).toBe(2);
      expect(fixture.buildablesCalls[1].tile).toBe(44);

      await fixture.resolveNextQuery(true);
      await Promise.resolve();
      expect(fixture.buildablesCalls.length).toBe(2);

      // Invoke the render callback registered by init() and assert ghost preview is updated
      (renderCb as ((time: DOMHighResTimeStamp) => void) | null)?.(
        performance.now(),
      );
      expect(fixture.view.updateGhostPreview.mock.lastCall?.[0]).not.toBeNull();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  test("switching ghost structure mid-flight drops stale response and continues tracking new ghost", async () => {
    const fixture = createCoalescingFixture();
    fixture.setMousePos(1, 1);
    fixture.eventBus.emit(new MouseMoveEvent(10, 10));
    expect(fixture.buildablesCalls.length).toBe(1);
    expect(fixture.buildablesCalls[0].types).toEqual([UnitType.City]);

    // Switch ghost structure while City query is in flight
    fixture.uiState.ghostStructure = UnitType.DefensePost;
    fixture.setMousePos(2, 2);
    fixture.eventBus.emit(new MouseMoveEvent(20, 20));

    // Stale City query resolves
    await fixture.resolveNextQuery(true);
    await Promise.resolve();

    // The in-flight gate must not be reopened by the stale query;
    // DefensePost query should dispatch cleanly for tile 22
    expect(fixture.buildablesCalls.length).toBe(2);
    expect(fixture.buildablesCalls[1].types).toEqual([UnitType.DefensePost]);
    expect(fixture.buildablesCalls[1].tile).toBe(22);

    await fixture.resolveNextQuery(true);
    await Promise.resolve();
    expect((fixture.controller as any).lastGhostData).not.toBeNull();
  });

  test("50ms guard is removed: consecutive queries can dispatch without artificial 50ms delay", async () => {
    const fixture = createCoalescingFixture();
    fixture.setMousePos(1, 1);
    fixture.eventBus.emit(new MouseMoveEvent(10, 10));
    expect(fixture.buildablesCalls.length).toBe(1);

    await fixture.resolveNextQuery(true);
    await Promise.resolve();

    // Immediately move to a new tile (no 50ms wait)
    fixture.setMousePos(2, 2);
    fixture.eventBus.emit(new MouseMoveEvent(20, 20));
    expect(fixture.buildablesCalls.length).toBe(2);
    expect(fixture.buildablesCalls[1].tile).toBe(22);

    await fixture.resolveNextQuery(true);
    await Promise.resolve();
  });

  test("confirmation validation waits for its own tile", async () => {
    const fixture = createCoalescingFixture();
    fixture.setMousePos(1, 1);
    fixture.eventBus.emit(new MouseMoveEvent(10, 10));
    await fixture.resolveNextQuery(true);
    await Promise.resolve();

    // Now move to tile 22
    fixture.setMousePos(2, 2);
    fixture.eventBus.emit(new MouseMoveEvent(20, 20));
    expect(fixture.buildablesCalls.length).toBe(2);

    // While tile 22 is in flight, user clicks on tile 22
    fixture.eventBus.emit(new MouseUpEvent(20, 20));
    // Should NOT have confirmed with tile 11's data
    expect(fixture.emitted.length).toBe(0);
    expect(fixture.buildablesCalls.length).toBe(3);
    expect(fixture.buildablesCalls[2].tile).toBe(22);

    // The preview query for tile 22 may complete first; it cannot consume the
    // separately queued confirmation.
    await fixture.resolveNextQuery(true);
    await Promise.resolve();
    expect(fixture.emitted.length).toBe(0);

    // The confirmation query for tile 22 completes as buildable.
    await fixture.resolveNextQuery(true);
    await Promise.resolve();

    // Now it should confirm on tile 22!
    expect(fixture.emitted.length).toBe(1);
    const intent = fixture.emitted[0] as BuildUnitIntentEvent;
    expect(intent).toBeInstanceOf(BuildUnitIntentEvent);
    expect(intent.tile).toBe(22);
  });

  test("confirmation validation drops an unbuildable tile", async () => {
    const fixture = createCoalescingFixture();
    fixture.setMousePos(1, 1);
    fixture.eventBus.emit(new MouseMoveEvent(10, 10));
    await fixture.resolveNextQuery(true);
    await Promise.resolve();

    // Move to tile 22
    fixture.setMousePos(2, 2);
    fixture.eventBus.emit(new MouseMoveEvent(20, 20));

    // Click on tile 22 while query is in-flight
    fixture.eventBus.emit(new MouseUpEvent(20, 20));
    expect(fixture.emitted.length).toBe(0);
    expect(fixture.buildablesCalls.length).toBe(3);

    // Resolve the preview query, then the confirmation's exact-tile query.
    await fixture.resolveNextQuery(true);
    await Promise.resolve();
    await fixture.resolveNextQuery(false);
    await Promise.resolve();

    // Should NOT have emitted a build intent
    expect(fixture.emitted.length).toBe(0);
  });

  test("stale response is dropped when querySeq increments (e.g. ghost cleared)", async () => {
    const fixture = createCoalescingFixture();
    fixture.setMousePos(1, 1);
    fixture.eventBus.emit(new MouseMoveEvent(10, 10));
    expect(fixture.buildablesCalls.length).toBe(1);

    // User deselects ghost
    (fixture.controller as any).clearGhostStructure();

    // Stale response arrives
    await fixture.resolveNextQuery(true);
    await Promise.resolve();

    // Ghost remains cleared
    expect((fixture.controller as any).ghostUnit).toBeNull();
  });

  test("tick() updates passive state when stationary if no query is in flight", async () => {
    const fixture = createCoalescingFixture();
    fixture.setMousePos(1, 1);
    fixture.eventBus.emit(new MouseMoveEvent(10, 10));
    await fixture.resolveNextQuery(true);
    await Promise.resolve();

    expect(fixture.buildablesCalls.length).toBe(1);

    // Next tick runs while hovering stationary at tile 11
    fixture.controller.tick();
    expect(fixture.buildablesCalls.length).toBe(2);
    expect(fixture.buildablesCalls[1].tile).toBe(11);

    await fixture.resolveNextQuery(true);
    await Promise.resolve();
  });

  test("off-map movement during in-flight query dispatches follow-up query to clear ghost preview", async () => {
    const fixture = createCoalescingFixture();
    fixture.setMousePos(1, 1);
    fixture.eventBus.emit(new MouseMoveEvent(10, 10));
    expect(fixture.buildablesCalls.length).toBe(1);

    // While query 11 is in flight, move off the map (-1, -1)
    fixture.setMousePos(-1, -1);
    fixture.eventBus.emit(new MouseMoveEvent(-10, -10));

    // Resolve first query
    await fixture.resolveNextQuery(true);
    await Promise.resolve();

    // Second query should have been dispatched for undefined (off-map)
    expect(fixture.buildablesCalls.length).toBe(2);
    expect(fixture.buildablesCalls[1].tile).toBeUndefined();

    // Resolve off-map query
    await fixture.resolveNextQuery(false);
    await Promise.resolve();

    // Ghost preview must be cleared
    expect(fixture.view.updateGhostPreview).toHaveBeenLastCalledWith(null);
  });

  test("moving to new tile and back to original tile during in-flight query cancels pending tile", async () => {
    const fixture = createCoalescingFixture();
    fixture.setMousePos(1, 1);
    fixture.eventBus.emit(new MouseMoveEvent(10, 10));
    expect(fixture.buildablesCalls.length).toBe(1);

    // Move to tile 22
    fixture.setMousePos(2, 2);
    fixture.eventBus.emit(new MouseMoveEvent(20, 20));

    // Move back to tile 11 before query 11 resolves
    fixture.setMousePos(1, 1);
    fixture.eventBus.emit(new MouseMoveEvent(10, 10));

    // Resolve query 11
    await fixture.resolveNextQuery(true);
    await Promise.resolve();

    // No redundant query should be dispatched
    expect(fixture.buildablesCalls.length).toBe(1);
  });

  test("click on unqueried tile initiates query and confirms when query completes", async () => {
    const fixture = createCoalescingFixture();
    // Do not emit mouse move, mouse is at (3, 3) = tile 33
    fixture.setMousePos(3, 3);
    fixture.eventBus.emit(new MouseUpEvent(30, 30));

    // Query should have been dispatched for tile 33
    expect(fixture.buildablesCalls.length).toBe(1);
    expect(fixture.buildablesCalls[0].tile).toBe(33);
    expect(fixture.emitted.length).toBe(0);

    // Resolve query 33 as buildable
    await fixture.resolveNextQuery(true);
    await Promise.resolve();

    expect(fixture.emitted.length).toBe(1);
    const intent = fixture.emitted[0] as BuildUnitIntentEvent;
    expect(intent.tile).toBe(33);
  });

  test("cursor movement after click does not retarget queued confirmation", async () => {
    const fixture = createCoalescingFixture();
    fixture.setMousePos(1, 1);
    fixture.eventBus.emit(new MouseMoveEvent(10, 10));
    expect(fixture.buildablesCalls.length).toBe(1);

    // While tile 11 is in flight, user clicks at tile 22
    fixture.setMousePos(2, 2);
    fixture.eventBus.emit(new MouseUpEvent(20, 20));

    // Cursor immediately drifts to tile 33 before tile 11 finishes
    fixture.setMousePos(3, 3);
    fixture.eventBus.emit(new MouseMoveEvent(30, 30));

    // Tile 11 resolves
    await fixture.resolveNextQuery(true);
    await Promise.resolve();

    // Confirmation query stays pinned to tile 22; pointer movement may schedule
    // a separate preview query for tile 33.
    expect(fixture.buildablesCalls.length).toBe(3);
    expect(fixture.buildablesCalls[1].tile).toBe(22);
    expect(fixture.buildablesCalls[2].tile).toBe(33);

    // Resolve the exact confirmation query for tile 22.
    await fixture.resolveNextQuery(true);
    await Promise.resolve();

    // Build intent for tile 22 must be emitted!
    expect(fixture.emitted.length).toBe(1);
    const intent = fixture.emitted[0] as BuildUnitIntentEvent;
    expect(intent.tile).toBe(22);
    await fixture.resolveNextQuery(true);
    await Promise.resolve();
  });

  test("clicking a known unbuildable tile leaves the queue empty", async () => {
    const fixture = createCoalescingFixture();
    fixture.setMousePos(1, 1);
    fixture.eventBus.emit(new MouseMoveEvent(10, 10));
    await fixture.resolveNextQuery(false); // Unbuildable!
    await Promise.resolve();

    // Now click on tile 11
    fixture.eventBus.emit(new MouseUpEvent(10, 10));
    expect(fixture.emitted.length).toBe(0);
    expect((fixture.controller as any).pendingConfirmations).toHaveLength(0);
    // No new query dispatched
    expect(fixture.buildablesCalls.length).toBe(1);
  });
});

describe("BuildPreviewController touch preview", () => {
  function makeController(type: UnitType) {
    const eventBus = new EventBus();
    const builds: BuildUnitIntentEvent[] = [];
    eventBus.on(BuildUnitIntentEvent, (event) => builds.push(event));
    const uiState = { ghostStructure: type, upgradeMultiplier: 1 };
    const player = {
      gold: () => 1000n,
      smallID: () => 1,
      isAlive: () => true,
      readyMissileCount: () => 10,
      allies: () => [],
      units: () => [
        {
          isActive: () => true,
          isInCooldown: () => false,
          isUnderConstruction: () => false,
          lastDeparture: () => 0,
          tile: () => 101,
        },
      ],
      isOnSameTeam: () => false,
      buildables: vi.fn(
        (
          _tile: number | undefined,
          types: UnitType[],
          _preventStacking?: boolean,
        ) =>
          Promise.resolve(
            types.map((unitType) => ({
              type: unitType,
              canBuild: true,
              canUpgrade: false,
              cost: 1n,
              overlappingRailroads: [],
              ghostRailPaths: [],
            })),
          ),
      ),
    };
    const view = {
      updateGhostPreview: vi.fn(),
      updateNukeTrajectory: vi.fn(),
    };
    const controller = new BuildPreviewController(
      {
        myPlayer: () => player,
        players: () => [player],
        units: () => [],
        unit: () => null,
        isValidCoord: () => true,
        isImpassable: () => false,
        ref: (x: number, y: number) => x * 100 + y,
        x: (ref: number) => Math.floor(ref / 100),
        y: (ref: number) => ref % 100,
        manhattanDist: (a: number, b: number) =>
          Math.abs(Math.floor(a / 100) - Math.floor(b / 100)) +
          Math.abs((a % 100) - (b % 100)),
        ticks: () => 0,
        config: () => ({
          nukeSpeed: () => 10,
          nukeMagnitudes: () => ({ inner: 5, outer: 10 }),
          nukeAllianceBreakThreshold: () => 100,
        }),
      } as any,
      eventBus,
      uiState as any,
      {
        screenToWorldCoordinates: (x: number) =>
          x < 150 ? { x: 1, y: 1 } : { x: 2, y: 2 },
        screenToWorldCoordinatesFloat: (x: number) =>
          x < 150 ? { x: 1.5, y: 1.5 } : { x: 2.5, y: 2.5 },
        worldToScreenCoordinates: (cell: { x: number }) =>
          cell.x < 2 ? { x: 100, y: 100 } : { x: 200, y: 200 },
      } as any,
      view as any,
      {
        nukeAllianceSafetyDuration: () => 0,
        cursorCostLabel: () => false,
        snapBuildPreview: () => false,
      } as any,
    );
    (controller as any).ghostUnit = {
      buildableUnit: { type, canBuild: true, canUpgrade: false },
    };
    return { controller, builds, uiState, player, eventBus, view };
  }

  async function flushBuildables(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  test("removing a ghost resets touch placement mode but changing its type preserves it", () => {
    const { controller } = makeController(UnitType.City);
    (controller as any).touchPlacementMode = true;

    (controller as any).clearGhostStructure();
    expect((controller as any).touchPlacementMode).toBe(true);

    (controller as any).removeGhostStructure();
    expect((controller as any).touchPlacementMode).toBe(false);
  });

  test("touch build selection hides the initial preview until a map touch", () => {
    const { controller, player, eventBus, view } = makeController(
      UnitType.City,
    );
    (controller as any).ghostUnit = null;
    const requestAnimationFrame = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation(() => 0);
    try {
      controller.init();
      eventBus.emit(new TouchGhostPlacementSelectEvent());

      expect((controller as any).touchPlacementMode).toBe(true);
      expect((controller as any).touchPreviewTile).toBeNull();
      expect(player.buildables).not.toHaveBeenCalled();
      expect(view.updateGhostPreview).toHaveBeenLastCalledWith(null);
    } finally {
      requestAnimationFrame.mockRestore();
    }
  });

  test("touch handlers stop when silo loss clears the nuke ghost", () => {
    const handlers = [
      (controller: any) =>
        controller.handleTouchPlacement(new TouchGhostPlacementEvent(200, 200)),
      (controller: any) => controller.moveTouchPreview(200, 200),
    ];

    for (const handleTouch of handlers) {
      const { controller, player } = makeController(UnitType.AtomBomb);
      (controller as any).syncGhostState();
      (player as any).units = () => [];

      handleTouch(controller as any);

      expect((controller as any).touchPreviewTile).toBeNull();
      expect((controller as any).touchPlacementMode).toBe(false);
      expect(player.buildables).not.toHaveBeenCalled();
    }
  });

  test("touch movement without a ghost restores placement for later selections", async () => {
    const { controller, player } = makeController(UnitType.City);
    const c = controller as any;
    c.removeGhostStructure();
    const convert = vi.spyOn(c.transformHandler, "screenToWorldCoordinates");

    c.moveTouchPreview(200, 200);

    expect(convert).not.toHaveBeenCalled();
    expect(c.touchPreviewTile).toBeNull();
    expect(c.touchPlacementMode).toBe(false);
    expect(player.buildables).not.toHaveBeenCalled();

    c.uiState.ghostStructure = UnitType.City;
    controller.tick();
    await flushBuildables();

    expect(c.lastGhostData).not.toBeNull();
  });

  test("removing an existing ghost clears its highlight", () => {
    const { controller, eventBus } = makeController(UnitType.City);
    const highlights: ToggleStructureEvent[] = [];
    eventBus.on(ToggleStructureEvent, (event) => highlights.push(event));

    (controller as any).removeGhostStructure();
    expect(highlights).toHaveLength(1);
    expect(highlights[0].structureTypes).toBeNull();

    (controller as any).ghostUnit = null;
    highlights.length = 0;
    (controller as any).removeGhostStructure();
    expect(highlights).toHaveLength(0);
  });

  function makeDeferredBuildablesController(type: UnitType) {
    const fixture = makeController(type);
    const requests: Array<{
      tile: number | undefined;
      types: UnitType[];
      preventStacking: boolean;
      resolve: (buildables: any[]) => void;
    }> = [];
    fixture.player.buildables.mockImplementation(
      (tile, types, preventStacking = false) =>
        new Promise((resolve) => {
          requests.push({
            tile,
            types,
            preventStacking,
            resolve,
          });
        }),
    );
    return { ...fixture, requests };
  }

  test("moves on a distant tap and confirms the anchored tile on a nearby tap", async () => {
    const { controller, builds } = makeController(UnitType.City);

    (controller as any).handleTouchPlacement(
      new TouchGhostPlacementEvent(100, 100),
    );
    (controller as any).handleTouchPlacement(
      new TouchGhostPlacementEvent(200, 200),
    );
    expect((controller as any).touchPreviewTile).toBe(202);
    expect(builds).toHaveLength(0);
    (controller as any).ghostUnit.buildableUnit.canBuild = true;

    (controller as any).handleTouchPlacement(
      new TouchGhostPlacementEvent(205, 205),
    );
    await flushBuildables();
    await flushBuildables();
    expect(builds.map((event) => event.tile)).toEqual([202]);
  });

  test("dragging before the first tap anchors and validates the ghost at the drag tile", async () => {
    const { controller, player } = makeController(UnitType.City);

    (controller as any).moveTouchPreview(200, 200);

    expect((controller as any).touchPlacementMode).toBe(true);
    expect(player.buildables).toHaveBeenCalledWith(202, [UnitType.City], false);
    await flushBuildables();
    expect((controller as any).lastGhostData.tileX).toBe(2);
    expect((controller as any).lastGhostData.tileY).toBe(2);
  });

  test.each([UnitType.Port, UnitType.Warship])(
    "a drop that can't build %s there drops the ghost, a plain confirm keeps it",
    async (type) => {
      const { controller, builds, uiState, player, eventBus } =
        makeController(type);
      player.buildables.mockImplementation((_tile, types) =>
        Promise.resolve(
          types.map((unitType) => ({
            type: unitType,
            canBuild: false,
            canUpgrade: false,
            cost: 1n,
            overlappingRailroads: [],
            ghostRailPaths: [],
          })),
        ),
      );
      const requestAnimationFrame = vi
        .spyOn(globalThis, "requestAnimationFrame")
        .mockImplementation(() => 1);
      try {
        controller.init();
        (controller as any).moveTouchPreview(200, 200);
        await flushBuildables();

        eventBus.emit(new ConfirmGhostStructureEvent());
        await flushBuildables();
        expect(uiState.ghostStructure).toBe(type);

        eventBus.emit(new ConfirmGhostStructureEvent(true));
        await flushBuildables();
        expect(builds).toHaveLength(0);
        expect(uiState.ghostStructure).toBeNull();
      } finally {
        requestAnimationFrame.mockRestore();
      }
    },
  );

  test("a drag that leaves the map hides the ghost, and letting go there drops it", async () => {
    const { controller, builds, uiState, eventBus, view } = makeController(
      UnitType.City,
    );
    (controller as any).game.isValidCoord = (x: number) => x < 5;
    (controller as any).transformHandler.screenToWorldCoordinatesFloat = (
      x: number,
    ) => (x < 500 ? { x: 2.5, y: 2.5 } : { x: 9.5, y: 2.5 });
    const requestAnimationFrame = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation(() => 1);
    try {
      controller.init();
      eventBus.emit(new TouchGhostPlacementMoveEvent(200, 200));
      await flushBuildables();
      expect((controller as any).touchPreviewTile).toBe(202);

      eventBus.emit(new TouchGhostPlacementMoveEvent(900, 200));
      expect((controller as any).touchPreviewTile).toBeNull();
      expect(view.updateGhostPreview).toHaveBeenLastCalledWith(null);

      eventBus.emit(new ConfirmGhostStructureEvent(true));
      await flushBuildables();
      expect(builds).toHaveLength(0);
      expect(uiState.ghostStructure).toBeNull();
    } finally {
      requestAnimationFrame.mockRestore();
    }
  });

  test("a drop that never reached the map drops the ghost", () => {
    const { controller, uiState, eventBus } = makeController(UnitType.City);
    const requestAnimationFrame = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation(() => 1);
    try {
      controller.init();
      (controller as any).touchPlacementMode = true;

      eventBus.emit(new ConfirmGhostStructureEvent(true));
      expect(uiState.ghostStructure).toBeNull();
    } finally {
      requestAnimationFrame.mockRestore();
    }
  });

  test("the ghost follows the finger within its tile instead of snapping to the tile's center", async () => {
    const { controller, view } = makeController(UnitType.City);
    (controller as any).transformHandler.screenToWorldCoordinatesFloat =
      () => ({
        x: 2.2,
        y: 2.9,
      });

    (controller as any).moveTouchPreview(200, 200);
    await flushBuildables();
    (controller as any).cursorLoop();

    expect((controller as any).touchPreviewTile).toBe(202);
    const drawn = view.updateGhostPreview.mock.lastCall?.[0];
    expect(drawn.tileX).toBeCloseTo(1.7);
    expect(drawn.tileY).toBeCloseTo(2.4);
  });

  test("a drag keeps the last answer until the next one, instead of flashing invalid", async () => {
    const { controller, requests } = makeDeferredBuildablesController(
      UnitType.City,
    );
    const c = controller as any;
    const answer = (canBuild: number | false) => [
      {
        type: UnitType.City,
        canBuild,
        canUpgrade: false,
        cost: 1n,
        overlappingRailroads: [],
        ghostRailPaths: [],
      },
    ];

    c.moveTouchPreview(100, 100, true);
    requests[0].resolve(answer(101));
    await flushBuildables();
    expect(c.lastGhostData.canBuild).toBe(true);

    // The finger moves on before the new tile's answer is in: the ghost
    // keeps showing the last answer rather than turning invalid.
    c.moveTouchPreview(200, 200, true);
    expect(c.lastGhostData.canBuild).toBe(true);
    expect(requests[requests.length - 1].tile).toBe(202);

    // It moves again; the answer for the tile it left still shows, and the
    // ghost then asks about the tile it is on now.
    c.moveTouchPreview(100, 100, true);
    requests[requests.length - 1].resolve(answer(false));
    await flushBuildables();
    expect(c.lastGhostData.canBuild).toBe(false);
    expect(requests[requests.length - 1].tile).toBe(101);
  });

  test("a touch off the map leaves the preview where it was", () => {
    const { controller, player } = makeController(UnitType.City);
    (controller as any).game.isValidCoord = () => false;
    (controller as any).touchPreviewTile = 101;
    const queriesBefore = player.buildables.mock.calls.length;

    (controller as any).moveTouchPreview(200, 200);

    expect((controller as any).touchPreviewTile).toBe(101);
    expect(player.buildables).toHaveBeenCalledTimes(queriesBefore);
  });

  test("a drag start on the preview is handled, one away from it is not", () => {
    const { controller, eventBus } = makeController(UnitType.City);
    const requestAnimationFrame = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation(() => 1);

    try {
      controller.init();
      (controller as any).touchPlacementMode = true;
      (controller as any).touchPreviewTile = 202;

      const onPreview = new TouchGhostPlacementDragStartEvent(200, 200);
      eventBus.emit(onPreview);
      expect(onPreview.handled).toBe(true);

      const awayFromPreview = new TouchGhostPlacementDragStartEvent(100, 100);
      eventBus.emit(awayFromPreview);
      expect(awayFromPreview.handled).toBe(false);
    } finally {
      requestAnimationFrame.mockRestore();
    }
  });

  test("init subscribes to touch placement events", async () => {
    const { controller, eventBus, player } = makeController(UnitType.City);
    const requestAnimationFrame = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation(() => 1);

    try {
      controller.init();
      eventBus.emit(new TouchGhostPlacementEvent(200, 200));

      expect((controller as any).touchPreviewTile).toBe(202);
      expect(player.buildables).toHaveBeenCalledWith(
        202,
        [UnitType.City],
        false,
      );
      await flushBuildables();
      expect((controller as any).lastGhostData.tileX).toBe(2);
    } finally {
      requestAnimationFrame.mockRestore();
    }
  });

  test("Enter uses the preserved touch preview after changing build type", async () => {
    const { controller, builds, eventBus, requests } =
      makeDeferredBuildablesController(UnitType.City);
    const requestAnimationFrame = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation(() => 1);
    (controller as any).ghostResolved = false;
    (controller as any).touchPlacementMode = true;
    (controller as any).touchPreviewTile = 202;
    (controller as any).mousePos.x = 100;
    (controller as any).mousePos.y = 100;
    (controller as any).uiState.ghostStructure = UnitType.Port;

    try {
      controller.init();
      eventBus.emit(new ConfirmGhostStructureEvent());

      expect((controller as any).touchPreviewTile).toBe(202);
      expect(requests).toHaveLength(2);
      expect(requests[0]).toEqual(
        expect.objectContaining({ tile: 202, types: [UnitType.Port] }),
      );
      expect(requests[1]).toEqual(
        expect.objectContaining({ tile: 202, types: [UnitType.Port] }),
      );
      requests[0].resolve([
        {
          type: UnitType.Port,
          canBuild: 202,
          canUpgrade: false,
          cost: 1n,
        },
      ]);
      await flushBuildables();
      requests[1].resolve([
        {
          type: UnitType.Port,
          canBuild: 202,
          canUpgrade: false,
          cost: 1n,
        },
      ]);
      await flushBuildables();
      expect(builds.map((event) => event.tile)).toEqual([202]);
      expect(builds[0].unit).toBe(UnitType.Port);
    } finally {
      requestAnimationFrame.mockRestore();
    }
  });

  test("Enter does not confirm at a stale mouse position without a touch preview", () => {
    const { controller, eventBus, player } = makeController(UnitType.City);
    const requestAnimationFrame = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation(() => 1);
    (controller as any).touchPlacementMode = true;
    (controller as any).touchPreviewTile = null;
    (controller as any).mousePos.x = 100;
    (controller as any).mousePos.y = 100;

    try {
      controller.init();
      eventBus.emit(new ConfirmGhostStructureEvent());

      expect(player.buildables).not.toHaveBeenCalled();
      expect((controller as any).pendingConfirmations).toHaveLength(0);
    } finally {
      requestAnimationFrame.mockRestore();
    }
  });

  test("preserves a selected nuke for repeated touch launches", async () => {
    const { controller, builds, uiState } = makeController(UnitType.AtomBomb);

    (controller as any).handleTouchPlacement(
      new TouchGhostPlacementEvent(100, 100),
    );
    (controller as any).ghostUnit.buildableUnit.canBuild = true;
    (controller as any).handleTouchPlacement(
      new TouchGhostPlacementEvent(105, 105),
    );
    await flushBuildables();
    (controller as any).handleTouchPlacement(
      new TouchGhostPlacementEvent(200, 200),
    );
    (controller as any).ghostUnit.buildableUnit.canBuild = true;
    (controller as any).handleTouchPlacement(
      new TouchGhostPlacementEvent(205, 205),
    );
    await flushBuildables();
    await flushBuildables();

    expect(builds.map((event) => event.tile)).toEqual([101, 202]);
    expect(uiState.ghostStructure).toBe(UnitType.AtomBomb);
  });

  test("a nuke let go from a drag launches, then the ghost is dropped", async () => {
    const { controller, builds, uiState, eventBus } = makeController(
      UnitType.AtomBomb,
    );
    const requestAnimationFrame = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation(() => 1);
    try {
      controller.init();
      eventBus.emit(new TouchGhostPlacementMoveEvent(200, 200));
      await flushBuildables();

      eventBus.emit(new ConfirmGhostStructureEvent(true));
      await flushBuildables();

      expect(builds.map((event) => event.tile)).toEqual([202]);
      expect(uiState.ghostStructure).toBeNull();
    } finally {
      requestAnimationFrame.mockRestore();
    }
  });

  test("keeps separate desktop confirmations queued while validation is pending", async () => {
    const { controller, builds, requests } = makeDeferredBuildablesController(
      UnitType.AtomBomb,
    );
    (controller as any).ghostResolved = false;

    (controller as any).requestConfirmStructure(new MouseUpEvent(100, 100));
    (controller as any).requestConfirmStructure(new MouseUpEvent(200, 200));

    expect(requests).toHaveLength(1);
    expect(requests[0].tile).toBe(101);
    expect((controller as any).pendingConfirmations).toHaveLength(2);

    requests[0].resolve([
      {
        type: UnitType.AtomBomb,
        canBuild: 101,
        canUpgrade: false,
        cost: 1n,
      },
    ]);
    await flushBuildables();

    expect(requests).toHaveLength(2);
    expect(requests[1].tile).toBe(202);
    requests[1].resolve([
      {
        type: UnitType.AtomBomb,
        canBuild: 202,
        canUpgrade: false,
        cost: 1n,
      },
    ]);
    await flushBuildables();

    expect(builds.map((event) => event.tile)).toEqual([101, 202]);
    expect((controller as any).pendingConfirmations).toHaveLength(0);
  });

  test("an invalid nuke tile does not block a valid one", async () => {
    const { controller, builds, requests } = makeDeferredBuildablesController(
      UnitType.AtomBomb,
    );
    (controller as any).ghostResolved = false;

    (controller as any).requestConfirmStructure(new MouseUpEvent(100, 100));
    (controller as any).requestConfirmStructure(new MouseUpEvent(200, 200));

    expect(requests).toHaveLength(1);
    expect(requests[0].tile).toBe(101);
    requests[0].resolve([
      {
        type: UnitType.AtomBomb,
        canBuild: false,
        canUpgrade: false,
        cost: 1n,
      },
    ]);
    await flushBuildables();

    // The invalid tile is dropped and the queued valid one is queried.
    expect(requests).toHaveLength(2);
    expect(requests[1].tile).toBe(202);
    requests[1].resolve([
      {
        type: UnitType.AtomBomb,
        canBuild: 202,
        canUpgrade: false,
        cost: 1n,
      },
    ]);
    await flushBuildables();

    expect(builds.map((event) => event.tile)).toEqual([202]);
    expect((controller as any).pendingConfirmations).toHaveLength(0);
  });

  test("drains repeated touch confirmations for a validated nuke tile", async () => {
    const { controller, builds, requests, uiState } =
      makeDeferredBuildablesController(UnitType.AtomBomb);
    (controller as any).ghostResolved = false;
    (controller as any).touchPlacementMode = true;
    (controller as any).touchPreviewTile = 101;

    (controller as any).handleTouchPlacement(
      new TouchGhostPlacementEvent(100, 100),
    );
    (controller as any).handleTouchPlacement(
      new TouchGhostPlacementEvent(100, 100),
    );

    expect(requests).toHaveLength(1);
    expect(requests[0].tile).toBe(101);
    expect((controller as any).pendingConfirmations).toHaveLength(2);
    requests[0].resolve([
      {
        type: UnitType.AtomBomb,
        canBuild: 101,
        canUpgrade: false,
        cost: 1n,
      },
    ]);
    await flushBuildables();

    expect(builds.map((event) => event.tile)).toEqual([101, 101]);
    expect(uiState.ghostStructure).toBe(UnitType.AtomBomb);
    expect((controller as any).pendingConfirmations).toHaveLength(0);
  });

  test("touch confirmation on an unbuildable structure cancels the selection (to be able to eg. quickly attack enemy, since touch-only device has no right-click or Esc option)", async () => {
    const { controller, requests, uiState } = makeDeferredBuildablesController(
      UnitType.City,
    );
    (controller as any).ghostResolved = false;
    (controller as any).touchPlacementMode = true;
    (controller as any).touchPreviewTile = 101;

    (controller as any).handleTouchPlacement(
      new TouchGhostPlacementEvent(100, 100),
    );
    expect(requests).toHaveLength(1);
    expect((controller as any).pendingConfirmations[0].endsPlacement).toBe(
      true,
    );

    requests[0].resolve([
      {
        type: UnitType.City,
        canBuild: false,
        canUpgrade: false,
        cost: 1n,
      },
    ]);
    await flushBuildables();

    expect(uiState.ghostStructure).toBeNull();
    expect((controller as any).pendingConfirmations).toHaveLength(0);
  });

  test("touching a resolved unbuildable structure preview cancels immediately (to be able to eg. quickly attack enemy, since touch-only device has no right-click or Esc option", () => {
    const { controller, builds, uiState } = makeController(UnitType.City);
    const c = controller as any;
    c.touchPlacementMode = true;
    c.touchPreviewTile = 101;
    c.ghostResolved = true;
    c.resolvedGhostTile = 101;
    Object.assign(c.ghostUnit.buildableUnit, {
      canBuild: false,
      canUpgrade: false,
    });

    c.handleTouchPlacement(new TouchGhostPlacementEvent(100, 100));

    expect(uiState.ghostStructure).toBeNull();
    expect(builds).toEqual([]);
    expect(c.pendingConfirmations).toHaveLength(0);
  });

  test("a dead player's nuke ghost is dropped on the next tick, releasing touch placement", () => {
    const { controller, uiState, player, eventBus } = makeController(
      UnitType.AtomBomb,
    );
    const c = controller as any;
    const highlights: ToggleStructureEvent[] = [];
    eventBus.on(ToggleStructureEvent, (event) => highlights.push(event));
    c.touchPlacementMode = true;
    c.touchPreviewTile = 101;
    controller.tick();
    (player as any).isAlive = () => false;

    controller.tick();

    expect(uiState.ghostStructure).toBeNull();
    expect(c.ghostUnit).toBeNull();
    expect(c.touchPlacementMode).toBe(false);
    expect(highlights).toEqual([new ToggleStructureEvent(null)]);
  });

  test("a ghost picked after death stays as a range preview", () => {
    const { controller, uiState, player } = makeController(UnitType.City);
    const c = controller as any;
    (player as any).isAlive = () => false;
    controller.tick();
    c.removeGhostStructure();

    uiState.ghostStructure = UnitType.SAMLauncher;
    controller.tick();
    controller.tick();

    expect(c.ghostUnit?.buildableUnit.type).toBe(UnitType.SAMLauncher);
  });

  test("a dead player's preview is unaffordable whatever its gold", () => {
    const { controller, player } = makeController(UnitType.City);
    const c = controller as any;
    const unit = { type: UnitType.City, cost: 1n, canUpgrade: false };
    (player as any).gold = () => 1_000_000n;
    expect(c.resolveGhostAffordability(player, unit).canAfford).toBe(true);

    (player as any).isAlive = () => false;

    expect(c.resolveGhostAffordability(player, unit).canAfford).toBe(false);
  });

  test("a nuke picked as the last silo falls clears", () => {
    const { controller, uiState, player } = makeController(UnitType.City);
    const c = controller as any;
    const silos: unknown[] = [{}];
    (player as any).units = (type: UnitType) =>
      type === UnitType.MissileSilo ? silos : [];
    controller.tick();

    silos.length = 0;
    uiState.ghostStructure = UnitType.AtomBomb;
    controller.tick();

    expect(c.ghostUnit).toBeNull();
    expect(uiState.ghostStructure).toBeNull();
  });

  test("a nuke ghost picked without a silo stays to preview its radius", () => {
    const { controller, uiState, player } = makeController(UnitType.City);
    const c = controller as any;
    (player as any).units = () => [];

    uiState.ghostStructure = UnitType.AtomBomb;
    controller.tick();
    controller.tick();

    expect(c.ghostUnit?.buildableUnit.type).toBe(UnitType.AtomBomb);
  });

  test.each([true, false])(
    "a spectator's confirm with endsPlacement=%s clears the preview only when it ends placement",
    (endsPlacement) => {
      const { controller, uiState } = makeController(UnitType.City);
      const c = controller as any;
      c.removeGhostStructure();
      c.game.myPlayer = () => null;
      uiState.ghostStructure = UnitType.City;
      controller.tick();

      c.requestConfirmStructure(new MouseUpEvent(0, 0), endsPlacement);

      expect(c.pendingConfirmations).toHaveLength(0);
      expect(uiState.ghostStructure).toBe(endsPlacement ? null : UnitType.City);
    },
  );

  test("a spectator's ghost previews its range without a player", () => {
    const { controller, uiState, view } = makeController(UnitType.City);
    const c = controller as any;
    c.removeGhostStructure();
    c.game.myPlayer = () => null;
    c.game.config = () => ({
      nukeMagnitudes: () => ({ inner: 5, outer: 10 }),
    });
    c.mousePos.x = 100;
    c.mousePos.y = 100;

    uiState.ghostStructure = UnitType.AtomBomb;
    controller.tick();

    expect(c.ghostUnit?.buildableUnit.type).toBe(UnitType.AtomBomb);
    expect(c.lastGhostData).toMatchObject({
      ghostType: UnitType.AtomBomb,
      ownerID: 0,
      canBuild: false,
      canAfford: false,
      rangeRadius: 10,
    });
    expect(view.updateNukeTrajectory).toHaveBeenLastCalledWith(null);
  });

  test.each([UnitType.AtomBomb, UnitType.HydrogenBomb, UnitType.MIRV])(
    "touch confirmation never auto-cancels the nuke selection (%s)",
    async (unitType) => {
      const { controller, requests, uiState } =
        makeDeferredBuildablesController(unitType);
      (controller as any).ghostResolved = false;
      (controller as any).touchPlacementMode = true;
      (controller as any).touchPreviewTile = 101;

      (controller as any).handleTouchPlacement(
        new TouchGhostPlacementEvent(100, 100),
      );
      expect(requests).toHaveLength(1);
      expect((controller as any).pendingConfirmations[0].endsPlacement).toBe(
        false,
      );
      requests[0].resolve([
        {
          type: unitType,
          canBuild: false,
          canUpgrade: false,
          cost: 1n,
        },
      ]);
      await flushBuildables();

      expect(uiState.ghostStructure).toBe(unitType);
      expect((controller as any).pendingConfirmations).toHaveLength(0);
    },
  );

  test("moving the preview clears cached eligibility without dropping confirmations", async () => {
    const { controller } = makeController(UnitType.City);
    const c = controller as any;
    c.touchPreviewTile = 101;
    c.pendingConfirmations.push({
      tile: 101,
      ghostType: UnitType.City,
      preventStacking: false,
      ghostGeneration: c.ghostGeneration,
      endsPlacement: false,
      upgradeMultiplier: 1,
    });
    Object.assign(c.ghostUnit.buildableUnit, {
      canBuild: 101,
      canUpgrade: 42,
      cost: 1n,
      overlappingRailroads: [],
      ghostRailPaths: [],
    });
    c.lastGhostData = c.buildGhostPreviewData(101, "none");
    c.prevGhostDataRef = c.lastGhostData;
    c.renderedGhostBuffer = { ...c.lastGhostData };

    c.moveTouchPreview(200, 200);

    expect(c.touchPreviewTile).toBe(202);
    expect(c.pendingConfirmations).toHaveLength(1);
    expect(c.pendingConfirmations[0].tile).toBe(101);
    expect(c.ghostUnit.buildableUnit).toEqual(
      expect.objectContaining({ canBuild: false, canUpgrade: false }),
    );
    expect(c.lastGhostData).toEqual(
      expect.objectContaining({ canBuild: false, canUpgrade: false }),
    );
    expect(c.prevGhostDataRef).toBeNull();
    expect(c.renderedGhostBuffer).toBeNull();
    await flushBuildables();
  });

  test("touch confirmation builds on the snapped tile shown, not the touched tile", async () => {
    // Touched tile 101 snapped to 505 (worldToScreen puts 505 at 200,200).
    // If 101 is lost but 505 is still owned, only 505 can be built on.
    for (const confirm of [
      (c: any) =>
        c.handleTouchPlacement(new TouchGhostPlacementEvent(200, 200)),
      (c: any, bus: EventBus) => bus.emit(new ConfirmGhostStructureEvent()),
    ]) {
      const { controller, builds, player, eventBus } = makeController(
        UnitType.City,
      );
      const c = controller as any;
      const raf = vi
        .spyOn(globalThis, "requestAnimationFrame")
        .mockImplementation(() => 0);
      try {
        controller.init();
        c.touchPlacementMode = true;
        c.touchPreviewTile = 101;
        c.lastGhostData = { snapToPlacement: true, tileX: 5, tileY: 5 };

        confirm(c, eventBus);
        await flushBuildables();

        expect(player.buildables).toHaveBeenCalledWith(
          505,
          [UnitType.City],
          false,
        );
        expect(builds.map((b) => b.tile)).toEqual([505]);
      } finally {
        raf.mockRestore();
      }
    }
  });

  test("touch confirmation of an unsnapped preview builds on the touched tile", async () => {
    const { controller, builds } = makeController(UnitType.City);
    const c = controller as any;
    c.touchPlacementMode = true;
    c.touchPreviewTile = 101;
    c.lastGhostData = { snapToPlacement: false, tileX: 1, tileY: 1 };

    c.handleTouchPlacement(new TouchGhostPlacementEvent(100, 100));
    await flushBuildables();

    expect(builds.map((b) => b.tile)).toEqual([101]);
  });

  test("hit testing follows the snapped preview position only when snapping is enabled", () => {
    const { controller } = makeController(UnitType.City);
    const c = controller as any;
    c.touchPreviewTile = 101;
    c.lastGhostData = {
      snapToPlacement: true,
      tileX: 5,
      tileY: 5,
    };

    expect(c.isNearTouchPreview(200, 200)).toBe(true);
    expect(c.isNearTouchPreview(100, 100)).toBe(false);

    c.lastGhostData.snapToPlacement = false;
    expect(c.isNearTouchPreview(100, 100)).toBe(true);
    expect(c.isNearTouchPreview(200, 200)).toBe(false);
    expect(c.isNearTouchPreview(100, 200)).toBe(false);
  });

  test("ignores validation returned for an earlier touch preview", async () => {
    const pendingBuildables: Array<(value: any[]) => void> = [];
    const buildables = vi.fn(
      () =>
        new Promise<any[]>((resolve) => {
          pendingBuildables.push(resolve);
        }),
    );
    const eventBus = new EventBus();
    const controller = new BuildPreviewController(
      {
        myPlayer: () => ({ buildables, isAlive: () => true, units: () => [] }),
        isValidCoord: () => true,
        ref: (x: number, y: number) => x * 100 + y,
        x: (ref: number) => Math.floor(ref / 100),
        y: (ref: number) => ref % 100,
        isImpassable: () => false,
      } as any,
      eventBus,
      { ghostStructure: UnitType.City, upgradeMultiplier: 1 } as any,
      {
        screenToWorldCoordinates: (x: number) =>
          x < 150 ? { x: 1, y: 1 } : { x: 2, y: 2 },
        screenToWorldCoordinatesFloat: (x: number) =>
          x < 150 ? { x: 1.5, y: 1.5 } : { x: 2.5, y: 2.5 },
        worldToScreenCoordinates: () => ({ x: 100, y: 100 }),
      } as any,
      {
        updateGhostPreview: vi.fn(),
        updateNukeTrajectory: vi.fn(),
      } as any,
      { nukeAllianceSafetyDuration: () => 0 } as any,
    );
    (controller as any).ghostUnit = {
      buildableUnit: {
        type: UnitType.City,
        canBuild: false,
        canUpgrade: false,
      },
    };
    (controller as any).touchPlacementMode = true;
    (controller as any).touchPreviewTile = 101;
    (controller as any).lastGhostQueryAt = -Infinity;

    controller.renderGhost();
    expect(buildables).toHaveBeenCalledWith(101, [UnitType.City], false);

    (controller as any).moveTouchPreview(200, 200);
    pendingBuildables[0]([
      { type: UnitType.City, canBuild: false, canUpgrade: 42 },
    ]);
    await flushBuildables();

    expect((controller as any).touchPreviewTile).toBe(202);
    expect(buildables).toHaveBeenLastCalledWith(202, [UnitType.City], false);
    expect((controller as any).ghostUnit.buildableUnit).toEqual(
      expect.objectContaining({ canBuild: false, canUpgrade: false }),
    );

    // The live query for the tile the preview moved to still applies.
    pendingBuildables[1]([
      { type: UnitType.City, canBuild: true, canUpgrade: false, cost: 1n },
    ]);
    await flushBuildables();

    expect((controller as any).ghostUnit.buildableUnit).toEqual(
      expect.objectContaining({ canBuild: true, canUpgrade: false }),
    );
  });
});

describe("BuildPreviewController recent ally nuke safety", () => {
  test("passes integer tile coordinates to triggerBlockedFlash for MIRV", () => {
    const triggerBlockedFlash = vi.fn();
    const emitted: unknown[] = [];
    const eventBus = new EventBus();
    eventBus.on(BuildUnitIntentEvent, (e) => emitted.push(e));

    const targetTile = 302; // x = 3, y = 2
    const allySmallId = 7;
    const controller = new BuildPreviewController(
      {
        myPlayer: () => ({
          isAlive: () => true,
          units: () => [],
          alliances: () => [{ id: 1, other: "ally-1", createdAt: 98 }],
        }),
        player: () => ({
          smallID: () => allySmallId,
          isTraitor: () => false,
          isDisconnected: () => false,
        }),
        ticks: () => 100,
        ownerID: () => allySmallId,
        x: (ref: number) => Math.floor(ref / 100),
        y: (ref: number) => ref % 100,
      } as any,
      eventBus,
      {
        ghostStructure: UnitType.MIRV,
        upgradeMultiplier: 1,
        rocketDirectionUp: true,
      } as any,
      {} as any,
      {
        updateGhostPreview: vi.fn(),
        updateNukeTrajectory: vi.fn(),
        triggerBlockedFlash,
      } as any,
      { nukeAllianceSafetyDuration: () => 5 } as any,
    );

    (controller as any).createStructure(targetTile, false, {
      type: UnitType.MIRV,
      canBuild: targetTile,
      canUpgrade: false,
      cost: 100n,
    });

    expect(emitted).toHaveLength(0);
    expect(triggerBlockedFlash).toHaveBeenCalledTimes(1);
    expect(triggerBlockedFlash).toHaveBeenCalledWith(3, 2);
  });

  test("passes integer tile coordinates to triggerBlockedFlash for AtomBomb", () => {
    const triggerBlockedFlash = vi.fn();
    const emitted: unknown[] = [];
    const eventBus = new EventBus();
    eventBus.on(BuildUnitIntentEvent, (e) => emitted.push(e));

    const targetTile = 302; // x = 3, y = 2
    const allySmallId = 7;
    const controller = new BuildPreviewController(
      {
        myPlayer: () => ({
          isAlive: () => true,
          units: () => [],
          alliances: () => [{ id: 1, other: "ally-1", createdAt: 98 }],
        }),
        player: () => ({
          smallID: () => allySmallId,
          isTraitor: () => false,
          isDisconnected: () => false,
        }),
        ticks: () => 100,
        ownerID: () => allySmallId,
        x: (ref: number) => Math.floor(ref / 100),
        y: (ref: number) => ref % 100,
        config: () => ({
          nukeMagnitudes: () => ({ inner: 12, outer: 30 }),
          nukeAllianceBreakThreshold: () => 0,
        }),
        forEachTileInCircle: (
          tile: number,
          _r: number,
          cb: (t: number, d2: number) => boolean | void,
        ) => {
          cb(tile, 0);
        },
        circleSearch: (
          tile: number,
          _r: number,
          cb: (t: number, d2: number) => boolean,
        ) => {
          cb(tile, 0);
        },
        nearbyUnits: () => [],
      } as any,
      eventBus,
      {
        ghostStructure: UnitType.AtomBomb,
        upgradeMultiplier: 1,
        rocketDirectionUp: true,
      } as any,
      {} as any,
      {
        updateGhostPreview: vi.fn(),
        updateNukeTrajectory: vi.fn(),
        triggerBlockedFlash,
      } as any,
      { nukeAllianceSafetyDuration: () => 5 } as any,
    );

    (controller as any).createStructure(targetTile, false, {
      type: UnitType.AtomBomb,
      canBuild: targetTile,
      canUpgrade: false,
      cost: 100n,
    });

    expect(emitted).toHaveLength(0);
    expect(triggerBlockedFlash).toHaveBeenCalledTimes(1);
    expect(triggerBlockedFlash).toHaveBeenCalledWith(3, 2);
  });
});

describe("BuildPreviewController synchronous rangeWarning, allowBetrayal, and NukeLaunchBlocked", () => {
  function createNukeBetrayalFixture(
    unitType: UnitType = UnitType.AtomBomb,
    initialX = 5,
    initialY = 5,
  ) {
    let worldX = initialX;
    let worldY = initialY;
    let currentTick = 10;
    let updates: Record<number, unknown[]> | null = null;
    const width = 20;
    const pendingBuildables: Array<{
      tile: number | undefined;
      resolve: (units: unknown[]) => void;
    }> = [];
    const allies: any[] = [];
    let allyStructureTile: number | null = null;
    let tileOwner: any = {
      isPlayer: () => false,
    };

    const myPlayer: any = {
      smallID: () => 1,
      gold: () => 1000n,
      isAlive: () => true,
      readyMissileCount: () => 5,
      units: (type: UnitType) =>
        type === UnitType.MissileSilo
          ? [
              {
                isActive: () => true,
                isInCooldown: () => false,
                isUnderConstruction: () => false,
                tile: () => 0,
              },
            ]
          : [],
      allies: () => allies,
      isOnSameTeam: () => false,
      isAlliedWith: (other: any) =>
        allies.some((a) => a.smallID() === other.smallID()),
      buildables: vi.fn(
        (tile: number | undefined) =>
          new Promise<unknown[]>((resolve) => {
            pendingBuildables.push({ tile, resolve });
          }),
      ),
    };

    const game = {
      ticks: () => currentTick,
      isValidCoord: (x: number, y: number) =>
        x >= 0 && y >= 0 && x < width && y < width,
      ref: (x: number, y: number) => y * width + x,
      x: (t: number) => t % width,
      y: (t: number) => Math.floor(t / width),
      height: () => width,
      isImpassable: () => false,
      myPlayer: () => myPlayer,
      players: () => [myPlayer, ...allies],
      units: () => [],
      owner: () => tileOwner,
      updatesSinceLastTick: () => updates,
      config: () => ({
        samRange: () => 10,
        nukeMagnitudes: () => ({ inner: 2, outer: 4 }),
        nukeAllianceBreakThreshold: () => 100,
        trainStationMaxRange: () => 10,
        defensePostRange: () => 10,
      }),
      anyUnitNearby: (
        targetTile: number,
        radius: number,
        _types: unknown,
        predicate: (unit: unknown) => boolean,
      ) => {
        if (allyStructureTile === null || allies.length === 0) return false;
        const dx = (allyStructureTile % width) - (targetTile % width);
        const dy =
          Math.floor(allyStructureTile / width) -
          Math.floor(targetTile / width);
        if (dx * dx + dy * dy > radius * radius) return false;
        return allies.some((owner) => predicate({ owner: () => owner }));
      },
      nearbyUnits: () => [],
      circleSearch: () => {},
      forEachTileInCircle: () => {},
    };

    const transformHandler = {
      screenToWorldCoordinates: () => ({
        x: Math.floor(worldX),
        y: Math.floor(worldY),
      }),
      screenToWorldCoordinatesFloat: () => ({ x: worldX, y: worldY }),
    };

    const updateGhostPreview = vi.fn();
    const updateNukeTrajectory = vi.fn();
    const triggerBlockedFlash = vi.fn();
    const view = {
      updateGhostPreview,
      updateNukeTrajectory,
      triggerBlockedFlash,
    };

    const uiState: any = {
      ghostStructure: unitType,
      rocketDirectionUp: true,
      upgradeMultiplier: 1,
    };

    const userSettings: any = {
      nukeAllianceSafetyDuration: () => 0,
      cursorCostLabel: () => false,
      snapBuildPreview: () => false,
    };

    const eventBus = new EventBus();
    const emitted: unknown[] = [];
    vi.spyOn(eventBus, "emit").mockImplementation((e) => {
      emitted.push(e);
    });

    const controller = new BuildPreviewController(
      game as any,
      eventBus,
      uiState,
      transformHandler as any,
      view as any,
      userSettings,
    );
    (controller as any).ghostUnit = {
      buildableUnit: {
        type: unitType,
        canBuild: 105,
        canUpgrade: false,
        cost: 10n,
        overlappingRailroads: [],
        ghostRailPaths: [],
      },
    };
    (controller as any).ghostResolved = true;
    (controller as any).resolvedGhostTile = initialY * width + initialX;

    return {
      controller,
      game,
      myPlayer,
      allies,
      pendingBuildables,
      updateGhostPreview,
      triggerBlockedFlash,
      emitted,
      setCoords: (x: number, y: number) => {
        worldX = x;
        worldY = y;
      },
      setTick: (t: number) => {
        currentTick = t;
      },
      setAllyStructureTile: (tile: number | null) => {
        allyStructureTile = tile;
      },
      setTileOwner: (owner: any) => {
        tileOwner = owner;
      },
      setUpdates: (nextUpdates: Record<number, unknown[]> | null) => {
        updates = nextUpdates;
      },
    };
  }

  test("cursorLoop updates rangeWarning synchronously while buildables() is pending and memoizes by (tileRef, tick)", () => {
    const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
    const c = f.controller as any;
    const checkSpy = vi.spyOn(c, "checkRangeWarning");

    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly);

    // Seed initial preview at tile (5, 5) = 105 with no warning
    c.lastGhostData = c.buildGhostPreviewData(105, "none");
    c.cursorLoop();
    expect(checkSpy).toHaveBeenCalledTimes(1);
    expect(c.currentRangeWarning).toBe("none");

    // Moving mouse via moveGhost must NOT run checkRangeWarning directly
    f.setCoords(6, 5);
    f.setAllyStructureTile(6 * 1 + 5 * 20); // tile 106
    c.moveGhost(new MouseMoveEvent(60, 50));
    expect(checkSpy).toHaveBeenCalledTimes(1);
    expect(c.isQueryInFlight).toBe(true);
    expect(f.pendingBuildables).toHaveLength(1);

    // cursorLoop updates rangeWarning synchronously even while buildables() is in flight
    c.cursorLoop();
    expect(checkSpy).toHaveBeenCalledTimes(2);
    expect(c.currentRangeWarning).toBe("traitor");
    expect(c.lastGhostData.rangeWarning).toBe("traitor");
    expect(f.updateGhostPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ rangeWarning: "traitor" }),
    );

    // Same tile and same tick -> memoized (no redundant recompute)
    c.cursorLoop();
    expect(checkSpy).toHaveBeenCalledTimes(2);

    // Tick changes -> recomputes
    f.setTick(11);
    c.cursorLoop();
    expect(checkSpy).toHaveBeenCalledTimes(3);

    // Tile changes -> recomputes
    f.setCoords(15, 15);
    c.cursorLoop();
    expect(checkSpy).toHaveBeenCalledTimes(4);
    expect(c.currentRangeWarning).toBe("none");
  });

  test("resolving a stale player.buildables() promise does not clobber a newer synchronous rangeWarning", async () => {
    const f = createNukeBetrayalFixture(UnitType.HydrogenBomb, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly);

    // Initial preview shows "none" at tile 105; dispatch buildables query
    c.lastGhostData = c.buildGhostPreviewData(105, "none");
    c.renderGhost();
    expect(f.pendingBuildables).toHaveLength(1);

    // While buildables() is still in flight, ally moves into blast radius on next tick
    f.setTick(11);
    f.setAllyStructureTile(105);
    c.cursorLoop();
    expect(c.currentRangeWarning).toBe("traitor");
    expect(c.lastGhostData.rangeWarning).toBe("traitor");

    // Stale pre-await buildables() resolves; synchronous "traitor" warning must survive
    f.pendingBuildables[0].resolve([
      {
        type: UnitType.HydrogenBomb,
        canBuild: 105,
        canUpgrade: false,
        cost: 10n,
        overlappingRailroads: [],
        ghostRailPaths: [],
      },
    ]);
    await Promise.resolve();

    expect(c.ghostResolved).toBe(true);
    expect(c.lastGhostData.canBuild).toBe(true);
    expect(c.currentRangeWarning).toBe("traitor");
    expect(c.lastGhostData.rangeWarning).toBe("traitor");
  });

  test.each([UnitType.AtomBomb, UnitType.HydrogenBomb])(
    "createStructure for %s forwards allowBetrayal from renderedWarning",
    (nukeType) => {
      const f = createNukeBetrayalFixture(nukeType, 5, 5);
      const c = f.controller as any;
      c.lastGhostData = c.buildGhostPreviewData(105, "traitor");
      c.renderedWarningUnitType = nukeType;

      c.renderedWarningTileRef = 105;
      c.renderedWarning = "traitor";
      c.createStructure(105);
      c.renderedWarning = "none";
      c.createStructure(105);
      c.renderedWarning = "breaksAlliance";
      c.createStructure(105);
      // Mismatched renderedWarningTileRef without jitter match must not allow betrayal
      c.renderedWarningTileRef = 106;
      c.renderedWarning = "traitor";
      c.renderedWarningScreenPos = null;
      c.createStructure(105);

      const intents = f.emitted.filter(
        (e): e is BuildUnitIntentEvent => e instanceof BuildUnitIntentEvent,
      );
      expect(intents).toHaveLength(4);
      expect(intents[0].allowBetrayal).toBe(true);
      expect(intents[1].allowBetrayal).toBe(false);
      expect(intents[2].allowBetrayal).toBe(false);
      expect(intents[3].allowBetrayal).toBe(false);
    },
  );

  test("createStructure for MIRV derives allowBetrayal from rendered rAF frame state", () => {
    const f = createNukeBetrayalFixture(UnitType.MIRV, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    const traitorAlly = {
      smallID: () => 3,
      isPlayer: () => true,
      isTraitor: () => true,
      isDisconnected: () => false,
    };
    const disconnectedAlly = {
      smallID: () => 4,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => true,
    };
    const enemyPlayer = {
      smallID: () => 5,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly, traitorAlly, disconnectedAlly);

    const buildMirvWithOwner = (owner: any) => {
      c.ghostUnit = {
        buildableUnit: {
          type: UnitType.MIRV,
          canBuild: 105,
          canUpgrade: false,
          cost: 10n,
          overlappingRailroads: [],
          ghostRailPaths: [],
        },
      };
      c.lastGhostData = c.buildGhostPreviewData(105, "none");
      f.setTileOwner(owner);
      c.cursorLoop();
      c.createStructure(105);
    };

    buildMirvWithOwner(enemyPlayer);
    buildMirvWithOwner(loyalAlly);
    buildMirvWithOwner(traitorAlly);
    buildMirvWithOwner(disconnectedAlly);

    const intents = f.emitted.filter(
      (e): e is BuildUnitIntentEvent => e instanceof BuildUnitIntentEvent,
    );
    expect(intents.map((i) => i.allowBetrayal)).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });

  test("tick triggers blocked flash for myPlayer NukeLaunchBlocked updates and ignores others", () => {
    const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
    const c = f.controller as any;
    c.isQueryInFlight = true;

    f.setUpdates({
      [GameUpdateType.NukeLaunchBlocked]: [
        { type: GameUpdateType.NukeLaunchBlocked, playerID: 1, tile: 43 }, // x=3, y=2
        { type: GameUpdateType.NukeLaunchBlocked, playerID: 2, tile: 84 }, // other player
      ],
    });
    f.controller.tick();

    expect(f.triggerBlockedFlash).toHaveBeenCalledTimes(1);
    expect(f.triggerBlockedFlash).toHaveBeenCalledWith(3, 2);
  });

  test("clicking a safe nuke tile and moving cursor onto an ally tile before buildables() resolves still emits allowBetrayal: false", async () => {
    const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly);
    f.setAllyStructureTile(15 * 20 + 15); // tile 315, far from tile 105 (5,5)

    // Preview on safe tile 105 shows "none"
    c.ghostResolved = false;
    c.lastGhostData = c.buildGhostPreviewData(105, "none");
    c.cursorLoop();
    expect(c.currentRangeWarning).toBe("none");

    // Click on safe tile 105 -> queues PendingConfirmation
    c.requestConfirmStructure(new MouseUpEvent(50, 50));
    expect(f.pendingBuildables).toHaveLength(1);

    // Cursor moves onto ally tile 315 and cursorLoop updates warning to "traitor" while buildables() is pending
    f.setCoords(15, 15);
    c.cursorLoop();
    expect(c.currentRangeWarning).toBe("traitor");

    // Resolve click confirmation query -> must use click-time allowBetrayal: false
    f.pendingBuildables[0].resolve([
      {
        type: UnitType.AtomBomb,
        canBuild: 105,
        canUpgrade: false,
        cost: 10n,
        overlappingRailroads: [],
        ghostRailPaths: [],
      },
    ]);
    await Promise.resolve();

    const intents = f.emitted.filter(
      (e): e is BuildUnitIntentEvent => e instanceof BuildUnitIntentEvent,
    );
    expect(intents).toHaveLength(1);
    expect(intents[0].tile).toBe(105);
    expect(intents[0].allowBetrayal).toBe(false);
  });

  test("clicking an ally nuke tile when preview showed traitor and moving away before buildables() resolves still emits allowBetrayal: true", async () => {
    const f = createNukeBetrayalFixture(UnitType.HydrogenBomb, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly);
    f.setAllyStructureTile(105);

    // Preview on tile 105 shows "traitor"
    c.ghostResolved = false;
    c.lastGhostData = c.buildGhostPreviewData(105, "none");
    c.cursorLoop();
    expect(c.currentRangeWarning).toBe("traitor");

    // Click on ally tile 105 -> queues PendingConfirmation
    c.requestConfirmStructure(new MouseUpEvent(50, 50));
    expect(f.pendingBuildables).toHaveLength(1);

    // Cursor moves away to safe tile (15, 15) and cursorLoop clears warning before buildables() resolves
    f.setCoords(15, 15);
    c.cursorLoop();
    expect(c.currentRangeWarning).toBe("none");

    // Resolve click confirmation query -> must preserve click-time allowBetrayal: true
    f.pendingBuildables[0].resolve([
      {
        type: UnitType.HydrogenBomb,
        canBuild: 105,
        canUpgrade: false,
        cost: 10n,
        overlappingRailroads: [],
        ghostRailPaths: [],
      },
    ]);
    await Promise.resolve();

    const intents = f.emitted.filter(
      (e): e is BuildUnitIntentEvent => e instanceof BuildUnitIntentEvent,
    );
    expect(intents).toHaveLength(1);
    expect(intents[0].tile).toBe(105);
    expect(intents[0].allowBetrayal).toBe(true);
  });

  test("MIRV click captures allowBetrayal at click time even if tile is captured by an ally while buildables() awaits", async () => {
    const f = createNukeBetrayalFixture(UnitType.MIRV, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    const enemyPlayer = {
      smallID: () => 5,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly);

    // At click time, tile 105 is owned by enemy
    c.ghostResolved = false;
    f.setTileOwner(enemyPlayer);
    c.requestConfirmStructure(new MouseUpEvent(50, 50));
    expect(f.pendingBuildables).toHaveLength(1);

    // Before buildables() resolves, ally captures tile 105
    f.setTileOwner(loyalAlly);

    f.pendingBuildables[0].resolve([
      {
        type: UnitType.MIRV,
        canBuild: 105,
        canUpgrade: false,
        cost: 10n,
        overlappingRailroads: [],
        ghostRailPaths: [],
      },
    ]);
    await Promise.resolve();

    const intents = f.emitted.filter(
      (e): e is BuildUnitIntentEvent => e instanceof BuildUnitIntentEvent,
    );
    expect(intents).toHaveLength(1);
    expect(intents[0].tile).toBe(105);
    expect(intents[0].allowBetrayal).toBe(false);
  });

  test("desktop click jitter within 8px allows betrayal after traitor rAF, while sub-frame flick from safe tile blocks", () => {
    const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly);
    f.setAllyStructureTile(105); // (5, 5), outer radius 4 covers (6, 5) = 106 too

    // Coordinate-aware transformHandler (10px per tile)
    c.transformHandler = {
      screenToWorldCoordinates: (sx: number, sy: number) => ({
        x: Math.floor(sx / 10),
        y: Math.floor(sy / 10),
      }),
      screenToWorldCoordinatesFloat: (sx: number, sy: number) => ({
        x: sx / 10,
        y: sy / 10,
      }),
    };

    // 1. Hover at (58, 55) -> tile (5,5) = 105, rAF renders "traitor"
    c.mousePos.x = 58;
    c.mousePos.y = 55;
    c.lastGhostData = c.buildGhostPreviewData(105, "none");
    c.cursorLoop();
    expect(c.renderedWarning).toBe("traitor");

    // 2. Click jitters 4px to (62, 55) -> adjacent tile (6,5) = 106 (still traitor)
    c.resolvedGhostTile = 106;
    c.requestConfirmStructure(new MouseUpEvent(62, 55));

    // 3. Click jumps 25px (> 8px) to (83, 55) -> tile (8,5) = 108 before rAF
    c.resolvedGhostTile = 108;
    c.requestConfirmStructure(new MouseUpEvent(83, 55));

    // 4. Render "none" at (149, 150) -> tile (14, 15) = 314 (ally at (19, 15) = 319 is
    //    distance 5 > outer=4), then flick 2px across tile boundary to (151, 150) -> tile 315
    //    (distance 4 <= outer=4 -> traitor) before rAF.
    f.setAllyStructureTile(319);
    c.mousePos.x = 149;
    c.mousePos.y = 150;
    c.cursorLoop();
    expect(c.renderedWarning).toBe("none");
    c.resolvedGhostTile = 315;
    c.requestConfirmStructure(new MouseUpEvent(151, 150));

    const intents = f.emitted.filter(
      (e): e is BuildUnitIntentEvent => e instanceof BuildUnitIntentEvent,
    );
    expect(intents.map((i) => i.allowBetrayal)).toEqual([true, false, false]);
    expect(intents[2].tile).toBe(315);
  });

  test("cursorLoop resets rangeWarning and renderedWarning on non-finite world coordinates", () => {
    const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly);
    f.setAllyStructureTile(105);
    c.lastGhostData = c.buildGhostPreviewData(105, "none");
    c.cursorLoop();
    expect(c.currentRangeWarning).toBe("traitor");
    expect(c.renderedWarning).toBe("traitor");

    f.setCoords(Number.NaN, 5);
    c.cursorLoop();
    expect(c.currentRangeWarning).toBe("none");
    expect(c.renderedWarning).toBe("none");
  });

  test("touch tap and Enter confirm use direct touchPreviewTile and require rendered rAF frame", () => {
    const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
    const c = f.controller as any;
    const rafSpy = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation(() => 1);
    try {
      f.controller.init();
      const loyalAlly = {
        smallID: () => 2,
        isPlayer: () => true,
        isTraitor: () => false,
        isDisconnected: () => false,
      };
      f.allies.push(loyalAlly);
      f.setAllyStructureTile(105);

      c.touchPlacementMode = true;
      c.touchPreviewTile = 105;
      // Simulate 1-ULP screenToWorld drift returning tile (4, 5) instead of (5, 5)
      c.transformHandler = {
        screenToWorldCoordinates: () => ({ x: 4, y: 5 }),
        screenToWorldCoordinatesFloat: () => ({ x: 5.5, y: 5.5 }),
        worldToScreenCoordinates: () => ({ x: 55, y: 55 }),
      };

      // Before first rAF paint -> allowBetrayal is false, tile is still 105 (direct touchPreviewTile)
      c.resolvedGhostTile = 105;
      c.handleTouchPlacement(new TouchGhostPlacementEvent(55, 55));
      EventBus.prototype.emit.call(
        c.eventBus,
        new ConfirmGhostStructureEvent(false),
      );

      // After rAF paint -> both touch tap and Enter confirm emit tile 105 with allowBetrayal: true
      c.lastGhostData = c.buildGhostPreviewData(105, "none");
      c.cursorLoop();
      expect(c.renderedWarning).toBe("traitor");
      c.handleTouchPlacement(new TouchGhostPlacementEvent(55, 55));
      EventBus.prototype.emit.call(
        c.eventBus,
        new ConfirmGhostStructureEvent(false),
      );

      const intents = f.emitted.filter(
        (e): e is BuildUnitIntentEvent => e instanceof BuildUnitIntentEvent,
      );
      expect(intents).toHaveLength(4);
      expect(intents.map((i) => i.tile)).toEqual([105, 105, 105, 105]);
      expect(intents.map((i) => i.allowBetrayal)).toEqual([
        false,
        false,
        true,
        true,
      ]);
    } finally {
      rafSpy.mockRestore();
    }
  });

  test("recent ally nuke safety does not consume usedSafetyAllies when allowBetrayal is false", () => {
    const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly);
    f.setAllyStructureTile(105);
    f.myPlayer.alliances = () => [{ id: 99, other: "ally-2", createdAt: 9 }];
    (f.game as any).player = () => loyalAlly;
    (f.game as any).nearbyUnits = () => [{ unit: { owner: () => loyalAlly } }];
    c.userSettings.nukeAllianceSafetyDuration = () => 5;

    // 1. Accidental click before rAF (allowBetrayal: false) -> blocked & flashes, but preserves safety
    c.createStructure(105, false, undefined, false, false);
    expect(f.triggerBlockedFlash).toHaveBeenCalledTimes(1);
    expect(c.usedSafetyAllies.has(99)).toBe(false);

    // 2. Deliberate click after rAF (allowBetrayal: true) -> still gets the 1-shot safety block
    c.createStructure(105, false, undefined, false, true);
    expect(f.triggerBlockedFlash).toHaveBeenCalledTimes(2);
    expect(c.usedSafetyAllies.has(99)).toBe(true);

    // 3. Second deliberate click -> launches!
    c.createStructure(105, false, undefined, false, true);
    const intents = f.emitted.filter(
      (e): e is BuildUnitIntentEvent => e instanceof BuildUnitIntentEvent,
    );
    expect(intents).toHaveLength(1);
    expect(intents[0].allowBetrayal).toBe(true);
  });

  test.each(["traitor", "disconnected"] as const)(
    "recent ally nuke safety does not block a %s ally",
    (state) => {
      const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
      const c = f.controller as any;
      const noMarkAlly = {
        smallID: () => 2,
        isPlayer: () => true,
        isTraitor: () => state === "traitor",
        isDisconnected: () => state === "disconnected",
      };
      f.allies.push(noMarkAlly);
      f.setAllyStructureTile(105);
      f.myPlayer.alliances = () => [{ id: 99, other: "ally-2", createdAt: 9 }];
      (f.game as any).player = () => noMarkAlly;
      (f.game as any).nearbyUnits = () => [
        { unit: { owner: () => noMarkAlly } },
      ];
      c.userSettings.nukeAllianceSafetyDuration = () => 5;

      c.createStructure(105, false, undefined, false, false);

      expect(f.triggerBlockedFlash).not.toHaveBeenCalled();
      const intents = f.emitted.filter(
        (e): e is BuildUnitIntentEvent => e instanceof BuildUnitIntentEvent,
      );
      expect(intents).toHaveLength(1);
      expect(intents[0].allowBetrayal).toBe(false);
    },
  );

  test("single-pass checkRangeWarning detects tile-threshold betrayal and prioritizes traitor over breaksAlliance", () => {
    const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    const traitorAlly = {
      smallID: () => 3,
      isPlayer: () => true,
      isTraitor: () => true,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly, traitorAlly);
    (f.game as any).config = () => ({
      nukeMagnitudes: () => ({ inner: 2, outer: 4 }),
      nukeAllianceBreakThreshold: () => 1,
    });
    const owners = new Map<number, number>([
      [105, 3],
      [106, 3],
      [107, 2],
      [108, 2],
    ]);
    (f.game as any).ownerID = (t: number) => owners.get(t) ?? 0;
    const scanSpy = vi.fn(
      (
        _tile: number,
        _r: number,
        fn: (t: number, d2: number) => boolean | void,
      ) => {
        for (const t of owners.keys()) {
          if (fn(t, 0) === false) return;
        }
      },
    );
    (f.game as any).forEachTileInCircle = scanSpy;

    // Even though traitorAlly hits threshold first, loyalAlly also exceeds threshold -> "traitor" in 1 scan
    expect(c.checkRangeWarning(105)).toBe("traitor");
    expect(scanSpy).toHaveBeenCalledTimes(1);
  });

  test("stale buildables response from impassable tile is discarded after cursor moves to valid ally tile", async () => {
    const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly);
    f.setAllyStructureTile(106);

    // Query starts on impassable tile (5, 5) -> tileRef = undefined
    (f.game as any).isImpassable = (t: number) => t === 105;
    c.renderGhost();
    expect(f.pendingBuildables).toHaveLength(1);
    expect(f.pendingBuildables[0].tile).toBeUndefined();

    // Cursor moves to valid ally tile (6, 5) = 106 and ghost preview is active
    f.setCoords(6, 5);
    c.lastGhostData = c.buildGhostPreviewData(106, "traitor");
    c.cursorLoop();
    expect(c.currentRangeWarning).toBe("traitor");

    // Stale impassable buildables response arrives -> must be discarded, not wipe lastGhostData
    f.pendingBuildables[0].resolve([]);
    await Promise.resolve();
    await Promise.resolve();

    expect(c.lastGhostData).not.toBeNull();
    expect(c.currentRangeWarning).toBe("traitor");
  });

  test("pre-paint click and lastGhostData === null send allowBetrayal: false", () => {
    const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly);
    f.setAllyStructureTile(105);

    // No rAF has painted yet (lastGhostData is null)
    c.syncRangeWarning(105);
    expect(c.currentRangeWarning).toBe("traitor");
    c.requestConfirmStructure(new MouseUpEvent(50, 50));

    const intents = f.emitted.filter(
      (e): e is BuildUnitIntentEvent => e instanceof BuildUnitIntentEvent,
    );
    expect(intents).toHaveLength(1);
    expect(intents[0].allowBetrayal).toBe(false);
  });

  test("tick does not upload ghost preview directly; cursorLoop owns WebGL uploads on rAF", () => {
    const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly);
    c.isQueryInFlight = true;
    c.lastGhostData = c.buildGhostPreviewData(105, "none");
    c.cursorLoop();
    f.updateGhostPreview.mockClear();

    // Ally enters blast zone on new tick
    f.setTick(11);
    f.setAllyStructureTile(105);
    f.controller.tick();
    expect(f.updateGhostPreview).not.toHaveBeenCalled();

    // Next rAF updates warning and uploads to WebGL
    c.cursorLoop();
    expect(f.updateGhostPreview).toHaveBeenCalledTimes(1);
    expect(f.updateGhostPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ rangeWarning: "traitor" }),
    );
  });

  test("confirmationBatchSize splits queued confirmations with differing allowBetrayal", () => {
    const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
    const c = f.controller as any;
    const first = {
      tile: 105,
      ghostType: UnitType.AtomBomb,
      preventStacking: false,
      ghostGeneration: 0,
      endsPlacement: false,
      allowBetrayal: false,
      upgradeMultiplier: 1,
    };
    const second = { ...first, allowBetrayal: true };
    c.pendingConfirmations.push(first, second);
    expect(c.confirmationBatchSize(first)).toBe(1);
  });

  test("confirmationBatchSize splits queued confirmations with differing upgradeMultiplier", () => {
    const f = createNukeBetrayalFixture(UnitType.AtomBomb, 5, 5);
    const c = f.controller as any;
    const first = {
      tile: 105,
      ghostType: UnitType.AtomBomb,
      preventStacking: false,
      ghostGeneration: 0,
      endsPlacement: false,
      allowBetrayal: false,
      upgradeMultiplier: 5,
    };
    const second = { ...first, upgradeMultiplier: 10 };
    c.pendingConfirmations.push(first, second);
    expect(c.confirmationBatchSize(first)).toBe(1);
  });

  test("MIRV mid-frame tile flip from enemy to ally sends allowBetrayal: false until rAF renders ally", () => {
    const f = createNukeBetrayalFixture(UnitType.MIRV, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    const enemyPlayer = {
      smallID: () => 5,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly);
    c.lastGhostData = c.buildGhostPreviewData(105, "none");

    // rAF renders enemy tile
    f.setTileOwner(enemyPlayer);
    c.cursorLoop();

    // Mid-frame flip: ally conquers tile 105 before click (no rAF in between)
    f.setTileOwner(loyalAlly);
    c.requestConfirmStructure(new MouseUpEvent(50, 50));

    // Now re-equip MIRV, let rAF render the ally tile, and click deliberately
    c.ghostUnit = {
      buildableUnit: {
        type: UnitType.MIRV,
        canBuild: 105,
        canUpgrade: false,
        cost: 10n,
        overlappingRailroads: [],
        ghostRailPaths: [],
      },
    };
    c.uiState.ghostStructure = UnitType.MIRV;
    c.ghostResolved = true;
    c.resolvedGhostTile = 105;
    c.lastGhostData = c.buildGhostPreviewData(105, "none");
    c.cursorLoop();
    c.requestConfirmStructure(new MouseUpEvent(50, 50));

    const intents = f.emitted.filter(
      (e): e is BuildUnitIntentEvent => e instanceof BuildUnitIntentEvent,
    );
    expect(intents.map((i) => i.allowBetrayal)).toEqual([false, true]);
  });

  test("MIRV cursorLoop updates rangeWarning to traitor only over loyal allies", () => {
    const f = createNukeBetrayalFixture(UnitType.MIRV, 5, 5);
    const c = f.controller as any;
    const loyalAlly = {
      smallID: () => 2,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    const traitorAlly = {
      smallID: () => 3,
      isPlayer: () => true,
      isTraitor: () => true,
      isDisconnected: () => false,
    };
    const disconnectedAlly = {
      smallID: () => 4,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => true,
    };
    const enemy = {
      smallID: () => 5,
      isPlayer: () => true,
      isTraitor: () => false,
      isDisconnected: () => false,
    };
    f.allies.push(loyalAlly, traitorAlly, disconnectedAlly);
    c.lastGhostData = c.buildGhostPreviewData(105, "none");

    f.setTileOwner(loyalAlly);
    c.cursorLoop();
    expect(f.updateGhostPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ rangeWarning: "traitor" }),
    );

    f.setTick(11);
    f.setTileOwner(traitorAlly);
    c.cursorLoop();
    expect(f.updateGhostPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ rangeWarning: "none" }),
    );

    f.setTick(12);
    f.setTileOwner(disconnectedAlly);
    c.cursorLoop();
    expect(f.updateGhostPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ rangeWarning: "none" }),
    );

    f.setTick(13);
    f.setTileOwner(enemy);
    c.cursorLoop();
    expect(f.updateGhostPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ rangeWarning: "none" }),
    );
  });
});
