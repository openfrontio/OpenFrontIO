import { reportEvent, reportGraphicsError } from "./Telemetry";

/**
 * A page that dies mid-game (GPU process crash taking the tab, out of
 * memory, a renderer hang the browser kills) sends nothing on its way out.
 * So while a game renders, the page keeps a marker in localStorage with a
 * heartbeat, and removes it when it unloads normally. A marker that is still
 * there, with a stale heartbeat, on a later page load belongs to a page that
 * never unloaded, and is reported then.
 *
 * Kept free of game-client imports: Main.ts calls reportStalePages at boot.
 */

const KEY_PREFIX = "of.liveGame.";
const HEARTBEAT_MS = 10_000;
// Another tab's live game heartbeats every HEARTBEAT_MS, so only a marker
// this far behind is a dead page.
const STALE_MS = 3 * HEARTBEAT_MS;

export interface LiveGameState {
  gameID: string;
  map: string;
  players: number;
  tick: number;
  gpu: string;
  gpuMB: number;
  contextLosses: number;
}

interface Marker extends LiveGameState {
  startedAt: number;
  heartbeatAt: number;
  // Hidden tabs are discarded by browsers routinely (mobile especially), so
  // a page last seen hidden is not reported as a crash.
  visible: boolean;
  version: string;
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export class CrashMarker {
  private readonly key = KEY_PREFIX + Math.random().toString(36).slice(2, 10);
  private readonly startedAt = Date.now();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly read: () => LiveGameState,
    private readonly version: string,
  ) {}

  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => this.write(), HEARTBEAT_MS);
    this.write();
    document.addEventListener("visibilitychange", this.write);
    window.addEventListener("pagehide", this.onPageHide);
    window.addEventListener("pageshow", this.write);
  }

  /** The game ended or the page is going away normally: not a crash. */
  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    document.removeEventListener("visibilitychange", this.write);
    window.removeEventListener("pagehide", this.onPageHide);
    window.removeEventListener("pageshow", this.write);
    this.remove();
  }

  // A page kept in the back-forward cache comes back through pageshow, which
  // writes the marker again.
  private onPageHide = (): void => this.remove();

  private remove(): void {
    try {
      storage()?.removeItem(this.key);
    } catch {
      // Storage refused: nothing was written either.
    }
  }

  private write = (): void => {
    if (this.timer === null) return;
    try {
      const marker: Marker = {
        ...this.read(),
        startedAt: this.startedAt,
        heartbeatAt: Date.now(),
        visible: document.visibilityState === "visible",
        version: this.version,
      };
      storage()?.setItem(this.key, JSON.stringify(marker));
    } catch {
      // Quota or a private window: this page just goes unwatched.
    }
  };
}

/**
 * Report (and clear) every marker left by a page that died mid-game. A page
 * last seen visible is reported as a graphics error; one last seen hidden,
 * or this tab reloading after the browser discarded it, is only an event.
 */
export function reportStalePages(now = Date.now()): void {
  const store = storage();
  if (store === null) return;
  let keys: string[];
  try {
    keys = Object.keys(store).filter((k) => k.startsWith(KEY_PREFIX));
  } catch {
    return;
  }
  const discarded =
    (document as Document & { wasDiscarded?: boolean }).wasDiscarded === true;
  for (const key of keys) {
    let marker: Marker;
    try {
      const raw = store.getItem(key);
      if (raw === null) continue;
      marker = JSON.parse(raw) as Marker;
      if (now - marker.heartbeatAt < STALE_MS) continue;
      store.removeItem(key);
    } catch {
      try {
        store.removeItem(key);
      } catch {
        // Leave it.
      }
      continue;
    }
    const context: Record<string, string> = {
      gameID: String(marker.gameID),
      map: String(marker.map),
      players: String(marker.players),
      tick: String(marker.tick),
      gpu: String(marker.gpu),
      gpuMB: String(marker.gpuMB),
      contextLosses: String(marker.contextLosses),
      gameAgeS: String(
        Math.round((marker.heartbeatAt - marker.startedAt) / 1000),
      ),
      silentS: String(Math.round((now - marker.heartbeatAt) / 1000)),
      version: String(marker.version),
    };
    if (marker.visible && !discarded) {
      reportGraphicsError("Game page died without unloading", context);
    } else {
      reportEvent("game_page_lost_hidden", {
        ...context,
        discarded: String(discarded),
      });
    }
  }
}
