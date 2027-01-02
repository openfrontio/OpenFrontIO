/**
 * The shape of the pictures of effects that are seen on a map, for the cards: as wide as
 * an Inventory tile. What matters is in the square in the middle, as that is all a square
 * card of the Store shows. The sides are only more sea or land. An explosion is a square.
 */
export const PICTURE_ASPECT = 11 / 8;

/** How much is on each side of the square, as a share of its width. */
export const PICTURE_SIDE = (PICTURE_ASPECT - 1) / 2;
