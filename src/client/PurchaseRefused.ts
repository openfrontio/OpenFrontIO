/**
 * Dispatched on document when checkout refuses a purchase because our copy of
 * the account is old, after the player has read why. The account refresh that
 * follows can fail, and then nothing else would redraw the store.
 */
export const PURCHASE_REFUSED = "purchaseRefused";
