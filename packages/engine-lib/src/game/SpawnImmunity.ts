import { PlayerType } from "@openfront/engine-api/game/GameTypes";
import { GameLike, PlayerLike } from "@openfront/engine-api/game/ReadViews";

export function isSpawnImmune(player: PlayerLike, game: GameLike): boolean {
  switch (player.type()) {
    case PlayerType.Human:
      return game.isSpawnImmunityActive();
    case PlayerType.Nation:
      return game.isNationSpawnImmunityActive();
    default:
      return false;
  }
}

// Only human attackers respect spawn immunity.
export function spawnImmunityBlocksAttack(
  attacker: PlayerLike,
  target: PlayerLike,
  game: GameLike,
): boolean {
  return attacker.type() === PlayerType.Human && isSpawnImmune(target, game);
}
