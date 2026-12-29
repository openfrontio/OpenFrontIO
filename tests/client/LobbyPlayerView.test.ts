import { GameMode } from "@openfront/engine-api/game/GameTypes";
import type { ClientInfo } from "@openfront/shared/WireSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Api", () => ({ getUserMe: async () => false }));
vi.mock("../../src/client/Translate", async (orig) => {
  const en = (await import("../../resources/lang/en.json")).default as any;
  return {
    ...(await orig<typeof import("../../src/client/Translate")>()),
    translateText: (key: string) =>
      key.split(".").reduce((o: any, k) => o?.[k], en) ?? key,
  };
});

import "../../src/client/components/LobbyPlayerView";
import type { LobbyTeamView } from "../../src/client/components/LobbyPlayerView";
import { UserSettings } from "../../src/client/UserSettings";

// The lobby list shows a staff member's tag in place of their clan tag. The
// server leaves `staff` off anonymized entries; while the viewer anonymizes
// other players' names locally, it is withheld here too.

const client = (id: string, extra: Partial<ClientInfo> = {}): ClientInfo => ({
  clientID: id,
  username: id,
  clanTag: null,
  ...extra,
});

async function mount(clients: ClientInfo[], currentClientID = "me") {
  const view = document.createElement("lobby-player-view") as LobbyTeamView;
  view.gameMode = GameMode.FFA;
  Object.assign(view, { clients, currentClientID });
  document.body.append(view);
  await view.updateComplete;
  return view;
}

const tagOf = (view: LobbyTeamView, name: string) =>
  Array.from(view.querySelectorAll<HTMLElement>(".player-tag")).find((t) =>
    t.textContent?.includes(name),
  )!;

describe("lobby list: staff tag", () => {
  let anonymous = false;
  beforeEach(() => {
    anonymous = false;
    vi.spyOn(UserSettings.prototype, "anonymousNames").mockImplementation(
      () => anonymous,
    );
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("shows [CM] in place of the clan tag", async () => {
    const view = await mount([
      client("me"),
      client("cara", { clanTag: "ABC", staff: "admin" }),
    ]);
    const tag = tagOf(view, "cara");
    const staff = tag.querySelector<HTMLElement>("[data-staff-tag]");
    expect(staff?.textContent).toBe("[CM]");
    expect(tag.textContent).not.toContain("[ABC]");
  });

  it("keeps the clan tag for a player who isn't staff", async () => {
    const view = await mount([client("me"), client("amy", { clanTag: "ABC" })]);
    const tag = tagOf(view, "amy");
    expect(tag.querySelector("[data-staff-tag]")).toBeNull();
    expect(tag.textContent).toContain("[ABC] amy");
  });

  it("shows no staff tag while anonymizing other players", async () => {
    anonymous = true;
    const view = await mount([
      client("me"),
      client("cara", { clanTag: "ABC", staff: "admin" }),
    ]);
    expect(view.querySelector("[data-staff-tag]")).toBeNull();
    expect(view.textContent).not.toContain("CM");
  });

  it("still shows your own staff tag while anonymizing others", async () => {
    anonymous = true;
    const view = await mount([client("me", { staff: "mod" })]);
    expect(view.querySelector("[data-staff-tag]")?.textContent).toBe("[MOD]");
  });
});
