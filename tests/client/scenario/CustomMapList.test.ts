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

// Side-effect import so the custom element registers.
import "../../../src/client/scenario/CustomMapList";
import type {
  CustomMapList,
  CustomMapPick,
} from "../../../src/client/scenario/CustomMapList";

const entry = {
  id: "map0000000000000000001",
  name: "Islands",
  description: "Many islands",
  version: 2,
};

async function list(selected: CustomMapPick | null = null) {
  const el = document.createElement("custom-map-list");
  el.selected = selected;
  document.body.replaceChildren(el);
  await el.updateComplete;
  return el;
}

function events(el: CustomMapList, type: string): unknown[] {
  const seen: unknown[] = [];
  el.addEventListener(type, (e) => seen.push((e as CustomEvent).detail));
  return seen;
}

describe("<custom-map-list>", () => {
  it("asks the modal to open the browser on its maps", async () => {
    const el = await list();
    const opened = events(el, "open-scenario-browser");
    expect(el.querySelector("[data-custom-map-id]")).toBeNull();

    el.querySelector<HTMLElement>("[data-browse-maps]")!.click();
    expect(opened).toEqual(["maps"]);
  });

  it("can't browse while a game is starting", async () => {
    const el = await list();
    el.busy = true;
    await el.updateComplete;
    expect(
      el.querySelector<HTMLButtonElement>("[data-browse-maps]")?.disabled,
    ).toBe(true);
  });

  it("shows the map picked while it downloads", async () => {
    const el = await list({ entry, download: "loading" });
    const card = el.querySelector(`[data-custom-map-id="${entry.id}"]`);
    expect(card?.textContent).toContain("Islands");
    expect(card?.textContent).toContain("Many islands");
    expect(card?.textContent).toContain("custom_maps.downloading");
    expect(card?.querySelector("img")?.getAttribute("src")).toContain(
      `/scenarios/${entry.id}/versions/2/thumbnail`,
    );
    // Another map can still be browsed for.
    expect(el.querySelector("[data-browse-maps]")).not.toBeNull();
  });

  it("says why the picked map failed, and retries it", async () => {
    const el = await list({ entry, download: "hash" });
    const picks = events(el, "custom-map-pick");
    expect(el.querySelector("[data-custom-map-error]")?.textContent).toContain(
      "scenario_picker.error.hash",
    );

    el.querySelector<HTMLElement>("[data-retry-custom-map]")!.click();
    expect(picks).toEqual([entry]);
  });

  it("shows no status once the map has downloaded", async () => {
    const el = await list({
      entry,
      download: {} as CustomMapPick["download"],
    });
    expect(el.querySelector("[data-custom-map-id]")).not.toBeNull();
    expect(el.querySelector("[data-custom-map-error]")).toBeNull();
    expect(el.textContent).not.toContain("custom_maps.downloading");
  });
});

function published(id: string, name: string, kinds: string[]) {
  return {
    id,
    name,
    description: `About ${name}`,
    createdAt: "",
    versions: [
      {
        version: 4,
        hash: "h",
        engineCommit: "c",
        sizeBytes: 1,
        createdAt: "",
        kinds,
      },
    ],
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

async function settled(el: CustomMapList) {
  await flush();
  await el.updateComplete;
}

describe("<custom-map-list> Workshop", () => {
  const workshop = {
    publish: vi.fn(),
    subscribedScenarios: vi.fn(),
    open: vi.fn(),
  };
  const MAP = "map0000000000000000011";
  const SCENARIO = "scn0000000000000000012";

  beforeEach(() => {
    vi.clearAllMocks();
    workshop.subscribedScenarios.mockResolvedValue([
      { itemId: "11", scenarioId: MAP },
      { itemId: "12", scenarioId: SCENARIO },
    ]);
    workshop.open.mockResolvedValue(true);
    api.getPublishedScenario.mockImplementation(async (id: string) =>
      id === MAP
        ? published(id, "Archipelago", ["map"])
        : published(id, "Europe", ["scenario", "map"]),
    );
    window.openfrontDesktop = { workshop };
  });

  afterEach(() => {
    delete window.openfrontDesktop;
  });

  it("isn't offered without the desktop shell's Workshop bridge", async () => {
    delete window.openfrontDesktop;
    const el = await list();
    await settled(el);
    expect(el.querySelector("[data-workshop-maps]")).toBeNull();
    expect(workshop.subscribedScenarios).not.toHaveBeenCalled();
  });

  it("lists subscribed maps, not scenarios, and picks one", async () => {
    const el = await list();
    const picks = events(el, "custom-map-pick");
    await settled(el);

    const entries = el.querySelectorAll("[data-workshop-map-id]");
    expect(entries).toHaveLength(1);
    expect(entries[0].textContent).toContain("Archipelago");
    expect(entries[0].querySelector("img")?.getAttribute("src")).toContain(
      `/scenarios/${MAP}/versions/4/thumbnail`,
    );

    (entries[0] as HTMLElement).click();
    expect(picks).toEqual([
      {
        id: MAP,
        name: "Archipelago",
        description: "About Archipelago",
        version: 4,
      },
    ]);
  });

  it("can't pick a Workshop map while a game is starting", async () => {
    const el = await list();
    await settled(el);
    el.busy = true;
    await el.updateComplete;
    expect(
      el.querySelector<HTMLButtonElement>(`[data-workshop-map-id="${MAP}"]`)
        ?.disabled,
    ).toBe(true);
  });

  it("asks again each time the tab opens", async () => {
    const el = await list();
    await settled(el);
    workshop.subscribedScenarios.mockResolvedValue([]);
    el.remove();
    document.body.append(el);
    await settled(el);

    expect(workshop.subscribedScenarios).toHaveBeenCalledTimes(2);
    expect(el.querySelector("[data-workshop-map-id]")).toBeNull();
    expect(el.querySelector("[data-workshop-maps]")?.textContent).toContain(
      "custom_maps.workshop_empty",
    );
  });

  it("shows the error with a Retry when the lookups failed", async () => {
    api.getPublishedScenario.mockResolvedValue("request_failed");
    const el = await list();
    await settled(el);

    expect(el.querySelector("[data-workshop-maps]")?.textContent).toContain(
      "scenario_picker.error.request_failed",
    );
    api.getPublishedScenario.mockImplementation(async (id: string) =>
      id === MAP ? published(id, "Archipelago", ["map"]) : "not_found",
    );
    el.querySelector<HTMLElement>("[data-retry-workshop]")!.click();
    await settled(el);
    expect(el.querySelectorAll("[data-workshop-map-id]")).toHaveLength(1);
  });

  it("opens the Workshop home from the Browse Workshop button", async () => {
    const el = await list();
    await settled(el);
    el.querySelector<HTMLElement>("[data-workshop-browse]")!.click();
    expect(workshop.open).toHaveBeenCalledWith();
  });
});
