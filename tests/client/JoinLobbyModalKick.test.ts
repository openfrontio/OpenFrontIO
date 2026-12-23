import { beforeEach, describe, expect, it, vi } from "vitest";
import { showInGameConfirm } from "../../src/client/InGameModal";
import { JoinLobbyModal } from "../../src/client/JoinLobbyModal";

vi.mock("../../src/client/InGameModal", () => ({
  showInGameConfirm: vi.fn(),
  showInGameAlert: vi.fn(),
}));

vi.mock("../../src/client/Utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Utils")>()),
  translateText: (key: string, params?: Record<string, string>) =>
    params?.name ? `${key}:${params.name}` : key,
}));

describe("JoinLobbyModal staff kick", () => {
  let modal: any;
  let kicked: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    modal = new JoinLobbyModal();
    modal.players = [{ clientID: "cAbc1234", username: "Target" }];
    kicked = vi.fn();
    modal.addEventListener("kick-player", kicked);
  });

  it("sends kick-player once confirmed", async () => {
    vi.mocked(showInGameConfirm).mockResolvedValue(true);

    await modal.kickPlayer("cAbc1234");

    expect(kicked).toHaveBeenCalledOnce();
    expect((kicked.mock.calls[0][0] as CustomEvent).detail).toEqual({
      target: "cAbc1234",
    });
  });

  it("names the player as the roster shows them (anonymised names)", async () => {
    vi.mocked(showInGameConfirm).mockResolvedValue(false);

    await modal.kickPlayer("cAbc1234", "AnonHarbor2");

    const message = vi.mocked(showInGameConfirm).mock.lastCall![0];
    expect(message).toContain("AnonHarbor2");
    expect(message).not.toContain("Target");
  });

  it("sends nothing when the confirm is cancelled", async () => {
    vi.mocked(showInGameConfirm).mockResolvedValue(false);

    await modal.kickPlayer("cAbc1234");

    expect(kicked).not.toHaveBeenCalled();
  });
});
