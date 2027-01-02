import { EventBus } from "@openfront/shared/EventBus";
import { WarshipSelectionController } from "../../../src/client/controllers/WarshipSelectionController";
import {
  MouseUpEvent,
  UnitSelectionEvent,
} from "../../../src/client/InputHandler";

describe("WarshipSelectionController", () => {
  let game: any;
  let eventBus: any;
  let transformHandler: any;
  let view: any;

  beforeEach(() => {
    game = {
      width: () => 100,
      height: () => 100,
      config: () => ({
        theme: () => ({
          territoryColor: () => ({
            lighten: () => ({ alpha: () => ({ toRgbString: () => "#fff" }) }),
          }),
        }),
      }),
      x: () => 10,
      y: () => 10,
      unitInfo: () => ({ maxHealth: 10, constructionDuration: 5 }),
      myPlayer: () => ({ id: () => 1 }),
      ticks: () => 1,
      updatesSinceLastTick: () => undefined,
    };
    eventBus = { on: vi.fn() };
    transformHandler = {};
    view = { setSelectedUnits: vi.fn() };
  });

  it("tracks the selected unit on single-unit selection (rendering is WebGL)", () => {
    const ui = new WarshipSelectionController(
      game,
      eventBus,
      transformHandler,
      view,
    );
    const unit = {
      id: () => 1,
      type: () => "Warship",
      isActive: () => true,
      tile: () => ({}),
      owner: () => ({}),
    };
    const event = { isSelected: true, unit };
    ui["onUnitSelection"](event as UnitSelectionEvent);
    // selectedUnit is held for game-logic callers (the click handlers). The
    // visual selection box is drawn by WebGL SelectionBoxPass — wired from
    // ClientGameRunner via view.setSelectedUnits([unit.id()]).
    expect(ui["selectedUnit"]).toBe(unit);
  });

  it("clears selection on deselect", () => {
    const ui = new WarshipSelectionController(
      game,
      eventBus,
      transformHandler,
      view,
    );
    const unit = {
      id: () => 1,
      type: () => "Warship",
      isActive: () => true,
      tile: () => ({}),
      owner: () => ({}),
    };
    ui["onUnitSelection"]({ isSelected: true, unit } as UnitSelectionEvent);
    ui["onUnitSelection"]({
      isSelected: false,
      unit: null,
    } as unknown as UnitSelectionEvent);
    expect(ui["selectedUnit"]).toBeNull();
  });

  it("tracks multi-selection list", () => {
    const ui = new WarshipSelectionController(
      game,
      eventBus,
      transformHandler,
      view,
    );
    const units = [
      { id: () => 1, isActive: () => true },
      { id: () => 2, isActive: () => true },
    ];
    ui["onUnitSelection"]({
      isSelected: true,
      unit: null,
      units,
    } as unknown as UnitSelectionEvent);
    expect(ui["multiSelectedWarships"]).toEqual(units);
    expect(ui["selectedUnit"]).toBeNull();
  });

  it("selects another warship right after the selected one was sunk", () => {
    const me = {};
    const sunk: any = { id: () => 1, isActive: () => true };
    const other = {
      id: () => 2,
      isActive: () => true,
      tile: () => 0,
      owner: () => me,
    };
    Object.assign(game, {
      myPlayer: () => me,
      units: () => [other],
      isValidCoord: () => true,
      ref: () => 0,
      isWater: () => true,
      manhattanDist: () => 0,
    });
    transformHandler.screenToWorldCoordinates = () => ({ x: 0, y: 0 });
    const bus = new EventBus();
    const ui = new WarshipSelectionController(
      game,
      bus,
      transformHandler,
      view,
    );
    ui.init();
    bus.emit(new UnitSelectionEvent(sunk, true));

    sunk.isActive = () => false;
    ui.tick();
    bus.emit(new MouseUpEvent(0, 0));

    expect(view.setSelectedUnits).toHaveBeenLastCalledWith([2]);
  });
});
