import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));

const activateXpBooster = vi.fn();
vi.mock("../../src/client/XpBoostersApi", async (importActual) => ({
  ...(await importActual<typeof import("../../src/client/XpBoostersApi")>()),
  activateXpBooster: (id: string) => activateXpBooster(id),
}));

const broadcastFreshUserMe = vi.fn(async () => false);
vi.mock("../../src/client/Cosmetics", () => ({
  broadcastFreshUserMe: () => broadcastFreshUserMe(),
}));

import type { XpBooster } from "@openfront/shared/ApiSchemas";
import { InventoryBoosters } from "../../src/client/components/inventory/InventoryBoosters";

if (!customElements.get("inventory-boosters")) {
  customElements.define("inventory-boosters", InventoryBoosters);
}

function booster(
  id: string,
  chargesTotal: number,
  state: XpBooster["state"],
  chargesLeft = chargesTotal,
): XpBooster {
  return {
    id,
    kind: "xp",
    multiplierPermille: 2000,
    chargesTotal,
    chargesLeft,
    state,
    source: "steam_dlc",
    grantedAt: 0,
    activatedAt: state === "active" ? 1 : null,
  };
}

async function mount(boosters: XpBooster[] | undefined) {
  const el = new InventoryBoosters();
  el.boosters = boosters;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
  activateXpBooster.mockReset();
  broadcastFreshUserMe.mockClear();
});

describe("<inventory-boosters>", () => {
  it("renders nothing while boosters are off or the player has none", async () => {
    expect((await mount(undefined)).querySelector("section")).toBeNull();
    expect((await mount([])).querySelector("section")).toBeNull();
  });

  it("shows the active booster, the queue and the unused ones", async () => {
    const el = await mount([
      booster("1", 5, "active", 2),
      booster("2", 10, "queued"),
      booster("3", 2, "unused"),
    ]);
    expect(el.querySelector("[data-booster-active]")?.textContent).toContain(
      'xp_booster.active:{"left":2,"total":5}',
    );
    expect(el.querySelector("[data-booster-queue]")?.textContent).toContain(
      "xp_booster.size",
    );
    // Another is already running, so activating this one queues it.
    expect(
      el.querySelector("[data-booster-activate='3']")?.textContent?.trim(),
    ).toBe("xp_booster.queue");
  });

  it("activates a booster and refreshes the profile everyone reads", async () => {
    activateXpBooster.mockResolvedValue({
      status: "ok",
      data: { outcome: "active", boosters: [] },
    });
    const el = await mount([booster("7", 2, "unused")]);
    const button = el.querySelector<HTMLButtonElement>(
      "[data-booster-activate='7']",
    )!;
    expect(button.textContent?.trim()).toBe("xp_booster.activate");
    button.click();
    await vi.waitFor(() => expect(broadcastFreshUserMe).toHaveBeenCalled());
    expect(activateXpBooster).toHaveBeenCalledWith("7");
    await el.updateComplete;
    expect(el.querySelector("[data-booster-error]")).toBeNull();
  });

  it("shows the activation's answer when the profile refresh fails", async () => {
    activateXpBooster.mockResolvedValue({
      status: "ok",
      data: { outcome: "active", boosters: [booster("7", 2, "active")] },
    });
    // broadcastFreshUserMe resolves false: nothing new is broadcast.
    const el = await mount([booster("7", 2, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-booster-active]")).not.toBeNull(),
    );
    expect(el.querySelector("[data-booster-activate='7']")).toBeNull();
    expect(el.querySelector("[data-booster-error]")).toBeNull();
  });

  it("says so when activation fails", async () => {
    activateXpBooster.mockResolvedValue({ status: "error" });
    const el = await mount([booster("7", 2, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-booster-error]")).not.toBeNull(),
    );
  });
});
