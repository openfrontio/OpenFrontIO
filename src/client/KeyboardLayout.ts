import { ReactiveController, ReactiveControllerHost } from "lit";
import { type Cleanup, on } from "./Lifecycle";

export type KeyboardLayoutMap = Map<string, string>;

type KeyboardApi = Partial<EventTarget> & {
  getLayoutMap(): Promise<KeyboardLayoutMap>;
};

function getKeyboardApi(): KeyboardApi | undefined {
  // Keep the compatibility type local rather than augmenting Navigator, whose
  // keyboard property is already declared by current TypeScript DOM libraries.
  return (navigator as unknown as { keyboard?: KeyboardApi }).keyboard;
}

let globalLayoutMap: KeyboardLayoutMap | null = null;
let stopLayoutChange: Cleanup | null = null;
const listeners = new Set<() => void>();
let initialized = false;
let refreshId = 0;

async function refreshGlobalLayoutMap() {
  const keyboard = getKeyboardApi();
  if (!keyboard) return;
  const currentRefreshId = ++refreshId;
  try {
    const newMap = await keyboard.getLayoutMap();
    if (currentRefreshId === refreshId) {
      globalLayoutMap = newMap;
      for (const listener of listeners) {
        listener();
      }
    }
  } catch {
    // The API is not available in every browser; static key labels remain usable.
  }
}

export class KeyboardLayoutController implements ReactiveController {
  constructor(private readonly host: ReactiveControllerHost) {
    host.addController(this);
  }

  get map(): KeyboardLayoutMap | null {
    return globalLayoutMap;
  }

  hostConnected() {
    if (!initialized) {
      initialized = true;
      const keyboard = getKeyboardApi();
      // Some browsers expose getLayoutMap() on a Keyboard that isn't an
      // EventTarget.
      stopLayoutChange = on(
        keyboard?.addEventListener ? (keyboard as EventTarget) : undefined,
        "layoutchange",
        refreshGlobalLayoutMap,
      );
    }
    listeners.add(this.onUpdate);
    void refreshGlobalLayoutMap();
  }

  hostDisconnected() {
    listeners.delete(this.onUpdate);
  }

  private onUpdate = () => {
    this.host.requestUpdate();
  };
}

export function resetKeyboardLayoutForTests() {
  stopLayoutChange?.();
  stopLayoutChange = null;
  initialized = false;
  globalLayoutMap = null;
  listeners.clear();
  refreshId = 0;
}
