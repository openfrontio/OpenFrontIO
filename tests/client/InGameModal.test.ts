import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/GamePortal", () => ({
  gamePortal: { gameplayStop: vi.fn(), gameplayStart: vi.fn() },
}));

import { showInGameConfirm } from "../../src/client/InGameModal";

describe("showInGameConfirm", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("closes as cancelled when its signal aborts", async () => {
    const asking = new AbortController();
    const answer = showInGameConfirm("Leave?", undefined, asking.signal);
    expect(document.querySelector("confirm-dialog")).not.toBeNull();
    asking.abort();
    await expect(answer).resolves.toBe(false);
    expect(document.querySelector("confirm-dialog")).toBeNull();
  });

  it("doesn't open for a signal that already aborted", async () => {
    const asking = new AbortController();
    asking.abort();
    await expect(
      showInGameConfirm("Leave?", undefined, asking.signal),
    ).resolves.toBe(false);
    expect(document.querySelector("confirm-dialog")).toBeNull();
  });

  it("answers once: a later abort changes nothing", async () => {
    const asking = new AbortController();
    const answer = showInGameConfirm("Leave?", undefined, asking.signal);
    document
      .querySelector("confirm-dialog")!
      .dispatchEvent(new CustomEvent("confirm"));
    asking.abort();
    await expect(answer).resolves.toBe(true);
  });
});
