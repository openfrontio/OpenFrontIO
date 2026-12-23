import { describe, expect, it } from "vitest";
import {
  ctaMadeKey,
  ctaVariant,
  splitAroundName,
  type CtaEnv,
} from "../../src/client/scenario/MakeYourOwn";

const web: CtaEnv = {
  onPortal: false,
  inMobileApp: false,
  inSteamApp: false,
  editorAvailable: false,
  promotionsOff: false,
};
const steam: CtaEnv = { ...web, inSteamApp: true, editorAvailable: true };

function me(over: {
  scenarioEditor?: boolean;
  steamLicence?: boolean;
}): Parameters<typeof ctaVariant>[1] {
  return {
    player: { scenarioEditor: over.scenarioEditor ?? false, flares: [] },
    steamLicence: over.steamLicence ?? false,
  } as unknown as Parameters<typeof ctaVariant>[1];
}

describe("ctaVariant", () => {
  it("is hidden on portals and in the mobile apps", () => {
    expect(ctaVariant({ ...web, onPortal: true }, false)).toBe("hidden");
    expect(ctaVariant({ ...web, inMobileApp: true }, false)).toBe("hidden");
  });

  it("opens the editor in the Steam app for an entitled account", () => {
    expect(ctaVariant(steam, me({ scenarioEditor: true }))).toBe("open_editor");
  });

  it("opens the editor even with promotions off", () => {
    expect(
      ctaVariant(
        { ...steam, promotionsOff: true },
        me({ scenarioEditor: true }),
      ),
    ).toBe("open_editor");
  });

  it("points Steam players without access at Deluxe, unless promotions are off", () => {
    expect(ctaVariant(steam, me({}))).toBe("deluxe_store");
    expect(ctaVariant({ ...steam, promotionsOff: true }, me({}))).toBe(
      "hidden",
    );
  });

  it("opens the editor on the web when it is forced on", () => {
    expect(
      ctaVariant(
        { ...web, editorAvailable: true },
        me({ scenarioEditor: true }),
      ),
    ).toBe("open_editor");
  });

  it("tells a web player with access the editor is on Steam", () => {
    expect(ctaVariant(web, me({ scenarioEditor: true }))).toBe("web_access");
  });

  it("sends a web player who owns the game to Deluxe, others to the game", () => {
    expect(ctaVariant(web, me({ steamLicence: true }))).toBe("deluxe_store");
    expect(ctaVariant(web, me({}))).toBe("game_store");
    expect(ctaVariant(web, false)).toBe("game_store");
  });
});

describe("sentence", () => {
  it("names the author per kind, or none", () => {
    expect(ctaMadeKey("map", "VoltMaker")).toBe("make_your_own.made_map");
    expect(ctaMadeKey("scenario", "VoltMaker")).toBe(
      "make_your_own.made_scenario",
    );
    expect(ctaMadeKey("map", undefined)).toBe("make_your_own.made_anon");
  });

  it("splits around the name without treating it as markup", () => {
    expect(splitAroundName("Map made by \uE000 in it.", "\uE000")).toEqual([
      "Map made by ",
      " in it.",
    ]);
    expect(splitAroundName("Made in it.", "\uE000")).toBeNull();
  });
});
