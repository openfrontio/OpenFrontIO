import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getPublishedScenario: vi.fn(),
}));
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

const picker = vi.hoisted(() => ({ downloadPlayableScenario: vi.fn() }));
vi.mock(
  "../../../src/client/scenario/ScenarioPicker",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    downloadPlayableScenario: picker.downloadPlayableScenario,
  }),
);

// Side-effect import so the custom element registers.
import "../../../src/client/scenario/ScenarioPickerPanel";
import type { ScenarioPickerPanel } from "../../../src/client/scenario/ScenarioPickerPanel";

function entry(n: number) {
  return {
    id: `scenario${String(n).padStart(14, "0")}`,
    name: `Scenario ${n}`,
    description: `About ${n}`,
    version: 1,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const last = (events: unknown[]) => events[events.length - 1];

async function panel(): Promise<ScenarioPickerPanel> {
  const el = document.createElement("scenario-picker-panel");
  document.body.replaceChildren(el);
  await el.updateComplete;
  return el;
}

async function click(el: ScenarioPickerPanel, selector: string) {
  const target = el.querySelector<HTMLElement>(selector);
  expect(target, selector).not.toBeNull();
  target!.click();
  await flush();
  await el.updateComplete;
}

async function preselect(el: ScenarioPickerPanel, n: number) {
  el.preselect(entry(n));
  await flush();
  await el.updateComplete;
}

describe("<scenario-picker-panel>", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("asks the modal to open the browser on its scenarios", async () => {
    const el = await panel();
    expect(el.querySelector("[data-browse-scenarios]")).toBeNull();
    await click(el, "[data-scenarios-toggle]");

    const opened: unknown[] = [];
    el.addEventListener("open-scenario-browser", (e) =>
      opened.push((e as CustomEvent).detail),
    );
    await click(el, "[data-browse-scenarios]");
    expect(opened).toEqual(["scenarios"]);
  });

  it("can't browse while a game is starting", async () => {
    const el = await panel();
    el.busy = true;
    await click(el, "[data-scenarios-toggle]");
    expect(
      el.querySelector<HTMLButtonElement>("[data-browse-scenarios]")?.disabled,
    ).toBe(true);
  });

  it("shows a placeholder for a thumbnail that doesn't load", async () => {
    picker.downloadPlayableScenario.mockReturnValue(new Promise(() => {}));
    const el = await panel();
    await preselect(el, 1);
    const img = el.querySelector("[data-selected-scenario] img");
    expect(img?.getAttribute("src")).toContain(
      `/scenarios/${entry(1).id}/versions/1/thumbnail`,
    );

    img!.dispatchEvent(new Event("error"));
    await el.updateComplete;

    expect(el.querySelectorAll("[data-thumbnail-placeholder]")).toHaveLength(1);
  });

  it("downloads a pick from the browser, then offers the chosen nation to start", async () => {
    const bundle = { header: {} };
    let finish!: (v: unknown) => void;
    picker.downloadPlayableScenario.mockReturnValue(
      new Promise((r) => (finish = r)),
    );
    const el = await panel();
    const selections: unknown[] = [];
    el.addEventListener("scenario-selection", (e) =>
      selections.push((e as CustomEvent).detail),
    );
    await preselect(el, 2);

    // Collapsed before: the browser's pick opens it.
    expect(el.querySelector("[data-scenarios-toggle]")?.ariaExpanded).toBe(
      "true",
    );
    expect(picker.downloadPlayableScenario).toHaveBeenCalledWith(entry(2).id);
    expect(el.querySelector("[data-selected-scenario]")?.textContent).toContain(
      "scenario_picker.downloading",
    );
    expect(last(selections)).toBe("pending");

    finish({
      id: entry(2).id,
      version: 1,
      bundle,
      nations: [
        { id: "fr", name: "France", flag: "fr", playable: true },
        { id: "it", name: "Italy", flag: null, playable: true },
      ],
    });
    await flush();
    await el.updateComplete;

    // Two nations: nothing to start until one is chosen.
    expect(last(selections)).toBe("pending");
    await click(el, '[data-nation-id="it"]');
    expect(last(selections)).toEqual({ bundle, nationID: "it" });

    // Collapsed, the pick is out of sight: back to the modal's settings.
    await click(el, "[data-scenarios-toggle]");
    expect(last(selections)).toBeNull();
    await click(el, "[data-scenarios-toggle]");
    expect(last(selections)).toEqual({ bundle, nationID: "it" });

    await click(el, "[data-scenario-back]");
    expect(last(selections)).toBeNull();
    expect(el.querySelector("[data-browse-scenarios]")).not.toBeNull();
  });

  it("starts a one-nation scenario as soon as it downloads", async () => {
    const bundle = { header: {} };
    picker.downloadPlayableScenario.mockResolvedValue({
      id: entry(1).id,
      version: 1,
      bundle,
      nations: [{ id: "fr", name: "France", flag: "fr", playable: true }],
    });
    const el = await panel();
    const selections: unknown[] = [];
    el.addEventListener("scenario-selection", (e) =>
      selections.push((e as CustomEvent).detail),
    );
    await preselect(el, 1);

    expect(last(selections)).toEqual({ bundle, nationID: "fr" });

    el.reset();
    await el.updateComplete;
    expect(last(selections)).toBeNull();
  });

  it("drops a download whose pick was replaced", async () => {
    let finishFirst!: (v: unknown) => void;
    picker.downloadPlayableScenario
      .mockReturnValueOnce(new Promise((r) => (finishFirst = r)))
      .mockResolvedValueOnce("hash");
    const el = await panel();
    await preselect(el, 1);
    await preselect(el, 2);

    finishFirst({
      id: entry(1).id,
      version: 1,
      bundle: { header: {} },
      nations: [{ id: "fr", name: "France", flag: "fr", playable: true }],
    });
    await flush();
    await el.updateComplete;

    expect(el.querySelector("[data-selected-scenario]")?.textContent).toContain(
      "Scenario 2",
    );
    expect(el.querySelector("[data-scenario-error]")).not.toBeNull();
  });

  it("in a lobby, chooses the whole scenario as soon as it is picked", async () => {
    const download = {
      id: entry(1).id,
      version: 1,
      bundle: { header: {} },
      nations: [{ id: "fr", name: "France", flag: "fr", playable: true }],
    };
    picker.downloadPlayableScenario.mockResolvedValue(download);
    const el = await panel();
    el.lobby = true;
    const chosen: unknown[] = [];
    el.addEventListener("choose-scenario", (e) =>
      chosen.push((e as CustomEvent).detail),
    );
    const selections: unknown[] = [];
    el.addEventListener("scenario-selection", (e) => selections.push(e));
    await preselect(el, 1);

    expect(el.querySelector("[data-nation-id]")).toBeNull();
    expect(chosen).toEqual([download]);
    expect(selections).toEqual([]);
  });

  it("says it has a pick from the browser's until a reset", async () => {
    let resolve!: (v: unknown) => void;
    picker.downloadPlayableScenario.mockReturnValue(
      new Promise((r) => (resolve = r)),
    );
    const el = await panel();
    el.lobby = true;
    expect(el.hasPick()).toBe(false);
    el.preselect(entry(1));

    // Still downloading.
    expect(el.hasPick()).toBe(true);
    el.reset();
    expect(el.hasPick()).toBe(false);
    resolve("request_failed");
  });

  it("says why a pick can't be played, and retries", async () => {
    picker.downloadPlayableScenario.mockResolvedValueOnce("hash");
    const el = await panel();
    const selections: unknown[] = [];
    el.addEventListener("scenario-selection", (e) =>
      selections.push((e as CustomEvent).detail),
    );
    await preselect(el, 1);

    expect(el.querySelector("[data-scenario-error]")?.textContent).toContain(
      "scenario_picker.error.hash",
    );
    expect(el.querySelector("[data-nation-id]")).toBeNull();
    expect(last(selections)).toBe("pending");

    picker.downloadPlayableScenario.mockResolvedValueOnce("request_failed");
    await click(el, "[data-retry-scenario]");
    expect(picker.downloadPlayableScenario).toHaveBeenCalledTimes(2);
    expect(el.querySelector("[data-scenario-error]")?.textContent).toContain(
      "scenario_picker.error.request_failed",
    );

    await click(el, "[data-scenario-back]");
    expect(el.querySelector("[data-selected-scenario]")).toBeNull();
    expect(el.querySelector("[data-browse-scenarios]")).not.toBeNull();
  });
});

describe("<scenario-picker-panel> Workshop", () => {
  const workshop = {
    publish: vi.fn(),
    subscribedScenarios: vi.fn(),
    open: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    workshop.subscribedScenarios.mockResolvedValue([
      { itemId: "11", scenarioId: entry(1).id },
      { itemId: "12", scenarioId: entry(2).id },
    ]);
    workshop.open.mockResolvedValue(true);
    api.getPublishedScenario.mockImplementation(async (id: string) =>
      id === entry(1).id
        ? {
            id,
            name: "Europe",
            description: "War",
            createdAt: "",
            versions: [
              {
                version: 3,
                hash: "h",
                engineCommit: "c",
                sizeBytes: 1,
                createdAt: "",
              },
            ],
          }
        : "not_found",
    );
    window.openfrontDesktop = { workshop };
  });

  afterEach(() => {
    delete window.openfrontDesktop;
  });

  it("isn't offered without the desktop shell's Workshop bridge", async () => {
    delete window.openfrontDesktop;
    const el = await panel();
    await click(el, "[data-scenarios-toggle]");
    expect(el.querySelector("[data-browse-scenarios]")).not.toBeNull();
    expect(el.querySelector("[data-workshop-scenarios]")).toBeNull();
  });

  it("lists subscribed scenarios by the API's name and thumbnail, and plays them", async () => {
    picker.downloadPlayableScenario.mockResolvedValue("hash");
    const el = await panel();
    await click(el, "[data-scenarios-toggle]");

    expect(el.querySelector("[data-browse-scenarios]")).not.toBeNull();
    const entries = el.querySelectorAll("[data-scenario-id]");
    expect(entries).toHaveLength(1);
    expect(entries[0].textContent).toContain("Europe");
    expect(entries[0].querySelector("img")?.getAttribute("src")).toContain(
      `/scenarios/${entry(1).id}/versions/3/thumbnail`,
    );

    await click(el, `[data-scenario-id="${entry(1).id}"]`);
    expect(picker.downloadPlayableScenario).toHaveBeenCalledWith(entry(1).id);
  });

  it("leaves out subscribed maps: they play from the Custom maps tab", async () => {
    workshop.subscribedScenarios.mockResolvedValue([
      { itemId: "11", scenarioId: entry(1).id },
    ]);
    api.getPublishedScenario.mockResolvedValue({
      id: entry(1).id,
      name: "Islands",
      description: "",
      createdAt: "",
      versions: [
        {
          version: 1,
          hash: "h",
          engineCommit: "c",
          sizeBytes: 1,
          createdAt: "",
          kinds: ["map"],
        },
      ],
    });
    const el = await panel();
    await click(el, "[data-scenarios-toggle]");

    expect(el.querySelector("[data-scenario-id]")).toBeNull();
    expect(
      el.querySelector("[data-workshop-scenarios]")?.textContent,
    ).toContain("scenario_picker.workshop_empty");
  });

  it("asks again each time the panel is opened", async () => {
    const el = await panel();
    await click(el, "[data-scenarios-toggle]");
    workshop.subscribedScenarios.mockResolvedValue([]);
    await click(el, "[data-scenarios-toggle]");
    await click(el, "[data-scenarios-toggle]");

    expect(workshop.subscribedScenarios).toHaveBeenCalledTimes(2);
    expect(el.querySelector("[data-scenario-id]")).toBeNull();
    expect(
      el.querySelector("[data-workshop-scenarios]")?.textContent,
    ).toContain("scenario_picker.workshop_empty");
  });

  it("shows the error with a Retry when the lookups failed", async () => {
    workshop.subscribedScenarios.mockResolvedValue([
      { itemId: "1", scenarioId: "a" },
    ]);
    api.getPublishedScenario.mockResolvedValue("request_failed");
    const el = await panel();
    await click(el, "[data-scenarios-toggle]");

    expect(
      el.querySelector("[data-workshop-scenarios]")?.textContent,
    ).not.toContain("scenario_picker.workshop_empty");
    expect(el.querySelector("[data-retry-workshop]")).not.toBeNull();

    await click(el, "[data-retry-workshop]");
    expect(workshop.subscribedScenarios).toHaveBeenCalledTimes(2);
  });

  it("opens the Workshop home from the Browse Workshop button", async () => {
    workshop.subscribedScenarios.mockResolvedValue([]);
    const el = await panel();
    await click(el, "[data-scenarios-toggle]");

    await click(el, "[data-workshop-browse]");
    expect(workshop.open).toHaveBeenCalledWith();
  });
});
