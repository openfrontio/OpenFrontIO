import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Like the real helper: asks the modal's stillWanted before "sending".
const setStaffTagVisibility = vi.hoisted(() =>
  vi.fn(async (show: boolean, stillWanted: () => boolean = () => true) =>
    stillWanted()
      ? { ok: true as const, showStaffTag: show }
      : ({ ok: false as const, code: "cancelled" } as const),
  ),
);
// The signed-in account, as Auth reports it.
const session = vi.hoisted(() => ({ publicId: "pub" as string | null }));
vi.mock("../../src/client/Auth", async (orig) => ({
  ...(await orig<typeof import("../../src/client/Auth")>()),
  currentPublicId: () => session.publicId,
}));
const alerts = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../src/client/InGameModal", async (orig) => ({
  ...(await orig<typeof import("../../src/client/InGameModal")>()),
  showInGameAlert: alerts,
}));
const broadcastFreshUserMe = vi.hoisted(() =>
  vi.fn(async () => false as const),
);
vi.mock("../../src/client/Cosmetics", async (orig) => ({
  ...(await orig<typeof import("../../src/client/Cosmetics")>()),
  broadcastFreshUserMe,
}));
vi.mock("../../src/client/Api", async (orig) => ({
  ...(await orig<typeof import("../../src/client/Api")>()),
  setStaffTagVisibility,
}));

import {
  announceStaffTagSaved,
  STAFF_TAG_SAVED_EVENT,
  type StaffTagSaved,
} from "../../src/client/StaffTagEvents";
import "../../src/client/UserSettingModal";
import type { UserSettingModal } from "../../src/client/UserSettingModal";

type TestModal = UserSettingModal & { updateComplete: Promise<unknown> };

function broadcast(player: Partial<UserMeResponse["player"]> | null) {
  document.dispatchEvent(
    new CustomEvent("userMeResponse", {
      detail:
        player === null
          ? false
          : ({ player: { publicId: "pub", ...player } } as UserMeResponse),
    }),
  );
}

async function mount(): Promise<TestModal> {
  const el = document.createElement("user-setting") as TestModal;
  document.body.appendChild(el);
  await el.updateComplete;
  el.open({ tab: "gameplay" });
  await el.updateComplete;
  return el;
}

const toggle = (el: HTMLElement) =>
  el.querySelector<HTMLElement & { checked: boolean }>(
    "setting-toggle#show-staff-tag-toggle",
  );

describe("settings: Show staff tag", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
    setStaffTagVisibility.mockClear();
    alerts.mockClear();
    session.publicId = "pub";
    broadcastFreshUserMe.mockClear();
  });
  afterEach(() => vi.restoreAllMocks());

  it("is only offered to staff", async () => {
    broadcast({ staffRole: null });
    expect(toggle(await mount())).toBeNull();
    document.body.innerHTML = "";
    broadcast(null);
    expect(toggle(await mount())).toBeNull();
  });

  it("is on unless the player turned it off", async () => {
    broadcast({ staffRole: "mod" });
    expect(toggle(await mount())?.checked).toBe(true);
    document.body.innerHTML = "";
    broadcast({ staffRole: "mod", showStaffTag: false });
    expect(toggle(await mount())?.checked).toBe(false);
  });

  it("follows a later /users/@me broadcast", async () => {
    broadcast(null);
    const el = await mount();
    broadcast({ staffRole: "lead_mod", showStaffTag: true });
    await el.updateComplete;
    expect(toggle(el)?.checked).toBe(true);
  });

  it("turning it off saves { show: false }", async () => {
    broadcast({ staffRole: "jr_mod", showStaffTag: true });
    const el = await mount();
    toggle(el)!.querySelector("input")!.click();
    await vi.waitFor(() =>
      expect(setStaffTagVisibility).toHaveBeenCalledWith(
        false,
        expect.any(Function),
      ),
    );
    await el.updateComplete;
    expect(toggle(el)?.checked).toBe(false);
    // Everything else holding /users/@me hears the new choice.
    expect(broadcastFreshUserMe).toHaveBeenCalled();
  });

  // Screens that show the choice (the other settings instance, the account
  // card, your own leaderboard rows) hear each confirmed save.
  function heardSaves() {
    const heard: StaffTagSaved[] = [];
    const listen = (e: Event) =>
      heard.push((e as CustomEvent<StaffTagSaved>).detail);
    document.addEventListener(STAFF_TAG_SAVED_EVENT, listen);
    return {
      heard,
      stop: () => document.removeEventListener(STAFF_TAG_SAVED_EVENT, listen),
    };
  }

  it("announces the confirmed choice, then re-reads the profile", async () => {
    broadcast({ staffRole: "mod", showStaffTag: true });
    const el = await mount();
    const { heard, stop } = heardSaves();
    toggle(el)!.querySelector("input")!.click();
    await vi.waitFor(() => expect(heard).toHaveLength(1));
    stop();
    expect(heard[0]).toEqual({ publicId: "pub", showStaffTag: false });
    expect(broadcastFreshUserMe).toHaveBeenCalled();
  });

  it("announces nothing when another account holds the session by the answer", async () => {
    setStaffTagVisibility.mockImplementationOnce(async (show, stillWanted) => {
      const sent = stillWanted!();
      session.publicId = "other";
      return sent
        ? { ok: true, showStaffTag: show }
        : ({ ok: false, code: "cancelled" } as any);
    });
    broadcast({ staffRole: "mod", showStaffTag: true });
    const el = await mount();
    const { heard, stop } = heardSaves();
    toggle(el)!.querySelector("input")!.click();
    await vi.waitFor(() => expect(setStaffTagVisibility).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    stop();
    expect(heard).toEqual([]);
  });

  it("follows a save confirmed in the other settings instance", async () => {
    broadcast({ staffRole: "mod", showStaffTag: true });
    const el = await mount();
    announceStaffTagSaved({ publicId: "pub", showStaffTag: false });
    await el.updateComplete;
    expect(toggle(el)?.checked).toBe(false);
    // Another account's save is not this one's.
    announceStaffTagSaved({ publicId: "other", showStaffTag: true });
    await el.updateComplete;
    expect(toggle(el)?.checked).toBe(false);
  });

  it("opens on a save confirmed after the last profile broadcast", async () => {
    // Saved in the other instance; its profile re-read failed.
    broadcast({ staffRole: "mod", showStaffTag: true });
    announceStaffTagSaved({ publicId: "pub", showStaffTag: false });
    expect(toggle(await mount())?.checked).toBe(false);
    document.body.innerHTML = "";
    // A later profile broadcast is newer and wins.
    broadcast({ staffRole: "mod", showStaffTag: true });
    expect(toggle(await mount())?.checked).toBe(true);
  });

  it("a failed save doesn't undo a newer save confirmed meanwhile", async () => {
    broadcast({ staffRole: "mod", showStaffTag: true });
    const el = await mount();
    setStaffTagVisibility.mockImplementationOnce(async () => {
      // The other instance's save (off) is confirmed while this one is out.
      announceStaffTagSaved({ publicId: "pub", showStaffTag: false });
      return { ok: false, code: "failed" } as any;
    });
    // This save asks for off too, from on: its "before" is on.
    toggle(el)!.querySelector("input")!.click();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(toggle(el)?.checked).toBe(false);
    expect(alerts).toHaveBeenCalledTimes(1);
  });

  it("raises no alert when the save was dropped for another account", async () => {
    broadcast({ staffRole: "mod", showStaffTag: true });
    const el = await mount();
    // The token already holds another account; its broadcast hasn't come.
    session.publicId = "other";
    toggle(el)!.querySelector("input")!.click();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(alerts).not.toHaveBeenCalled();
  });

  it("is disabled while the save is out", async () => {
    let finish!: () => void;
    setStaffTagVisibility.mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = () => r({ ok: true, showStaffTag: false });
        }),
    );
    broadcast({ staffRole: "mod" });
    const el = await mount();
    toggle(el)!.querySelector("input")!.click();
    await el.updateComplete;
    expect(toggle(el)!.querySelector("input")!.disabled).toBe(true);
    finish();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(toggle(el)!.querySelector("input")!.disabled).toBe(false);
  });

  it("keeps a saved choice when a refresh of the same account lands first", async () => {
    setStaffTagVisibility.mockImplementationOnce(async (show, stillWanted) => {
      // An older profile read for the same account, still saying on.
      broadcast({ staffRole: "mod", showStaffTag: true });
      return stillWanted!()
        ? { ok: true, showStaffTag: show }
        : ({ ok: false, code: "cancelled" } as any);
    });
    broadcast({ staffRole: "mod", showStaffTag: true });
    const el = await mount();
    toggle(el)!.querySelector("input")!.click();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(toggle(el)?.checked).toBe(false);
    expect(alerts).not.toHaveBeenCalled();
  });

  it("leaves another account's switch alone when the account changed mid-save", async () => {
    setStaffTagVisibility.mockImplementationOnce(async (show, stillWanted) => {
      session.publicId = "other";
      document.dispatchEvent(
        new CustomEvent("userMeResponse", {
          detail: {
            player: {
              publicId: "other",
              staffRole: "jr_mod",
              showStaffTag: true,
            },
          },
        }),
      );
      return stillWanted!()
        ? { ok: true, showStaffTag: show }
        : ({ ok: false, code: "cancelled" } as any);
    });
    broadcast({ staffRole: "mod", showStaffTag: true });
    const el = await mount();
    toggle(el)!.querySelector("input")!.click();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(toggle(el)?.checked).toBe(true);
    expect(alerts).not.toHaveBeenCalled();
  });

  it("goes back with an alert when the token can't be read", async () => {
    // A failed token refresh: no session for now, but no other account.
    broadcast({ staffRole: "mod", showStaffTag: true });
    const el = await mount();
    session.publicId = null;
    toggle(el)!.querySelector("input")!.click();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(toggle(el)?.checked).toBe(true);
    expect(alerts).toHaveBeenCalledWith("user_setting.show_staff_tag_failed");
    // Re-reads the profile in case the save went through after all.
    expect(broadcastFreshUserMe).toHaveBeenCalled();
  });

  it("stays hidden when the save finds the player signed out", async () => {
    setStaffTagVisibility.mockImplementationOnce(async () => {
      // logOut() broadcasts the signed-out profile before the answer.
      broadcast(null);
      return { ok: false, code: "logged_out" } as any;
    });
    broadcast({ staffRole: "mod" });
    const el = await mount();
    toggle(el)!.querySelector("input")!.click();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(toggle(el)).toBeNull();
    expect(broadcastFreshUserMe).not.toHaveBeenCalled();
  });

  it("goes back if the save fails", async () => {
    setStaffTagVisibility.mockResolvedValueOnce({
      ok: false,
      code: "failed",
    } as any);
    broadcast({ staffRole: "mod", showStaffTag: true });
    const el = await mount();
    toggle(el)!.querySelector("input")!.click();
    await vi.waitFor(() => expect(setStaffTagVisibility).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(toggle(el)?.checked).toBe(true);
    expect(toggle(el)!.querySelector("input")!.checked).toBe(true);
    expect(alerts).toHaveBeenCalledTimes(1);
  });
});
