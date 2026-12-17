/**
 * Pictures of the drafts edited in this browser, for the editor's start
 * screen. The API draws one only for a published version, so the editor keeps
 * its own here each time it saves. A draft last edited somewhere else has
 * none. Losing one loses nothing: every function here fails quietly.
 */

import { thumbnailPixels } from "@openfront/engine-lib/mapgen/Thumbnail";
import { currentPublicId } from "../Auth";
import type { ScenarioDocument } from "./ScenarioDocument";
import {
  type OwnScenario,
  saveScenarioDocument,
  type ScenarioApiError,
} from "./ScenariosApi";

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

/** A draft's picture, and when the API has the save it shows as made. */
interface Kept {
  picture: string;
  savedAt: string;
}

const isKept = (v: unknown): v is Kept =>
  typeof v === "object" && v !== null && "picture" in v && "savedAt" in v;

/** Runs `use` on the store, in a transaction of its own. */
async function withStore(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => void,
): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      use(tx.objectStore(STORE));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Pictures are kept by account: more than one may use this browser. */
const keyOf = (account: string, id: string) => `${account}:${id}`;

async function keep(account: string, id: string, kept: Kept): Promise<void> {
  try {
    await withStore("readwrite", (s) => s.put(kept, keyOf(account, id)));
  } catch (e) {
    console.warn("scenario editor: keeping the draft's picture failed:", e);
  }
}

function tryDraw(doc: ScenarioDocument): string | null {
  try {
    return draw(doc);
  } catch (e) {
    console.warn("scenario editor: drawing the draft's picture failed:", e);
    return null;
  }
}

/**
 * saveScenarioDocument, keeping the draft's picture once it lands. The
 * picture is drawn on the call, as the document is serialised, so it shows
 * just what was saved whatever is edited meanwhile.
 */
export async function saveDraftWithThumbnail(
  id: string,
  doc: ScenarioDocument,
): Promise<OwnScenario | ScenarioApiError> {
  const account = currentPublicId();
  const picture = account === null ? null : tryDraw(doc);
  const saved = await saveScenarioDocument(id, doc);
  if (
    account !== null &&
    picture !== null &&
    typeof saved !== "string" &&
    saved.documentUpdatedAt !== null
  ) {
    void keep(account, id, { picture, savedAt: saved.documentUpdatedAt });
  }
  return saved;
}

/**
 * The pictures kept for `account`'s drafts, as image URLs by id. One of a
 * draft saved since from somewhere else is left out, and any of the account's
 * not among these (deleted or published elsewhere) is removed.
 */
export async function loadDraftThumbnails(
  account: string,
  drafts: readonly { id: string; documentUpdatedAt: string | null }[],
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const updatedAt = new Map(drafts.map((d) => [d.id, d.documentUpdatedAt]));
  try {
    await withStore("readwrite", (s) => {
      const walk = s.openCursor();
      walk.onsuccess = () => {
        const cursor = walk.result;
        if (cursor === null) return;
        const key = String(cursor.key);
        const prefix = keyOf(account, "");
        if (!key.startsWith(prefix)) {
          cursor.continue();
          return;
        }
        const id = key.slice(prefix.length);
        const kept: unknown = cursor.value;
        const updated = updatedAt.get(id);
        if (updated === undefined || !isKept(kept)) cursor.delete();
        // A later one was saved while the drafts were being listed.
        else if (
          updated !== null &&
          Date.parse(kept.savedAt) >= Date.parse(updated)
        ) {
          found.set(id, kept.picture);
        }
        cursor.continue();
      };
    });
  } catch (e) {
    console.warn("scenario editor: reading the drafts' pictures failed:", e);
  }
  return found;
}

export async function removeDraftThumbnail(id: string): Promise<void> {
  const account = currentPublicId();
  if (account === null) return;
  try {
    await withStore("readwrite", (s) => s.delete(keyOf(account, id)));
  } catch (e) {
    console.warn("scenario editor: removing the draft's picture failed:", e);
  }
}
