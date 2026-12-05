// GrosFront: ask the server to post this lobby's link to the Discord webhook.
// The webhook URL stays on the server; the client only names the lobby.
import { getPlayToken } from "./Auth";
import { ClientEnv } from "./ClientEnv";

export type DiscordShareResult =
  | { ok: true }
  | {
      ok: false;
      reason: "not_configured" | "wait" | "closed" | "failed";
    };

/** The name the player typed on the home page, if any. */
export function storedHostName(): string {
  try {
    return localStorage.getItem("username") ?? "";
  } catch {
    return "";
  }
}

export async function shareLobbyOnDiscord(
  gameID: string,
): Promise<DiscordShareResult> {
  try {
    const token = await getPlayToken();
    const response = await fetch(
      `${ClientEnv.gameHttpBase(gameID)}/${ClientEnv.gameWorkerPath(gameID)}/api/game/${gameID}/discord`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ hostName: storedHostName() }),
      },
    );
    if (response.ok) return { ok: true };
    const body = await response.json().catch(() => null);
    switch (body?.error) {
      case "discord_not_configured":
        return { ok: false, reason: "not_configured" };
      case "discord_wait":
        return { ok: false, reason: "wait" };
      case "discord_lobby_closed":
        return { ok: false, reason: "closed" };
      default:
        return { ok: false, reason: "failed" };
    }
  } catch (e) {
    console.error("shareLobbyOnDiscord: request failed", e);
    return { ok: false, reason: "failed" };
  }
}
