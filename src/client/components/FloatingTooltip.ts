import { html, render, TemplateResult } from "lit";

/**
 * A hover tooltip rendered into <body>, so it floats above cards and modal
 * panels that clip their overflow. Where the Popover API is, it is a popover:
 * in the top layer, above a modal dialog too. One shared element: showing a
 * new one replaces the last. Placed above the anchor (below if there's no
 * room), aligned to its right edge or its centre, and clamped to the viewport.
 * While shown it follows the anchor every frame, and hides itself if the
 * anchor leaves the page or stops showing (lobby cards re-render under the
 * pointer, and a modal or drawer can hide under it, so mouseleave isn't
 * guaranteed). Escape dismisses it, before anything else Escape would close,
 * and so does a press anywhere but the anchor and the tooltip (a tap
 * elsewhere, where nothing takes focus to blur the anchor).
 */
let host: HTMLDivElement | null = null;
let anchor: HTMLElement | null = null;
let align: TooltipAlign = "end";
let frame: number | null = null;
let stopListening: (() => void) | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

const GAP = 6;
const MARGIN = 8;
// Time for the pointer to cross the gap from the anchor to a hoverable one.
const HIDE_DELAY_MS = 150;

/** Which part of the anchor the tooltip lines up with. */
export type TooltipAlign = "end" | "center";

export interface TooltipOptions {
  align?: TooltipAlign;
  /**
   * The pointer may move onto it to read it, without it going: the anchor
   * hides it with hideFloatingTooltipSoon, and the tooltip stays while the
   * pointer is over it.
   */
  hoverable?: boolean;
}

export function showFloatingTooltip(
  target: HTMLElement,
  content: TemplateResult,
  options: TooltipOptions = {},
): void {
  cancelHideSoon();
  // A host taken off the page with what held it is made again.
  if (host === null || !host.isConnected) host = createHost();
  anchor = target;
  align = options.align ?? "end";
  const hoverable = options.hoverable ?? false;
  render(
    html`<div
      role="tooltip"
      class="${
        hoverable ? "pointer-events-auto" : "pointer-events-none"
      } fixed z-[10030] w-max max-w-64 rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-left text-xs normal-case tracking-normal text-white shadow-xl"
      @pointerenter=${hoverable ? cancelHideSoon : null}
      @mousedown=${
        // A press on it leaves focus where it is: the anchor's blur would
        // hide it under the pointer.
        hoverable ? (e: MouseEvent) => e.preventDefault() : null
      }
      @pointerleave=${
        hoverable
          ? (e: PointerEvent) => {
              if (e.pointerType === "mouse") hideFloatingTooltipSoon();
            }
          : null
      }
    >
      ${content}
    </div>`,
    host,
  );
  if (host.popover === "manual" && !host.matches(":popover-open")) {
    host.showPopover();
  }
  if (stopListening === null) {
    window.addEventListener("keydown", onEscape, true);
    document.addEventListener("pointerdown", onPressElsewhere, true);
    stopListening = () => {
      window.removeEventListener("keydown", onEscape, true);
      document.removeEventListener("pointerdown", onPressElsewhere, true);
    };
  }
  // Placed now, at this anchor: not a frame late at the last one's.
  if (frame !== null) cancelAnimationFrame(frame);
  follow();
}

/** The element whose tooltip is showing, or null. */
export function floatingTooltipAnchor(): HTMLElement | null {
  return anchor;
}

/**
 * Hides it in a moment, unless it is shown again or the pointer reaches it
 * (a hoverable one) first.
 */
export function hideFloatingTooltipSoon(): void {
  cancelHideSoon();
  hideTimer = setTimeout(hideFloatingTooltip, HIDE_DELAY_MS);
}

function cancelHideSoon(): void {
  if (hideTimer !== null) clearTimeout(hideTimer);
  hideTimer = null;
}

export function hideFloatingTooltip(): void {
  cancelHideSoon();
  if (frame !== null) cancelAnimationFrame(frame);
  frame = null;
  anchor = null;
  stopListening?.();
  stopListening = null;
  if (!host) return;
  render(html``, host);
  if (host.popover === "manual" && host.matches(":popover-open")) {
    host.hidePopover();
  }
}

// An empty box at the viewport's corner: the tooltip inside is placed by
// itself. As a popover, the UA's look for one (centred, bordered, painted) is
// undone.
function createHost(): HTMLDivElement {
  const el = document.createElement("div");
  if ("showPopover" in el) {
    el.popover = "manual";
    el.className =
      "pointer-events-none fixed inset-auto top-0 left-0 m-0 size-0 overflow-visible border-0 bg-transparent p-0";
  }
  return document.body.appendChild(el);
}

function onEscape(e: KeyboardEvent): void {
  if (e.key !== "Escape" || anchor === null) return;
  e.stopImmediatePropagation();
  e.preventDefault();
  hideFloatingTooltip();
}

function onPressElsewhere(e: PointerEvent): void {
  const target = e.target as Node | null;
  if (target === null || anchor === null) return;
  if (anchor.contains(target) || host?.contains(target)) return;
  hideFloatingTooltip();
}

function follow(): void {
  const tip = host?.firstElementChild as HTMLElement | null;
  if (
    !anchor ||
    !tip ||
    !anchor.isConnected ||
    // Hidden (display: none), or in something put out of reach (inert).
    anchor.getClientRects().length === 0 ||
    anchor.closest("[inert]") !== null
  ) {
    hideFloatingTooltip();
    return;
  }
  const a = anchor.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  const above = a.top - GAP - t.height;
  const top = above >= MARGIN ? above : a.bottom + GAP;
  const wanted =
    align === "center" ? a.left + (a.width - t.width) / 2 : a.right - t.width;
  const left = Math.min(
    Math.max(MARGIN, wanted),
    window.innerWidth - t.width - MARGIN,
  );
  tip.style.top = `${top}px`;
  tip.style.left = `${left}px`;
  frame = requestAnimationFrame(follow);
}
