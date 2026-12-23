import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HoverHighlightController } from "../../../src/client/controllers/HoverHighlightController";
import {
  AllianceViewEvent,
  MouseMoveEvent,
} from "../../../src/client/InputHandler";
import { setup } from "../../util/Setup";

describe("HoverHighlightController", () => {
  let game: any;
  let eventBus: any;
  let transformHandler: any;
  let view: any;
  let frames: Map<number, () => void>;

  beforeEach(async () => {
    frames = new Map();
    let frameID = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
      frames.set(++frameID, callback);
      return frameID;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    game = await setup(
      "giantworldmap",
      { infiniteGold: true, instantBuild: true },
      [new PlayerInfo("player1", PlayerType.Human, null, "player1_id")],
    );

    eventBus = { on: vi.fn() };
    transformHandler = {
      screenToWorldCoordinatesFloat: vi
        .fn()
        .mockReturnValue({ x: 100.5, y: 200.5 }),
      screenToWorldCoordinates: vi
        .fn()
        .mockImplementation((x, y) => ({ x, y })),
    };
    view = {
      setMouseWorldPos: vi.fn(),
      setHighlightOwner: vi.fn(),
      setAllies: vi.fn(),
    };
  });

  afterEach(() => vi.unstubAllGlobals());

  function nextFrame() {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback());
  }

  describe("alliance view", () => {
    let player1: any;
    let player2: any;
    let moveMouse: (e: MouseMoveEvent) => void;
    let setAllianceViewHeld: (e: AllianceViewEvent) => void;
    let ui: HoverHighlightController;
    let dispose: () => void;

    beforeEach(() => {
      player1 = game.player("player1_id");
      player2 = game.addPlayer(
        new PlayerInfo("player2", PlayerType.Human, null, "player2_id"),
      );
      player1.conquer(game.ref(200, 200));
      player2.conquer(game.ref(210, 200));

      ui = new HoverHighlightController(game, eventBus, transformHandler, view);
      dispose = ui.init();
      moveMouse = eventBus.on.mock.calls[0][1];
      setAllianceViewHeld = eventBus.on.mock.calls[1][1];
    });

    function ally(a: any, b: any) {
      const request = a.createAllianceRequest(b);
      request.accept();
    }

    it("shows the hovered player's allies while the key is held", () => {
      ally(player1, player2);
      moveMouse(new MouseMoveEvent(200, 200));
      expect(view.setAllies).not.toHaveBeenCalled();

      setAllianceViewHeld(new AllianceViewEvent(true));
      expect(view.setAllies).toHaveBeenLastCalledWith([player2.smallID()]);

      setAllianceViewHeld(new AllianceViewEvent(false));
      expect(view.setAllies).toHaveBeenLastCalledWith([]);
    });

    it("follows the cursor to another player", () => {
      const player3 = game.addPlayer(
        new PlayerInfo("player3", PlayerType.Human, null, "player3_id"),
      );
      ally(player1, player3);
      setAllianceViewHeld(new AllianceViewEvent(true));
      moveMouse(new MouseMoveEvent(200, 200));
      expect(view.setAllies).toHaveBeenLastCalledWith([player3.smallID()]);

      moveMouse(new MouseMoveEvent(210, 200));
      expect(view.setAllies).toHaveBeenLastCalledWith([]);
    });

    it("follows the map when it moves under a still cursor", () => {
      ally(player1, player2);
      moveMouse(new MouseMoveEvent(205, 200));
      setAllianceViewHeld(new AllianceViewEvent(true));
      expect(view.setAllies).toHaveBeenLastCalledWith([]);

      transformHandler.screenToWorldCoordinates = (x: number, y: number) => ({
        x: x - 5,
        y,
      });
      nextFrame();
      expect(view.setAllies).toHaveBeenLastCalledWith([player2.smallID()]);
    });

    it("stops following the map when the game is closed", () => {
      nextFrame();
      expect(frames.size).toBe(1);
      dispose();
      expect(frames.size).toBe(0);
    });

    it("turns off over unowned land", () => {
      ally(player1, player2);
      setAllianceViewHeld(new AllianceViewEvent(true));
      moveMouse(new MouseMoveEvent(200, 200));
      expect(view.setAllies).toHaveBeenLastCalledWith([player2.smallID()]);

      moveMouse(new MouseMoveEvent(205, 200));
      expect(view.setAllies).toHaveBeenLastCalledWith([]);
    });

    it("picks up an alliance formed while the key is held", () => {
      moveMouse(new MouseMoveEvent(200, 200));
      setAllianceViewHeld(new AllianceViewEvent(true));
      ally(player1, player2);

      ui.tick();
      expect(view.setAllies).toHaveBeenLastCalledWith([player2.smallID()]);
    });
  });

  it("sets highlight owner for land tiles and updates mouse world pos", () => {
    const player1 = game.player("player1_id");
    const tile = game.ref(200, 200);
    expect(game.isLand(tile)).toBe(true); // Make sure we are testing on land
    player1.conquer(tile);
    const ui = new HoverHighlightController(
      game,
      eventBus,
      transformHandler,
      view,
    );
    ui.init();

    expect(eventBus.on).toHaveBeenCalledWith(
      MouseMoveEvent,
      expect.any(Function),
    );
    const handler = (eventBus.on as any).mock.calls[0][1];

    handler(new MouseMoveEvent(200, 200));

    expect(transformHandler.screenToWorldCoordinatesFloat).toHaveBeenCalledWith(
      200,
      200,
    );
    expect(view.setMouseWorldPos).toHaveBeenCalledWith(100.5, 200.5);
    expect(view.setHighlightOwner).toHaveBeenCalledWith(player1.smallID());
  });

  it("uses naval hover highlighting when tile is not land", () => {
    const waterTile = game.ref(50, 100);
    expect(game.isWater(waterTile)).toBe(true); // Make sure we are testing on water

    const unit = game
      .player("player1_id")
      .buildUnit(UnitType.Warship, waterTile, { patrolTile: waterTile });

    const ui = new HoverHighlightController(
      game,
      eventBus,
      transformHandler,
      view,
    );
    // enable naval hover behavior
    ui["navalHighlightEnabled"] = () => true;

    ui.init();
    const handler = (eventBus.on as any).mock.calls[0][1];
    handler(new MouseMoveEvent(50, 101));

    expect(view.setHighlightOwner).toHaveBeenCalledWith(unit.owner().smallID());
  });

  it("clears hover highlight when naval hover finds no nearby units", () => {
    const waterTile = game.ref(50, 100);
    expect(game.isWater(waterTile)).toBe(true); // Make sure we are testing on water
    const unit = game
      .player("player1_id")
      .buildUnit(UnitType.Warship, waterTile, { patrolTile: waterTile });

    const ui = new HoverHighlightController(
      game,
      eventBus,
      transformHandler,
      view,
    );
    // enable naval hover behavior
    ui["navalHighlightEnabled"] = () => true;
    ui["lastOwnerID"] = unit.owner().smallID() + 1; // set to a different owner ID to ensure it updates

    ui.init();
    const handler = (eventBus.on as any).mock.calls[0][1];
    handler(new MouseMoveEvent(200, 100)); // >50 tiles from unit
    expect(view.setHighlightOwner).toHaveBeenCalledWith(0);
  });

  it("does not throw over water while the renderer is gone (lost WebGL context)", () => {
    const waterTile = game.ref(50, 100);
    expect(game.isWater(waterTile)).toBe(true);
    game
      .player("player1_id")
      .buildUnit(UnitType.Warship, waterTile, { patrolTile: waterTile });

    // MapRenderer.getSettings() returns {} when it has no renderer.
    view.getSettings = vi.fn().mockReturnValue({});
    const ui = new HoverHighlightController(
      game,
      eventBus,
      transformHandler,
      view,
    );
    ui["lastOwnerID"] = 1;

    ui.init();
    const handler = (eventBus.on as any).mock.calls[0][1];
    expect(() => handler(new MouseMoveEvent(50, 101))).not.toThrow();
    expect(view.setHighlightOwner).toHaveBeenCalledWith(0);
  });
});
