import { describe, expect, it, vi } from "vitest";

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
