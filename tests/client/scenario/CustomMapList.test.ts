import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listPublishedScenarios: vi.fn() }));
vi.mock(
  "../../../src/client/scenario/ScenariosApi",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    listPublishedScenarios: api.listPublishedScenarios,
  }),
);

vi.mock("../../../src/client/Api", () => ({
  getApiBase: vi.fn(() => "https://api.test"),
}));

const picker = vi.hoisted(() => ({ myPublishedMaps: vi.fn() }));
vi.mock(
  "../../../src/client/scenario/ScenarioPicker",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    myPublishedMaps: picker.myPublishedMaps,
  }),
);

// Side-effect import so the custom element registers.
import "../../../src/client/scenario/CustomMapList";
import type {
  CustomMapList,
  CustomMapPick,
} from "../../../src/client/scenario/CustomMapList";

function published(n: number) {
  return {
    id: `map${String(n).padStart(19, "0")}`,
    name: `Map ${n}`,
    description: `About ${n}`,
    createdAt: "",
    latestVersion: 1,
    publishedAt: "",
  };
}

function entry(n: number) {
  const { id, name, description, latestVersion } = published(n);
  return { id, name, description, version: latestVersion };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

async function list(signedIn: boolean): Promise<CustomMapList> {
  const el = document.createElement("custom-map-list");
  el.signedIn = signedIn;
  document.body.replaceChildren(el);
  await flush();
  await el.updateComplete;
  return el;
}

function ids(el: Element, selector: string): string[] {
  return [...el.querySelectorAll(`${selector} [data-custom-map-id]`)].map((b) =>
    b.getAttribute("data-custom-map-id")!,
  );
}

describe("<custom-map-list>", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listPublishedScenarios.mockResolvedValue([published(1), published(2)]);
    picker.myPublishedMaps.mockResolvedValue([entry(2)]);
  });

  it("lists the player's own maps first, then everyone else's maps", async () => {
    const el = await list(true);

    expect(api.listPublishedScenarios).toHaveBeenCalledWith(1, 20, {
      kind: "map",
    });
    expect(picker.myPublishedMaps).toHaveBeenCalledTimes(1);
    expect(ids(el, "[data-my-maps]")).toEqual([entry(2).id]);
    // The player's own map isn't listed again among the shared ones.
    expect(ids(el, "[data-shared-maps]")).toEqual([entry(1).id]);
    const all = ids(el, "");
    expect(all).toEqual([entry(2).id, entry(1).id]);
  });

  it("lists only shared maps, signed out", async () => {
    const el = await list(false);

    expect(picker.myPublishedMaps).not.toHaveBeenCalled();
    expect(el.querySelector("[data-my-maps]")).toBeNull();
    expect(ids(el, "[data-shared-maps]")).toEqual([entry(1).id, entry(2).id]);
  });

  it("lists the player's own maps once they sign in with the list open", async () => {
    const el = await list(false);
    expect(picker.myPublishedMaps).not.toHaveBeenCalled();

    el.signedIn = true;
    await flush();
    await el.updateComplete;

    expect(picker.myPublishedMaps).toHaveBeenCalledTimes(1);
    expect(ids(el, "[data-my-maps]")).toEqual([entry(2).id]);
  });

  it("asks the modal to play the map picked", async () => {
    const el = await list(false);
    const picks: unknown[] = [];
    el.addEventListener("custom-map-pick", (e) =>
      picks.push((e as CustomEvent).detail),
    );

    el.querySelector<HTMLElement>(
      `[data-custom-map-id="${entry(1).id}"]`,
    )!.click();

    expect(picks).toEqual([entry(1)]);
  });

  it("shows how the picked map's download went, with a retry when it failed", async () => {
    const el = await list(false);
    const picks: unknown[] = [];
    el.addEventListener("custom-map-pick", (e) =>
      picks.push((e as CustomEvent).detail),
    );
    const failed: CustomMapPick = { entry: entry(1), download: "hash" };
    el.selected = failed;
    await el.updateComplete;

    const button = el.querySelector(`[data-custom-map-id="${entry(1).id}"]`)!;
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(el.querySelector("[data-custom-map-error]")?.textContent).toContain(
      "scenario_picker.error.hash",
    );
    const retry = [...el.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("scenario_picker.retry"),
    )!;
    retry.click();
    expect(picks).toEqual([entry(1)]);
  });

  it("offers a retry when the shared list fails", async () => {
    api.listPublishedScenarios.mockResolvedValueOnce("request_failed");
    const el = await list(false);
    expect(el.querySelector("[data-custom-map-error]")).not.toBeNull();

    const retry = [...el.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("scenario_picker.retry"),
    )!;
    retry.click();
    await flush();
    await el.updateComplete;

    expect(ids(el, "[data-shared-maps]")).toHaveLength(2);
  });
});
