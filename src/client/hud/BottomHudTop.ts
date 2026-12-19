import { Controller } from "../Controller";
import { on } from "../Lifecycle";

/**
 * Keeps the bottom HUD, and so the events column, under the top HUD pieces
 * over it: the player card and the right HUD (sidebar and replay panel),
 * whichever reaches lower. index.html keeps 5rem (and the health warnings'
 * offset) as the least room; the card wraps onto more lines when it narrows
 * or the HUD is large, and the right HUD is taller in a replay, so this sets
 * --top-hud-bottom on #game-bottom-hud: where the lower of the two ends, in
 * screen pixels.
 *
 * It measures only when one of them changes size or moves, the HUD size
 * changes or the window resizes, never per tick.
 *
 * The card shows on hover and empties when it hides. Its room is kept while
 * it is hidden, so the feed doesn't move each time the pointer goes from a
 * player's land to the sea; a resize or a new HUD size lets it go, until the
 * card shows again.
 */
export class BottomHudTop implements Controller {
  init(): () => void {
    const bottomHud = document.getElementById("game-bottom-hud");
    if (bottomHud === null) return () => {};
    const cardHost = document.querySelector("player-info-overlay");
    const rightHud = document.getElementById("game-right-hud");
    // The card's wrapper, the child the overlay renders once it is active.
    let card: Element | null = null;
    // Where the card ended the last time it was shown.
    let cardBottom = 0;
    // <html> carries other settings too (the HUD opacity): only a new HUD
    // size moves the card.
    const hudScale = () =>
      document.documentElement.style.getPropertyValue("--hud-scale");
    let lastHudScale = hudScale();

    const measure = () => {
      if (
        card !== null &&
        card.querySelector(".hud-panel.invisible") === null
      ) {
        cardBottom = card.getBoundingClientRect().bottom;
      }
      const bottom = Math.max(
        cardBottom,
        rightHud?.getBoundingClientRect().bottom ?? 0,
      );
      bottomHud.style.setProperty("--top-hud-bottom", `${Math.ceil(bottom)}px`);
    };
    // The layout changed: the hidden card's room is no longer known.
    const relayout = () => {
      cardBottom = 0;
      measure();
    };

    // A change of size: the card wrapping, the replay panel opening.
    const resized = new ResizeObserver(measure);
    // A move or a zoom, which a ResizeObserver doesn't see: the spawn and
    // immunity bars (the card's margin), the health warnings
    // (--game-health-offset on the card and the right HUD) and the HUD size
    // (--hud-scale on <html>). The card's host also tells when the card is
    // rendered.
    const style = { attributes: true, attributeFilter: ["style"] };
    const moved = new MutationObserver((records) => {
      findCard();
      const scale = hudScale();
      if (scale !== lastHudScale) {
        lastHudScale = scale;
        relayout();
      } else {
        measure();
      }
    });
    const findCard = () => {
      const next = cardHost?.firstElementChild ?? null;
      if (next === card) return;
      if (card) resized.unobserve(card);
      card = next;
      if (card) {
        resized.observe(card);
        moved.observe(card, style);
      }
    };

    if (cardHost) moved.observe(cardHost, { ...style, childList: true });
    if (rightHud) {
      resized.observe(rightHud);
      moved.observe(rightHud, style);
    }
    moved.observe(document.documentElement, style);
    const stopResize = on(window, "resize", relayout);
    findCard();
    measure();

    return () => {
      resized.disconnect();
      moved.disconnect();
      stopResize();
      bottomHud.style.removeProperty("--top-hud-bottom");
    };
  }
}
