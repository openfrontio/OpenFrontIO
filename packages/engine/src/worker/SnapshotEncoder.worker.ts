import { encodeSnapshotValue } from "../snapshot/SnapshotCodec";

interface EncodeSnapshotRequest {
  id: string;
  data: unknown;
}

interface EncodeSnapshotResponse {
  id: string;
  bytes: Uint8Array | null;
  compressed: boolean;
  error?: string;
}

const ctx: Worker = self as unknown as Worker;

async function gzipBytes(
  raw: Uint8Array,
): Promise<{ bytes: Uint8Array; compressed: boolean }> {
  if (typeof CompressionStream === "undefined") {
    return { bytes: raw, compressed: false };
  }
  const stream = new CompressionStream("gzip");
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const writeDone = writer.write(copy).then(() => writer.close());
  const chunks: Uint8Array[] = [];
  let totalLength = 0;
  const reader = stream.readable.getReader();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    totalLength += value.byteLength;
  }
  await writeDone;
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: out, compressed: true };
}

ctx.addEventListener("message", (e: MessageEvent<EncodeSnapshotRequest>) => {
  const { id, data } = e.data;
  void (async () => {
    try {
      const encoded = encodeSnapshotValue(data);
      const { bytes, compressed } = await gzipBytes(encoded);
      ctx.postMessage(
        {
          id,
          bytes,
          compressed,
        } satisfies EncodeSnapshotResponse,
        [bytes.buffer],
      );
    } catch (err) {
      ctx.postMessage({
        id,
        bytes: null,
        compressed: false,
        error: err instanceof Error ? err.message : String(err),
      } satisfies EncodeSnapshotResponse);
    }
  })();
});
