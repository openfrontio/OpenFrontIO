/**
 * Features marked "New" (the Scenarios nav item, the browser's editor
 * button) until they're first opened on this device, so players find them.
 */
export type NewFeature = "scenario-editor" | "scenarios";

const STORAGE_KEYS: Record<NewFeature, string> = {
  "scenario-editor": "scenario-editor-seen",
  scenarios: "scenarios-seen",
};

/** Dispatched on document when a feature is opened for the first time. */
export const FEATURE_SEEN = "feature-seen";

/** Opened in this page, but storage wouldn't keep it (storage full). */
const seenUnsaved = new Set<NewFeature>();

export function featureSeen(feature: NewFeature): boolean {
  if (seenUnsaved.has(feature)) return true;
  try {
    return localStorage.getItem(STORAGE_KEYS[feature]) === "1";
  } catch {
    // Storage blocked: never nag about something we can't remember.
    return true;
  }
}

/** Whether a `storage` event is another tab marking a feature seen. */
export function isFeatureSeenChange(event: StorageEvent): boolean {
  return Object.values(STORAGE_KEYS).includes(event.key ?? "");
}

export function markFeatureSeen(feature: NewFeature): void {
  if (featureSeen(feature)) return;
  try {
    localStorage.setItem(STORAGE_KEYS[feature], "1");
  } catch {
    // Not kept for next time, but cleared for now.
    seenUnsaved.add(feature);
  }
  document.dispatchEvent(new Event(FEATURE_SEEN));
}
