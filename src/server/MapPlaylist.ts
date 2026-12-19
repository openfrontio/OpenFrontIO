import {
  maps as allMaps,
  listedMaps,
  Difficulty,
  Duos,
  GameMapSize,
  GameMapType,
  GameMode,
  GameType,
  HumansVsNations,
  PublicGameModifiers,
  Quads,
  RankedType,
  Trios,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfig, TeamCountConfig } from "@openfront/engine-api/Schemas";
import { SAM_CONSTRUCTION_TICKS } from "@openfront/engine-lib/configuration/Config";
import { KING_OF_THE_HILL_MAPS } from "@openfront/engine-lib/game/KingOfTheHill";
import { namedTeamSize } from "@openfront/engine-lib/game/TeamAssignment";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { mapPlayerCounts } from "@openfront/shared/MapPlayerCounts";
import { ScheduledPublicGameType } from "@openfront/shared/WireSchemas";
import { logger } from "./Logger";
import { getMapLandTiles } from "./MapLandTiles";
import { MapWeights } from "./MapWeights";

const log = logger.child({});

// Lobby size the Crowded modifier forces on small maps (compact / normal).
const CROWDED_COMPACT_PLAYER_COUNT = 60;
const CROWDED_PLAYER_COUNT = 125;

// Every Nth scheduled public game (FFA, team and special alike, counted in
// creation order) is trusted-only (GameConfig.trusted): only accounts the API
// reports as trusted may join. A fixed rotation rather than a roll so the
// lobbies on offer at any moment are never all locked. Must stay coprime with
// the 3-type ffa/team/special scheduling cycle (MasterLobbyService), or the
// trusted slot aliases onto a single game type.
const TRUSTED_PUBLIC_EVERY = 7;

// Trusted-only lobbies draw from a much smaller pool of eligible accounts, so
// cap them well below the open-lobby sizes to keep them filling and starting.
const TRUSTED_MAX_PLAYER_COUNT = 25;

const TEAM_WEIGHTS: { config: TeamCountConfig; weight: number }[] = [
  { config: 2, weight: 10 },
  { config: 3, weight: 10 },
  { config: 4, weight: 10 },
  { config: 5, weight: 10 },
  { config: 6, weight: 10 },
  { config: 7, weight: 10 },
  { config: Duos, weight: 5 },
  { config: Trios, weight: 7.5 },
  { config: Quads, weight: 7.5 },
  { config: HumansVsNations, weight: 20 },
];

// Maps with a preferred team count in team / special games, declared via
// "special_team_count" in each map's info.json.
// For these maps the preferred team count overrides the random TEAM_WEIGHTS
// roll with SPECIAL_TEAM_FORCE_CHANCE.
const SPECIAL_TEAM_FORCE_CHANCE = 0.75;
const SPECIAL_TEAM_MAPS: ReadonlyMap<GameMapType, TeamCountConfig> = new Map(
  allMaps
    .filter((m) => m.specialTeamCount !== undefined)
    .map((m) => [m.type, m.specialTeamCount!]),
);

type ModifierKey =
  | "isRandomSpawn"
  | "isCompact"
  | "isCrowded"
  | "isHardNations"
  | "startingGold1M"
  | "startingGold5M"
  | "startingGold25M"
  | "goldMultiplier"
  | "isAlliancesDisabled"
  | "isNukesDisabled"
  | "isSAMsDisabled"
  | "isPeaceTime"
  | "isWaterNukes"
  | "isDoomsdayClock"
  | "isKingOfTheHill";

const WATER_NUKES_WEIGHT = 4;
const KING_OF_THE_HILL_WEIGHT = 3;

// Each entry represents one "ticket" in the pool. More tickets = higher chance of selection.
// Weights are roughly informed by the community "favorite modifier" poll.
const SPECIAL_MODIFIER_POOL: ModifierKey[] = [
  ...Array<ModifierKey>(4).fill("isRandomSpawn"),
  ...Array<ModifierKey>(4).fill("isCompact"),
  ...Array<ModifierKey>(2).fill("isCrowded"),
  ...Array<ModifierKey>(1).fill("isHardNations"),
  ...Array<ModifierKey>(2).fill("startingGold1M"),
  ...Array<ModifierKey>(4).fill("startingGold5M"),
  ...Array<ModifierKey>(3).fill("startingGold25M"),
  ...Array<ModifierKey>(6).fill("goldMultiplier"),
  ...Array<ModifierKey>(1).fill("isAlliancesDisabled"),
  ...Array<ModifierKey>(1).fill("isNukesDisabled"),
  ...Array<ModifierKey>(1).fill("isSAMsDisabled"),
  ...Array<ModifierKey>(1).fill("isPeaceTime"),
  ...Array<ModifierKey>(WATER_NUKES_WEIGHT).fill("isWaterNukes"),
  ...Array<ModifierKey>(4).fill("isDoomsdayClock"),
  ...Array<ModifierKey>(KING_OF_THE_HILL_WEIGHT).fill("isKingOfTheHill"),
];

// Speeds the Doomsday Clock can roll at when it lands in the rotation. Picked
// per game (see getSpecialConfig) so the pacing varies instead of always being
// the same preset.
const DOOMSDAY_ROTATION_SPEEDS = [
  "slow",
  "normal",
  "fast",
  "veryfast",
] as const;

// Modifiers that cannot be active at the same time.
const MUTUALLY_EXCLUSIVE_MODIFIERS: [ModifierKey, ModifierKey][] = [
  ["startingGold5M", "startingGold25M"],
  ["startingGold5M", "startingGold1M"],
  ["startingGold25M", "startingGold1M"],
  ["isHardNations", "startingGold25M"],
  ["isNukesDisabled", "isSAMsDisabled"],
  ["isNukesDisabled", "isWaterNukes"],
];

// Special games roll ffa/team per-game (see getSpecialConfig), so their
// playlist is split in two rather than sharing one "special" queue. Both
// halves are weighted by the map's specialWeight.
type PlaylistKey = "ffa" | "team" | "specialFfa" | "specialTeam";

// The rotation weight of a map or queue the API serves no weight for, and of
// every map until the first fetch lands (or with no API, in dev).
export const DEFAULT_MAP_WEIGHT = 5;

const WEIGHT_KEYS = {
  ffa: "ffaWeight",
  team: "teamWeight",
  special: "specialWeight",
} as const satisfies Record<ScheduledPublicGameType, string>;

export class MapPlaylist {
  private playlists: Record<PlaylistKey, GameMapType[]> = {
    ffa: [],
    team: [],
    specialFfa: [],
    specialTeam: [],
  };

  // Scheduled public games handed out so far, across all types.
  private scheduled = 0;

  // Rotation weights from the API (see MapWeights.ts).
  private weights: MapWeights = {};

  // Queued playlists were built from the old weights, so drop them: a map
  // pulled to 0 must stop appearing now, not after a full rotation.
  public setWeights(weights: MapWeights) {
    if (JSON.stringify(weights) === JSON.stringify(this.weights)) {
      return;
    }
    this.weights = weights;
    for (const key of Object.keys(this.playlists) as PlaylistKey[]) {
      this.playlists[key] = [];
    }
  }

  public async gameConfig(type: ScheduledPublicGameType): Promise<GameConfig> {
    this.scheduled++;
    const trusted = this.scheduled % TRUSTED_PUBLIC_EVERY === 0;
    const config = await this.rollConfig(type, trusted);
    if (trusted) {
      config.trusted = true;
    }
    return config;
  }

  private async rollConfig(
    type: ScheduledPublicGameType,
    trusted: boolean,
  ): Promise<GameConfig> {
    if (type === "special") {
      return this.getSpecialConfig(trusted);
    }

    const mode = type === "ffa" ? GameMode.FFA : GameMode.Team;
    const map = this.getPlaylist(type).shift()!;

    let playerTeams =
      mode === GameMode.Team ? this.getTeamCount(map) : undefined;

    let isCompact: boolean | undefined =
      this.playlists[type].length % 3 === 0 || undefined;
    if (
      isCompact &&
      mode === GameMode.Team &&
      !(await this.supportsCompactMapForTeams(map, playerTeams!))
    ) {
      isCompact = undefined;
    }

    let unadjustedMaxPlayers = await this.lobbyMaxPlayers(map, mode, isCompact);
    if (trusted) {
      unadjustedMaxPlayers = Math.min(
        unadjustedMaxPlayers,
        TRUSTED_MAX_PLAYER_COUNT,
      );
    }
    playerTeams = this.adjustTeamCountForPlayerCapacity(
      playerTeams,
      unadjustedMaxPlayers,
    );

    return {
      donateGold: mode === GameMode.Team,
      donateTroops: mode === GameMode.Team,
      gameMap: map,
      maxPlayers: this.adjustForTeams(unadjustedMaxPlayers, playerTeams),
      gameType: GameType.Public,
      gameMapSize: isCompact ? GameMapSize.Compact : GameMapSize.Normal,
      publicGameModifiers: {
        isCompact,
      },
      difficulty:
        playerTeams === HumansVsNations ? Difficulty.Hard : Difficulty.Medium,
      infiniteGold: false,
      infiniteTroops: false,
      maxTimerValue: undefined,
      instantBuild: false,
      randomSpawn: false,
      nations:
        mode === GameMode.Team && playerTeams !== HumansVsNations
          ? "disabled"
          : "default",
      gameMode: mode,
      playerTeams,
      bots: isCompact ? 100 : 400,
      spawnImmunityDuration: this.getSpawnImmunityDuration(playerTeams),
      disabledUnits: [],
      disableClanTags: mode === GameMode.FFA ? true : undefined,
      // Overtime (the win threshold sinking after 25 minutes) is the default
      // for every public FFA game, so it carries no lobby modifier badge.
      overtime:
        mode === GameMode.FFA ? { enabled: true, startMinutes: 25 } : undefined,
    } satisfies GameConfig;
  }

  private async getSpecialConfig(
    trusted: boolean,
    kingOfTheHill = false,
    mode = Math.random() < 0.5 ? GameMode.FFA : GameMode.Team,
  ): Promise<GameConfig> {
    const throneMaps = KING_OF_THE_HILL_MAPS.filter(
      (map) => this.weights[map]?.specialWeight !== 0,
    );
    kingOfTheHill = kingOfTheHill && throneMaps.length > 0;
    const playlist = kingOfTheHill
      ? undefined
      : this.getPlaylist("special", mode);
    const map = playlist
      ? playlist[0]
      : throneMaps[Math.floor(Math.random() * throneMaps.length)];
    let playerTeams =
      mode === GameMode.Team
        ? this.getTeamCount(map, kingOfTheHill)
        : undefined;

    const excludedModifiers: ModifierKey[] = kingOfTheHill
      ? [
          "isKingOfTheHill",
          "isNukesDisabled",
          "isWaterNukes",
          "startingGold25M",
          "isDoomsdayClock",
        ]
      : [];
    if (throneMaps.length === 0) excludedModifiers.push("isKingOfTheHill");

    // Crowded overrides the map's player tiers. KOTH uses those tiers, and
    // trusted lobbies have their own stricter cap.
    if (trusted || kingOfTheHill) {
      excludedModifiers.push("isCrowded");
    }

    // Check if compact map would leave every team with at least 2 players
    const supportsCompact =
      mode !== GameMode.Team ||
      (await this.supportsCompactMapForTeams(map, playerTeams!));
    if (!supportsCompact) {
      excludedModifiers.push("isCompact");
    }

    // Duos, Trios, and Quads should not get random spawn (as it defeats the purpose)
    if (playerTeams !== undefined && namedTeamSize(playerTeams) !== undefined) {
      excludedModifiers.push("isRandomSpawn");
    }

    // No gold multi on FourIslands team games - Too high chance of 3h long stalemates
    if (map === GameMapType.FourIslands && mode === GameMode.Team) {
      excludedModifiers.push("goldMultiplier");
    }

    // Hard nations modifier only applies when nations are present (not HvN, which is always hard)
    if (mode === GameMode.Team) {
      excludedModifiers.push("isHardNations");
    }

    // On special team maps nukes-disabled makes cross-water attacks
    // nearly impossible (extreme warship spam).
    if (mode === GameMode.Team && SPECIAL_TEAM_MAPS.has(map)) {
      excludedModifiers.push("isNukesDisabled");
    }

    if (playerTeams === HumansVsNations) {
      excludedModifiers.push("startingGold25M"); // Nations are disabled if that modifier is active (Because of PVP immunity)
      excludedModifiers.push("isPeaceTime"); // Nations don't have PVP immunity
    }

    // Per-map disabled modifiers from info.json (e.g. island maps disable isRandomSpawn).
    const mapInfo = allMaps.find((m) => m.type === map);
    if (mapInfo?.disabledModifiers) {
      for (const mod of mapInfo.disabledModifiers) {
        excludedModifiers.push(mod as ModifierKey);
      }
    }

    // Per-map forced modifiers from info.json. Format: "modifier" (always on)
    // or "modifier:percentage" (e.g. "goldMultiplier:75" = 75% chance).
    // Forced modifiers are excluded from the random pool so they don't
    // get rolled twice, but they respect excludedModifiers.
    // Roll percentage chances now so we can count them toward the 3-modifier cap.
    const appliedForced = new Set<ModifierKey>();
    if (mapInfo?.forcedModifiers) {
      for (const entry of mapInfo.forcedModifiers) {
        const [mod, pctStr] = entry.split(":");
        const key = mod as ModifierKey;
        const chance = pctStr !== undefined ? parseInt(pctStr, 10) / 100 : 1;
        if (!excludedModifiers.includes(key) && Math.random() < chance) {
          appliedForced.add(key);
          excludedModifiers.push(key);
          // Also exclude mutually-exclusive counterpart(s) so the random pool
          // can't roll a conflicting modifier (e.g. isNukesDisabled vs isWaterNukes).
          for (const [a, b] of MUTUALLY_EXCLUSIVE_MODIFIERS) {
            if (key === a && !excludedModifiers.includes(b))
              excludedModifiers.push(b);
            if (key === b && !excludedModifiers.includes(a))
              excludedModifiers.push(a);
          }
        }
      }
      // Cap after all rolls: if more than 3 forced modifiers passed, trim to 3.
      if (appliedForced.size > 3) {
        const trimmed = [...appliedForced].slice(0, 3);
        appliedForced.clear();
        for (const key of trimmed) appliedForced.add(key);
      }
    }

    // Forced modifiers count toward the 3-modifier cap.
    const poolResult = this.getRandomSpecialGameModifiers(
      excludedModifiers,
      undefined,
      appliedForced.size,
    );
    if (poolResult.isKingOfTheHill) {
      // KOTH is the mode. Its bonuses use this same ordinary modifier pipeline,
      // excluding incompatible choices, without consuming a bonus slot.
      return this.getSpecialConfig(trusted, true);
    }
    let {
      isCrowded,
      startingGold,
      isCompact,
      isRandomSpawn,
      goldMultiplier,
      isAlliancesDisabled,
      isHardNations,
      isNukesDisabled,
      isSAMsDisabled,
      isPeaceTime,
      isWaterNukes,
      isDoomsdayClock,
    } = poolResult;

    // Apply per-map forced modifiers (already rolled and respecting excludedModifiers).
    if (appliedForced.has("isRandomSpawn")) isRandomSpawn = true;
    if (appliedForced.has("isCompact")) isCompact = true;
    if (appliedForced.has("isCrowded")) isCrowded = true;
    if (appliedForced.has("isHardNations")) isHardNations = true;
    if (appliedForced.has("startingGold1M")) startingGold = 1_000_000;
    if (appliedForced.has("startingGold5M")) startingGold = 5_000_000;
    if (appliedForced.has("startingGold25M")) startingGold = 25_000_000;
    if (appliedForced.has("goldMultiplier")) goldMultiplier = 2;
    if (appliedForced.has("isAlliancesDisabled")) isAlliancesDisabled = true;
    if (appliedForced.has("isNukesDisabled")) isNukesDisabled = true;
    if (appliedForced.has("isSAMsDisabled")) isSAMsDisabled = true;
    if (appliedForced.has("isPeaceTime")) isPeaceTime = true;
    if (appliedForced.has("isWaterNukes")) isWaterNukes = true;
    if (appliedForced.has("isDoomsdayClock")) isDoomsdayClock = true;

    // Crowded modifier: if the map's biggest player count (first number of mapPlayerCounts) is 60 or lower (small maps),
    // set player count to CROWDED_PLAYER_COUNT (or CROWDED_COMPACT_PLAYER_COUNT if compact map is also enabled)
    let crowdedMaxPlayers: number | undefined;
    if (isCrowded) {
      crowdedMaxPlayers = await this.getCrowdedMaxPlayers(map, !!isCompact);
      if (crowdedMaxPlayers === undefined) {
        // Map doesn't support crowded. Drop it and pick one replacement only
        // if it was the sole modifier, so the lobby always has at least one.
        isCrowded = undefined;
        if (
          !isRandomSpawn &&
          !isCompact &&
          !isHardNations &&
          startingGold === undefined &&
          goldMultiplier === undefined &&
          !isAlliancesDisabled &&
          !isNukesDisabled &&
          !isSAMsDisabled &&
          !isPeaceTime &&
          !isWaterNukes &&
          !isDoomsdayClock
        ) {
          excludedModifiers.push("isCrowded", "isKingOfTheHill");
          const fallback = this.getRandomSpecialGameModifiers(
            excludedModifiers,
            1,
          );
          ({
            isRandomSpawn,
            isCompact,
            startingGold,
            goldMultiplier,
            isAlliancesDisabled,
            isNukesDisabled,
            isSAMsDisabled,
            isPeaceTime,
            isWaterNukes,
            isDoomsdayClock,
          } = fallback);
          ({ isHardNations } = fallback);
        }
      }
    }

    let unadjustedMaxPlayers =
      crowdedMaxPlayers ??
      (await this.lobbyMaxPlayers(map, mode, isCompact, kingOfTheHill));
    if (trusted) {
      unadjustedMaxPlayers = Math.min(
        unadjustedMaxPlayers,
        TRUSTED_MAX_PLAYER_COUNT,
      );
    }
    playerTeams = this.adjustTeamCountForPlayerCapacity(
      playerTeams,
      unadjustedMaxPlayers,
    );
    const maxPlayers = Math.max(
      2,
      this.adjustForTeams(unadjustedMaxPlayers, playerTeams),
    );

    const nations: GameConfig["nations"] =
      (mode === GameMode.Team && playerTeams !== HumansVsNations) ||
      // Nations don't have PVP immunity, so 25M starting gold wouldn't work well with them
      (startingGold !== undefined && startingGold >= 25_000_000)
        ? "disabled"
        : "default";

    // Build disabledUnits from modifiers
    const disabledUnits: UnitType[] = [];
    if (isNukesDisabled) {
      disabledUnits.push(
        UnitType.MissileSilo,
        UnitType.AtomBomb,
        UnitType.HydrogenBomb,
        UnitType.MIRV,
        UnitType.SAMLauncher,
      );
    }
    if (isSAMsDisabled) {
      disabledUnits.push(UnitType.SAMLauncher);
    }

    // 4min peace = 240s = 2400 ticks
    const peaceTimeDuration = isPeaceTime ? 240 * 10 : undefined;

    // Only take a map from the ordinary queue when that lobby is ready.
    if (playlist) {
      // Overlapping rolls or weight changes can move the queue during a lookup.
      if (
        playlist !== this.playlists[this.playlistKey("special", mode)] ||
        playlist[0] !== map
      ) {
        return this.getSpecialConfig(trusted, false, mode);
      }
      playlist.shift();
    } else if (this.weights[map]?.specialWeight === 0) {
      // An override may have arrived during the map metadata lookup.
      return this.getSpecialConfig(trusted, true, mode);
    }

    return {
      donateGold: mode === GameMode.Team,
      donateTroops: mode === GameMode.Team,
      gameMap: map,
      maxPlayers,
      gameType: GameType.Public,
      gameMapSize: isCompact ? GameMapSize.Compact : GameMapSize.Normal,
      ...(kingOfTheHill ? { kingOfTheHill: true } : {}),
      publicGameModifiers: {
        isCompact,
        isRandomSpawn,
        isCrowded,
        isHardNations,
        startingGold,
        goldMultiplier,
        isAlliancesDisabled,
        isNukesDisabled,
        isSAMsDisabled,
        isPeaceTime,
        isWaterNukes,
        isDoomsdayClock,
      },
      // Rolled into the rotation: enable the anti-stall clock at a speed picked
      // per game so the pacing varies across the presets.
      doomsdayClock: isDoomsdayClock
        ? {
            enabled: true,
            speed:
              DOOMSDAY_ROTATION_SPEEDS[
                Math.floor(Math.random() * DOOMSDAY_ROTATION_SPEEDS.length)
              ],
          }
        : undefined,
      startingGold,
      goldMultiplier,
      disableAlliances: isAlliancesDisabled ? true : undefined,
      difficulty:
        isHardNations || playerTeams === HumansVsNations
          ? Difficulty.Hard
          : Difficulty.Medium,
      infiniteGold: false,
      infiniteTroops: false,
      maxTimerValue: undefined,
      instantBuild: false,
      randomSpawn: isRandomSpawn ? true : false,
      nations,
      gameMode: mode,
      playerTeams,
      bots: isCompact ? 100 : 400,
      spawnImmunityDuration:
        peaceTimeDuration ??
        this.getSpawnImmunityDuration(playerTeams, startingGold),
      disabledUnits,
      waterNukes: isWaterNukes ? true : undefined,
      disableClanTags: mode === GameMode.FFA ? true : undefined,
    } satisfies GameConfig;
  }

  // `ranked: false` is the casual queue's game: the same match, unrated.
  public get1v1Config({
    ranked = true,
  }: { ranked?: boolean } = {}): GameConfig {
    const maps = [
      GameMapType.Australia, // 40%
      GameMapType.Australia,
      GameMapType.Iceland, // 20%
      GameMapType.Asia, // 20%
      GameMapType.EuropeClassic, // 20%
    ];
    const isCompact = Math.random() < 0.2;
    return {
      donateGold: false,
      donateTroops: false,
      gameMap: maps[Math.floor(Math.random() * maps.length)],
      maxPlayers: 2,
      gameType: GameType.Public,
      gameMapSize: isCompact ? GameMapSize.Compact : GameMapSize.Normal,
      difficulty: Difficulty.Medium, // Doesn't matter, nations are disabled
      rankedType: ranked ? RankedType.OneVOne : undefined,
      // A casual match plays by the ranked rules without a rating.
      matchmade: ranked ? undefined : true,
      infiniteGold: false,
      infiniteTroops: false,
      maxTimerValue: isCompact ? 10 : 15,
      instantBuild: false,
      randomSpawn: false,
      nations: "disabled",
      gameMode: GameMode.FFA,
      bots: isCompact ? 100 : 400,
      spawnImmunityDuration: 30 * 10,
      disabledUnits: [],
    } satisfies GameConfig;
  }

  public get2v2Config({
    ranked = true,
  }: { ranked?: boolean } = {}): GameConfig {
    const maps = [
      GameMapType.Australia, // 40%
      GameMapType.Australia,
      GameMapType.Iceland, // 20%
      GameMapType.Asia, // 20%
      GameMapType.EuropeClassic, // 20%
    ];
    const isCompact = Math.random() < 0.5;
    return {
      donateGold: true,
      donateTroops: true,
      gameMap: maps[Math.floor(Math.random() * maps.length)],
      maxPlayers: 4,
      gameType: GameType.Public,
      gameMapSize: isCompact ? GameMapSize.Compact : GameMapSize.Normal,
      difficulty: Difficulty.Medium, // Doesn't matter, nations are disabled
      rankedType: ranked ? RankedType.TwoVTwo : undefined,
      matchmade: ranked ? undefined : true,
      infiniteGold: false,
      infiniteTroops: false,
      maxTimerValue: isCompact ? 10 : 15,
      instantBuild: false,
      randomSpawn: false,
      nations: "disabled",
      gameMode: GameMode.Team,
      playerTeams: 2,
      bots: isCompact ? 100 : 400,
      spawnImmunityDuration: 60 * 10,
      disabledUnits: [],
    } satisfies GameConfig;
  }

  // A clan wars match is teamCount clans of playerCount / teamCount players
  // each (2v2 up to four teams of 5). Small matches play the ranked 2v2 maps;
  // bigger ones the continent maps.
  public getClanWarsConfig(teamCount: number, playerCount: number): GameConfig {
    const small = playerCount <= 6;
    const maps = small
      ? [
          GameMapType.Australia,
          GameMapType.Iceland,
          GameMapType.Asia,
          GameMapType.EuropeClassic,
        ]
      : [
          GameMapType.Europe,
          GameMapType.Asia,
          GameMapType.Africa,
          GameMapType.NorthAmerica,
          GameMapType.SouthAmerica,
          GameMapType.Australia,
        ];
    return {
      donateGold: true,
      donateTroops: true,
      gameMap: maps[Math.floor(Math.random() * maps.length)],
      maxPlayers: playerCount,
      gameType: GameType.Public,
      gameMapSize: GameMapSize.Normal,
      difficulty: Difficulty.Medium, // Doesn't matter, nations are disabled
      rankedType: RankedType.ClanWars,
      infiniteGold: false,
      infiniteTroops: false,
      maxTimerValue: small ? 15 : 20,
      instantBuild: false,
      randomSpawn: false,
      nations: "disabled",
      gameMode: GameMode.Team,
      playerTeams: teamCount,
      bots: 400,
      spawnImmunityDuration: 60 * 10,
      disabledUnits: [],
    } satisfies GameConfig;
  }

  private getPlaylist(
    type: ScheduledPublicGameType,
    mode?: GameMode,
  ): GameMapType[] {
    const key = this.playlistKey(type, mode);
    const playlist = this.playlists[key];
    if (playlist.length === 0) {
      playlist.push(...this.generateNewPlaylist(type));
    }
    if (playlist.length === 0) {
      // The weights zeroed every map in this queue; fall back to the default.
      log.warn(`Map weights empty the ${key} playlist, ignoring them`);
      playlist.push(...this.generateNewPlaylist(type, {}));
    }
    return playlist;
  }

  private playlistKey(
    type: ScheduledPublicGameType,
    mode?: GameMode,
  ): PlaylistKey {
    if (type === "special") {
      return mode === GameMode.Team ? "specialTeam" : "specialFfa";
    }
    return type;
  }

  private generateNewPlaylist(
    type: ScheduledPublicGameType,
    weights: MapWeights = this.weights,
  ): GameMapType[] {
    const rand = new PseudoRandom(Date.now());
    const maps = this.buildMapsList(type, weights, rand);
    const playlist: GameMapType[] = [];

    const numAttempts = 10000;
    for (let attempt = 0; attempt < numAttempts; attempt++) {
      playlist.length = 0;
      // Re-shuffle every attempt so retries can explore different orderings.
      const source = rand.shuffleArray([...maps]);

      let success = true;
      while (source.length > 0) {
        if (!this.addNextMapNonConsecutive(playlist, source)) {
          success = false;
          break;
        }
      }

      if (success) {
        log.info(`Generated map playlist in ${attempt} attempts`);
        return playlist;
      }
    }

    log.warn(
      `Failed to generate non-consecutive playlist after ${numAttempts} attempts, falling back to shuffle`,
    );
    return rand.shuffleArray([...maps]);
  }

  private addNextMapNonConsecutive(
    playlist: GameMapType[],
    source: GameMapType[],
  ): boolean {
    const nonConsecutiveNum = 5;
    const lastMaps = playlist.slice(-nonConsecutiveNum);

    for (let i = 0; i < source.length; i++) {
      const map = source[i];
      if (!lastMaps.includes(map)) {
        source.splice(i, 1);
        playlist.push(map);
        return true;
      }
    }
    return false;
  }

  // Each map appears floor(weight) times, plus once more with probability
  // equal to the fraction, so a weight of 2.3 averages 2.3 copies over
  // playlists. If every weight is below 1 the rounding can leave the list
  // empty; the heaviest map then stands in, so the caller's all-zero fallback
  // never puts a 0-weight map back in.
  private buildMapsList(
    type: ScheduledPublicGameType,
    weights: MapWeights,
    rand: PseudoRandom,
  ): GameMapType[] {
    const maps: GameMapType[] = [];
    let heaviest: { map: GameMapType; weight: number } | undefined;
    for (const { type: map } of listedMaps) {
      const weight = weights[map]?.[WEIGHT_KEYS[type]] ?? DEFAULT_MAP_WEIGHT;
      if (weight > (heaviest?.weight ?? 0)) heaviest = { map, weight };
      const copies = Math.floor(weight) + (rand.next() < weight % 1 ? 1 : 0);
      for (let i = 0; i < copies; i++) {
        maps.push(map);
      }
    }
    if (maps.length === 0 && heaviest !== undefined) maps.push(heaviest.map);
    return maps;
  }

  private getTeamCount(
    map: GameMapType,
    kingOfTheHill = false,
  ): TeamCountConfig {
    // Ordinary lobbies can prefer a fixed team count on certain maps.
    const forcedTeamCount = kingOfTheHill
      ? undefined
      : SPECIAL_TEAM_MAPS.get(map);
    if (
      forcedTeamCount !== undefined &&
      Math.random() < SPECIAL_TEAM_FORCE_CHANCE
    ) {
      return forcedTeamCount;
    }

    const weights = kingOfTheHill
      ? TEAM_WEIGHTS.filter(({ config }) => config !== HumansVsNations)
      : TEAM_WEIGHTS;
    const totalWeight = weights.reduce((sum, w) => sum + w.weight, 0);
    const roll = Math.random() * totalWeight;

    let cumulativeWeight = 0;
    for (const { config, weight } of weights) {
      cumulativeWeight += weight;
      if (roll < cumulativeWeight) {
        return config;
      }
    }
    return weights[0].config;
  }

  private getRandomSpecialGameModifiers(
    excludedModifiers: ModifierKey[] = [],
    count?: number,
    countReduction: number = 0,
  ): PublicGameModifiers & { isKingOfTheHill?: boolean } {
    // Roll how many modifiers to pick: 30% → 1, 50% → 2, 20% → 3
    const modifierCounts = [1, 1, 1, 2, 2, 2, 2, 2, 3, 3];
    const rolled =
      modifierCounts[Math.floor(Math.random() * modifierCounts.length)];
    const k = Math.max(0, (count ?? rolled) - countReduction);

    // Give each eligible ticket an equal chance at every position.
    const pool = SPECIAL_MODIFIER_POOL.filter(
      (key) => !excludedModifiers.includes(key),
    );
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }

    const selected = new Set<ModifierKey>();
    for (const key of pool) {
      if (selected.size >= k) break;
      // Skip if a mutually exclusive modifier is already selected
      const blocked = MUTUALLY_EXCLUSIVE_MODIFIERS.some(
        ([a, b]) =>
          (key === a && selected.has(b)) || (key === b && selected.has(a)),
      );
      if (!blocked) selected.add(key);
    }

    return {
      isRandomSpawn: selected.has("isRandomSpawn") || undefined,
      isCompact: selected.has("isCompact") || undefined,
      isCrowded: selected.has("isCrowded") || undefined,
      isHardNations: selected.has("isHardNations") || undefined,
      startingGold: selected.has("startingGold25M")
        ? 25_000_000
        : selected.has("startingGold5M")
          ? 5_000_000
          : selected.has("startingGold1M")
            ? 1_000_000
            : undefined,
      goldMultiplier: selected.has("goldMultiplier") ? 2 : undefined,
      isAlliancesDisabled: selected.has("isAlliancesDisabled") || undefined,
      isNukesDisabled: selected.has("isNukesDisabled") || undefined,
      isSAMsDisabled: selected.has("isSAMsDisabled") || undefined,
      isPeaceTime: selected.has("isPeaceTime") || undefined,
      isWaterNukes: selected.has("isWaterNukes") || undefined,
      isDoomsdayClock: selected.has("isDoomsdayClock") || undefined,
      isKingOfTheHill: selected.has("isKingOfTheHill") || undefined,
    };
  }

  // Check whether a compact map still gives every team at least 2 players,
  // using the worst-case player tier (smallest) from lobbyMaxPlayers.
  private async supportsCompactMapForTeams(
    map: GameMapType,
    playerTeams: TeamCountConfig,
  ): Promise<boolean> {
    const landTiles = await getMapLandTiles(map);
    const [l, , s] = mapPlayerCounts(landTiles);
    // Worst case: smallest tier with team mode 1.5x multiplier, capped at l
    let p = Math.min(Math.ceil(s * 1.5), l);
    // Apply compact 75% player reduction
    p = Math.max(3, Math.floor(p * 0.25));
    // Apply team adjustment
    p = this.adjustForTeams(p, playerTeams);
    return this.supportsTeamPlayerCount(p, playerTeams);
  }

  private supportsTeamPlayerCount(
    adjustedPlayerCount: number,
    playerTeams: TeamCountConfig,
  ): boolean {
    return (
      this.playersPerTeam(adjustedPlayerCount, playerTeams) >= 2 &&
      this.numberOfTeams(adjustedPlayerCount, playerTeams) >= 2
    );
  }

  private playersPerTeam(
    adjustedPlayerCount: number,
    playerTeams: TeamCountConfig,
  ): number {
    const fixedSize = namedTeamSize(playerTeams);
    if (fixedSize !== undefined) {
      return Math.min(fixedSize, adjustedPlayerCount);
    }
    if (playerTeams === HumansVsNations) {
      return adjustedPlayerCount; // adjustedPlayerCount is the human count
    }
    if (typeof playerTeams === "number") {
      return Math.floor(adjustedPlayerCount / playerTeams);
    }
    throw new Error(`Unexpected TeamCountConfig: ${String(playerTeams)}`);
  }

  private numberOfTeams(
    adjustedPlayerCount: number,
    playerTeams: TeamCountConfig,
  ): number {
    const fixedSize = namedTeamSize(playerTeams);
    if (fixedSize !== undefined) {
      return Math.floor(adjustedPlayerCount / fixedSize);
    }
    if (playerTeams === HumansVsNations) {
      return 2; // always 2 teams
    }
    if (typeof playerTeams === "number") {
      return playerTeams; // numeric value IS the team count
    }
    throw new Error(`Unexpected TeamCountConfig: ${String(playerTeams)}`);
  }

  /**
   * Centralised spawn-immunity duration logic.
   * - HumansVsNations: always 5s (nations can't benefit from longer PVP immunity)
   * - 25M starting gold: 2:30min (extra time to compensate for high gold)
   * - 5M starting gold: SAM build time + 15s (enough to build a SAM)
   * - Default: 5s
   */
  private getSpawnImmunityDuration(
    playerTeams?: TeamCountConfig,
    startingGold?: number,
  ): number {
    if (playerTeams === HumansVsNations) return 5 * 10;
    if (startingGold !== undefined && startingGold >= 25_000_000)
      return 150 * 10;
    if (startingGold !== undefined && startingGold >= 5_000_000)
      return SAM_CONSTRUCTION_TICKS + 15 * 10;
    return 5 * 10;
  }

  private async getCrowdedMaxPlayers(
    map: GameMapType,
    isCompact: boolean,
  ): Promise<number | undefined> {
    const landTiles = await getMapLandTiles(map);
    const [firstPlayerCount] = mapPlayerCounts(landTiles);
    if (firstPlayerCount <= 60) {
      return isCompact ? CROWDED_COMPACT_PLAYER_COUNT : CROWDED_PLAYER_COUNT;
    }
    return undefined;
  }

  private async lobbyMaxPlayers(
    map: GameMapType,
    mode: GameMode,
    isCompactMap?: boolean,
    kingOfTheHill = false,
  ): Promise<number> {
    const landTiles = await getMapLandTiles(map);
    const [l, m, s] = mapPlayerCounts(landTiles);
    if (kingOfTheHill && !isCompactMap) return s;

    const r = Math.random();
    const base = r < 0.3 ? l : r < 0.6 ? m : s;
    let p = Math.min(mode === GameMode.Team ? Math.ceil(base * 1.5) : base, l);
    // Apply compact map 75% player reduction
    if (isCompactMap) {
      p = Math.max(3, Math.floor(p * 0.25));
    }
    return p;
  }

  // Numeric team modes specify a number of teams, so ensure every team can
  // receive at least two players before rounding the lobby capacity.
  private adjustTeamCountForPlayerCapacity(
    playerTeams: TeamCountConfig | undefined,
    unadjustedMaxPlayers: number,
  ): TeamCountConfig | undefined {
    if (
      typeof playerTeams !== "number" ||
      this.supportsTeamPlayerCount(
        this.adjustForTeams(unadjustedMaxPlayers, playerTeams),
        playerTeams,
      )
    ) {
      return playerTeams;
    }

    return Math.max(2, Math.floor(unadjustedMaxPlayers / 2));
  }

  private adjustForTeams(
    playerCount: number,
    numPlayerTeams: TeamCountConfig | undefined,
  ): number {
    if (numPlayerTeams === undefined) return playerCount;
    let p = playerCount;
    switch (numPlayerTeams) {
      case Duos:
        p -= p % 2;
        break;
      case Trios:
        p -= p % 3;
        break;
      case Quads:
        p -= p % 4;
        break;
      case HumansVsNations:
        // Half the slots are for humans, the other half will get filled with nations
        p = Math.floor(p / 2);
        break;
      default:
        p -= p % numPlayerTeams;
        break;
    }
    return p;
  }
}
