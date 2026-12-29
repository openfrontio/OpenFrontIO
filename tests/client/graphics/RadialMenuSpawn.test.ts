import { vi } from "vitest";

// Mock BuildMenu to avoid importing lit and other ESM-heavy deps in this unit test
vi.mock("../../../src/client/hud/layers/BuildMenu", () => ({
  BuildMenu: class {},
  flattenedBuildTable: [],
}));

// Mock Utils to avoid touching DOM (document) during tests
vi.mock("../../../src/client/Utils", () => ({
  translateText: (key: string) => key,
}));
vi.mock("@openfront/engine-lib/Format", () => ({
  renderNumber: (num: number) => num.toString(),
}));

import { TileRef } from "@openfront/engine-api/game/GameMap";
import { EventBus } from "@openfront/shared/EventBus";
import { RadialMenu } from "../../../src/client/hud/layers/RadialMenu";
import {
  centerButtonElement,
  MenuElementParams,
} from "../../../src/client/hud/layers/RadialMenuElements";

describe("RadialMenu center button - spawn phase", () => {
  it("clicking the center button during the spawn phase spawns on the tile", () => {
    const tile = 42 as TileRef;
    const handleSpawn = vi.fn();
    const handleAttack = vi.fn();
    const closeMenu = vi.fn();

    const params = {
      tile,
      game: { inSpawnPhase: () => true },
      playerActionHandler: { handleSpawn, handleAttack },
      closeMenu,
    } as unknown as MenuElementParams;

    centerButtonElement.action(params);

    expect(handleSpawn).toHaveBeenCalledExactlyOnceWith(tile);
    expect(handleAttack).not.toHaveBeenCalled();
    expect(closeMenu).toHaveBeenCalled();
  });
});

describe("RadialMenu teardown", () => {
  it("cleans up DOM elements and window resize listener on leave-lobby", () => {
    const bus = new EventBus();
    const offSpy = vi.spyOn(bus, "off");
    const menu = new RadialMenu(bus, { subMenu: () => [] } as any, {} as any);
    menu.init();
    menu.showRadialMenu(0, 0);

    const removeSpy = vi.spyOn(window, "removeEventListener");
    document.dispatchEvent(new CustomEvent("leave-lobby"));

    expect(removeSpy).toHaveBeenCalledWith(
      "resize",
      expect.any(Function),
      undefined,
    );
    expect(offSpy).toHaveBeenCalledWith(
      expect.any(Function),
      expect.any(Function),
    );
    expect(document.querySelector(".radial-menu-container")).toBeNull();
  });
});
