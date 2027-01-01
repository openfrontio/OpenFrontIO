import { Tick } from "@openfront/engine-api/game/GameTypes";
import { ClientID, Winner } from "@openfront/engine-api/Schemas";
import { TokenPayload } from "@openfront/shared/ApiSchemas";
import {
  type LevelBadge,
  packLevelBadge,
} from "@openfront/shared/LevelBadgeWire";
import type { PlayerCard } from "@openfront/shared/PlayerCardSchemas";
import {
  AnalyticsPlatform,
  ClientDevice,
  ClientPlatform,
  PlayerCosmetics,
} from "@openfront/shared/WireSchemas";
import WebSocket from "ws";

export type SpectatorReason = "voluntary" | "clan_overflow" | null;

export class Client {
  public lastPing: number = Date.now();

  public hashes: Map<Tick, number> = new Map();

  // This client's winner vote, keyed on winner and stats (Consensus.voteKey).
  public reportedVote: { winner: Winner; key: string } | null = null;

  // levelBadge as the lobby roster carries it (ClientInfo.levelBadge), packed
  // once here rather than for every entry of every per-recipient broadcast.
  public readonly wireLevelBadge: number | undefined;

  // Why this client is currently spectating (null when playing). Only
  // "clan_overflow" spectators are eligible for automatic promotion when
  // slots or team caps open up, and they cannot manually un-spectate.
  public spectatorReason: SpectatorReason;

  // Monotonic seat assignment order (set at join or voluntary un-spectate,
  // briefly preserved across pre-start reconnects). Used for clan overflow
  // priority instead of Roster.connected array order.
  public seatOrder: number = 0;

  // Timestamp when stale-client prune disconnected this client, if any.
  public prunedAt: number | undefined = undefined;

  constructor(
    public readonly clientID: ClientID,
    public readonly persistentID: string,
    public readonly claims: TokenPayload | null,
    public readonly role: string | null,
    public readonly flares: string[] | undefined,
    public readonly ip: string,
    public username: string,
    public clanTag: string | null,
    public ws: WebSocket,
    public readonly cosmetics: PlayerCosmetics | undefined,
    public readonly publicId: string | undefined,
    public readonly friends: string[],
    // Set once at join, and again by GameServer when someone arrives after the
    // game has started — the player list is already frozen, so they can only watch.
    public spectator: boolean = false,
    // Whether the API reported this account as trusted when it joined (the
    // gate for GameConfig.trusted). Anonymous joins are never trusted.
    public readonly trusted: boolean = false,
    // Client-reported and unverified; metric dimension only.
    public readonly platform: ClientPlatform | "unknown" = "unknown",
    // Likewise client-reported and unverified; metric dimension only.
    public readonly device: ClientDevice | "unknown" = "unknown",
    // From the server's /users/@me lookup at join (levelBadgeForPlayer);
    // A made-up one, never above the real rank, for players who hide their
    // level or join anonymized; undefined for guests and accounts with no
    // progress. Display-only.
    public readonly levelBadge: LevelBadge | undefined = undefined,
    // The player's card as checked at join (resolveCard); undefined without
    // the card. Display-only. A pre-start reconnect may only take its staff
    // trackers away (GameServer.rejoinClient).
    public card: PlayerCard | undefined = undefined,

    // Whether the API reported the scenarioEditor entitlement when this
    // account joined: the gate for hosting a scenario lobby. Anonymous joins
    // never have it.
    public readonly scenarioEditor: boolean = false,

    // Client joined with the per-game anonymize toggle enabled.
    public readonly anonymized: boolean = false,
    public readonly hideClanTagInTeams: boolean = false,
    public readonly hideCard: boolean = false,
    // The client_platform from the game socket URL, copied into the game
    // record for analytics. Client-declared: never used for anything else.
    public readonly analyticsPlatform:
      | AnalyticsPlatform
      | undefined = undefined,
  ) {
    this.wireLevelBadge = packLevelBadge(levelBadge);
    this.spectatorReason = spectator ? "voluntary" : null;
  }
}
