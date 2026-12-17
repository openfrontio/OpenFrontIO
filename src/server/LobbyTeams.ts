import {
  Duos,
  GameMode,
  HumansVsNations,
  PlayerInfo,
  PlayerType,
  Quads,
  Team,
  Trios,
} from "@openfront/engine-api/game/GameTypes";
import { maps } from "@openfront/engine-api/game/Maps.gen";
import { ClientID, GameConfig } from "@openfront/engine-api/Schemas";
import { nationCountForGame } from "@openfront/engine-lib/game/NationCount";
import {
  assignTeams,
  getMaxTeamSize,
  resolveTeamBounds,
  resolveTeamsList,
} from "@openfront/engine-lib/game/TeamAssignment";

/** Minimal client fields required for lobby team assignment and preview. */
export interface LobbyTeamClient {
  readonly clientID: ClientID;
  readonly username: string;
  readonly clanTag?: string | null;
  readonly teamIndex?: number | null;
}

/**
 * Resolves the nation count for `gameConfig` using the map's manifest default.
 * A custom map isn't in the stock map list: `customMapNations` is its count.
 */
export function nationCountForConfig(
  gameConfig: GameConfig,
  numHumans: number,
  customMapNations = 0,
): number {
  const mapInfo = maps.find((m) => m.type === gameConfig.gameMap);
  return nationCountForGame(
    gameConfig,
    mapInfo?.defaultNationCount ?? customMapNations,
    numHumans,
  );
}

/** Converts a lobby client into a human `PlayerInfo` for team assignment. */
export function toTeamPlayerInfo(
  client: LobbyTeamClient,
  opts: { disableClanTags: boolean; friends?: ClientID[] },
): PlayerInfo {
  return new PlayerInfo(
    client.username,
    PlayerType.Human,
    client.clientID,
    client.clientID,
    false,
    opts.disableClanTags ? null : (client.clanTag ?? null),
    opts.friends ?? [],
    client.teamIndex ?? null,
  );
}

/** Maps assigned team names to zero-based team indices for each client. */
export function indexAssignedTeams(
  assigned: Map<PlayerInfo, Team | "kicked">,
  teams: readonly Team[],
  opts?: { omitKickedClans?: boolean },
): Map<ClientID, number> {
  const omitKickedClans = opts?.omitKickedClans ?? false;
  const teamToIndex = new Map<Team, number>();
  teams.forEach((team, idx) => teamToIndex.set(team, idx));

  const kickedClans = new Set<string>();
  if (omitKickedClans) {
    for (const [info, team] of assigned.entries()) {
      if (team === "kicked" && info.clanTag) kickedClans.add(info.clanTag);
    }
  }

  const indices = new Map<ClientID, number>();
  for (const [info, team] of assigned.entries()) {
    if (team === "kicked" || info.clientID === null) continue;
    if (info.clanTag && kickedClans.has(info.clanTag)) continue;
    const idx = teamToIndex.get(team);
    if (idx !== undefined) {
      indices.set(info.clientID, idx);
    }
  }
  return indices;
}

/**
 * Computes zero-based team indices for `clients` (in roster order) according to
 * `gameConfig`, returning `undefined` when team assignment does not apply or
 * `playerTeams` is invalid.
 */
export function resolveTeamIndices<T extends LobbyTeamClient>(
  clients: readonly T[],
  gameConfig: GameConfig,
  friendsFor: (client: T) => ClientID[] | undefined,
  opts?: { omitKickedClans?: boolean; customMapNations?: number },
): Map<ClientID, number> | undefined {
  const playerTeams = gameConfig.playerTeams;
  if (
    gameConfig.gameMode !== GameMode.Team ||
    playerTeams === undefined ||
    playerTeams === HumansVsNations ||
    clients.length === 0
  ) {
    return undefined;
  }

  const totalPlayers =
    clients.length +
    nationCountForConfig(gameConfig, clients.length, opts?.customMapNations);
  if (resolveTeamBounds(playerTeams, totalPlayers) === null) {
    return undefined;
  }

  const teams = resolveTeamsList(playerTeams, totalPlayers);
  const disableClanTags = Boolean(gameConfig.disableClanTags);
  const playerInfos = clients.map((c) =>
    toTeamPlayerInfo(c, { disableClanTags, friends: friendsFor(c) ?? [] }),
  );
  const isDuosTriosQuads =
    playerTeams === Duos || playerTeams === Trios || playerTeams === Quads;
  const assignment = assignTeams(
    playerInfos,
    teams,
    isDuosTriosQuads,
    getMaxTeamSize(totalPlayers, teams.length),
  );
  return indexAssignedTeams(assignment, teams, opts);
}
