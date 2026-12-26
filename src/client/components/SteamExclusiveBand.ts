import { html, nothing } from "lit";
import type { ResolvedCosmetic } from "../Cosmetics";
import { translateText } from "../Utils";
import { isSteamExclusive } from "./CosmeticPresentation";

/**
 * The "Steam exclusive" band across the artwork's top-right corner, for a
 * Steam exclusive item. Goes in a `relative @container` box around the art: a
 * narrow box gets the smaller band.
 */
export function steamExclusiveBand(resolved: ResolvedCosmetic) {
  if (!isSteamExclusive(resolved)) return nothing;
  return html`<span
    data-cosmetic-steam-exclusive
    class="pointer-events-none absolute right-0 top-0 z-[5] h-20 w-20 overflow-hidden rounded-tr-lg @min-[140px]:h-28 @min-[140px]:w-28"
  >
    <span
      class="absolute -right-[21px] top-[27px] w-[110px] rotate-45 truncate bg-aquarius px-[10px] py-px text-center text-[9px] font-black uppercase leading-[12px] tracking-normal text-deep-navy shadow-[0_2px_6px_rgba(0,0,0,0.5)] @min-[140px]:-right-[26px] @min-[140px]:top-[35px] @min-[140px]:w-[140px] @min-[140px]:px-[18px] @min-[140px]:text-[11px] @min-[140px]:leading-4"
      >${translateText("cosmetics.steam_exclusive")}</span
    >
  </span>`;
}
