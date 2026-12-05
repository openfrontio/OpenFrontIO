// GrosFront: the host of a private lobby posts its link to a Discord channel.
//
// The webhook URL is a secret (whoever holds it can post in the channel), so it
// lives only in the server's environment (DISCORD_WEBHOOK_URL), never in the
// client bundle. The client just asks the server, which checks that the caller
// is the lobby's creator, builds the link itself from the game id (nothing
// from the request is posted as a link) and rate-limits it.

/** What the server needs to know about the lobby. */
export interface ShareableLobby {
  isCreator(persistentId: string): boolean;
  isPublic(): boolean;
  /** Still waiting for players: nobody can join a started game. */
  inLobby(): boolean;
}

export type DiscordShareOutcome =
  | { status: 204 }
  | {
      status: 403 | 404 | 409 | 429 | 502 | 503;
      body: { error: string };
    };

/** A host can post once per lobby in this window (a double click is free). */
export const DISCORD_SHARE_COOLDOWN_MS = 30_000;
/** Longest host name put in the message. */
export const DISCORD_HOST_NAME_MAX = 32;

const WEBHOOK_RE =
  /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;

/** The webhook URL if it is one, else null. Never log the value. */
export function parseDiscordWebhook(raw: string | undefined): string | null {
  const url = (raw ?? "").trim();
  return WEBHOOK_RE.test(url) ? url : null;
}

/** The link a friend opens: https://<domain>/w<N>/game/<id>. */
export function lobbyLink(
  domain: string,
  workerPath: string,
  gameID: string,
): string {
  // Local dev has no TLS; a real domain always does (Caddy).
  const scheme = /^(localhost|127\.|192\.168\.)/.test(domain)
    ? "http"
    : "https";
  return `${scheme}://${domain}/${workerPath}/game/${encodeURIComponent(gameID)}`;
}

/** A host name that cannot break the message: no markdown, mentions or newlines. */
export function cleanHostName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return Array.from(raw)
    .filter((c) => c >= " " && c !== "\u007f")
    .join("")
    .replace(/[\\*_~`|>@#:[\]()<]/g, "")
    .trim()
    .slice(0, DISCORD_HOST_NAME_MAX);
}

/** The khaki of the game's field-map look. */
const EMBED_COLOR = 0x8d9560;

/**
 * The webhook body: one embed whose title opens the lobby. `allowed_mentions`
 * is empty so nothing can ping anyone.
 */
export function discordPayload(link: string, hostName: string) {
  return {
    username: "GrosFront",
    embeds: [
      {
        title: "Un salon est ouvert",
        url: link,
        description:
          hostName === ""
            ? "Clique sur le titre ou sur le lien pour rejoindre."
            : `**${hostName}** ouvre un salon. Clique sur le titre ou sur le lien pour le rejoindre.`,
        color: EMBED_COLOR,
        fields: [{ name: "Lien", value: link }],
        footer: { text: "GrosFront" },
      },
    ],
    allowed_mentions: { parse: [] as string[] },
  };
}

export interface DiscordShareDeps {
  /** The configured webhook, or null when this server has none. */
  webhook: string | null;
  /** Posts the payload; resolves true when Discord accepted it. */
  post(webhook: string, payload: unknown): Promise<boolean>;
  link: string;
  now(): number;
  /** When this lobby was last posted, or undefined. */
  lastShared(): number | undefined;
  markShared(at: number): void;
}

export async function shareLobbyToDiscord(
  game: ShareableLobby,
  persistentId: string,
  hostName: unknown,
  deps: DiscordShareDeps,
): Promise<DiscordShareOutcome> {
  if (!game.isCreator(persistentId)) {
    return {
      status: 403,
      body: { error: "Only the lobby creator can share it" },
    };
  }
  if (deps.webhook === null) {
    return { status: 503, body: { error: "discord_not_configured" } };
  }
  if (game.isPublic() || !game.inLobby()) {
    return { status: 409, body: { error: "discord_lobby_closed" } };
  }
  const now = deps.now();
  const last = deps.lastShared();
  if (last !== undefined && now - last < DISCORD_SHARE_COOLDOWN_MS) {
    return { status: 429, body: { error: "discord_wait" } };
  }
  // Claim the slot before the request, so two clicks in flight post once.
  deps.markShared(now);
  const ok = await deps.post(
    deps.webhook,
    discordPayload(deps.link, cleanHostName(hostName)),
  );
  if (!ok) return { status: 502, body: { error: "discord_failed" } };
  return { status: 204 };
}

/** POSTs to Discord with a timeout; never throws and never logs the URL. */
export async function postToDiscord(
  webhook: string,
  payload: unknown,
): Promise<boolean> {
  try {
    const res = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
