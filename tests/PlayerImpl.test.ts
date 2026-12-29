import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { Game, Player } from "@openfront/engine/game/Game";
import { PlayerImpl } from "@openfront/engine/game/PlayerImpl";
import { setup } from "./util/Setup";

let game: Game;
let player: PlayerImpl;
let other: Player;

describe("PlayerImpl", () => {
  beforeEach(async () => {
    game = await setup("plains", { instantBuild: true }, [
      new PlayerInfo("player", PlayerType.Human, null, "player_id"),
      new PlayerInfo("other", PlayerType.Human, null, "other_id"),
    ]);

    player = game.player("player_id") as PlayerImpl;
    other = game.player("other_id");

    player.conquer(game.ref(0, 0));
    other.conquer(game.ref(50, 50));
    player.addGold(BigInt(1000000));

    game.config().structureMinDist = () => 10;
  });

  test("City can be upgraded", () => {
    const city = player.buildUnit(UnitType.City, game.ref(0, 0), {});
    const buCity = player
      .buildableUnits(game.ref(0, 0))
      .find((bu) => bu.type === UnitType.City);
    expect(buCity).toBeDefined();
    expect(buCity!.canUpgrade).toBe(city.id());
  });

  test("opt-in new placement rail preview is available beside an upgradeable factory", () => {
    for (let x = 0; x < 100; x++) {
      for (let y = 0; y < 100; y++) player.conquer(game.ref(x, y));
    }
    const factory = player.buildUnit(UnitType.Factory, game.ref(30, 30), {});
    const city = player.buildUnit(UnitType.City, game.ref(90, 30), {});
    const tile = game.ref(35, 30);
    const normal = player.buildableUnits(tile, [UnitType.Factory])[0];
    const preview = player.buildableUnits(tile, [UnitType.Factory], true)[0];
    expect(normal.canUpgrade).toBe(factory.id());
    expect(normal.ghostRailPaths).toEqual([]);
    expect(preview.canUpgrade).toBe(normal.canUpgrade);
    expect(preview.canBuild).toBe(normal.canBuild);
    expect(preview.cost).toBe(normal.cost);
    expect(preview.canBuild).not.toBe(false);
    expect(preview.ghostRailPaths[0][0]).toBe(city.tile());
    expect(preview.ghostRailPaths[0].slice(-1)).toEqual([preview.canBuild]);
  });

  test("new placement rail preview stays empty without a valid spawn", () => {
    const factory = player.buildUnit(UnitType.Factory, game.ref(0, 0), {});
    const preview = player.buildableUnits(
      game.ref(0, 0),
      [UnitType.Factory],
      true,
    )[0];
    expect(preview.canUpgrade).toBe(factory.id());
    expect(preview.canBuild).toBe(false);
    expect(preview.ghostRailPaths).toEqual([]);
    expect(preview.overlappingRailroads).toEqual([]);
  });

  test("DefensePost cannot be upgraded", () => {
    player.buildUnit(UnitType.DefensePost, game.ref(0, 0), {});
    const buDefensePost = player
      .buildableUnits(game.ref(0, 0))
      .find((bu) => bu.type === UnitType.DefensePost);
    expect(buDefensePost).toBeDefined();
    expect(buDefensePost!.canUpgrade).toBeFalsy();
  });

  test("City can be upgraded from another city", () => {
    const city = player.buildUnit(UnitType.City, game.ref(0, 0), {});
    const cityToUpgrade = player.findUnitToUpgrade(
      UnitType.City,
      game.ref(0, 1),
    );
    expect(cityToUpgrade).toBeTruthy();
    if (cityToUpgrade === false) {
      return;
    }
    expect(cityToUpgrade.id()).toBe(city.id());
  });
  test("City cannot be upgraded when too far away", () => {
    player.buildUnit(UnitType.City, game.ref(0, 0), {});
    const cityToUpgrade = player.findUnitToUpgrade(
      UnitType.City,
      game.ref(50, 50),
    );
    expect(cityToUpgrade).toBe(false);
  });
  test("Unit cannot be upgraded when not enough gold", () => {
    player.buildUnit(UnitType.City, game.ref(0, 0), {});
    player.removeGold(BigInt(1000000));
    const cityToUpgrade = player.findUnitToUpgrade(
      UnitType.City,
      game.ref(0, 1),
    );
    expect(cityToUpgrade).toBe(false);
  });

  describe("units() type filtering", () => {
    beforeEach(() => {
      player.buildUnit(UnitType.City, game.ref(0, 0), {});
      player.buildUnit(UnitType.DefensePost, game.ref(11, 0), {});
      player.buildUnit(UnitType.City, game.ref(0, 11), {});
      player.buildUnit(UnitType.MissileSilo, game.ref(11, 11), {});
    });

    // Reference implementation: filter _units preserving insertion order.
    function expected(...types: UnitType[]) {
      const ts = new Set(types);
      return player.units().filter((u) => ts.has(u.type()));
    }

    test("single type returns matching units in insertion order", () => {
      expect(player.units(UnitType.City)).toEqual(expected(UnitType.City));
      expect(player.units(UnitType.City)).toHaveLength(2);
    });

    test("returns a fresh array, not the internal or shared buffer", () => {
      const a = player.units(UnitType.City);
      const b = player.units(UnitType.City);
      expect(a).not.toBe(b);
      expect(a).not.toBe(player.units());
      // Mutating one result must not affect a later query.
      a.length = 0;
      expect(player.units(UnitType.City)).toHaveLength(2);
    });

    test("two and three types return the union in insertion order", () => {
      expect(player.units(UnitType.City, UnitType.MissileSilo)).toEqual(
        expected(UnitType.City, UnitType.MissileSilo),
      );
      expect(
        player.units(UnitType.City, UnitType.DefensePost, UnitType.MissileSilo),
      ).toEqual(
        expected(UnitType.City, UnitType.DefensePost, UnitType.MissileSilo),
      );
      // Duplicate types don't duplicate results.
      expect(player.units(UnitType.City, UnitType.City)).toEqual(
        expected(UnitType.City),
      );
    });

    test("array of types (Set path) and no match", () => {
      expect(
        player.units([
          UnitType.City,
          UnitType.DefensePost,
          UnitType.MissileSilo,
          UnitType.Port,
        ]),
      ).toEqual(
        expected(UnitType.City, UnitType.DefensePost, UnitType.MissileSilo),
      );
      expect(player.units(UnitType.Port)).toEqual([]);
    });
  });

  test("Can't send alliance requests when dead", () => {
    // conquer other
    const otherTiles = other.tiles();
    for (const tile of otherTiles) {
      player.conquer(tile);
    }
    expect(other.canSendAllianceRequest(player)).toBe(false);
  });

  describe("tiles()", () => {
    test("returns a live view that reflects later ownership changes", () => {
      const tiles = player.tiles();
      const sizeBefore = tiles.size;
      const tile = game.ref(5, 5);
      player.conquer(tile);
      expect(tiles.has(tile)).toBe(true);
      expect(tiles.size).toBe(sizeBefore + 1);
    });

    test("every tile is visited when relinquishing during iteration", () => {
      player.conquer(game.ref(1, 0));
      player.conquer(game.ref(2, 0));
      const owned = player.numTilesOwned();
      expect(owned).toBeGreaterThan(1);
      // SpawnExecution relinquishes all tiles while iterating tiles().
      let visited = 0;
      player.tiles().forEach((t) => {
        visited++;
        player.relinquish(t);
      });
      expect(visited).toBe(owned);
      expect(player.numTilesOwned()).toBe(0);
    });
  });

  describe("portSpawn", () => {
    test("returns false when candidate has no valid shore tiles", () => {
      // (0, 0) is owned, but not shore
      expect(game.isShore(game.ref(0, 0))).toBe(false);
      expect(player.portSpawn(game.ref(0, 0), null)).toBe(false);
    });

    test("returns shore tile when available within valid structure spawn tiles", () => {
      const tile = game.ref(0, 0);
      game.map().setShorelineBit(tile);
      expect(game.isShore(tile)).toBe(true);
      expect(player.portSpawn(tile, null)).toBe(tile);
    });

    test("scans validTiles array directly and picks first shore tile", () => {
      const t1 = game.ref(0, 1);
      const t2 = game.ref(1, 0);
      game.map().setShorelineBit(t2);

      expect(player.portSpawn(game.ref(0, 0), [t1, t2])).toBe(t2);
    });

    test("returns false when candidate shore tile is blocked by nearby structure", () => {
      const tile = game.ref(0, 0);
      game.map().setShorelineBit(tile);
      player.buildUnit(UnitType.DefensePost, tile, {});
      expect(player.portSpawn(tile, null)).toBe(false);
    });
  });

  describe("canAttack", () => {
    test("returns true for unowned land directly adjacent to player territory", () => {
      // player owns (0, 0). (0, 1) is unowned land adjacent to (0, 0).
      const adjacentNeutral = game.ref(0, 1);
      expect(game.hasOwner(adjacentNeutral)).toBe(false);
      expect(player.canAttack(adjacentNeutral)).toBe(true);
    });

    test("returns true for unowned land reachable from player border across multiple neutral tiles", () => {
      // player owns (0, 0). (0, 2) is reachable via neutral land tile (0, 1)
      const neutralIntermediate = game.ref(0, 1);
      const twoStepTarget = game.ref(0, 2);

      expect(game.isLand(twoStepTarget)).toBe(true);
      expect(game.hasOwner(twoStepTarget)).toBe(false);
      expect(game.isLand(neutralIntermediate)).toBe(true);
      expect(game.hasOwner(neutralIntermediate)).toBe(false);

      const playerTile = game.ref(0, 0);
      expect(Array.from(game.neighbors(playerTile))).not.toContain(
        twoStepTarget,
      );

      expect(player.canAttack(twoStepTarget)).toBe(true);
    });

    test("returns false for unowned tile unreachable from player border", () => {
      const isolated = game.ref(5, 5);
      expect(game.hasOwner(isolated)).toBe(false);
      // Surround isolated tile with water so no neutral land path can reach player
      game.forEachNeighbor(isolated, (n) => game.map().setWater(n));
      expect(player.canAttack(isolated)).toBe(false);
    });

    test("returns false when targeting own tile", () => {
      expect(player.canAttack(game.ref(0, 0))).toBe(false);
    });
  });

  // Small blobs of land: some players touch, some don't, with unequal border lengths
  test("sharesBorderWith finds the same neighbors from either side", () => {
    const random = new PseudoRandom(7);
    const players: Player[] = [player, other];
    for (let i = 0; i < 6; i++) {
      players.push(
        game.addPlayer(
          new PlayerInfo(`p${i}`, PlayerType.Human, null, `p${i}`),
        ),
      );
    }
    players.forEach((p, i) => {
      for (let blob = 0; blob <= i % 3; blob++) {
        const [x0, y0] = [random.nextInt(0, 80), random.nextInt(0, 80)];
        const size = 5 + i * 2;
        for (let x = x0; x < Math.min(100, x0 + size); x++) {
          for (let y = y0; y < Math.min(100, y0 + size); y++) {
            p.conquer(game.ref(x, y));
          }
        }
      }
    });

    const touching = new Set<string>();
    game.map().forEachTile((tile) => {
      game.forEachNeighbor(tile, (n) => {
        touching.add(`${game.ownerID(tile)}-${game.ownerID(n)}`);
      });
    });
    const seen = new Set<boolean>();
    for (const a of players) {
      for (const b of players) {
        if (a === b) continue;
        const expected = touching.has(`${a.smallID()}-${b.smallID()}`);
        expect(a.sharesBorderWith(b), `${a.id()}, ${b.id()}`).toBe(expected);
        seen.add(expected);
      }
      expect(a.sharesBorderWith(game.terraNullius())).toBe(
        touching.has(`${a.smallID()}-0`),
      );
    }
    expect(seen).toEqual(new Set([true, false]));
  });
});
