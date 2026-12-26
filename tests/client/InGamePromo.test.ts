import { afterEach, describe, expect, it, vi } from "vitest";
import { adGatekeeper } from "../../src/client/AdGatekeeper";
import "../../src/client/hud/layers/InGamePromo";
import type { InGamePromo } from "../../src/client/hud/layers/InGamePromo";
import type { TutorialPanel } from "../../src/client/hud/layers/TutorialPanel";
import type { GameView } from "../../src/client/view";

function mount({ tutorial = false, onboarding = false, stubAds = true } = {}) {
  const state = { tutorial };
  const promo = document.createElement("in-game-promo") as InGamePromo;
  promo.game = {
    inSpawnPhase: () => false,
    config: () => ({ gameConfig: () => ({ tutorial: onboarding }) }),
  } as unknown as GameView;
  promo.tutorialPanel = {
    isActive: () => state.tutorial,
  } as unknown as TutorialPanel;
  // The ad network isn't loaded here: only whether the promo asks for the
  // ad, or takes it down, is under test.
  const showAd = vi.spyOn(promo as unknown as { showAd: () => void }, "showAd");
  const hideAd = vi.spyOn(promo, "hideAd");
  if (stubAds) {
    showAd.mockImplementation(() => {});
    hideAd.mockImplementation(() => {});
  }
  document.body.appendChild(promo);
  return { promo, state, showAd, hideAd };
}

describe("InGamePromo", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows the ad once the spawn phase is over", () => {
    const { promo, showAd } = mount();
    promo.tick();
    promo.tick();
    expect(showAd).toHaveBeenCalledTimes(1);
  });

  it("holds the ad back while the tutorial panel is up, then shows it", () => {
    const { promo, state, showAd, hideAd } = mount({ tutorial: true });
    promo.tick();
    promo.tick();
    expect(showAd).not.toHaveBeenCalled();
    expect(hideAd).not.toHaveBeenCalled();

    state.tutorial = false;
    promo.tick();
    expect(showAd).toHaveBeenCalledTimes(1);
  });

  it("takes a shown ad down when the tutorial panel comes up", () => {
    const { promo, state, showAd, hideAd } = mount();
    promo.tick();
    expect(showAd).toHaveBeenCalledTimes(1);

    state.tutorial = true;
    promo.tick();
    promo.tick();
    expect(hideAd).toHaveBeenCalledTimes(1);
  });

  it("never shows the ad in the onboarding tutorial", () => {
    const { promo, showAd } = mount({ onboarding: true });
    promo.tick();
    promo.tick();
    expect(showAd).not.toHaveBeenCalled();
  });

  it("drops a pending ad when the tutorial panel comes up before it loads", () => {
    vi.stubGlobal("innerWidth", 1920);
    vi.stubGlobal("innerHeight", 1080);
    vi.stubGlobal("adsEnabled", true);
    const destroyUnits = vi.fn(() => Promise.resolve());
    vi.stubGlobal("ramp", { destroyUnits, que: [] });
    // The blocker check hasn't finished: the ad waits on the gate.
    let onClear: (() => void) | null = null;
    const off = vi.fn(() => (onClear = null));
    vi.spyOn(adGatekeeper, "whenClear").mockImplementation((fn) => {
      onClear = fn;
      return off;
    });
    const { promo, state } = mount({ stubAds: false });

    promo.tick();
    expect(onClear).not.toBeNull();

    state.tutorial = true;
    promo.tick();
    expect(off).toHaveBeenCalledTimes(1);
    expect(onClear).toBeNull();
    expect(destroyUnits).toHaveBeenCalled();
    expect(promo.querySelector("#in-game-promo-container")).toBeNull();
  });
});
