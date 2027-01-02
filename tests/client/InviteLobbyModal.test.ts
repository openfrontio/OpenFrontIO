import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  getUserMeMock,
  fetchFriendsMock,
  fetchClanMembersMock,
  sendLobbyInviteMock,
  lastUserMeResponseMock,
  desktopPresenceMock,
} = vi.hoisted(() => ({
  getUserMeMock: vi.fn(),
  fetchFriendsMock: vi.fn(),
  fetchClanMembersMock: vi.fn(),
  sendLobbyInviteMock: vi.fn(),
  lastUserMeResponseMock: vi.fn(),
  desktopPresenceMock: {
    isAvailable: vi.fn(() => false),
    openInviteDialog: vi.fn(async () => true),
  },
}));

vi.mock("../../src/client/Api", () => ({
  getUserMe: getUserMeMock,
}));

vi.mock("../../src/client/FriendsApi", () => ({
  fetchFriends: fetchFriendsMock,
}));

vi.mock("../../src/client/ClanApi", () => ({
  fetchClanMembers: fetchClanMembersMock,
}));

vi.mock("../../src/client/LobbyInviteApi", () => ({
  sendLobbyInvite: sendLobbyInviteMock,
}));

vi.mock("../../src/client/UserMeBroadcast", () => ({
  lastUserMeResponse: lastUserMeResponseMock,
}));

vi.mock("../../src/client/DesktopPresence", () => ({
  desktopPresence: desktopPresenceMock,
}));

vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));

import "../../src/client/components/InviteLobbyModal";
import type { InviteLobbyModal } from "../../src/client/components/InviteLobbyModal";

async function settle(el: InviteLobbyModal): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await el.updateComplete;
  await Promise.resolve();
  await el.updateComplete;
}

describe("InviteLobbyModal (/social v1)", () => {
  let modal: InviteLobbyModal;

  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = "";
    lastUserMeResponseMock.mockReturnValue({
      response: {
        player: {
          publicId: "pubMe001",
          username: "Me.0001",
          clans: [{ tag: "CLAN", name: "Test Clan" }],
        },
      },
    });
    fetchFriendsMock.mockResolvedValue({
      results: [
        { publicId: "pubBob01", username: "Bob.1111" },
        { publicId: "pubJim02", username: "Jim.2222" },
      ],
      total: 2,
    });
    fetchClanMembersMock.mockResolvedValue({
      results: [
        { publicId: "pubBel03", username: "Belle.3333" },
        { publicId: "pubMe001", username: "Me.0001" },
      ],
      total: 2,
    });
    modal = document.createElement("invite-lobby-modal") as InviteLobbyModal;
    document.body.appendChild(modal);
  });

  afterEach(() => {
    modal.remove();
  });

  it("loads friends and clan members (excluding self) and filters with fuzzy search", async () => {
    modal.open({ lobbyId: "AbCd1234" });
    await settle(modal);

    expect(modal.textContent).toContain("Bob");
    expect(modal.textContent).toContain("Jim");
    expect(modal.textContent).toContain("Belle");
    expect(modal.textContent).not.toContain("Me.0001");

    const input = modal.querySelector<HTMLInputElement>("input[type='text']")!;
    input.value = "pubBel";
    input.dispatchEvent(new Event("input"));
    await settle(modal);

    expect(modal.textContent).toContain("Belle");
    expect(modal.textContent).not.toContain("Bob");
  });

  it("sends invites via sendLobbyInvite(lobbyId, targetPublicId) and marks Invited", async () => {
    sendLobbyInviteMock.mockResolvedValueOnce({
      ok: true,
      status: "already_sent",
    });

    modal.open({ lobbyId: "AbCd1234" });
    await settle(modal);

    const inviteButtons = Array.from(modal.querySelectorAll("button")).filter(
      (b) => b.textContent?.trim() === "invite_modal.invite",
    );
    expect(inviteButtons.length).toBeGreaterThan(0);

    inviteButtons[0].click();
    await settle(modal);

    expect(sendLobbyInviteMock).toHaveBeenCalledWith("AbCd1234", "pubBob01");
    expect(modal.textContent).toContain("invite_modal.invited");
  });

  it("disables the button on 429 cooldown without showing Invited", async () => {
    sendLobbyInviteMock.mockResolvedValueOnce({
      ok: false,
      retryAfterSeconds: 15,
      retryAfterMs: 15_000,
    });

    modal.open({ lobbyId: "AbCd1234" });
    await settle(modal);

    const inviteButtons = Array.from(modal.querySelectorAll("button")).filter(
      (b) => b.textContent?.trim() === "invite_modal.invite",
    );
    inviteButtons[0].click();
    await settle(modal);

    expect(modal.textContent).not.toContain("invite_modal.invited");
    const updatedButtons = Array.from(modal.querySelectorAll("button")).filter(
      (b) => b.textContent?.trim() === "invite_modal.invite",
    );
    expect(updatedButtons[0].disabled).toBe(true);
  });

  it("closes without sending when isStillInLobby becomes false or session is cleared", async () => {
    let inLobby = true;
    modal.open({ lobbyId: "AbCd1234", isStillInLobby: () => inLobby });
    await settle(modal);

    inLobby = false;
    const inviteButtons = Array.from(modal.querySelectorAll("button")).filter(
      (b) => b.textContent?.trim() === "invite_modal.invite",
    );
    inviteButtons[0].click();
    await settle(modal);

    expect(sendLobbyInviteMock).not.toHaveBeenCalled();
    expect(modal.isOpen()).toBe(false);

    modal.open({ lobbyId: "AbCd1234" });
    await settle(modal);
    expect(modal.isOpen()).toBe(true);
    document.dispatchEvent(new CustomEvent("session-cleared"));
    await settle(modal);
    expect(modal.isOpen()).toBe(false);
  });

  it("shows an In lobby badge instead of an invite button for players already in the lobby", async () => {
    const modal = document.createElement(
      "invite-lobby-modal",
    ) as InviteLobbyModal;
    document.body.appendChild(modal);

    modal.open({
      lobbyId: "AbCd1234",
      getInLobbyUsernames: () => new Set(["bob.1111"]),
    });
    await settle(modal);

    expect(modal.textContent).toContain("invite_modal.in_lobby");
    const inviteButtons = Array.from(modal.querySelectorAll("button")).filter(
      (b) => b.textContent?.trim() === "invite_modal.invite",
    );
    expect(inviteButtons).toHaveLength(2);
  });

  it("clears stale roster on session-reauth and reloads only after userMeResponse arrives", async () => {
    modal.open({ lobbyId: "AbCd1234" });
    await settle(modal);
    expect(modal.textContent).toContain("Bob");
    fetchFriendsMock.mockClear();
    fetchClanMembersMock.mockClear();
    getUserMeMock.mockClear();

    // Trigger reauth: stale roster is cleared and no immediate fetch happens.
    document.dispatchEvent(new CustomEvent("session-reauth"));
    await settle(modal);
    expect(modal.textContent).not.toContain("Bob");
    expect(getUserMeMock).not.toHaveBeenCalled();
    expect(fetchFriendsMock).not.toHaveBeenCalled();

    // Reopening while awaiting the new profile stays in loading without fetching.
    modal.close();
    modal.open({ lobbyId: "AbCd1234" });
    await settle(modal);
    expect(fetchFriendsMock).not.toHaveBeenCalled();

    // New account profile arrives via userMeResponse -> reload with new account.
    fetchFriendsMock.mockResolvedValueOnce({
      results: [{ publicId: "pubNew01", username: "Alice.9999" }],
      total: 1,
    });
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: {
          player: {
            publicId: "pubOther",
            username: "Other.0002",
            clans: [],
          },
        },
      }),
    );
    await settle(modal);
    expect(fetchFriendsMock).toHaveBeenCalledTimes(1);
    expect(modal.textContent).toContain("Alice");
    expect(modal.textContent).not.toContain("Bob");
  });

  it("handles two session-reauth events with one intervening userMeResponse", async () => {
    modal.open({ lobbyId: "AbCd1234" });
    await settle(modal);
    fetchFriendsMock.mockClear();

    // First reauth + first userMeResponse
    document.dispatchEvent(new CustomEvent("session-reauth"));
    fetchFriendsMock.mockResolvedValueOnce({
      results: [{ publicId: "pubFirst", username: "First.1111" }],
      total: 1,
    });
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: {
          player: {
            publicId: "pubAcct1",
            username: "Acct1.0001",
            clans: [],
          },
        },
      }),
    );
    await settle(modal);
    expect(modal.textContent).toContain("First");

    // Second reauth clears roster and waits again without fetching
    document.dispatchEvent(new CustomEvent("session-reauth"));
    await settle(modal);
    expect(modal.textContent).not.toContain("First");
    expect(fetchFriendsMock).toHaveBeenCalledTimes(1);

    // Second userMeResponse (e.g. from portal sign-in) resolves the wait
    fetchFriendsMock.mockResolvedValueOnce({
      results: [{ publicId: "pubSecond", username: "Second.2222" }],
      total: 1,
    });
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: {
          player: {
            publicId: "pubAcct2",
            username: "Acct2.0002",
            clans: [],
          },
        },
      }),
    );
    await settle(modal);
    expect(fetchFriendsMock).toHaveBeenCalledTimes(2);
    expect(modal.textContent).toContain("Second");
    expect(modal.textContent).not.toContain("First");
  });
});
