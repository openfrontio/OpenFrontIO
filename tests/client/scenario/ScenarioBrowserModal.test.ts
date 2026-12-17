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

const workshop = vi.hoisted(() => ({ mirrorVoteToWorkshop: vi.fn() }));
vi.mock("../../../src/client/scenario/WorkshopVote", () => workshop);

vi.mock("../../../src/client/Api", () => ({
  getApiBase: vi.fn(() => "https://api.test"),
}));

const userMe = vi.hoisted(() => ({
  last: null as { response: unknown } | null,
}));
vi.mock("../../../src/client/UserMeBroadcast", () => ({
  lastUserMeResponse: () => userMe.last,
}));

import { markFeatureSeen } from "../../../src/client/NewFeatures";
import type { PlayScenarioRequest } from "../../../src/client/scenario/BrowserPick";
import { newScenarioDocument } from "../../../src/client/scenario/ScenarioDocument";
import { takeNewDraft } from "../../../src/client/scenario/ScenarioEditorStart";
// A value import, so the module loads and the custom element registers.
import {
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
      expect(link.href).toBe(SCENARIO_DLC_URL);
      expect(link.target).toBe("_blank");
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
