import { Duos, GameMode } from "@openfront/engine-api/game/GameTypes";
import type { ClientInfo } from "@openfront/shared/WireSchemas";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../../src/client/components/LobbyPlayerView";
import type { LobbyTeamView } from "../../../src/client/components/LobbyPlayerView";
import { UserSettings } from "../../../src/client/UserSettings";
import { translateText } from "../../../src/client/Utils";

function client(
  clientID: string,
  overrides: Partial<ClientInfo> = {},
): ClientInfo {
  return {
    clientID,
    username: clientID,
    clanTag: null,
    ...overrides,
  };
}

async function mount(
  props: Partial<LobbyTeamView> & { clients: ClientInfo[] },
): Promise<LobbyTeamView> {
  const view = document.createElement("lobby-player-view") as LobbyTeamView;
  view.gameMode = GameMode.FFA;
  Object.assign(view, props);
  document.body.append(view);
  await view.updateComplete;
  return view;
}

function markedPlayers(view: LobbyTeamView): string[] {
  return Array.from(view.querySelectorAll(".lobby-friend-badge")).map(
    (badge) => {
      const row = badge.closest(".player-tag, div");
      if (row === null) return "";

      const clone = row.cloneNode(true) as HTMLElement;
      clone.querySelectorAll("svg").forEach((svg) => svg.remove());
      return clone.textContent?.trim() ?? "";
    },
  );
}

describe("lobby friend marker", () => {
  beforeEach(() => {
    localStorage.clear();
    (
      UserSettings as unknown as { cache: Map<string, string | null> }
    ).cache.clear();
    document.body.replaceChildren();
  });

  it("marks the players on the viewer's friends list", async () => {
    const view = await mount({
      currentClientID: "me",
      myFriends: ["pal"],
      clients: [client("me"), client("pal"), client("stranger")],
    });

    expect(markedPlayers(view)).toEqual(["pal"]);
  });

  it("does not mark the viewer themselves", async () => {
    const view = await mount({
      currentClientID: "me",
      myFriends: ["me", "pal"],
      clients: [client("me"), client("pal")],
    });

    expect(markedPlayers(view)).toEqual(["pal"]);
  });

  it("marks friends in both team-mode lists", async () => {
    const view = await mount({
      gameMode: GameMode.Team,
      teamCount: 2,
      currentClientID: "me",
      myFriends: ["pal"],
      clients: [client("me"), client("pal")],
    });

    expect(view.querySelectorAll(".lobby-friend-badge").length).toBe(2);
    expect(markedPlayers(view)).toEqual(["pal", "pal"]);
  });

  it("withholds the marker when the viewer anonymizes names", async () => {
    new UserSettings().toggleRandomName();

    const view = await mount({
      currentClientID: "me",
      myFriends: ["pal"],
      clients: [client("me"), client("pal")],
    });

    expect(markedPlayers(view)).toEqual([]);
  });

  it("renders markers when the server delivers myFriends in an anonymizeNames lobby (nameReveals viewer)", async () => {
    const view = await mount({
      currentClientID: "me",
      anonymizeNames: true,
      myFriends: ["pal"],
      clients: [client("me"), client("pal")],
    });

    expect(markedPlayers(view)).toEqual(["pal"]);

    // Non-revealed viewers receive no myFriends from the server.
    view.myFriends = [];
    await view.updateComplete;
    expect(markedPlayers(view)).toEqual([]);
  });

  it("keeps matchmade Duos teammates pinned to teamIndex >= 2 together when anonymizeNames is true", async () => {
    const view = await mount({
      gameMode: GameMode.Team,
      teamCount: Duos,
      nationCount: 0,
      anonymizeNames: true,
      currentClientID: "p1",
      clients: [
        client("p1", { teamIndex: 2 }),
        client("p2", { teamIndex: 2 }),
        client("unpinned"),
      ],
    });

    const cards = Array.from(view.querySelectorAll(".bg-gray-800.rounded-xl"));
    const populated = cards
      .map((card) =>
        Array.from(card.querySelectorAll("span.truncate.text-white")).map(
          (el) => el.textContent?.trim() ?? "",
        ),
      )
      .filter((names) => names.length > 0);
    // Pinned teammates stay together on teamIndex 2, and unpinned players remain seated.
    expect(populated).toContainEqual(["p1", "p2"]);
    expect(populated.flat()).toContain("unpinned");
  });

  it("recomputes when clients or myFriends changes", async () => {
    const view = await mount({
      currentClientID: "me",
      myFriends: ["pal"],
      clients: [client("me"), client("pal"), client("buddy")],
    });
    expect(markedPlayers(view)).toEqual(["pal"]);

    view.myFriends = ["pal", "buddy"];
    await view.updateComplete;
    expect(markedPlayers(view)).toEqual(["pal", "buddy"]);

    view.clients = [client("me"), client("pal")];
    await view.updateComplete;
    expect(markedPlayers(view)).toEqual(["pal"]);

    view.anonymizeNames = true;
    view.myFriends = [];
    await view.updateComplete;
    expect(markedPlayers(view)).toEqual([]);

    view.anonymizeNames = false;
    await view.updateComplete;
    expect(markedPlayers(view)).toEqual([]);
  });

  it("hides client-guessed team cards in non-matchmade anonymized Team lobbies while keeping player controls and spectators", async () => {
    const onKick = vi.fn();
    const onReveal = vi.fn();
    const view = await mount({
      gameMode: GameMode.Team,
      teamCount: 2,
      nationCount: 0,
      anonymizeNames: true,
      lobbyCreatorClientID: "host",
      currentClientID: "host",
      nameReveals: ["host"],
      onKickPlayer: onKick,
      onToggleNameReveal: onReveal,
      clients: [
        client("host", { clanTag: "AAA" }),
        client("p2"),
        client("spec", { spectator: true }),
      ],
    });

    // Placeholder under Assigned Teams is shown, and no client-guessed Red/Blue team cards appear.
    expect(view.textContent).toContain(
      translateText("host_modal.assigned_teams"),
    );
    expect(view.textContent).toContain(
      translateText("host_modal.teams_hidden_anonymized"),
    );
    expect(view.querySelectorAll(".bg-gray-800.rounded-xl").length).toBe(0);

    // Host badge, reveal toggles, kick button, and spectators remain accessible.
    expect(view.textContent).toContain(
      `(${translateText("host_modal.host_badge")})`,
    );
    const kickBtn = view.querySelector<HTMLButtonElement>(".remove-player-btn");
    expect(kickBtn).not.toBeNull();
    kickBtn?.click();
    expect(onKick).toHaveBeenCalledWith("p2", expect.any(String));

    const revealButtons = view.querySelectorAll<HTMLButtonElement>(
      `div.break-words button[title="${translateText("host_modal.toggle_name_reveal")}"]`,
    );
    expect(revealButtons.length).toBe(2);
    expect(view.textContent).toContain("spec");
  });
});
