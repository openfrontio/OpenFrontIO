/**
 * Publishes a scenario version to the Steam Workshop through the desktop
 * shell (OPE-905). The editor calls it after the API has published the
 * version, which stays the source of truth.
 */

import type {
  DesktopWorkshopBridge,
  WorkshopPublishResult,
} from "../DesktopShell";
import { translateText } from "../Utils";

/** The most the shell takes for the preview image. */
export const MAX_PREVIEW_BYTES = 1_000_000;
/** The most the shell takes for the title, in UTF-8 bytes. */
const MAX_TITLE_BYTES = 128;

export interface WorkshopScenario {
  id: string;
  name: string;
  description: string;
  version: number;
  /** The bundle's thumbnail, webp. */
  thumbnail: Uint8Array;
}

/**
 * Publishes `scenario` to its Workshop item. `toPng` converts the webp
 * thumbnail to a PNG of at most `maxBytes`; tests pass their own, as jsdom
 * has no canvas.
 */
export async function publishToWorkshop(
  workshop: DesktopWorkshopBridge,
  scenario: WorkshopScenario,
  toPng: (
    webp: Uint8Array,
    maxBytes: number,
  ) => Promise<Uint8Array> = webpToPng,
): Promise<WorkshopPublishResult> {
  return workshop.publish({
    scenarioId: scenario.id,
    title: workshopTitle(scenario.name),
    description:
      scenario.description.trim() !== ""
        ? scenario.description
        : translateText("scenario_editor.workshop_description"),
    previewPng: await toPng(scenario.thumbnail, MAX_PREVIEW_BYTES),
    changeNote: translateText("scenario_editor.version", {
      version: scenario.version,
    }),
  });
}

/**
 * The name, cut to what the shell takes. A name is at most 64 characters,
 * which can be more than 128 bytes; the cut keeps whole code points.
 */
export function workshopTitle(name: string): string {
  const encoder = new TextEncoder();
  let title = name.trim() || translateText("scenario_editor.untitled");
  while (encoder.encode(title).length > MAX_TITLE_BYTES) {
    title = Array.from(title).slice(0, -1).join("");
  }
  return title;
}

/** The webp as a PNG, scaled down until it is at most `maxBytes`. */
export async function webpToPng(
  webp: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array> {
  const image = await createImageBitmap(
    new Blob([webp as BlobPart], { type: "image/webp" }),
  );
  try {
    let { width, height } = image;
    for (;;) {
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext("2d")!.drawImage(image, 0, 0, width, height);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      const png = new Uint8Array(await blob.arrayBuffer());
      if (png.length <= maxBytes || (width === 1 && height === 1)) return png;
      // A PNG's size goes roughly with its area.
      const scale = Math.sqrt(maxBytes / png.length) * 0.9;
      width = Math.max(1, Math.floor(width * scale));
      height = Math.max(1, Math.floor(height * scale));
    }
  } finally {
    image.close();
  }
}
