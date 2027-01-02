import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listMyScenarios: vi.fn(),
  listPublishedScenarios: vi.fn(),
  getPublishedScenario: vi.fn(),
  reportScenario: vi.fn(),
  getMyScenarioVote: vi.fn(),
  voteOnScenario: vi.fn(),
  downloadVersionDocument: vi.fn(),
  createScenario: vi.fn(),
  saveScenarioDocument: vi.fn(),
}));
vi.mock(
  "../../../src/client/scenario/ScenariosApi",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    ...api,
  }),
);

const steamHandoff = vi.hoisted(() => ({
  cancel: vi.fn(),
  launchSteam: vi.fn(),
}));
vi.mock("../../../src/client/SteamHandoff", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  launchSteam: steamHandoff.launchSteam,
}));

const workshop = vi.hoisted(() => ({ mirrorVoteToWorkshop: vi.fn() }));
vi.mock("../../../src/client/scenario/WorkshopVote", () => workshop);

const steam = vi.hoisted(() => ({
  refresh: vi.fn(),
  broadcast: vi.fn(),
  invalidate: vi.fn(),
  // The signed-in player's id as Auth knows it; null once signed out.
  session: { publicId: "first" as string | null },
}));
vi.mock("../../../src/client/Api", () => ({
  getApiBase: vi.fn(() => "https://api.test"),
  refreshSteamEntitlements: steam.refresh,
  invalidateUserMe: steam.invalidate,
}));
vi.mock("../../../src/client/Cosmetics", () => ({
  broadcastFreshUserMe: steam.broadcast,
}));
vi.mock("../../../src/client/Auth", () => ({
  getAuthHeader: vi.fn(async () => "Bearer t"),
  logOut: vi.fn(async () => {}),
  sessionSubOf: vi.fn(() => "sub-a"),
  isSessionActive: vi.fn(() => true),
  currentPublicId: () => steam.session.publicId,
}));
// Only the real refreshSteamEntitlements (importActual of Api) reads this.
vi.mock("../../../src/client/ApiBase", () => ({
  getApiBase: () => "https://api.test",
}));

// The offer counts its clicks: not a call or a timer of the purchase check's.
const track = vi.hoisted(() => vi.fn());
vi.mock("../../../src/client/tracking/Analytics", () => ({
  analytics: () => ({ track }),
  analyticsPlatform: () => "web",
}));

const userMe = vi.hoisted(() => ({
  last: null as { response: unknown } | null,
}));
vi.mock("../../../src/client/UserMeBroadcast", () => ({
  lastUserMeResponse: () => userMe.last,
  whenUserMeKnown: (run: (response: unknown) => void) => {
    if (userMe.last !== null) run(userMe.last.response);
    else
      document.addEventListener(
        "userMeResponse",
        (e) => run((e as CustomEvent).detail),
        { once: true },
      );
  },
}));

import { markFeatureSeen } from "../../../src/client/NewFeatures";
import type { PlayScenarioRequest } from "../../../src/client/scenario/BrowserPick";
import { newScenarioDocument } from "../../../src/client/scenario/ScenarioDocument";
import { takeNewDraft } from "../../../src/client/scenario/ScenarioEditorStart";
import { UserSettings } from "../../../src/client/UserSettings";
// A value import, so the module loads and the custom element registers.
import {
  AUTO_DLC_WINDOW_MS,
  resetDlcCallLog,
  LOCAL_DLC_POLL_MS,
  SCENARIO_DLC_APP_ID,
  SCENARIO_DLC_URL,
  type ScenarioBrowserModal,
} from "../../../src/client/scenario/ScenarioBrowserModal";

function published(n: number, extra: object = {}) {
  return {
    id: `scenario${String(n).padStart(14, "0")}`,
    name: `Scenario ${n}`,
    description: `About ${n}`,
    createdAt: "",
    latestVersion: 2,
    publishedAt: "2026-12-01T00:00:00Z",
    author: `author${n}`,
    kinds: ["scenario"],
    mapWidth: 1000,
    mapHeight: 500,
    nations: 12,
    playableNations: 12,
    players: 3,
    ...extra,
  };
}

/** What GET /scenarios/:id answers for published(n): its versions 1 and 2. */
function detailOf(n: number, extra: object = {}, latest: object = {}) {
  return {
    id: published(n).id,
    name: `Scenario ${n}`,
    description: `About ${n}`,
    createdAt: "",
    versions: [
      { version: 1, kinds: ["scenario"], hasDocument: true },
      { version: 2, kinds: ["scenario"], hasDocument: true, ...latest },
    ],
    remixedFrom: null,
    ...extra,
  };
}

const entitled = {
  response: { player: { publicId: "first", scenarioEditor: true, flares: [] } },
};
const notEntitled = {
  response: { player: { scenarioEditor: false, flares: [] } },
};

const flush = () => new Promise((r) => setTimeout(r, 0));

/** The Deluxe store page, tagged for a placement. */
const offerUrl = (campaign: string) =>
  `${SCENARIO_DLC_URL}?utm_source=openfront&utm_medium=link&utm_campaign=${campaign}&utm_content=web`;

async function settle(el: ScenarioBrowserModal) {
  await flush();
  await el.updateComplete;
}

async function browser(): Promise<ScenarioBrowserModal> {
  const el = document.createElement(
    "scenario-browser-modal",
  ) as ScenarioBrowserModal;
  document.body.replaceChildren(el);
  await el.updateComplete;
  el.open();
  await settle(el);
  return el;
}

async function click(el: ScenarioBrowserModal, selector: string) {
  // The picker renders outside its own element.
  const target = el.renderRoot.querySelector<HTMLElement>(selector);
  expect(target, selector).not.toBeNull();
  target!.click();
  await settle(el);
}

async function choose(el: ScenarioBrowserModal, index: number, value: string) {
  const select = el.querySelectorAll<HTMLSelectElement>(
    "[data-filters] select",
  )[index];
  select.value = value;
  select.dispatchEvent(new Event("change"));
  await settle(el);
}

const ids = (el: ScenarioBrowserModal) =>
  [...el.querySelectorAll<HTMLElement>("[data-scenario-id]")].map(
    (b) => b.dataset.scenarioId,
  );

describe("<scenario-browser-modal>", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    userMe.last = entitled;
    steam.session.publicId = "first";
    api.listPublishedScenarios.mockResolvedValue([published(1), published(2)]);
    api.listMyScenarios.mockResolvedValue([]);
    api.getPublishedScenario.mockResolvedValue("not_found");
    api.getMyScenarioVote.mockResolvedValue(null);
    history.replaceState(null, "", "/");
    // Remixing opens the editor, which only the Steam app offers.
    (window as { openfrontDesktop?: unknown }).openfrontDesktop = {
      steam: {},
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.replaceChildren();
    delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
  });

  it("marks the browser as alpha", async () => {
    const el = await browser();
    expect(el.querySelector("[data-alpha-badge]")?.textContent).toBe(
      "scenario_browser.alpha",
    );
  });

  it("lists published scenarios with what is known about each", async () => {
    const el = await browser();

    expect(api.listPublishedScenarios).toHaveBeenCalledWith(1, 24, {});
    expect(ids(el)).toEqual([published(1).id, published(2).id]);
    const card = el.querySelector("[data-scenario-id]")!;
    expect(card.textContent).toContain("Scenario 1");
    expect(card.textContent).toContain("scenario_browser.by_author");
    expect(card.textContent).toContain("1000×500");
    expect(card.querySelector('[data-kind="scenario"]')).not.toBeNull();
  });

  it("leaves out what a listing doesn't know", async () => {
    api.listPublishedScenarios.mockResolvedValue([
      published(1, {
        author: null,
        mapWidth: null,
        mapHeight: null,
        nations: null,
      }),
    ]);
    const el = await browser();

    const card = el.querySelector("[data-scenario-id]")!;
    expect(card.textContent).not.toContain("×");
    expect(card.textContent).toContain("scenario_browser.unknown_author");
  });

  it("rates a listing once it has enough votes", async () => {
    api.listPublishedScenarios.mockResolvedValue([
      published(1, { upvotes: 9, downvotes: 1 }),
      published(2, { upvotes: 3, downvotes: 1 }),
      published(3),
    ]);
    const el = await browser();

    const [rated, few, unknown] = el.querySelectorAll("[data-scenario-id]");
    expect(rated.textContent).toContain("scenario_browser.rating");
    expect(few.textContent).toContain("scenario_browser.not_rated");
    // An older API sends no counts: nothing to say.
    expect(unknown.textContent).not.toContain("scenario_browser.not_rated");
    expect(unknown.textContent).not.toContain("scenario_browser.rating");
  });

  it("sorts by rating through the API", async () => {
    const el = await browser();
    await choose(el, 2, "rated");

    expect(api.listPublishedScenarios).toHaveBeenLastCalledWith(1, 24, {
      sort: "rated",
    });
  });

  it("asks the maps tab for maps", async () => {
    const el = await browser();
    el.setActiveTab("maps");
    await settle(el);

    expect(api.listPublishedScenarios).toHaveBeenLastCalledWith(1, 24, {
      kind: "map",
    });
  });

  it("filters and sorts through the API, from the first page", async () => {
    const el = await browser();
    await choose(el, 0, "large");
    await choose(el, 1, "few");
    await choose(el, 2, "played");

    expect(api.listPublishedScenarios).toHaveBeenLastCalledWith(1, 24, {
      minTiles: 2_000_001,
      maxNations: 10,
      sort: "played",
    });
  });

  it("searches once typing pauses", async () => {
    const el = await browser();
    vi.useFakeTimers();
    const input = el.querySelector<HTMLInputElement>("[data-search]")!;
    for (const value of ["ba", "bal", "balk"]) {
      input.value = value;
      input.dispatchEvent(new Event("input"));
    }
    expect(api.listPublishedScenarios).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(300);
    expect(api.listPublishedScenarios).toHaveBeenCalledTimes(2);
    expect(api.listPublishedScenarios).toHaveBeenLastCalledWith(1, 24, {
      search: "balk",
    });
  });

  it("holds Load more while a new search waits to run", async () => {
    let resolvePage2!: (v: unknown) => void;
    const page1 = Array.from({ length: 24 }, (_, i) => published(i + 1));
    api.listPublishedScenarios
      .mockResolvedValueOnce(page1)
      .mockReturnValueOnce(new Promise((r) => (resolvePage2 = r)));
    const el = await browser();
    el.querySelector<HTMLElement>("[data-load-more]")!.click();
    const input = el.querySelector<HTMLInputElement>("[data-search]")!;
    input.value = "balk";
    input.dispatchEvent(new Event("input"));
    await el.updateComplete;

    // The old search's page 2 lands, and is dropped.
    resolvePage2([published(25)]);
    await settle(el);
    expect(ids(el)).toHaveLength(24);
    expect(
      el.querySelector<HTMLButtonElement>("[data-load-more]")?.disabled,
    ).toBe(true);
  });

  it("loads the next page, skipping what is already listed", async () => {
    const page1 = Array.from({ length: 24 }, (_, i) => published(i + 1));
    api.listPublishedScenarios
      .mockResolvedValueOnce(page1)
      .mockResolvedValueOnce([published(24), published(25)]);
    const el = await browser();
    await click(el, "[data-load-more]");

    expect(api.listPublishedScenarios).toHaveBeenLastCalledWith(2, 24, {});
    expect(ids(el)).toHaveLength(25);
    expect(el.querySelector("[data-load-more]")).toBeNull();
  });

  it("drops a page that lands after the filters changed", async () => {
    let resolveFirst!: (v: unknown) => void;
    api.listPublishedScenarios
      .mockReturnValueOnce(new Promise((r) => (resolveFirst = r)))
      .mockResolvedValueOnce([published(9)]);
    const el = await browser();
    await choose(el, 2, "played");
    resolveFirst([published(1)]);
    await settle(el);

    expect(ids(el)).toEqual([published(9).id]);
  });

  it("shows a failed load with a retry", async () => {
    api.listPublishedScenarios
      .mockResolvedValueOnce("request_failed")
      .mockResolvedValueOnce([published(1)]);
    const el = await browser();

    expect(el.querySelector("[data-scenario-error]")).not.toBeNull();
    await click(el, "[data-load-more]");
    expect(ids(el)).toEqual([published(1).id]);
  });

  it("lists the player's own published ones and searches them by name", async () => {
    api.listMyScenarios.mockResolvedValue([
      { ...published(1), latestVersion: 1 },
      { ...published(2), name: "Balkans", latestVersion: 3 },
      { ...published(3), latestVersion: null },
    ]);
    const el = await browser();
    el.setActiveTab("mine");
    await settle(el);

    expect(ids(el)).toEqual([published(1).id, published(2).id]);
    expect(el.querySelector("[data-filters] select")).toBeNull();
    const input = el.querySelector<HTMLInputElement>("[data-search]")!;
    input.value = "balk";
    input.dispatchEvent(new Event("input"));
    await settle(el);

    expect(ids(el)).toEqual([published(2).id]);
    expect(api.listMyScenarios).toHaveBeenCalledTimes(1);

    input.value = "desert";
    input.dispatchEvent(new Event("input"));
    await settle(el);
    expect(el.textContent).toContain("scenario_browser.empty");
    expect(el.textContent).not.toContain("scenario_picker.mine_empty");
  });

  it("reloads the player's own when the account changes", async () => {
    api.listMyScenarios
      .mockResolvedValueOnce([published(1)])
      .mockResolvedValueOnce([published(2)]);
    const el = await browser();
    el.setActiveTab("mine");
    await settle(el);
    const account = (publicId: string) =>
      new CustomEvent("userMeResponse", {
        detail: { player: { publicId, scenarioEditor: true, flares: [] } },
      });
    // The same account's profile again: same list.
    document.dispatchEvent(account("first"));
    await settle(el);
    expect(api.listMyScenarios).toHaveBeenCalledTimes(1);
    document.dispatchEvent(account("second"));
    await settle(el);

    expect(api.listMyScenarios).toHaveBeenCalledTimes(2);
    expect(ids(el)).toEqual([published(2).id]);
  });

  describe("editor button", () => {
    afterEach(() => localStorage.removeItem("scenario-editor-seen"));

    const button = (el: Element) =>
      el.querySelector<HTMLElement>("[data-open-editor]");

    it("opens the editor, marked New until it has been opened", async () => {
      const el = await browser();
      expect(button(el)!.querySelector("[data-new-badge]")).not.toBeNull();
      await click(el, "[data-open-editor]");
      expect(location.hash).toBe("#modal=scenario-editor");

      // The editor marks itself seen when it opens.
      markFeatureSeen("scenario-editor");
      await el.updateComplete;
      expect(button(el)).not.toBeNull();
      expect(button(el)!.querySelector("[data-new-badge]")).toBeNull();
    });

    it("isn't offered on the web, without the DLC, or in the picker", async () => {
      userMe.last = notEntitled;
      expect(button(await browser())).toBeNull();

      userMe.last = entitled;
      const picker = document.createElement("scenario-browser-picker");
      document.body.replaceChildren(picker);
      await picker.updateComplete;
      picker.open();
      await settle(picker);
      expect(
        picker.renderRoot.querySelector("[data-scenario-list]"),
      ).not.toBeNull();
      expect(picker.renderRoot.querySelector("[data-open-editor]")).toBeNull();

      delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
      expect(button(await browser())).toBeNull();
    });
  });

  describe("editor drawer", () => {
    const toggle = (el: Element) =>
      el.querySelector<HTMLButtonElement>("[data-editor-drawer-toggle]");
    const drawer = (el: Element) =>
      el.querySelector<HTMLElement>("[data-editor-drawer]");

    it("offers Deluxe under the header to a player without it", async () => {
      userMe.last = notEntitled;
      const el = await browser();
      expect(el.querySelector("[data-open-editor]")).toBeNull();
      expect(toggle(el)!.dataset.editorDrawerToggle).toBe("offer");
      expect(toggle(el)!.getAttribute("aria-expanded")).toBe("false");
      // Closed: on the page to slide shut, but out of reach, and without a
      // second copy of the purchase check.
      expect(drawer(el)!.hasAttribute("data-open")).toBe(false);
      expect(drawer(el)!.hasAttribute("inert")).toBe(true);
      expect(drawer(el)!.querySelector("[data-dlc-bought]")).toBeNull();

      await click(el, "[data-editor-drawer-toggle]");
      expect(toggle(el)!.getAttribute("aria-expanded")).toBe("true");
      expect(drawer(el)!.hasAttribute("data-open")).toBe(true);
      expect(drawer(el)!.hasAttribute("inert")).toBe(false);
      const offer = drawer(el)!.querySelector("deluxe-offer")!;
      expect(offer.variant).toBe("drawer");
      expect(offer.querySelector("a")!.href).toBe(
        offerUrl("scenario_editor_header"),
      );
      // The Steam app's "I've bought Deluxe" works here too.
      expect(drawer(el)!.querySelector("[data-dlc-bought]")).not.toBeNull();

      await click(el, "[data-editor-drawer] [data-deluxe-close]");
      expect(drawer(el)!.hasAttribute("data-open")).toBe(false);
    });

    it("counts a click on the button when it opens the drawer, not when it closes it", async () => {
      userMe.last = notEntitled;
      const el = await browser();
      await click(el, "[data-editor-drawer-toggle]");
      await click(el, "[data-editor-drawer-toggle]");
      const clicks = track.mock.calls.filter(
        ([e]) => e.placement === "scenario_header_button",
      );
      expect(clicks).toEqual([
        [
          {
            event: "editor_cta_click",
            placement: "scenario_header_button",
            variant: "deluxe_store",
          },
        ],
      ]);
    });

    it("counts a click before the account answers once it does, as theirs", async () => {
      // On the web, where who owns the game is the account's to say.
      delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
      userMe.last = null;
      const el = await browser();
      await click(el, "[data-editor-drawer-toggle]");
      const clicks = () =>
        track.mock.calls.filter(
          ([e]) => e.placement === "scenario_header_button",
        );
      expect(clicks()).toEqual([]);
      // It answers: they own the game.
      const ownsGame = { ...notEntitled.response, steamLicence: true };
      userMe.last = { response: ownsGame };
      document.dispatchEvent(
        new CustomEvent("userMeResponse", { detail: ownsGame }),
      );
      expect(clicks()).toEqual([
        [
          {
            event: "editor_cta_click",
            placement: "scenario_header_button",
            variant: "deluxe_store",
          },
        ],
      ]);
    });

    it("leaves Escape to a modal opened over the browser", async () => {
      userMe.last = notEntitled;
      const el = await browser();
      await click(el, "[data-editor-drawer-toggle]");
      const picker = document.createElement("scenario-browser-picker");
      document.body.appendChild(picker);
      await picker.updateComplete;
      picker.open();
      await settle(picker);
      (document.activeElement as HTMLElement | null)?.blur();
      expect(document.activeElement).toBe(document.body);
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle(el);
      expect(picker.isOpen()).toBe(false);
      expect(drawer(el)!.hasAttribute("data-open")).toBe(true);
      expect(el.isOpen()).toBe(true);
    });

    it("closes on Escape before the browser does, and gives focus back to its button", async () => {
      userMe.last = notEntitled;
      const el = await browser();
      await click(el, "[data-editor-drawer-toggle]");
      drawer(el)!.querySelector<HTMLElement>("[data-deluxe-close]")!.focus();
      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      document.activeElement!.dispatchEvent(escape);
      await el.updateComplete;
      expect(escape.defaultPrevented).toBe(true);
      expect(drawer(el)!.hasAttribute("data-open")).toBe(false);
      expect(el.isOpen()).toBe(true);
      expect(document.activeElement).toBe(toggle(el));
    });

    it("lets a click on the sidebar leave with the drawer open", async () => {
      userMe.last = notEntitled;
      const el = await browser();
      await click(el, "[data-editor-drawer-toggle]");
      expect(await el.confirmBeforeClose()).toBe(true);
    });

    it("points a Deluxe owner on the web to the Steam app", async () => {
      delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
      steamHandoff.launchSteam.mockClear();
      steamHandoff.cancel.mockClear();
      steamHandoff.launchSteam.mockReturnValue(steamHandoff.cancel);
      const el = await browser();
      expect(toggle(el)!.dataset.editorDrawerToggle).toBe("steam");
      await click(el, "[data-editor-drawer-toggle]");
      expect(steamHandoff.launchSteam).toHaveBeenCalledTimes(1);
      expect(track).toHaveBeenCalledWith({
        event: "editor_cta_click",
        placement: "scenario_header_button",
        variant: "web_access",
      });
      const link = drawer(el)!.querySelector<HTMLAnchorElement>(
        "[data-editor-steam-link]",
      )!;
      expect(link.href).toContain("/app/3560670/");
      link.addEventListener("click", (e) => e.preventDefault());
      link.click();
      expect(track).toHaveBeenCalledWith({
        event: "editor_cta_click",
        placement: "scenario_header",
        variant: "web_access",
      });
      expect(drawer(el)!.textContent).toContain("make_your_own.open_on_steam");
      expect(drawer(el)!.querySelector("deluxe-offer")).toBeNull();
      await click(el, "[data-editor-drawer-toggle]");
      expect(steamHandoff.launchSteam).toHaveBeenCalledTimes(1);
      expect(steamHandoff.cancel).toHaveBeenCalledTimes(1);
    });

    it("isn't there for a player who can open the editor, nor in the picker", async () => {
      const el = await browser();
      expect(el.querySelector("[data-open-editor]")).not.toBeNull();
      expect(toggle(el)).toBeNull();
      expect(drawer(el)).toBeNull();

      userMe.last = notEntitled;
      const picker = document.createElement("scenario-browser-picker");
      document.body.replaceChildren(picker);
      await picker.updateComplete;
      picker.open();
      await settle(picker);
      expect(
        picker.renderRoot.querySelector("[data-editor-drawer-toggle]"),
      ).toBeNull();
    });
  });

  describe("detail", () => {
    it("plays the pick solo or hosts it", async () => {
      const requests: PlayScenarioRequest[] = [];
      const listener = (e: Event) =>
        requests.push((e as CustomEvent<PlayScenarioRequest>).detail);
      document.addEventListener("play-scenario", listener);
      const el = await browser();
      el.setActiveTab("maps");
      await settle(el);
      await click(el, "[data-scenario-id]");
      await click(el, "[data-play-solo]");
      await click(el, "[data-host]");
      document.removeEventListener("play-scenario", listener);

      const pick = {
        kind: "map",
        entry: {
          id: published(1).id,
          name: "Scenario 1",
          description: "About 1",
          version: 2,
        },
      };
      expect(requests).toEqual([
        { mode: "solo", pick },
        { mode: "host", pick },
      ]);
    });

    it("offers the DLC instead without the entitlement", async () => {
      userMe.last = notEntitled;
      const el = await browser();
      await click(el, "[data-scenario-id]");

      expect(el.querySelector("[data-play-solo]")).toBeNull();
      expect(el.querySelector("[data-host]")).toBeNull();
      const link = el.querySelector<HTMLAnchorElement>("[data-dlc-offer] a")!;
      expect(link.href).toBe(offerUrl("scenario_offer"));
      expect(link.target).toBe("_blank");
    });

    // The web must behave exactly as before the purchase check existed: the
    // plain store link and nothing else.
    describe.each([["the web", undefined]])(
      "the DLC offer on %s",
      (_name, shell) => {
        beforeEach(() => {
          if (shell === undefined) {
            delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
          } else {
            (window as { openfrontDesktop?: unknown }).openfrontDesktop = shell;
          }
          vi.useFakeTimers({
            toFake: [
              "setInterval",
              "clearInterval",
              "setTimeout",
              "clearTimeout",
            ],
          });
          vi.stubGlobal("fetch", vi.fn());
          userMe.last = notEntitled;
        });
        afterEach(() => vi.unstubAllGlobals());

        async function offerHere() {
          const el = document.createElement(
            "scenario-browser-modal",
          ) as ScenarioBrowserModal;
          document.body.replaceChildren(el);
          await el.updateComplete;
          el.open();
          for (let i = 0; i < 5; i++) {
            await vi.advanceTimersByTimeAsync(10);
            await el.updateComplete;
          }
          (el.querySelector("[data-scenario-id]") as HTMLElement).click();
          for (let i = 0; i < 5; i++) {
            await vi.advanceTimersByTimeAsync(10);
            await el.updateComplete;
          }
          return el;
        }

        it("is the Deluxe offer and its store link, nothing more", async () => {
          const el = await offerHere();
          const offer = el.querySelector("[data-dlc-offer]")!;
          const text = (selector: string) =>
            offer
              .querySelector(selector)
              ?.textContent?.replace(/\s+/g, " ")
              .trim();
          expect(offer.querySelector("deluxe-offer")!.variant).toBe("card");
          expect(text(".deluxe-offer__copy")).toBe("deluxe_offer.editor_body");
          expect(
            [...offer.querySelectorAll<HTMLElement>("[data-deluxe-bonus]")].map(
              (b) => b.dataset.deluxeBonus,
            ),
          ).toEqual(["xp", "caps", "cosmetics"]);
          // Joining a friend's lobby is free: under the offer, not in it.
          expect(text("[data-lobby-free]")).toBe("scenario_browser.lobby_free");
          expect(text("deluxe-offer [data-lobby-free]")).toBeUndefined();
          // The one link: Deluxe's store page.
          const links = offer.querySelectorAll("a");
          expect(links).toHaveLength(1);
          expect(links[0].getAttribute("href")).toBe(
            offerUrl("scenario_offer"),
          );
          expect(links[0].target).toBe("_blank");
          expect(links[0].textContent?.trim()).toBe("scenario_browser.get_dlc");
          expect(el.querySelector("[data-dlc-bought]")).toBeNull();
          expect(el.querySelector("[data-dlc-status]")).toBeNull();
        });

        it("makes no call and creates no timer, whatever the player does", async () => {
          const el = await offerHere();
          const link =
            el.querySelector<HTMLAnchorElement>("[data-dlc-offer] a")!;
          link.addEventListener("click", (e) => e.preventDefault());
          link.click();
          window.dispatchEvent(new Event("focus"));
          document.dispatchEvent(new Event("visibilitychange"));
          await vi.advanceTimersByTimeAsync(60_000);
          expect(steam.refresh).not.toHaveBeenCalled();
          expect(steam.broadcast).not.toHaveBeenCalled();
          expect(fetch).not.toHaveBeenCalled();
          expect(vi.getTimerCount()).toBe(0);
          expect(el.querySelector("[data-dlc-status]")).toBeNull();
        });
      },
    );

    // The Android app must not send the player to another store: no offer,
    // as in the header, only that joining a lobby is free.
    it("offers nothing to buy in an Android-style shell", async () => {
      (window as { openfrontDesktop?: unknown }).openfrontDesktop = {};
      try {
        userMe.last = notEntitled;
        const el = await browser();
        await click(el, "[data-scenario-id]");
        expect(el.querySelector("[data-dlc-offer]")).toBeNull();
        // Who can play it, and that joining is free: no Play button unsaid.
        expect(
          el.querySelector("[data-dlc-owners-only]")?.textContent,
        ).toContain("deluxe_early_access.open_to_owners");
        expect(el.querySelector("[data-lobby-free]")).not.toBeNull();
        expect(el.querySelector('a[href*="steampowered"]')).toBeNull();
        expect(el.querySelector("[data-dlc-bought]")).toBeNull();
      } finally {
        delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
      }
    });

    // Promotions off in the Steam app: no offer, but checking a purchase
    // isn't a promotion.
    it("keeps the purchase check, and no offer, in the Steam app with promotions off", async () => {
      new UserSettings().setHideSaleBanners(true);
      try {
        userMe.last = notEntitled;
        const el = await browser();
        await click(el, "[data-scenario-id]");
        expect(el.querySelector("[data-dlc-offer]")).toBeNull();
        expect(el.querySelector('a[href*="steampowered"]')).toBeNull();
        expect(el.querySelector("[data-dlc-owners-only]")).not.toBeNull();
        expect(el.querySelector("[data-dlc-bought]")).not.toBeNull();
      } finally {
        new UserSettings().setHideSaleBanners(false);
      }
    });

    describe("DLC purchase check", () => {
      beforeEach(() => resetDlcCallLog());

      async function offer() {
        userMe.last = notEntitled;
        const el = await browser();
        await click(el, "[data-scenario-id]");
        return el;
      }
      const status = (el: ScenarioBrowserModal) =>
        el.querySelector<HTMLElement>("[data-dlc-status]")?.dataset.dlcStatus;
      const returnToPage = async (el: ScenarioBrowserModal) => {
        window.dispatchEvent(new Event("focus"));
        await settle(el);
      };
      const answer = (extra: object) => ({
        ok: true,
        answered: true,
        gained: false,
        scenarioEditor: false,
        ...extra,
      });

      it("checks on return only after the store link was clicked", async () => {
        steam.refresh.mockResolvedValue(answer({}));
        const el = await offer();
        await returnToPage(el);
        expect(steam.refresh).not.toHaveBeenCalled();

        const link = el.querySelector<HTMLAnchorElement>(
          "[data-dlc-offer] [data-deluxe-store]",
        )!;
        link.addEventListener("click", (e) => e.preventDefault());
        link.click();
        await returnToPage(el);
        expect(steam.refresh).toHaveBeenCalledTimes(1);
        expect(status(el)).toBe("not_yet");
      });

      it("makes at most one automatic check per store trip", async () => {
        steam.refresh.mockResolvedValue(answer({}));
        const el = await offer();
        const link = el.querySelector<HTMLAnchorElement>(
          "[data-dlc-offer] [data-deluxe-store]",
        )!;
        link.addEventListener("click", (e) => e.preventDefault());
        link.click();
        await returnToPage(el);
        expect(status(el)).toBe("not_yet");
        await returnToPage(el);
        document.dispatchEvent(new Event("visibilitychange"));
        await settle(el);
        expect(steam.refresh).toHaveBeenCalledTimes(1);

        // A second trip while the first check's retries are waiting is
        // covered by them: no second chain.
        link.click();
        await returnToPage(el);
        expect(steam.refresh).toHaveBeenCalledTimes(1);
      });

      it("checks when the tab becomes visible again", async () => {
        steam.refresh.mockResolvedValue(answer({}));
        const el = await offer();
        el.querySelector<HTMLAnchorElement>(
          "[data-dlc-offer] [data-deluxe-store]",
        )!.addEventListener("click", (e) => e.preventDefault());
        el.querySelector<HTMLElement>(
          "[data-dlc-offer] [data-deluxe-store]",
        )!.click();
        document.dispatchEvent(new Event("visibilitychange"));
        await settle(el);
        expect(steam.refresh).toHaveBeenCalledTimes(1);
      });

      it("re-reads the profile and drops the offer once the DLC is found", async () => {
        steam.refresh.mockResolvedValue(
          answer({ gained: true, scenarioEditor: true }),
        );
        steam.broadcast.mockImplementation(async () => {
          document.dispatchEvent(
            new CustomEvent("userMeResponse", { detail: entitled.response }),
          );
          return entitled.response;
        });
        const el = await offer();
        expect(el.querySelector("[data-dlc-offer]")).not.toBeNull();
        await click(el, "[data-dlc-bought]");
        expect(steam.broadcast).toHaveBeenCalledTimes(1);
        expect(el.querySelector("[data-dlc-offer]")).toBeNull();
        expect(el.querySelector("[data-play-solo]")).not.toBeNull();
      });

      it("says so when the profile re-read fails, and can retry", async () => {
        steam.refresh.mockResolvedValue(answer({ scenarioEditor: true }));
        steam.broadcast.mockResolvedValue(false);
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        expect(status(el)).toBe("failed");
        expect(
          el.querySelector<HTMLButtonElement>("[data-dlc-bought]")!.disabled,
        ).toBe(false);
      });

      it("drops a failed profile read that lands after the account changed", async () => {
        steam.refresh.mockResolvedValue(answer({ scenarioEditor: true }));
        steam.broadcast.mockImplementation(async () => {
          document.dispatchEvent(
            new CustomEvent("userMeResponse", { detail: false }),
          );
          return false;
        });
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        expect(status(el)).toBeUndefined();
      });

      it("takes the verified profile when the helper didn't publish it", async () => {
        userMe.last = {
          response: {
            player: { publicId: "first", scenarioEditor: false, flares: [] },
          },
        };
        steam.refresh.mockResolvedValue(answer({ scenarioEditor: true }));
        // Resolves the profile without dispatching it: a newer read owns that.
        steam.broadcast.mockResolvedValue(entitled.response);
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, "[data-dlc-bought]");
        expect(el.querySelector("[data-dlc-offer]")).toBeNull();
        expect(el.querySelector("[data-play-solo]")).not.toBeNull();
      });

      it("publishes the verified profile itself, for the other screens too", async () => {
        userMe.last = {
          response: {
            player: { publicId: "first", scenarioEditor: false, flares: [] },
          },
        };
        steam.refresh.mockResolvedValue(answer({ scenarioEditor: true }));
        steam.broadcast.mockResolvedValue(entitled.response);
        const heard: unknown[] = [];
        const listen = (e: Event) => heard.push((e as CustomEvent).detail);
        document.addEventListener("userMeResponse", listen);
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, "[data-dlc-bought]");
        document.removeEventListener("userMeResponse", listen);
        expect(heard).toEqual([entitled.response]);
      });

      it("doesn't publish a profile read across a sign-out", async () => {
        userMe.last = {
          response: {
            player: { publicId: "first", scenarioEditor: false, flares: [] },
          },
        };
        steam.refresh.mockResolvedValue(answer({ scenarioEditor: true }));
        steam.broadcast.mockImplementation(async () => {
          // Signed out while the read ran; the helper refused to publish it.
          steam.session.publicId = null;
          return entitled.response;
        });
        const heard: unknown[] = [];
        const listen = (e: Event) => heard.push((e as CustomEvent).detail);
        document.addEventListener("userMeResponse", listen);
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, "[data-dlc-bought]");
        document.removeEventListener("userMeResponse", listen);
        expect(heard).toEqual([]);
        expect(el.querySelector("[data-dlc-offer]")).not.toBeNull();
      });

      it("doesn't publish from a modal that left the page meanwhile", async () => {
        userMe.last = {
          response: {
            player: { publicId: "first", scenarioEditor: false, flares: [] },
          },
        };
        steam.refresh.mockResolvedValue(answer({ scenarioEditor: true }));
        let finish!: (v: unknown) => void;
        steam.broadcast.mockReturnValue(new Promise((r) => (finish = r)));
        const heard: unknown[] = [];
        const listen = (e: Event) => heard.push((e as CustomEvent).detail);
        document.addEventListener("userMeResponse", listen);
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, "[data-dlc-bought]");
        el.remove();
        finish(entitled.response);
        await settle(el);
        document.removeEventListener("userMeResponse", listen);
        expect(heard).toEqual([]);
      });

      it("doesn't replace a profile that landed while its read was running", async () => {
        userMe.last = {
          response: {
            player: { publicId: "first", scenarioEditor: false, flares: [] },
          },
        };
        steam.refresh.mockResolvedValue(answer({ scenarioEditor: true }));
        steam.broadcast.mockImplementation(async () => {
          // A newer, entitled profile is published; this read is the older.
          document.dispatchEvent(
            new CustomEvent("userMeResponse", { detail: entitled.response }),
          );
          return {
            player: { publicId: "first", scenarioEditor: false, flares: [] },
          };
        });
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, "[data-dlc-bought]");
        expect(el.querySelector("[data-dlc-offer]")).toBeNull();
        expect(status(el)).toBeUndefined();
      });

      it("keeps the button off until the profile re-read finishes", async () => {
        steam.refresh.mockResolvedValue(answer({ scenarioEditor: true }));
        let finish!: (v: unknown) => void;
        steam.broadcast.mockReturnValue(new Promise((r) => (finish = r)));
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        const button = () =>
          el.querySelector<HTMLButtonElement>("[data-dlc-bought]")!;
        expect(button().disabled).toBe(true);
        expect(button().textContent).toContain("scenario_browser.dlc_checking");
        // A second click while the profile is read spends no check.
        button().click();
        await settle(el);
        expect(steam.refresh).toHaveBeenCalledTimes(1);

        finish(false);
        await settle(el);
        expect(status(el)).toBe("failed");
        expect(button().disabled).toBe(false);
      });

      it("says Deluxe isn't visible when the refreshed profile still lacks it", async () => {
        userMe.last = {
          response: {
            player: { publicId: "first", scenarioEditor: false, flares: [] },
          },
        };
        steam.refresh.mockResolvedValue(answer({ scenarioEditor: true }));
        steam.broadcast.mockResolvedValue({
          player: { publicId: "first", scenarioEditor: false, flares: [] },
        });
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, "[data-dlc-bought]");
        expect(status(el)).toBe("not_yet");
      });

      it("ignores a refreshed profile of another account", async () => {
        steam.refresh.mockResolvedValue(answer({ scenarioEditor: true }));
        steam.broadcast.mockResolvedValue({
          player: {
            publicId: "someone-else",
            scenarioEditor: true,
            flares: [],
          },
        });
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        expect(el.querySelector("[data-dlc-offer]")).not.toBeNull();
      });

      it("checks a store return held back by the cooldown once it ends", async () => {
        steam.refresh.mockResolvedValue({
          ok: false,
          code: "rate_limited",
          retryAfterSeconds: 90,
        });
        const timers: { fn: () => void; ms: number }[] = [];
        const realSetTimeout = globalThis.setTimeout;
        vi.spyOn(globalThis, "setTimeout").mockImplementation(((
          fn: () => void,
          ms?: number,
        ) => {
          if (ms === 90_000) {
            timers.push({ fn, ms });
            return 0;
          }
          return realSetTimeout(fn, ms);
        }) as typeof setTimeout);
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        expect(status(el)).toBe("rate_limited");
        const link = el.querySelector<HTMLAnchorElement>(
          "[data-dlc-offer] [data-deluxe-store]",
        )!;
        link.addEventListener("click", (e) => e.preventDefault());
        link.click();
        await returnToPage(el);
        expect(steam.refresh).toHaveBeenCalledTimes(1);

        steam.refresh.mockResolvedValue(answer({}));
        timers[0].fn();
        await settle(el);
        expect(steam.refresh).toHaveBeenCalledTimes(2);
        expect(status(el)).toBe("not_yet");
        // That was the trip's one automatic check.
        await returnToPage(el);
        expect(steam.refresh).toHaveBeenCalledTimes(2);
      });

      it("doesn't check while the modal is closed", async () => {
        steam.refresh.mockResolvedValue(answer({}));
        const el = await offer();
        el.querySelector<HTMLAnchorElement>(
          "[data-dlc-offer] [data-deluxe-store]",
        )!.addEventListener("click", (e) => e.preventDefault());
        el.querySelector<HTMLElement>(
          "[data-dlc-offer] [data-deluxe-store]",
        )!.click();
        el.close();
        await settle(el);
        await returnToPage(el);
        expect(steam.refresh).not.toHaveBeenCalled();
      });

      it("makes one call when focus and visibilitychange fire together", async () => {
        steam.refresh.mockResolvedValue(answer({}));
        const el = await offer();
        el.querySelector<HTMLAnchorElement>(
          "[data-dlc-offer] [data-deluxe-store]",
        )!.addEventListener("click", (e) => e.preventDefault());
        el.querySelector<HTMLElement>(
          "[data-dlc-offer] [data-deluxe-store]",
        )!.click();
        window.dispatchEvent(new Event("focus"));
        document.dispatchEvent(new Event("visibilitychange"));
        await settle(el);
        expect(steam.refresh).toHaveBeenCalledTimes(1);
      });

      it("drops an answer that lands after the account changed", async () => {
        let resolve!: (v: unknown) => void;
        steam.refresh.mockReturnValue(new Promise((r) => (resolve = r)));
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        document.dispatchEvent(
          new CustomEvent("userMeResponse", {
            detail: { player: { publicId: "other", flares: [] } },
          }),
        );
        resolve({ ok: false, code: "rate_limited", retryAfterSeconds: 90 });
        await settle(el);
        expect(status(el)).toBeUndefined();
        expect(
          el.querySelector<HTMLButtonElement>("[data-dlc-bought]")!.disabled,
        ).toBe(false);
      });

      it("forgets the store trip when the account changes", async () => {
        steam.refresh.mockResolvedValue(answer({}));
        const el = await offer();
        el.querySelector<HTMLAnchorElement>(
          "[data-dlc-offer] [data-deluxe-store]",
        )!.addEventListener("click", (e) => e.preventDefault());
        el.querySelector<HTMLElement>(
          "[data-dlc-offer] [data-deluxe-store]",
        )!.click();
        document.dispatchEvent(
          new CustomEvent("userMeResponse", {
            detail: { player: { publicId: "other", flares: [] } },
          }),
        );
        await returnToPage(el);
        expect(steam.refresh).not.toHaveBeenCalled();
      });

      it("lifts the cooldown after the modal is re-attached", async () => {
        steam.refresh.mockResolvedValue({
          ok: false,
          code: "rate_limited",
          retryAfterSeconds: 90,
        });
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        expect(status(el)).toBe("rate_limited");
        const parent = el.parentElement!;
        el.remove();
        // The cooldown ran out while detached.
        (el as unknown as { dlcCooldownUntil: number }).dlcCooldownUntil =
          Date.now() - 1;
        parent.append(el);
        await settle(el);
        expect(
          el.querySelector<HTMLButtonElement>("[data-dlc-bought]")!.disabled,
        ).toBe(false);
      });

      it("drops the old account's cooldown when re-attached under another account", async () => {
        steam.refresh.mockResolvedValue({
          ok: false,
          code: "rate_limited",
          retryAfterSeconds: 3600,
        });
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        expect(status(el)).toBe("rate_limited");
        const parent = el.parentElement!;
        el.remove();
        // Another account signs in while this is detached: no listener heard.
        userMe.last = {
          response: {
            player: { publicId: "other", scenarioEditor: false, flares: [] },
          },
        };
        parent.append(el);
        await settle(el);
        expect(status(el)).toBeUndefined();
        expect(
          el.querySelector<HTMLButtonElement>("[data-dlc-bought]")!.disabled,
        ).toBe(false);
      });

      it("offers no check when signed out", async () => {
        userMe.last = null;
        const el = await browser();
        await click(el, "[data-scenario-id]");
        expect(el.querySelector("[data-dlc-offer]")).not.toBeNull();
        expect(el.querySelector("[data-dlc-bought]")).toBeNull();
      });

      it("says the DLC isn't visible yet", async () => {
        steam.refresh.mockResolvedValue(answer({}));
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        expect(status(el)).toBe("not_yet");
        expect(steam.broadcast).not.toHaveBeenCalled();
      });

      it("says Steam couldn't be reached", async () => {
        steam.refresh.mockResolvedValue(answer({ answered: false }));
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        expect(status(el)).toBe("unreachable");
      });

      it("waits out a 429, then allows another check", async () => {
        steam.refresh.mockResolvedValue({
          ok: false,
          code: "rate_limited",
          retryAfterSeconds: 90,
        });
        const timers: { fn: () => void; ms: number }[] = [];
        const realSetTimeout = globalThis.setTimeout;
        vi.spyOn(globalThis, "setTimeout").mockImplementation(((
          fn: () => void,
          ms?: number,
        ) => {
          if (ms === 90_000) {
            timers.push({ fn, ms });
            return 0;
          }
          return realSetTimeout(fn, ms);
        }) as typeof setTimeout);
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        expect(status(el)).toBe("rate_limited");
        expect(
          el.querySelector<HTMLButtonElement>("[data-dlc-bought]")!.disabled,
        ).toBe(true);
        await returnToPage(el);
        expect(steam.refresh).toHaveBeenCalledTimes(1);

        const timer = timers.find((t) => t.ms === 90_000);
        expect(timer).toBeDefined();
        timer!.fn();
        await settle(el);
        expect(status(el)).toBeUndefined();
        expect(
          el.querySelector<HTMLButtonElement>("[data-dlc-bought]")!.disabled,
        ).toBe(false);
      });

      // The 10s / 30s retry timers are captured, not run: a test fires them.
      const timers: { id: number; fn: () => void; ms: number }[] = [];
      const cleared: number[] = [];
      const captureRetryTimers = () => {
        timers.length = 0;
        cleared.length = 0;
        const realSetTimeout = globalThis.setTimeout;
        const realClearTimeout = globalThis.clearTimeout;
        let next = 1000;
        vi.spyOn(globalThis, "setTimeout").mockImplementation(((
          fn: () => void,
          ms?: number,
        ) => {
          if (ms === 10_000 || ms === 30_000 || ms === 2_500) {
            const id = ++next;
            timers.push({ id, fn, ms });
            return id as never;
          }
          return realSetTimeout(fn, ms);
        }) as typeof setTimeout);
        vi.spyOn(globalThis, "clearTimeout").mockImplementation(((
          id?: number,
        ) => {
          cleared.push(id as number);
          return realClearTimeout(id);
        }) as typeof clearTimeout);
      };
      const fireTimer = async (el: ScenarioBrowserModal, i: number) => {
        timers[i].fn();
        await settle(el);
      };

      describe("retrying an automatic check", () => {
        beforeEach(captureRetryTimers);
        const retryTimers = () => timers.filter((t) => t.ms <= 30_000);
        const storeTrip = async (el: ScenarioBrowserModal) => {
          const link = el.querySelector<HTMLAnchorElement>(
            "[data-dlc-offer] [data-deluxe-store]",
          )!;
          link.addEventListener("click", (e) => e.preventDefault());
          link.click();
          await returnToPage(el);
        };
        const fire = async (el: ScenarioBrowserModal, i: number) => {
          timers[i].fn();
          await settle(el);
        };

        it("looks again after +10s, then +30s, then stops: three checks in all", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          expect(retryTimers().map((t) => t.ms)).toEqual([10_000]);
          await fire(el, 0);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
          expect(retryTimers().map((t) => t.ms)).toEqual([10_000, 30_000]);
          await fire(el, 1);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          expect(retryTimers()).toHaveLength(2);
          expect(status(el)).toBe("not_yet");
          // The first carries the trigger; its retries add "_retry".
          expect(steam.refresh.mock.calls).toEqual([
            ["return"],
            ["return_retry"],
            ["return_retry"],
          ]);
        });

        it("stops once a retry unlocks", async () => {
          steam.refresh.mockResolvedValueOnce(answer({}));
          steam.refresh.mockResolvedValueOnce(answer({ scenarioEditor: true }));
          steam.broadcast.mockResolvedValue(entitled.response);
          const el = await offer();
          await storeTrip(el);
          await fire(el, 0);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
          expect(steam.broadcast).toHaveBeenCalledTimes(1);
          expect(retryTimers()).toHaveLength(1);
        });

        it.each([
          ["a 429", { ok: false, code: "rate_limited", retryAfterSeconds: 90 }],
          ["Steam not answering", answer({ answered: false })],
          ["a failure", { ok: false, code: "failed" }],
          ["an unlinked account", { ok: false, code: "steam_not_linked" }],
        ])("doesn't retry after %s", async (_name, result) => {
          steam.refresh.mockResolvedValueOnce(answer({}));
          steam.refresh.mockResolvedValueOnce(result);
          const el = await offer();
          await storeTrip(el);
          await fire(el, 0);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
          // The retry timer at hand is the only one ever set.
          expect(retryTimers()).toHaveLength(1);
        });

        it("a 429 on a retry leaves the manual button showing the cooldown", async () => {
          steam.refresh.mockResolvedValueOnce(answer({}));
          steam.refresh.mockResolvedValueOnce({
            ok: false,
            code: "rate_limited",
            retryAfterSeconds: 90,
          });
          const el = await offer();
          await storeTrip(el);
          await fire(el, 0);
          expect(status(el)).toBe("rate_limited");
          expect(
            el.querySelector<HTMLButtonElement>("[data-dlc-bought]")!.disabled,
          ).toBe(true);
        });

        it("never retries a manual check, and labels it", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await click(el, "[data-dlc-bought]");
          expect(status(el)).toBe("not_yet");
          expect(steam.refresh).toHaveBeenCalledWith("button");
          expect(retryTimers()).toHaveLength(0);
        });

        it("a manual click replaces a waiting retry", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          const waiting = timers[0].id;
          await click(el, "[data-dlc-bought]");
          expect(cleared).toContain(waiting);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
          expect(retryTimers()).toHaveLength(1);
        });

        it("is cancelled when the modal closes", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          const waiting = timers[0];
          el.close();
          await settle(el);
          expect(cleared).toContain(waiting.id);
          // Even a timer that slipped through does nothing.
          await fire(el, 0);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
        });

        it("is cancelled when the modal is removed", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          const waiting = timers[0];
          el.remove();
          expect(cleared).toContain(waiting.id);
          waiting.fn();
          await settle(el);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
        });

        it("is cancelled when the account changes", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          const waiting = timers[0];
          document.dispatchEvent(
            new CustomEvent("userMeResponse", {
              detail: {
                player: {
                  publicId: "other",
                  scenarioEditor: false,
                  flares: [],
                },
              },
            }),
          );
          await settle(el);
          expect(cleared).toContain(waiting.id);
          await fire(el, 0);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
        });

        it("never overlaps a check in flight", async () => {
          steam.refresh.mockResolvedValueOnce(answer({}));
          const el = await offer();
          await storeTrip(el);
          // The retry is on the wire, unanswered.
          let finish!: (v: unknown) => void;
          steam.refresh.mockReturnValueOnce(new Promise((r) => (finish = r)));
          await fire(el, 0);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
          // The same timer fires again, a late duplicate, into that check.
          await fire(el, 0);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
          finish(answer({}));
          await settle(el);
        });

        it("waits for the page to be visible before spending a retry", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          const hidden = vi
            .spyOn(document, "visibilityState", "get")
            .mockReturnValue("hidden");
          await fire(el, 0);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          hidden.mockReturnValue("visible");
          document.dispatchEvent(new Event("visibilitychange"));
          await settle(el);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
          expect(steam.refresh).toHaveBeenLastCalledWith("return_retry");
          // Its own retry follows the chain as usual.
          expect(retryTimers()).toHaveLength(2);
          // And the page coming back again spends nothing more.
          document.dispatchEvent(new Event("visibilitychange"));
          await settle(el);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
        });

        it("a retry waiting for visibility is dropped when the modal closes", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          const hidden = vi
            .spyOn(document, "visibilityState", "get")
            .mockReturnValue("hidden");
          await fire(el, 0);
          el.close();
          await settle(el);
          hidden.mockReturnValue("visible");
          document.dispatchEvent(new Event("visibilitychange"));
          await settle(el);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
        });

        it("a retry waiting for visibility is dropped on an account change", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          const hidden = vi
            .spyOn(document, "visibilityState", "get")
            .mockReturnValue("hidden");
          await fire(el, 0);
          document.dispatchEvent(
            new CustomEvent("userMeResponse", { detail: false }),
          );
          await settle(el);
          hidden.mockReturnValue("visible");
          document.dispatchEvent(new Event("visibilitychange"));
          await settle(el);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
        });

        it("keeps the chain through a moment of another card's detail loading", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          const priv = el as unknown as {
            detail: { kind: string } | null;
          };
          const shown = priv.detail!.kind;
          priv.detail!.kind = "loading";
          await fire(el, 0);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          // Put off, not dropped: a short timer stands in for the retry.
          expect(timers[timers.length - 1].ms).toBe(2_500);
          priv.detail!.kind = shown;
          await fire(el, timers.length - 1);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
          expect(steam.refresh).toHaveBeenLastCalledWith("return_retry");
        });

        it("drops a retry put off for loading once the modal closes", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          const priv = el as unknown as { detail: { kind: string } };
          priv.detail.kind = "loading";
          await fire(el, 0);
          const waiting = timers[timers.length - 1];
          el.close();
          await settle(el);
          expect(cleared).toContain(waiting.id);
          await fire(el, timers.length - 1);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
        });

        it("frees the budget once the window has passed", async () => {
          let now = Date.now();
          vi.spyOn(Date, "now").mockImplementation(() => now);
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          await fire(el, 0);
          await fire(el, 1);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          // Past the server's 120s, still inside the client's margin.
          now += 121_000;
          await storeTrip(el);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          now += AUTO_DLC_WINDOW_MS - 121_000 - 1;
          await storeTrip(el);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          now += 2;
          await returnToPage(el);
          expect(steam.refresh).toHaveBeenCalledTimes(4);
          expect(steam.refresh).toHaveBeenLastCalledWith("return");
        });

        it("counts the checks of every browser and picker for the account", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          await fire(el, 0);
          await fire(el, 1);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          // Another element (the Solo picker) has its own state, not the count.
          const other = await offer();
          await storeTrip(other);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
        });

        it("puts a store trip back when no request could be sent", async () => {
          steam.refresh.mockResolvedValueOnce({ ok: false, code: "not_sent" });
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          expect(status(el)).toBe("failed");
          // Not counted, and the next return checks it.
          await returnToPage(el);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
          expect(status(el)).toBe("not_yet");
          await fire(el, 0);
          await fire(el, 1);
          // Three that went out in all (the unsent one wasn't counted).
          expect(steam.refresh).toHaveBeenCalledTimes(4);
        });

        it("arms no retry for an answer that lands after the modal closed", async () => {
          let finish!: (v: unknown) => void;
          steam.refresh.mockReturnValueOnce(new Promise((r) => (finish = r)));
          const el = await offer();
          await storeTrip(el);
          el.close();
          await settle(el);
          finish(answer({}));
          await settle(el);
          expect(retryTimers()).toHaveLength(0);
        });

        it("arms no cooldown timer for a 429 that lands after detaching", async () => {
          let finish!: (v: unknown) => void;
          steam.refresh.mockReturnValueOnce(new Promise((r) => (finish = r)));
          let now = Date.now();
          vi.spyOn(Date, "now").mockImplementation(() => now);
          const el = await offer();
          const click1 = click(el, "[data-dlc-bought]");
          el.remove();
          const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
          finish({ ok: false, code: "rate_limited", retryAfterSeconds: 3600 });
          await click1;
          await settle(el);
          expect(
            setTimeoutSpy.mock.calls.some(([, ms]) => ms === 3_600_000),
          ).toBe(false);
          // The deadline is kept: reattached, the wait resumes.
          document.body.appendChild(el);
          await settle(el);
          expect(status(el)).toBe("rate_limited");
          // And it ends: reattaching armed the timer for what's left of it.
          const armed = setTimeoutSpy.mock.calls.filter(
            ([, ms]) => typeof ms === "number" && ms > 3_500_000,
          );
          expect(armed).toHaveLength(1);
          now += 3_600_001;
          (armed[0][0] as () => void)();
          await settle(el);
          expect(status(el)).toBeUndefined();
          expect(
            el.querySelector<HTMLButtonElement>("[data-dlc-bought]")!.disabled,
          ).toBe(false);
        });

        it("forgets a failed profile read, so the next reader reads it again", async () => {
          steam.refresh.mockResolvedValue(answer({ scenarioEditor: true }));
          steam.broadcast.mockResolvedValue(false);
          const el = await offer();
          await click(el, "[data-dlc-bought]");
          expect(status(el)).toBe("failed");
          expect(steam.invalidate).toHaveBeenCalledTimes(1);
        });

        it("spends no more than 3 automatic checks in a window", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await storeTrip(el);
          await fire(el, 0);
          await fire(el, 1);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          // The chain is over, the window isn't: a new trip waits.
          await storeTrip(el);
          await storeTrip(el);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          expect(status(el)).toBe("not_yet");
          // The manual button is not held to it.
          steam.refresh.mockResolvedValueOnce(answer({}));
          await click(el, "[data-dlc-bought]");
          expect(steam.refresh).toHaveBeenCalledTimes(4);
          expect(steam.refresh).toHaveBeenLastCalledWith("button");
        });

        it.each([
          [300, "scenario_browser.dlc_rate_limited"],
          [86_400, "scenario_browser.dlc_rate_limited_daily"],
        ])(
          "tells a daily cap from a short wait (Retry-After %i)",
          async (retryAfterSeconds, key) => {
            steam.refresh.mockResolvedValueOnce({
              ok: false,
              code: "rate_limited",
              retryAfterSeconds,
            });
            const el = await offer();
            await click(el, "[data-dlc-bought]");
            expect(status(el)).toBe("rate_limited");
            const text = el.querySelector("[data-dlc-status]")!.textContent!;
            expect(text).toContain(key);
            // The short message is a prefix of the daily one's key.
            expect(text.includes("_daily")).toBe(key.endsWith("_daily"));
          },
        );
      });

      describe("local Steam check", () => {
        const owned = vi.fn();
        const bridge = (impl: () => Promise<boolean> = async () => false) => {
          owned.mockReset();
          owned.mockImplementation(impl);
          (window as { openfrontDesktop?: unknown }).openfrontDesktop = {
            steam: { isSubscribedApp: owned },
          };
        };
        // Only the interval is faked: settle() and the modal use setTimeout.
        const tick = async (el: ScenarioBrowserModal, n = 1) => {
          for (let i = 0; i < n; i++) {
            vi.advanceTimersByTime(LOCAL_DLC_POLL_MS);
            await settle(el);
          }
        };
        beforeEach(() => {
          vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
          captureRetryTimers();
        });

        it("a local flip a few seconds after the return check adds no chain: 3 checks at most, no 429", async () => {
          let now = Date.now();
          vi.spyOn(Date, "now").mockImplementation(() => now);
          // The server's own budget: a 4th check inside the window is a 429.
          let calls = 0;
          steam.refresh.mockImplementation(async () =>
            ++calls > 3
              ? { ok: false, code: "rate_limited", retryAfterSeconds: 90 }
              : answer({}),
          );
          let local = false;
          bridge(async () => local);
          const el = await offer();
          const link = el.querySelector<HTMLAnchorElement>(
            "[data-dlc-offer] [data-deluxe-store]",
          )!;
          link.addEventListener("click", (e) => e.preventDefault());
          link.click();
          window.dispatchEvent(new Event("focus"));
          await settle(el);
          expect(steam.refresh.mock.calls).toEqual([["return"]]);
          // Steam's own answer flips seconds later.
          local = true;
          await tick(el);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          // Run the chain: the return check's own two retries.
          await fireTimer(el, 0);
          await fireTimer(el, 1);
          await tick(el, 3);
          expect(steam.refresh.mock.calls).toEqual([
            ["return"],
            ["return_retry"],
            ["return_retry"],
          ]);
          expect(status(el)).toBe("not_yet");
          // Well past the window: the flip was checked by the chain, so the
          // poll has stopped and no second run follows.
          now += AUTO_DLC_WINDOW_MS + 1;
          await tick(el, 3);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          expect(status(el)).toBe("not_yet");
        });

        it("a store trip after a modal that opened with the local flip adds no chain", async () => {
          let now = Date.now();
          vi.spyOn(Date, "now").mockImplementation(() => now);
          let calls = 0;
          steam.refresh.mockImplementation(async () =>
            ++calls > 3
              ? { ok: false, code: "rate_limited", retryAfterSeconds: 90 }
              : answer({}),
          );
          bridge(async () => true);
          const el = await offer();
          expect(steam.refresh.mock.calls).toEqual([["local"]]);
          const link = el.querySelector<HTMLAnchorElement>(
            "[data-dlc-offer] [data-deluxe-store]",
          )!;
          link.addEventListener("click", (e) => e.preventDefault());
          link.click();
          window.dispatchEvent(new Event("focus"));
          await settle(el);
          await tick(el);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          await fireTimer(el, 0);
          await fireTimer(el, 1);
          await tick(el, 3);
          expect(steam.refresh.mock.calls).toEqual([
            ["local"],
            ["local_retry"],
            ["local_retry"],
          ]);
          expect(status(el)).toBe("not_yet");
          // Well past the window: the flip was checked by the chain, so the
          // poll has stopped and no second run follows.
          now += AUTO_DLC_WINDOW_MS + 1;
          await tick(el, 3);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          expect(status(el)).toBe("not_yet");
        });

        it("asks about the DLC id when the offer shows, and not without a bridge", async () => {
          const el = await offer();
          await tick(el, 2);
          expect(owned).not.toHaveBeenCalled();
          expect(steam.refresh).not.toHaveBeenCalled();

          bridge();
          const el2 = await offer();
          expect(owned).toHaveBeenCalledWith(SCENARIO_DLC_APP_ID);
          expect(owned).toHaveBeenCalledTimes(1);
          await tick(el2, 2);
          expect(owned).toHaveBeenCalledTimes(3);
          expect(steam.refresh).not.toHaveBeenCalled();
        });

        it("labels the check as local", async () => {
          bridge(async () => true);
          steam.refresh.mockResolvedValue(answer({}));
          await offer();
          expect(steam.refresh).toHaveBeenCalledWith("local");
        });

        it("refreshes once when the local answer flips true, then stops asking", async () => {
          let local = false;
          bridge(async () => local);
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          await tick(el);
          expect(steam.refresh).not.toHaveBeenCalled();
          local = true;
          await tick(el);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          expect(status(el)).toBe("not_yet");
          const asked = owned.mock.calls.length;
          await tick(el, 3);
          expect(owned).toHaveBeenCalledTimes(asked);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
        });

        it("re-reads the profile when that refresh entitles the player", async () => {
          bridge(async () => true);
          steam.refresh.mockResolvedValue(answer({ scenarioEditor: true }));
          steam.broadcast.mockResolvedValue(entitled.response);
          await offer();
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          expect(steam.broadcast).toHaveBeenCalledTimes(1);
        });

        it("is true on first open: one refresh straight away", async () => {
          bridge(async () => true);
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          await tick(el, 3);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
        });

        it("a new store trip allows the next flip one more refresh", async () => {
          bridge(async () => true);
          // Not answered: no retries, so the chain is over.
          steam.refresh.mockResolvedValue(answer({ answered: false }));
          const el = await offer();
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          const link = el.querySelector<HTMLAnchorElement>(
            "[data-dlc-offer] [data-deluxe-store]",
          )!;
          link.addEventListener("click", (e) => e.preventDefault());
          link.click();
          await settle(el);
          await tick(el);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
        });

        it("a flip after the chain used the budget is held, then checked once the window frees", async () => {
          let now = Date.now();
          vi.spyOn(Date, "now").mockImplementation(() => now);
          let local = false;
          bridge(async () => local);
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          const link = el.querySelector<HTMLAnchorElement>(
            "[data-dlc-offer] [data-deluxe-store]",
          )!;
          link.addEventListener("click", (e) => e.preventDefault());
          link.click();
          window.dispatchEvent(new Event("focus"));
          await settle(el);
          await fireTimer(el, 0);
          await fireTimer(el, 1);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          local = true;
          await tick(el, 2);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          // Still polling: nothing was spent, and nothing was settled.
          expect(vi.getTimerCount()).toBe(1);
          now += AUTO_DLC_WINDOW_MS + 1;
          await tick(el);
          expect(steam.refresh).toHaveBeenCalledTimes(4);
          expect(steam.refresh).toHaveBeenLastCalledWith("local");
        });

        it("a local check that couldn't be sent is owed to the next return, not polled for", async () => {
          steam.refresh.mockResolvedValueOnce({ ok: false, code: "not_sent" });
          steam.refresh.mockResolvedValue(answer({}));
          bridge(async () => true);
          const el = await offer();
          expect(steam.refresh.mock.calls).toEqual([["local"]]);
          expect(status(el)).toBe("failed");
          // The poll doesn't ask again on its own.
          await tick(el, 3);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          window.dispatchEvent(new Event("focus"));
          await settle(el);
          expect(steam.refresh.mock.calls).toEqual([["local"], ["local"]]);
          expect(status(el)).toBe("not_yet");
          // Owed once: another return adds nothing.
          window.dispatchEvent(new Event("focus"));
          await settle(el);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
        });

        it("a retry of a local chain that couldn't be sent owes the hint back", async () => {
          steam.refresh.mockResolvedValueOnce(answer({}));
          steam.refresh.mockResolvedValueOnce({ ok: false, code: "not_sent" });
          steam.refresh.mockResolvedValue(answer({}));
          bridge(async () => true);
          const el = await offer();
          expect(steam.refresh.mock.calls).toEqual([["local"]]);
          await fireTimer(el, 0);
          expect(steam.refresh.mock.calls).toEqual([
            ["local"],
            ["local_retry"],
          ]);
          expect(status(el)).toBe("failed");
          await tick(el, 3);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
          window.dispatchEvent(new Event("focus"));
          await settle(el);
          expect(steam.refresh).toHaveBeenLastCalledWith("local");
          expect(steam.refresh).toHaveBeenCalledTimes(3);
        });

        it("a retry of a return chain that couldn't be sent owes the store trip back", async () => {
          steam.refresh.mockResolvedValueOnce(answer({}));
          steam.refresh.mockResolvedValueOnce({ ok: false, code: "not_sent" });
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          const link = el.querySelector<HTMLAnchorElement>(
            "[data-dlc-offer] [data-deluxe-store]",
          )!;
          link.addEventListener("click", (e) => e.preventDefault());
          link.click();
          window.dispatchEvent(new Event("focus"));
          await settle(el);
          await fireTimer(el, 0);
          expect(status(el)).toBe("failed");
          window.dispatchEvent(new Event("focus"));
          await settle(el);
          expect(steam.refresh).toHaveBeenLastCalledWith("return");
          expect(steam.refresh).toHaveBeenCalledTimes(3);
        });

        it("a flip handed to a retry that couldn't be sent is owed to the next return", async () => {
          let local = false;
          bridge(async () => local);
          steam.refresh.mockResolvedValueOnce(answer({}));
          steam.refresh.mockResolvedValueOnce({ ok: false, code: "not_sent" });
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          const link = el.querySelector<HTMLAnchorElement>(
            "[data-dlc-offer] [data-deluxe-store]",
          )!;
          link.addEventListener("click", (e) => e.preventDefault());
          link.click();
          window.dispatchEvent(new Event("focus"));
          await settle(el);
          local = true;
          await tick(el);
          await fireTimer(el, 0);
          expect(steam.refresh.mock.calls).toEqual([
            ["return"],
            ["return_retry"],
          ]);
          expect(status(el)).toBe("failed");
          window.dispatchEvent(new Event("focus"));
          await settle(el);
          // The store trip and the flip are both owed: one check covers both.
          expect(steam.refresh).toHaveBeenLastCalledWith("return");
          expect(steam.refresh).toHaveBeenCalledTimes(3);
        });

        it("a probe answered after the page was hidden doesn't spend a check", async () => {
          let release!: (v: boolean) => void;
          bridge(() => new Promise<boolean>((r) => (release = r)));
          const el = await offer();
          const hidden = vi
            .spyOn(document, "visibilityState", "get")
            .mockReturnValue("hidden");
          document.dispatchEvent(new Event("visibilitychange"));
          release(true);
          await settle(el);
          expect(steam.refresh).not.toHaveBeenCalled();
          // The hint isn't used up: the next poll once visible asks again.
          owned.mockImplementation(async () => true);
          hidden.mockReturnValue("visible");
          document.dispatchEvent(new Event("visibilitychange"));
          await settle(el);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          expect(steam.refresh).toHaveBeenCalledWith("local");
        });

        it("a flip handed to a pending retry that can't send is checked later", async () => {
          let now = Date.now();
          vi.spyOn(Date, "now").mockImplementation(() => now);
          let local = false;
          bridge(async () => local);
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          // Two manual checks use up part of the budget.
          await click(el, "[data-dlc-bought]");
          await click(el, "[data-dlc-bought]");
          const link = el.querySelector<HTMLAnchorElement>(
            "[data-dlc-offer] [data-deluxe-store]",
          )!;
          link.addEventListener("click", (e) => e.preventDefault());
          link.click();
          window.dispatchEvent(new Event("focus"));
          await settle(el);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          const retry = timers.length - 1;
          // The flip lands while that return check's retry waits.
          local = true;
          await tick(el);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          // The retry comes due with no budget left: nothing is sent.
          await fireTimer(el, retry);
          expect(steam.refresh).toHaveBeenCalledTimes(3);
          // The flip wasn't swallowed: once the window has room it is checked.
          expect(vi.getTimerCount()).toBe(1);
          now += AUTO_DLC_WINDOW_MS + 1;
          await tick(el);
          expect(steam.refresh).toHaveBeenCalledTimes(4);
          expect(steam.refresh).toHaveBeenLastCalledWith("local");
        });

        it("labels a local chain's retry after a hidden page too", async () => {
          steam.refresh.mockResolvedValue(answer({}));
          bridge(async () => true);
          const el = await offer();
          expect(steam.refresh.mock.calls).toEqual([["local"]]);
          const hidden = vi
            .spyOn(document, "visibilityState", "get")
            .mockReturnValue("hidden");
          await fireTimer(el, 0);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          hidden.mockReturnValue("visible");
          document.dispatchEvent(new Event("visibilitychange"));
          await settle(el);
          expect(steam.refresh).toHaveBeenLastCalledWith("local_retry");
        });

        it("stops when the modal closes, and when the page is hidden", async () => {
          bridge();
          const el = await offer();
          expect(vi.getTimerCount()).toBe(1);
          el.close();
          await settle(el);
          expect(vi.getTimerCount()).toBe(0);

          const el2 = await offer();
          expect(vi.getTimerCount()).toBe(1);
          const hidden = vi
            .spyOn(document, "visibilityState", "get")
            .mockReturnValue("hidden");
          document.dispatchEvent(new Event("visibilitychange"));
          expect(vi.getTimerCount()).toBe(0);
          hidden.mockReturnValue("visible");
          document.dispatchEvent(new Event("visibilitychange"));
          await settle(el2);
          expect(vi.getTimerCount()).toBe(1);
        });

        it("stops on entitlement, on removal and on an account change", async () => {
          bridge();
          const el = await offer();
          expect(vi.getTimerCount()).toBe(1);
          document.dispatchEvent(
            new CustomEvent("userMeResponse", { detail: entitled.response }),
          );
          await settle(el);
          expect(vi.getTimerCount()).toBe(0);

          const el2 = await offer();
          expect(vi.getTimerCount()).toBe(1);
          el2.remove();
          expect(vi.getTimerCount()).toBe(0);

          const el3 = await offer();
          document.dispatchEvent(
            new CustomEvent("userMeResponse", { detail: false }),
          );
          await settle(el3);
          expect(vi.getTimerCount()).toBe(0);
        });

        it("a rejecting or throwing bridge never refreshes or shows an error", async () => {
          bridge(async () => {
            throw new Error("boom");
          });
          const el = await offer();
          await tick(el, 2);
          owned.mockImplementation((() => {
            throw new Error("sync");
          }) as never);
          await tick(el, 2);
          expect(steam.refresh).not.toHaveBeenCalled();
          expect(status(el)).toBeUndefined();
          expect(vi.getTimerCount()).toBe(1);
        });

        it("makes no extra call while a check is in flight, then one follow-up if it missed the flip", async () => {
          let local = false;
          bridge(async () => local);
          let finish!: (v: unknown) => void;
          steam.refresh.mockReturnValueOnce(new Promise((r) => (finish = r)));
          steam.refresh.mockResolvedValue(answer({}));
          const el = await offer();
          const link = el.querySelector<HTMLAnchorElement>(
            "[data-dlc-offer] [data-deluxe-store]",
          )!;
          link.addEventListener("click", (e) => e.preventDefault());
          link.click();
          window.dispatchEvent(new Event("focus"));
          await settle(el);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          // Steam says owned while that check runs: it may have read before.
          local = true;
          await tick(el);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          // Not answered: no retries follow, so the flip is still unchecked.
          finish(answer({ answered: false }));
          await settle(el);
          await tick(el);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
          await tick(el, 3);
          expect(steam.refresh).toHaveBeenCalledTimes(2);
        });

        it("a check that finds Deluxe settles the flip: no follow-up", async () => {
          let local = false;
          bridge(async () => local);
          let finish!: (v: unknown) => void;
          steam.refresh.mockReturnValueOnce(new Promise((r) => (finish = r)));
          steam.broadcast.mockResolvedValue(false);
          const el = await offer();
          const link = el.querySelector<HTMLAnchorElement>(
            "[data-dlc-offer] [data-deluxe-store]",
          )!;
          link.addEventListener("click", (e) => e.preventDefault());
          link.click();
          window.dispatchEvent(new Event("focus"));
          await settle(el);
          local = true;
          await tick(el);
          finish(answer({ scenarioEditor: true }));
          await settle(el);
          await tick(el, 3);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
        });

        it("waits out a 429 cooldown before asking the server", async () => {
          bridge(async () => true);
          steam.refresh.mockResolvedValue({
            ok: false,
            code: "rate_limited",
            retryAfterSeconds: 3600,
          });
          const el = await offer();
          expect(status(el)).toBe("rate_limited");
          expect(steam.refresh).toHaveBeenCalledTimes(1);
          const link = el.querySelector<HTMLAnchorElement>(
            "[data-dlc-offer] [data-deluxe-store]",
          )!;
          link.addEventListener("click", (e) => e.preventDefault());
          link.click();
          await settle(el);
          await tick(el, 3);
          expect(steam.refresh).toHaveBeenCalledTimes(1);
        });
      });

      it("shows the not-yet message when another product was gained but not the DLC", async () => {
        steam.refresh.mockResolvedValue(answer({ gained: true }));
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        expect(status(el)).toBe("not_yet");
        expect(el.textContent).toContain("scenario_browser.dlc_not_yet");
        expect(steam.broadcast).not.toHaveBeenCalled();
      });

      it("uses a real Retry-After header end to end: 7 seconds, not the fallback", async () => {
        const { refreshSteamEntitlements } = await vi.importActual<
          typeof import("../../../src/client/Api")
        >("../../../src/client/Api");
        steam.refresh.mockImplementation(refreshSteamEntitlements);
        vi.stubGlobal(
          "fetch",
          vi.fn(
            async () =>
              new Response("{}", {
                status: 429,
                headers: { "Retry-After": "7" },
              }),
          ),
        );
        const timers: { ms?: number }[] = [];
        const realSetTimeout = globalThis.setTimeout;
        vi.spyOn(globalThis, "setTimeout").mockImplementation(((
          fn: () => void,
          ms?: number,
        ) => {
          if (ms === 7_000 || ms === 120_000) {
            timers.push({ ms });
            return 0;
          }
          return realSetTimeout(fn, ms);
        }) as typeof setTimeout);
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        expect(status(el)).toBe("rate_limited");
        expect(timers.map((t) => t.ms)).toEqual([7_000]);
      });

      it("treats an unlinked Steam account as a plain failure, with no link action", async () => {
        steam.refresh.mockResolvedValue({
          ok: false,
          code: "steam_not_linked",
        });
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        expect(status(el)).toBe("failed");
        expect(el.textContent).toContain("scenario_browser.dlc_failed");
        expect(el.textContent).not.toContain("link_steam");
        expect(el.querySelector("[data-link-steam]")).toBeNull();
        expect(
          el.querySelector<HTMLButtonElement>("[data-dlc-bought]")!.disabled,
        ).toBe(false);
      });

      it("shows a failure for any other error", async () => {
        steam.refresh.mockResolvedValue({ ok: false, code: "failed" });
        const el = await offer();
        await click(el, "[data-dlc-bought]");
        expect(status(el)).toBe("failed");
      });
    });

    it("unlocks once the account turns out entitled", async () => {
      userMe.last = null;
      const el = await browser();
      await click(el, "[data-scenario-id]");
      expect(el.querySelector("[data-play-solo]")).toBeNull();

      document.dispatchEvent(
        new CustomEvent("userMeResponse", { detail: entitled.response }),
      );
      await settle(el);
      expect(el.querySelector("[data-play-solo]")).not.toBeNull();
    });

    it("refreshes a stale Mine card to the latest published version", async () => {
      api.listMyScenarios.mockResolvedValue([
        { ...published(1), latestVersion: 1 },
      ]);
      api.getPublishedScenario.mockResolvedValue(
        detailOf(1, {}, { kinds: ["map"], hasDocument: false }),
      );
      const requests: PlayScenarioRequest[] = [];
      const listener = (e: Event) =>
        requests.push((e as CustomEvent<PlayScenarioRequest>).detail);
      document.addEventListener("play-scenario", listener);
      const el = await browser();
      el.setActiveTab("mine");
      await settle(el);
      await click(el, "[data-scenario-id]");
      await click(el, "[data-play-solo]");
      document.removeEventListener("play-scenario", listener);

      expect(api.getPublishedScenario).toHaveBeenCalledWith(published(1).id);
      expect(requests[0].pick).toMatchObject({
        kind: "map",
        entry: { version: 2 },
      });
      expect(el.querySelector("[data-remix]")).toBeNull();
      // No reporting one's own.
      expect(el.querySelector("[data-report]")).toBeNull();
    });

    it("offers a retry when it can't tell what one's own plays as", async () => {
      api.listMyScenarios.mockResolvedValue([published(1)]);
      api.getPublishedScenario
        .mockResolvedValueOnce("request_failed")
        .mockResolvedValueOnce({
          id: published(1).id,
          name: "Scenario 1",
          description: "About 1",
          createdAt: "",
          versions: [{ version: 2, kinds: ["map"] }],
        });
      const requests: PlayScenarioRequest[] = [];
      const listener = (e: Event) =>
        requests.push((e as CustomEvent<PlayScenarioRequest>).detail);
      document.addEventListener("play-scenario", listener);
      const el = await browser();
      el.setActiveTab("mine");
      await settle(el);
      await click(el, "[data-scenario-id]");

      expect(el.querySelector("[data-play-solo]")).toBeNull();
      expect(el.querySelector("[data-scenario-error]")).not.toBeNull();
      await click(el, "[data-retry-detail]");
      await click(el, "[data-play-solo]");
      document.removeEventListener("play-scenario", listener);
      expect(requests[0].pick.kind).toBe("map");
    });

    it("reports the version shown, for the reason picked", async () => {
      api.reportScenario.mockResolvedValue(true);
      const el = await browser();
      await click(el, "[data-scenario-id]");
      await click(el, "[data-report]");
      await click(el, '[data-reason="spam"]');

      expect(api.reportScenario).toHaveBeenCalledWith(
        published(1).id,
        "spam",
        2,
      );
      expect(
        el
          .querySelector("[data-report-result]")
          ?.getAttribute("data-report-result"),
      ).toBe("sent");
    });

    it.each([
      ["own_scenario", "own"],
      ["unauthorized", "sign_in"],
      ["request_failed", "failed"],
    ])("says why a report wasn't taken (%s)", async (result, shown) => {
      api.reportScenario.mockResolvedValue(result);
      const el = await browser();
      await click(el, "[data-scenario-id]");
      await click(el, "[data-report]");
      await click(el, '[data-reason="copyright"]');

      expect(
        el
          .querySelector("[data-report-result]")
          ?.getAttribute("data-report-result"),
      ).toBe(shown);
    });

    describe("voting", () => {
      const pressed = (el: ScenarioBrowserModal) =>
        [
          ...el.querySelectorAll<HTMLElement>("[data-vote][aria-pressed=true]"),
        ].map((b) => b.dataset.vote);
      const count = (el: ScenarioBrowserModal, vote: string) =>
        el.querySelector(`[data-vote="${vote}"]`)?.textContent?.trim();

      beforeEach(() => {
        api.listPublishedScenarios.mockResolvedValue([
          published(1, { upvotes: 4, downvotes: 1 }),
        ]);
      });

      it("shows the player's vote and the counts", async () => {
        api.getMyScenarioVote.mockResolvedValue("up");
        const el = await browser();
        await click(el, "[data-scenario-id]");

        expect(api.getMyScenarioVote).toHaveBeenCalledWith(published(1).id);
        expect(pressed(el)).toEqual(["up"]);
        expect(count(el, "up")).toBe("4");
        expect(count(el, "down")).toBe("1");
      });

      it("votes, changes the vote, and takes it back", async () => {
        const el = await browser();
        await click(el, "[data-scenario-id]");

        api.voteOnScenario.mockResolvedValueOnce({
          vote: "up",
          upvotes: 5,
          downvotes: 1,
        });
        await click(el, '[data-vote="up"]');
        expect(api.voteOnScenario).toHaveBeenLastCalledWith(
          published(1).id,
          "up",
        );
        expect(pressed(el)).toEqual(["up"]);
        expect(count(el, "up")).toBe("5");

        api.voteOnScenario.mockResolvedValueOnce({
          vote: "down",
          upvotes: 4,
          downvotes: 2,
        });
        await click(el, '[data-vote="down"]');
        expect(api.voteOnScenario).toHaveBeenLastCalledWith(
          published(1).id,
          "down",
        );
        expect(pressed(el)).toEqual(["down"]);

        // The vote already cast takes it back.
        api.voteOnScenario.mockResolvedValueOnce({
          vote: null,
          upvotes: 4,
          downvotes: 1,
        });
        await click(el, '[data-vote="down"]');
        expect(api.voteOnScenario).toHaveBeenLastCalledWith(
          published(1).id,
          null,
        );
        expect(pressed(el)).toEqual([]);
        expect(count(el, "down")).toBe("1");
        // Each stored vote goes to the Steam Workshop too.
        expect(workshop.mirrorVoteToWorkshop.mock.calls).toEqual([
          [published(1).id, "up"],
          [published(1).id, "down"],
          [published(1).id, null],
        ]);
      });

      it("keeps the new counts on the card after going back", async () => {
        api.listPublishedScenarios.mockResolvedValue([
          published(1, { upvotes: 3, downvotes: 1 }),
        ]);
        api.voteOnScenario.mockResolvedValue({
          vote: "up",
          upvotes: 4,
          downvotes: 1,
        });
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, '[data-vote="up"]');
        await click(el, 'button[aria-label="common.back"]');

        // The fifth vote rates it.
        expect(el.querySelector("[data-scenario-id]")?.textContent).toContain(
          "scenario_browser.rating",
        );
        await click(el, "[data-scenario-id]");
        expect(count(el, "up")).toBe("4");
      });

      it.each([
        ["own_scenario", "own"],
        ["unauthorized", "sign_in"],
        ["request_failed", "failed"],
      ])("says why a vote wasn't taken (%s)", async (result, shown) => {
        api.voteOnScenario.mockResolvedValue(result);
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, '[data-vote="up"]');

        expect(
          el
            .querySelector("[data-vote-result]")
            ?.getAttribute("data-vote-result"),
        ).toBe(shown);
        expect(pressed(el)).toEqual([]);
      });

      it("keeps a vote's counts when the detail loads after it", async () => {
        let load!: (d: unknown) => void;
        api.getPublishedScenario.mockReturnValue(
          new Promise((r) => (load = r)),
        );
        api.voteOnScenario.mockResolvedValue({
          vote: "up",
          upvotes: 5,
          downvotes: 1,
        });
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, '[data-vote="up"]');
        load(detailOf(1));
        await settle(el);

        expect(count(el, "up")).toBe("5");
      });

      it("counts a vote on the card when the player went back", async () => {
        api.listPublishedScenarios.mockResolvedValue([
          published(1, { upvotes: 3, downvotes: 1 }),
        ]);
        let send!: (r: unknown) => void;
        api.voteOnScenario.mockReturnValue(new Promise((r) => (send = r)));
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, '[data-vote="up"]');
        await click(el, 'button[aria-label="common.back"]');
        send({ vote: "up", upvotes: 4, downvotes: 1 });
        await settle(el);

        expect(el.querySelector("[data-scenario-id]")?.textContent).toContain(
          "scenario_browser.rating",
        );
      });

      it("counts a vote in a detail reopened before it landed", async () => {
        let send!: (r: unknown) => void;
        api.voteOnScenario.mockReturnValue(new Promise((r) => (send = r)));
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, '[data-vote="up"]');
        await click(el, 'button[aria-label="common.back"]');
        await click(el, "[data-scenario-id]");
        api.getMyScenarioVote.mockResolvedValue("up");
        send({ vote: "up", upvotes: 5, downvotes: 1 });
        await settle(el);

        expect(count(el, "up")).toBe("5");
        expect(pressed(el)).toEqual(["up"]);
      });

      it("keeps a later vote's counts over an earlier one's", async () => {
        const sends: ((r: unknown) => void)[] = [];
        api.voteOnScenario.mockImplementation(
          () => new Promise((r) => sends.push(r)),
        );
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, '[data-vote="up"]');
        // Another account votes while the first vote is in flight.
        document.dispatchEvent(
          new CustomEvent("userMeResponse", {
            detail: { player: { publicId: "second", flares: [] } },
          }),
        );
        await settle(el);
        await click(el, '[data-vote="down"]');
        sends[1]({ vote: "down", upvotes: 5, downvotes: 2 });
        await settle(el);
        api.getMyScenarioVote.mockResolvedValue("down");
        sends[0]({ vote: "up", upvotes: 5, downvotes: 1 });
        await settle(el);

        expect(pressed(el)).toEqual(["down"]);
        expect(count(el, "down")).toBe("2");
      });

      it("says why a newer vote failed when an older one lands first", async () => {
        const sends: ((r: unknown) => void)[] = [];
        api.voteOnScenario.mockImplementation(
          () => new Promise((r) => sends.push(r)),
        );
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, '[data-vote="up"]');
        await click(el, 'button[aria-label="common.back"]');
        await click(el, "[data-scenario-id]");
        await click(el, '[data-vote="down"]');
        sends[0]({ vote: "up", upvotes: 5, downvotes: 1 });
        await settle(el);
        api.getMyScenarioVote.mockResolvedValue("up");
        sends[1]("request_failed");
        await settle(el);

        expect(
          el
            .querySelector("[data-vote-result]")
            ?.getAttribute("data-vote-result"),
        ).toBe("failed");
        expect(pressed(el)).toEqual(["up"]);
      });

      it("keeps the vote shown when a vote and the lookup after it fail", async () => {
        api.getMyScenarioVote.mockResolvedValue("up");
        api.voteOnScenario.mockResolvedValue("request_failed");
        const el = await browser();
        await click(el, "[data-scenario-id]");
        api.getMyScenarioVote.mockResolvedValue("request_failed");
        await click(el, '[data-vote="down"]');
        await settle(el);

        expect(
          el
            .querySelector("[data-vote-result]")
            ?.getAttribute("data-vote-result"),
        ).toBe("failed");
        expect(pressed(el)).toEqual(["up"]);
      });

      it("looks a reopened vote up again after a vote on another scenario", async () => {
        api.listPublishedScenarios.mockResolvedValue([
          published(1, { upvotes: 4, downvotes: 1 }),
          published(2),
        ]);
        const sends: ((r: unknown) => void)[] = [];
        api.voteOnScenario.mockImplementation(
          () => new Promise((r) => sends.push(r)),
        );
        const el = await browser();
        const first = `[data-scenario-id="${published(1).id}"]`;
        const second = `[data-scenario-id="${published(2).id}"]`;
        await click(el, first);
        await click(el, '[data-vote="up"]');
        await click(el, 'button[aria-label="common.back"]');
        await click(el, second);
        await click(el, '[data-vote="down"]');
        sends[1]({ vote: "down", upvotes: 0, downvotes: 1 });
        await settle(el);
        await click(el, 'button[aria-label="common.back"]');
        await click(el, first);
        api.getMyScenarioVote.mockResolvedValue("up");
        sends[0]({ vote: "up", upvotes: 5, downvotes: 1 });
        await settle(el);

        expect(count(el, "up")).toBe("5");
        expect(pressed(el)).toEqual(["up"]);
      });

      it("looks the vote up again once the account loads", async () => {
        userMe.last = null;
        api.getMyScenarioVote.mockResolvedValueOnce("unauthorized");
        const el = await browser();
        await click(el, "[data-scenario-id]");
        expect(pressed(el)).toEqual([]);

        api.getMyScenarioVote.mockResolvedValueOnce("up");
        document.dispatchEvent(
          new CustomEvent("userMeResponse", { detail: entitled.response }),
        );
        await settle(el);

        expect(pressed(el)).toEqual(["up"]);
      });

      it("shows the new account's vote, not one cast before it", async () => {
        let send!: (r: unknown) => void;
        api.voteOnScenario.mockReturnValue(new Promise((r) => (send = r)));
        const el = await browser();
        await click(el, "[data-scenario-id]");
        await click(el, '[data-vote="up"]');

        api.getMyScenarioVote.mockResolvedValue("down");
        document.dispatchEvent(
          new CustomEvent("userMeResponse", {
            detail: { player: { publicId: "second", flares: [] } },
          }),
        );
        await settle(el);
        send({ vote: "up", upvotes: 5, downvotes: 1 });
        await settle(el);

        expect(pressed(el)).toEqual(["down"]);
        expect(count(el, "up")).toBe("5");
      });

      it("offers no vote on one's own", async () => {
        api.listMyScenarios.mockResolvedValue([published(1)]);
        const el = await browser();
        el.setActiveTab("mine");
        await settle(el);
        await click(el, "[data-scenario-id]");

        expect(el.querySelector("[data-votes]")).toBeNull();
        expect(api.getMyScenarioVote).not.toHaveBeenCalled();
      });
    });

    it("credits the version it remixes", async () => {
      api.getPublishedScenario.mockResolvedValue(
        detailOf(1, {
          remixedFrom: { id: "Other1234", version: 3, name: "Atlantis" },
        }),
      );
      const el = await browser();
      await click(el, "[data-scenario-id]");

      expect(el.querySelector("[data-remixed-from]")?.textContent).toContain(
        "scenario_browser.remixed_from",
      );
    });

    it("remixes the version shown into a new draft, and opens it", async () => {
      const doc = newScenarioDocument("Scenario 1", 100, 100);
      api.getPublishedScenario.mockResolvedValue(detailOf(1));
      api.downloadVersionDocument.mockResolvedValue(doc);
      api.createScenario.mockResolvedValue({ id: "Remix12345" });
      const el = await browser();
      await click(el, "[data-scenario-id]");
      expect(el.querySelector("[data-remixed-from]")).toBeNull();
      await click(el, "[data-remix]");

      expect(api.downloadVersionDocument).toHaveBeenCalledWith(
        published(1).id,
        2,
      );
      expect(api.createScenario).toHaveBeenCalledWith(doc.meta, {
        scenarioId: published(1).id,
        version: 2,
      });
      expect(takeNewDraft("Remix12345")?.doc).toBe(doc);
      expect(location.hash).toBe("#scenario-editor=Remix12345");
      // The editor saves it as it opens.
      expect(api.saveScenarioDocument).not.toHaveBeenCalled();
    });

    it("saves a remix that finishes after the detail closed", async () => {
      const doc = newScenarioDocument("Scenario 1", 100, 100);
      let download!: (d: typeof doc) => void;
      api.getPublishedScenario.mockResolvedValue(detailOf(1));
      api.downloadVersionDocument.mockReturnValue(
        new Promise((r) => (download = r)),
      );
      api.createScenario.mockResolvedValue({ id: "Remix12345" });
      api.saveScenarioDocument.mockResolvedValue({ id: "Remix12345" });
      const el = await browser();
      await click(el, "[data-scenario-id]");
      await click(el, "[data-remix]");
      await click(el, 'button[aria-label="common.back"]');
      download(doc);
      await flush();

      expect(api.saveScenarioDocument).toHaveBeenCalledWith("Remix12345", doc);
      expect(location.hash).not.toContain("scenario-editor");
    });

    it("says when a remix fails, and stays", async () => {
      api.getPublishedScenario.mockResolvedValue(detailOf(1));
      api.downloadVersionDocument.mockResolvedValue("request_failed");
      const el = await browser();
      await click(el, "[data-scenario-id]");
      await click(el, "[data-remix]");

      expect(el.querySelector("[data-remix-error]")?.textContent).toContain(
        "scenario_browser.remix_failed",
      );
      expect(api.createScenario).not.toHaveBeenCalled();

      api.downloadVersionDocument.mockResolvedValue(
        newScenarioDocument("Scenario 1", 100, 100),
      );
      api.createScenario.mockResolvedValue("limit");
      await click(el, "[data-remix]");
      expect(el.querySelector("[data-remix-error]")?.textContent).toContain(
        "scenario_editor.error_limit",
      );
      expect(location.hash).not.toContain("scenario-editor");
    });

    it("offers no remix of a version without a document, or without the DLC", async () => {
      api.getPublishedScenario.mockResolvedValue(
        detailOf(1, {}, { hasDocument: false }),
      );
      const el = await browser();
      await click(el, "[data-scenario-id]");
      expect(el.querySelector("[data-play-solo]")).not.toBeNull();
      expect(el.querySelector("[data-remix]")).toBeNull();

      api.getPublishedScenario.mockResolvedValue(detailOf(1));
      userMe.last = notEntitled;
      const locked = await browser();
      await click(locked, "[data-scenario-id]");
      expect(locked.querySelector("[data-dlc-offer]")).not.toBeNull();
      expect(locked.querySelector("[data-remix]")).toBeNull();
    });

    it("offers no remix on the web, even with the DLC", async () => {
      delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
      api.getPublishedScenario.mockResolvedValue(detailOf(1));
      const el = await browser();
      await click(el, "[data-scenario-id]");
      expect(el.querySelector("[data-play-solo]")).not.toBeNull();
      expect(el.querySelector("[data-remix]")).toBeNull();
    });

    it("goes back to the list", async () => {
      const el = await browser();
      await click(el, "[data-scenario-id]");
      expect(el.querySelector("[data-scenario-detail]")).not.toBeNull();

      await click(el, 'button[aria-label="common.back"]');
      expect(el.querySelector("[data-scenario-detail]")).toBeNull();
      expect(ids(el)).toHaveLength(2);
    });
  });

  describe("Workshop", () => {
    const workshop = {
      publish: vi.fn(),
      subscribedScenarios: vi.fn(),
      open: vi.fn(),
    };
    // The tab row is in <o-modal>'s shadow root.
    const tabs = (el: ScenarioBrowserModal) =>
      [
        ...(el
          .querySelector("o-modal")
          ?.shadowRoot?.querySelectorAll('[role="tab"]') ?? []),
      ].map((t) => t.textContent?.trim());

    beforeEach(() => {
      workshop.subscribedScenarios.mockResolvedValue([
        { itemId: "11", scenarioId: published(1).id },
        { itemId: "12", scenarioId: published(2).id },
        { itemId: "13", scenarioId: published(1).id },
        { itemId: "14", scenarioId: published(3).id },
      ]);
      // 1 is a scenario, 2 a map; 3 is gone from the API.
      api.getPublishedScenario.mockImplementation(async (id: string) =>
        id === published(1).id
          ? detailOf(1)
          : id === published(2).id
            ? detailOf(2, {}, { kinds: ["map"] })
            : "not_found",
      );
      (window as { openfrontDesktop?: unknown }).openfrontDesktop = {
        steam: {},
        workshop,
      };
    });

    async function workshopTab(): Promise<ScenarioBrowserModal> {
      const el = await browser();
      el.setActiveTab("workshop");
      await settle(el);
      return el;
    }

    it("isn't offered without the desktop shell's Workshop bridge", async () => {
      (window as { openfrontDesktop?: unknown }).openfrontDesktop = {
        steam: {},
      };
      const el = await browser();
      expect(tabs(el)).toEqual([
        "scenario_browser.tab_scenarios",
        "scenario_browser.tab_maps",
        "scenario_browser.tab_mine",
      ]);
      el.setActiveTab("workshop");
      await settle(el);
      expect(workshop.subscribedScenarios).not.toHaveBeenCalled();
      expect(ids(el)).toEqual([published(1).id, published(2).id]);
    });

    it("lists subscribed scenarios and maps once each, without filters", async () => {
      const el = await workshopTab();

      expect(tabs(el)).toContain("scenario_browser.tab_workshop");
      expect(ids(el)).toEqual([published(1).id, published(2).id]);
      // Both kinds from one ask of the shell, and one lookup per item.
      expect(workshop.subscribedScenarios).toHaveBeenCalledTimes(1);
      expect(api.getPublishedScenario).toHaveBeenCalledTimes(3);
      const [scenario, map] = el.querySelectorAll("[data-scenario-id]");
      expect(scenario.textContent).toContain("Scenario 1");
      expect(scenario.querySelector('[data-kind="scenario"]')).not.toBeNull();
      expect(map.querySelector('[data-kind="map"]')).not.toBeNull();
      expect(el.querySelector("[data-filters]")).toBeNull();
      expect(el.querySelector("[data-load-more]")).toBeNull();
    });

    it("opens one in the detail to play, host, vote on and report", async () => {
      const requests: PlayScenarioRequest[] = [];
      const listener = (e: Event) =>
        requests.push((e as CustomEvent<PlayScenarioRequest>).detail);
      document.addEventListener("play-scenario", listener);
      const el = await workshopTab();
      el.querySelector<HTMLElement>(
        `[data-scenario-id="${published(2).id}"]`,
      )!.click();
      await settle(el);
      await click(el, "[data-play-solo]");
      await click(el, "[data-host]");
      document.removeEventListener("play-scenario", listener);

      const pick = {
        kind: "map",
        entry: {
          id: published(2).id,
          name: "Scenario 2",
          description: "About 2",
          version: 2,
        },
      };
      expect(requests).toEqual([
        { mode: "solo", pick },
        { mode: "host", pick },
      ]);
      expect(api.getMyScenarioVote).toHaveBeenCalledWith(published(2).id);
      expect(el.querySelector("[data-votes]")).not.toBeNull();
      expect(el.querySelector("[data-report]")).not.toBeNull();
    });

    it("loads the list again every time the tab is entered", async () => {
      workshop.subscribedScenarios.mockResolvedValue([]);
      const el = await workshopTab();
      expect(ids(el)).toEqual([]);
      expect(el.textContent).toContain("scenario_browser.workshop_empty");

      // Subscribed to one in the Steam overlay meanwhile.
      workshop.subscribedScenarios.mockResolvedValue([
        { itemId: "11", scenarioId: published(1).id },
      ]);
      el.setActiveTab("scenarios");
      await settle(el);
      el.setActiveTab("workshop");
      await settle(el);

      expect(ids(el)).toEqual([published(1).id]);
      expect(el.textContent).not.toContain("scenario_browser.workshop_empty");
    });

    it("offers a Retry when the list fails to load", async () => {
      workshop.subscribedScenarios.mockRejectedValue(new Error("shell"));
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const el = await workshopTab();

      expect(ids(el)).toEqual([]);
      expect(el.querySelector("[data-scenario-error]")?.textContent).toContain(
        "scenario_picker.error.request_failed",
      );
      expect(el.textContent).not.toContain("scenario_browser.workshop_empty");
      expect(el.querySelector("[data-load-more]")?.textContent).toContain(
        "scenario_picker.retry",
      );

      workshop.subscribedScenarios.mockResolvedValue([
        { itemId: "11", scenarioId: published(1).id },
      ]);
      await click(el, "[data-load-more]");

      expect(ids(el)).toEqual([published(1).id]);
      expect(el.querySelector("[data-scenario-error]")).toBeNull();
    });
  });
});

describe("<scenario-browser-picker>", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    userMe.last = entitled;
    api.listPublishedScenarios.mockResolvedValue([published(1)]);
    api.listMyScenarios.mockResolvedValue([]);
    api.getPublishedScenario.mockResolvedValue(detailOf(1));
    history.replaceState(null, "", "/");
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("hands the pick back with Select, closes, and leaves the URL alone", async () => {
    const el = document.createElement("scenario-browser-picker");
    document.body.replaceChildren(el);
    await el.updateComplete;
    const picks: unknown[] = [];
    el.addEventListener("browser-pick", (e) =>
      picks.push((e as CustomEvent).detail),
    );
    el.open({ tab: "maps" });
    await settle(el);

    expect(api.listPublishedScenarios).toHaveBeenCalledWith(1, 24, {
      kind: "map",
    });
    expect(location.hash).toBe("");
    await click(el, "[data-scenario-id]");
    expect(el.renderRoot.querySelector("[data-play-solo]")).toBeNull();
    expect(el.renderRoot.querySelector("[data-host]")).toBeNull();
    expect(el.renderRoot.querySelector("[data-remix]")).toBeNull();
    await click(el, "[data-select]");

    expect(picks).toEqual([
      {
        kind: "map",
        entry: {
          id: published(1).id,
          name: "Scenario 1",
          description: "About 1",
          version: 2,
        },
      },
    ]);
    expect(el.isOpen()).toBe(false);
    expect(location.hash).toBe("");
  });

  // Inside the page, its overlay sat under the site's nav and footer: the
  // page is a stacking context below both.
  it("renders outside the page that opened it, straight under <body>", async () => {
    const page = document.createElement("div");
    page.className = "page-content relative z-50";
    const el = document.createElement("scenario-browser-picker");
    page.append(el);
    document.body.replaceChildren(page);
    await el.updateComplete;
    el.open({ tab: "maps" });
    await settle(el);

    const list = document.querySelector("[data-scenario-list]")!;
    expect(page.contains(list)).toBe(false);
    expect(list.closest("body > *")).toBe(el.renderRoot);

    // It leaves with the page, and comes back with it.
    page.remove();
    expect(document.querySelector("[data-scenario-list]")).toBeNull();
    document.body.append(page);
    expect(document.querySelectorAll("[data-scenario-list]")).toHaveLength(1);
  });
});
