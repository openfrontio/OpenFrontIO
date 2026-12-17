import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  createScenario: vi.fn(
    async (_meta: { name: string }): Promise<object | string> =>
      "request_failed",
  ),
  listMyScenarios: vi.fn(async (): Promise<object[]> => []),
  deleteScenario: vi.fn(async (_id: string): Promise<true | string> => true),
  renameScenarioDraft: vi.fn(
    async (_draft: object, _name: string): Promise<object | string> => ({}),
  ),
}));

const local = vi.hoisted(() => ({
  list: vi.fn(async (): Promise<object[]> => []),
  load: vi.fn(async (_id: string): Promise<object | undefined> => undefined),
  save: vi.fn(async (_id: string, _doc: object) => {}),
  remove: vi.fn(async (_id: string) => {}),
}));

const dialogs = vi.hoisted(() => ({
  showInGameAlert: vi.fn(async (_message: string) => {}),
  showInGameConfirm: vi.fn(async (_message: string, _opts: object) => true),
}));

vi.mock(
  "../../../src/client/scenario/ScenariosApi",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    listMyScenarios: api.listMyScenarios,
    createScenario: api.createScenario,
    deleteScenario: api.deleteScenario,
    renameScenarioDraft: api.renameScenarioDraft,
  }),
);

vi.mock("../../../src/client/scenario/ScenarioDrafts", () => ({
  scenarioDrafts: local,
}));

vi.mock("../../../src/client/InGameModal", () => dialogs);

const pictures = vi.hoisted(() => ({
  loadDraftThumbnails: vi.fn(
    async (_drafts: object[]) => new Map<string, string>(),
  ),
  keepDraftThumbnail: vi.fn(
    async (_id: string, _picture: string, _savedAt: string) => {},
  ),
  removeDraftThumbnail: vi.fn(async (_id: string) => {}),
}));
vi.mock("../../../src/client/scenario/DraftThumbnails", () => pictures);

vi.mock("../../../src/client/ApiBase", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getApiBase: () => "https://api.test",
}));

// The map cards load their pictures as they scroll into view.
vi.stubGlobal(
  "IntersectionObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const manifests = vi.hoisted(() => ({
  loadCachedManifest: vi.fn(async () => ({
    name: "Map",
    map: { width: 2000, height: 1000, num_land_tiles: 1 },
    nations: [],
  })),
}));
vi.mock("../../../src/client/TerrainMapFileLoader", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...manifests,
}));

import type { MapPicker } from "../../../src/client/components/map/MapPicker";
import {
  newScenarioDocument,
  serializeScenarioDocument,
} from "../../../src/client/scenario/ScenarioDocument";
// A value import, so the module loads and the custom element registers.
import { ScenarioEditorModal } from "../../../src/client/scenario/ScenarioEditorModal";
import { takeNewDraft } from "../../../src/client/scenario/ScenarioEditorStart";

async function mount(): Promise<ScenarioEditorModal> {
  const el = document.createElement(
    "scenario-editor-modal",
  ) as ScenarioEditorModal;
  expect(el).toBeInstanceOf(ScenarioEditorModal);
  document.body.appendChild(el);
  await el.updateComplete;
  el.open();
  await el.updateComplete;
  return el;
}

/** Opened on the new scenario, starting from `source`. */
async function mountNew(
  source: "map" | "blank" | "file" = "blank",
): Promise<ScenarioEditorModal> {
  const el = await mount();
  await showNew(el, source);
  return el;
}

async function showNew(
  el: ScenarioEditorModal,
  source: "map" | "blank" | "file" = "blank",
) {
  await vi.waitFor(() =>
    expect(byText(el, `scenario_editor.from_${source}`)).toBeDefined(),
  );
  byText(el, `scenario_editor.from_${source}`)!.click();
  await el.updateComplete;
}

function byText(el: HTMLElement, label: string) {
  return [...el.querySelectorAll("button")].find(
    (b) => b.textContent!.trim() === label,
  );
}

async function typeName(el: ScenarioEditorModal, name: string) {
  const input = el.querySelector<HTMLInputElement>('input[maxlength="29"]')!;
  input.value = name;
  input.dispatchEvent(new Event("input"));
  await el.updateComplete;
}

function createButton(el: HTMLElement): HTMLButtonElement {
  return el.querySelector<HTMLButtonElement>("[data-create]")!;
}

function fileInputs(el: HTMLElement): HTMLInputElement[] {
  return [...el.querySelectorAll<HTMLInputElement>('input[type="file"]')];
}

async function pickFile(el: ScenarioEditorModal, file: File) {
  const input = fileInputs(el).find((i) => i.accept.includes("json"))!;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change"));
  await el.updateComplete;
}

async function importFile(
  el: ScenarioEditorModal,
  contents: ReturnType<typeof newScenarioDocument>,
  // Typed into the name field while the file is being read.
  typedMeanwhile?: string,
) {
  await pickFile(
    el,
    new File([JSON.stringify(serializeScenarioDocument(contents))], "s.json"),
  );
  createButton(el).click();
  if (typedMeanwhile !== undefined) {
    const name = el.querySelector<HTMLInputElement>('input[maxlength="29"]')!;
    name.value = typedMeanwhile;
    name.dispatchEvent(new Event("input"));
  }
  await vi.waitFor(() => expect(api.createScenario).toHaveBeenCalled());
}

describe("the scenario editor modal's new-draft name", () => {
  beforeEach(() => {
    api.createScenario.mockClear();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    history.replaceState(null, "", "/");
  });

  it("takes a name a map can have", async () => {
    const el = await mountNew();
    await typeName(el, "My Map (v2) - test.1");
    expect(el.querySelector("[data-name-invalid]")).toBeNull();
    expect(createButton(el).disabled).toBe(false);

    createButton(el).click();
    await vi.waitFor(() => expect(api.createScenario).toHaveBeenCalled());
    expect(api.createScenario.mock.calls[0][0].name).toBe(
      "My Map (v2) - test.1",
    );
  });

  it("refuses one a map can't have, so the draft could always publish as one", async () => {
    const el = await mountNew();
    await typeName(el, "Café!");
    expect(el.querySelector("[data-name-invalid]")).not.toBeNull();
    expect(createButton(el).disabled).toBe(true);

    createButton(el).click();
    await new Promise((r) => setTimeout(r, 10));
    expect(api.createScenario).not.toHaveBeenCalled();
  });

  it("caps the name at a map name's length", async () => {
    const el = await mountNew();
    expect(
      el.querySelector<HTMLInputElement>('input[maxlength="29"]'),
    ).not.toBeNull();
  });

  it("names a blank one 'Untitled scenario' when left empty", async () => {
    const el = await mountNew();
    await typeName(el, "   ");
    expect(el.querySelector("[data-name-invalid]")).toBeNull();
    createButton(el).click();
    await vi.waitFor(() => expect(api.createScenario).toHaveBeenCalled());
    expect(api.createScenario.mock.calls[0][0].name).toBe("Untitled scenario");
  });

  it("swaps an imported file's name no map can have for the typed one", async () => {
    const el = await mountNew("file");
    await typeName(el, "Imported");
    await importFile(el, newScenarioDocument("Ünïcode name!", 100, 100));
    expect(api.createScenario.mock.calls[0][0].name).toBe("Imported");
  });

  it("names the import as the field read when it was picked", async () => {
    const el = await mountNew("file");
    await typeName(el, "Imported");
    await importFile(
      el,
      newScenarioDocument("Ünïcode name!", 100, 100),
      "Bad!",
    );
    expect(api.createScenario.mock.calls[0][0].name).toBe("Imported");
  });

  it("keeps an imported file's name unless one is typed", async () => {
    const el = await mountNew("file");
    await importFile(el, newScenarioDocument("From the file", 100, 100));
    expect(api.createScenario.mock.calls[0][0].name).toBe("From the file");
    document.body.innerHTML = "";
    api.createScenario.mockClear();

    const other = await mountNew("file");
    await typeName(other, "Typed");
    await importFile(other, newScenarioDocument("From the file", 100, 100));
    expect(api.createScenario.mock.calls[0][0].name).toBe("Typed");
  });
});

describe("the scenario editor modal's create", () => {
  afterEach(() => {
    api.createScenario.mockReset();
    api.createScenario.mockResolvedValue("request_failed");
    document.body.innerHTML = "";
    history.replaceState(null, "", "/");
  });

  it("opens the new draft and hands the editor its document", async () => {
    api.createScenario.mockResolvedValue({
      id: "AbCd1234",
      name: "New one",
      description: "",
      createdAt: "",
    });
    const el = await mountNew();
    await typeName(el, "New one");
    createButton(el).click();
    await vi.waitFor(() =>
      expect(window.location.hash).toBe("#scenario-editor=AbCd1234"),
    );
    const handed = takeNewDraft("AbCd1234");
    expect(handed?.doc.meta.name).toBe("New one");
    // Taken once: a reload loads the draft from the API instead.
    expect(takeNewDraft("AbCd1234")).toBeNull();
  });

  it("stays locked while the editor loads, so no other create takes its place", async () => {
    api.createScenario.mockResolvedValue({
      id: "AbCd1234",
      name: "New one",
      description: "",
      createdAt: "",
    });
    const el = await mountNew();
    createButton(el).click();
    await vi.waitFor(() =>
      expect(window.location.hash).toBe("#scenario-editor=AbCd1234"),
    );
    await el.updateComplete;
    expect(createButton(el).disabled).toBe(true);
    createButton(el).click();
    expect(api.createScenario).toHaveBeenCalledTimes(1);
    takeNewDraft("AbCd1234");
    // Main closes it as the editor opens; open again, it takes a new draft.
    el.close();
    el.open();
    await el.updateComplete;
    await showNew(el);
    expect(createButton(el).disabled).toBe(false);
  });

  it("says why the API refused, and stays open", async () => {
    api.createScenario.mockResolvedValue("limit");
    const el = await mountNew();
    createButton(el).click();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-create-error]")).not.toBeNull(),
    );
    expect(el.querySelector("[data-create-error]")!.textContent).toContain(
      "scenario_editor.error_limit",
    );
    expect(window.location.hash).not.toContain("scenario-editor=");
    expect(createButton(el).disabled).toBe(false);
  });

  it("lets a create pending across a close finish without opening it", async () => {
    let finish!: (created: object) => void;
    api.createScenario.mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    );
    const el = await mountNew();
    createButton(el).click();
    await vi.waitFor(() => expect(api.createScenario).toHaveBeenCalled());
    el.close();
    el.open();
    await el.updateComplete;
    await showNew(el);
    // The reopened modal isn't held by it.
    expect(createButton(el).disabled).toBe(false);
    finish({ id: "Late1234", name: "Late", description: "", createdAt: "" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(window.location.hash).not.toContain("scenario-editor=");
    // Its document is still kept, for the draft opened later.
    expect(takeNewDraft("Late1234")?.doc.meta.name).toBeDefined();
  });

  it("starts from a stock map picked by its picture", async () => {
    const el = await mountNew("map");
    expect(createButton(el).disabled).toBe(true);
    expect(el.querySelector("[data-picked]")!.textContent).toContain(
      "scenario_editor.choose_map",
    );
    const picker = el.querySelector<MapPicker>("map-picker")!;
    // A scenario needs a map of its own: no Random.
    expect(picker.hideRandom).toBe(true);
    picker.onSelectMap!("Europe" as never);
    await vi.waitFor(() =>
      expect(el.querySelector("[data-picked]")!.textContent).toContain(
        "2000 × 1000",
      ),
    );
    expect(createButton(el).disabled).toBe(false);
  });

  it("says why a stock map too large to edit can't be used", async () => {
    manifests.loadCachedManifest.mockResolvedValueOnce({
      name: "Huge",
      map: { width: 6000, height: 400, num_land_tiles: 1 },
      nations: [],
    });
    const el = await mountNew("map");
    const picker = el.querySelector<MapPicker>("map-picker")!;
    expect(picker.unavailable!({ width: 2000, height: 1000 } as never)).toBe(
      null,
    );
    expect(picker.unavailable!({ width: 6000, height: 400 } as never)).toBe(
      "scenario_editor.stock_too_large",
    );
    picker.onSelectMap!("Passage" as never);
    await vi.waitFor(() =>
      expect(el.querySelector("[data-picked]")!.textContent).toContain(
        "scenario_editor.stock_too_large",
      ),
    );
    expect(createButton(el).disabled).toBe(true);
  });

  it("takes a blank map's size from a preset or the fields", async () => {
    const el = await mountNew();
    el.querySelector<HTMLElement>('[data-size="2000x1500"]')!.click();
    await el.updateComplete;
    const [width, height] = el.querySelectorAll<HTMLInputElement>(
      'input[type="number"]',
    );
    expect([width.value, height.value]).toEqual(["2000", "1500"]);
    width.value = "2001";
    width.dispatchEvent(new Event("input"));
    await el.updateComplete;
    // Not a multiple of 4.
    expect(createButton(el).disabled).toBe(true);
    expect(el.querySelector("[data-picked]")!.textContent).toContain(
      "scenario_editor.size_rule",
    );
    expect(
      el.querySelector('[data-size="2000x1500"]')!.getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("drops a file read in an opening the modal has since closed", async () => {
    const el = await mountNew("file");
    let read!: (text: string) => void;
    const file = new File([], "s.json");
    file.text = () => new Promise<string>((resolve) => (read = resolve));
    await pickFile(el, file);
    createButton(el).click();
    el.close();
    el.open();
    read(
      JSON.stringify(
        serializeScenarioDocument(newScenarioDocument("Old one", 100, 100)),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.createScenario).not.toHaveBeenCalled();
  });
});

describe("the scenario editor modal's drafts", () => {
  afterEach(() => {
    api.listMyScenarios.mockResolvedValue([]);
    document.body.innerHTML = "";
  });

  it("opens on them, with New scenario a click away and Back returning", async () => {
    api.listMyScenarios.mockResolvedValue([
      { id: "AbCd1234", name: "Mine", latestVersion: null },
    ]);
    const el = await mount();
    await vi.waitFor(() =>
      expect(el.querySelector('[data-section="drafts"]')).not.toBeNull(),
    );
    expect(el.querySelector("[data-create]")).toBeNull();

    el.querySelector<HTMLElement>("[data-new-scenario]")!.click();
    await el.updateComplete;
    expect(el.querySelector("[data-create]")).not.toBeNull();
    expect(el.querySelector('[data-section="drafts"]')).toBeNull();
    expect(el.querySelector("[data-new-scenario]")).toBeNull();

    const back = () =>
      el.querySelector<HTMLElement>('[aria-label="common.back"]')!;
    back().click();
    await el.updateComplete;
    expect(el.querySelector('[data-section="drafts"]')).not.toBeNull();
    expect(el.isOpen()).toBe(true);
    back().click();
    expect(el.isOpen()).toBe(false);
  });

  it("goes Back to the list while it's still loading", async () => {
    api.listMyScenarios.mockReturnValueOnce(new Promise(() => {}));
    const el = await mount();
    el.querySelector<HTMLElement>("[data-new-scenario]")!.click();
    await el.updateComplete;
    el.querySelector<HTMLElement>('[aria-label="common.back"]')!.click();
    await el.updateComplete;
    expect(el.isOpen()).toBe(true);
    expect(document.activeElement).toBe(
      el.querySelector("[data-new-scenario]"),
    );
  });

  it("starts someone with none on the new scenario, and Back closes", async () => {
    const el = await mount();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-create]")).not.toBeNull(),
    );
    el.querySelector<HTMLElement>('[aria-label="common.back"]')!.click();
    expect(el.isOpen()).toBe(false);
  });

  it("says why they couldn't be listed, rather than that there are none", async () => {
    api.listMyScenarios.mockResolvedValue("unauthorized" as never);
    pictures.loadDraftThumbnails.mockClear();
    const el = await mount();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-list-error]")!.textContent).toContain(
        "scenario_editor.error_unauthorized",
      ),
    );
    expect(el.querySelector("[data-create]")).toBeNull();
    expect(el.querySelector("[data-new-scenario]")).not.toBeNull();
    // Loading them would remove every draft's picture.
    expect(pictures.loadDraftThumbnails).not.toHaveBeenCalled();
  });

  it("lists published scenarios apart from drafts, each with its picture", async () => {
    api.listMyScenarios.mockResolvedValue([
      { id: "Draft123", name: "Draft", latestVersion: null },
      { id: "Draft456", name: "Elsewhere", latestVersion: null },
      { id: "Pub12345", name: "Released", latestVersion: 3 },
    ]);
    pictures.loadDraftThumbnails.mockResolvedValueOnce(
      new Map([["Draft123", "data:image/webp;base64,AA"]]),
    );
    const el = await mount();
    const card = (id: string) => el.querySelector(`[data-draft="${id}"]`)!;
    await vi.waitFor(() =>
      expect(card("Draft123").querySelector("img")?.getAttribute("src")).toBe(
        "data:image/webp;base64,AA",
      ),
    );
    const drafts = el.querySelector('[data-section="drafts"]')!;
    const published = el.querySelector('[data-section="published"]')!;
    expect(drafts.contains(card("Draft123"))).toBe(true);
    expect(drafts.contains(card("Pub12345"))).toBe(false);
    expect(published.contains(card("Pub12345"))).toBe(true);
    expect(
      drafts.compareDocumentPosition(published) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // One last edited in another browser has no picture here.
    expect(
      card("Draft456").querySelector("[data-thumbnail-placeholder]"),
    ).not.toBeNull();
    // A published one's is the API's, for its latest version.
    expect(
      card("Pub12345").querySelector("img")!.getAttribute("src"),
    ).toContain("/scenarios/Pub12345/versions/3/thumbnail");
    expect(pictures.loadDraftThumbnails).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: "Draft123" }),
      expect.objectContaining({ id: "Draft456" }),
    ]);
  });

  it("leaves out a list with nothing in it", async () => {
    api.listMyScenarios.mockResolvedValue([
      { id: "Pub12345", name: "Released", latestVersion: 1 },
    ]);
    const el = await mount();
    await vi.waitFor(() =>
      expect(el.querySelector('[data-section="published"]')).not.toBeNull(),
    );
    expect(el.querySelector('[data-section="drafts"]')).toBeNull();
  });

  it("shows only the latest listing", async () => {
    let first!: (list: object[]) => void;
    api.listMyScenarios.mockReturnValueOnce(
      new Promise((resolve) => (first = resolve)),
    );
    api.listMyScenarios.mockResolvedValueOnce([
      { id: "New12345", name: "Latest", latestVersion: null },
    ]);
    const el = await mount();
    el.close();
    el.open();
    await vi.waitFor(() =>
      expect(
        el.querySelector('[data-section="drafts"]')?.textContent,
      ).toContain("Latest"),
    );
    first([{ id: "Old12345", name: "Stale", latestVersion: null }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(
      el.querySelector('[data-section="drafts"]')!.textContent,
    ).not.toContain("Stale");
  });
});

describe("the scenario editor modal's draft rename and delete", () => {
  afterEach(() => {
    api.listMyScenarios.mockResolvedValue([]);
    local.list.mockResolvedValue([]);
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  async function mountWith(mine: object[], inBrowser: object[] = []) {
    api.listMyScenarios.mockResolvedValue(mine);
    local.list.mockResolvedValue(inBrowser);
    const el = await mount();
    await vi.waitFor(() =>
      expect(el.querySelector("[data-rename-draft]")).not.toBeNull(),
    );
    return el;
  }

  function find(el: HTMLElement, selector: string): HTMLElement {
    return el.querySelector<HTMLElement>(selector)!;
  }

  async function typeNewName(el: ScenarioEditorModal, name: string) {
    const input = find(el, "[data-rename-draft-input]") as HTMLInputElement;
    input.value = name;
    input.dispatchEvent(new Event("input"));
    await el.updateComplete;
    return input;
  }

  it("offers both only on drafts nothing's been published from", async () => {
    const el = await mountWith([
      { id: "Draft123", name: "Draft", latestVersion: null },
      { id: "Pub12345", name: "Published", latestVersion: 2 },
    ]);
    const draft = find(el, '[data-draft="Draft123"]');
    expect(draft.querySelector("[data-rename-draft]")).not.toBeNull();
    expect(draft.querySelector("[data-delete-draft]")).not.toBeNull();
    const published = find(el, '[data-draft="Pub12345"]');
    expect(published.querySelector("[data-rename-draft]")).toBeNull();
    expect(published.querySelector("[data-delete-draft]")).toBeNull();
  });

  it("deletes an account draft once confirmed, and lists again", async () => {
    const el = await mountWith([
      { id: "Draft123", name: "Draft", latestVersion: null },
    ]);
    api.listMyScenarios.mockClear();
    find(el, "[data-delete-draft]").click();
    await vi.waitFor(() =>
      expect(api.deleteScenario).toHaveBeenCalledWith("Draft123"),
    );
    expect(dialogs.showInGameConfirm.mock.calls[0][0]).toContain(
      "scenario_editor.delete_draft_confirm",
    );
    await vi.waitFor(() => expect(api.listMyScenarios).toHaveBeenCalled());
    expect(pictures.removeDraftThumbnail).toHaveBeenCalledWith("Draft123");
  });

  it("deletes nothing when the player backs out", async () => {
    dialogs.showInGameConfirm.mockResolvedValueOnce(false);
    const el = await mountWith([
      { id: "Draft123", name: "Draft", latestVersion: null },
    ]);
    find(el, "[data-delete-draft]").click();
    await vi.waitFor(() =>
      expect(dialogs.showInGameConfirm).toHaveBeenCalled(),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.deleteScenario).not.toHaveBeenCalled();
  });

  it("says why the API refused a delete", async () => {
    api.deleteScenario.mockResolvedValueOnce("published");
    const el = await mountWith([
      { id: "Draft123", name: "Draft", latestVersion: null },
    ]);
    find(el, "[data-delete-draft]").click();
    await vi.waitFor(() =>
      expect(dialogs.showInGameAlert).toHaveBeenCalledWith(
        "scenario_editor.error_published",
      ),
    );
  });

  it("renames an account draft to a name a map can have", async () => {
    const draft = { id: "Draft123", name: "Draft", latestVersion: null };
    const el = await mountWith([draft]);
    find(el, "[data-rename-draft]").click();
    await el.updateComplete;
    expect(
      (find(el, "[data-rename-draft-input]") as HTMLInputElement).value,
    ).toBe("Draft");

    await typeNewName(el, "Bad!");
    expect(
      find(el, "[data-draft]").querySelector("[data-name-invalid]"),
    ).not.toBeNull();
    expect((find(el, "[data-save-rename]") as HTMLButtonElement).disabled).toBe(
      true,
    );

    const input = await typeNewName(el, "Renamed");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await vi.waitFor(() =>
      expect(api.renameScenarioDraft).toHaveBeenCalledWith(draft, "Renamed"),
    );
    await vi.waitFor(() =>
      expect(el.querySelector("[data-rename-draft-input]")).toBeNull(),
    );
  });

  it("keeps the picture of a draft it renames", async () => {
    const savedAt = "2026-12-17T10:00:00.000Z";
    pictures.loadDraftThumbnails.mockResolvedValueOnce(
      new Map([["Draft123", "data:image/webp;base64,AA"]]),
    );
    api.renameScenarioDraft.mockResolvedValueOnce({
      documentUpdatedAt: savedAt,
    });
    const el = await mountWith([
      { id: "Draft123", name: "Draft", latestVersion: null },
    ]);
    await vi.waitFor(() =>
      expect(find(el, "[data-draft]").querySelector("img")).not.toBeNull(),
    );
    find(el, "[data-rename-draft]").click();
    await el.updateComplete;
    await typeNewName(el, "Renamed");
    find(el, "[data-save-rename]").click();
    // The rename is a save too, which would leave the picture out of date.
    await vi.waitFor(() =>
      expect(pictures.keepDraftThumbnail).toHaveBeenCalledWith(
        "Draft123",
        "data:image/webp;base64,AA",
        savedAt,
      ),
    );
  });

  it("keeps the field open when the API refuses the rename", async () => {
    api.renameScenarioDraft.mockResolvedValueOnce("published");
    const el = await mountWith([
      { id: "Draft123", name: "Draft", latestVersion: null },
    ]);
    find(el, "[data-rename-draft]").click();
    await el.updateComplete;
    find(el, "[data-save-rename]").click();
    await vi.waitFor(() =>
      expect(dialogs.showInGameAlert).toHaveBeenCalledWith(
        "scenario_editor.error_published",
      ),
    );
    await el.updateComplete;
    expect(el.querySelector("[data-rename-draft-input]")).not.toBeNull();
  });

  it("ends a rename on Escape without closing the modal", async () => {
    const el = await mountWith([
      { id: "Draft123", name: "Draft", latestVersion: null },
    ]);
    find(el, "[data-rename-draft]").click();
    await el.updateComplete;
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
    });
    find(el, "[data-rename-draft-input]").dispatchEvent(escape);
    await el.updateComplete;
    expect(el.querySelector("[data-rename-draft-input]")).toBeNull();
    expect(el.isOpen()).toBe(true);
  });

  it("keeps the field on Escape while the rename saves", async () => {
    let finish: (renamed: never) => void = () => {};
    api.renameScenarioDraft.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const el = await mountWith([
      { id: "Draft123", name: "Draft", latestVersion: null },
    ]);
    find(el, "[data-rename-draft]").click();
    await el.updateComplete;
    const input = await typeNewName(el, "Renamed");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await vi.waitFor(() => expect(api.renameScenarioDraft).toHaveBeenCalled());
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await el.updateComplete;
    // No Open while the request runs: the editor would open the old name.
    expect(el.querySelector("[data-rename-draft-input]")).not.toBeNull();

    finish({ id: "Draft123", name: "Renamed" } as never);
    await vi.waitFor(() =>
      expect(el.querySelector("[data-rename-draft-input]")).toBeNull(),
    );
  });

  it("offers no Open while a rename saves, even after reopening", async () => {
    let finish: (renamed: never) => void = () => {};
    api.renameScenarioDraft.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const el = await mountWith([
      { id: "Draft123", name: "Draft", latestVersion: null },
    ]);
    find(el, "[data-rename-draft]").click();
    await el.updateComplete;
    const input = await typeNewName(el, "Renamed");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await vi.waitFor(() => expect(api.renameScenarioDraft).toHaveBeenCalled());
    el.close();
    el.open();
    const open = () =>
      el.querySelector<HTMLButtonElement>('[data-draft="Draft123"] button')!;
    await vi.waitFor(() => expect(open()).not.toBeNull());
    // Opening now would let the editor save the old name over the rename.
    expect(open().disabled).toBe(true);

    finish({ id: "Draft123", name: "Renamed" } as never);
    await vi.waitFor(() => expect(open().disabled).toBe(false));
  });

  it("renames and deletes a draft kept in this browser", async () => {
    local.load.mockResolvedValue(newScenarioDocument("Local", 100, 100));
    const el = await mountWith([], [{ id: "loc-1", name: "Local" }]);

    find(el, "[data-rename-draft]").click();
    await el.updateComplete;
    await typeNewName(el, "Renamed");
    find(el, "[data-save-rename]").click();
    await vi.waitFor(() => expect(local.save).toHaveBeenCalled());
    expect(local.save.mock.calls[0][0]).toBe("loc-1");
    expect(local.save.mock.calls[0][1]).toMatchObject({
      meta: { name: "Renamed" },
    });
    await vi.waitFor(() =>
      expect(el.querySelector("[data-rename-draft-input]")).toBeNull(),
    );

    find(el, "[data-delete-draft]").click();
    await vi.waitFor(() => expect(local.remove).toHaveBeenCalledWith("loc-1"));
    expect(api.deleteScenario).not.toHaveBeenCalled();
  });

  it("says a draft removed from this browser meanwhile wasn't renamed", async () => {
    local.load.mockResolvedValue(undefined);
    const el = await mountWith([], [{ id: "loc-1", name: "Local" }]);

    find(el, "[data-rename-draft]").click();
    await el.updateComplete;
    await typeNewName(el, "Renamed");
    find(el, "[data-save-rename]").click();
    await vi.waitFor(() =>
      expect(dialogs.showInGameAlert).toHaveBeenCalledWith(
        "scenario_editor.draft_not_found",
      ),
    );
    expect(local.save).not.toHaveBeenCalled();
  });
});
