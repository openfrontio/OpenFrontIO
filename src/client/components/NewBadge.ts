import {
  html,
  type ReactiveController,
  type ReactiveControllerHost,
  type TemplateResult,
} from "lit";
import { FEATURE_SEEN, isFeatureSeenChange } from "../NewFeatures";
import { translateText } from "../Utils";

/**
 * Re-renders its host when a feature is first opened, here (the event) or in
 * another tab (storage), so a "New" badge read from featureSeen() goes away.
 */
export class FeatureSeenController implements ReactiveController {
  constructor(private host: ReactiveControllerHost) {
    host.addController(this);
  }

  hostConnected(): void {
    document.addEventListener(FEATURE_SEEN, this.refresh);
    window.addEventListener("storage", this.handleStorage);
  }

  hostDisconnected(): void {
    document.removeEventListener(FEATURE_SEEN, this.refresh);
    window.removeEventListener("storage", this.handleStorage);
  }

  private refresh = () => this.host.requestUpdate();

  private handleStorage = (event: StorageEvent) => {
    if (isFeatureSeenChange(event)) this.refresh();
  };
}

// A flashing red "New" on a feature the player hasn't opened yet (steady
// under reduced motion).
export function newBadge(extraClass = ""): TemplateResult {
  return html`<span
    data-new-badge
    class="new-badge-flash pointer-events-none shrink-0 rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-bold uppercase leading-none tracking-wide text-white ${extraClass}"
    >${translateText("main.new_badge")}</span
  >`;
}
