import { html, type TemplateResult } from "lit";

/** Steam's logo, in the current text colour. */
export function steamLogo(className = "h-3.5 w-3.5"): TemplateResult {
  return html`<svg
    class="${className} shrink-0 pointer-events-none"
    viewBox="0 0 91.05 91.21"
    fill="currentColor"
    aria-hidden="true"
  >
    <path
      d="M45.45,0C21.49,0,1.87,18.47,0,41.95l24.44,10.11c2.07-1.42,4.57-2.24,7.27-2.24,.24,0,.48,0,.72,.02l10.87-15.76c0-.07,0-.15,0-.22,0-9.48,7.72-17.2,17.2-17.2s17.2,7.72,17.2,17.2-7.72,17.2-17.2,17.2c-.13,0-.26,0-.39,0l-15.5,11.06c0,.2,.01,.41,.01,.61,0,7.12-5.79,12.91-12.91,12.91-6.25,0-11.47-4.46-12.66-10.37L1.57,58.03c5.41,19.14,23,33.18,43.88,33.18,25.19,0,45.6-20.42,45.6-45.6S70.63,0,45.45,0Z"
    />
    <path
      d="M28.58,69.2l-5.6-2.31c.99,2.07,2.71,3.8,4.99,4.75,4.93,2.05,10.61-.29,12.67-5.22,.99-2.39,1-5.02,.01-7.41-.98-2.39-2.84-4.26-5.23-5.25-2.37-.99-4.91-.95-7.14-.11l5.79,2.39c3.64,1.52,5.36,5.69,3.84,9.33-1.51,3.64-5.69,5.36-9.33,3.84Z"
    />
    <path
      d="M71.96,33.85c0-6.32-5.14-11.46-11.46-11.46s-11.46,5.14-11.46,11.46,5.14,11.46,11.46,11.46,11.46-5.14,11.46-11.46Zm-20.05-.02c0-4.75,3.86-8.61,8.61-8.61s8.61,3.85,8.61,8.61-3.85,8.61-8.61,8.61-8.61-3.85-8.61-8.61Z"
    />
  </svg>`;
}

const CTA_BUTTON_BASE =
  "cursor-pointer items-center justify-center gap-1.5 rounded-sm border-t border-white/25 font-bold whitespace-nowrap text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.25),0_2px_4px_rgb(0_0_0/0.4)] transition-[filter,transform] hover:brightness-110 active:translate-y-px active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white motion-reduce:transition-none motion-reduce:active:translate-y-0";

/**
 * Size and display of a call-to-action button, kept out of the look below so a
 * caller can swap them: two utilities for one property (`text-xs`, `text-sm`)
 * don't override each other by their order in the class list.
 */
export const CTA_BUTTON_SIZE = "inline-flex px-3 py-1.5 text-xs";

/** The Steam-green call-to-action button look, shared by every store button. */
export const STEAM_CTA_BUTTON = `${CTA_BUTTON_BASE} bg-linear-to-b from-steam-green to-steam-green-dark`;

/** The same button for something that isn't a store link: the editor itself. */
export const EDITOR_CTA_BUTTON = `${CTA_BUTTON_BASE} bg-malibu-blue`;
