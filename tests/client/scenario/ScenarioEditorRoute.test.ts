import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import {
  canOpenScenarioEditor,
  canUseScenarioEditor,
  FORCE_SCENARIO_EDITOR_KEY,
  parseScenarioEditorHash,
  scenarioEditorHash,
} from "../../../src/client/scenario/ScenarioEditorRoute";

describe("the scenario editor's hash", () => {
  test("names no draft for the old start-screen link", () => {
    expect(parseScenarioEditorHash("#scenario-editor")).toEqual({
      draft: null,
    });
  });

  test("names a draft", () => {
    expect(parseScenarioEditorHash("#scenario-editor=AbCd1234")).toEqual({
      draft: "AbCd1234",
    });
  });

  test("isn't ours otherwise", () => {
    for (const hash of [
      "",
      "#",
      "#scenario-editor=",
      "#scenario-editor=no/good",
      "#scenario-editor=short",
      "#scenario-editorX",
      "#replay-viewer=AbCd1234",
    ]) {
      expect(parseScenarioEditorHash(hash)).toBeNull();
    }
  });

  test("round-trips", () => {
    for (const draft of [null, "AbCd1234"]) {
      expect(parseScenarioEditorHash(scenarioEditorHash(draft))).toEqual({
        draft,
      });
    }
  });
});

describe("canUseScenarioEditor", () => {
  const userMe = (player: { scenarioEditor?: boolean; flares?: string[] }) =>
    ({ user: {}, player: { publicId: "p", ...player } }) as UserMeResponse;

  test("is false signed out", () => {
    expect(canUseScenarioEditor(false)).toBe(false);
  });

  test("follows the API's scenarioEditor when it sends one", () => {
    expect(canUseScenarioEditor(userMe({ scenarioEditor: true }))).toBe(true);
    expect(canUseScenarioEditor(userMe({ scenarioEditor: false }))).toBe(false);
    // The field wins over the flare list: the API counts only granted flares.
    expect(
      canUseScenarioEditor(
        userMe({ scenarioEditor: false, flares: ["scenario_editor"] }),
      ),
    ).toBe(false);
  });

  test("falls back to the flare on an API without the field", () => {
    expect(canUseScenarioEditor(userMe({}))).toBe(false);
    expect(canUseScenarioEditor(userMe({ flares: ["other"] }))).toBe(false);
    expect(
      canUseScenarioEditor(userMe({ flares: ["other", "scenario_editor"] })),
    ).toBe(true);
  });
});

describe("canOpenScenarioEditor", () => {
  const entitled = {
    user: {},
    player: { publicId: "p", scenarioEditor: true },
  } as UserMeResponse;
  const setSteam = (on: boolean) => {
    if (on) {
      (window as { openfrontDesktop?: unknown }).openfrontDesktop = {
        steam: {},
      };
    } else {
      delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
    }
  };
  afterEach(() => {
    setSteam(false);
    localStorage.removeItem(FORCE_SCENARIO_EDITOR_KEY);
    history.replaceState(null, "", "/");
  });

  test("is false on the web, even entitled", () => {
    setSteam(false);
    expect(canOpenScenarioEditor(entitled)).toBe(false);
  });

  test("can be forced on the web for testing, still with the entitlement", () => {
    history.replaceState(null, "", "/?scenario-editor=1");
    expect(canOpenScenarioEditor(entitled)).toBe(true);
    expect(canOpenScenarioEditor(false)).toBe(false);

    // Remembered once the param is gone…
    history.replaceState(null, "", "/");
    expect(canOpenScenarioEditor(entitled)).toBe(true);

    // …until turned off.
    history.replaceState(null, "", "/?scenario-editor=0");
    expect(canOpenScenarioEditor(entitled)).toBe(false);
    history.replaceState(null, "", "/");
    expect(canOpenScenarioEditor(entitled)).toBe(false);
  });

  test("needs the entitlement in the Steam app", () => {
    setSteam(true);
    expect(canOpenScenarioEditor(entitled)).toBe(true);
    expect(canOpenScenarioEditor(false)).toBe(false);
    expect(
      canOpenScenarioEditor({
        user: {},
        player: { publicId: "p", scenarioEditor: false },
      } as UserMeResponse),
    ).toBe(false);
  });
});
