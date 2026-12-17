import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  ColoredTeams,
  PlayerInfo,
  PlayerType,
  Team,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  CROWD_CONTROL_LAND_MAX,
  CROWD_CONTROL_LAND_MIN,
  CrowdControlGameEffect,
  CrowdControlGameEffects,
  CrowdControlInstantEffect,
  crowdControlNukeMinTiles,
  GameID,
} from "@openfront/engine-api/Schemas";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { zInt, zPlayerRef } from "@openfront/engine-lib/snapshot/SnapshotType";
import { assertNever } from "@openfront/engine-lib/Util";
import { z } from "zod";
import { Execution, Game, Player, Unit } from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";
import { AttackExecution } from "./AttackExecution";
import { structureExecution } from "./ConstructionExecution";
import { NationExecution } from "./NationExecution";
import { NukeExecution } from "./NukeExecution";
import { PlayerExecution } from "./PlayerExecution";
import { RetreatExecution } from "./RetreatExecution";
import { WarshipExecution } from "./WarshipExecution";

export const CROWD_CONTROL_GIFT_GOLD_MIN = 50_000n;
export const CROWD_CONTROL_FORTIFY_POSTS = 3;
// Enough to take a neutral nation to Friendly or Hostile (beyond ±50).
export const CROWD_CONTROL_RELATION_SWING = 75;
// Owns what the viewers send at the streamer, so the streamer's SAMs and
// warships fight it. It has no land, so it never shows on the leaderboard or
// counts toward a win.
// Player ids go over the wire, which takes 8 to 10 letters and digits.
export const CROWD_CONTROL_PLAYER_ID = "CrowdCtrl";
const FREE_BUILD_ATTEMPTS = 30;
const AIRSTRIKE_AIM_ATTEMPTS = 30;
const REBEL_SEED_ATTEMPTS = 10;

const STRUCTURES = [
  UnitType.City,
  UnitType.Port,
  UnitType.Factory,
  UnitType.DefensePost,
  UnitType.SAMLauncher,
  UnitType.MissileSilo,
] as const;

export class CrowdControlExecution implements Execution {
  private mg: Game;
  private ticksLeft = 0;

  constructor(
    private gameID: GameID,
    private player: Player,
    private effect: CrowdControlGameEffect,
    private seed: number,
    private durationSec: number | undefined = undefined,
    private stop = false,
  ) {}

  // Effects land in init: GameImpl ticks the running executions before it
  // inits new ones, so deferring to tick would delay them a turn.
  init(mg: Game, ticks: number): void {
    this.mg = mg;
    if (mg.config().gameConfig().crowdControl !== true) {
      console.warn(`crowd_control intent in a game without crowdControl`);
      return;
    }
    if (this.stop) {
      for (const exec of mg.executions()) {
        if (
          exec instanceof CrowdControlExecution &&
          exec.player === this.player &&
          exec.effect === this.effect
        ) {
          exec.ticksLeft = 0;
        }
      }
      return;
    }
    if (!this.player.isAlive()) return;

    switch (this.effect) {
      case "gold_rush":
      case "recession":
      case "adrenaline":
      case "famine": {
        const ticks = Math.ceil(
          ((this.durationSec ?? 30) * 1000) / mg.config().msPerTick(),
        );
        // A second one extends the first instead of stacking: the client's
        // guard forgets running effects when the streamer reloads.
        const running = this.running();
        if (running !== null) {
          running.ticksLeft = Math.max(running.ticksLeft, ticks);
        } else {
          this.ticksLeft = ticks;
        }
        break;
      }
      default:
        this.applyInstant(this.effect, this.random());
    }
  }

  tick(ticks: number): void {
    if (this.ticksLeft <= 0) return;
    this.ticksLeft--;
    if (!this.player.isAlive()) {
      this.ticksLeft = 0;
      return;
    }
    const config = this.mg.config();
    switch (this.effect) {
      case "gold_rush":
        this.player.addGold(config.goldAdditionRate(this.player));
        break;
      case "recession":
        this.player.removeGold(config.goldAdditionRate(this.player));
        break;
      case "adrenaline": {
        const room = config.maxTroops(this.player) - this.player.troops();
        const added = Math.min(config.troopIncreaseRate(this.player), room);
        if (added > 0) this.player.addTroops(added);
        break;
      }
      case "famine": {
        // Growth landed earlier this tick at the count before it, so undo it
        // at that count: undoing it at this one drains a small army.
        const after = config.troopIncreaseRate(this.player);
        if (after <= 0) break;
        this.player.removeTroops(after);
        this.player.addTroops(after - config.troopIncreaseRate(this.player));
        break;
      }
    }
  }

  isActive(): boolean {
    return this.ticksLeft > 0;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  private running(): CrowdControlExecution | null {
    for (const exec of this.mg.executions()) {
      if (
        exec !== this &&
        exec instanceof CrowdControlExecution &&
        exec.player === this.player &&
        exec.effect === this.effect &&
        exec.isActive()
      ) {
        return exec;
      }
    }
    return null;
  }

  private random(): PseudoRandom {
    return new PseudoRandom(this.seed);
  }

  private applyInstant(
    effect: CrowdControlInstantEffect,
    random: PseudoRandom,
  ): void {
    const p = this.player;
    const config = this.mg.config();
    switch (effect) {
      case "gift_gold": {
        const quarter = p.gold() / 4n;
        p.addGold(
          quarter > CROWD_CONTROL_GIFT_GOLD_MIN
            ? quarter
            : CROWD_CONTROL_GIFT_GOLD_MIN,
        );
        break;
      }
      case "tax_gold":
        p.removeGold(p.gold() / 4n);
        break;
      case "reinforcements": {
        const room = config.maxTroops(p) - p.troops();
        const added = Math.min(Math.floor(p.troops() / 4), room);
        if (added > 0) p.addTroops(added);
        break;
      }
      case "plague":
        p.removeTroops(Math.floor(p.troops() / 4));
        break;
      case "robin_hood":
        this.robinHood();
        break;
      case "boomtown":
        this.buildFree(UnitType.City, [...p.tiles()], 1, random);
        break;
      case "fortify":
        this.buildFree(
          UnitType.DefensePost,
          [...p.borderTiles()],
          CROWD_CONTROL_FORTIFY_POSTS,
          random,
        );
        break;
      case "renovation":
        this.renovate(random);
        break;
      case "earthquake":
        this.earthquake(random);
        break;
      case "land_grab":
        this.landGrab();
        break;
      case "border_dispute":
        this.borderDispute(random);
        break;
      case "backstab":
        p.removeAllAlliances();
        break;
      case "charm_offensive":
        this.swingRelations(CROWD_CONTROL_RELATION_SWING);
        break;
      case "diplomatic_incident":
        this.swingRelations(-CROWD_CONTROL_RELATION_SWING);
        break;
      case "berserk":
        this.berserk(random);
        break;
      case "cold_feet":
        for (const attack of p.outgoingAttacks()) {
          this.mg.addExecution(new RetreatExecution(p, attack.id()));
        }
        break;
      case "nuke_strike": {
        const outer = config.nukeMagnitudes(UnitType.AtomBomb).outer;
        if (p.numTilesOwned() < crowdControlNukeMinTiles(outer)) break;
        this.nukeStrike(random.randElement([...p.tiles()]));
        break;
      }
      case "airstrike":
        this.airstrike(random);
        break;
      case "pirate_warship":
        this.pirateWarship(random);
        break;
      case "rebel_nation":
        this.rebelNation(random);
        break;
      default:
        assertNever(effect);
    }
  }

  private robinHood(): void {
    let richest: Player | null = null;
    for (const other of this.mg.players()) {
      if (other === this.player || !other.isAlive()) continue;
      if (richest === null || other.gold() > richest.gold()) richest = other;
    }
    if (richest === null) return;
    this.player.addGold(richest.removeGold(richest.gold() / 4n));
  }

  // Builds up to count structures for free on random tiles of the candidates.
  // Whatever finds no room is paid out at its cost instead: the client can't
  // tell in advance, and the viewer shouldn't pay for nothing.
  private buildFree(
    type: UnitType,
    candidates: TileRef[],
    count: number,
    random: PseudoRandom,
  ): void {
    if (this.mg.config().isUnitDisabled(type) || candidates.length === 0) {
      return;
    }
    let built = 0;
    for (let i = 0; i < FREE_BUILD_ATTEMPTS && built < count; i++) {
      const tile = random.randElement(candidates);
      const spawn = this.player.canBuild(type, tile, null, true);
      if (spawn === false) continue;
      const unit = this.player.buildUnit(type, spawn, {}, true);
      this.mg.addExecution(structureExecution(unit));
      built++;
    }
    const cost = this.mg.unitInfo(type).cost(this.mg, this.player);
    this.player.addGold(cost * BigInt(count - built));
  }

  private structures(): Unit[] {
    return this.player
      .units(STRUCTURES)
      .filter((u) => !u.isUnderConstruction() && !u.isMarkedForDeletion());
  }

  private renovate(random: PseudoRandom): void {
    const upgradable = this.structures().filter(
      (u) => this.mg.unitInfo(u.type()).upgradable === true,
    );
    if (upgradable.length === 0) return;
    random.randElement(upgradable).increaseLevel();
  }

  private earthquake(random: PseudoRandom): void {
    const structures = this.structures();
    if (structures.length === 0) return;
    const hit = random.randElement(structures);
    if (hit.level() > 1) {
      hit.decreaseLevel();
    } else {
      hit.delete(true);
    }
  }

  private landShare(): number {
    return Math.min(
      CROWD_CONTROL_LAND_MAX,
      Math.max(
        CROWD_CONTROL_LAND_MIN,
        Math.floor(this.player.numTilesOwned() / 10),
      ),
    );
  }

  // Claims unowned land outward from the border, nearest first.
  private landGrab(): void {
    const mg = this.mg;
    const limit = this.landShare();
    // Impassable terrain counts as land but can never be owned.
    const claimable = (t: TileRef) =>
      mg.isLand(t) && !mg.isImpassable(t) && !mg.hasOwner(t);
    const seen = new Set<TileRef>();
    let frontier: TileRef[] = [];
    for (const border of this.player.borderTiles()) {
      mg.forEachNeighbor(border, (n) => {
        if (!seen.has(n) && claimable(n)) {
          seen.add(n);
          frontier.push(n);
        }
      });
    }
    let claimed = 0;
    while (frontier.length > 0 && claimed < limit) {
      const next: TileRef[] = [];
      for (const tile of frontier) {
        if (claimed >= limit) break;
        this.player.conquer(tile);
        claimed++;
        mg.forEachNeighbor(tile, (n) => {
          if (!seen.has(n) && claimable(n)) {
            seen.add(n);
            next.push(n);
          }
        });
      }
      frontier = next;
    }
  }

  // What touches the streamer's land border. nearby() also counts players
  // across a narrow river, whom an attack or a border can't reach.
  private landBorder(): { players: Player[]; openLand: boolean } {
    const mg = this.mg;
    const players = new Set<Player>();
    let openLand = false;
    for (const border of this.player.borderTiles()) {
      mg.forEachNeighbor(border, (n) => {
        if (!mg.isLand(n) || mg.isImpassable(n)) return;
        const owner = mg.owner(n);
        if (owner.isPlayer()) {
          if (owner !== this.player && owner.isAlive()) players.add(owner);
        } else if (!mg.hasFallout(n)) {
          openLand = true;
        }
      });
    }
    return { players: [...players], openLand };
  }

  // A neighbour takes the streamer's land along their shared border.
  private borderDispute(random: PseudoRandom): void {
    const mg = this.mg;
    const neighbours = this.landBorder().players.filter(
      (n) => !n.isOnSameTeam(this.player),
    );
    if (neighbours.length === 0) return;
    const rival = random.randElement(neighbours);
    // Never the streamer's last tile: losing the effect shouldn't kill them.
    const limit = Math.min(this.landShare(), this.player.numTilesOwned() - 1);
    const seen = new Set<TileRef>();
    let frontier: TileRef[] = [];
    for (const border of this.player.borderTiles()) {
      let touchesRival = false;
      mg.forEachNeighbor(border, (n) => {
        if (mg.owner(n) === rival) touchesRival = true;
      });
      if (touchesRival) {
        seen.add(border);
        frontier.push(border);
      }
    }
    let taken = 0;
    while (frontier.length > 0 && taken < limit) {
      const next: TileRef[] = [];
      for (const tile of frontier) {
        if (taken >= limit) break;
        rival.conquer(tile);
        taken++;
        mg.forEachNeighbor(tile, (n) => {
          if (!seen.has(n) && mg.owner(n) === this.player) {
            seen.add(n);
            next.push(n);
          }
        });
      }
      frontier = next;
    }
  }

  private swingRelations(delta: number): void {
    for (const other of this.mg.players()) {
      if (other === this.player || other.type() !== PlayerType.Nation) continue;
      other.updateRelation(this.player, delta);
    }
  }

  // Throws a fifth of the streamer's troops at a random neighbour.
  private berserk(random: PseudoRandom): void {
    const troops = Math.floor(this.player.troops() / 5);
    if (troops === 0) return;
    const border = this.landBorder();
    const targets: (string | null)[] = border.players
      .filter((n) => this.player.canAttackPlayer(n))
      .map((n) => n.id());
    if (border.openLand) targets.push(null);
    if (targets.length === 0) return;
    this.mg.addExecution(
      new AttackExecution(troops, this.player, random.randElement(targets)),
    );
  }

  private crowdControlPlayer(): Player {
    if (this.mg.hasPlayer(CROWD_CONTROL_PLAYER_ID)) {
      return this.mg.player(CROWD_CONTROL_PLAYER_ID);
    }
    return this.mg.addPlayer(
      new PlayerInfo(
        "Crowd Control",
        PlayerType.Bot,
        null,
        CROWD_CONTROL_PLAYER_ID,
      ),
    );
  }

  // An atom bomb from the top of the map, free-launched so it needs no silo
  // or gold.
  private nukeStrike(dst: TileRef): void {
    if (this.mg.config().isUnitDisabled(UnitType.AtomBomb)) return;
    // A free launch skips nukeSpawn, which is where immunity is enforced.
    if (this.mg.isSpawnImmunityActive()) return;
    this.mg.addExecution(
      new NukeExecution(
        UnitType.AtomBomb,
        this.crowdControlPlayer(),
        dst,
        this.mg.ref(this.mg.x(dst), 0),
        -1,
        0,
        true,
        true,
      ),
    );
  }

  // Aims at a neighbour's tile out of blast range of the streamer, or failing
  // that the furthest one tried.
  private airstrike(random: PseudoRandom): void {
    const mg = this.mg;
    const rivals = this.landBorder().players.filter(
      (n) => !this.player.isFriendly(n) && !this.player.isOnSameTeam(n),
    );
    if (rivals.length === 0) return;
    const tiles = [...random.randElement(rivals).tiles()];
    const ours = [...this.player.borderTiles()];
    const outer = mg.config().nukeMagnitudes(UnitType.AtomBomb).outer;
    let best = tiles[0];
    let bestDist = -1;
    for (let i = 0; i < AIRSTRIKE_AIM_ATTEMPTS; i++) {
      const tile = random.randElement(tiles);
      let dist = Infinity;
      for (const own of ours) {
        dist = Math.min(dist, mg.euclideanDistSquared(tile, own));
        if (dist <= bestDist) break;
      }
      if (dist > bestDist) {
        best = tile;
        bestDist = dist;
      }
      if (bestDist > outer * outer) break;
    }
    this.nukeStrike(best);
  }

  // A warship that hunts the streamer's ships, launched off their coast.
  private pirateWarship(random: PseudoRandom): void {
    const mg = this.mg;
    if (mg.config().isUnitDisabled(UnitType.Warship)) return;
    const sea = new Set<TileRef>();
    for (const border of this.player.borderTiles()) {
      mg.forEachNeighbor(border, (n) => {
        if (mg.isOcean(n)) sea.add(n);
      });
    }
    if (sea.size === 0) return;
    const tile = random.randElement([...sea]);
    const warship = this.crowdControlPlayer().buildUnit(
      UnitType.Warship,
      tile,
      { patrolTile: tile },
      true,
    );
    mg.addExecution(new WarshipExecution(warship));
  }

  // A share of the streamer's land, troops in proportion, breaks away as a
  // new nation that starts out hostile to them.
  private rebelNation(random: PseudoRandom): void {
    const mg = this.mg;
    const p = this.player;
    const owned = p.numTilesOwned();
    const limit = Math.min(this.landShare(), owned - 1);
    if (limit < CROWD_CONTROL_LAND_MIN) return;

    // A border tile can be a beachhead cut off from the rest, so try a few.
    const border = [...p.borderTiles()];
    let region: TileRef[] = [];
    for (let i = 0; i < REBEL_SEED_ATTEMPTS; i++) {
      const tried = this.connectedRegion(random.randElement(border), limit);
      if (tried.length > region.length) region = tried;
      if (region.length >= CROWD_CONTROL_LAND_MIN) break;
    }
    // Every seed can miss on land broken into pieces, so walk each piece once.
    // With no piece big enough, the rebels take several: the client only
    // checks the streamer's total, so the effect must never come up short.
    // Every piece has a border tile.
    if (region.length < CROWD_CONTROL_LAND_MIN) {
      const seen = new Set<TileRef>();
      const pieces: TileRef[] = [];
      region = [];
      for (const tile of border) {
        if (seen.has(tile)) continue;
        const piece = this.connectedRegion(tile, Infinity, seen);
        if (piece.length >= CROWD_CONTROL_LAND_MIN) {
          region = this.connectedRegion(tile, limit);
          break;
        }
        pieces.push(...piece.slice(0, limit - pieces.length));
      }
      if (region.length === 0) region = pieces;
    }
    if (region.length < CROWD_CONTROL_LAND_MIN) return;
    const seed = region[0];

    let id = random.nextID();
    while (mg.hasPlayer(id)) id = random.nextID();
    const info = new PlayerInfo("Rebels", PlayerType.Nation, null, id);
    const rebels = mg.addNation(info, this.rebelTeam(random));
    for (const tile of region) rebels.conquer(tile);
    rebels.setSpawnTile(seed);
    const troops = Math.floor((p.troops() * region.length) / owned);
    p.removeTroops(troops);
    rebels.setTroops(troops);
    rebels.updateRelation(p, -100);
    mg.addExecution(new PlayerExecution(rebels));
    const nation = mg.nations().find((n) => n.playerInfo === info)!;
    mg.addExecution(new NationExecution(this.gameID, nation));
  }

  // Up to limit of the streamer's tiles, spreading out from start.
  private connectedRegion(
    start: TileRef,
    limit: number,
    seen = new Set<TileRef>(),
  ): TileRef[] {
    const region: TileRef[] = [start];
    seen.add(start);
    for (let i = 0; i < region.length && region.length < limit; i++) {
      this.mg.forEachNeighbor(region[i], (n) => {
        if (
          region.length < limit &&
          !seen.has(n) &&
          this.mg.owner(n) === this.player
        ) {
          seen.add(n);
          region.push(n);
        }
      });
    }
    return region;
  }

  // In a team game, rebels join a side other than the streamer's.
  private rebelTeam(random: PseudoRandom): Team | null {
    const teams = this.mg
      .teams()
      .filter((t) => t !== this.player.team() && t !== ColoredTeams.Bot);
    return teams.length > 0 ? random.randElement(teams) : null;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return CrowdControlExecutionSnapshot.write({
      gameID: this.gameID,
      player: w.player(this.player),
      effect: this.effect,
      seed: this.seed,
      durationSec: this.durationSec ?? null,
      stop: this.stop,
      initialized: this.mg !== undefined,
      ticksLeft: this.ticksLeft,
    });
  }

  restoreSnapshot(s: CrowdControlState, r: SnapshotReader): void {
    if (s.initialized) this.mg = r.game;
    this.gameID = s.gameID;
    this.player = r.player(s.player);
    this.effect = s.effect;
    this.seed = s.seed;
    this.durationSec = s.durationSec ?? undefined;
    this.stop = s.stop;
    this.ticksLeft = s.ticksLeft;
  }
}

const CrowdControlStateSchema = z.object({
  gameID: z.string(),
  player: zPlayerRef(),
  effect: z.enum(CrowdControlGameEffects),
  seed: zInt(),
  durationSec: zInt().nullable(),
  stop: z.boolean(),
  initialized: z.boolean(),
  ticksLeft: zInt(),
});
type CrowdControlState = z.infer<typeof CrowdControlStateSchema>;

export const CrowdControlExecutionSnapshot = execSnapshotType({
  name: "CrowdControl",
  version: 1,
  schema: CrowdControlStateSchema,
  cls: () => CrowdControlExecution,
});
