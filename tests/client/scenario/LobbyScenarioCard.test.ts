import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ getPublishedScenario: vi.fn() }));
vi.mock(
  "../../../src/client/scenario/ScenariosApi",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getPublishedScenario: api.getPublishedScenario,
  }),
);

vi.mock("../../../src/client/Api", () => ({
  getApiBase: vi.fn(() => "https://api.test"),
}));

const lobby = vi.hoisted(() => ({
  loadLobbyScenario: vi.fn(),
  loadLobbyMap: vi.fn(),
}));
vi.mock(
  "../../../src/client/scenario/LobbyScenario",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    loadLobbyScenario: lobby.loadLobbyScenario,
    loadLobbyMap: lobby.loadLobbyMap,
  }),
);

// Side-effect import so the custom element registers.
import "../../../src/client/scenario/LobbyScenarioCard";
import { LobbyScenarioError } from "../../../src/client/scenario/LobbyScenario";
import type { LobbyScenarioCard } from "../../../src/client/scenario/LobbyScenarioCard";

const SCENARIO = {
  id: "abcdefghijklmnopqrstuv",
  version: 2,
  hash: "a".repeat(64),
};
const NATIONS = [
  { id: "fr", name: "France", flag: "fr", playable: true },
  { id: "es", name: "Spain", flag: null, playable: false },
  { id: "it", name: "Italy", flag: "it", playable: true },
];

const flush = () => new Promise((r) => setTimeout(r, 0));

async function card(
  onClear?: () => void,
  map = false,
): Promise<LobbyScenarioCard> {
  const el = document.createElement("lobby-scenario-card");
  el.scenario = SCENARIO;
  el.map = map;
  el.onClear = onClear;
  document.body.replaceChildren(el);
  await flush();
  await el.updateComplete;
  return el;
}

describe("<lobby-scenario-card>", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getPublishedScenario.mockResolvedValue({ name: "Europe 1939" });
    lobby.loadLobbyScenario.mockResolvedValue({
      bundle: { header: { nations: NATIONS } },
    });
    lobby.loadLobbyMap.mockResolvedValue({});
  });

  it("shows the scenario's name and playable nation count", async () => {
    const el = await card();
    expect(lobby.loadLobbyScenario).toHaveBeenCalledWith(SCENARIO, false);
    expect(el.querySelector("[data-scenario-name]")?.textContent).toContain(
      "Europe 1939",
    );
    expect(el.querySelector("[data-scenario-nations]")?.textContent).toContain(
      "scenario_picker.playable_nations",
    );
    expect(el.querySelector("[data-scenario-clear]")).toBeNull();
  });

  it("stops waiting for a name that can't be fetched", async () => {
    api.getPublishedScenario.mockResolvedValueOnce("request_failed");
    const el = await card();
    expect(el.querySelector("[data-scenario-name-loading]")).toBeNull();
    expect(el.querySelector("[data-scenario-name]")).toBeNull();
    expect(el.querySelector("[data-scenario-nations]")).not.toBeNull();
  });

  // How the name shows is the credit's own (MakeYourOwnCta.test.ts).
  it.each([
    ["Mapper.0042", "Mapper.0042"],
    [null, null],
    [undefined, null],
  ])("hands the credit the author %s", async (author, given) => {
    api.getPublishedScenario.mockResolvedValueOnce({
      name: "Europe 1939",
      author,
    });
    const el = await card();
    const credit = el.querySelector("make-your-own-cta")!;
    expect(credit.author).toBe(given);
  });

  it("credits no one for a scenario the API no longer has", async () => {
    api.getPublishedScenario.mockResolvedValueOnce("not_found");
    const el = await card();
    expect(el.querySelector("make-your-own-cta")).toBeNull();
  });

  describe("asked again after a while", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      api.getPublishedScenario.mockResolvedValueOnce({
        name: "Europe 1939",
        author: "Mapper.0042",
      });
    });
    afterEach(() => vi.useRealTimers());

    const later = async (el: LobbyScenarioCard) => {
      vi.advanceTimersByTime(10 * 60_000);
      await flush();
      await el.updateComplete;
    };

    it("stops naming and crediting a scenario taken down", async () => {
      const el = await card();
      expect(el.querySelector("make-your-own-cta")!.author).toBe("Mapper.0042");
      api.getPublishedScenario.mockResolvedValueOnce("not_found");
      await later(el);
      expect(api.getPublishedScenario).toHaveBeenCalledTimes(2);
      expect(el.querySelector("make-your-own-cta")).toBeNull();
      expect(el.querySelector("[data-scenario-name]")).toBeNull();
    });

    it("drops an author the API no longer names", async () => {
      const el = await card();
      api.getPublishedScenario.mockResolvedValueOnce({ name: "Europe 1939" });
      await later(el);
      expect(el.querySelector("make-your-own-cta")!.author).toBeNull();
    });

    it("keeps them when asking again fails", async () => {
      const el = await card();
      api.getPublishedScenario.mockResolvedValueOnce("request_failed");
      await later(el);
      expect(el.querySelector("make-your-own-cta")!.author).toBe("Mapper.0042");
    });

    it("drops an answer older than the last one asked for", async () => {
      // Picked, replaced, picked again: the first ask answers last.
      let slow: (detail: unknown) => void = () => {};
      api.getPublishedScenario.mockReset();
      api.getPublishedScenario
        .mockReturnValueOnce(new Promise((r) => (slow = r)))
        .mockResolvedValueOnce({ name: "Other" })
        .mockResolvedValueOnce("not_found");
      const el = await card();
      el.scenario = { ...SCENARIO, id: "Other123" };
      await flush();
      await el.updateComplete;
      el.scenario = SCENARIO;
      await flush();
      await el.updateComplete;
      expect(el.querySelector("make-your-own-cta")).toBeNull();
      slow({ name: "Europe 1939", author: "Mapper.0042" });
      await flush();
      await el.updateComplete;
      expect(el.querySelector("make-your-own-cta")).toBeNull();
    });

    it("doesn't ask again while it is still waiting for an answer", async () => {
      let slow: (detail: unknown) => void = () => {};
      api.getPublishedScenario.mockReset();
      api.getPublishedScenario.mockReturnValueOnce(
        new Promise((r) => (slow = r)),
      );
      api.getPublishedScenario.mockResolvedValueOnce("request_failed");
      const el = await card();
      await later(el);
      expect(api.getPublishedScenario).toHaveBeenCalledTimes(1);
      slow({ name: "Europe 1939", author: "Mapper.0042" });
      await flush();
      await el.updateComplete;
      expect(el.querySelector("make-your-own-cta")!.author).toBe("Mapper.0042");
    });

    it("stops asking once it is off the page", async () => {
      const el = await card();
      el.remove();
      await later(el);
      expect(api.getPublishedScenario).toHaveBeenCalledTimes(1);
    });
  });

  it("says why the scenario can't be played, and retries", async () => {
    lobby.loadLobbyScenario.mockRejectedValueOnce(
      new LobbyScenarioError("hash", "mismatch"),
    );
    const el = await card();
    expect(el.querySelector("[data-scenario-error]")?.textContent).toContain(
      "scenario_picker.error.hash",
    );

    el.querySelector<HTMLElement>("[data-scenario-retry]")!.click();
    await flush();
    await el.updateComplete;
    expect(lobby.loadLobbyScenario).toHaveBeenLastCalledWith(SCENARIO, true);
    expect(el.querySelector("[data-scenario-error]")).toBeNull();
    expect(el.querySelector("[data-scenario-nations]")).not.toBeNull();
  });

  it("lets the host remove it", async () => {
    const onClear = vi.fn();
    const el = await card(onClear);
    el.querySelector<HTMLElement>("[data-scenario-clear]")!.click();
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("loads a changed scenario only once", async () => {
    const el = await card();
    el.scenario = { ...SCENARIO };
    await el.updateComplete;
    expect(lobby.loadLobbyScenario).toHaveBeenCalledTimes(1);

    el.scenario = { ...SCENARIO, version: 3 };
    await flush();
    await el.updateComplete;
    expect(lobby.loadLobbyScenario).toHaveBeenCalledTimes(2);
  });

  it("keeps a later load's result over an earlier load of the same scenario", async () => {
    let failFirst: (e: unknown) => void = () => {};
    lobby.loadLobbyScenario.mockReturnValueOnce(
      new Promise((_, reject) => (failFirst = reject)),
    );
    const el = await card();
    // Replaced, then picked again: a second load of the same scenario.
    el.scenario = { ...SCENARIO, version: 3 };
    await el.updateComplete;
    el.scenario = SCENARIO;
    await flush();
    await el.updateComplete;
    expect(el.querySelector("[data-scenario-nations]")).not.toBeNull();

    failFirst(new LobbyScenarioError("hash", "mismatch"));
    await flush();
    await el.updateComplete;
    expect(el.querySelector("[data-scenario-error]")).toBeNull();
    expect(el.querySelector("[data-scenario-nations]")).not.toBeNull();
  });

  it("shows a custom map's name, and why it can't be played", async () => {
    lobby.loadLobbyMap.mockRejectedValueOnce(
      new LobbyScenarioError("not_found", "gone"),
    );
    const el = await card(undefined, true);
    expect(lobby.loadLobbyScenario).not.toHaveBeenCalled();
    expect(lobby.loadLobbyMap).toHaveBeenCalledWith(SCENARIO, false);
    expect(el.textContent).toContain("custom_maps.lobby_label");
    expect(el.querySelector("[data-scenario-name]")?.textContent).toContain(
      "Europe 1939",
    );
    expect(el.querySelector("[data-scenario-error]")?.textContent).toContain(
      "scenario_picker.error.not_found",
    );

    el.querySelector<HTMLElement>("[data-scenario-retry]")!.click();
    await flush();
    await el.updateComplete;
    expect(lobby.loadLobbyMap).toHaveBeenLastCalledWith(SCENARIO, true);
    expect(el.querySelector("[data-scenario-error]")).toBeNull();
    expect(el.querySelector("[data-scenario-loading]")).toBeNull();
    // A map has no nations to count.
    expect(el.querySelector("[data-scenario-nations]")).toBeNull();
  });
});
