import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { type AndroidApp, openAndroidApp } from "./AppHandoff";
import { BaseModal } from "./components/BaseModal";
import { modalHeader } from "./components/ui/ModalHeader";
import { type Cleanup, on } from "./Lifecycle";
import { translateText } from "./Utils";

const BUTTON_BASE =
  "flex-1 px-4 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl " +
  "transition-all border-0";
const BUTTON_SECONDARY =
  "bg-white/5 text-white/60 border border-white/10 hover:bg-white/10 hover:text-white/80";
const BUTTON_PRIMARY = "bg-malibu-blue text-white hover:bg-aquarius";

// Offers to open a lobby link in the Android app (AppHandoff.ts), or to play
// in the browser. Only ever an offer: a lobby fills in a minute or two, so a
// player without the app must not be sent off to install it unasked.
@customElement("app-handoff-modal")
export class AppHandoffModal extends BaseModal {
  @state() private launched = false;

  private app: AndroidApp | null = null;
  private lobbyId: string | null = null;
  private onPlayInBrowser: (() => void) | null = null;
  private stopWatchingRoute: Cleanup | null = null;

  protected modalConfig() {
    return { maxWidth: "480px" };
  }

  protected renderHeaderSlot() {
    return modalHeader({
      title: translateText("app_handoff.title"),
      onBack: () => this.close(),
      ariaLabel: translateText("common.back"),
    });
  }

  public offer(
    lobbyId: string,
    app: AndroidApp,
    onPlayInBrowser: () => void,
  ): void {
    // The URL handler re-runs on every hashchange and popstate.
    if (this.isOpen() && this.lobbyId === lobbyId) return;
    this.lobbyId = lobbyId;
    this.app = app;
    this.onPlayInBrowser = onPlayInBrowser;
    this.launched = false;
    this.open();
    // Back or forward away from the lobby leaves nothing to offer.
    this.stopWatchingRoute?.();
    this.stopWatchingRoute = on(window, "popstate", () => {
      if (!window.location.pathname.includes(`/game/${lobbyId}`)) this.close();
    });
  }

  public open(args?: Record<string, unknown>): void {
    if (this.lobbyId === null) return;
    super.open(args);
  }

  protected onClose(): void {
    this.stopWatchingRoute?.();
    this.stopWatchingRoute = null;
    // Still set means the player dismissed the offer rather than choosing the
    // browser, so the lobby URL must go too or the next hashchange re-offers.
    if (
      this.onPlayInBrowser !== null &&
      this.lobbyId !== null &&
      window.location.pathname.includes(`/game/${this.lobbyId}`)
    ) {
      history.replaceState(null, "", "/");
    }
    this.lobbyId = null;
    this.app = null;
    this.onPlayInBrowser = null;
  }

  private openInApp(): void {
    if (this.app === null) return;
    this.launched = true;
    openAndroidApp(this.app);
  }

  private chooseBrowser(): void {
    const resume = this.onPlayInBrowser;
    this.onPlayInBrowser = null;
    this.close();
    resume?.();
  }

  protected renderBody() {
    return html`
      <div class="flex flex-col gap-4 p-6">
        <p class="text-sm text-white/80">
          ${translateText(
            this.launched ? "app_handoff.launched" : "app_handoff.prompt",
          )}
        </p>
        <div class="flex gap-3">
          <button
            class="app-handoff-browser-btn ${BUTTON_BASE} ${BUTTON_SECONDARY}"
            @click=${() => this.chooseBrowser()}
          >
            ${translateText("app_handoff.play_in_browser")}
          </button>
          <button
            class="app-handoff-app-btn ${BUTTON_BASE} ${BUTTON_PRIMARY}"
            @click=${() => this.openInApp()}
          >
            ${translateText(
              this.launched
                ? "app_handoff.try_again"
                : "app_handoff.open_in_app",
            )}
          </button>
        </div>
      </div>
    `;
  }
}
