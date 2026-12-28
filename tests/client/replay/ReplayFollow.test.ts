import { describe, expect, it } from "vitest";
import { replayViewerHref } from "../../../src/client/replay/ReplayEntry";
import {
  followClientID,
  followParam,
  followingUrl,
  pickFocus,
} from "../../../src/client/replay/ReplayFollow";
import {
  parseReplayViewerFollow,
  parseReplayViewerHash,
} from "../../../src/client/replay/ReplayViewerRoute";

// Every id here is made up.

describe("the game link's player to follow", () => {
  it("reads ?player=, in any case, and nothing else", () => {
    expect(followParam("?player=SYNTHPUBLIC1")).toBe("SYNTHPUBLIC1");
    expect(followParam("?Player=SYNTHPUBLIC1")).toBe("SYNTHPUBLIC1");
    expect(followParam("?classic-replay=abcd1234")).toBeNull();
    expect(followParam("")).toBeNull();
    // Not a public id: ignored rather than half-used.
    expect(followParam("?player=%3Cscript%3E")).toBeNull();
  });

  it("is kept as ?player= on a link that should keep following", () => {
    const shell = "https://replay.example.com/abcd1234";
    expect(followingUrl(shell, "?player=SYNTHPUBLIC1")).toBe(
      `${shell}?player=SYNTHPUBLIC1`,
    );
    expect(followingUrl(shell, "")).toBe(shell);
    // With the moment to open at, so another build's shell opens there too.
    expect(
      followingUrl(shell, "?player=SYNTHPUBLIC1&turn=1420&tile=77&x=1"),
    ).toBe(`${shell}?player=SYNTHPUBLIC1&turn=1420&tile=77`);
    // Anything that isn't a public id is dropped, never carried along.
    expect(followingUrl(shell, "?player=javascript:alert(1)")).toBe(shell);
    expect(followingUrl(shell, "?player=%3Cscript%3E")).toBe(shell);
  });

  it("goes along with a moment the caller has, not the query's", () => {
    const url = "https://replay.openfront.dev/abcd1234";
    expect(followingUrl(url, "?player=SYNTH1", { turn: 1420, tile: 77 })).toBe(
      `${url}?player=SYNTH1&turn=1420&tile=77`,
    );
    expect(followingUrl(url, "?turn=5", null)).toBe(url);
  });

  it("is matched to their client id in the record as the API served it", () => {
    const raw = {
      info: {
        players: [
          { clientID: "aaaa1111", publicID: "SYNTHPUBLIC0" },
          { clientID: "bbbb2222", publicID: "SYNTHPUBLIC1" },
        ],
      },
    };
    expect(followClientID(raw, "SYNTHPUBLIC1")).toBe("bbbb2222");
    expect(followClientID(raw, "SYNTHNOBODY")).toBeNull();
    expect(followClientID(raw, null)).toBeNull();
    expect(followClientID({}, "SYNTHPUBLIC1")).toBeNull();
  });

  it("never matches the id every deleted account shares", () => {
    const raw = {
      info: {
        players: [
          { clientID: "aaaa1111", publicID: "SYNTHPUBLIC0" },
          { clientID: "bbbb2222", publicID: "REDACTED" },
        ],
      },
    };
    expect(followClientID(raw, "REDACTED")).toBeNull();
  });
});

describe("the viewer's hash", () => {
  it("opens the game with or without a player to follow", () => {
    expect(parseReplayViewerHash("#replay-viewer=abcd1234")).toBe("abcd1234");
    expect(
      parseReplayViewerHash("#replay-viewer=abcd1234&follow=bbbb2222"),
    ).toBe("abcd1234");
    expect(parseReplayViewerFollow("#replay-viewer=abcd1234")).toBeNull();
    expect(
      parseReplayViewerFollow("#replay-viewer=abcd1234&follow=bbbb2222"),
    ).toBe("bbbb2222");
  });

  it("stays strict about the game and the client id", () => {
    expect(parseReplayViewerHash("#replay-viewer=abc")).toBeNull();
    expect(
      parseReplayViewerHash("#replay-viewer=abc&follow=bbbb2222"),
    ).toBeNull();
    expect(
      parseReplayViewerFollow("#replay-viewer=abcd1234&follow=no!"),
    ).toBeNull();
    expect(
      parseReplayViewerFollow("#other=abcd1234&follow=bbbb2222"),
    ).toBeNull();
  });

  it("is written with the player to follow when there is one", () => {
    expect(replayViewerHref("abcd1234")).toMatch(/#replay-viewer=abcd1234$/);
    expect(replayViewerHref("abcd1234", "bbbb2222")).toMatch(
      /#replay-viewer=abcd1234&follow=bbbb2222$/,
    );
  });
});

describe("who the viewer follows", () => {
  const player = (clientID: string | null, human: boolean) => ({
    clientID: () => clientID,
    human,
  });
  const players = [
    player(null, false),
    player("aaaa1111", true),
    player("bbbb2222", true),
  ];
  const isHuman = (p: { human: boolean }) => p.human;

  it("follows the player the link named", () => {
    expect(pickFocus(players, "bbbb2222", isHuman)).toBe(players[2]);
  });

  it("falls back to the first human when the named player isn't there", () => {
    expect(pickFocus(players, "cccc3333", isHuman)).toBe(players[1]);
    expect(pickFocus(players, null, isHuman)).toBe(players[1]);
  });
});
