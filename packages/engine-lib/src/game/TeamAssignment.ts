import {
  ColoredTeams,
  Duos,
  HumansVsNations,
  PlayerInfo,
  PlayerType,
  Quads,
  Team,
  Trios,
} from "@openfront/engine-api/game/GameTypes";
import { ClientID, TeamCountConfig } from "@openfront/engine-api/Schemas";
import { PseudoRandom } from "../PseudoRandom";
import { simpleHash } from "../Util";

export function namedTeamSize(config: TeamCountConfig): number | undefined {
  if (config === Duos) return 2;
  if (config === Trios) return 3;
  if (config === Quads) return 4;
  return undefined;
}

export function isValidTeamPin(
  idx: number | null | undefined,
  numTeams: number,
): idx is number {
  return (
    typeof idx === "number" &&
    Number.isInteger(idx) &&
    idx >= 0 &&
    idx < numTeams
  );
}

export function resolveTeamBounds(
  config: TeamCountConfig,
  totalPlayers: number,
): { numTeams: number; maxTeamSize: number } | null {
  if (config === HumansVsNations) {
    return null;
  }
  const namedSize = namedTeamSize(config);
  if (namedSize !== undefined) {
    const numTeams = Math.max(2, Math.ceil(totalPlayers / namedSize));
    return {
      numTeams,
      maxTeamSize: getMaxTeamSize(totalPlayers, numTeams),
    };
  }
  if (typeof config === "number" && Number.isInteger(config) && config >= 2) {
    return {
      numTeams: config,
      maxTeamSize: getMaxTeamSize(totalPlayers, config),
    };
  }
  return null;
}

export interface PinClanEntry<T> {
  item: T;
  teamIndex: number | null | undefined;
  clanTag: string | null;
}

export interface PinClanPackResult<T> {
  assigned: Map<T, number | "kicked">;
  teamSizes: number[];
  kicked: T[];
}

export function packPinsAndClans<T>(
  entries: readonly PinClanEntry<T>[],
  numTeams: number,
  maxTeamSize: number,
): PinClanPackResult<T> {
  if (numTeams <= 0) {
    return { assigned: new Map(), teamSizes: [], kicked: [] };
  }

  const assigned = new Map<T, number | "kicked">();
  const teamSizes = new Array<number>(numTeams).fill(0);
  const kicked: T[] = [];

  // Matchmade games arrive with a server-pinned team slot (teamIndex). The
  // matchmaker already balanced those teams, so pins are honored
  // unconditionally — before and regardless of clan/friend grouping and
  // maxTeamSize — and seed the counts the balancing below sees.
  const clanGroups = new Map<string, T[]>();
  for (const e of entries) {
    if (isValidTeamPin(e.teamIndex, numTeams)) {
      assigned.set(e.item, e.teamIndex);
      teamSizes[e.teamIndex]++;
    } else if (e.clanTag) {
      let members = clanGroups.get(e.clanTag);
      if (members === undefined) {
        members = [];
        clanGroups.set(e.clanTag, members);
      }
      members.push(e.item);
    }
  }

  // Clans are strict: a clan goes to one team together, and any overflow
  // members get kicked. (You opted into the clan, so we honor "all or
  // nothing" for placement.)
  const sortedClans = Array.from(clanGroups.values()).sort(
    (a, b) => b.length - a.length,
  );
  for (const clanMembers of sortedClans) {
    let minIdx = 0;
    for (let i = 1; i < numTeams; i++) {
      if (teamSizes[i] < teamSizes[minIdx]) {
        minIdx = i;
      }
    }
    for (const item of clanMembers) {
      if (teamSizes[minIdx] < maxTeamSize) {
        teamSizes[minIdx]++;
        assigned.set(item, minIdx);
      } else {
        assigned.set(item, "kicked");
        kicked.push(item);
      }
    }
  }

  return { assigned, teamSizes, kicked };
}

export function assignTeams(
  players: PlayerInfo[],
  teams: Team[],
  isDuosTriosQuads: boolean,
  maxTeamSize: number = getMaxTeamSize(players.length, teams.length),
): Map<PlayerInfo, Team | "kicked"> {
  const result = new Map<PlayerInfo, Team | "kicked">();
  const teamPlayerCount = new Map<Team, number>();

  const packed = packPinsAndClans(
    players.map((p) => ({
      item: p,
      teamIndex: p.teamIndex,
      clanTag: p.clanTag,
    })),
    teams.length,
    maxTeamSize,
  );

  for (const [player, slot] of packed.assigned.entries()) {
    result.set(player, slot === "kicked" ? "kicked" : teams[slot]);
  }
  for (let i = 0; i < teams.length; i++) {
    teamPlayerCount.set(teams[i], packed.teamSizes[i]);
  }
  const nonClanPlayers = players.filter((p) => !packed.assigned.has(p));

  // Friend edges are a soft preference: when placing a player, prefer the
  // team where the most of their friends already are. If that team is full
  // we spill onto the next-emptiest non-full team rather than kicking — you
  // didn't opt into being grouped with friend-of-friend, so a chain that
  // doesn't fit shouldn't bench anyone.
  const presentClientIDs = new Set<ClientID>();
  for (const p of players) {
    if (p.clientID !== null) presentClientIDs.add(p.clientID);
  }
  const friendGraph = new Map<ClientID, Set<ClientID>>();
  const addEdge = (a: ClientID, b: ClientID) => {
    let s = friendGraph.get(a);
    if (s === undefined) {
      s = new Set();
      friendGraph.set(a, s);
    }
    s.add(b);
  };
  for (const p of players) {
    if (p.clientID === null) continue;
    for (const friendID of p.friends) {
      if (!presentClientIDs.has(friendID)) continue;
      addEdge(p.clientID, friendID);
      addEdge(friendID, p.clientID);
    }
  }

  const teamByClientID = new Map<ClientID, Team>();
  for (const [player, team] of result.entries()) {
    if (player.clientID !== null && team !== "kicked") {
      teamByClientID.set(player.clientID, team);
    }
  }

  // groupLeft counts this player and the members of their friend group still
  // to be seated after them. Among teams with equally many friends, prefer
  // the one that seats the most of the group, so the first friend doesn't
  // take the last seat beside a stranger.
  const placePlayer = (p: PlayerInfo, groupLeft: number) => {
    const myFriends =
      p.clientID !== null ? friendGraph.get(p.clientID) : undefined;
    let bestTeam: Team | null = null;
    let bestFriendCount = -1;
    let bestGroupSeats = -1;
    let bestSize = isDuosTriosQuads ? -1 : Infinity;
    for (const t of teams) {
      const size = teamPlayerCount.get(t) ?? 0;
      if (size >= maxTeamSize) continue;
      let friendsOnTeam = 0;
      if (myFriends !== undefined) {
        for (const friendID of myFriends) {
          if (teamByClientID.get(friendID) === t) friendsOnTeam++;
        }
      }
      const groupSeats = Math.min(groupLeft, maxTeamSize - size);
      if (
        friendsOnTeam > bestFriendCount ||
        (friendsOnTeam === bestFriendCount &&
          (groupSeats > bestGroupSeats ||
            (groupSeats === bestGroupSeats &&
              (isDuosTriosQuads ? size > bestSize : size < bestSize))))
      ) {
        bestFriendCount = friendsOnTeam;
        bestGroupSeats = groupSeats;
        bestSize = size;
        bestTeam = t;
      }
    }
    if (bestTeam === null) {
      result.set(p, "kicked");
      return;
    }
    teamPlayerCount.set(bestTeam, (teamPlayerCount.get(bestTeam) ?? 0) + 1);
    result.set(p, bestTeam);
    if (p.clientID !== null) teamByClientID.set(p.clientID, bestTeam);
  };

  let nationPlayers = nonClanPlayers.filter(
    (p) => p.playerType === PlayerType.Nation,
  );
  if (nationPlayers.length > 0) {
    const random = new PseudoRandom(simpleHash(nationPlayers[0].id));
    nationPlayers = random.shuffleArray(nationPlayers);
  }
  const otherPlayers = nonClanPlayers.filter(
    (p) => p.playerType !== PlayerType.Nation,
  );

  // Seat each friend group back to back, so strangers who joined between two
  // friends can't fill the first friend's team before the second is placed.
  // Groups with a friend already seated (a clan member or a pinned player) go
  // first, before other groups can fill that friend's team.
  for (const group of friendGroups(otherPlayers, friendGraph, teamByClientID)) {
    group.forEach((p, i) => placePlayer(p, group.length - i));
  }
  for (const p of nationPlayers) {
    placePlayer(p, 1);
  }

  return result;
}

// Splits players into groups connected by friend edges, each group in the
// order it was reached. Groups with a friend already seated come first,
// grown from the member who has that friend so they are placed beside them;
// then largest groups first (ties keep join order). Players with no friends
// among `players` are groups of one.
function friendGroups(
  players: PlayerInfo[],
  friendGraph: Map<ClientID, Set<ClientID>>,
  seated: ReadonlyMap<ClientID, Team>,
): PlayerInfo[][] {
  const byClientID = new Map<ClientID, PlayerInfo>();
  for (const p of players) {
    if (p.clientID !== null) byClientID.set(p.clientID, p);
  }
  const hasSeatedFriend = (p: PlayerInfo): boolean => {
    if (p.clientID === null) return false;
    for (const friendID of friendGraph.get(p.clientID) ?? []) {
      if (seated.has(friendID)) return true;
    }
    return false;
  };
  // Starting from anchored players first means any group containing one is
  // reached from it, so its first member's flag marks the whole group.
  const anchored = players.filter(hasSeatedFriend);
  const starts = anchored.concat(players.filter((p) => !hasSeatedFriend(p)));
  const grouped = new Set<PlayerInfo>();
  const groups: PlayerInfo[][] = [];
  for (const start of starts) {
    if (grouped.has(start)) continue;
    grouped.add(start);
    const group = [start];
    for (let i = 0; i < group.length; i++) {
      const clientID = group[i].clientID;
      if (clientID === null) continue;
      for (const friendID of friendGraph.get(clientID) ?? []) {
        const friend = byClientID.get(friendID);
        if (friend === undefined || grouped.has(friend)) continue;
        grouped.add(friend);
        group.push(friend);
      }
    }
    groups.push(group);
  }
  const anchoredStarts = new Set(anchored);
  const rank = (g: PlayerInfo[]) => (anchoredStarts.has(g[0]) ? 1 : 0);
  return groups.sort((a, b) => rank(b) - rank(a) || b.length - a.length);
}

export function assignTeamsLobbyPreview(
  players: PlayerInfo[],
  teams: Team[],
  teamCount: TeamCountConfig,
  nationCount: number,
): Map<PlayerInfo, Team | "kicked"> {
  const maxTeamSize = getMaxTeamSize(
    players.length + nationCount,
    teams.length,
  );
  return assignTeams(
    players,
    teams,
    teamCount === Duos || teamCount === Trios || teamCount === Quads,
    maxTeamSize,
  );
}

// The team the game puts each human on (same order as `humans`), or
// undefined for one it kicks. `humans` and `nationCount` must be exactly what
// the game is created with (GameImpl.addPlayers): humans are placed before
// any nation, so the nations themselves don't matter, only how many there
// are. Throws, as the game does, when the team config resolves to too few
// teams.
export function humanTeams(
  humans: PlayerInfo[],
  playerTeams: TeamCountConfig,
  nationCount: number,
): (Team | undefined)[] {
  if (playerTeams === HumansVsNations) {
    return humans.map(() => ColoredTeams.Humans);
  }
  const totalPlayers = humans.length + nationCount;
  const teams = resolveTeamsList(playerTeams, totalPlayers);
  const assignment = assignTeams(
    humans,
    teams,
    playerTeams === Duos || playerTeams === Trios || playerTeams === Quads,
    getMaxTeamSize(totalPlayers, teams.length),
  );
  return humans.map((p) => {
    const team = assignment.get(p);
    return team === "kicked" ? undefined : team;
  });
}

export function getMaxTeamSize(numPlayers: number, numTeams: number): number {
  return Math.ceil(numPlayers / numTeams);
}

export function resolveTeamsList(
  config: TeamCountConfig,
  totalPlayers: number,
): Team[] {
  if (config === HumansVsNations) {
    return [ColoredTeams.Humans, ColoredTeams.Nations];
  }
  // Named modes clamp to at least 2 teams even when attendance can't fill two;
  // numeric configs state the team count outright, so below 2 stays loud.
  const bounds = resolveTeamBounds(config, totalPlayers);
  if (bounds === null) {
    if (typeof config !== "number") {
      throw new Error(`Unknown TeamCountConfig ${config}`);
    }
    throw new Error(`Too few teams: ${config}`);
  }
  const { numTeams } = bounds;
  if (numTeams < 8) {
    const teams = [ColoredTeams.Red, ColoredTeams.Blue];
    if (numTeams >= 3) teams.push(ColoredTeams.Yellow);
    if (numTeams >= 4) teams.push(ColoredTeams.Green);
    if (numTeams >= 5) teams.push(ColoredTeams.Purple);
    if (numTeams >= 6) teams.push(ColoredTeams.Orange);
    if (numTeams >= 7) teams.push(ColoredTeams.Teal);
    return teams;
  }
  return Array.from({ length: numTeams }, (_, i) => `Team ${i + 1}`);
}

export function adjustForTeams(
  count: number,
  teams: TeamCountConfig | undefined,
): number {
  if (count <= 0 || teams === undefined) return count;
  const size = namedTeamSize(teams);
  if (size === undefined) return count;
  const rounded = count - (count % size);
  return Math.max(size, rounded);
}
