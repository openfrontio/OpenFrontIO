import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const recordExposure = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../../src/client/Experiments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Experiments")>()),
  recordExposure,
}));
// The account publishExperimentsForTest publishes for: the groups stay its own
// when a profile arrives.
vi.mock("../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Auth")>()),
  peekAuthHeader: () => "Bearer t",
  userAuth: async () => ({ jwt: "t", claims: { sub: "test-account" } }),
}));

import {
  publishExperimentsForTest,
  resetExperimentsForTest,
} from "../../src/client/Experiments";
import {
  promptPlace,
  startFeedbackPlacement,
} from "../../src/client/FeedbackPlacement";
import { closeFeedbackPoll } from "../../src/client/FeedbackPollApi";
import { gamePortal } from "../../src/client/GamePortal";

const groups = (variant: string | null) =>
  publishExperimentsForTest(
    variant === null
      ? []
      : [
          {
            key: "feedback_placement",
            surface: "ui",
            variant,
            counted: true,
            params: {},
          },
        ],
  );
const round = { id: "7", extraQuestion: null, rewardGames: 10 };
const withPoll = (over: object = {}) =>
  ({
    user: {},
    player: {
      publicId: "me",
      feedbackPoll: { round, answered: false, dismissed: false, ...over },
    },
  }) as unknown as UserMeResponse;
const profile = (detail: UserMeResponse | false) =>
  document.dispatchEvent(new CustomEvent("userMeResponse", { detail }));

beforeEach(() => {
  resetExperimentsForTest();
  profile(false);
  recordExposure.mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe("promptPlace", () => {
  it.each([
    ["home", "home"],
    ["lobby", "lobby"],
    ["control", "end_screen"],
    ["sidebar", "end_screen"],
    [null, "end_screen"],
  ])("arm %s: %s", (arm, place) => {
    groups(arm);
    expect(promptPlace()).toBe(place);
  });

  it("is the end screen before the groups are known", () => {
    expect(promptPlace()).toBe("end_screen");
  });

  it("is the end screen on a game portal, whatever the arm", () => {
    groups("home");
    vi.spyOn(gamePortal, "isOnGamePortal").mockReturnValue(true);
    expect(promptPlace()).toBe("end_screen");
  });
});

describe("startFeedbackPlacement", () => {
  beforeAll(() => startFeedbackPlacement());

  it.each(["control", "home", "lobby"])(
    "joins the %s arm once the profile and the groups are known, in either order",
    (arm) => {
      groups(arm);
      expect(recordExposure).not.toHaveBeenCalled();
      profile(withPoll());
      expect(recordExposure).toHaveBeenCalledWith("feedback_placement", "ui");

      resetExperimentsForTest();
      recordExposure.mockClear();
      profile(withPoll());
      expect(recordExposure).not.toHaveBeenCalled();
      groups(arm);
      expect(recordExposure).toHaveBeenCalledWith("feedback_placement", "ui");
    },
  );

  it.each([
    ["answered", withPoll({ answered: true })],
    ["dismissed", withPoll({ dismissed: true })],
    ["no round", withPoll({ round: null })],
    ["signed out", false as const],
  ])("doesn't join: %s", (_why, me) => {
    groups("home");
    profile(me);
    expect(recordExposure).not.toHaveBeenCalled();
  });

  it("doesn't join after Not now that never reached the server", () => {
    closeFeedbackPoll("me", "70");
    groups("home");
    profile(withPoll({ round: { ...round, id: "70" } }));
    expect(recordExposure).not.toHaveBeenCalled();
  });

  it("doesn't join with no group, or on a game portal", () => {
    groups(null);
    profile(withPoll());
    vi.spyOn(gamePortal, "isOnGamePortal").mockReturnValue(true);
    groups("home");
    expect(recordExposure).not.toHaveBeenCalled();
  });
});
