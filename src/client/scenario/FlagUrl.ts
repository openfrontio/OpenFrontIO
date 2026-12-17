import { assetUrl } from "@openfront/shared/AssetUrls";

/**
 * A nation's flag image. Null for one without, or whose flag makes no valid
 * path: a scenario from a file may name anything.
 */
export function flagUrl(flag: string | null): string | null {
  if (flag === null) return null;
  try {
    return assetUrl(`flags/${flag}.svg`);
  } catch {
    return null;
  }
}
