import { ClientEnv } from "./ClientEnv";
import { CrashMarker } from "./GraphicsCrashMarker";
import { GLUnavailableError, showGLGate } from "./render/gl/initGL";
import type { GLContextEvent, MapRenderer } from "./render/gl/MapRenderer";
import { reportEvent, reportGraphicsError } from "./Telemetry";

export interface GraphicsGameInfo {
  gameID: string;
  map: string;
  players: () => number;
  tick: () => number;
}

const MB = 1024 * 1024;

/**
 * Graphics telemetry for one game: reports every WebGL context loss and
 * restore with the game and GPU it happened on, and keeps the crash marker
 * (GraphicsCrashMarker.ts) that catches a page dying outright.
 */
export class GraphicsMonitor {
  private readonly marker: CrashMarker;
  private markerStarted = false;
  private stopped = false;

  constructor(
    private readonly view: MapRenderer,
    private readonly game: GraphicsGameInfo,
  ) {
    this.marker = new CrashMarker(
      () => ({
        gameID: game.gameID,
        map: game.map,
        players: game.players(),
        tick: game.tick(),
        gpu: view.gpu?.renderer ?? "",
        gpuMB: this.gpuMB(),
        contextLosses: view.contextLossCount,
      }),
      appVersion(),
    );
  }

  start(): void {
    this.view.onContextEvent = this.onContextEvent;
  }

  /**
   * Called every rendered frame. The crash marker starts with the first one,
   * not with start(): a game that fails while loading is torn down by paths
   * that never reach stop(), and its marker would read as a crash.
   */
  onFrame(): void {
    if (this.markerStarted || this.stopped) return;
    this.markerStarted = true;
    this.marker.start();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.view.onContextEvent = null;
    this.marker.stop();
  }

  /** Estimated GPU memory the renderer holds, in MB; 0 when unknown. */
  gpuMB(): number {
    return Math.round((this.view.gpu?.memory.bytes ?? 0) / MB);
  }

  private onContextEvent = (event: GLContextEvent): void => {
    const gpu = this.view.gpu;
    const context: Record<string, string> = {
      gameID: this.game.gameID,
      map: this.game.map,
      players: String(this.game.players()),
      tick: String(this.game.tick()),
      gpu: gpu?.renderer ?? "",
      maxTextureSize: String(gpu?.maxTextureSize ?? 0),
      lossCount: String(event.lossCount),
      visible: String(document.visibilityState === "visible"),
      dpr: String(window.devicePixelRatio),
      viewport: `${window.innerWidth}x${window.innerHeight}`,
    };
    switch (event.kind) {
      case "lost":
        reportGraphicsError("WebGL context lost", {
          ...context,
          rendererAgeS: String(Math.round(event.rendererAgeMs / 1000)),
          gpuMB: String(Math.round(event.gpuBytes / MB)),
          gpuPeakMB: String(Math.round(event.gpuPeakBytes / MB)),
        });
        return;
      case "restored":
        reportEvent("gl_context_restored", {
          ...context,
          restoreMs: String(event.restoreMs),
        });
        return;
      case "restore_failed":
        reportGraphicsError("WebGL context restore failed", {
          ...context,
          restoreMs: String(event.restoreMs),
          error: String(event.error).slice(0, 300),
        });
        if (event.error instanceof GLUnavailableError) {
          showGLGate(event.error.glStatus);
        }
        return;
    }
  };
}

function appVersion(): string {
  try {
    return ClientEnv.gitCommit();
  } catch {
    return "";
  }
}
