import { LitElement, html } from "lit";
import { customElement } from "lit/decorators.js";
import { adGatekeeper } from "../../AdGatekeeper";
import { Controller } from "../../Controller";
import type { HomepagePromos } from "../../HomepagePromos";
import { GameView } from "../../view";
import type { TutorialPanel } from "./TutorialPanel";

const AD_TYPES = [
  { type: "standard_iab_left1", selectorId: "in-game-bottom-left-ad" },
  { type: "standard_iab_left3", selectorId: "in-game-bottom-left-ad3" },
  { type: "standard_iab_left4", selectorId: "in-game-bottom-left-ad4" },
];

@customElement("in-game-promo")
export class InGamePromo extends LitElement implements Controller {
  public game: GameView;
  public tutorialPanel: TutorialPanel | null = null;

  private shouldShow: boolean = false;
  private adsVisible: boolean = false;
  private cornerAdShown: boolean = false;
  private adCheckInterval: ReturnType<typeof setTimeout> | null = null;
  private adGateOff: (() => void) | null = null;

  createRenderRoot() {
    return this;
  }

  init() {}

  tick() {
    if (!this.game.inSpawnPhase()) {
      // Every tick, not behind cornerAdShown: this element outlives a match,
      // and the next one's spawn phase must end too. Cheap: it returns at
      // once after the first call of a match.
      (
        document.querySelector("homepage-promos") as HomepagePromos | null
      )?.spawnPhaseEnded?.();
      // No ads while a tutorial is up: the guide panel sits in the ad's
      // corner, and a new player has enough to read. Once it's closed or
      // finished, the ad comes back.
      if (
        this.tutorialPanel?.isActive() === true ||
        this.game.config().gameConfig().tutorial === true
      ) {
        if (this.cornerAdShown) {
          this.cornerAdShown = false;
          this.hideAd();
        }
        return;
      }
      if (!this.cornerAdShown) {
        this.cornerAdShown = true;
        console.log("[InGamePromo] Spawn phase ended, triggering showAd");
        this.showAd();
      }
    }
  }

  private showAd(): void {
    if (window.innerWidth < 1100) return;
    if (window.innerHeight < 750) return;

    if (!window.adsEnabled) return;

    // Show the intrusive in-game ad only to users who have been blocker-free.
    // Once a blocker is ever detected the gate latches suppressed forever
    // (persisted across sessions), so whenClear never fires for those users.
    this.adGateOff = adGatekeeper.whenClear(() => {
      this.shouldShow = true;
      this.requestUpdate();

      void this.updateComplete.then(() => {
        this.loadAd();
        this.checkForAds();
      });
    });
  }

  private checkForAds(): void {
    if (this.adCheckInterval) {
      clearInterval(this.adCheckInterval);
    }
    this.adCheckInterval = setInterval(() => {
      const hasAds = AD_TYPES.some(({ selectorId }) => {
        const el = document.getElementById(selectorId);
        return el && el.clientHeight > 50;
      });
      if (hasAds) {
        this.adsVisible = true;
        this.requestUpdate();
        if (this.adCheckInterval) {
          clearInterval(this.adCheckInterval);
          this.adCheckInterval = null;
        }
      }
    }, 1000);
  }

  private loadAd(): void {
    if (!window.ramp) {
      console.warn("Playwire RAMP not available for in-game ad");
      return;
    }

    try {
      window.ramp.que.push(() => {
        try {
          window.ramp.spaAddAds(
            AD_TYPES.map(({ type, selectorId }) => ({ type, selectorId })),
          );
          console.log(
            "In-game bottom-left ads loaded:",
            AD_TYPES.map((a) => a.type),
          );
        } catch (e) {
          console.warn("Failed to add in-game ads:", e);
        }
      });
    } catch (error) {
      console.warn("Failed to load in-game ads:", error);
    }
  }

  public hideAd(): void {
    if (this.adGateOff) {
      this.adGateOff();
      this.adGateOff = null;
    }
    if (this.adCheckInterval) {
      clearInterval(this.adCheckInterval);
      this.adCheckInterval = null;
    }
    this.adsVisible = false;

    if (!window.ramp) {
      console.warn("Playwire RAMP not available for in-game ad");
      return;
    }
    this.shouldShow = false;
    try {
      Promise.all(AD_TYPES.map(({ type }) => window.ramp.destroyUnits(type)))
        .then(() =>
          console.log("successfully destroyed in-game bottom-left ads"),
        )
        .catch((e: unknown) => {
          console.warn("error destroying in-game ads:", e);
        });
    } catch (e) {
      console.warn("error destroying in-game ads:", e);
    }
    this.requestUpdate();
  }

  render() {
    if (!this.shouldShow) {
      return html``;
    }

    return html`
      <div
        id="in-game-promo-container"
        class="fixed left-0 z-[100] pointer-events-auto flex flex-col-reverse ${
          this.adsVisible ? "hud-panel rounded-tr-lg p-1" : ""
        }"
        style="bottom: -0.7cm"
      >
        ${AD_TYPES.map(
          ({ selectorId }) =>
            html`<div id="${selectorId}" style="margin:0;padding:0"></div>`,
        )}
      </div>
    `;
  }
}
