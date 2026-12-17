import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  Difficulty,
  GameMode,
  Gold,
  PlayerType,
  Relation,
  Structures,
  TerraNullius,
  Tick,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { euclDistFN } from "@openfront/engine-lib/game/GameMapImpl";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import {
  readVersioned,
  snapshotType,
  Versioned,
  zInt,
  zPlayerRef,
  zRef,
  zTile,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { assertNever } from "@openfront/engine-lib/Util";
import { z } from "zod";
import { Attack, Game, Player, Unit } from "../../game/Game";
import type {
  SnapshotReader,
  SnapshotWriter,
} from "../../snapshot/SnapshotContext";
import { NukeExecution } from "../NukeExecution";
import { UpgradeStructureExecution } from "../UpgradeStructureExecution";
import { closestTwoTiles } from "../Util";
import { NationAttackBehavior } from "./NationAttackBehavior";
import { EMOJI_NUKE, NationEmojiBehavior } from "./NationEmojiBehavior";
import {
  isMirvWorthSavingFor,
  victoryDenialTarget,
} from "./NationMIRVBehavior";
import {
  blastHitsFriendly,
  everyCircleTile,
  enemyLandBlastCoverage,
  IncomingNuke,
  incomingNukes,
  isNukeAlreadyLandingNear,
  isCoveredByEnemySam,
  isTrajectoryInterceptableBySam,
  NukeType,
  planSamSalvo,
  samReach,
  samsNear,
  sparesLandOf,
  siloToUpgradeForSalvo,
} from "./NationNukePlanning";
import {
  isSaveUpWithinReach,
  type NukeFund,
  randTerritoryTileArray,
  runawayLeaderToNuke,
} from "./NationUtils";

/**
 * Level-weighted structure density (sum of structure levels per tile owned)
 * above which the richest impossible nation will pre-emptively nuke a player.
 */
const HIGH_DENSITY_NUKE_THRESHOLD = 1 / 75;

/** Minimum sum of structure levels a player needs to qualify as a high-density nuke target. */
const MIN_LEVEL_SUM_FOR_HIGH_DENSITY_NUKE = 5;

/** Share of the non-fallout land above which every FFA nation nukes the crown. */
const CROWN_NEAR_WIN_SHARE = 0.5;

/** Minimum share of a blast that must hit enemy land (not water, fallout or unowned land). */
const MIN_BLAST_COVERAGE: Record<NukeType, number> = {
  [UnitType.AtomBomb]: 0.25,
  // Below this, an atom bomb on solid enemy land destroys more tiles per gold
  [UnitType.HydrogenBomb]: 0.4,
};

/** Tile score bonus for a blast that hits nothing but enemy land. */
const FULL_BLAST_COVERAGE_VALUE = 50_000;

/** A strike target has at least this share of our troops; weaker ones fall to plain attacks. */
const STRIKE_MIN_TROOP_RATIO = 0.5;

/** In FFA, no nukes on an enemy whose army is under this share of the army of the friend it fights. */
const MIN_THREAT_RATIO: Record<Difficulty, number> = {
  [Difficulty.Easy]: 0,
  [Difficulty.Medium]: 0.2,
  [Difficulty.Hard]: 0.35,
  [Difficulty.Impossible]: 0.5,
};

/** Hard & Impossible strike only if the follow-up attack can send this share of the target's troops. */
const STRIKE_MIN_STACK_RATIO = 0.5;

/** Tiles kept between a strike's blast and our land, so the front survives for the follow-up attack. */
const STRIKE_BORDER_MARGIN = 10;

/** Ticks a strike waits for its bomb to spawn before it's dropped. */
const STRIKE_SPAWN_TICKS = 10;

/** Hard & Impossible: ticks after a launch until that nuke's perceived price is back down to its real price */
const NUKE_PRICE_MEMORY_TICKS = 3000;

/** Teams: atom bombs' worth of nukes flying at a player's land from which we'd rather nuke another enemy. */
const TEAM_NUKE_SATURATION = 3;

/** Teams: players we look for a nuke spot on before giving up for this round. */
const MAX_TEAM_NUKE_TARGETS = 3;

interface Strike {
  target: Player;
  tile: TileRef;
  tick: Tick;
  nuke: Unit | null;
}

export class NationNukeBehavior {
  private recentlySentNukes: [
    Tick,
    TileRef,
    UnitType.AtomBomb | UnitType.HydrogenBomb,
  ][] = [];
  private atomBombsLaunched = 0;
  private atomBombPerceivedCost = this.cost(UnitType.AtomBomb);
  private atomBombLastLaunch: Tick | null = null;
  private hydrogenBombsLaunched = 0;
  private hydrogenBombPerceivedCost = this.cost(UnitType.HydrogenBomb);
  private hydrogenBombLastLaunch: Tick | null = null;
  // Hard & Impossible: nukes in flight that we follow up with an attack when they land
  private strikes: Strike[] = [];

  constructor(
    private random: PseudoRandom,
    private game: Game,
    private player: Player,
    private attackBehavior: NationAttackBehavior,
    private emojiBehavior: NationEmojiBehavior,
    private nukeFund: NukeFund | null = null,
  ) {}

  snapshot(w: SnapshotWriter): Versioned {
    return w.versioned(NationNukeBehaviorSnapshot, {
      recentlySentNukes: this.recentlySentNukes.map(
        ([tick, tile, type]) =>
          [tick, tile, type] as [number, number, NukeType],
      ),
      atomBombsLaunched: this.atomBombsLaunched,
      atomBombPerceivedCost: this.atomBombPerceivedCost,
      atomBombLastLaunch: this.atomBombLastLaunch,
      hydrogenBombsLaunched: this.hydrogenBombsLaunched,
      hydrogenBombPerceivedCost: this.hydrogenBombPerceivedCost,
      hydrogenBombLastLaunch: this.hydrogenBombLastLaunch,
      strikes: this.strikes.map((s) => ({
        target: w.player(s.target),
        tile: s.tile,
        tick: s.tick,
        nuke: w.unitOrNull(s.nuke),
      })),
    });
  }

  /** Fills a prototype-only shell; only assigns (see README). */
  restoreSnapshot(
    raw: unknown,
    r: SnapshotReader,
    random: PseudoRandom,
    player: Player,
    attackBehavior: NationAttackBehavior,
    emojiBehavior: NationEmojiBehavior,
    nukeFund: NukeFund | null,
  ): void {
    const s = readVersioned(NationNukeBehaviorSnapshot, raw);
    this.random = random;
    this.game = r.game;
    this.player = player;
    this.attackBehavior = attackBehavior;
    this.emojiBehavior = emojiBehavior;
    this.nukeFund = nukeFund;
    this.recentlySentNukes = s.recentlySentNukes.map(([tick, tile, type]) => [
      tick,
      tile,
      type,
    ]);
    this.atomBombsLaunched = s.atomBombsLaunched;
    this.atomBombPerceivedCost = s.atomBombPerceivedCost;
    this.atomBombLastLaunch = s.atomBombLastLaunch;
    this.hydrogenBombsLaunched = s.hydrogenBombsLaunched;
    this.hydrogenBombPerceivedCost = s.hydrogenBombPerceivedCost;
    this.hydrogenBombLastLaunch = s.hydrogenBombLastLaunch;
    this.strikes = s.strikes.map((strike) => ({
      target: r.player(strike.target),
      tile: strike.tile,
      tick: strike.tick,
      nuke: r.unitOrNull(strike.nuke),
    }));
  }

  maybeSendNuke() {
    const silos = this.player.units(UnitType.MissileSilo);
    const config = this.game.config();
    if (
      silos.length === 0 ||
      // No bomb can launch yet
      this.game.isSpawnImmunityActive() ||
      config.isUnitDisabled(UnitType.MissileSilo) ||
      (config.isUnitDisabled(UnitType.AtomBomb) &&
        config.isUnitDisabled(UnitType.HydrogenBomb))
    ) {
      return;
    }

    const saving = this.isSavingForMirv();
    // Only looked up once needed: most rounds end before that
    let found: IncomingNuke[] | null = null;
    const incoming = () => (found ??= incomingNukes(this.game));
    const targets = this.nukeTargetsToTry(incoming);
    // The runaway leader, and while saving up for a MIRV a player close to winning, come next,
    // for when our first pick is held back or offers no spot
    const leader = runawayLeaderToNuke(this.game, this.player);
    const denial = saving ? victoryDenialTarget(this.game, this.player) : null;
    const exempt = [leader, denial].filter((p): p is Player => p !== null);
    for (const p of exempt) {
      if (!targets.includes(p)) targets.push(p);
    }
    if (targets.length === 0) {
      return;
    }

    // Only the runaway leader gets the gold set aside for it
    const gold = this.player.gold();
    const othersGold = gold - (this.nukeFund?.nukeFund() ?? 0n);
    const budget = (target: Player) => (target === leader ? gold : othersGold);
    const nukeTypes = this.nukeTypesToTry(othersGold);
    const leaderNukeTypes = leader === null ? [] : this.nukeTypesToTry(gold);
    if (nukeTypes.length === 0 && leaderNukeTypes.length === 0) {
      return;
    }

    this.removeOldNukeEvents();
    let salvoTarget: Player | null = null;
    for (const [i, target] of targets.entries()) {
      // Saving up for a MIRV holds nukes back, but not from those two
      const held = saving && !exempt.includes(target);
      if (!this.mayNuke(target, held)) {
        // Without either to fall back on, a first pick we may not nuke ends the round
        if (i === 0 && exempt.length === 0) return;
        continue;
      }
      const types = target === leader ? leaderNukeTypes : nukeTypes;
      if (types.length === 0) continue;
      if (!held) salvoTarget ??= target;
      const launched = this.tryNuke(target, types, silos, incoming());
      if (launched !== null) {
        if (target === leader) {
          this.nukeFund?.spendNukeFund(this.cost(launched));
        }
        return;
      }
    }
    if (
      this.game.config().gameConfig().difficulty === Difficulty.Impossible &&
      salvoTarget !== null
    ) {
      this.maybeDestroyEnemySam(
        salvoTarget,
        incoming(),
        budget(salvoTarget),
        salvoTarget === leader,
      );
    }
  }

  private mayNuke(target: Player, held: boolean): boolean {
    return (
      target.type() !== PlayerType.Bot && // Don't nuke tribes (as opposed to nations and humans)
      !this.player.isOnSameTeam(target) &&
      this.attackBehavior.shouldAttack(target) &&
      // While saving up for a MIRV, Hard & Impossible only nuke back at players hitting them
      (!held || this.isHittingUs(target))
    );
  }

  /** Launches our best nuke at the best spot on target and returns its type; null if no spot is worth any of nukeTypes. */
  private tryNuke(
    target: Player,
    nukeTypes: NukeType[],
    silos: Unit[],
    incoming: IncomingNuke[],
  ): NukeType | null {
    const strike = this.isStrike(target);
    const structures = target.units(Structures.types);
    const difficulty = this.game.config().gameConfig().difficulty;
    // Use more random tiles on Impossible difficulty to improve chances of finding a perfect SAM outranging spot
    const numRandomTiles = difficulty === Difficulty.Impossible ? 30 : 10;
    const randomTiles = randTerritoryTileArray(
      this.random,
      this.game,
      target,
      numRandomTiles,
    );
    const candidates = new Set(
      randomTiles.concat(structures.map((u) => u.tile())),
    );

    for (const nukeType of nukeTypes) {
      const tile = this.findBestNukeTile(
        nukeType,
        target,
        candidates,
        silos,
        structures,
        strike,
        incoming,
      );
      if (tile === null) continue;
      this.sendNuke(tile, nukeType, target);
      if (strike && this.followsUpStrikes()) {
        this.strikes.push({
          target,
          tile,
          tick: this.game.ticks(),
          nuke: null,
        });
      }
      return nukeType;
    }
    return null;
  }

  /** Hydrogen bomb first; on Hard & Impossible, an atom bomb if no spot is worth a hydrogen bomb. */
  private nukeTypesToTry(budget: Gold): NukeType[] {
    const config = this.game.config();
    const difficulty = config.gameConfig().difficulty;
    const types: NukeType[] = [];
    if (
      !config.isUnitDisabled(UnitType.HydrogenBomb) &&
      budget >= this.getPerceivedNukeCost(UnitType.HydrogenBomb)
    ) {
      types.push(UnitType.HydrogenBomb);
    }
    if (
      (types.length === 0 ||
        difficulty === Difficulty.Hard ||
        difficulty === Difficulty.Impossible) &&
      !config.isUnitDisabled(UnitType.AtomBomb) &&
      budget >= this.getPerceivedNukeCost(UnitType.AtomBomb)
    ) {
      types.push(UnitType.AtomBomb);
    }
    return types;
  }

  private findBestNukeTile(
    nukeType: NukeType,
    nukeTarget: Player,
    candidates: Set<TileRef>,
    silos: Unit[],
    structures: Unit[],
    strike: boolean,
    incoming: IncomingNuke[],
  ): TileRef | null {
    const difficulty = this.game.config().gameConfig().difficulty;
    const range = this.game.config().nukeMagnitudes(nukeType).outer;
    const scored: { tile: TileRef; score: number }[] = [];
    // On Hard & Impossible, avoid trajectories that can be intercepted by enemy SAMs
    const avoidsSams =
      difficulty === Difficulty.Hard || difficulty === Difficulty.Impossible;
    // Only the owner decides, and neighboring rim tiles mostly share it
    let validOwner: number | null = null;
    const isValid = (t: TileRef) => {
      const owner = this.game.ownerID(t);
      if (owner === validOwner) return true;
      if (!this.isValidNukeTile(t, nukeTarget)) return false;
      validOwner = owner;
      return true;
    };

    for (const tile of candidates) {
      // Most spots fail here, long before the costlier checks below
      if (
        avoidsSams &&
        isCoveredByEnemySam(this.game, this.player, tile, nukeType)
      ) {
        continue;
      }
      // Cheap pre-filter on the blast's rim, blastHitsFriendly checks the whole blast of the winner
      if (
        !everyCircleTile(this.game, tile, range, isValid) ||
        // Add radius / 2 in case there is a piece of unwanted territory inside the outer radius that we miss.
        !everyCircleTile(this.game, tile, Math.floor(range / 2), isValid)
      ) {
        continue;
      }
      const spawnTile = this.player.canBuild(nukeType, tile);
      if (spawnTile === false) continue;

      // Above Easy, skip spots that are already being nuked or where the blast would be mostly wasted
      let coverage = 0;
      if (difficulty !== Difficulty.Easy) {
        if (isNukeAlreadyLandingNear(this.game, incoming, tile, nukeType)) {
          continue;
        }
        coverage = enemyLandBlastCoverage(
          this.game,
          this.player,
          tile,
          nukeType,
        );
        if (coverage < MIN_BLAST_COVERAGE[nukeType]) continue;
      }

      if (
        avoidsSams &&
        isTrajectoryInterceptableBySam(
          this.game,
          this.player,
          spawnTile,
          tile,
          nukeType,
        )
      ) {
        continue;
      }

      const value = this.nukeTileScore(tile, silos, structures, nukeType);
      // Impossible only nukes spots with structure value, unless it's after the troops
      if (
        difficulty === Difficulty.Impossible && !strike ? value <= 0 : value < 0
      ) {
        continue;
      }
      scored.push({
        tile,
        score: value + coverage * FULL_BLAST_COVERAGE_VALUE,
      });
    }
    // Stable sort: on ties the earlier candidate wins
    scored.sort((a, b) => b.score - a.score);
    const margin = strike ? STRIKE_BORDER_MARGIN : 0;
    const best = scored.find(
      ({ tile }) =>
        !blastHitsFriendly(this.game, this.player, tile, nukeType, margin),
    );
    return best?.tile ?? null;
  }

  /** Whether a nuke on target is a strike: one that softens it up for our attack. */
  private isStrike(target: Player): boolean {
    const { difficulty } = this.game.config().gameConfig();
    switch (difficulty) {
      case Difficulty.Easy:
        return false;
      case Difficulty.Medium:
        return this.ourTroopsAttacking(target) > 0;
      case Difficulty.Hard:
      case Difficulty.Impossible:
        return this.canStrike(target);
      default:
        assertNever(difficulty);
    }
  }

  /** In FFA our top pick; in Teams a few picks, players already bombarded heavily last. */
  private nukeTargetsToTry(incoming: () => IncomingNuke[]): Player[] {
    if (this.game.config().gameConfig().gameMode !== GameMode.Team) {
      const target = this.findBestNukeTarget();
      return target === null ? [] : [target];
    }
    const loads = incomingNukeLoads(this.game, incoming());
    const fresh: Player[] = [];
    const bombarded: Player[] = [];
    for (const target of this.nukeTargets()) {
      if (
        target.type() === PlayerType.Bot ||
        this.player.isOnSameTeam(target) ||
        fresh.includes(target) ||
        bombarded.includes(target)
      ) {
        continue;
      }
      if ((loads.get(target) ?? 0) >= TEAM_NUKE_SATURATION) {
        bombarded.push(target);
      } else if (fresh.push(target) === MAX_TEAM_NUKE_TARGETS) {
        break;
      }
    }
    return fresh.concat(bombarded).slice(0, MAX_TEAM_NUKE_TARGETS);
  }

  findBestNukeTarget(): Player | null {
    const first = this.nukeTargets().next();
    return first.done ? null : first.value;
  }

  /** Who we'd nuke, most urgent first; a player may come up more than once. */
  private *nukeTargets(): Generator<Player> {
    const { difficulty, gameMode } = this.game.config().gameConfig();
    // On Hard & Impossible with only 2 players left, target the only other one
    if (
      (difficulty === Difficulty.Hard ||
        difficulty === Difficulty.Impossible) &&
      this.game.players().length === 2
    ) {
      const other = this.game.players().find((p) => p !== this.player);
      if (other) {
        yield other;
        return;
      }
    }

    // Retaliate against incoming attacks (Most important!)
    const incomingAttackPlayer = this.attackBehavior.findIncomingAttackPlayer();
    if (
      incomingAttackPlayer &&
      !this.isHarmlessTo(incomingAttackPlayer, this.player)
    ) {
      yield incomingAttackPlayer;
    }

    yield* this.incomingNukeSenders();

    // In Teams, back up teammates in their fights before starting our own
    yield* this.teamFightTargets();

    // On impossible difficulty, prioritize nuking the crown if they have more than 50% of the map
    if (difficulty === Difficulty.Impossible && gameMode === GameMode.FFA) {
      const numTilesWithoutFallout =
        this.game.numLandTiles() - this.game.numTilesWithFallout();
      if (numTilesWithoutFallout > 0) {
        const sortedByTiles = this.game
          .players()
          .slice()
          .sort((a, b) => b.numTilesOwned() - a.numTilesOwned());
        const crown = sortedByTiles[0];

        if (crown && crown !== this.player && !this.player.isFriendly(crown)) {
          const crownShare = crown.numTilesOwned() / numTilesWithoutFallout;
          if (crownShare > CROWN_NEAR_WIN_SHARE) {
            yield crown;
          }
        }
      }
    }

    // Soften up a neighbor about as strong as us before attacking it
    const strikeTarget = this.findStrikeTarget();
    if (strikeTarget !== null) {
      yield strikeTarget;
    }

    // On Impossible, the richest nation hunts very high structure density targets
    // Restricting to the richest nation prevents every impossible nation
    // from piling onto the same compact player.
    if (
      difficulty === Difficulty.Impossible &&
      this.isRichestNation() &&
      this.random.chance(2)
    ) {
      const denseTarget = this.findHighDensityTarget();
      if (denseTarget !== null) {
        yield denseTarget;
      }
    }

    // Assist allies, check their targets (this is basically the same as in assistAllies, but without sending emojis)
    for (const ally of this.player.allies()) {
      if (ally.targets().length === 0) continue;
      if (this.player.relation(ally) < Relation.Friendly) continue;

      for (const target of ally.targets()) {
        if (target === this.player) continue;
        if (this.player.isFriendly(target)) continue;
        if (this.isHarmlessTo(target, ally)) continue;
        // Found a valid ally target to nuke
        yield target;
      }
    }

    // Find the most hated player
    // Ignore much weaker players (we don't need nukes to deal with them)
    const myMaxTroops = this.game.config().maxTroops(this.player);
    for (const relation of this.player.allRelationsSorted()) {
      if (relation.relation !== Relation.Hostile) continue;
      const other = relation.player;
      if (this.player.isFriendly(other)) continue;

      const otherMaxTroops = this.game.config().maxTroops(other);
      if (myMaxTroops >= otherMaxTroops * 2) continue;
      if (this.isHarmlessTo(other, this.player)) continue;

      yield other;
    }

    // In FFAs, nuke the crown if they're far enough ahead
    const crownTarget = this.findFFACrownTarget();
    if (crownTarget) {
      yield crownTarget;
    }

    // In Teams, nuke the strongest team
    yield* this.strongestTeamTargets();
  }

  /** A player not much weaker than us: Medium one it's attacking, Hard & Impossible the strongest neighbor they can follow up on. */
  private findStrikeTarget(): Player | null {
    const myTroops = this.player.troops();
    const isCandidate = (other: Player | TerraNullius): other is Player =>
      other.isPlayer() &&
      other.type() !== PlayerType.Bot &&
      !this.player.isFriendly(other) &&
      other.troops() >= myTroops * STRIKE_MIN_TROOP_RATIO;

    const { difficulty } = this.game.config().gameConfig();
    switch (difficulty) {
      case Difficulty.Easy:
        return null;
      case Difficulty.Medium:
        for (const attack of this.player.outgoingAttacks()) {
          const target = attack.target();
          if (isCandidate(target)) return target;
        }
        return null;
      case Difficulty.Hard:
      case Difficulty.Impossible: {
        let best: Player | null = null;
        for (const other of this.player.nearby()) {
          if (!isCandidate(other)) continue;
          if (best !== null && other.troops() <= best.troops()) continue;
          if (this.canStrike(other)) best = other;
        }
        return best;
      }
      default:
        assertNever(difficulty);
    }
  }

  /** Whether target isn't much weaker than us and the attack right after our nuke could send enough troops into it by land. */
  private canStrike(target: Player): boolean {
    return (
      target.type() !== PlayerType.Bot &&
      !this.player.isFriendly(target) &&
      target.troops() >= this.player.troops() * STRIKE_MIN_TROOP_RATIO &&
      this.attackBehavior.strikeTroops(target) >=
        target.troops() * STRIKE_MIN_STACK_RATIO &&
      this.player.sharesBorderWith(target)
    );
  }

  private followsUpStrikes(): boolean {
    const { difficulty } = this.game.config().gameConfig();
    return (
      difficulty === Difficulty.Hard || difficulty === Difficulty.Impossible
    );
  }

  /** Called every tick: attacks a strike's target the moment its bomb, or its MIRV's last warhead, lands. */
  followUpStrikes(): void {
    if (this.followsUpStrikes() && this.player.unitCount(UnitType.MIRV) > 0) {
      this.trackMirvStrikes();
    }
    if (this.strikes.length === 0) return;
    const pending: Strike[] = [];
    for (const strike of this.strikes) {
      strike.nuke ??= this.findStrikeNuke(strike.tile);
      if (strike.nuke === null) {
        if (this.game.ticks() - strike.tick <= STRIKE_SPAWN_TICKS) {
          pending.push(strike);
        }
        continue;
      }
      if (strike.nuke.isActive()) {
        pending.push(strike);
        continue;
      }
      if (strike.nuke.type() === UnitType.MIRV) {
        // A MIRV deletes itself when it splits into warheads
        if (this.player.unitCount(UnitType.MIRVWarhead) > 0) {
          pending.push(strike);
          continue;
        }
      } else if (!strike.nuke.reachedTarget()) {
        // Intercepted bombs leave the target's troops alone
        continue;
      }
      if (strike.target.isAlive()) {
        this.attackBehavior.strike(strike.target);
      }
    }
    this.strikes = pending;
  }

  /** Our MIRVs at bordering players are strikes too: a MIRV leaves next to no troops to defend with. */
  private trackMirvStrikes(): void {
    for (const mirv of this.player.units(UnitType.MIRV)) {
      if (this.strikes.some((s) => s.nuke === mirv)) continue;
      const target = mirv.targetPlayer();
      const tile = mirv.targetTile();
      if (target === undefined || !target.isPlayer() || tile === undefined) {
        continue;
      }
      if (this.player.isFriendly(target)) continue;
      if (!this.player.sharesBorderWith(target)) continue;
      this.strikes.push({ target, tile, tick: this.game.ticks(), nuke: mirv });
    }
  }

  private findStrikeNuke(tile: TileRef): Unit | null {
    for (const nuke of this.player.units(
      UnitType.AtomBomb,
      UnitType.HydrogenBomb,
    )) {
      if (
        nuke.targetTile() === tile &&
        !this.strikes.some((s) => s.nuke === nuke)
      ) {
        return nuke;
      }
    }
    return null;
  }

  private ourTroopsAttacking(target: Player): number {
    let troops = 0;
    for (const attack of this.player.outgoingAttacks()) {
      if (attack.target() === target) troops += attack.troops();
    }
    return troops;
  }

  private *incomingNukeSenders(): Generator<Player> {
    const nukes = this.game.units(UnitType.AtomBomb, UnitType.HydrogenBomb);
    for (const nuke of nukes) {
      const sender = nuke.owner();
      if (this.player.isFriendly(sender)) continue;
      if (this.isHarmlessTo(sender, this.player)) continue;
      const targetTile = nuke.targetTile();
      if (
        targetTile !== undefined &&
        this.game.owner(targetTile) === this.player
      ) {
        yield sender;
      }
    }
  }

  private isRichestNation(): boolean {
    const myGold = this.player.gold();
    for (const other of this.game.players()) {
      if (other === this.player) continue;
      if (other.type() !== PlayerType.Nation) continue;
      if (other.gold() > myGold) return false;
    }
    return true;
  }

  private findHighDensityTarget(): Player | null {
    let bestTarget: Player | null = null;
    let bestDensity = HIGH_DENSITY_NUKE_THRESHOLD;
    for (const other of this.game.players()) {
      if (other === this.player) continue;
      if (other.type() === PlayerType.Bot) continue;
      if (this.player.isFriendly(other)) continue;
      const tilesOwned = other.numTilesOwned();
      if (tilesOwned === 0) continue;
      const levelSum = structureLevels(other);
      // Skip players with too few structures regardless of density
      if (levelSum < MIN_LEVEL_SUM_FOR_HIGH_DENSITY_NUKE) continue;
      const density = levelSum / tilesOwned;
      if (density > bestDensity) {
        bestDensity = density;
        bestTarget = other;
      }
    }
    return bestTarget;
  }

  private findFFACrownTarget(): Player | null {
    if (this.game.config().gameConfig().gameMode !== GameMode.FFA) {
      return null;
    }

    if (this.game.players().length <= 1) {
      return null;
    }

    const sortedByTiles = this.game
      .players()
      .slice()
      .sort((a, b) => b.numTilesOwned() - a.numTilesOwned());
    const firstPlace = sortedByTiles[0];

    // Don't target ourselves or allies
    if (firstPlace === this.player || this.player.isFriendly(firstPlace)) {
      return null;
    }

    const numTilesWithoutFallout =
      this.game.numLandTiles() - this.game.numTilesWithFallout();
    if (numTilesWithoutFallout <= 0) {
      return null;
    }

    const firstPlaceShare = firstPlace.numTilesOwned() / numTilesWithoutFallout;
    if (firstPlaceShare > CROWN_NEAR_WIN_SHARE) {
      return firstPlace;
    }

    // Below that, only a runaway leader that is far enough ahead of us
    return runawayLeaderToNuke(this.game, this.player) === firstPlace
      ? firstPlace
      : null;
  }

  /** Medium and up: enemies attacking our team, biggest attack first, then the ones our teammates attack. */
  private teamFightTargets(): Player[] {
    const { difficulty, gameMode } = this.game.config().gameConfig();
    if (gameMode !== GameMode.Team || difficulty === Difficulty.Easy) {
      return [];
    }
    const teammates = this.game
      .players()
      .filter((p) => p !== this.player && this.player.isOnSameTeam(p));
    const isEnemy = (p: Player | TerraNullius): p is Player =>
      p.isPlayer() && p.type() !== PlayerType.Bot && !this.player.isFriendly(p);
    const biggestFirst = (attacks: Attack[]) =>
      attacks
        .filter((a) => a.troops() > 0)
        .sort((a, b) => b.troops() - a.troops());

    // Us too: findIncomingAttackPlayer only gives our biggest attacker
    const attackers = biggestFirst(
      [this.player, ...teammates].flatMap((p) => p.incomingAttacks()),
    ).map((a) => a.attacker());
    const targets = biggestFirst(
      teammates.flatMap((p) => p.outgoingAttacks()),
    ).map((a) => a.target());
    return [...attackers, ...targets].filter(isEnemy);
  }

  /** FFA: whether enemy's army is too small to be worth a nuke in its fight with friend. */
  private isHarmlessTo(enemy: Player, friend: Player): boolean {
    const { difficulty, gameMode } = this.game.config().gameConfig();
    return (
      gameMode !== GameMode.Team &&
      army(enemy) < army(friend) * MIN_THREAT_RATIO[difficulty]
    );
  }

  /** In Teams, players of the strongest other team: our pick, then the rest, the most built-up first. */
  private *strongestTeamTargets(): Generator<Player> {
    if (this.game.config().gameConfig().gameMode !== GameMode.Team) {
      return;
    }

    if (this.game.players().length <= 1) {
      return;
    }

    const teamTiles = new Map<string, number>();
    const teamPlayers = new Map<string, Player[]>();

    for (const p of this.game.players()) {
      const team = p.team();
      // Tribes form a team of their own, often the biggest early on
      if (team === null || p.type() === PlayerType.Bot) continue;

      teamTiles.set(team, (teamTiles.get(team) ?? 0) + p.numTilesOwned());
      let players = teamPlayers.get(team);
      if (!players) {
        players = [];
        teamPlayers.set(team, players);
      }
      players.push(p);
    }

    const sortedTeams = Array.from(teamTiles.entries()).sort(
      (a, b) => b[1] - a[1],
    );

    if (sortedTeams.length === 0) {
      return;
    }

    let strongestTeam = sortedTeams[0][0];
    if (strongestTeam === this.player.team()) {
      if (sortedTeams.length > 1) {
        strongestTeam = sortedTeams[1][0];
      } else {
        return;
      }
    }

    const targetTeamPlayers = teamPlayers.get(strongestTeam)!;

    // Filter out friendly players
    const validTargets = targetTeamPlayers.filter(
      (p) => !this.player.isFriendly(p),
    );

    if (validTargets.length === 0) {
      return;
    }

    const byLevels = validTargets
      .map((p) => ({ p, levels: structureLevels(p) }))
      .sort((a, b) => b.levels - a.levels);
    // Hard & Impossible: one of the three players with the most structure levels
    const mostStructures = byLevels
      .filter(({ levels }) => levels > 0)
      .slice(0, 3);
    const { difficulty } = this.game.config().gameConfig();
    if (
      (difficulty === Difficulty.Hard ||
        difficulty === Difficulty.Impossible) &&
      mostStructures.length > 0
    ) {
      yield this.random.randElement(mostStructures).p;
    } else if (this.random.chance(2)) {
      // Strongest player
      yield validTargets.reduce((prev, current) =>
        this.game.config().maxTroops(prev) >
        this.game.config().maxTroops(current)
          ? prev
          : current,
      );
    } else {
      // Random player
      yield this.random.randElement(validTargets);
    }
    for (const { p } of byLevels) yield p;
  }

  // Each launch makes the next nuke of its type feel pricier, to save up for a MIRV and pace launches
  private getPerceivedNukeCost(type: NukeType): Gold {
    if (this.paysRealNukePrice()) {
      return this.cost(type);
    }
    // Easy & Medium keep the price up for good, so only while a MIRV is worth saving for
    if (
      !this.forgetsNukePrices() &&
      !isMirvWorthSavingFor(this.game, this.player)
    ) {
      return this.cost(type);
    }
    return this.inflatedNukeCost(type);
  }

  private paysRealNukePrice(): boolean {
    // If only 2 players left, use actual cost (no point saving for MIRV)
    if (this.game.players().length === 2) {
      return true;
    }

    // If MIRVs are disabled, return the actual cost
    if (this.game.config().isUnitDisabled(UnitType.MIRV)) {
      return true;
    }

    // Save up a limited amount in team games, synced with NationStructureBehavior
    // Saving up for a MIRV is not relevant
    if (
      this.game.config().gameConfig().gameMode === GameMode.Team &&
      this.player.gold() > this.cost(UnitType.HydrogenBomb)
    ) {
      return true;
    }

    // Return the actual cost if we already have enough gold to buy both a MIRV and a hydro
    if (this.player.gold() > this.mirvSaveUpTarget()) {
      return true;
    }

    // On Hard & Impossible, ignore perceived cost when under heavy attack
    // The nation is probably going to get destroyed soon, so go all-in on nukes
    const difficulty = this.game.config().gameConfig().difficulty;
    return (
      (difficulty === Difficulty.Hard ||
        difficulty === Difficulty.Impossible) &&
      this.isUnderHeavyAttack()
    );
  }

  /** Hard & Impossible in FFA: the perceived price falls back to the real one within minutes of the last launch. */
  private forgetsNukePrices(): boolean {
    const { difficulty, gameMode } = this.game.config().gameConfig();
    return (
      (difficulty === Difficulty.Hard ||
        difficulty === Difficulty.Impossible) &&
      gameMode !== GameMode.Team
    );
  }

  private inflatedNukeCost(type: NukeType): Gold {
    const real = this.cost(type);
    const [perceived, lastLaunch] =
      type === UnitType.AtomBomb
        ? [this.atomBombPerceivedCost, this.atomBombLastLaunch]
        : [this.hydrogenBombPerceivedCost, this.hydrogenBombLastLaunch];
    if (perceived <= real) return real;
    if (!this.forgetsNukePrices()) return perceived;
    const left =
      lastLaunch === null
        ? 0
        : NUKE_PRICE_MEMORY_TICKS - (this.game.ticks() - lastLaunch);
    if (left <= 0) return real;
    return (
      real +
      ((perceived - real) * BigInt(left)) / BigInt(NUKE_PRICE_MEMORY_TICKS)
    );
  }

  /** Hard & Impossible in FFA: whether they're holding gold back for a MIRV their income will soon reach. */
  private isSavingForMirv(): boolean {
    return (
      this.forgetsNukePrices() &&
      !this.paysRealNukePrice() &&
      isSaveUpWithinReach(this.game, this.player, this.mirvSaveUpTarget()) &&
      isMirvWorthSavingFor(this.game, this.player)
    );
  }

  private mirvSaveUpTarget(): Gold {
    return this.cost(UnitType.MIRV) + this.cost(UnitType.HydrogenBomb);
  }

  /** Whether the player is attacking us or has a bomb flying at our land. */
  private isHittingUs(other: Player): boolean {
    if (this.player.incomingAttacks().some((a) => a.attacker() === other)) {
      return true;
    }
    return other
      .units([
        UnitType.AtomBomb,
        UnitType.HydrogenBomb,
        UnitType.MIRV,
        UnitType.MIRVWarhead,
      ])
      .some((nuke) => {
        const tile = nuke.targetTile();
        return tile !== undefined && this.game.owner(tile) === this.player;
      });
  }

  private isUnderHeavyAttack(): boolean {
    // Get the total incoming attack troops
    const incomingAttacks = this.player.incomingAttacks();
    let totalIncomingTroops = 0;
    for (const attack of incomingAttacks) {
      totalIncomingTroops += attack.troops();
    }

    const myTroops = this.player.troops();

    return totalIncomingTroops >= myTroops;
  }

  private removeOldNukeEvents() {
    const maxAge = 600; // 600 ticks = 1 minute
    const tick = this.game.ticks();
    while (
      this.recentlySentNukes.length > 0 &&
      this.recentlySentNukes[0][0] + maxAge < tick
    ) {
      this.recentlySentNukes.shift();
    }
  }

  private isValidNukeTile(t: TileRef, nukeTarget: Player | null): boolean {
    const difficulty = this.game.config().gameConfig().difficulty;

    const owner = this.game.owner(t);
    if (owner === nukeTarget) return true;
    switch (difficulty) {
      // Only the target's land (=> nuke away from the border) to reduce nuke usage
      case Difficulty.Easy:
        return false;
      // Also TerraNullius (hit small players) and tribes
      case Difficulty.Medium:
        return !owner.isPlayer() || owner.type() === PlayerType.Bot;
      // Also other players' land, teammates' included, but not ours or allies'
      case Difficulty.Hard:
      case Difficulty.Impossible:
        return !owner.isPlayer() || !sparesLandOf(this.player, owner);
      default:
        assertNever(difficulty);
    }
  }

  private nukeTileScore(
    tile: TileRef,
    silos: Unit[],
    targets: Unit[],
    nukeType: UnitType.AtomBomb | UnitType.HydrogenBomb,
  ): number {
    const magnitude = this.game.config().nukeMagnitudes(nukeType);
    const dist = euclDistFN(tile, magnitude.outer, false);
    let tileValue = targets
      .filter((unit) => dist(this.game, unit.tile()))
      .map((unit): number => {
        const level = unit.level();
        switch (unit.type()) {
          case UnitType.City:
            return 25_000 * level;
          case UnitType.DefensePost:
            return 5_000 * level;
          case UnitType.MissileSilo:
            return 50_000 * level;
          case UnitType.Port:
            return 15_000 * level;
          case UnitType.Factory:
            return 15_000 * level;
          default:
            return 0;
        }
      })
      .reduce((prev, cur) => prev + cur, 0);

    const difficulty = this.game.config().gameConfig().difficulty;
    // On Easy, ignore SAMs entirely.
    // On Medium, apply a simple local SAM penalty.
    // On Hard & Impossible we rely on trajectory-based interception checks instead. See maybeSendNuke().
    if (difficulty === Difficulty.Medium) {
      const dist50 = euclDistFN(tile, 50, false);
      const hasSam = targets.some(
        (unit) =>
          unit.type() === UnitType.SAMLauncher &&
          dist50(this.game, unit.tile()),
      );
      if (hasSam) return -1;
    }

    // On Impossible difficulty and a hydrogen bomb, add value for SAMs that can be outranged
    if (
      difficulty === Difficulty.Impossible &&
      nukeType === UnitType.HydrogenBomb
    ) {
      const hydroMagnitude = this.game
        .config()
        .nukeMagnitudes(UnitType.HydrogenBomb);
      const nearbySams = samsNear(this.game, tile, hydroMagnitude.outer);

      for (const sam of nearbySams) {
        const samLevel = sam.unit.level();
        if (samLevel >= 5) continue; // Can't outrange level 5+ SAMs

        const samRange = samReach(this.game, sam.unit, nukeType);
        const distToSam = Math.sqrt(sam.distSquared);

        // Check if we can outrange this SAM, even once its owner upgrades it
        if (distToSam > samRange) {
          // Add significant value for destroying a SAM that we can outrange
          tileValue += 100_000 * samLevel;
        }
      }
    }

    // Prefer tiles that are closer to a silo (but preserve structure value)
    const siloTiles = silos.map((u) => u.tile());
    const result = closestTwoTiles(this.game, siloTiles, [tile]);
    if (result === null) throw new Error("Missing result");
    const { x: closestSilo } = result;
    const distanceSquared = this.game.euclideanDistSquared(tile, closestSilo);
    const distanceToClosestSilo = Math.sqrt(distanceSquared);
    const distancePenalty = distanceToClosestSilo * 30;
    const baseTileValue = tileValue;
    tileValue = Math.max(baseTileValue * 0.2, tileValue - distancePenalty); // Keep at least 20% of structure value

    // Don't target near recent targets
    tileValue -= this.recentlySentNukes
      .filter(([_tick, recentTile, recentNukeType]) => {
        const recentInnerRadius = this.game
          .config()
          .nukeMagnitudes(recentNukeType).inner;
        const distSquared = this.game.euclideanDistSquared(tile, recentTile);
        return distSquared <= recentInnerRadius * recentInnerRadius;
      })
      .map((_) => 1_000_000)
      .reduce((prev, cur) => prev + cur, 0);

    return tileValue;
  }

  private sendNuke(
    tile: TileRef,
    nukeType: UnitType.AtomBomb | UnitType.HydrogenBomb,
    targetPlayer: Player,
    waitTicks = 0,
  ) {
    const tick = this.game.ticks();
    this.recentlySentNukes.push([tick, tile, nukeType]);
    const perceived = this.inflatedNukeCost(nukeType);
    if (nukeType === UnitType.AtomBomb) {
      this.atomBombsLaunched++;
      // Increase perceived cost by 50% each time to simulate saving up for a MIRV (higher than hydro to make atom bombs less attractive for the lategame)
      this.atomBombPerceivedCost = (perceived * 150n) / 100n;
      this.atomBombLastLaunch = tick;
    } else if (nukeType === UnitType.HydrogenBomb) {
      this.hydrogenBombsLaunched++;
      // Increase perceived cost by 25% each time to simulate saving up for a MIRV
      this.hydrogenBombPerceivedCost = (perceived * 125n) / 100n;
      this.hydrogenBombLastLaunch = tick;
    }
    this.game.addExecution(
      new NukeExecution(nukeType, this.player, tile, null, -1, waitTicks),
    );
    this.emojiBehavior.maybeSendEmoji(targetPlayer, EMOJI_NUKE);
  }

  // On Impossible, when no spot is worth a nuke, overwhelm one of the target's SAMs with atom bombs
  private maybeDestroyEnemySam(
    nukeTarget: Player,
    incoming: IncomingNuke[],
    budget: Gold,
    fromFund: boolean,
  ): void {
    if (this.game.config().isUnitDisabled(UnitType.AtomBomb)) {
      return;
    }

    // Don't launch another salvo if we already have atom bombs in flight
    const ourAtomBombs = this.player.units(UnitType.AtomBomb);
    if (ourAtomBombs.length > 0) {
      return;
    }

    const { salvo, failed } = planSamSalvo(
      this.game,
      this.player,
      nukeTarget,
      incoming,
      budget,
    );
    if (salvo !== null) {
      for (const waitTicks of salvo.waitTicks) {
        this.sendNuke(
          salvo.targetTile,
          UnitType.AtomBomb,
          nukeTarget,
          waitTicks,
        );
      }
      if (fromFund) {
        this.nukeFund?.spendNukeFund(
          this.cost(UnitType.AtomBomb) * BigInt(salvo.waitTicks.length),
        );
      }
      return;
    }

    // Couldn't destroy any SAM — upgrade silos only if capacity was the bottleneck.
    // If we only lack gold, don't waste it upgrading silos — just wait and save.
    const silo =
      failed === null
        ? null
        : siloToUpgradeForSalvo(this.game, this.player, failed);
    const upgradeCost = this.cost(UnitType.MissileSilo);
    if (silo !== null && budget >= upgradeCost) {
      this.game.addExecution(
        new UpgradeStructureExecution(this.player, silo.id()),
      );
      if (fromFund) this.nukeFund?.spendNukeFund(upgradeCost);
    }
  }

  private cost(type: UnitType): Gold {
    return this.game.unitInfo(type).cost(this.game, this.player);
  }
}

/** Atom bombs' worth of incoming nukes on each player's land from players who aren't its friends. */
function incomingNukeLoads(
  game: Game,
  incoming: IncomingNuke[],
): Map<Player, number> {
  const loads = new Map<Player, number>();
  for (const nuke of incoming) {
    const owner = game.owner(nuke.tile);
    if (!owner.isPlayer() || owner.isFriendly(nuke.owner, true)) continue;
    loads.set(owner, (loads.get(owner) ?? 0) + nukeLoad(nuke.type));
  }
  return loads;
}

/** How many atom bombs a nuke counts as; a MIRV alone saturates its target. */
function nukeLoad(type: UnitType): number {
  switch (type) {
    case UnitType.HydrogenBomb:
      return 2;
    case UnitType.MIRV:
      return TEAM_NUKE_SATURATION;
    default:
      return 1;
  }
}

/** Troops at home plus those in the player's attacks, which a nuke on its land kills too. */
function army(player: Player): number {
  let troops = player.troops();
  for (const attack of player.outgoingAttacks()) troops += attack.troops();
  return troops;
}

function structureLevels(player: Player): number {
  let levels = 0;
  for (const s of player.units(Structures.types)) levels += s.level();
  return levels;
}

export const NationNukeBehaviorSnapshot = snapshotType({
  name: "NationNukeBehavior",
  version: 2,
  schema: z.object({
    recentlySentNukes: z.array(
      z.tuple([
        zInt(),
        zTile(),
        z.union([
          z.literal(UnitType.AtomBomb),
          z.literal(UnitType.HydrogenBomb),
        ]),
      ]),
    ),
    atomBombsLaunched: zInt(),
    atomBombPerceivedCost: z.bigint(),
    atomBombLastLaunch: zInt().nullable(),
    hydrogenBombsLaunched: zInt(),
    hydrogenBombPerceivedCost: z.bigint(),
    hydrogenBombLastLaunch: zInt().nullable(),
    strikes: z.array(
      z.object({
        target: zPlayerRef(),
        tile: zTile(),
        tick: zInt(),
        nuke: zRef().nullable(),
      }),
    ),
  }),
  migrations: {
    // v1 nations never followed up their nukes with attacks and never forgot nuke prices; the schema drops their isHydroNation
    1: (d) => ({
      ...d,
      atomBombLastLaunch: null,
      hydrogenBombLastLaunch: null,
      strikes: [],
    }),
  },
});
