vi.mock("lit", () => ({
  html: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    strings,
    values,
  }),
  LitElement: class extends EventTarget {
    requestUpdate() {}
  },
}));

vi.mock("lit/decorators.js", () => ({
  customElement: () => (clazz: unknown) => clazz,
  state: () => () => {},
  property: () => () => {},
  query: () => () => {},
}));

vi.mock("../../../../src/client/Utils", () => ({
  translateText: vi.fn((key: string) => key),
  renderDuration: vi.fn(),
}));
vi.mock("@openfront/engine-lib/Format", () => ({
  renderNumber: vi.fn(),
  renderTroops: vi.fn(),
}));

vi.mock("../../../../src/client/components/ui/ActionButton", () => ({
  actionButton: vi.fn((props: unknown) => props),
}));

vi.mock("../../../../src/client/components/LevelBadge", () => ({}));

vi.mock("../../../../src/client/InGameModal", () => ({
  showInGameConfirm: vi.fn(),
  showInGameAlert: vi.fn(),
}));

import {
  emptyPlayerActions,
  PlayerPanel,
} from "../../../../src/client/hud/layers/PlayerPanel";
import { PlayerView } from "../../../../src/client/view";

describe("PlayerPanel - alliance countdown keeps updating after local player death", () => {
  let panel: PlayerPanel;

  beforeEach(() => {
    panel = new PlayerPanel();
    (panel as any).requestUpdate = vi.fn();
    (panel as any).isVisible = true;
    (panel as any).tile = { x: 0, y: 0 };
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function makeGame(alive: () => boolean) {
    const myPlayer = {
      isAlive: alive,
      actions: () => Promise.resolve({ interaction: {} }),
    } as unknown as PlayerView;
    return {
      owner: () => null,
      myPlayer: () => myPlayer,
      ticks: () => 100,
    };
  }

  test("tick() repaints while the panel is visible and the local player is alive", async () => {
    (panel as any).g = makeGame(() => true);

    await (panel as any).tick();

    expect((panel as any).requestUpdate).toHaveBeenCalledTimes(1);
  });

  test("tick() keeps repainting after the local player dies so the alliance countdown continues updating", async () => {
    let alive = true;
    (panel as any).g = makeGame(() => alive);

    await (panel as any).tick();
    expect((panel as any).requestUpdate).toHaveBeenCalledTimes(1);

    // Local player dies while the panel stays open.
    alive = false;
    await (panel as any).tick();

    expect((panel as any).requestUpdate).toHaveBeenCalledTimes(2);
  });

  test("tick() counts the alliance down in whole seconds and clears it once expired", async () => {
    let expiresAt = 705;
    const myPlayer = {
      isAlive: () => true,
      actions: () =>
        Promise.resolve({ interaction: { allianceInfo: { expiresAt } } }),
    } as unknown as PlayerView;
    (panel as any).g = {
      owner: () => null,
      myPlayer: () => myPlayer,
      ticks: () => 100,
    };

    // 605 ticks left is 60.5 seconds, shown as 60.
    await (panel as any).tick();
    expect((panel as any).allianceExpirySeconds).toBe(60);

    expiresAt = 100;
    await (panel as any).tick();
    expect((panel as any).allianceExpirySeconds).toBeNull();
    expect((panel as any).allianceExpiryText).toBeNull();
  });

  test("tick() drops my countdown once I am dead, whoever the panel shows", async () => {
    let alive = true;
    const game = makeGame(() => alive);
    (game.myPlayer() as any).actions = () =>
      Promise.resolve({ interaction: { allianceInfo: { expiresAt: 705 } } });
    (panel as any).g = game;
    await (panel as any).tick();
    expect((panel as any).allianceExpirySeconds).toBe(60);

    alive = false;
    panel.show(emptyPlayerActions(), 5);
    await (panel as any).tick();
    expect((panel as any).allianceExpirySeconds).toBeNull();
    expect((panel as any).allianceExpiryText).toBeNull();
  });

  test("tick() does not repaint when the panel is hidden", async () => {
    (panel as any).g = makeGame(() => true);
    (panel as any).isVisible = false;

    await (panel as any).tick();

    expect((panel as any).requestUpdate).not.toHaveBeenCalled();
  });
});
