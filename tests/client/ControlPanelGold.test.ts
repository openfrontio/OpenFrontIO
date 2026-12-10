import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { EventBus } from "@openfront/shared/EventBus";
// Side-effect import: the @customElement decorator registers <control-panel>
// when the module is evaluated, and a type-only reference would not evaluate it.
import type { ControlPanel } from "../../src/client/hud/layers/ControlPanel";
import "../../src/client/hud/layers/ControlPanel";
import type { UIState } from "../../src/client/UIState";
import { UserSettings } from "../../src/client/UserSettings";
import type { GameView } from "../../src/client/view";

describe("control-panel gold gains", () => {
  let panel: ControlPanel;
  let alive: boolean;
  // The updates the next tick reads.
  let updates: Partial<Record<GameUpdateType, unknown[]>>;

  const tick = async (next: typeof updates = {}) => {
    updates = next;
    panel.tick();
    await panel.updateComplete;
  };
  const pop = () => panel.querySelector("[data-gold-pop]");
  // The text of every pop in the DOM.
  const pops = () =>
    [...panel.querySelectorAll("[data-gold-pop]")].map((p) =>
      p.textContent?.trim(),
    );
  // jsdom runs no CSS animation: end the pop's by hand.
  const endAnimation = async (el: Element | null) => {
    el?.dispatchEvent(new Event("animationend", { bubbles: true }));
    await panel.updateComplete;
  };
  const bonus = (gold: number, player = "me") => ({
    [GameUpdateType.BonusEvent]: [{ player, gold, troops: 0, tile: 0 }],
  });

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
    localStorage.clear();
    // A veteran: tick() skips the hint code, which needs a real map.
    localStorage.setItem("gamesPlayed", "20");
    new UserSettings().setAttackRatio(0.2);

    alive = true;
    updates = {};
    const player = {
      isAlive: () => alive,
      id: () => "me",
      troops: () => 500_000,
      gold: () => 1000n,
      outgoingAttacks: () => [],
    };
    panel = document.createElement("control-panel") as ControlPanel;
    panel.uiState = { attackRatio: 0 } as UIState;
    panel.eventBus = new EventBus();
    panel.game = {
      inSpawnPhase: () => false,
      ticks: () => 0,
      updatesSinceLastTick: () => updates,
      myPlayer: () => player,
      config: () => ({
        maxTroops: () => 1_000_000,
        troopIncreaseRate: () => 100,
      }),
    } as unknown as GameView;
    document.body.appendChild(panel);
    panel.init();
  });

  afterEach(() => {
    panel.remove();
    vi.useRealTimers();
  });

  it.each([
    ["a bonus", bonus(25_000)],
    [
      "a conquest",
      {
        [GameUpdateType.ConquestEvent]: [
          { conquerorId: "me", conqueredId: "them", gold: 25_000n },
        ],
      },
    ],
    [
      "a gold donation",
      {
        [GameUpdateType.DonateEvent]: [
          {
            donationType: "gold",
            senderId: "them",
            recipientId: "me",
            amount: 25_000n,
          },
        ],
      },
    ],
  ])("shows the amount of %s to me", async (_, gain) => {
    await tick(gain);

    expect(pop()?.textContent?.trim()).toBe("+25.0K");
    // The chip's own number already changes for a screen reader.
    expect(pop()?.getAttribute("aria-hidden")).toBe("true");
  });

  it.each([
    ["another player's bonus", bonus(25_000, "them")],
    ["a zero bonus", bonus(0)],
    [
      "a troop donation",
      {
        [GameUpdateType.DonateEvent]: [
          {
            donationType: "troops",
            senderId: "them",
            recipientId: "me",
            amount: 25_000n,
          },
        ],
      },
    ],
  ])("shows nothing for %s", async (_, gain) => {
    await tick(gain);

    expect(pop()).toBeNull();
  });

  it("keeps the pop until its animation ends, with no timer", async () => {
    await tick(bonus(25_000));
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(5000);
    expect(pop()).not.toBeNull();
    await endAnimation(pop());
    expect(pop()).toBeNull();
  });

  it("takes the pop away when its animation is cancelled", async () => {
    // A hidden panel cancels the animation, and no end ever comes.
    await tick(bonus(25_000));

    pop()?.dispatchEvent(new Event("animationcancel", { bubbles: true }));
    await panel.updateComplete;

    expect(pop()).toBeNull();
  });

  it("adds up gains in the same tick in one pop", async () => {
    await tick({
      [GameUpdateType.BonusEvent]: [
        { player: "me", gold: 100, troops: 0, tile: 0 },
        { player: "me", gold: 200, troops: 0, tile: 0 },
      ],
    });

    expect(pops()).toEqual(["+300"]);
  });

  it("adds gains on the following ticks to the same pop", async () => {
    await tick(bonus(100));
    const first = pop();
    // A tick at normal speed, then a slower trickle.
    for (const ms of [100, 300, 500]) {
      await vi.advanceTimersByTimeAsync(ms);
      await tick(bonus(100));
    }

    expect(pops()).toEqual(["+400"]);
    expect(pop()).toBe(first);
  });

  it("takes gains for 1.2 s, then holds the next ones for a new pop once it ends", async () => {
    await tick(bonus(1));
    await vi.advanceTimersByTimeAsync(1199);
    await tick(bonus(2));
    expect(pops()).toEqual(["+3"]);

    await vi.advanceTimersByTimeAsync(1);
    await tick(bonus(10));
    await vi.advanceTimersByTimeAsync(300);
    await tick(bonus(20));
    // Never a second pop on screen.
    expect(pops()).toEqual(["+3"]);

    const first = pop();
    await endAnimation(first);
    expect(pops()).toEqual(["+30"]);
    // A new element, so its entrance plays again.
    expect(pop()).not.toBe(first);
    expect(pop()?.querySelector("[data-bump]")).toBeNull();

    // The new pop takes gains from when it started.
    await vi.advanceTimersByTimeAsync(1000);
    await tick(bonus(5));
    expect(pops()).toEqual(["+35"]);
  });

  it("keeps one pop however long the gains go on", async () => {
    // A steady trade income: a gain every 100 ms for ten seconds, with each
    // pop ending as its animation would, 1.8 s after it starts.
    let startedAt = 0;
    let current: Element | null = null;
    let shown = 0;
    for (let t = 0; t <= 10_000; t += 100) {
      await tick(bonus(1));
      expect(pops().length).toBe(1);
      if (pop() !== current) {
        current = pop();
        startedAt = t;
        shown++;
      }
      if (t - startedAt >= 1800) await endAnimation(pop());
      await vi.advanceTimersByTimeAsync(100);
    }
    // A new pop about every two seconds, not one per gain.
    expect(shown).toBeGreaterThanOrEqual(5);
    expect(shown).toBeLessThanOrEqual(7);
  });

  it("starts afresh with the next gain once the pop has ended", async () => {
    await tick(bonus(100));
    await vi.advanceTimersByTimeAsync(1800);
    await endAnimation(pop());
    expect(pop()).toBeNull();

    await tick(bonus(7));
    expect(pops()).toEqual(["+7"]);
    expect(pop()?.querySelector("[data-bump]")).toBeNull();
  });

  it("bumps the amount when a gain joins the pop, without a new entrance", async () => {
    await tick(bonus(100));
    const first = pop()!;
    expect(first.querySelector("[data-bump]")).toBeNull();

    await vi.advanceTimersByTimeAsync(400);
    await tick(bonus(200));
    expect(pop()).toBe(first);
    const bumped = first.querySelector("[data-bump]");
    expect(bumped).not.toBeNull();

    // Each gain plays the bump again.
    await vi.advanceTimersByTimeAsync(400);
    await tick(bonus(1));
    expect(pops()).toEqual(["+301"]);
    expect(first.querySelector("[data-bump]")).not.toBe(bumped);

    // The bump ending does not end the pop.
    await endAnimation(first.querySelector("[data-bump]"));
    expect(pop()).toBe(first);
  });

  it("drops the pop and the gains waiting for the next when my player dies", async () => {
    await tick(bonus(25_000));
    await vi.advanceTimersByTimeAsync(1500);
    await tick(bonus(300));

    alive = false;
    await tick();
    expect(pop()).toBeNull();

    alive = true;
    await tick(bonus(5));
    expect(pops()).toEqual(["+5"]);
  });

  it("shows no old pop when the panel is removed and put back", async () => {
    await tick(bonus(25_000));
    await vi.advanceTimersByTimeAsync(1500);
    await tick(bonus(300));

    panel.remove();
    document.body.appendChild(panel);
    await tick();

    expect(pop()).toBeNull();
  });
});
