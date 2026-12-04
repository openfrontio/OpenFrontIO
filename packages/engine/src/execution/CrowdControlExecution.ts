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
export const CROWD_CONTROL_PLAYER_ID = "CrowdControl";
const FREE_BUILD_ATTEMPTS = 30;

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
      case "famine":
        this.ticksLeft = Math.ceil(
          ((this.durationSec ?? 30) * 1000) / mg.config().msPerTick(),
        );
        break;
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
      case "famine":
        this.player.removeTroops(config.troopIncreaseRate(this.player));
        break;
    }
  }

  isActive(): boolean {
    return this.ticksLeft > 0;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  private random(): PseudoRandom {
    return new PseudoRandom(this.mg.ticks() * 1_000 + this.player.smallID());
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
      case "nuke_strike":
        this.nukeStrike(p, random);
        break;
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

  // A neighbour takes the streamer's land along their shared border.
  private borderDispute(random: PseudoRandom): void {
    const mg = this.mg;
    const neighbours = this.player
      .nearby()
      .filter(
        (n): n is Player =>
          n.isPlayer() && n.isAlive() && !n.isOnSameTeam(this.player),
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
    const targets = this.player
      .nearby()
      .filter((n) => !n.isPlayer() || this.player.canAttackPlayer(n));
    if (targets.length === 0) return;
    const target = random.randElement(targets);
    this.mg.addExecution(
      new AttackExecution(
        troops,
        this.player,
        target.isPlayer() ? target.id() : null,
      ),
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

  // An atom bomb from the top of the map onto a random tile of the target,
  // free-launched so it needs no silo or gold.
  private nukeStrike(target: Player, random: PseudoRandom): void {
    if (this.mg.config().isUnitDisabled(UnitType.AtomBomb)) return;
    const tiles = [...target.tiles()];
    if (tiles.length === 0) return;
    const dst = random.randElement(tiles);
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

  private airstrike(random: PseudoRandom): void {
    const rivals = this.player
      .nearby()
      .filter(
        (n): n is Player =>
          n.isPlayer() &&
          n.isAlive() &&
          !this.player.isFriendly(n) &&
          !this.player.isOnSameTeam(n),
      );
    if (rivals.length === 0) return;
    this.nukeStrike(random.randElement(rivals), random);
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

    const seed = random.randElement([...p.borderTiles()]);
    const region: TileRef[] = [seed];
    const seen = new Set<TileRef>(region);
    for (let i = 0; i < region.length && region.length < limit; i++) {
      mg.forEachNeighbor(region[i], (n) => {
        if (region.length < limit && !seen.has(n) && mg.owner(n) === p) {
          seen.add(n);
          region.push(n);
        }
      });
    }

    let id = `CCRebels${mg.ticks()}`;
    while (mg.hasPlayer(id)) id += "x";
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
    this.durationSec = s.durationSec ?? undefined;
    this.stop = s.stop;
    this.ticksLeft = s.ticksLeft;
  }
}

const CrowdControlStateSchema = z.object({
  gameID: z.string(),
  player: zPlayerRef(),
  effect: z.enum(CrowdControlGameEffects),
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
