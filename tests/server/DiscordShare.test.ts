import {
  DISCORD_HOST_NAME_MAX,
  DISCORD_SHARE_COOLDOWN_MS,
  DiscordShareDeps,
  ShareableLobby,
  cleanHostName,
  discordPayload,
  lobbyLink,
  parseDiscordWebhook,
  shareLobbyToDiscord,
} from "../../src/server/DiscordShare";

const WEBHOOK = "https://discord.com/api/webhooks/123456789/abc-DEF_ghi";

function lobby(over: Partial<ShareableLobby> = {}): ShareableLobby {
  return {
    isCreator: (id) => id === "host",
    isPublic: () => false,
    inLobby: () => true,
    ...over,
  };
}

function deps(over: Partial<DiscordShareDeps> = {}) {
  const posted: { webhook: string; payload: any }[] = [];
  let last: number | undefined;
  const d: DiscordShareDeps = {
    webhook: WEBHOOK,
    post: async (webhook, payload) => {
      posted.push({ webhook, payload });
      return true;
    },
    link: "https://jeu.example.fr/w1/game/abcd1234",
    now: () => 1_000_000,
    lastShared: () => last,
    markShared: (at) => {
      last = at;
    },
    ...over,
  };
  return { d, posted };
}

describe("parseDiscordWebhook", () => {
  test("accepts a Discord webhook, with surrounding spaces", () => {
    expect(parseDiscordWebhook(` ${WEBHOOK}\n`)).toBe(WEBHOOK);
    expect(
      parseDiscordWebhook("https://discordapp.com/api/webhooks/1/x"),
    ).not.toBeNull();
  });

  test("refuses anything else: empty, http, other hosts, other paths", () => {
    expect(parseDiscordWebhook(undefined)).toBeNull();
    expect(parseDiscordWebhook("")).toBeNull();
    expect(parseDiscordWebhook(WEBHOOK.replace("https", "http"))).toBeNull();
    expect(
      parseDiscordWebhook("https://evil.example/api/webhooks/1/x"),
    ).toBeNull();
    expect(
      parseDiscordWebhook("https://discord.com.evil.example/api/webhooks/1/x"),
    ).toBeNull();
    expect(parseDiscordWebhook("https://discord.com/api/users/1")).toBeNull();
  });
});

describe("lobbyLink", () => {
  test("is built from the domain and the worker path, over https", () => {
    expect(lobbyLink("jeu.example.fr", "w1", "abcd1234")).toBe(
      "https://jeu.example.fr/w1/game/abcd1234",
    );
  });

  test("uses http for a local dev server", () => {
    expect(lobbyLink("localhost", "w0", "abcd1234")).toBe(
      "http://localhost/w0/game/abcd1234",
    );
  });
});

describe("cleanHostName / discordPayload", () => {
  test("strips markdown, mentions and control characters, and caps the length", () => {
    expect(cleanHostName("**@everyone** <@123> `x`\n")).toBe("everyone 123 x");
    expect(cleanHostName("a".repeat(100))).toHaveLength(DISCORD_HOST_NAME_MAX);
    expect(cleanHostName(42)).toBe("");
  });

  test("the payload is one embed that opens the lobby, and pings no one", () => {
    const p = discordPayload("https://x/w1/game/a", "Max");
    expect(p.allowed_mentions).toEqual({ parse: [] });
    expect(p.embeds).toHaveLength(1);
    const embed = p.embeds[0];
    expect(embed.url).toBe("https://x/w1/game/a");
    expect(embed.fields[0].value).toBe("https://x/w1/game/a");
    expect(embed.description).toContain("**Max**");
    expect(discordPayload("https://x", "").embeds[0].description).not.toContain(
      "**",
    );
  });

  test("the message carries no emoji", () => {
    const text = JSON.stringify(discordPayload("https://x/w1/game/a", "Max"));
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe("shareLobbyToDiscord", () => {
  test("the creator posts the link built by the server", async () => {
    const { d, posted } = deps();
    const out = await shareLobbyToDiscord(lobby(), "host", "Max", d);
    expect(out).toEqual({ status: 204 });
    expect(posted).toHaveLength(1);
    expect(posted[0].webhook).toBe(WEBHOOK);
    expect(posted[0].payload.embeds[0].url).toBe(d.link);
    expect(posted[0].payload.embeds[0].description).toContain("**Max**");
  });

  test("only the creator can post", async () => {
    const { d, posted } = deps();
    const out = await shareLobbyToDiscord(lobby(), "someone-else", "x", d);
    expect(out.status).toBe(403);
    expect(posted).toHaveLength(0);
  });

  test("a server without a webhook answers 503 and posts nothing", async () => {
    const { d, posted } = deps({ webhook: null });
    const out = await shareLobbyToDiscord(lobby(), "host", "x", d);
    expect(out).toEqual({
      status: 503,
      body: { error: "discord_not_configured" },
    });
    expect(posted).toHaveLength(0);
  });

  test("a public or already started lobby is refused", async () => {
    for (const over of [{ isPublic: () => true }, { inLobby: () => false }]) {
      const { d, posted } = deps();
      const out = await shareLobbyToDiscord(lobby(over), "host", "x", d);
      expect(out.status).toBe(409);
      expect(posted).toHaveLength(0);
    }
  });

  test("a second click inside the cooldown does not post again", async () => {
    let t = 1_000_000;
    const { d, posted } = deps({ now: () => t });
    expect((await shareLobbyToDiscord(lobby(), "host", "x", d)).status).toBe(
      204,
    );
    t += DISCORD_SHARE_COOLDOWN_MS - 1;
    const again = await shareLobbyToDiscord(lobby(), "host", "x", d);
    expect(again).toEqual({ status: 429, body: { error: "discord_wait" } });
    expect(posted).toHaveLength(1);
    t += 2;
    expect((await shareLobbyToDiscord(lobby(), "host", "x", d)).status).toBe(
      204,
    );
    expect(posted).toHaveLength(2);
  });

  test("two clicks in flight post once", async () => {
    let release: (ok: boolean) => void = () => {};
    const { d, posted } = deps({
      post: (webhook, payload) => {
        posted.push({ webhook, payload });
        return new Promise<boolean>((r) => (release = r));
      },
    });
    const first = shareLobbyToDiscord(lobby(), "host", "x", d);
    const second = await shareLobbyToDiscord(lobby(), "host", "x", d);
    expect(second.status).toBe(429);
    release(true);
    expect(await first).toEqual({ status: 204 });
    expect(posted).toHaveLength(1);
  });

  test("Discord refusing the post answers 502", async () => {
    const { d } = deps({ post: async () => false });
    const out = await shareLobbyToDiscord(lobby(), "host", "x", d);
    expect(out).toEqual({ status: 502, body: { error: "discord_failed" } });
  });
});
