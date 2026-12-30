import { afterEach, describe, expect, it, vi } from "vitest";
import {
  androidAppFor,
  androidAppJoinUrl,
  androidAppOffer,
} from "../../src/client/AppHandoff";

const { os } = vi.hoisted(() => ({
  os: { isAndroid: true, isIOS: false },
}));
vi.mock("../../src/client/Platform", () => ({ Platform: os }));

const { onCrazyGames } = vi.hoisted(() => ({ onCrazyGames: { value: false } }));
vi.mock("../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: { isOnCrazyGames: () => onCrazyGames.value },
}));

const PROD = { packageName: "io.openfront.android", siteHost: "openfront.io" };
const STAGING = {
  packageName: "io.openfront.app.staging",
  siteHost: "openfront.dev",
};

describe("androidAppFor", () => {
  it("offers the prod app on openfront.io", () => {
    expect(androidAppFor("openfront.io")).toEqual(PROD);
  });

  it("offers the staging app on openfront.dev", () => {
    expect(androidAppFor("openfront.dev")).toEqual(STAGING);
  });

  // Each is a deployment with its own lobbies, which the app can't reach.
  it("offers nothing on other deployments", () => {
    expect(androidAppFor("main.openfront.dev")).toBeNull();
    expect(androidAppFor("my-branch.openfront.dev")).toBeNull();
    expect(androidAppFor("blue.openfront.io")).toBeNull();
    expect(androidAppFor("localhost")).toBeNull();
  });
});

describe("androidAppJoinUrl", () => {
  it("opens the lobby in the app, falling back to its Play Store page", () => {
    expect(androidAppJoinUrl(PROD, "/w2/game/aB3xY9zQ12")).toBe(
      "intent://openfront.io/w2/game/aB3xY9zQ12#Intent;scheme=https;" +
        "package=io.openfront.android;S.browser_fallback_url=" +
        "https%3A%2F%2Fplay.google.com%2Fstore%2Fapps%2Fdetails%3Fid%3D" +
        "io.openfront.android;end",
    );
  });
});

describe("androidAppOffer", () => {
  afterEach(() => {
    os.isAndroid = true;
    os.isIOS = false;
    onCrazyGames.value = false;
    delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
  });

  it("offers the app on Android mobile web", () => {
    expect(androidAppOffer("openfront.io", "")).toEqual(PROD);
  });

  it("offers nothing off Android", () => {
    os.isAndroid = false;
    expect(androidAppOffer("openfront.io", "")).toBeNull();
    os.isIOS = true;
    expect(androidAppOffer("openfront.io", "")).toBeNull();
  });

  it("offers nothing inside the app itself", () => {
    (window as { openfrontDesktop?: unknown }).openfrontDesktop = {};
    expect(androidAppOffer("openfront.io", "")).toBeNull();
  });

  it("offers nothing inside a portal", () => {
    onCrazyGames.value = true;
    expect(androidAppOffer("openfront.io", "")).toBeNull();
  });

  it("keeps host, spectate and follow links in the browser", () => {
    expect(androidAppOffer("openfront.io", "?host")).toBeNull();
    expect(androidAppOffer("openfront.io", "?spectate")).toBeNull();
    expect(androidAppOffer("openfront.io", "?player=SYNTHPUBLIC1")).toBeNull();
  });
});
