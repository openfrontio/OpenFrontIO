import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// SAMPLE data only: every name and id below is made up.

// Each PUT /users/@me/staff_tag waits here until the test answers it, like
// the real helper asking stillWanted as the request leaves.
type Pending = {
  show: boolean;
  answer: (
    r: { ok: true; showStaffTag: boolean } | { ok: false; refused?: true },
  ) => void;
};
const puts = vi.hoisted(() => [] as Pending[]);
const setStaffTagVisibility = vi.hoisted(() =>
  vi.fn(
    (show: boolean, stillWanted: () => boolean = () => true) =>
      new Promise<unknown>((resolve) => {
        if (!stillWanted()) {
          resolve({ ok: false, code: "cancelled" });
          return;
        }
        puts.push({
          show,
          answer: (r) =>
            resolve(
              r.ok
                ? r
                : r.refused
                  ? { ok: false, code: "failed", refused: true }
                  : { ok: false, code: "failed" },
            ),
        });
      }),
  ),
);
const me = vi.hoisted(() => ({ current: false as unknown }));
vi.mock("../../src/client/Api", async (orig) => ({
  ...(await orig<typeof import("../../src/client/Api")>()),
  getUserMe: vi.fn(async () => me.current),
  invalidateUserMe: vi.fn(),
  setStaffTagVisibility,
}));
const session = vi.hoisted(() => ({ publicId: "pubstaff" as string | null }));
vi.mock("../../src/client/Auth", async (orig) => ({
  ...(await orig<typeof import("../../src/client/Auth")>()),
  currentPublicId: () => session.publicId,
}));
// The recovery read after a failed save. By default it answers, like the real
// one: what the fake API holds, noted as a read started now (staffTagProfileRead,
// as Cosmetics does when it broadcasts; the broadcast itself is left out,
// since nothing changed). Tests make it hang or fail where that matters.
const broadcastFreshUserMe = vi.hoisted(() =>
  vi.fn(async (): Promise<unknown> => false),
);
async function rereadAnswers(): Promise<unknown> {
  const started = staffTagReadEpoch();
  await Promise.resolve();
  const current = me.current as UserMeResponse | false;
  if (current) staffTagProfileRead(current.player.publicId, started);
  return current;
}
vi.mock("../../src/client/Cosmetics", async (orig) => ({
  ...(await orig<typeof import("../../src/client/Cosmetics")>()),
  broadcastFreshUserMe,
  fetchCosmetics: vi.fn(async () => null),
}));
vi.mock("../../src/client/ClanApi", () => ({
  checkClanTagOwnership: vi.fn(async (tag: string) => ({ tag, error: null })),
}));
vi.mock("../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: {
    isOnCrazyGames: () => false,
    getUsername: async () => null,
    addAuthListener: () => {},
  },
}));
vi.mock("../../src/client/SteamSDK", () => ({
  steamSDK: { isOnSteam: () => false, getUser: async () => null },
}));
const alerts = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../../src/client/InGameModal", async (orig) => ({
  ...(await orig<typeof import("../../src/client/InGameModal")>()),
  showInGameConfirm: vi.fn(async () => false),
  showInGameAlert: alerts,
}));
vi.mock("../../src/client/Utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Utils")>()),
  translateText: (key: string) => key,
}));

// A value import, so it also registers <username-input>.
import { getUserMe } from "../../src/client/Api";
import {
  staffTagProfileRead,
  staffTagReadEpoch,
  staffTagShowUnknown,
} from "../../src/client/StaffTagEvents";
import "../../src/client/UserSettingModal";
import { saveStaffTag as saveStaffTagForTest } from "../../src/client/StaffTagSave";
import {
  STAFF_TAG_JOIN_WAIT_MS,
  type UsernameInput as UsernameInputEl,
} from "../../src/client/UsernameInput";
import type { UserSettingModal } from "../../src/client/UserSettingModal";
import { UserSettings } from "../../src/client/UserSettings";

const CLANS = [
  { tag: "ABC", name: "Alpha Bravo" },
  { tag: "NRD", name: "Nerds" },
];

function profile(
  player: Partial<UserMeResponse["player"]> & { publicId: string },
): UserMeResponse {
  return {
    user: {},
    player: { clans: CLANS, flares: [], ...player },
  } as unknown as UserMeResponse;
}
// The web restores a stored clan tag only with a stored name.
function storeClan(tag: string) {
  localStorage.setItem("username", "Wren");
  localStorage.setItem("clanTag", tag);
}
const staff = (showStaffTag: boolean, staffRole = "lead_mod") =>
  profile({ publicId: "pubstaff", staffRole, showStaffTag } as any);

function broadcast(detail: UserMeResponse | false) {
  me.current = detail;
  document.dispatchEvent(new CustomEvent("userMeResponse", { detail }));
}

const flush = async (el?: { updateComplete: Promise<unknown> }) => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  if (el) await el.updateComplete;
};

async function mount(): Promise<UsernameInputEl> {
  const el = document.createElement("username-input") as UsernameInputEl;
  document.body.appendChild(el);
  await flush(el);
  return el;
}

const button = (el: HTMLElement) =>
  el.querySelector<HTMLButtonElement>("#clan-tag-button")!;
// The staff role the closed button shows, or null for the clan tag.
const buttonStaff = (el: HTMLElement) =>
  button(el)
    .querySelector("[data-staff-tag]")
    ?.getAttribute("data-staff-tag") ?? null;
const staffOption = (el: HTMLElement) =>
  el.querySelector<HTMLButtonElement>("#clan-tag-staff-option");
const clanOption = (el: HTMLElement, tag: string) =>
  [...el.querySelectorAll<HTMLButtonElement>("#clan-tag-menu button")].find(
    (b) => b.textContent?.includes(tag) && b.id !== "clan-tag-staff-option",
  )!;
const noTag = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLButtonElement>("#clan-tag-menu button")].find(
    (b) => b.textContent?.includes("username.clan_clear"),
  )!;

async function openMenu(el: UsernameInputEl) {
  await flush(el);
  if (!el.querySelector("#clan-tag-menu")) button(el).click();
  await flush(el);
}

async function answer(
  i: number,
  ok: boolean,
  el: UsernameInputEl,
  opts: { refused?: true } = {},
) {
  const p = puts[i];
  // Like the API: a confirmed save is what /users/@me then returns.
  const current = me.current as UserMeResponse | false;
  if (ok && current && current.player.publicId === session.publicId) {
    me.current = {
      ...current,
      player: { ...current.player, showStaffTag: p.show },
    };
  }
  p.answer(ok ? { ok: true, showStaffTag: p.show } : { ok: false, ...opts });
  await flush(el);
}

beforeEach(() => {
  localStorage.clear();
  new UserSettings().setAnonymizeToggle(false);
  document.body.innerHTML = "";
  puts.length = 0;
  setStaffTagVisibility.mockClear();
  alerts.mockClear();
  // Reset, not just clear: an unused mockImplementationOnce must not leak.
  broadcastFreshUserMe.mockReset();
  broadcastFreshUserMe.mockImplementation(rereadAnswers);
  vi.mocked(getUserMe).mockReset();
  vi.mocked(getUserMe).mockImplementation(async () => me.current as any);
  // No unknown show left over from another test (module state).
  document.dispatchEvent(new CustomEvent("userMeResponse", { detail: false }));
  session.publicId = "pubstaff";
  me.current = false;
});

afterEach(async () => {
  // Settle anything left out so the next test's saves start fresh.
  // A queued save starts only once the one before it is answered.
  for (let i = 0; i < 10 && puts.length; i++) {
    while (puts.length) puts.shift()!.answer({ ok: false });
    await flush();
  }
});

describe("home name bar: staff tag", () => {
  it("changes nothing for a player who isn't staff", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(profile({ publicId: "pubplain" }));
    session.publicId = "pubplain";
    await flush(el);
    expect(buttonStaff(el)).toBeNull();
    expect(button(el).textContent).toContain("ABC");
    await openMenu(el);
    expect(staffOption(el)).toBeNull();
    expect(el.querySelector("#clan-tag-menu")!.textContent).not.toContain(
      "username.clan_staff_tag",
    );
    clanOption(el, "NRD").click();
    await flush(el);
    expect(el.getClanTag()).toBe("NRD");
    expect(setStaffTagVisibility).not.toHaveBeenCalled();
  });

  it("shows the staff tag on the button when it's on, and the clan when off", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
    broadcast(staff(false));
    await flush(el);
    expect(buttonStaff(el)).toBeNull();
    expect(button(el).textContent).toContain("ABC");
  });

  it("shows OF TEAM for a root account", async () => {
    const el = await mount();
    broadcast(staff(true, "of_team"));
    await flush(el);
    expect(buttonStaff(el)).toBe("of_team");
  });

  it("lists the staff tag first, selected when on, with no clan checked", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    const opt = staffOption(el)!;
    expect(opt.getAttribute("aria-pressed")).toBe("true");
    expect(
      opt.querySelector("[data-staff-tag]")?.getAttribute("data-staff-tag"),
    ).toBe("lead_mod");
    expect(clanOption(el, "ABC").querySelector("svg")).toBeNull();
    const menu = el.querySelector("#clan-tag-menu")!;
    expect(menu.textContent!.indexOf("username.clan_staff_tag")).toBeLessThan(
      menu.textContent!.indexOf("username.clan_your_clans"),
    );
  });

  it("picking the staff tag turns it on and keeps the clan tag", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(false));
    await openMenu(el);
    expect(staffOption(el)!.getAttribute("aria-pressed")).toBe("false");
    staffOption(el)!.click();
    await flush(el);
    expect(puts.map((p) => p.show)).toEqual([true]);
    expect(buttonStaff(el)).toBe("lead_mod"); // shown at once
    await answer(0, true, el);
    expect(buttonStaff(el)).toBe("lead_mod");
    expect(el.getClanTag()).toBe("ABC");
    expect(localStorage.getItem("clanTag")).toBe("ABC");
  });

  it("picking a clan sets it and turns the staff tag off", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click();
    await flush(el);
    expect(el.getClanTag()).toBe("NRD");
    expect(puts.map((p) => p.show)).toEqual([false]);
    await answer(0, true, el);
    expect(buttonStaff(el)).toBeNull();
    expect(button(el).textContent).toContain("NRD");
  });

  it("picking the clan already stored still turns the staff tag off", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "ABC").click();
    await flush(el);
    expect(puts.map((p) => p.show)).toEqual([false]);
    await answer(0, true, el);
    expect(button(el).textContent).toContain("ABC");
    expect(buttonStaff(el)).toBeNull();
  });

  it("No tag clears the clan tag and turns the staff tag off", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    noTag(el).click();
    await flush(el);
    expect(el.getClanTag()).toBeNull();
    expect(puts.map((p) => p.show)).toEqual([false]);
  });

  it("a typed tag turns the staff tag off once, when it's entered", async () => {
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    const input = el.querySelector<HTMLInputElement>("#clan-tag-manual")!;
    for (const v of ["X", "XY", "XYZ"]) {
      input.value = v;
      input.dispatchEvent(new Event("input"));
      await flush(el);
    }
    expect(setStaffTagVisibility).not.toHaveBeenCalled();
    input.dispatchEvent(new Event("change"));
    await flush(el);
    expect(puts.map((p) => p.show)).toEqual([false]);
    // Closing afterwards doesn't send it again.
    button(el).click();
    await flush(el);
    expect(setStaffTagVisibility).toHaveBeenCalledTimes(1);
  });

  it("closing the menu commits a valid typed tag", async () => {
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    const input = el.querySelector<HTMLInputElement>("#clan-tag-manual")!;
    input.value = "XYZ";
    input.dispatchEvent(new Event("input"));
    await flush(el);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await flush(el);
    expect(el.querySelector("#clan-tag-menu")).toBeNull();
    expect(puts.map((p) => p.show)).toEqual([false]);
  });

  describe("an unfinished typed tag with the staff tag on puts the clan back", () => {
    const exits: [string, (el: UsernameInputEl) => void][] = [
      [
        "an outside click",
        () =>
          document.body.dispatchEvent(
            new Event("pointerdown", { bubbles: true }),
          ),
      ],
      [
        "Escape",
        (el) =>
          el
            .querySelector("#clan-tag-manual")!
            .dispatchEvent(
              new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
            ),
      ],
      ["the button", (el) => button(el).click()],
      [
        "Browse clans",
        (el) =>
          [...el.querySelectorAll<HTMLButtonElement>("#clan-tag-menu button")]
            .find((b) => b.textContent?.includes("username.clan_browse"))!
            .click(),
      ],
      ["picking the staff tag", (el) => staffOption(el)!.click()],
      [
        "leaving the field",
        (el) =>
          el
            .querySelector("#clan-tag-manual")!
            .dispatchEvent(new Event("change")),
      ],
    ];
    for (const [exit, leave] of exits) {
      for (const typed of ["", "X"]) {
        it(`${exit}, field left ${typed === "" ? "empty" : "invalid"}`, async () => {
          storeClan("ABC");
          const el = await mount();
          broadcast(staff(true));
          await openMenu(el);
          const input = el.querySelector<HTMLInputElement>("#clan-tag-manual")!;
          for (const v of ["Q", typed]) {
            input.value = v;
            input.dispatchEvent(new Event("input"));
            await flush(el);
          }
          leave(el);
          await flush(el);
          expect(el.getClanTag()).toBe("ABC");
          expect(localStorage.getItem("clanTag")).toBe("ABC");
          expect(buttonStaff(el)).toBe("lead_mod");
          expect(setStaffTagVisibility).not.toHaveBeenCalled();
          // Closing afterwards keeps it.
          if (el.querySelector("#clan-tag-menu")) button(el).click();
          await flush(el);
          expect(el.getClanTag()).toBe("ABC");
        });
      }
    }

    it("picking the staff tag (off) after half-typing a tag puts the clan back", async () => {
      storeClan("ABC");
      const el = await mount();
      broadcast(staff(false));
      await openMenu(el);
      const input = el.querySelector<HTMLInputElement>("#clan-tag-manual")!;
      input.value = "X";
      input.dispatchEvent(new Event("input"));
      await flush(el);
      staffOption(el)!.click();
      await flush(el);
      expect(el.getClanTag()).toBe("ABC");
      expect(localStorage.getItem("clanTag")).toBe("ABC");
      expect(puts.map((p) => p.show)).toEqual([true]);
    });

    it("the same when the field's change event comes first, as in a browser", async () => {
      storeClan("ABC");
      const el = await mount();
      broadcast(staff(false));
      await openMenu(el);
      const input = el.querySelector<HTMLInputElement>("#clan-tag-manual")!;
      input.value = "X";
      input.dispatchEvent(new Event("input"));
      await flush(el);
      // Clicking the option blurs the field first.
      input.dispatchEvent(new Event("change"));
      await flush(el);
      staffOption(el)!.click();
      await flush(el);
      expect(el.getClanTag()).toBe("ABC");
      expect(el.validationError).toBe("");
      expect(puts.map((p) => p.show)).toEqual([true]);
    });

    it("a valid typed tag with the staff tag on is kept, and turns it off", async () => {
      storeClan("ABC");
      const el = await mount();
      broadcast(staff(true));
      await openMenu(el);
      const input = el.querySelector<HTMLInputElement>("#clan-tag-manual")!;
      input.value = "XYZ";
      input.dispatchEvent(new Event("input"));
      await flush(el);
      button(el).click();
      await flush(el);
      expect(el.getClanTag()).toBe("XYZ");
      expect(puts.map((p) => p.show)).toEqual([false]);
    });

    it("a menu opened before /users/@me loaded still puts the clan back", async () => {
      storeClan("ABC");
      const el = await mount();
      await openMenu(el);
      broadcast(staff(true));
      await flush(el);
      const input = el.querySelector<HTMLInputElement>("#clan-tag-manual")!;
      input.value = "";
      input.dispatchEvent(new Event("input"));
      await flush(el);
      button(el).click();
      await flush(el);
      expect(el.getClanTag()).toBe("ABC");
    });

    it("staff with the tag off keep today's behaviour", async () => {
      storeClan("ABC");
      const el = await mount();
      broadcast(staff(false));
      await openMenu(el);
      const input = el.querySelector<HTMLInputElement>("#clan-tag-manual")!;
      input.value = "X";
      input.dispatchEvent(new Event("input"));
      await flush(el);
      button(el).click();
      await flush(el);
      // As today: the field's tag stays, invalid, blocking play with its
      // error shown on the clan tag the button shows.
      expect(el.getClanTag()).toBeNull();
      expect(el.validationError).not.toBe("");
      expect(button(el).textContent).toContain("X");
    });

    it("non-staff keep today's behaviour", async () => {
      storeClan("ABC");
      session.publicId = "pubplain";
      const el = await mount();
      broadcast(profile({ publicId: "pubplain" }));
      await openMenu(el);
      const input = el.querySelector<HTMLInputElement>("#clan-tag-manual")!;
      input.value = "";
      input.dispatchEvent(new Event("input"));
      await flush(el);
      button(el).click();
      await flush(el);
      expect(localStorage.getItem("clanTag")).toBe("");
      expect(el.getClanTag()).toBeNull();
    });
  });

  it("closing the menu without a valid typed tag changes nothing", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    const input = el.querySelector<HTMLInputElement>("#clan-tag-manual")!;
    input.value = "X"; // too short
    input.dispatchEvent(new Event("input"));
    await flush(el);
    input.dispatchEvent(new Event("change"));
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await flush(el);
    expect(el.querySelector("#clan-tag-menu")).toBeNull();
    expect(setStaffTagVisibility).not.toHaveBeenCalled();
    expect(buttonStaff(el)).toBe("lead_mod");
    // Opening and closing again without typing doesn't either.
    await openMenu(el);
    button(el).click();
    await flush(el);
    expect(setStaffTagVisibility).not.toHaveBeenCalled();
  });

  it("if only the staff save fails, the clan is set and the button shows the staff tag still on", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click();
    await flush(el);
    // The hide isn't stored yet: the tag still shows, with a busy sign.
    expect(buttonStaff(el)).toBe("lead_mod");
    expect(button(el).getAttribute("aria-busy")).toBe("true");
    await answer(0, false, el);
    expect(el.getClanTag()).toBe("NRD");
    expect(buttonStaff(el)).toBe("lead_mod");
    expect(alerts).toHaveBeenCalledWith("user_setting.show_staff_tag_failed");
    await openMenu(el);
    expect(staffOption(el)!.getAttribute("aria-pressed")).toBe("true");
  });

  it("a failed turn-on goes back to off", async () => {
    const el = await mount();
    broadcast(staff(false));
    await openMenu(el);
    staffOption(el)!.click();
    await flush(el);
    await answer(0, false, el);
    expect(buttonStaff(el)).toBeNull();
    expect(alerts).toHaveBeenCalledTimes(1);
  });

  it("quick repeated picks: saves go one at a time and the last one wins", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click(); // off
    await openMenu(el);
    staffOption(el)!.click(); // on
    await openMenu(el);
    clanOption(el, "ABC").click(); // off
    await openMenu(el);
    staffOption(el)!.click(); // on: the last pick
    await flush(el);
    // Only the first is out; the next waits for it.
    expect(puts.map((p) => p.show)).toEqual([false]);
    expect(buttonStaff(el)).toBe("lead_mod");
    await answer(0, true, el);
    // The two in between were dropped; the last went out.
    expect(puts.map((p) => p.show)).toEqual([false, true]);
    // A profile read meanwhile doesn't flash the older answer.
    broadcast(staff(false));
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
    await answer(1, true, el);
    expect(buttonStaff(el)).toBe("lead_mod");
    expect(setStaffTagVisibility).toHaveBeenCalledTimes(2);
    expect(el.getClanTag()).toBe("ABC");
  });

  it("an older save confirming doesn't flip the button, and a pick in between still counts", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click(); // off: out
    await openMenu(el);
    staffOption(el)!.click(); // on: waits
    await flush(el);
    await answer(0, true, el); // the off is confirmed
    expect(buttonStaff(el)).toBe("lead_mod"); // still the newer pick
    await openMenu(el);
    expect(staffOption(el)!.getAttribute("aria-pressed")).toBe("true");
    clanOption(el, "ABC").click(); // off again: the last pick
    await flush(el);
    // The on is out and may still be stored: the tag shows until the off is.
    expect(buttonStaff(el)).toBe("lead_mod");
    await answer(1, true, el); // the on is confirmed
    expect(buttonStaff(el)).toBe("lead_mod");
    expect(puts.map((p) => p.show)).toEqual([false, true, false]);
    await answer(2, true, el); // the off is stored
    expect(buttonStaff(el)).toBeNull();
    expect(el.getClanTag()).toBe("ABC");
  });

  it("when every save of a run fails, the button goes back to the stored choice", async () => {
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click(); // off
    await openMenu(el);
    staffOption(el)!.click(); // on
    await openMenu(el);
    clanOption(el, "ABC").click(); // off: replaces the waiting on
    await flush(el);
    await answer(0, false, el);
    expect(buttonStaff(el)).toBe("lead_mod"); // stored on, the off still out
    await answer(1, false, el);
    expect(buttonStaff(el)).toBe("lead_mod"); // stored: on
  });

  it("a save that fails while a newer one waits doesn't set the button back", async () => {
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click(); // off
    await openMenu(el);
    staffOption(el)!.click(); // on
    await flush(el);
    await answer(0, false, el);
    expect(buttonStaff(el)).toBe("lead_mod");
    await answer(1, true, el);
    expect(buttonStaff(el)).toBe("lead_mod");
  });

  it("another account signing in during a save gets nothing from it", async () => {
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click();
    await flush(el);
    session.publicId = "pubother";
    broadcast(
      profile({
        publicId: "pubother",
        staffRole: "mod",
        showStaffTag: true,
      } as any),
    );
    await flush(el);
    await answer(0, true, el);
    expect(buttonStaff(el)).toBe("mod");
    expect(alerts).not.toHaveBeenCalled();
  });

  it("a failed save for the next account goes back to that account's choice", async () => {
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click(); // account A: off, out
    await flush(el);
    session.publicId = "pubother";
    broadcast(
      profile({
        publicId: "pubother",
        staffRole: "mod",
        showStaffTag: false,
      } as any),
    );
    await openMenu(el);
    staffOption(el)!.click(); // account B: on, waits
    await flush(el);
    await answer(0, true, el); // A's save ends; B's goes out
    expect(buttonStaff(el)).toBe("mod");
    await answer(1, false, el);
    expect(buttonStaff(el)).toBeNull(); // B's stored choice: off
  });

  it("signing out during a save leaves no staff tag and no alert", async () => {
    const el = await mount();
    broadcast(staff(false));
    await openMenu(el);
    staffOption(el)!.click();
    await flush(el);
    session.publicId = null;
    broadcast(false);
    await flush(el);
    await answer(0, false, el);
    expect(buttonStaff(el)).toBeNull();
    expect(alerts).not.toHaveBeenCalled();
  });

  it("opening the menu before /users/@me has loaded adds the staff tag once it does", async () => {
    const el = await mount();
    await openMenu(el);
    expect(staffOption(el)).toBeNull();
    broadcast(staff(true));
    await flush(el);
    expect(staffOption(el)).not.toBeNull();
  });

  it("anonymized, the button shows the clan tag, not the hidden staff tag", async () => {
    new UserSettings().setAnonymizeToggle(true);
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await flush(el);
    expect(buttonStaff(el)).toBeNull();
    expect(button(el).textContent).toContain("ABC");
    // The menu is as for non-staff: no staff tag, the clan checked, and a
    // clan pick leaves the hidden staff tag setting alone.
    await openMenu(el);
    expect(staffOption(el)).toBeNull();
    expect(clanOption(el, "ABC").querySelector("svg")).not.toBeNull();
    clanOption(el, "NRD").click();
    await flush(el);
    expect(setStaffTagVisibility).not.toHaveBeenCalled();
  });
});

describe("joining while a staff tag save is out", () => {
  it("with no save out, the join's clan check is unchanged", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await flush(el);
    broadcastFreshUserMe.mockClear();
    expect(el.getClanCheck()).toBe(el.getClanCheck());
    await expect(el.getClanCheck()).resolves.toBe("ABC");
    expect(broadcastFreshUserMe).not.toHaveBeenCalled(); // no extra read
  });

  it("waits for the save, so the server reads the new choice", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click(); // off, out
    await flush(el);
    let joined: string | null | undefined;
    void el.getClanCheck().then((t) => (joined = t));
    await flush(el);
    expect(joined).toBeUndefined();
    await answer(0, true, el);
    expect(joined).toBe("NRD");
  });

  it("joins anyway after a short wait if the save is slow", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click();
    await flush(el);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      let joined: string | null | undefined;
      void el.getClanCheck().then((t) => (joined = t));
      await vi.advanceTimersByTimeAsync(STAFF_TAG_JOIN_WAIT_MS - 100);
      expect(joined).toBeUndefined();
      await vi.advanceTimersByTimeAsync(200);
      expect(joined).toBe("NRD");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a hide shows only once it is stored", () => {
  it("a join during a hide slower than 2 s happens with the bar still showing the tag", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click(); // hide, out
    await flush(el);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      let joined: string | null | undefined;
      void el.getClanCheck().then((t) => (joined = t));
      await vi.advanceTimersByTimeAsync(STAFF_TAG_JOIN_WAIT_MS + 100);
      // The join goes ahead: what the bar shows at this moment is what the
      // server will use (the hide isn't stored).
      expect(joined).toBe("NRD");
      expect(buttonStaff(el)).toBe("lead_mod");
      expect(button(el).getAttribute("aria-busy")).toBe("true");
    } finally {
      vi.useRealTimers();
    }
    await answer(0, true, el);
    expect(buttonStaff(el)).toBeNull();
    expect(button(el).getAttribute("aria-busy")).toBe("false");
  });

  it("while the hide is out the menu still ticks the staff tag, and the clan is set underneath", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click();
    await openMenu(el);
    expect(staffOption(el)!.getAttribute("aria-pressed")).toBe("true");
    expect(clanOption(el, "NRD").querySelector("svg")).toBeNull();
    expect(el.getClanTag()).toBe("NRD");
  });

  it("a quick hide then show never flickers", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click(); // hide, out
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
    await openMenu(el);
    staffOption(el)!.click(); // show, waits
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
    expect(button(el).getAttribute("aria-busy")).toBe("false");
    await answer(0, true, el); // the hide is stored, the show still to go
    expect(buttonStaff(el)).toBe("lead_mod");
    await answer(1, true, el);
    expect(buttonStaff(el)).toBe("lead_mod");
  });

  it("a show still shows at once", async () => {
    const el = await mount();
    broadcast(staff(false));
    await openMenu(el);
    staffOption(el)!.click();
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
    expect(button(el).getAttribute("aria-busy")).toBe("false");
  });
});

describe("pending saves and accounts", () => {
  it("another account doesn't see the last account's hide in progress", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click(); // account A: hide, out
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
    session.publicId = "pubother";
    broadcast(
      profile({
        publicId: "pubother",
        staffRole: "mod",
        showStaffTag: false,
      } as any),
    );
    await flush(el);
    // Account B has the tag off: shown hidden, no busy sign, no tick.
    expect(buttonStaff(el)).toBeNull();
    expect(button(el).getAttribute("aria-busy")).toBe("false");
    await openMenu(el);
    expect(staffOption(el)!.getAttribute("aria-pressed")).toBe("false");
  });

  it("another account doesn't see the last account's show in progress", async () => {
    const el = await mount();
    broadcast(staff(false));
    await openMenu(el);
    staffOption(el)!.click(); // account A: show, out
    await flush(el);
    session.publicId = "pubother";
    broadcast(
      profile({
        publicId: "pubother",
        staffRole: "mod",
        showStaffTag: false,
      } as any),
    );
    await flush(el);
    expect(buttonStaff(el)).toBeNull();
  });
});

describe("a show whose outcome stays unknown", () => {
  // The show fails without a definite answer and the recovery read fails too.
  async function unknownShow() {
    broadcastFreshUserMe.mockImplementationOnce(async () => false);
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(false));
    await openMenu(el);
    staffOption(el)!.click(); // show, out
    await flush(el);
    await answer(0, false, el); // timeout / network / 5xx
    await flush(el);
    return el;
  }

  it("keeps showing the tag, with no busy sign", async () => {
    const el = await unknownShow();
    expect(buttonStaff(el)).toBe("lead_mod");
    expect(button(el).getAttribute("aria-busy")).toBe("false");
  });

  it("a later fresh profile read for the account says what is stored", async () => {
    const el = await unknownShow();
    await openMenu(el); // the menu re-reads the profile, fresh
    await flush(el);
    expect(buttonStaff(el)).toBeNull();
  });

  it("a clan pick still sends a hide, and its confirmation ends it", async () => {
    const el = await unknownShow();
    // Hold the menu's own re-read, so only the hide can settle it.
    vi.mocked(getUserMe).mockImplementationOnce(() => new Promise(() => {}));
    await openMenu(el);
    expect(buttonStaff(el)).toBe("lead_mod");
    clanOption(el, "NRD").click();
    await flush(el);
    expect(puts.map((p) => p.show)).toEqual([true, false]);
    await answer(1, true, el);
    expect(buttonStaff(el)).toBeNull();
  });

  it("No tag still sends a hide", async () => {
    const el = await unknownShow();
    vi.mocked(getUserMe).mockImplementationOnce(() => new Promise(() => {}));
    await openMenu(el);
    el.querySelector<HTMLButtonElement>("#clan-tag-clear")!.click();
    await flush(el);
    expect(puts.map((p) => p.show)).toEqual([true, false]);
  });

  it("a read that started before the failure doesn't end it", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(false));
    // The menu's re-read starts now, before the show, and answers late.
    let answerRead: (v: unknown) => void = () => {};
    vi.mocked(getUserMe).mockImplementationOnce(
      () => new Promise((r) => (answerRead = r as (v: unknown) => void)),
    );
    await openMenu(el);
    staffOption(el)!.click();
    await flush(el);
    broadcastFreshUserMe.mockImplementationOnce(async () => false);
    await answer(0, false, el);
    expect(buttonStaff(el)).toBe("lead_mod");
    answerRead(staff(false)); // says off, but from before the show
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
  });

  it("a sign-out or another account ends it", async () => {
    const el = await unknownShow();
    session.publicId = "pubother";
    broadcast(
      profile({
        publicId: "pubother",
        staffRole: "mod",
        showStaffTag: false,
      } as any),
    );
    await flush(el);
    expect(buttonStaff(el)).toBeNull();
    // Back to the first account (stored off): nothing left over.
    session.publicId = "pubstaff";
    broadcast(staff(false));
    await flush(el);
    expect(buttonStaff(el)).toBeNull();
  });

  it("a hide confirmed while the failed show's re-read is out settles it", async () => {
    let failReread: () => void = () => {};
    broadcastFreshUserMe.mockImplementationOnce(
      () => new Promise((r) => (failReread = () => r(false))),
    );
    const el = await mount();
    broadcast(staff(false));
    await openMenu(el);
    staffOption(el)!.click(); // show, out
    await flush(el);
    await answer(0, false, el); // fails; its re-read hangs
    vi.mocked(getUserMe).mockImplementationOnce(() => new Promise(() => {}));
    await openMenu(el);
    el.querySelector<HTMLButtonElement>("#clan-tag-clear")!.click(); // hide
    await flush(el);
    await answer(1, true, el); // the hide is stored
    expect(buttonStaff(el)).toBeNull();
    failReread(); // the re-read gives up after the hide was confirmed
    await flush(el);
    expect(buttonStaff(el)).toBeNull();
  });

  it("a refused show (4xx) is known not stored and clears at once", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(false));
    await openMenu(el);
    staffOption(el)!.click();
    await flush(el);
    broadcastFreshUserMe.mockImplementationOnce(async () => false);
    await answer(0, false, el, { refused: true });
    expect(buttonStaff(el)).toBeNull();
  });
});

describe("a join while a show's outcome is unknown", () => {
  // Like the real read: noted as started now, then broadcast.
  async function rereadBroadcasts(): Promise<unknown> {
    const started = staffTagReadEpoch();
    await Promise.resolve();
    const current = me.current as UserMeResponse | false;
    if (current) {
      staffTagProfileRead(current.player.publicId, started);
      document.dispatchEvent(
        new CustomEvent("userMeResponse", { detail: current }),
      );
    }
    return current;
  }

  // The show's PUT fails and its recovery read fails too.
  async function unknownShow() {
    broadcastFreshUserMe.mockImplementationOnce(async () => false);
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(false));
    await openMenu(el);
    staffOption(el)!.click();
    await flush(el);
    await answer(0, false, el); // (picking it closed the menu)
    expect(buttonStaff(el)).toBe("lead_mod");
    expect(staffTagShowUnknown("pubstaff")).toBe(true);
    return el;
  }

  it("reads the profile, and the bar then shows it stored off", async () => {
    const el = await unknownShow();
    broadcastFreshUserMe.mockClear();
    broadcastFreshUserMe.mockImplementationOnce(rereadBroadcasts);
    await expect(el.getClanCheck()).resolves.toBe("ABC");
    await flush(el);
    expect(broadcastFreshUserMe).toHaveBeenCalledTimes(1);
    expect(staffTagShowUnknown("pubstaff")).toBe(false);
    expect(buttonStaff(el)).toBeNull();
  });

  it("reads the profile, and the bar then shows it stored on", async () => {
    const el = await unknownShow();
    // The show was stored after all; only its answer was lost.
    me.current = staff(true);
    broadcastFreshUserMe.mockImplementationOnce(rereadBroadcasts);
    await expect(el.getClanCheck()).resolves.toBe("ABC");
    await flush(el);
    expect(staffTagShowUnknown("pubstaff")).toBe(false);
    expect(buttonStaff(el)).toBe("lead_mod");
  });

  it("still joins when that read fails", async () => {
    const el = await unknownShow();
    broadcastFreshUserMe.mockImplementationOnce(async () => false);
    await expect(el.getClanCheck()).resolves.toBe("ABC");
    expect(buttonStaff(el)).toBe("lead_mod"); // still unknown: still shown
  });

  it("still joins when that read rejects", async () => {
    const el = await unknownShow();
    broadcastFreshUserMe.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    await expect(el.getClanCheck()).resolves.toBe("ABC");
  });

  it("joins at 2 s when that read is slow", async () => {
    const el = await unknownShow();
    broadcastFreshUserMe.mockImplementationOnce(() => new Promise(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      let joined: string | null | undefined;
      void el.getClanCheck().then((t) => (joined = t));
      await vi.advanceTimersByTimeAsync(STAFF_TAG_JOIN_WAIT_MS - 100);
      expect(joined).toBeUndefined();
      await vi.advanceTimersByTimeAsync(200);
      expect(joined).toBe("ABC");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a save then a slow read share one 2 s cap", async () => {
    const el = await unknownShow();
    // Hold the menu's own read, so the mark stays for the join to handle.
    vi.mocked(getUserMe).mockImplementationOnce(() => new Promise(() => {}));
    await openMenu(el);
    clanOption(el, "NRD").click(); // a hide, out
    await flush(el);
    broadcastFreshUserMe.mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      let joined: string | null | undefined;
      void el.getClanCheck().then((t) => (joined = t));
      await vi.advanceTimersByTimeAsync(1500);
      // The hide fails at 1.5 s (the mark stays); the join's read then hangs.
      puts[1].answer({ ok: false });
      await vi.advanceTimersByTimeAsync(400);
      expect(joined).toBeUndefined();
      await vi.advanceTimersByTimeAsync(200); // 2.1 s in all, not 3.5 s
      expect(joined).toBe("NRD");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a menu read that outlives its session", () => {
  // Opening the menu starts a fresh read; hold it until the test answers.
  async function openWithReadHeld(el: UsernameInputEl) {
    let answerRead: (v: unknown) => void = () => {};
    vi.mocked(getUserMe).mockImplementationOnce(
      () => new Promise((r) => (answerRead = r as (v: unknown) => void)),
    );
    await openMenu(el);
    return (v: unknown) => answerRead(v);
  }

  it("is dropped after a sign-out", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    const answerRead = await openWithReadHeld(el);
    button(el).click(); // close the menu
    // Sign out, as Auth and Main announce it.
    session.publicId = null;
    document.dispatchEvent(new Event("session-cleared"));
    broadcast(false);
    await flush(el);
    expect(buttonStaff(el)).toBeNull();
    answerRead(staff(true)); // the old account's profile arrives late
    await flush(el);
    expect(buttonStaff(el)).toBeNull();
    await openMenu(el);
    expect(staffOption(el)).toBeNull();
  });

  it("is dropped once another account holds the session", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    const answerRead = await openWithReadHeld(el);
    button(el).click();
    // Another tab signs in as someone else (a token refresh, no event).
    session.publicId = "pubother";
    broadcast(profile({ publicId: "pubother" }));
    await flush(el);
    expect(buttonStaff(el)).toBeNull();
    answerRead(staff(true)); // the old account's profile arrives late
    await flush(el);
    expect(buttonStaff(el)).toBeNull();
    vi.mocked(getUserMe).mockImplementationOnce(
      () => new Promise(() => {}), // keep the menu's own read out of it
    );
    await openMenu(el);
    expect(staffOption(el)).toBeNull(); // still the new account's (not staff)
  });

  it("still applies when the token just failed to refresh for now", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(false));
    const answerRead = await openWithReadHeld(el);
    session.publicId = null; // no session for now, no sign-out event
    answerRead(staff(true));
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
  });
});

describe("No tag for staff with no clan", () => {
  it("shows No tag while the staff tag shows, and it hides the tag", async () => {
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    expect(el.querySelector("#clan-tag-clear")).not.toBeNull();
    el.querySelector<HTMLButtonElement>("#clan-tag-clear")!.click();
    await flush(el);
    expect(puts.map((p) => p.show)).toEqual([false]);
  });

  it("is still there to retry after a failed hide", async () => {
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    el.querySelector<HTMLButtonElement>("#clan-tag-clear")!.click();
    await flush(el);
    await answer(0, false, el);
    await openMenu(el);
    expect(el.querySelector("#clan-tag-clear")).not.toBeNull();
  });

  it("stays hidden for non-staff with no clan, and staff with the tag off", async () => {
    session.publicId = "pubplain";
    const el = await mount();
    broadcast(profile({ publicId: "pubplain" }));
    await openMenu(el);
    expect(el.querySelector("#clan-tag-clear")).toBeNull();
    button(el).click();
    session.publicId = "pubstaff";
    broadcast(staff(false));
    await openMenu(el);
    expect(el.querySelector("#clan-tag-clear")).toBeNull();
  });
});

describe("home name bar and Settings stay in step", () => {
  type Modal = UserSettingModal & { updateComplete: Promise<unknown> };
  async function mountSettings(): Promise<Modal> {
    const s = document.createElement("user-setting") as Modal;
    document.body.appendChild(s);
    await s.updateComplete;
    s.open({ tab: "gameplay" });
    await s.updateComplete;
    return s;
  }
  const toggle = (s: HTMLElement) =>
    s.querySelector<HTMLElement & { checked: boolean }>(
      "setting-toggle#show-staff-tag-toggle",
    )!;

  it("a pick in the menu moves the Settings switch once saved", async () => {
    const el = await mount();
    broadcast(staff(true));
    const s = await mountSettings();
    expect(toggle(s).checked).toBe(true);
    await openMenu(el);
    clanOption(el, "NRD").click();
    await flush(el);
    await answer(0, true, el);
    await s.updateComplete;
    expect(toggle(s).checked).toBe(false);
  });

  const flipSettings = async (s: Modal, to: boolean) => {
    const input = toggle(s).querySelector<HTMLInputElement>("input")!;
    input.checked = to;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await flush(s);
  };

  it("a Settings save that fails after an older menu save was confirmed keeps the stored choice", async () => {
    const el = await mount();
    broadcast(staff(true));
    const s = await mountSettings();
    await openMenu(el);
    clanOption(el, "NRD").click(); // menu: off, out
    await flush(el);
    await flipSettings(s, false); // Settings: off, waits (its baseline: on)
    await answer(0, true, el); // the menu's off is stored
    await s.updateComplete;
    expect(toggle(s).checked).toBe(false);
    await answer(1, false, el); // Settings' own save fails
    await s.updateComplete;
    // Stored: off. It must not go back to the on it started from.
    expect(toggle(s).checked).toBe(false);
  });

  it("a failed Settings save rolls back even with a newer menu save waiting", async () => {
    const el = await mount();
    broadcast(staff(true));
    const s = await mountSettings();
    await flipSettings(s, false); // Settings: off, out
    await openMenu(el);
    clanOption(el, "NRD").click(); // menu: off, waits
    await flush(el);
    await answer(0, false, el); // Settings' save fails
    await s.updateComplete;
    expect(toggle(s).checked).toBe(true);
    await answer(1, false, el); // the menu's fails too (and no re-read)
    await s.updateComplete;
    expect(toggle(s).checked).toBe(true);
    expect(buttonStaff(el)).toBe("lead_mod");
  });

  it("a show from Settings shows on the bar at once, and goes if it fails", async () => {
    const el = await mount();
    broadcast(staff(false));
    const s = await mountSettings();
    await flipSettings(s, true);
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
    await answer(0, false, el);
    expect(buttonStaff(el)).toBeNull();
  });

  it("a clan pick while a Settings show is out still hides the tag", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(false));
    const s = await mountSettings();
    await flipSettings(s, true); // Settings: show, out
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
    expect(button(el).getAttribute("aria-busy")).toBe("false");
    await openMenu(el);
    clanOption(el, "NRD").click(); // bar: hide, waits behind it
    await flush(el);
    expect(button(el).getAttribute("aria-busy")).toBe("true");
    await answer(0, true, el); // the show is stored
    expect(buttonStaff(el)).toBe("lead_mod");
    await answer(1, true, el); // then the hide
    expect(puts.map((p) => p.show)).toEqual([true, false]);
    expect(buttonStaff(el)).toBeNull();
  });

  it("a show asked elsewhere, waiting behind a bar hide, keeps the tag up after the hide is stored", async () => {
    storeClan("ABC");
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click(); // bar: hide, out
    await flush(el);
    // A show from another caller (Settings uses the same queue).
    void saveStaffTagForTest("pubstaff", true);
    await flush(el);
    await answer(0, true, el); // the hide is stored
    expect(buttonStaff(el)).toBe("lead_mod"); // the show may still be
    await answer(1, true, el);
    expect(buttonStaff(el)).toBe("lead_mod");
  });

  it("picking the staff tag while a Settings hide is out still sends a show", async () => {
    const el = await mount();
    broadcast(staff(true));
    const s = await mountSettings();
    await flipSettings(s, false); // Settings: hide, out
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
    await openMenu(el);
    staffOption(el)!.click(); // bar: show, the later choice
    await flush(el);
    await answer(0, true, el); // Settings' hide is stored
    await answer(1, true, el); // then the bar's show
    expect(puts.map((p) => p.show)).toEqual([false, true]);
    expect(buttonStaff(el)).toBe("lead_mod");
    await s.updateComplete;
    expect(toggle(s).checked).toBe(true); // Settings ends on the last choice
  });

  it("the Settings switch after a bar save: the last choice wins on both", async () => {
    const el = await mount();
    broadcast(staff(false));
    const s = await mountSettings();
    await openMenu(el);
    staffOption(el)!.click(); // bar: show
    await flush(el);
    await answer(0, true, el);
    await s.updateComplete;
    expect(toggle(s).checked).toBe(true); // Settings follows the bar
    await flipSettings(s, false); // then Settings: hide, the last choice
    expect(buttonStaff(el)).toBe("lead_mod"); // shown until it's stored
    await answer(1, true, el);
    await s.updateComplete;
    expect(puts.map((p) => p.show)).toEqual([true, false]);
    expect(toggle(s).checked).toBe(false);
    expect(buttonStaff(el)).toBeNull();
  });

  it("a Settings show that fails keeps the tag up until the re-read answers", async () => {
    let answerReread: () => void = () => {};
    broadcastFreshUserMe.mockImplementationOnce(
      () => new Promise((r) => (answerReread = () => r(rereadAnswers()))),
    );
    const el = await mount();
    broadcast(staff(false));
    const s = await mountSettings();
    await flipSettings(s, true); // Settings: show, out
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
    await answer(0, false, el); // fails (it may still have been stored)
    expect(buttonStaff(el)).toBe("lead_mod");
    answerReread(); // the re-read answers: still off
    await flush(el);
    expect(buttonStaff(el)).toBeNull();
  });

  it("a failed Settings show that the re-read finds stored ends shown", async () => {
    let answerReread: () => void = () => {};
    broadcastFreshUserMe.mockImplementationOnce(
      () =>
        new Promise<false>((r) => {
          answerReread = () => {
            broadcast(staff(true)); // the server did store it
            r(false);
          };
        }),
    );
    const el = await mount();
    broadcast(staff(false));
    const s = await mountSettings();
    await flipSettings(s, true);
    await flush(el);
    await answer(0, false, el);
    expect(buttonStaff(el)).toBe("lead_mod");
    answerReread();
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
  });

  it("while a failed hide's re-read is out, picking the staff tag still sends a show", async () => {
    let answerReread: () => void = () => {};
    broadcastFreshUserMe.mockImplementationOnce(
      () => new Promise<false>((r) => (answerReread = () => r(false))),
    );
    const el = await mount();
    broadcast(staff(true));
    await openMenu(el);
    clanOption(el, "NRD").click(); // hide, out
    await flush(el);
    await answer(0, false, el); // fails; it may still have been stored
    expect(buttonStaff(el)).toBe("lead_mod");
    await openMenu(el);
    staffOption(el)!.click();
    await flush(el);
    expect(puts.map((p) => p.show)).toEqual([false, true]);
    answerReread();
    await flush(el);
  });

  it("a hide from Settings shows on the bar only once it is stored", async () => {
    const el = await mount();
    broadcast(staff(true));
    const s = await mountSettings();
    await flipSettings(s, false);
    await flush(el);
    expect(buttonStaff(el)).toBe("lead_mod");
    await answer(0, true, el);
    expect(buttonStaff(el)).toBeNull();
  });

  it("a Settings save dropped for a newer one goes back when nothing was stored", async () => {
    const el = await mount();
    broadcast(staff(true));
    const s = await mountSettings();
    await openMenu(el);
    clanOption(el, "NRD").click(); // menu: hide, out
    await flush(el);
    await flipSettings(s, false); // Settings: hide, waits
    await openMenu(el);
    staffOption(el)!.click(); // menu: show, drops the Settings save
    await flush(el);
    await answer(0, false, el); // the menu's hide fails
    await s.updateComplete;
    // Settings' save was dropped and nothing was stored: back to on.
    expect(toggle(s).checked).toBe(true);
    await answer(1, false, el); // the menu's show fails too (no re-read)
    await s.updateComplete;
    expect(toggle(s).checked).toBe(true);
    expect(buttonStaff(el)).toBe("lead_mod");
  });

  it("the Settings switch moves the button once saved", async () => {
    const el = await mount();
    broadcast(staff(true));
    const s = await mountSettings();
    const input = toggle(s).querySelector<HTMLInputElement>("input")!;
    input.checked = false;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await flush(el);
    await answer(0, true, el);
    await s.updateComplete;
    expect(buttonStaff(el)).toBeNull();
  });
});
