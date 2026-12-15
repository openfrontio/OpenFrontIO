import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Side-effect import: the @customElement decorator registers <control-panel>
// when the module is evaluated, and a type-only reference would not evaluate it.
import { GameMode, GameType } from "@openfront/engine-api/game/GameTypes";
import { EventBus } from "@openfront/shared/EventBus";
import type { ControlPanel } from "../../src/client/hud/layers/ControlPanel";
import "../../src/client/hud/layers/ControlPanel";
import { OnboardingLowTroopsEvent } from "../../src/client/hud/Onboarding";
import {
  TutorialHighlight,
  TutorialHighlightEvent,
} from "../../src/client/hud/Tutorial";
import type { UIState } from "../../src/client/UIState";
import { UserSettings } from "../../src/client/UserSettings";
import type { GameView } from "../../src/client/view";

describe("control-panel troop bar", () => {
  let panel: ControlPanel;
  // What the fake game reports; a test changes it before a tick.
  let me: {
    troops: number;
    gold: bigint;
    attacking: number[];
    ratePerTick: number;
  };

  const tick = async () => {
    panel.tick();
    await panel.updateComplete;
  };
  const q = <E extends Element = Element>(selector: string) =>
    panel.querySelector<E>(selector);

  beforeEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
    // A veteran: tick() skips the hint code, which needs a real map.
    localStorage.setItem("gamesPlayed", "20");
    new UserSettings().setAttackRatio(0.2);

    me = { troops: 500_000, gold: 1000n, attacking: [], ratePerTick: 123 };
    // The one neighbour, an ally who betrayed someone: what the hints read.
    const traitor = {
      isPlayer: () => true,
      isAlive: () => true,
      isTraitor: () => true,
      isDisconnected: () => false,
    };
    const player = {
      isAlive: () => true,
      id: () => "me",
      smallID: () => 1,
      troops: () => me.troops,
      gold: () => me.gold,
      outgoingAttacks: () => me.attacking.map((troops) => ({ troops })),
      borderTiles: async () => ({ borderTiles: [0] }),
      isAlliedWith: () => true,
    };
    panel = document.createElement("control-panel") as ControlPanel;
    panel.uiState = { attackRatio: 0 } as UIState;
    panel.eventBus = new EventBus();
    panel.game = {
      inSpawnPhase: () => false,
      ticks: () => 0,
      updatesSinceLastTick: () => null,
      myPlayer: () => player,
      neighbors: () => [1],
      ownerID: () => 2,
      playerBySmallID: () => traitor,
      config: () => ({
        maxTroops: () => 1_000_000,
        troopIncreaseRate: () => me.ratePerTick,
        gameConfig: () => ({
          gameMode: GameMode.FFA,
          gameType: GameType.Singleplayer,
        }),
        donateTroops: () => false,
      }),
    } as unknown as GameView;
    document.body.appendChild(panel);
    panel.init();
  });

  afterEach(() => {
    panel.remove();
  });

  it("shows my troops, the cap and the rate per second after a tick", async () => {
    await tick();

    expect(q("[data-troops]")?.textContent?.trim()).toBe("50.0K");
    expect(q("[data-max-troops]")?.textContent?.trim()).toBe("100K");
    // 123 a tick, ten ticks a second, shown in tenths like every troop count.
    expect(q("[data-troop-rate]")?.textContent?.trim()).toBe("+123/s");
  });

  it("shows a falling rate with a minus sign", async () => {
    // Troops above a shrunken cap drain away, so the rate goes below zero.
    me.ratePerTick = -120;
    await tick();

    expect(q("[data-troop-rate]")?.textContent?.trim()).toBe("−120/s");
  });

  it("marks the bar while troops are out attacking, and not otherwise", async () => {
    await tick();
    expect(q("[data-troop-bar]")?.hasAttribute("data-attacking")).toBe(false);

    me.attacking = [20_000, 5_000];
    await tick();
    expect(q("[data-troop-bar]")?.hasAttribute("data-attacking")).toBe(true);

    me.attacking = [];
    await tick();
    expect(q("[data-troop-bar]")?.hasAttribute("data-attacking")).toBe(false);
  });

  it("glides the bar only when troops change a lot", async () => {
    const track = () => q("[data-troop-bar] [data-gliding]");
    const fill = () => q<HTMLElement>("[data-troop-fill]")!;
    await tick();
    expect(fill().style.transform).toBe("scaleX(0.5)");
    expect(track()).toBeNull();

    // A tick's growth jumps: a transition restarted every tick never ends.
    me.troops += 1_000;
    await tick();
    expect(fill().style.transform).toBe("scaleX(0.501)");
    expect(track()).toBeNull();

    // Troops sent out glide.
    me.troops = 300_000;
    me.attacking = [200_000];
    await tick();
    expect(fill().style.transform).toBe("scaleX(0.3)");
    expect(track()).not.toBeNull();

    // The glide runs on: the next tick waits for it.
    me.troops = 301_000;
    await tick();
    expect(fill().style.transform).toBe("scaleX(0.3)");

    // It ended: the bar takes the tick it waited for, at once.
    fill().dispatchEvent(new Event("transitionend", { bubbles: true }));
    await panel.updateComplete;
    expect(fill().style.transform).toBe("scaleX(0.301)");
    expect(track()).toBeNull();
  });

  it("marks the bar while the tutorial's low-troops alert is up", async () => {
    await tick();
    expect(q("[data-troop-bar]")?.hasAttribute("data-alert")).toBe(false);

    panel.eventBus.emit(new OnboardingLowTroopsEvent(true));
    await panel.updateComplete;
    expect(q("[data-troop-bar]")?.hasAttribute("data-alert")).toBe(true);

    panel.eventBus.emit(new OnboardingLowTroopsEvent(false));
    await panel.updateComplete;
    expect(q("[data-troop-bar]")?.hasAttribute("data-alert")).toBe(false);
  });

  // The tutorial overlay points at the first visible
  // `control-panel .tutorial-highlight` it finds, so each target must be on
  // its own part. The attack ratio has one per layout: the slider, and the
  // button that opens it in portrait.
  it.each<[TutorialHighlight, () => (Element | null | undefined)[]]>([
    ["troop_rate", () => [q("[data-troop-rate]")]],
    ["troops", () => [q("[data-troop-bar]")]],
    ["gold", () => [q("[data-gold]")]],
    [
      "attack_ratio",
      () => [
        q("[data-ratio-popup-button]"),
        q('input[type="range"]')?.parentElement,
      ],
    ],
  ])("puts the tutorial's %s highlight on its part", async (target, parts) => {
    await tick();
    panel.eventBus.emit(new TutorialHighlightEvent(target));
    await panel.updateComplete;

    const highlighted = panel.querySelectorAll(".tutorial-highlight");
    const expected = parts();
    expect(highlighted).toHaveLength(expected.length);
    expected.forEach((part, i) => expect(highlighted[i]).toBe(part));
  });

  describe("hints", () => {
    beforeEach(() => {
      localStorage.setItem("gamesPlayed", "0");
    });

    it("warns a new player low on troops, with the warning icon", async () => {
      me.troops = 5_000;
      await tick();

      const hint = q("[data-hint]");
      expect(hint?.getAttribute("data-hint")).toBe("warning");
      expect(hint?.querySelector('of-icon[name="warning"]')).not.toBeNull();
      // The icon is drawn, not a character in the sentence.
      expect(hint?.textContent?.trim()).toBe(
        "control_panel.low_troops_warning",
      );
    });

    it("tells a new player next to an allied traitor, with the info icon", async () => {
      // The neighbours are looked up every tenth tick.
      for (let i = 0; i < 10; i++) await tick();
      await tick();

      const hint = q("[data-hint]");
      expect(hint?.getAttribute("data-hint")).toBe("info");
      expect(hint?.querySelector('of-icon[name="info"]')).not.toBeNull();
      expect(hint?.textContent?.trim()).toBe(
        "control_panel.traitor_neighbor_info",
      );
    });

    it("shows no hint to a player with 20 games", async () => {
      localStorage.setItem("gamesPlayed", "20");
      me.troops = 5_000;
      await tick();

      expect(q("[data-hint]")).toBeNull();
    });

    it("shows no hint when help messages are off", async () => {
      new UserSettings().toggleHelpMessages();
      me.troops = 5_000;
      await tick();

      expect(q("[data-hint]")).toBeNull();
    });
  });
});
