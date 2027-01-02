import type { OmapLevels } from "@openfront/engine-lib/mapgen/MapCodec";
import type { OmapWorkerResult } from "./OmapWorker.worker";

/**
 * Decodes an .omap file on a worker of its own: the largest map takes about a
 * second, which would freeze the page. The worker is inlined for the reason
 * createGameWorker's is (WorkerClient).
 */
export async function decodeOmapInWorker(
  file: Uint8Array,
): Promise<OmapLevels> {
  const { default: OmapWorker } =
    await import("./OmapWorker.worker?worker&inline");
  const worker = new OmapWorker();
  try {
    return await new Promise<OmapLevels>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<OmapWorkerResult>) => {
        if ("levels" in e.data) resolve(e.data.levels);
        else reject(new Error(e.data.error));
      };
      worker.onerror = (e: ErrorEvent) =>
        reject(new Error(e.message || "The map decoder failed"));
      worker.postMessage(file, [file.buffer as ArrayBuffer]);
    });
  } finally {
    worker.terminate();
  }
}
