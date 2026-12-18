import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listMyScenarios: vi.fn(),
  getMyScenarioVote: vi.fn(),
  voteOnScenario: vi.fn(),
}));
vi.mock("../../../src/client/scenario/ScenariosApi", () => api);

const workshop = vi.hoisted(() => ({ mirrorVoteToWorkshop: vi.fn() }));
vi.mock("../../../src/client/scenario/WorkshopVote", () => workshop);

vi.mock("../../../src/client/Utils", () => ({
  translateText: (k: string) => k,
}));

import type { GameConfig } from "@openfront/engine-api/Schemas";
import { rateableScenario } from "../../../src/client/scenario/RateableScenario";
// A value import, so the module loads and the custom element registers.
import { ScenarioVotePanel } from "../../../src/client/scenario/ScenarioVotePanel";

const HASH = "a".repeat(64);
const config = (customMap?: GameConfig["customMap"]) =>
  ({ customMap }) as GameConfig;

describe("rateableScenario", () => {
  it("rates the published scenario a game started from", () => {
    expect(
      rateableScenario(config({ id: "Map12345", version: 2, hash: HASH }), {
        id: "Scen1234",
        version: 3,
        hash: HASH,
      }),
    ).toEqual({ id: "Scen1234", kind: "scenario" });
  });

  it("rates the published map a game was played on", () => {
    expect(
      rateableScenario(
        config({ id: "Map12345", version: 2, hash: HASH }),
        null,
      ),
    ).toEqual({ id: "Map12345", kind: "map" });
  });

  it("rates nothing on a stock map or a draft's test play", () => {
    expect(rateableScenario(config(), null)).toBeNull();
    expect(
      rateableScenario(config({ id: "Map12345", version: 0, hash: HASH }), {
        id: "Map12345",
        version: 0,
        hash: HASH,
      }),
    ).toBeNull();
  });
});

describe("the scenario vote panel", () => {
  afterEach(() => {
    vi.resetAllMocks();
    document.body.innerHTML = "";
  });

  async function mount(
    kind: "scenario" | "map" = "scenario",
    { vote = null as unknown, mine = [] as unknown } = {},
  ) {
    api.getMyScenarioVote.mockResolvedValue(vote);
    api.listMyScenarios.mockResolvedValue(mine);
    const el = new ScenarioVotePanel();
    el.scenario = { id: "Scen1234", kind };
    document.body.appendChild(el);
    await vi.waitFor(() => expect(api.listMyScenarios).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;
    return el;
  }

  const thumb = (el: HTMLElement, vote: "up" | "down") =>
    el.querySelector<HTMLButtonElement>(`[data-vote="${vote}"]`)!;
  const pressed = (el: HTMLElement) =>
    [...el.querySelectorAll("[data-vote]")]
      .filter((b) => b.getAttribute("aria-pressed") === "true")
      .map((b) => b.getAttribute("data-vote"));

  it("asks to rate the scenario, with the player's vote pressed", async () => {
    const el = await mount("scenario", { vote: "down" });
    expect(api.getMyScenarioVote).toHaveBeenCalledWith("Scen1234");
    expect(el.textContent).toContain("win_modal.rate_scenario");
    expect(pressed(el)).toEqual(["down"]);
  });

  it("asks to rate a map as a map", async () => {
    const el = await mount("map");
    expect(el.textContent).toContain("win_modal.rate_map");
    expect(pressed(el)).toEqual([]);
  });

  it("asks nothing of a signed-out player", async () => {
    const el = await mount("scenario", { vote: "unauthorized" });
    expect(el.querySelector("[data-scenario-vote]")).toBeNull();
  });

  it("asks nothing of the author", async () => {
    const el = await mount("scenario", {
      mine: [{ id: "Scen1234", name: "Mine", latestVersion: 1 }],
    });
    expect(el.querySelector("[data-scenario-vote]")).toBeNull();
  });

  it("asks anyway when the author check fails", async () => {
    const el = await mount("scenario", { mine: "request_failed" });
    expect(el.querySelector("[data-scenario-vote]")).not.toBeNull();
  });

  it("votes, and takes the vote back on a second press", async () => {
    const el = await mount();
    api.voteOnScenario.mockResolvedValue({
      vote: "up",
      upvotes: 1,
      downvotes: 0,
    });
    thumb(el, "up").click();
    await vi.waitFor(() => expect(pressed(el)).toEqual(["up"]));
    expect(api.voteOnScenario).toHaveBeenCalledWith("Scen1234", "up");

    api.voteOnScenario.mockResolvedValue({
      vote: null,
      upvotes: 0,
      downvotes: 0,
    });
    thumb(el, "up").click();
    await vi.waitFor(() => expect(pressed(el)).toEqual([]));
    expect(api.voteOnScenario).toHaveBeenLastCalledWith("Scen1234", null);
    // Each stored vote goes to the Steam Workshop too.
    expect(workshop.mirrorVoteToWorkshop.mock.calls).toEqual([
      ["Scen1234", "up"],
      ["Scen1234", null],
    ]);
  });

  it("holds the thumbs while a vote is sent", async () => {
    const el = await mount();
    let finish!: (v: object) => void;
    api.voteOnScenario.mockReturnValue(
      new Promise((resolve) => (finish = resolve)),
    );
    thumb(el, "down").click();
    await el.updateComplete;
    expect(thumb(el, "up").disabled).toBe(true);
    expect(thumb(el, "down").disabled).toBe(true);
    finish({ vote: "down", upvotes: 0, downvotes: 1 });
    await vi.waitFor(() => expect(thumb(el, "up").disabled).toBe(false));
    expect(pressed(el)).toEqual(["down"]);
  });

  it("shows the stored vote when a vote's answer is lost", async () => {
    const el = await mount("scenario", { vote: null });
    api.voteOnScenario.mockResolvedValue("request_failed");
    let answer!: (v: string) => void;
    api.getMyScenarioVote.mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    );
    thumb(el, "up").click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-vote-result]")).not.toBeNull(),
    );
    // Held until the stored vote is read, so a press can't race it.
    expect(thumb(el, "down").disabled).toBe(true);
    answer("up");
    await vi.waitFor(() => expect(thumb(el, "down").disabled).toBe(false));
    expect(pressed(el)).toEqual(["up"]);
  });

  it("reads the vote again before toggling one it couldn't read back", async () => {
    const el = await mount("scenario", { vote: "up" });
    // The take-back is stored but its answer is lost, and so is the re-read.
    api.voteOnScenario.mockResolvedValue("request_failed");
    api.getMyScenarioVote.mockResolvedValue("request_failed");
    thumb(el, "up").click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-vote-result]")).not.toBeNull(),
    );
    await vi.waitFor(() => expect(thumb(el, "up").disabled).toBe(false));
    expect(pressed(el)).toEqual(["up"]);
    // The next press reads the vote first, and shows it instead of sending.
    api.voteOnScenario.mockClear();
    api.getMyScenarioVote.mockResolvedValue(null);
    thumb(el, "up").click();
    await vi.waitFor(() => expect(pressed(el)).toEqual([]));
    expect(api.voteOnScenario).not.toHaveBeenCalled();
  });

  it("says why a vote failed, keeping the vote shown", async () => {
    const el = await mount("scenario", { vote: "up" });
    api.voteOnScenario.mockResolvedValue("request_failed");
    thumb(el, "down").click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-vote-result]")).not.toBeNull(),
    );
    expect(
      el.querySelector("[data-vote-result]")!.getAttribute("data-vote-result"),
    ).toBe("failed");
    expect(pressed(el)).toEqual(["up"]);
    expect(workshop.mirrorVoteToWorkshop).not.toHaveBeenCalled();
  });
});
