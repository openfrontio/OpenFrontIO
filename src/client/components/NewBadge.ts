import { html, type ReactiveControllerHost, type TemplateResult } from "lit";
import { all, on, whileConnected } from "../Lifecycle";
import { FEATURE_SEEN, isFeatureSeenChange } from "../NewFeatures";
import { translateText } from "../Utils";

/**
 * Re-renders its host when a feature is first opened, here (the event) or in
 * another tab (storage), so a "New" badge read from featureSeen() goes away.
 */
export class FeatureSeenController {
  constructor(private host: ReactiveControllerHost) {
    whileConnected(host, () =>
      all(
        on(document, FEATURE_SEEN, this.refresh),
        on(window, "storage", this.handleStorage),
      ),
    );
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
