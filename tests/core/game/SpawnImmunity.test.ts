import { PlayerType } from "@openfront/engine-api/game/GameTypes";
import { GameLike, PlayerLike } from "@openfront/engine-api/game/ReadViews";
import {
  isSpawnImmune,
  spawnImmunityBlocksAttack,
} from "@openfront/engine-lib/game/SpawnImmunity";

const player = (type: PlayerType) => ({ type: () => type }) as PlayerLike;
const game = (human: boolean, nation: boolean) =>
  ({
    isSpawnImmunityActive: () => human,
    isNationSpawnImmunityActive: () => nation,
  }) as GameLike;

describe("SpawnImmunity", () => {
  test("humans and nations each follow their own window; bots never", () => {
    const humanOnly = game(true, false);
    expect(isSpawnImmune(player(PlayerType.Human), humanOnly)).toBe(true);
    expect(isSpawnImmune(player(PlayerType.Nation), humanOnly)).toBe(false);
    const nationOnly = game(false, true);
    expect(isSpawnImmune(player(PlayerType.Human), nationOnly)).toBe(false);
    expect(isSpawnImmune(player(PlayerType.Nation), nationOnly)).toBe(true);
    expect(isSpawnImmune(player(PlayerType.Bot), game(true, true))).toBe(false);
  });

  test("only a human attacker is held back", () => {
    const g = game(true, true);
    const target = player(PlayerType.Human);
    expect(spawnImmunityBlocksAttack(player(PlayerType.Human), target, g)).toBe(
      true,
    );
    expect(
      spawnImmunityBlocksAttack(player(PlayerType.Nation), target, g),
    ).toBe(false);
    expect(
      spawnImmunityBlocksAttack(
        player(PlayerType.Human),
        target,
        game(false, false),
      ),
    ).toBe(false);
  });
});
