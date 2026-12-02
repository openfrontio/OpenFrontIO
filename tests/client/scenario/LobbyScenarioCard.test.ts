import { beforeEach, describe, expect, it, vi } from "vitest";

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

const lobby = vi.hoisted(() => ({ loadLobbyScenario: vi.fn() }));
vi.mock(
  "../../../src/client/scenario/LobbyScenario",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    loadLobbyScenario: lobby.loadLobbyScenario,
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

async function card(onClear?: () => void): Promise<LobbyScenarioCard> {
  const el = document.createElement("lobby-scenario-card");
  el.scenario = SCENARIO;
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
});
