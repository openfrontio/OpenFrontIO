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

const broadcastFreshUserMe = vi.fn<() => Promise<unknown>>(async () => false);
vi.mock("../../src/client/Cosmetics", () => ({
  broadcastFreshUserMe: () => broadcastFreshUserMe(),
}));

// The session the activation is made under, and the one its answer finds.
const auth = {
  sub: "sub-a" as string | null,
  publicId: "pub-a" as string | null,
  otherSession: false,
};
vi.mock("../../src/client/Auth", () => ({
  getAuthHeader: async () => "Bearer x",
  currentSessionSub: () => auth.sub,
  currentPublicId: () => auth.publicId,
  isOtherSession: () => auth.otherSession,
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
  kind = "xp",
): XpBooster {
  return {
    id,
    kind,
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

// An activation that resolves when the test says, so the session can change
// while it runs.
function pendingActivation() {
  let resolve!: (value: unknown) => void;
  activateXpBooster.mockReturnValue(
    new Promise((r) => {
      resolve = r;
    }),
  );
  return (value: unknown) => resolve(value);
}

const flush = () => new Promise((r) => setTimeout(r, 0));

// A profile broadcastFreshUserMe loaded, for the signed-in account unless
// told otherwise.
function profile(boosters: XpBooster[] | undefined, publicId = "pub-a") {
  return { player: { publicId, xpBoosters: boosters } };
}

// A profile refresh that resolves when the test says.
function pendingRefresh() {
  let resolve!: (value: unknown) => void;
  broadcastFreshUserMe.mockReturnValueOnce(
    new Promise((r) => {
      resolve = r;
    }),
  );
  return (value: unknown) => resolve(value);
}

afterEach(() => {
  document.body.innerHTML = "";
  activateXpBooster.mockReset();
  broadcastFreshUserMe.mockReset();
  broadcastFreshUserMe.mockResolvedValue(false);
  auth.sub = "sub-a";
  auth.publicId = "pub-a";
  auth.otherSession = false;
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

  it("shows an XP and a Caps booster side by side, each with its own queue", async () => {
    const el = await mount([
      booster("1", 3, "active", 2),
      booster("2", 3, "active", 1, "caps"),
      booster("3", 3, "queued", 3, "caps"),
      booster("4", 3, "unused", 3, "caps"),
      booster("5", 3, "unused"),
    ]);
    expect(
      el.querySelector("[data-booster-active='xp']")?.textContent,
    ).toContain('xp_booster.active:{"left":2,"total":3}');
    expect(
      el.querySelector("[data-booster-active='caps']")?.textContent,
    ).toContain('xp_booster.caps_active:{"left":1,"total":3}');
    expect(el.querySelector("[data-booster-queue='xp']")).toBeNull();
    expect(
      el.querySelector("[data-booster-queue='caps']")?.textContent,
    ).toContain("xp_booster.caps_size");
    expect(
      el.querySelector("[data-booster-unused='4']")?.textContent,
    ).toContain("xp_booster.kind_caps");
    // Both kinds are running, so each unused one queues behind its own.
    expect(
      el.querySelector("[data-booster-activate='4']")?.textContent?.trim(),
    ).toBe("xp_booster.queue");
    expect(
      el.querySelector("[data-booster-activate='5']")?.textContent?.trim(),
    ).toBe("xp_booster.queue");
  });

  it("activates a Caps booster while an XP one runs, rather than queueing it", async () => {
    const el = await mount([
      booster("1", 3, "active", 2),
      booster("4", 3, "unused", 3, "caps"),
    ]);
    expect(
      el.querySelector("[data-booster-activate='4']")?.textContent?.trim(),
    ).toBe("xp_booster.activate");
    expect(el.querySelector("[data-booster-explainer='caps']")).not.toBeNull();
  });

  it("counts and shows only the kinds it knows", async () => {
    const el = await mount([
      booster("1", 3, "unused"),
      booster("9", 3, "unused", 3, "gold"),
    ]);
    expect(el.querySelector("[data-booster-unused='9']")).toBeNull();
    expect(el.textContent).toContain('xp_booster.owned:{"count":1}');
    expect(
      (await mount([booster("9", 3, "unused", 3, "gold")])).querySelector(
        "section",
      ),
    ).toBeNull();
  });

  it("uses the brand blues, with no lime", async () => {
    const el = await mount([
      booster("1", 5, "active", 2),
      booster("3", 2, "unused"),
    ]);
    expect(el.innerHTML).not.toContain("lime-");
    expect(el.querySelector("[data-booster-active]")?.className).toContain(
      "border-malibu-blue/40",
    );
    expect(
      el.querySelector("[data-booster-activate='3']")?.className,
    ).toContain("bg-malibu-blue");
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

  it("clears the failure once a profile shows the booster active", async () => {
    activateXpBooster.mockResolvedValue({ status: "error" });
    const el = await mount([booster("7", 2, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-booster-error]")).not.toBeNull(),
    );
    // The activation went through after all: the next profile has it on.
    el.boosters = [booster("7", 2, "active")];
    await el.updateComplete;
    expect(el.querySelector("[data-booster-error]")).toBeNull();
  });

  it("keeps the failure while a new profile still has the booster unused", async () => {
    activateXpBooster.mockResolvedValue({ status: "error" });
    const el = await mount([booster("7", 2, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-booster-error]")).not.toBeNull(),
    );
    el.boosters = [booster("7", 2, "unused")];
    await el.updateComplete;
    expect(el.querySelector("[data-booster-error]")).not.toBeNull();
  });

  it("asks a signed-out player to sign in, without a refresh", async () => {
    activateXpBooster.mockResolvedValue({ status: "signed_out" });
    const el = await mount([booster("7", 2, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-booster-signed-out]")).not.toBeNull(),
    );
    expect(broadcastFreshUserMe).not.toHaveBeenCalled();
    // The next attempt starts clean.
    activateXpBooster.mockResolvedValue({ status: "conflict" });
    broadcastFreshUserMe.mockResolvedValue(
      profile([booster("7", 2, "active")]),
    );
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    await vi.waitFor(() => expect(broadcastFreshUserMe).toHaveBeenCalled());
    await el.updateComplete;
    expect(el.querySelector("[data-booster-signed-out]")).toBeNull();
  });

  for (const status of ["conflict", "not_found"] as const) {
    it(`offers a retry when a ${status} can't be reconciled`, async () => {
      activateXpBooster.mockResolvedValue({ status });
      const el = await mount([booster("7", 2, "unused")]);
      el.querySelector<HTMLButtonElement>(
        "[data-booster-activate='7']",
      )!.click();
      await vi.waitFor(() =>
        expect(
          el.querySelector("[data-booster-refresh-failed]"),
        ).not.toBeNull(),
      );
      // The retry loads the profile this time.
      broadcastFreshUserMe.mockResolvedValue(
        profile([booster("7", 2, "active")]),
      );
      el.querySelector<HTMLButtonElement>("[data-booster-retry]")!.click();
      await vi.waitFor(() =>
        expect(el.querySelector("[data-booster-refresh-failed]")).toBeNull(),
      );
      expect(broadcastFreshUserMe).toHaveBeenCalledTimes(2);
    });
  }

  it("says nothing on a conflict the refresh resolves", async () => {
    activateXpBooster.mockResolvedValue({ status: "conflict" });
    broadcastFreshUserMe.mockResolvedValue(
      profile([booster("7", 2, "active")]),
    );
    const el = await mount([booster("7", 2, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    await vi.waitFor(() => expect(broadcastFreshUserMe).toHaveBeenCalled());
    await flush();
    await el.updateComplete;
    expect(el.querySelector("[data-booster-refresh-failed]")).toBeNull();
    expect(el.querySelector("[data-booster-error]")).toBeNull();
  });

  it("drops an activation answer that arrives for another account", async () => {
    const resolve = pendingActivation();
    const el = await mount([booster("7", 2, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    // Another tab signs in as someone else while the request runs.
    auth.otherSession = true;
    auth.publicId = "pub-b";
    el.boosters = [booster("9", 5, "unused")];
    resolve({
      status: "ok",
      data: { outcome: "active", boosters: [booster("7", 2, "active")] },
    });
    await flush();
    await el.updateComplete;
    expect(el.querySelector("[data-booster-active]")).toBeNull();
    expect(el.querySelector("[data-booster-unused='9']")).not.toBeNull();
  });

  it("drops an activation answer that arrives after a sign-out", async () => {
    const resolve = pendingActivation();
    const el = await mount([booster("7", 2, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    document.dispatchEvent(new Event("session-cleared"));
    resolve({ status: "error" });
    await flush();
    await el.updateComplete;
    expect(el.querySelector("[data-booster-error]")).toBeNull();
    expect(broadcastFreshUserMe).not.toHaveBeenCalled();
  });

  it("shows the profile its refresh loaded even when a newer refresh owns the broadcast", async () => {
    // Already active from another tab. The refresh loads that profile but
    // doesn't broadcast it (a newer refresh owns the broadcast), so no new
    // `boosters` arrive: the section shows what its own refresh returned.
    activateXpBooster.mockResolvedValue({ status: "conflict" });
    broadcastFreshUserMe.mockResolvedValue(
      profile([booster("7", 2, "active")]),
    );
    const el = await mount([booster("7", 2, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-booster-active]")).not.toBeNull(),
    );
    expect(el.querySelector("[data-booster-activate='7']")).toBeNull();
    expect(el.querySelector("[data-booster-refresh-failed]")).toBeNull();
  });

  it("does the same for a retried refresh", async () => {
    activateXpBooster.mockResolvedValue({ status: "conflict" });
    const el = await mount([booster("7", 2, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-booster-refresh-failed]")).not.toBeNull(),
    );
    broadcastFreshUserMe.mockResolvedValue(
      profile([booster("7", 2, "active")]),
    );
    el.querySelector<HTMLButtonElement>("[data-booster-retry]")!.click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-booster-active]")).not.toBeNull(),
    );
    expect(el.querySelector("[data-booster-refresh-failed]")).toBeNull();
  });

  it("doesn't show a profile its refresh loaded for another account", async () => {
    activateXpBooster.mockResolvedValue({ status: "conflict" });
    broadcastFreshUserMe.mockResolvedValue(
      profile([booster("9", 5, "active")], "pub-b"),
    );
    const el = await mount([booster("7", 2, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    await vi.waitFor(() => expect(broadcastFreshUserMe).toHaveBeenCalled());
    await flush();
    await el.updateComplete;
    expect(el.querySelector("[data-booster-active]")).toBeNull();
    expect(el.querySelector("[data-booster-unused='7']")).not.toBeNull();
  });

  it("keeps a profile that arrived while the activation ran", async () => {
    const resolve = pendingActivation();
    const el = await mount([booster("7", 3, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    // Newer than the answer: a match has already used a charge.
    el.boosters = [booster("7", 3, "active", 1)];
    await el.updateComplete;
    const before = el.querySelector("[data-booster-active]")!.textContent;
    resolve({
      status: "ok",
      data: { boosters: [booster("7", 3, "active", 3)] },
    });
    await flush();
    await el.updateComplete;
    expect(el.querySelector("[data-booster-active]")!.textContent).toBe(before);
  });

  it("keeps the activation's answer over a profile from before it", async () => {
    const resolve = pendingActivation();
    const el = await mount([booster("7", 3, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    // Asked for before the activation went through: still unused.
    el.boosters = [booster("7", 3, "unused")];
    await el.updateComplete;
    resolve({ status: "ok", data: { boosters: [booster("7", 3, "active")] } });
    // The refresh after it fails (the default).
    await flush();
    await el.updateComplete;
    expect(el.querySelector("[data-booster-active]")).not.toBeNull();
    expect(el.querySelector("[data-booster-activate='7']")).toBeNull();
  });

  it("says nothing when its refresh fails after a newer profile loaded", async () => {
    activateXpBooster.mockResolvedValue({ status: "conflict" });
    const resolve = pendingRefresh();
    const el = await mount([booster("7", 2, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    await vi.waitFor(() => expect(broadcastFreshUserMe).toHaveBeenCalled());
    // Another refresh on the page loads the current profile first.
    el.boosters = [booster("7", 2, "active")];
    await el.updateComplete;
    resolve(false);
    await flush();
    await el.updateComplete;
    expect(el.querySelector("[data-booster-refresh-failed]")).toBeNull();
    expect(el.querySelector("[data-booster-active]")).not.toBeNull();
  });

  it("says nothing when a retried refresh fails after a newer profile loaded", async () => {
    activateXpBooster.mockResolvedValue({ status: "conflict" });
    const el = await mount([booster("7", 2, "unused")]);
    el.querySelector<HTMLButtonElement>("[data-booster-activate='7']")!.click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-booster-refresh-failed]")).not.toBeNull(),
    );
    const resolve = pendingRefresh();
    el.querySelector<HTMLButtonElement>("[data-booster-retry]")!.click();
    await vi.waitFor(() =>
      expect(broadcastFreshUserMe).toHaveBeenCalledTimes(2),
    );
    el.boosters = [booster("7", 2, "active")];
    await el.updateComplete;
    resolve(false);
    await flush();
    await el.updateComplete;
    expect(el.querySelector("[data-booster-refresh-failed]")).toBeNull();
  });
});
