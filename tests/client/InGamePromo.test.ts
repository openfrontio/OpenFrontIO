import { afterEach, describe, expect, it, vi } from "vitest";
import "../../src/client/hud/layers/InGamePromo";
import type { InGamePromo } from "../../src/client/hud/layers/InGamePromo";
import type { TutorialPanel } from "../../src/client/hud/layers/TutorialPanel";
import type { GameView } from "../../src/client/view";

function mount({ tutorial = false, onboarding = false } = {}) {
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
  const showAd = vi
    .spyOn(promo as unknown as { showAd: () => void }, "showAd")
    .mockImplementation(() => {});
  const hideAd = vi.spyOn(promo, "hideAd").mockImplementation(() => {});
  document.body.appendChild(promo);
  return { promo, state, showAd, hideAd };
}

describe("InGamePromo", () => {
  afterEach(() => {
    document.body.innerHTML = "";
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
});
