# API Usage

## Rate Limits and API Keys

The game-data endpoints share one limit of 60 requests a minute per IP:

- [List Game Metadata](#list-game-metadata) and [Get Game Info](#get-game-info)
- [Get Player Sessions](#get-player-sessions) and [Get Player Games](#get-player-games)
- [Clan Sessions](#clan-sessions)

The limit covers all of them together, so spreading requests across endpoints doesn't raise it. A request over the limit gets a 429 with a `Retry-After` header.

Without a key, [Get Game Info](#get-game-info) also has a daily cap of 500 full game records per IP. Requests with `?turns=false` don't count towards it, and IPv6 addresses are counted per /64. The cap resets at midnight UTC; a request over it gets a 429 with a `Retry-After` header set to the reset.

A tool that needs more can apply for an API key at [api.openfront.io/developers](https://api.openfront.io/developers/). You need to log in with Discord or Google. Applications are reviewed by hand; once yours is approved, you create keys on the same page.

| Access  | Limit                                                        |
| ------- | ------------------------------------------------------------ |
| No key  | 60 requests a minute per IP, and 500 full game records a day |
| API key | 250 requests per 10 seconds                                  |

A key's limit is shared by all of your keys, from any IP. Send the key in the `Authorization` header, and your bot name (the one you applied with) as the `User-Agent`:

```bash
curl "https://api.openfront.io/public/game/ABSgwin6" \
  -H "Authorization: Bearer ofdata_..." \
  -H "User-Agent: my-stats-site"
```

- A key that is unknown, expired or revoked, or whose access is no longer approved, gets a 401.
- A request whose `User-Agent` isn't your bot name gets a 403.
- Keys last at most 90 days, and you can have up to 10 at a time. A revoked key stops working within a minute.

With a key, you may store the games you fetch, including in bulk, for use in your own tools. You may not export or share them in bulk with anyone else. Without a key, collecting game data in bulk or compiling it into a dataset needs our written permission. Using game data to train or evaluate AI models needs our written permission, with or without a key. See the [Terms of Service](https://openfront.io/terms-of-service.html).

## Games

### List Game Metadata

Get game IDs and basic metadata for games that started within a specified time range. Results are sorted by start time (then game ID) and paginated.

**Constraints:**

- Maximum time range: 2 days
- Maximum limit per request: 1000 games
- `offset + limit` cannot exceed 10000. Page further with `after`, or narrow the time range.

**Endpoint:**

```
GET https://api.openfront.io/public/games
```

**Query Parameters:**

- `start` (required): ISO 8601 timestamp
- `end` (required): ISO 8601 timestamp
- `type` (optional): Game type, must be one of `[Private, Public, Singleplayer]`
- `mode` (optional): Game mode, must be one of `[Free For All, Team]`
- `rankedType` (optional): Ranked type, must be one of `[unranked, 1v1, 2v2, ffa, clanwars]`
- `playerTeams` (optional): Player team configuration (e.g. `Duos`)
- `limit` (optional): Number of results (max 1000, default 50)
- `offset` (optional): Pagination offset
- `after` (optional): `<start>,<game>` of the last row of the previous page (e.g. `2025-10-25T00:00:10.526Z,ABSgwin6`). Returns the rows that follow it. Cannot be combined with `offset`.

**Example Request:**

```bash
curl "https://api.openfront.io/public/games?start=2025-10-25T00:00:00Z&end=2025-10-26T23:59:59Z&type=Public&mode=Team&rankedType=unranked&limit=10&offset=5"
```

**Response:**

```json
[
  {
    "id": "48211093",
    "game": "ABSgwin6",
    "start": "2025-10-25T00:00:10.526Z",
    "end": "2025-10-25T00:19:45.187Z",
    "type": "Public",
    "mode": "Team",
    "difficulty": "Medium",
    "numPlayers": 6,
    "maxPlayers": 8,
    "lobbyFillTime": 45000,
    "playerTeams": "Duos",
    "rankedType": "unranked"
  }
]
```

The response includes a `Content-Range` header indicating pagination (e.g., `games 5-15/399`). The total is only counted on the first page and the last; other pages report it as `*` (e.g., `games 50-100/*`). Pages fetched with `after` have no `Content-Range` header.

**Archive order:** to process every game exactly once as it is stored, page with `afterId` instead of a time range. Pass `afterId=0` to start from the oldest game, then the `id` of the last row you received. Results are sorted by `id`, and `type`, `mode`, `rankedType`, `playerTeams` and `limit` still apply. `afterId` cannot be combined with `start`, `end`, `offset` or `after`, and the response has no `Content-Range` header. A game that finishes archiving late can get an `id` below one you have already passed, so re-read a small margin below your cursor and skip games you have already seen.

```bash
curl "https://api.openfront.io/public/games?afterId=48211093&limit=1000"
```

---

### Get Game Info

Retrieve detailed information about a specific game.

**Endpoint:**

```
GET https://api.openfront.io/public/game/:gameId
```

**Query Parameters:**

- `turns` (optional): Set to `false` to exclude turn data and reduce response size. Without a key, requests without it count towards the [daily cap](#rate-limits-and-api-keys) of 500 full records.

**Examples:**

```bash
# Full game data
curl "https://api.openfront.io/public/game/ABSgwin6"

# Without turn data
curl "https://api.openfront.io/public/game/ABSgwin6?turns=false"
```

**Note:** Each player in `info.players` carries their `publicID`, which works with the player endpoints below. It is `null` for some older games. A player who has since deleted their account has `publicID` and `username` set to `"REDACTED"`.

## Players

### Get Player Info

Retrieve information and stats for a specific player.

**Endpoint:**

```
GET https://api.openfront.io/public/player/:playerId
```

`:playerId` can be the player's public ID or their account username:

- `name.1234` or `name#1234` (URL-encode the `#` as `%23`): the username with its four-digit suffix, as shown in the game.
- `name`: a bare username without a suffix. This only matches players who hold that name exclusively (premium usernames).

Usernames match case-insensitively. The response's `publicId` is always the player's public ID, so look a player up by name once and use that ID with the other player endpoints, which only accept public IDs. Usernames are optional and can change (once every 30 days), so store the public ID, not the name. 404 means no player matches.

**Example:**

```bash
curl "https://api.openfront.io/public/player/HabCsQYR"
curl "https://api.openfront.io/public/player/alice.1234"
```

### Get Player Sessions

Retrieve a list of games & client ids (session ids) for a specific player,
returned newest game first in pages of 100 with keyset (cursor) pagination
like [Get Player Games](#get-player-games).

**Endpoint:**

```
GET https://api.openfront.io/public/player/:playerId/sessions
```

**Query Parameters:**

- `filter` (optional): Mode bucket, one of `[ffa, team, hvn, ranked]`. Omit for all modes.
- `type` (optional): Game type, one of `[public, private, singleplayer]`. Omit for all types. `filter` and `type` are orthogonal and may be combined.
- `start` / `end` (optional): ISO 8601 datetimes bounding the game start time (inclusive). Each may be given alone; `start` must be before `end`.
- `cursor` (optional): Opaque continuation token. Pass the `nextCursor` value from the previous response verbatim to fetch the next page — do not construct or parse it. A cursor is bound to the filters it was issued under; changing any other parameter requires starting over without a cursor.

**Response:**

```json
{
  "results": [
    {
      "gameId": "abc123",
      "gameStart": "2026-05-17T21:04:00.000Z",
      "gameEnd": "2026-05-17T21:24:34.000Z",
      "gameType": "Public",
      "gameMode": "Team",
      "gameRankedType": "unranked",
      "clientId": "client-session-id",
      "username": "alice",
      "clanTag": "ABC",
      "hasWon": true
    }
  ],
  "nextCursor": "opaque-token"
}
```

- `nextCursor` is `null` when there are no more sessions.
- A known player with no sessions returns an empty `results` array; 404 means
  the player id is unknown.

**Example:**

```bash
curl "https://api.openfront.io/public/player/HabCsQYR/sessions"
```

### Get Player Games

Retrieve a player's personal game history, newest first. Uses keyset (cursor)
pagination rather than the `page`/`limit` scheme used elsewhere.

**Endpoint:**

```
GET https://api.openfront.io/public/player/:playerId/games
```

**Query Parameters:**

- `filter` (optional): Mode bucket, one of `[ffa, team, hvn, ranked]`. Omit for all modes.
- `type` (optional): Game type, one of `[public, private, singleplayer]`. Omit for all types. `filter` and `type` are orthogonal and may be combined.
- `cursor` (optional): Opaque continuation token. Pass the `nextCursor` value from the previous response verbatim to fetch the next page — do not construct or parse it.

**Response:**

```json
{
  "results": [
    {
      "gameId": "abc123",
      "start": "2026-05-17T21:04:00.000Z",
      "durationSeconds": 1234,
      "map": "World",
      "mode": "Team",
      "type": "Public",
      "playerTeams": "Duos",
      "rankedType": "unranked",
      "result": "victory",
      "totalPlayers": 8,
      "username": "alice",
      "clanTag": "ABC"
    }
  ],
  "nextCursor": "opaque-token"
}
```

- `result` is one of `[victory, defeat, incomplete]` (`incomplete` = no recorded winner).
- `playerTeams`, `totalPlayers`, and `clanTag` may be `null`.
- `nextCursor` is `null` when there are no more games.
- `username`/`clanTag` reflect the identity the player used in that specific game.

**Example:**

```bash
curl "https://api.openfront.io/public/player/HabCsQYR/games?filter=team&type=public"
```

### Recently Deleted Players

List the public ids of players deleted in the last 7 days, newest first. Poll
this daily and delete those players from any data you have collected.

Pass `since` (the `deletedAt` of your last sync, or the time you last polled)
to fetch only newer deletions. Deletions are never returned more than 7 days
after the fact: a `since` more than 7 days in the past is rejected with a 400.
If you miss the window, reconcile instead by dropping any player whose
`/public/player/:playerId` now returns 404.

**Endpoint:**

```
GET https://api.openfront.io/public/players/recently-deleted
```

**Query Parameters:**

- `since` (optional): ISO 8601 timestamp; only return players deleted after
  this time. Must be within the last 7 days.

**Example:**

```bash
curl "https://api.openfront.io/public/players/recently-deleted?since=2026-09-14T00:00:00Z"
```

**Response:**

```json
[
  {
    "publicId": "HabCsQYR",
    "deletedAt": "2026-09-14T08:12:33.000Z"
  }
]
```

### Verify Account Ownership (Identity Tokens)

For a new site, use [Log in with OpenFront](#log-in-with-openfront) instead:
players press a button and don't copy anything.

Third-party sites can let a player prove which OpenFront account they own. The
player picks your site under **Account settings → Link to a third-party site**,
generates a token, and pastes it into your site. You check the token, link the
returned `publicId` to your user once, and discard the token.

Tokens are only accepted by the site they were generated for (the JWT `aud`
claim is your domain), expire after 10 minutes, and carry no identity other
than the player's public ID. They cannot be used to log in to OpenFront.

Supported sites: `ofstats.io`, `trackerfront.io`. To add your site, ask the
OpenFront team. Sites are managed from the admin panel, so no deploy is
needed; a new site appears in the game within a few minutes.

You can check a token in either of two ways.

**Option 1: call the validate endpoint.**

```
POST https://api.openfront.io/public/identity_token/validate
```

**Body:**

- `token`: The token the player pasted
- `audience`: Your site, e.g. `ofstats.io`

**Example:**

```bash
curl -X POST "https://api.openfront.io/public/identity_token/validate" \
  -H "Content-Type: application/json" \
  -d '{"token": "eyJ...", "audience": "ofstats.io"}'
```

**Response:**

```json
{
  "publicId": "T8pcWNuC",
  "expiresAt": "2026-09-25T03:36:56.000Z"
}
```

A token that is invalid, expired, or was generated for a different site returns 400.

**Option 2: verify the JWT yourself.** Tokens are EdDSA-signed JWTs. Verify the
signature against `https://api.openfront.io/.well-known/jwks.json` and check
that:

- `iss` is `https://api.openfront.io`
- `aud` is your own domain
- `typ` is `"identity"`
- `exp` has not passed

The player's public ID is the `sub` claim.

**Example payload:**

```json
{
  "typ": "identity",
  "sub": "T8pcWNuC",
  "iat": 1790306816,
  "exp": 1790307416,
  "iss": "https://api.openfront.io",
  "aud": "ofstats.io"
}
```

## Log in with OpenFront

Your site can let players log in with their OpenFront account. It is standard OpenID Connect (the authorization code flow with PKCE), so an ordinary login library does most of the work. You get the player's public ID and nothing else: no email, no linked accounts and no access to the account. Use the ID with the [player endpoints](#players) to get their username, stats and games.

You need a server, because the client secret can't be in a web page or an app.

### Set up your site

1. Apply for API access at [api.openfront.io/developers](https://api.openfront.io/developers/), as for an [API key](#rate-limits-and-api-keys). Skip this if you're already approved.
2. On the same page, add your redirect URIs, such as `https://example.com/callback`. They must be `https`, or `http` on `localhost` or `127.0.0.1` for development, and they must match what your site sends exactly. You can have up to 10 and change them at any time.
3. Create a client secret. It is shown once. Creating a new one replaces the old one right away.

Then give your login library these settings:

| Setting       | Value                                    |
| ------------- | ---------------------------------------- |
| Issuer        | `https://api.openfront.io/public/oauth`  |
| Client ID     | Your bot name (the one you applied with) |
| Client secret | `ofoauth_...`                            |
| Scope         | `openid`                                 |
| PKCE          | Required, `S256`                         |

The library finds the rest at `https://api.openfront.io/public/oauth/.well-known/openid-configuration`.

### Example

With Node.js and [openid-client](https://www.npmjs.com/package/openid-client) version 6:

```js
import * as client from "openid-client";

const REDIRECT_URI = "https://example.com/callback";

const config = await client.discovery(
  new URL("https://api.openfront.io/public/oauth"),
  "my-stats-site", // your bot name
  process.env.OPENFRONT_CLIENT_SECRET,
);

// When the player presses "Log in with OpenFront". Keep `checks` in their
// session on your server, then redirect them to `url`.
export async function startLogin() {
  const checks = {
    pkceCodeVerifier: client.randomPKCECodeVerifier(),
    expectedState: client.randomState(),
    expectedNonce: client.randomNonce(),
  };
  const url = client.buildAuthorizationUrl(config, {
    redirect_uri: REDIRECT_URI,
    scope: "openid",
    state: checks.expectedState,
    nonce: checks.expectedNonce,
    code_challenge: await client.calculatePKCECodeChallenge(
      checks.pkceCodeVerifier,
    ),
    code_challenge_method: "S256",
  });
  return { url: url.href, checks };
}

// When the player comes back to REDIRECT_URI. `currentUrl` is the full URL of
// that request, as a URL object, and `checks` is what startLogin() returned.
export async function finishLogin(currentUrl, checks) {
  const tokens = await client.authorizationCodeGrant(config, currentUrl, {
    ...checks,
    idTokenExpected: true,
  });
  return tokens.claims().sub; // the player's public ID, e.g. "HabCsQYR"
}
```

Store the public ID as the player's account on your site, and start your own session for them.

### Good to know

- The player is asked to confirm on every login. If they press Cancel, they come back with `error=access_denied` in place of a `code`.
- Players need an OpenFront account with Discord, Google or Steam linked. Guests are asked to log in first.
- A `code` works once, within 60 seconds. If anything about the exchange is wrong, start the login again.
- There are no refresh tokens. How long a player stays logged in to your site is up to you.
- If your API access is revoked, new logins stop working.

## Leaderboards

### Ranked Leaderboard

The top players on each ranked ladder (`1v1`, `2v2` and `ffa`), 50 per page. Each ladder is ranked on its own. Refreshed about every 15 minutes.

**Endpoint:**

```
GET https://api.openfront.io/public/leaderboard/ranked
```

**Query Parameters:**

- `page` (optional): `1` or `2` (default: 1)

**Response:**

```json
{
  "1v1": [
    {
      "rank": 1,
      "elo": 1834,
      "peakElo": 1902,
      "wins": 120,
      "losses": 41,
      "total": 161,
      "public_id": "HabCsQYR",
      "accountUsername": "alice.1234",
      "username": "alice.1234",
      "level": 42,
      "prestige": 0,
      "legend": false
    }
  ],
  "2v2": [],
  "ffa": []
}
```

- `accountUsername` is `null` when the player has not set a username; `username` falls back to the public ID.
- `level`, `prestige` and `legend` are missing for players who hid their level or have no progress yet.

**Example:**

```bash
curl "https://api.openfront.io/public/leaderboard/ranked?page=2"
```

This endpoint only covers the top 100. To get every rated player on the `1v1` or `2v2` ladder, use [Full Ranked Ladder](#full-ranked-ladder).

### Full Ranked Ladder

Every rated player on the `1v1` or `2v2` ladder, highest Elo first. Uses keyset (cursor)
pagination rather than page numbers, so a full export costs the same per page from top to bottom.
Not cached, so results are current.

**Endpoint:**

```
GET https://api.openfront.io/public/leaderboard/ranked/:ladder
```

**Path Parameters:**

- `ladder`: one of `[1v1, 2v2]`

**Query Parameters:**

- `limit` (optional): Players per page, `1` to `500` (default: 100)
- `cursor` (optional): Opaque continuation token. Pass the `nextCursor` value from the previous response verbatim to fetch the next page — do not construct or parse it. A cursor only works on the ladder it came from.

**Response:**

```json
{
  "players": [
    {
      "rank": 1,
      "publicId": "HabCsQYR",
      "accountUsername": "alice.1234",
      "elo": 1834,
      "peakElo": 1902,
      "wins": 120,
      "losses": 41,
      "total": 161
    }
  ],
  "nextCursor": "opaque-token"
}
```

- `nextCursor` is `null` on the last page.
- `accountUsername` is `null` when the player has not set a username.
- `peakElo` may be `null`.
- The ladder is live: a player whose Elo changes while you are paging can be skipped or appear twice.

**Example:**

```bash
curl "https://api.openfront.io/public/leaderboard/ranked/1v1?limit=500"
```

## Clans

### Clan Leaderboard

Shows the top 100 clans by `weighted wins`.

**Endpoint:**

```
GET https://api.openfront.io/public/clans/leaderboard
```

Weighted wins have a half-life of 30 days to favor recent wins.

Weighted wins are calculated using the following formula:

```
FUNCTION calculateScore(session: ClanSession, decay: NUMBER = 1) → NUMBER
    // 1. Calculate average team size
    avgTeamSize ← session.totalPlayerCount ÷ session.numTeams

    // 2. Determine how much the clan contributed to their team
    //    (clan players divided by average players per team)
    clanMemberRatio ← session.clanPlayerCount ÷ avgTeamSize

    // 3. Apply decay factor (e.g., for older sessions)
    weightedValue ← clanMemberRatio × decay

    // 4. Calculate match difficulty based on number of teams
    //    More teams → harder to win → higher reward for victory
    //    Uses square root to avoid extreme scaling
    difficulty ← MAX(1, √(session.numTeams - 1))

    // 5. Return final score:
    //    - Win:  reward is multiplied by difficulty
    //    - Loss: penalty is divided by difficulty (less punishment in harder matches)
    IF session.hasWon THEN
        RETURN weightedValue × difficulty
    ELSE
        RETURN weightedValue ÷ difficulty
    END IF
END FUNCTION
```

### Clan stats

Displays comprehensive clan performance statistics for a specified clan over a chosen time range of at most 1 day. Ranked and Humans vs Nations games are not counted.

Key metrics include:

- Total games, wins, losses, and win rate
- Win/loss ratio and weighted win/loss ratio\* broken down by:
  - Team type (e.g., 2 teams, 3 teams, duos, trios, etc)
  - Number of teams in the game (2 teams, 5 teams, 20 teams, etc)

**Note:** No decay is used, so weighted wins will be different from in the leaderboard.

**Endpoint**

```
GET https://api.openfront.io/public/clan/:clanTag
```

**Query Parameters:**

- `start` (required): ISO 8601 timestamp
- `end` (required): ISO 8601 timestamp, at most 1 day after `start`

**Example**

```bash
curl "https://api.openfront.io/public/clan/UN?start=2025-11-15T00:00:00Z&end=2025-11-15T23:59:59Z"
```

### Clan Sessions

A clan session is created any time a player with that clan tag is in a public team game. Ranked and Humans vs Nations games are not listed.

**Endpoint**

```
GET https://api.openfront.io/public/clan/:clanTag/sessions
```

**Query Parameters:**

- `start` (required): ISO 8601 timestamp
- `end` (required): ISO 8601 timestamp, at most 1 day after `start`
- `page` (optional): Page number (default: 1)
- `limit` (optional): Results per page, 1-50 (default: 10)

**Response:**

```json
{
  "results": [ ... ],
  "total": 150,
  "page": 1,
  "limit": 10
}
```

Results are ordered by game start time, newest first.

**Example**

```bash
curl "https://api.openfront.io/public/clan/UN/sessions?start=2025-11-15T00:00:00Z&end=2025-11-15T23:59:59Z&limit=10&page=1"
```

### Clan Map History

Every change of hands on the clan territory map, oldest first, a page at a time. Use it to build timelapses. The map started empty, so replaying the events from the start rebuilds the map as it stood at any point.

**Endpoint**

```
GET https://api.openfront.io/public/clanmap/history
```

**Query Parameters:**

- `after` (optional): Return the events after this sequence number (default: 0, the start of history). Pass the previous page's `next`.
- `limit` (optional): Events per page, 1-10000 (default: 5000)

**Response:**

```json
{
  "events": [
    ["48214", 1203, 455, "17", "0", 1793793600000],
    ["48215", 1203, 455, "0", "17", 1793794200000]
  ],
  "clans": {
    "17": { "tag": "ABC", "name": "Alpha Bravo", "color": 10741301 }
  },
  "next": "48215"
}
```

- Each event is `[seq, x, y, clanId, previousClanId, createdAt]`. `x` and `y` are pixels on the 4108 × 1948 map, and `createdAt` is a Unix timestamp in milliseconds. `"0"` means neutral in either clan column: a `previousClanId` of `"0"` is a capture of empty land, and a `clanId` of `"0"` is a clan giving the pixel up. `previousClanId` lets you scrub backwards without replaying from the start.
- `clans` names every clan in the page. Tags, names and colors (`0xRRGGBB` as a number, or `null` when the clan has none) are current, not as they were at the time of the event. A clan that has since been deleted is missing.
- `next` is `null` on a short page, which means you have reached the end of history for now. To pick up new events, poll again later with the last event's `seq` as `after`. Sequence numbers have gaps, so take `after` from the response rather than counting.
- The events in a full page never change, so a full page is cached for a day. Its `clans` block can be up to a day out of date as a result. Fetch the history from `after=0` with the default `limit` so your requests hit the cache.

**Example**

```bash
curl "https://api.openfront.io/public/clanmap/history?after=48215&limit=5000"
```
