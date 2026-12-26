// Links that open the Account page with the prestige confirmation up: the
// account modal reads the one-shot `prestige=1` arg and opens the flow once
// /users/@me says the player can prestige.

export const PRESTIGE_HASH = "modal=account&prestige=1";

/** From inside a game: a full path, so it also leaves the game. */
export const PRESTIGE_HREF = `/#${PRESTIGE_HASH}`;
