import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import type { PlayerCosmetics } from "@openfront/shared/WireSchemas";
import { afterEach, describe, expect, test } from "vitest";
import { GraphicsOverridesSchema } from "../../src/client/render/gl/GraphicsOverrides";
import { applyGraphicsOverrides } from "../../src/client/render/gl/RenderOverrides";
import { createRenderSettings } from "../../src/client/render/gl/RenderSettings";
import { UserSettings } from "../../src/client/UserSettings";
import { visibleCosmetics } from "../../src/client/view/CosmeticVisibility";
import {
  makeEmptyGu,
  makeGameView,
  makeNameViewData,
  makePlayerUpdate,
} from "../util/viewStubs";

const EQUIPPED: PlayerCosmetics = {
  flag: "/flags/US.svg",
  pattern: { name: "stripes", patternData: "AAAA" },
  skin: { name: "lava", url: "/skins/lava.png" },
  crown: { name: "gold", url: "/crowns/gold.png" },
  effects: {
    transportShipTrail: { name: "rainbow", effectType: "transportShipTrail" },
    nukeTrail: { name: "spiral", effectType: "nukeTrail" },
    atom: { name: "sparkle", effectType: "nukeExplosion" },
    railroad: { name: "gold", effectType: "railroad" },
  },
  verified: true,
} as PlayerCosmetics;

describe("visibleCosmetics", () => {
  test("shows everything by default", () => {
    expect(visibleCosmetics(EQUIPPED, {}, "other")).toEqual(EQUIPPED);
  });

  test.each(["self", "teammate", "other"] as const)(
    "nobody hides all cosmetics for %s without changing equipped cosmetics",
    (owner) => {
      const equipped = structuredClone(EQUIPPED);
      expect(visibleCosmetics(EQUIPPED, { showFrom: "none" }, owner)).toEqual({
        verified: true,
      });
      expect(EQUIPPED).toEqual(equipped);
    },
  );

  test("always shows your own cosmetics", () => {
    const hideAll = {
      showFrom: "self",
      flags: false,
      territorySkins: false,
    } as const;
    expect(visibleCosmetics(EQUIPPED, hideAll, "self")).toBe(EQUIPPED);
  });

  test("only me hides everyone else's cosmetics but keeps the verified badge", () => {
    expect(visibleCosmetics(EQUIPPED, { showFrom: "self" }, "other")).toEqual({
      verified: true,
    });
    expect(
      visibleCosmetics(EQUIPPED, { showFrom: "self" }, "teammate"),
    ).toEqual({ verified: true });
  });

  test("my team shows teammates' cosmetics only", () => {
    const visibility = { showFrom: "teammates" } as const;
    expect(visibleCosmetics(EQUIPPED, visibility, "teammate")).toEqual(
      EQUIPPED,
    );
    expect(visibleCosmetics(EQUIPPED, visibility, "other")).toEqual({
      verified: true,
    });
  });

  test("hides each disabled category", () => {
    const visible = visibleCosmetics(
      EQUIPPED,
      { territorySkins: false, flags: false, crowns: false },
      "other",
    );
    expect(visible.pattern).toBeUndefined();
    expect(visible.skin).toBeUndefined();
    expect(visible.flag).toBeUndefined();
    expect(visible.crown).toBeUndefined();
    expect(visible.effects).toEqual(EQUIPPED.effects);
  });

  test("hides effects by effect type, including per-bomb explosion slots", () => {
    const visible = visibleCosmetics(
      EQUIPPED,
      { nukeExplosion: false, transportShipTrail: false },
      "other",
    );
    expect(Object.keys(visible.effects!).sort()).toEqual([
      "nukeTrail",
      "railroad",
    ]);
    expect(visible.flag).toBe(EQUIPPED.flag);
  });
});

describe("cosmetics graphics overrides", () => {
  test("schema accepts the cosmetics section and rejects bad values", () => {
    expect(
      GraphicsOverridesSchema.safeParse({ cosmetics: { showFrom: "none" } })
        .success,
    ).toBe(true);
    expect(
      GraphicsOverridesSchema.safeParse({
        cosmetics: { showFrom: "teammates", flags: false, flagOpacity: 0.5 },
      }).success,
    ).toBe(true);
    expect(
      GraphicsOverridesSchema.safeParse({ cosmetics: { showFrom: "allies" } })
        .success,
    ).toBe(false);
    expect(
      GraphicsOverridesSchema.safeParse({ cosmetics: { flagOpacity: 2 } })
        .success,
    ).toBe(false);
  });

  test("flag opacity sets the name pass flag alpha", () => {
    const settings = createRenderSettings();
    expect(settings.name.flagAlpha).toBe(1);
    applyGraphicsOverrides(settings, { cosmetics: { flagOpacity: 0.3 } });
    expect(settings.name.flagAlpha).toBe(0.3);
  });
});

describe("PlayerView cosmetics", () => {
  const userSettings = new UserSettings();
  // PlayerView decodes patterns for real, so leave the placeholder one out.
  const PLAYER_COSMETICS = {
    flag: EQUIPPED.flag,
    crown: EQUIPPED.crown,
  } as PlayerCosmetics;

  afterEach(() => userSettings.setGraphicsOverrides({}));

  // Registers both players through GameView.update, the path the renderer
  // reads them from.
  function gameWithPlayers() {
    const game = makeGameView({
      myClientID: "client-me",
      humans: [
        { clientID: "client-me", cosmetics: PLAYER_COSMETICS },
        { clientID: "client-other", cosmetics: PLAYER_COSMETICS },
      ] as never,
    });
    const gu = makeEmptyGu(1);
    gu.updates[GameUpdateType.Player] = [
      makePlayerUpdate({ id: "me", smallID: 1, clientID: "client-me" }),
      makePlayerUpdate({ id: "other", smallID: 2, clientID: "client-other" }),
    ];
    gu.playerNameViewData = {
      me: makeNameViewData(),
      other: makeNameViewData(),
    };
    game.update(gu);
    return { game, me: game.player("me"), other: game.player("other") };
  }

  test("applies the visibility settings to other players only", () => {
    userSettings.setGraphicsOverrides({ cosmetics: { showFrom: "self" } });
    const { me, other } = gameWithPlayers();
    expect(me.cosmetics.flag).toBe(EQUIPPED.flag);
    expect(other.cosmetics.flag).toBeUndefined();
    expect(other.equippedCosmetics.flag).toBe(EQUIPPED.flag);
  });

  test("knows what to draw of the starting players before the first update", () => {
    const start = (showFrom?: "self" | "none") => {
      userSettings.setGraphicsOverrides({ cosmetics: { showFrom } });
      return makeGameView({
        myClientID: "client-me",
        humans: [
          { clientID: "client-other", cosmetics: EQUIPPED },
          { clientID: "client-me", cosmetics: EQUIPPED },
          { clientID: "client-plain" },
        ] as never,
      })
        .startingCosmetics()
        .map(({ effects }) => effects?.atom?.name);
    };
    expect(start()).toEqual(["sparkle", "sparkle", undefined]);
    expect(start("self")).toEqual([undefined, "sparkle", undefined]);
    expect(start("none")).toEqual([undefined, undefined, undefined]);
  });

  test("refreshPlayerCosmetics picks up changed settings", () => {
    const { game, me, other } = gameWithPlayers();
    expect(other.cosmetics.crown).toEqual(EQUIPPED.crown);

    userSettings.setGraphicsOverrides({ cosmetics: { crowns: false } });
    game.refreshPlayerCosmetics();
    expect(other.cosmetics.crown).toBeUndefined();
    expect(me.cosmetics.crown).toEqual(EQUIPPED.crown);

    userSettings.setGraphicsOverrides({ cosmetics: { showFrom: "none" } });
    game.refreshPlayerCosmetics();
    for (const player of [me, other]) {
      expect(player.cosmetics.crown).toBeUndefined();
      expect(player.cosmetics.flag).toBeUndefined();
      expect(player.equippedCosmetics).toEqual(PLAYER_COSMETICS);
    }

    userSettings.setGraphicsOverrides({});
    game.refreshPlayerCosmetics();
    expect(me.cosmetics).toEqual(PLAYER_COSMETICS);
    expect(other.cosmetics).toEqual(PLAYER_COSMETICS);
  });
});
