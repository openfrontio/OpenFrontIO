/**
 * Pictures of the drafts edited in this browser, for the editor's start
 * screen. The API draws one only for a published version, so the editor keeps
 * its own here each time it saves. A draft last edited somewhere else has
 * none. Losing one loses nothing: every function here fails quietly.
 */

import { thumbnailPixels } from "@openfront/engine-lib/mapgen/Thumbnail";
import type { ScenarioDocument } from "./ScenarioDocument";

/** The picture's longer side, in px. */
const LONG_SIDE = 400;

const DB_NAME = "openfront-draft-thumbnails";
const STORE = "thumbnails";

/**
 * The document's terrain, RGBA, drawn as a published version's picture is
 * (thumbnailPixels, which halves what it's given).
 */
export function draftPixels(
  doc: Pick<ScenarioDocument, "width" | "height" | "terrain">,
): { rgba: Uint8Array<ArrayBuffer>; width: number; height: number } {
  const scale = Math.min(1, LONG_SIDE / Math.max(doc.width, doc.height));
  const w = 2 * Math.max(1, Math.round(doc.width * scale));
  const h = 2 * Math.max(1, Math.round(doc.height * scale));
  const sampled = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = Math.floor((y * doc.height) / h) * doc.width;
    for (let x = 0; x < w; x++) {
      sampled[y * w + x] = doc.terrain[row + Math.floor((x * doc.width) / w)];
    }
  }
  return thumbnailPixels(sampled, w, h, undefined, true);
}

function draw(doc: ScenarioDocument): string {
  const { rgba, width, height } = draftPixels(doc);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas
    .getContext("2d")!
    .putImageData(
      new ImageData(new Uint8ClampedArray(rgba.buffer), width, height),
      0,
      0,
    );
  return canvas.toDataURL("image/webp", 0.6);
}

/** Runs `use` on the store, in a transaction of its own. */
async function withStore<T>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = use(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Keeps the draft's picture as the document is now. */
export async function saveDraftThumbnail(
  id: string,
  doc: ScenarioDocument,
): Promise<void> {
  try {
    const picture = draw(doc);
    await withStore("readwrite", (s) => s.put(picture, id));
  } catch (e) {
    console.warn("scenario editor: keeping the draft's picture failed:", e);
  }
}

/** The pictures kept for these drafts, as image URLs by id. */
export async function loadDraftThumbnails(
  ids: string[],
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (ids.length === 0) return found;
  try {
    await Promise.all(
      ids.map(async (id) => {
        const picture: unknown = await withStore("readonly", (s) => s.get(id));
        if (typeof picture === "string") found.set(id, picture);
      }),
    );
  } catch (e) {
    console.warn("scenario editor: reading the drafts' pictures failed:", e);
  }
  return found;
}

export async function removeDraftThumbnail(id: string): Promise<void> {
  try {
    await withStore("readwrite", (s) => s.delete(id));
  } catch (e) {
    console.warn("scenario editor: removing the draft's picture failed:", e);
  }
}
