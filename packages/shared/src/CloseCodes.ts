export const CloseCode = {
  Normal: 1000,
  ProtocolError: 1002,
  InternalError: 1011,
  TryAgainLater: 1013,
  BadRequest: 4000,
  Unauthorized: 4001,
  Forbidden: 4002,
  Banned: 4003,
  GameNotFound: 4004,
  GameClosed: 4005,
  LobbyFull: 4006,
  WrongWorker: 4007,
  GameStarted: 4008,
  RankedLimitReached: 4100,
  InvalidClan: 4101,
  ClanVerificationFailed: 4102,
  NotTrusted: 4103,
  ModeRetired: 4104,
  // A casual queue outside its opening hours. Terminal.
  QueueClosed: 4105,
  // A staff warning waits to be acknowledged. Terminal. Both the matchmaking
  // service and the game server send it.
  WarningPending: 4106,
  // Sent by the client, never the server: the player chose to leave. Any
  // other close may be a dropped connection the client will come back from,
  // which the server treats differently (see GameServer.handleClientDisconnect).
  Left: 4200,
} as const;

export type CloseCode = (typeof CloseCode)[keyof typeof CloseCode];

export const APP_REJECTION_MIN = 4000;
export const APP_REJECTION_MAX = 4999;

export function isTerminalClose(code: number): boolean {
  return (
    code === CloseCode.Normal ||
    code === CloseCode.ProtocolError ||
    (code >= APP_REJECTION_MIN && code <= APP_REJECTION_MAX)
  );
}

export const CloseReason = {
  InvalidMessage: "close_reason.invalid_message",
  InvalidToken: "close_reason.invalid_token",
  Banned: "close_reason.banned",
  TurnstileFailed: "close_reason.turnstile_failed",
  TurnstilePassRequired: "close_reason.turnstile_pass_required",
  LoginRequired: "close_reason.login_required",
  AccountLookupFailed: "close_reason.account_lookup_failed",
  Forbidden: "close_reason.forbidden",
  CosmeticsForbidden: "close_reason.cosmetics_forbidden",
  GameNotFound: "close_reason.game_not_found",
  CannotJoin: "close_reason.cannot_join",
  NotAllowlisted: "close_reason.not_allowlisted",
  NotTrusted: "close_reason.not_trusted",
  ModeRetired: "close_reason.mode_retired",
  QueueClosed: "close_reason.queue_closed",
  WarningPending: "close_reason.warning_pending",
  LobbyFull: "close_reason.lobby_full",
  WrongWorker: "close_reason.wrong_worker",
  InternalError: "close_reason.internal_error",
  ProtocolError: "close_reason.protocol_error",
  NoHeartbeat: "close_reason.no_heartbeat",
  GameEnded: "close_reason.game_ended",
  GameStarted: "close_reason.game_started",
  HostClosedLobby: "close_reason.host_closed_lobby",
  HostEndedMatch: "close_reason.host_ended_match",
  RankedLimitReached: "close_reason.ranked_limit_reached",
  InvalidClan: "close_reason.invalid_clan",
  ClanVerificationFailed: "close_reason.clan_verification_failed",
  // Rendered in one case only: a second redirect from the same lobby, which
  // the client refuses rather than following. The redirect itself is silent.
  PoolRedirect: "close_reason.pool_redirect",
  // Shown for a terminal close whose reason is not one of ours.
  Unknown: "close_reason.unknown",
} as const;

export type CloseReason = (typeof CloseReason)[keyof typeof CloseReason];

const CLOSE_REASONS: ReadonlySet<string> = new Set(Object.values(CloseReason));

export function isCloseReason(value: string): value is CloseReason {
  return CLOSE_REASONS.has(value);
}
