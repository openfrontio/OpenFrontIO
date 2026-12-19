import type { GameXpResponse } from "@openfront/shared/ApiSchemas";
import { describe, expect, it, vi } from "vitest";
import type { GameXpPanelState } from "../../../src/client/components/GameXpPanel";
import type { ProvisionalXp } from "../../../src/client/ProvisionalXpAtDeath";
import type { AnalyticsEvent } from "../../../src/client/tracking/Analytics";
import {
  trackProgressionView,
  xpPanelView,
  XpPanelViews,
} from "../../../src/client/tracking/ProgressionTracking";

function fakeEvents() {
  const track = vi.fn<(e: AnalyticsEvent) => void>();
  return { track, tracked: () => track.mock.calls.map((c) => c[0]) };
}

// Only the fields the events read.
const eligible = (total: number, levels: number) =>
  ({
    gameId: "g1",
    eligible: true,
    breakdown: { total },
    levelsReached: Array.from({ length: levels }, (_, i) => ({
      prestige: 0,
      level: i + 2,
    })),
  }) as unknown as GameXpResponse;
const ineligible = {
  gameId: "g1",
  eligible: false,
  reason: "too_short",
} as GameXpResponse;

const provisional = (response: GameXpResponse): GameXpPanelState => ({
  kind: "provisional",
  provisional: { response } as ProvisionalXp,
  confirming: false,
});
const result = (data: GameXpResponse): GameXpPanelState => ({
  kind: "result",
  data,
});

describe("trackProgressionView", () => {
  it("sends the source, whose it is, and the level shown", () => {
    const ev = fakeEvents();
    trackProgressionView(
      { source: "profile", own: false, level: 30, prestige: 2 },
      ev,
    );
    expect(ev.tracked()).toEqual([
      {
        event: "progression_view",
        source: "profile",
        own: false,
        level: 30,
        prestige: 2,
      },
    ]);
  });

  it("leaves out a number the server would refuse", () => {
    const ev = fakeEvents();
    trackProgressionView(
      { source: "link", own: true, level: Number.NaN, prestige: -1 },
      ev,
    );
    expect(ev.tracked()).toEqual([
      { event: "progression_view", source: "link", own: true },
    ]);
  });

  it("never throws", () => {
    const track = vi.fn(() => {
      throw new Error("boom");
    });
    expect(() =>
      trackProgressionView(
        { source: "account", own: true, level: 1, prestige: 0 },
        { track },
      ),
    ).not.toThrow();
  });
});

describe("xpPanelView", () => {
  it("sends nothing for a hidden panel", () => {
    expect(xpPanelView({ kind: "hidden" })).toBeNull();
  });

  it("names the states that show no figure", () => {
    for (const kind of ["signed_out", "awaiting_end", "calculating"] as const) {
      expect(xpPanelView({ kind })).toEqual({ state: kind });
    }
  });

  it("carries the XP and the levels gained of an eligible figure", () => {
    expect(xpPanelView(provisional(eligible(1234, 2)))).toEqual({
      state: "provisional",
      xp: 1234,
      levels_gained: 2,
    });
    expect(xpPanelView(result(eligible(800, 0)))).toEqual({
      state: "final",
      xp: 800,
      levels_gained: 0,
    });
  });

  it("marks a game that earned no XP", () => {
    expect(xpPanelView(provisional(ineligible))).toEqual({
      state: "provisional_ineligible",
    });
    expect(xpPanelView(result(ineligible))).toEqual({ state: "ineligible" });
  });

  it("drops an XP total outside the server's range", () => {
    expect(xpPanelView(result(eligible(12.5, 1)))).toEqual({
      state: "final",
      levels_gained: 1,
    });
  });
});

describe("XpPanelViews", () => {
  const g1 = { gameID: () => "g1" };
  const g2 = { gameID: () => "g2" };

  it("sends each state once per game, not per reveal step", () => {
    const ev = fakeEvents();
    const views = new XpPanelViews(ev);
    views.shown(g1, { kind: "hidden" });
    views.shown(g1, provisional(eligible(500, 1)));
    views.shown(g1, provisional(eligible(500, 1)));
    views.shown(g1, { kind: "calculating" });
    views.shown(g1, result(eligible(520, 1)));
    views.shown(g1, result(eligible(520, 1)));
    expect(ev.tracked().map((e) => (e as { state: string }).state)).toEqual([
      "provisional",
      "calculating",
      "final",
    ]);
  });

  it("starts over for the next game", () => {
    const ev = fakeEvents();
    const views = new XpPanelViews(ev);
    views.shown(g1, { kind: "signed_out" });
    views.shown(g2, { kind: "signed_out" });
    views.shown(g2, { kind: "signed_out" });
    expect(ev.tracked()).toEqual([
      { event: "xp_panel_view", state: "signed_out" },
      { event: "xp_panel_view", state: "signed_out" },
    ]);
  });

  it("never throws", () => {
    const track = vi.fn(() => {
      throw new Error("boom");
    });
    const views = new XpPanelViews({ track });
    expect(() => views.shown(g1, { kind: "awaiting_end" })).not.toThrow();
  });

  it("never throws for a game it can't read", () => {
    const ev = fakeEvents();
    const game = {
      gameID: (): string => {
        throw new Error("no id");
      },
    };
    expect(() =>
      new XpPanelViews(ev).shown(game, { kind: "awaiting_end" }),
    ).not.toThrow();
    expect(ev.track).not.toHaveBeenCalled();
  });
});
