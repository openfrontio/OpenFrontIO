import type { StorePlacement } from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { compactViewportQuery } from "../CompactViewport";
import {
  EXPERIMENTS_CHANGED,
  recordExposure,
  uiAssignment,
} from "../Experiments";
import { gamePortal } from "../GamePortal";
import "./StreamingNow";

/** The ui test that puts store items in the homepage's Streaming Now slot. */
export const HOME_STORE_TEST = "home_store";
const PLACEMENT: StorePlacement = { kind: "home_store" };

// The homepage's right-hand slot: Streaming Now, or in the home_store ui test's
// treatment (infra docs/ui-experiments.md) the store row in its place, which
// never shows the streams. The arm is decided once per page load, the first
// time the slot can be on screen (a desktop-sized, non-compact viewport, where
// Streaming Now shows) with the player's groups known, and every arm posts its
// exposure then. Control is decided whether anyone is live or not: it is the
// slot that is tested, not the streams. No arm (signed out, Steam, a game
// portal, not in the test, groups not loaded yet) is Streaming Now with no
// exposure, and the next groups to land (a sign-in) decide again.
@customElement("home-store-slot")
export class HomeStoreSlot extends LitElement {
  @state() private showStore = false;
  @state() private compact = false;
  private decided = false;
  private compactQuery: MediaQueryList | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener(EXPERIMENTS_CHANGED, this.decide);
    this.compactQuery = compactViewportQuery();
    this.compactQuery?.addEventListener("change", this.decide);
    this.decide();
  }

  disconnectedCallback(): void {
    document.removeEventListener(EXPERIMENTS_CHANGED, this.decide);
    this.compactQuery?.removeEventListener("change", this.decide);
    this.compactQuery = null;
    super.disconnectedCallback();
  }

  private decide = (): void => {
    this.compact = this.compactQuery?.matches ?? false;
    if (this.decided || this.compact) return;
    // Never on a game portal (CrazyGames, Poki, Viverse), as for lobby_store.
    const arm = gamePortal.isOnGamePortal()
      ? null
      : uiAssignment(HOME_STORE_TEST);
    if (arm === null) return;
    this.decided = true;
    this.showStore = arm.variant !== "control";
    // The row (and the store code under it) loads only for the treatment.
    if (this.showStore) void import("./LobbyStoreRow");
    void recordExposure(HOME_STORE_TEST, "ui");
  };

  render() {
    if (!this.showStore) {
      return html`<streaming-now
        class="flex h-full flex-col w-full min-w-0"
      ></streaming-now>`;
    }
    // Off on compact screens, like Streaming Now.
    if (this.compact) return nothing;
    return html`<lobby-store-row
      class="block h-full w-full min-w-0"
      layout="home"
      .placement=${PLACEMENT}
    ></lobby-store-row>`;
  }
}
