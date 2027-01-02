import {
  OMAP_HEADER_SIZE,
  OmapLevels,
  unpackOmap,
} from "@openfront/engine-lib/mapgen/MapCodec";

/** Decodes an .omap file (mapgen/MapCodec), in the browser or in Node. */
export async function decodeOmap(file: Uint8Array): Promise<OmapLevels> {
  const deflated = file.subarray(OMAP_HEADER_SIZE) as BufferSource;
  const payload = new ReadableStream<BufferSource>({
    start(controller) {
      controller.enqueue(deflated);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream("deflate-raw"));
  return unpackOmap(
    file,
    new Uint8Array(await new Response(payload).arrayBuffer()),
  );
}
