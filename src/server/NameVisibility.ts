import {
  GameMode,
  HumansVsNations,
} from "@openfront/engine-api/game/GameTypes";
import { ClientID, GameConfig } from "@openfront/engine-api/Schemas";
import { simpleHash } from "@openfront/engine-lib/Util";
import { anonWordName } from "@openfront/shared/AnonNames";
import { GameInfo, WireGameStartInfo } from "@openfront/shared/WireSchemas";
import { Client } from "./Client";

// Who may see whose real identity, and what each viewer is shown instead.
//
// The NameVisibility rules are display-only: they shape the per-viewer wire
// payloads (the lobby roster and the start message), never the simulation or
// the archived record, so they cannot desync (see #4426). friendsLookup maps
// active friends to clientIDs for server-side team assignment at start() and
// for per-recipient myFriends in lobby_info; wire payloads never expose one
// player's friends list on another player's entry.

// What the rules read from the game. Thunks rather than values: the config
// is edited in the lobby and the roster grows, and both are read at the
// moment a payload is built.
export interface NameVisibilityView {
  gameID: string;
  config: () => Pick<
    GameConfig,
    | "anonymizeNames"
    | "nameReveals"
    | "nameRevealPublicIds"
    | "gameMode"
    | "playerTeams"
    | "disableClanTags"
  >;
  // Every client that ever joined, in join order — the order fixes each
  // player's anonymous-name slot.
  clients: () => ReadonlyMap<ClientID, Client>;
  // The client's matchmade team, or start-time team after start(), or undefined outside one.
  teamIndex: (client: Client) => number | undefined;
}

export type LobbyClient = NonNullable<GameInfo["clients"]>[number];

export class NameVisibility {
  constructor(private readonly view: NameVisibilityView) {}

  // anonymizeNames: only players the host granted (nameReveals, or by account via
  // nameRevealPublicIds) see real names. Nobody is exempt by default, not even the
  // host, until he grants them.
  public viewerSeesAllNames(viewer: ClientID | undefined): boolean {
    if (viewer === undefined) return false;
    const config = this.view.config();
    if (config.nameReveals?.includes(viewer) ?? false) return true;
    // Resolve the per-game clientID to its stable account publicId so a host that
    // only knows publicIds (the admin bot) can grant reveal access at create_game.
    const publicId = this.view.clients().get(viewer)?.publicId;
    return (
      publicId !== undefined &&
      (config.nameRevealPublicIds?.includes(publicId) ?? false)
    );
  }

  // Same (viewer, target) -> same name in the lobby and in-game for solo, FFA,
  // and pre-pinned matchmade viewers. For start-resolved Team games, opponent
  // aliases intentionally switch from per-viewer to a shared team seed at
  // start() so teammates can call targets without revealing teams pre-game.
  //
  // The target's slot is its join-order position in the client map (an
  // insertion-ordered Map): stable for the whole game, and late-joiners simply
  // append, so existing players' names never shift. Distinct targets have
  // distinct slots, and anonWordName maps distinct slots (at a fixed offset) to
  // distinct handles — so within any one viewer's view no two players ever share
  // a name. The per-viewer offset rotates the animal assignment, so different
  // viewers still see different names for the same player (the anti-team point).
  anonName(viewer: ClientID | undefined, target: ClientID): string {
    let slot = 0;
    for (const id of this.view.clients().keys()) {
      if (id === target) break;
      slot++;
    }
    return anonWordName(slot, this.anonOffsetSeed(viewer));
  }

  // Rotates the animal assignment so viewers see different fake names for the
  // same player. Seeded by TEAM for a matchmade viewer: teammates already see
  // each other's real names, but were still shown different fake names for the
  // same opponent, so they could not call a target. Everyone outside the team
  // keeps their own rotation, so anti-teaming holds across the boundary.
  private anonOffsetSeed(viewer: ClientID | undefined): number {
    if (viewer === undefined) return 0;
    const client = this.view.clients().get(viewer);
    const team = client === undefined ? undefined : this.view.teamIndex(client);
    return team === undefined
      ? simpleHash(viewer)
      : simpleHash(`${this.view.gameID}:team:${team}`);
  }

  // Teammates with a server-known teamIndex (matchmade pins in lobby and
  // in-game, and start-resolved Team games once start() has run). Anonymizing
  // a player from their own team makes the team unplayable — you cannot
  // coordinate with someone you cannot identify — so teammates see each other
  // once their team is known, without leaking teams during pre-game lobby wait.
  private sameMatchmadeTeam(
    viewer: ClientID | undefined,
    target: ClientID,
  ): boolean {
    if (viewer === undefined) return false;
    const clients = this.view.clients();
    const viewerClient = clients.get(viewer);
    const targetClient = clients.get(target);
    if (viewerClient === undefined || targetClient === undefined) return false;
    const viewerTeam = this.view.teamIndex(viewerClient);
    return (
      viewerTeam !== undefined &&
      viewerTeam === this.view.teamIndex(targetClient)
    );
  }

  // The reveal reasons that predate teammate visibility: names are not
  // anonymized at all, the viewer is looking at themselves, or the host granted
  // reveal access (nameReveals). Split out because these carry the FULL identity,
  // while a teammate reveal is deliberately narrower — see lobbyClients.
  seesRealBeyondTeam(viewer: ClientID | undefined, target: ClientID): boolean {
    return (
      !this.view.config().anonymizeNames ||
      target === viewer ||
      this.viewerSeesAllNames(viewer)
    );
  }

  // Whether the viewer should see the target's real identity: names aren't
  // anonymized, when looking at themselves, when on the same pinned team, or when
  // the host granted the viewer reveal access (nameReveals).
  seesReal(viewer: ClientID | undefined, target: ClientID): boolean {
    return (
      this.seesRealBeyondTeam(viewer, target) ||
      this.sameMatchmadeTeam(viewer, target)
    );
  }

  // Per-viewer start info. `real` is the game's own start info and is never
  // touched, so the archived record keeps real identities; `wire` is the
  // shared copy clients receive (friends stripped everywhere; clan tags
  // stripped when disabled or anonymized). Team assignment is resolved
  // server-side into `teamIndex` at start(), so stripping `friends` (and
  // `clanTag` when anonymized) identically for every client keeps simulation
  // deterministic without exposing third-party friendships. Only the username
  // of players this viewer can't see is anonymized, and their cosmetics hidden,
  // neither of which the simulation reads.
  //
  // Exception: admins in FFA get the real clan tags (the display pipeline then
  // shows them everywhere) so they can spot teaming live. Likewise, once teams
  // are already server-resolved into `teamIndex` (or in FFA / HumansVsNations
  // where assignTeams does not cluster by clanTag), revealing `clanTag` to
  // `nameReveals` / `self` is display-only and matches lobbyClients() without
  // risking simulation desync (Player.hash excludes names).
  startInfoFor(
    viewer: ClientID,
    isAdmin: boolean,
    real: WireGameStartInfo,
    wire: WireGameStartInfo,
  ): WireGameStartInfo {
    const config = this.view.config();
    const revealClanTags = isAdmin && config.gameMode === GameMode.FFA;
    if (!config.anonymizeNames) {
      return {
        ...wire,
        players: wire.players.map((p, i) => ({
          ...p,
          clanTag: revealClanTags ? real.players[i].clanTag : p.clanTag,
          friends: undefined,
        })),
      };
    }
    return {
      ...wire,
      players: wire.players.map((p, i) => {
        const seesReal = this.seesReal(viewer, p.clientID);
        const seesBeyondTeam = this.seesRealBeyondTeam(viewer, p.clientID);
        // A teammate reveal is narrower (see lobbyClients): the card, but
        // not the publicId that opens the player's whole profile.
        const teammateOnly = seesReal && !seesBeyondTeam;
        const client = this.view.clients().get(p.clientID);
        const personalHideClanTag =
          client !== undefined &&
          client.anonymized &&
          (config.gameMode === GameMode.FFA || client.hideClanTagInTeams);
        const canRevealClanTag =
          config.gameMode === GameMode.FFA ||
          config.playerTeams === HumansVsNations ||
          p.teamIndex !== undefined;
        const revealPlayerClanTag =
          revealClanTags ||
          (seesBeyondTeam &&
            !config.disableClanTags &&
            !personalHideClanTag &&
            canRevealClanTag);
        return {
          ...p,
          username: seesReal ? p.username : this.anonName(viewer, p.clientID),
          clanTag: revealPlayerClanTag ? real.players[i].clanTag : null,
          friends: undefined,
          // The staff tag stands where the clan tag would, so a teammate-only
          // reveal drops it like the clan tag; disableClanTags doesn't.
          cosmetics: !seesReal
            ? undefined
            : teammateOnly
              ? withoutStaff(p.cosmetics)
              : p.cosmetics,
          // The card names the player as surely as their name does.
          card: !seesReal
            ? undefined
            : teammateOnly
              ? withoutPublicId(withoutStaffTrackers(p.card))
              : p.card,
        };
      }),
    };
  }

  // The lobby roster as `viewer` may see it. Everyone connected, spectators
  // included and flagged: they are not in the simulation, but the lobby is
  // the same view for them as for a player — filtering them out emptied the
  // roster of a lobby they were alone in. Omitting the viewer (the HTTP
  // /api/game/:id and link-preview routes) anonymizes all names when the
  // option is on.
  lobbyClients(
    viewer: ClientID | undefined,
    active: readonly Client[],
    previewTeams?: ReadonlyMap<ClientID, number>,
  ): LobbyClient[] {
    const config = this.view.config();
    const hideClanTags = config.disableClanTags ?? false;
    return active.map((c) => {
      const teamIndex =
        this.view.teamIndex(c) ??
        (!config.anonymizeNames ? previewTeams?.get(c.clientID) : undefined);
      if (!this.seesReal(viewer, c.clientID)) {
        return {
          username: this.anonName(viewer, c.clientID),
          clanTag: null,
          clientID: c.clientID,
          spectator: c.spectator || undefined,
          teamIndex,
        };
      }
      // A TEAMMATE reveal is deliberately narrower than the others. Seeing a
      // teammate's clanTag would hand out more than the identity needed to
      // coordinate. The wider reveals (self, or host-granted nameReveals) keep
      // the full payload.
      const teammateOnly =
        Boolean(config.anonymizeNames) &&
        !this.seesRealBeyondTeam(viewer, c.clientID);
      const hideClientClanTag =
        teammateOnly ||
        hideClanTags ||
        (c.anonymized &&
          (config.gameMode === GameMode.FFA || c.hideClanTagInTeams));
      return {
        username: c.username,
        clanTag: hideClientClanTag ? null : (c.clanTag ?? null),
        clientID: c.clientID,
        verified: c.cosmetics?.verified,
        // Hidden with the clan tag on a teammate-only reveal (anonymity), but
        // not by disableClanTags: the staff tag isn't a team marker. A player
        // who anonymizes themselves has none (dropped at join).
        staff: teammateOnly ? undefined : c.cosmetics?.staff,
        spectator: c.spectator || undefined,
        teamIndex,
        // Only beside a real name — the anonymized branch above omits it, as a
        // level beside an anonymous name would point out the veterans. Kept on
        // a teammate reveal: it describes the teammate alone, like `verified`.
        levelBadge: c.wireLevelBadge,
        // Only beside a real name, like levelBadge. Client.card is the card
        // resolveCard checked at join, so its background is owned, in the
        // catalogue, and the player owns the card; the join message's
        // cosmetics never reach it.
        ...(c.hideCard ? {} : { cardBackground: c.card?.background }),
      };
    });
  }
}

// Maps each active client's publicId-based friends list to in-game
// clientIDs, dropping friends not present in this game. Returns undefined
// when no friends are present so the field can be omitted from the wire
// payload.
export function friendsLookup(
  active: readonly Client[],
): (client: Client) => ClientID[] | undefined {
  const publicIdToClientID = new Map<string, ClientID>();
  for (const c of active) {
    // Spectators are not in the simulation, and friends feed team assignment —
    // a player befriending a caster would be teamed with a clientID that never
    // spawns.
    if (c.publicId && !c.spectator)
      publicIdToClientID.set(c.publicId, c.clientID);
  }
  return (client: Client) => {
    const friendClientIDs = client.friends
      .map((pid) => publicIdToClientID.get(pid))
      .filter(
        (id): id is ClientID => id !== undefined && id !== client.clientID,
      );
    return friendClientIDs.length > 0 ? friendClientIDs : undefined;
  };
}

export function withoutPublicId<T extends { publicId?: string }>(
  card: T | undefined,
): Omit<T, "publicId"> | undefined {
  if (card === undefined) return undefined;
  const rest = { ...card };
  delete rest.publicId;
  return rest;
}

// Cosmetics without the staff tag, for a teammate-only reveal.
export function withoutStaff<T extends { staff?: unknown }>(
  cosmetics: T | undefined,
): T | undefined {
  if (cosmetics?.staff === undefined) return cosmetics;
  const rest = { ...cosmetics };
  delete rest.staff;
  return rest;
}

// Card trackers only staff have (Cases, Players banned): they say the player
// is staff as plainly as the tag does, so they go wherever the tag goes.
const STAFF_TRACKER_STATS: ReadonlySet<string> = new Set([
  "cases_reviewed",
  "players_banned",
]);

export function hasStaffTrackers(
  card: { trackers: readonly { stat: string }[] } | undefined,
): boolean {
  return card?.trackers.some((t) => STAFF_TRACKER_STATS.has(t.stat)) ?? false;
}

export function withoutStaffTrackers<
  T extends { trackers: readonly { stat: string }[] },
>(card: T | undefined): T | undefined {
  if (card === undefined) return undefined;
  if (!card.trackers.some((t) => STAFF_TRACKER_STATS.has(t.stat))) return card;
  return {
    ...card,
    trackers: card.trackers.filter((t) => !STAFF_TRACKER_STATS.has(t.stat)),
  };
}

// The card a player joins with. The staff trackers go wherever the tag goes:
// not when the player plays anonymised, nor when they wear no tag (not
// staff, or "Show staff tag" turned off).
export function cardForJoin<
  T extends { trackers: readonly { stat: string }[] },
>(
  card: T | undefined,
  join: { anonymized: boolean; staffRole: string | null },
): T | undefined {
  return join.anonymized || join.staffRole === null
    ? withoutStaffTrackers(card)
    : card;
}
