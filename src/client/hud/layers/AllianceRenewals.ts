import { GameUpdates, Tick } from "@openfront/engine-api/game/GameTypes";
import {
  AllianceView,
  GameUpdateType,
} from "@openfront/engine-api/game/GameUpdates";
import type { GameView, PlayerView } from "../../view";

// Who asked to renew each of my alliances in its current renewal window,
// for the layers that show it: the events feed and the alliance cards. The
// game says it with an AllianceExtension update per player who asks, to
// every client. The alliance's own hasExtensionRequest only says that the
// window is open.
//
// What was said in one window says nothing about the next: an agreement
// counts only while the alliance is in the window it was made in. Extending
// the alliance moves its end past the window, and breaking it or letting it
// expire takes it from my alliances, so either forgets it.
export class AllianceRenewals {
  // Alliance ID -> the small ID of each player who asked, and when.
  private agreed = new Map<number, Map<number, Tick>>();
  private lastRead: GameUpdates | null = null;

  constructor(private readonly game: GameView) {}

  /**
   * Takes in the tick's updates. Each layer calls it with them before it
   * looks at anything here; the second call finds nothing new.
   */
  read(updates: GameUpdates | null) {
    if (updates !== null && updates !== this.lastRead) {
      this.lastRead = updates;
      const now = this.game.ticks();
      for (const update of updates[GameUpdateType.AllianceExtension] ?? []) {
        let players = this.agreed.get(update.allianceID);
        if (players === undefined) {
          players = new Map();
          this.agreed.set(update.allianceID, players);
        }
        players.set(update.playerID, now);
      }
    }
    this.forgetEnded();
  }

  /** My alliance with the player, if we have one. */
  allianceWith(player: PlayerView): AllianceView | undefined {
    return this.game
      .myPlayer()
      ?.alliances()
      .find((alliance) => alliance.other === player.id());
  }

  /** Whether the alliance is in its renewal window: the cards prompt for it. */
  inWindow(alliance: AllianceView): boolean {
    return (
      alliance.expiresAt <=
      this.game.ticks() + this.game.config().allianceExtensionPromptOffset()
    );
  }

  /** Whether the player asked to renew the alliance in its current window. */
  agreedBy(alliance: AllianceView, playerSmallID: number): boolean {
    const at = this.agreed.get(alliance.id)?.get(playerSmallID);
    return at !== undefined && this.fromThisWindow(alliance, at);
  }

  /** Whether my ally in the alliance asked to renew it in this window. */
  allyAgreed(alliance: AllianceView): boolean {
    return this.agreedBy(alliance, this.game.player(alliance.other).smallID());
  }

  // Said in the window the alliance is in now. The game takes a request to
  // renew only once the window is open, so one from before it opened was
  // from the last one. One from later in the game was not said yet: the
  // replay viewer seeked back before it.
  private fromThisWindow(alliance: AllianceView, at: Tick): boolean {
    return (
      this.inWindow(alliance) &&
      at <= this.game.ticks() &&
      at >=
        alliance.expiresAt - this.game.config().allianceExtensionPromptOffset()
    );
  }

  private forgetEnded() {
    if (this.agreed.size === 0) return;
    const mine = new Map(
      (this.game.myPlayer()?.alliances() ?? []).map((a) => [a.id, a]),
    );
    for (const [id, players] of this.agreed) {
      const alliance = mine.get(id);
      for (const [player, at] of players) {
        if (alliance === undefined || !this.fromThisWindow(alliance, at)) {
          players.delete(player);
        }
      }
      if (players.size === 0) this.agreed.delete(id);
    }
  }
}

// One per game, shared by the layers of that game.
const renewals = new WeakMap<GameView, AllianceRenewals>();

/** The renewals of the game's alliances, as both layers see them. */
export function allianceRenewals(game: GameView): AllianceRenewals {
  let found = renewals.get(game);
  if (found === undefined) {
    found = new AllianceRenewals(game);
    renewals.set(game, found);
  }
  return found;
}
