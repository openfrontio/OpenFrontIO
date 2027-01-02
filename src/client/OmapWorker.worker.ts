import type { OmapLevels } from "@openfront/engine-lib/mapgen/MapCodec";
import { decodeOmap } from "@openfront/shared/OmapFile";

/** What the worker answers an .omap file with. */
export type OmapWorkerResult = { levels: OmapLevels } | { error: string };

const ctx = self as unknown as {
  onmessage: (e: MessageEvent<Uint8Array>) => void;
  postMessage(result: OmapWorkerResult, transfer?: Transferable[]): void;
};

ctx.onmessage = async (e) => {
  try {
    const levels = await decodeOmap(e.data);
    ctx.postMessage(
      { levels },
      Object.values(levels).map((level) => level.buffer as ArrayBuffer),
    );
  } catch (err) {
    ctx.postMessage({
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
