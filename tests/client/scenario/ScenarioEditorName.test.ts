import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  createScenario: vi.fn(async (_meta: { name: string }) => "error" as const),
}));

vi.mock(
  "../../../src/client/scenario/ScenariosApi",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    listMyScenarios: vi.fn(async () => []),
    createScenario: api.createScenario,
  }),
);

vi.mock("../../../src/client/scenario/ScenarioDrafts", () => ({
  scenarioDrafts: { list: vi.fn(async () => []) },
}));

// The loading and error screens link home, which reads the page's config.
vi.mock("../../../src/client/Utils", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homeHref: () => "/",
}));

vi.mock("../../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn(async () => {}),
}));

import {
  newScenarioDocument,
  serializeScenarioDocument,
} from "../../../src/client/scenario/ScenarioDocument";
import "../../../src/client/scenario/ScenarioEditor";

async function mount(): Promise<
  HTMLElement & { updateComplete: Promise<unknown> }
> {
  const el = document.createElement("scenario-editor") as HTMLElement & {
    updateComplete: Promise<unknown>;
  };
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

async function typeName(
  el: HTMLElement & { updateComplete: Promise<unknown> },
  name: string,
) {
  const input = el.querySelector<HTMLInputElement>('input[maxlength="29"]')!;
  input.value = name;
  input.dispatchEvent(new Event("input"));
  await el.updateComplete;
}

function createBlankButton(el: HTMLElement): HTMLButtonElement {
  return [...el.querySelectorAll("button")].find((b) =>
    b.textContent!.includes("scenario_editor.create_blank"),
  )!;
}

function fileInputs(el: HTMLElement): HTMLInputElement[] {
  return [...el.querySelectorAll<HTMLInputElement>('input[type="file"]')];
}

async function importFile(
  el: HTMLElement & { updateComplete: Promise<unknown> },
  contents: ReturnType<typeof newScenarioDocument>,
  // Typed into the name field while the file is being read.
  typedMeanwhile?: string,
) {
  const input = fileInputs(el).find((i) => i.accept.includes("json"))!;
  const file = new File(
    [JSON.stringify(serializeScenarioDocument(contents))],
    "s.json",
  );
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change"));
  if (typedMeanwhile !== undefined) {
    const name = el.querySelector<HTMLInputElement>('input[maxlength="29"]')!;
    name.value = typedMeanwhile;
    name.dispatchEvent(new Event("input"));
  }
  await vi.waitFor(() => expect(api.createScenario).toHaveBeenCalled());
}

describe("the scenario editor's new-draft name", () => {
  beforeEach(() => {
    api.createScenario.mockClear();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("takes a name a map can have", async () => {
    const el = await mount();
    await typeName(el, "My Map (v2) - test.1");
    expect(el.querySelector("[data-name-invalid]")).toBeNull();
    expect(createBlankButton(el).disabled).toBe(false);
    expect(fileInputs(el).every((i) => !i.disabled)).toBe(true);

    createBlankButton(el).click();
    await vi.waitFor(() => expect(api.createScenario).toHaveBeenCalled());
    expect(api.createScenario.mock.calls[0][0].name).toBe(
      "My Map (v2) - test.1",
    );
  });

  it("refuses one a map can't have, so the draft could always publish as one", async () => {
    const el = await mount();
    await typeName(el, "Café!");
    expect(el.querySelector("[data-name-invalid]")).not.toBeNull();
    expect(createBlankButton(el).disabled).toBe(true);
    expect(fileInputs(el).every((i) => i.disabled)).toBe(true);

    createBlankButton(el).click();
    await new Promise((r) => setTimeout(r, 10));
    expect(api.createScenario).not.toHaveBeenCalled();
  });

  it("offers a close button on the start screen that goes home", async () => {
    const el = await mount();
    const close = el.querySelector<HTMLAnchorElement>("[data-close-editor]");
    expect(close).not.toBeNull();
    expect(close!.getAttribute("href")).toBe("/");
  });

  it("caps the name at a map name's length", async () => {
    const el = await mount();
    expect(
      el.querySelector<HTMLInputElement>('input[maxlength="29"]'),
    ).not.toBeNull();
  });

  it("names a blank one 'Untitled scenario' when left empty", async () => {
    const el = await mount();
    await typeName(el, "   ");
    expect(el.querySelector("[data-name-invalid]")).toBeNull();
    createBlankButton(el).click();
    await vi.waitFor(() => expect(api.createScenario).toHaveBeenCalled());
    expect(api.createScenario.mock.calls[0][0].name).toBe("Untitled scenario");
  });

  it("swaps an imported file's name no map can have for the typed one", async () => {
    const el = await mount();
    await typeName(el, "Imported");
    await importFile(el, newScenarioDocument("Ünïcode name!", 100, 100));
    expect(api.createScenario.mock.calls[0][0].name).toBe("Imported");
  });

  it("names the import as the field read when it was picked", async () => {
    const el = await mount();
    await typeName(el, "Imported");
    await importFile(
      el,
      newScenarioDocument("Ünïcode name!", 100, 100),
      "Bad!",
    );
    expect(api.createScenario.mock.calls[0][0].name).toBe("Imported");
  });

  it("keeps an imported file's name a map can have", async () => {
    const el = await mount();
    await typeName(el, "Typed");
    await importFile(el, newScenarioDocument("From the file", 100, 100));
    expect(api.createScenario.mock.calls[0][0].name).toBe("From the file");
  });
});
