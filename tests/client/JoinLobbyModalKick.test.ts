import { beforeEach, describe, expect, it, vi } from "vitest";
import { showInGameConfirm } from "../../src/client/InGameModal";
import { JoinLobbyModal } from "../../src/client/JoinLobbyModal";

vi.mock("../../src/client/InGameModal", () => ({
  showInGameConfirm: vi.fn(),
  showInGameAlert: vi.fn(),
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

  it("sends nothing when the confirm is cancelled", async () => {
    vi.mocked(showInGameConfirm).mockResolvedValue(false);

    await modal.kickPlayer("cAbc1234");

    expect(kicked).not.toHaveBeenCalled();
  });
});
