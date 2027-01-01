import {
  CosmeticPackItemSchema,
  CosmeticPackSchema,
  Cosmetics,
  CosmeticsSchema,
  Effect,
  effectMatchesSlot,
  EffectSchema,
  effectTypeForSlot,
  findEffect,
  findEffectForSlot,
  isNukeExplosionEffect,
  isTrailEffect,
  NukeExplosionAttributesSchema,
  SubscriptionSchema,
  TrailEffectAttributesSchema,
  TransportShipTrailAttributesSchema,
} from "@openfront/shared/CosmeticSchemas";
import {
  NEW_EXPLOSION_STYLES,
  WAKE_STYLES,
} from "@openfront/shared/EffectSettings";
import {
  PlayerCosmeticRefsSchema,
  PlayerCosmeticsSchema,
  PlayerEffectSchema,
} from "@openfront/shared/WireSchemas";

describe("Effect cosmetic schemas", () => {
  const base = {
    name: "spectrum",
    effectType: "transportShipTrail",
    product: null,
    rarity: "common",
  };

  describe("TrailEffectAttributesSchema", () => {
    it("parses a gradient with a color list, colorSize, and movementSpeed", () => {
      const parsed = TrailEffectAttributesSchema.parse({
        type: "gradient",
        colors: ["#f00", "#00f"],
        colorSize: 16,
        movementSpeed: 0.15,
      });
      expect(parsed).toEqual({
        type: "gradient",
        colors: ["#f00", "#00f"],
        colorSize: 16,
        movementSpeed: 0.15,
      });
    });

    it("accepts a single-color list (solid) and an empty list", () => {
      expect(
        TrailEffectAttributesSchema.safeParse({
          type: "gradient",
          colors: ["#f00"],
          colorSize: 16,
          movementSpeed: 0.15,
        }).success,
      ).toBe(true);
      expect(
        TrailEffectAttributesSchema.safeParse({
          type: "gradient",
          colors: [],
          colorSize: 16,
          movementSpeed: 0.15,
        }).success,
      ).toBe(true);
    });

    it("requires the gradient type, colors, colorSize, and movementSpeed", () => {
      // Unrecognized styles (no discriminated-union member) are rejected.
      expect(
        TrailEffectAttributesSchema.safeParse({ type: "solid" }).success,
      ).toBe(false);
      // colors, colorSize, and movementSpeed are all required.
      expect(
        TrailEffectAttributesSchema.safeParse({
          type: "gradient",
          colors: ["#f00"],
        }).success,
      ).toBe(false);
      expect(TrailEffectAttributesSchema.safeParse({}).success).toBe(false);
    });

    it("parses a transition with a color list and frequency", () => {
      const parsed = TrailEffectAttributesSchema.parse({
        type: "transition",
        colors: ["#002aff", "#4805ff"],
        frequency: 1,
      });
      expect(parsed).toEqual({
        type: "transition",
        colors: ["#002aff", "#4805ff"],
        frequency: 1,
      });
    });

    it("requires frequency for a transition", () => {
      expect(
        TrailEffectAttributesSchema.safeParse({
          type: "transition",
          colors: ["#002aff", "#4805ff"],
        }).success,
      ).toBe(false);
    });

    it("parses a spiral with colors, radius, strands, and rotationSpeed", () => {
      const parsed = TrailEffectAttributesSchema.parse({
        type: "spiral",
        colors: ["#ff0000", "#001eff", "#fcfcfc", "#00ffaa"],
        radius: 15,
        strands: 4,
        rotationSpeed: 5,
      });
      expect(parsed).toEqual({
        type: "spiral",
        colors: ["#ff0000", "#001eff", "#fcfcfc", "#00ffaa"],
        radius: 15,
        strands: 4,
        rotationSpeed: 5,
      });
    });

    it("requires spiral radius/strands/rotationSpeed and positive dimensions", () => {
      const valid = {
        type: "spiral",
        colors: ["#f00", "#00f"],
        radius: 15,
        strands: 4,
        rotationSpeed: 5,
      };
      for (const key of ["radius", "strands", "rotationSpeed"] as const) {
        const missing: Record<string, unknown> = { ...valid };
        delete missing[key];
        expect(TrailEffectAttributesSchema.safeParse(missing).success).toBe(
          false,
        );
      }
      expect(
        TrailEffectAttributesSchema.safeParse({ ...valid, radius: 0 }).success,
      ).toBe(false);
      expect(
        TrailEffectAttributesSchema.safeParse({ ...valid, strands: 2.5 })
          .success,
      ).toBe(true);
      expect(
        TrailEffectAttributesSchema.safeParse({ ...valid, strands: 0 }).success,
      ).toBe(false);
    });
  });

  describe.each([
    ["TransportShipTrail", TransportShipTrailAttributesSchema, WAKE_STYLES],
  ])("%sAttributesSchema", (_, schema, styles) => {
    const colors = ["#ff0000", "#00ffb3"];

    it("reads the old shapes exactly as they always were", () => {
      for (const attributes of [
        { type: "gradient", colors, colorSize: 0.5, movementSpeed: 2 },
        { type: "gradient", colors: [], colorSize: 99, movementSpeed: -99 },
        { type: "gradient", colors, colorSize: 0.5 },
        { type: "transition", colors, frequency: 2, radius: 4 },
        { type: "transition", colors, frequency: "2" },
        { type: "spiral", colors, radius: 15, strands: 4, rotationSpeed: 5 },
        { type: "spiral", colors, radius: 0, strands: 4, rotationSpeed: 5 },
        { type: "hologram", colors },
      ]) {
        const now = schema.safeParse(attributes);
        const before = TrailEffectAttributesSchema.safeParse(attributes);
        expect(now.success).toBe(before.success);
        expect(now.data).toEqual(before.data);
      }
    });

    it("keeps a new trail whatever its settings are", () => {
      for (const type of styles) {
        for (const settings of [{}, { spacing: 999 }, { spacing: "wide" }]) {
          const attributes = { type, colors, ...settings };
          expect(schema.parse(attributes)).toEqual(attributes);
        }
        expect(schema.safeParse({ type }).success).toBe(false);
      }
    });
  });

  describe("a trail in the catalogue", () => {
    const colors = ["#ff0000", "#00ffb3"];

    it("is dropped alone when its style is unknown", () => {
      const item = (effectType: string, name: string, type: string) => ({
        name,
        effectType,
        attributes: { type, colors },
        product: null,
        rarity: "common",
      });
      const { effects } = CosmeticsSchema.parse({
        patterns: {},
        flags: {},
        effects: {
          transportShipTrail: {
            good: item("transportShipTrail", "good", "wakeScales"),
            future: item("transportShipTrail", "future", "wakeHologram"),
          },
        },
      });
      expect(Object.keys(effects?.transportShipTrail ?? {})).toEqual(["good"]);
    });
  });

  describe("EffectSchema", () => {
    it("parses an effect (discriminated on effectType)", () => {
      expect(
        EffectSchema.safeParse({
          ...base,
          attributes: {
            type: "gradient",
            colors: ["#f00", "#0f0", "#00f"],
            colorSize: 16,
            movementSpeed: 0.15,
          },
        }).success,
      ).toBe(true);
    });

    it("parses a nukeTrail effect (same attributes, different effectType)", () => {
      expect(
        EffectSchema.safeParse({
          ...base,
          name: "tiel_red_gradient_nuke_trail",
          effectType: "nukeTrail",
          attributes: {
            type: "gradient",
            colors: ["#ff0000", "#00ffb3"],
            colorSize: 0.5,
            movementSpeed: 2,
          },
        }).success,
      ).toBe(true);
    });

    it("parses a spiral nukeTrail effect (the catalog spiral_tail shape)", () => {
      expect(
        EffectSchema.safeParse({
          name: "spiral_tail",
          effectType: "nukeTrail",
          attributes: {
            type: "spiral",
            colors: ["#ff0000", "#001eff", "#fcfcfc", "#00ffaa"],
            radius: 15,
            strands: 4,
            rotationSpeed: 5,
          },
          affiliateCode: null,
          product: null,
          priceHard: 123,
          rarity: "common",
        }).success,
      ).toBe(true);
    });

    it("rejects an effect with no attributes", () => {
      expect(EffectSchema.safeParse({ ...base }).success).toBe(false);
    });

    it("rejects an effect with an unknown effectType (no union member)", () => {
      expect(
        EffectSchema.safeParse({
          ...base,
          effectType: "glow",
          attributes: {
            type: "gradient",
            colors: ["#f00"],
            colorSize: 16,
            movementSpeed: 0.15,
          },
        }).success,
      ).toBe(false);
    });

    it("rejects an effect with a non-gradient attribute type", () => {
      expect(
        EffectSchema.safeParse({
          ...base,
          attributes: { type: "sparkle" },
        }).success,
      ).toBe(false);
    });
  });

  // Exact shape served by the production cosmetics.json: nested
  // effects[effectType][effectName], each effect carrying its effectType, and
  // extras (e.g. product.priceInCents) stripped.
  it("parses the real nested cosmetics.json effects", () => {
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: {
        transportShipTrail: {
          rainbow_ship: {
            name: "rainbow_ship",
            effectType: "transportShipTrail",
            attributes: {
              type: "gradient",
              colors: ["#ff0000", "#ffe600", "#00a8ff", "#7d5fff"],
              colorSize: 24,
              movementSpeed: 0.2,
            },
            affiliateCode: null,
            product: null,
            priceHard: 123,
            rarity: "common",
          },
          gradient: {
            name: "gradient",
            effectType: "transportShipTrail",
            attributes: {
              type: "gradient",
              colors: ["#aea2a2", "#a80000"],
              colorSize: 16,
              movementSpeed: 0.15,
            },
            affiliateCode: null,
            product: {
              price: "$0.99",
              priceInCents: 99,
              productId: "prod_x",
              priceId: "price_x",
            },
            rarity: "common",
          },
        },
        nukeTrail: {
          tiel_red_gradient_nuke_trail: {
            name: "tiel_red_gradient_nuke_trail",
            effectType: "nukeTrail",
            attributes: {
              type: "gradient",
              colors: ["#ff0000", "#00ffb3"],
              colorSize: 0.5,
              movementSpeed: 2,
            },
            affiliateCode: null,
            product: null,
            priceHard: 1,
            rarity: "common",
          },
        },
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(
        result.data.effects?.transportShipTrail?.rainbow_ship?.attributes
          ?.colors,
      ).toEqual(["#ff0000", "#ffe600", "#00a8ff", "#7d5fff"]);
      expect(
        result.data.effects?.nukeTrail?.tiel_red_gradient_nuke_trail
          ?.effectType,
      ).toBe("nukeTrail");
    }
  });

  it("tolerates an unknown effectType (outer key) without failing the parse", () => {
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: {
        transportShipTrail: {
          ship: {
            name: "ship",
            effectType: "transportShipTrail",
            attributes: {
              type: "gradient",
              colors: ["#fff"],
              colorSize: 16,
              movementSpeed: 0.15,
            },
            product: null,
            rarity: "common",
          },
        },
        someFutureEffect: {
          thing: {
            name: "thing",
            attributes: { type: "whatever" },
            product: null,
            rarity: "common",
          },
        },
      },
    });
    expect(result.success).toBe(true);
  });

  it("drops a newer-shaped effect within a known effectType without failing the catalog", () => {
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: {
        transportShipTrail: {
          good: {
            name: "good",
            effectType: "transportShipTrail",
            attributes: {
              type: "gradient",
              colors: ["#fff"],
              colorSize: 16,
              movementSpeed: 0.15,
            },
            product: null,
            rarity: "common",
          },
          // A newer effect shape this client doesn't understand yet — must be
          // dropped, not fail the whole catalog parse.
          future: {
            name: "future",
            effectType: "transportShipTrail",
            attributes: { type: "hologram", intensity: 3 },
            product: null,
            rarity: "common",
          },
        },
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      const trails = result.data.effects?.transportShipTrail;
      // The good effect survives...
      expect(trails?.good?.name).toBe("good");
      // ...and only the unparseable newer one is dropped.
      expect(trails?.future).toBeUndefined();
    }
  });
});

describe("findEffect", () => {
  const effect = (name: string) => ({
    name,
    attributes: {
      type: "gradient",
      colors: ["#fff"],
      colorSize: 16,
      movementSpeed: 0.15,
    } as const,
    product: null,
    rarity: "common" as const,
  });

  it("resolves by the catalog object key (the common key === name case)", () => {
    const cosmetics = {
      effects: { transportShipTrail: { spectrum: effect("spectrum") } },
    } as unknown as Cosmetics;
    expect(findEffect(cosmetics, "transportShipTrail", "spectrum")?.name).toBe(
      "spectrum",
    );
  });

  it("falls back to the name field when the object key differs", () => {
    // Catalog key "trail_01" but the effect's name is "spectrum"; selection and
    // flares are name-based, so the name must still resolve the effect.
    const cosmetics = {
      effects: { transportShipTrail: { trail_01: effect("spectrum") } },
    } as unknown as Cosmetics;
    expect(findEffect(cosmetics, "transportShipTrail", "spectrum")?.name).toBe(
      "spectrum",
    );
  });

  it("returns undefined for an unknown effect name", () => {
    const cosmetics = {
      effects: { transportShipTrail: { spectrum: effect("spectrum") } },
    } as unknown as Cosmetics;
    expect(
      findEffect(cosmetics, "transportShipTrail", "ghost"),
    ).toBeUndefined();
  });

  it("returns undefined for an unknown effectType or missing catalog", () => {
    const cosmetics = {
      effects: { transportShipTrail: { spectrum: effect("spectrum") } },
    } as unknown as Cosmetics;
    expect(findEffect(cosmetics, "wrongType", "spectrum")).toBeUndefined();
    expect(findEffect(null, "transportShipTrail", "spectrum")).toBeUndefined();
    expect(
      findEffect({} as Cosmetics, "transportShipTrail", "x"),
    ).toBeUndefined();
  });
});

describe("PlayerEffectSchema (identity: name + effectType)", () => {
  it("parses a name + effectType (attributes live in the catalog)", () => {
    expect(
      PlayerEffectSchema.safeParse({
        name: "spectrum",
        effectType: "transportShipTrail",
      }).success,
    ).toBe(true);
  });

  it("rejects an unknown effectType (not in EFFECT_TYPES)", () => {
    expect(
      PlayerEffectSchema.safeParse({
        name: "spectrum",
        effectType: "glow",
      }).success,
    ).toBe(false);
  });

  it("requires an effectType", () => {
    expect(PlayerEffectSchema.safeParse({ name: "spectrum" }).success).toBe(
      false,
    );
  });
});

describe("NukeExplosionAttributesSchema", () => {
  const atomShockwave = {
    type: "shockwave",
    nukeType: "atom",
    colors: ["#ff0000", "#bb00ff"],
    size: 50,
    speed: 50,
    thickness: 4,
    transitionSpeed: 5,
  };

  it("parses the atom shockwave attributes", () => {
    expect(NukeExplosionAttributesSchema.safeParse(atomShockwave).success).toBe(
      true,
    );
  });

  it("parses all three nukeTypes (atom, hydro, mirvWarhead)", () => {
    for (const nukeType of ["atom", "hydro", "mirvWarhead"]) {
      expect(
        NukeExplosionAttributesSchema.safeParse({ ...atomShockwave, nukeType })
          .success,
      ).toBe(true);
    }
  });

  it("parses both visual types (shockwave, sparkles)", () => {
    expect(NukeExplosionAttributesSchema.safeParse(atomShockwave).success).toBe(
      true,
    );
    expect(
      NukeExplosionAttributesSchema.safeParse({
        ...atomShockwave,
        type: "sparkles",
        density: 150,
      }).success,
    ).toBe(true);
  });

  it("sparkles require a positive density", () => {
    for (const density of [undefined, 0, -50]) {
      expect(
        NukeExplosionAttributesSchema.safeParse({
          ...atomShockwave,
          type: "sparkles",
          density,
        }).success,
      ).toBe(false);
    }
  });

  it("rejects an unknown nukeType or type (so it's dropped, not rendered wrong)", () => {
    expect(
      NukeExplosionAttributesSchema.safeParse({
        ...atomShockwave,
        nukeType: "hydrogen",
      }).success,
    ).toBe(false);
    expect(
      NukeExplosionAttributesSchema.safeParse({
        ...atomShockwave,
        type: "fireball",
      }).success,
    ).toBe(false);
  });

  it("rejects non-positive size and thickness (dropped, not rendered wrong)", () => {
    for (const patch of [
      { size: 0 },
      { size: -50 },
      { thickness: 0 },
      { thickness: -4 },
    ]) {
      expect(
        NukeExplosionAttributesSchema.safeParse({ ...atomShockwave, ...patch })
          .success,
      ).toBe(false);
    }
  });

  it("requires colors, size, speed, thickness, and transitionSpeed", () => {
    expect(
      NukeExplosionAttributesSchema.safeParse({
        type: "shockwave",
        nukeType: "atom",
      }).success,
    ).toBe(false);
  });
});

describe("NukeExplosionAttributesSchema embers", () => {
  const base = {
    nukeType: "atom" as const,
    colors: ["#ffffff", "#ff8a28"],
    size: 20,
    speed: 5,
    thickness: 1,
    transitionSpeed: 0,
  };

  it("accepts a valid embers style", () => {
    expect(
      NukeExplosionAttributesSchema.safeParse({
        ...base,
        type: "embers",
        density: 100,
      }).success,
    ).toBe(true);
  });

  it("rejects embers with a non-positive density", () => {
    expect(
      NukeExplosionAttributesSchema.safeParse({
        ...base,
        type: "embers",
        density: 0,
      }).success,
    ).toBe(false);
  });

  it("rejects embers missing density", () => {
    expect(
      NukeExplosionAttributesSchema.safeParse({ ...base, type: "embers" })
        .success,
    ).toBe(false);
  });
});

describe("nukeExplosion in the cosmetics catalog", () => {
  it("parses the atom shockwave catalog entry", () => {
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: {
        nukeExplosion: {
          atom_shockwave_purple_red: {
            name: "atom_shockwave_purple_red",
            effectType: "nukeExplosion",
            attributes: {
              size: 50,
              speed: 50,
              thickness: 4,
              colors: ["#ff0000", "#bb00ff"],
              nukeType: "atom",
              type: "shockwave",
              transitionSpeed: 5,
            },
            affiliateCode: null,
            product: null,
            priceHard: 1,
            rarity: "common",
          },
        },
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      const eff = result.data.effects?.nukeExplosion?.atom_shockwave_purple_red;
      expect(eff?.effectType).toBe("nukeExplosion");
      expect(eff?.attributes.colors).toEqual(["#ff0000", "#bb00ff"]);
    }
  });

  it("parses the rgb sparkles catalog entry", () => {
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: {
        nukeExplosion: {
          rgb_nuke_sparkles: {
            name: "rgb_nuke_sparkles",
            effectType: "nukeExplosion",
            attributes: {
              size: 250,
              type: "sparkles",
              speed: 10,
              colors: ["#ff0000", "#ffffff", "#0033ff"],
              nukeType: "atom",
              thickness: 3,
              transitionSpeed: 3,
              density: 150,
            },
            affiliateCode: null,
            product: null,
            priceHard: 1,
            rarity: "common",
          },
        },
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      const eff = result.data.effects?.nukeExplosion?.rgb_nuke_sparkles;
      expect(eff?.attributes.type).toBe("sparkles");
    }
  });

  it("drops a nukeExplosion effect with an unknown nukeType without failing the catalog", () => {
    const attrs = (nukeType: string) => ({
      type: "shockwave",
      nukeType,
      colors: [],
      size: 1,
      speed: 1,
      thickness: 1,
      transitionSpeed: 1,
    });
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: {
        nukeExplosion: {
          atom: {
            name: "atom",
            effectType: "nukeExplosion",
            attributes: attrs("atom"),
            product: null,
            rarity: "common",
          },
          future: {
            name: "future",
            effectType: "nukeExplosion",
            attributes: attrs("hydrogen"),
            product: null,
            rarity: "common",
          },
        },
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.effects?.nukeExplosion?.atom?.name).toBe("atom");
      expect(result.data.effects?.nukeExplosion?.future).toBeUndefined();
    }
  });
});

describe("structures effects", () => {
  const gradient = {
    name: "rwb_structure_gradient",
    effectType: "structures",
    attributes: {
      type: "gradient",
      colors: ["#f00000", "#ffffff", "#1000f5"],
      colorSize: 5,
      movementSpeed: 5,
    },
    affiliateCode: null,
    product: null,
    rarity: "common",
  };
  const transition = {
    name: "rwb_structure_transistion",
    effectType: "structures",
    attributes: {
      type: "transition",
      colors: ["#ff0000", "#ffffff", "#0008ff"],
      frequency: 5,
    },
    affiliateCode: null,
    product: null,
    priceHard: 1,
    rarity: "common",
  };

  it("parses the gradient and transition catalog entries", () => {
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: {
        structures: {
          rwb_structure_gradient: gradient,
          rwb_structure_transistion: transition,
        },
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(
        result.data.effects?.structures?.rwb_structure_gradient?.attributes
          .type,
      ).toBe("gradient");
      expect(
        result.data.effects?.structures?.rwb_structure_transistion?.attributes
          .type,
      ).toBe("transition");
    }
  });

  it("resolves the structures slot (slot = effectType)", () => {
    expect(effectTypeForSlot("structures")).toBe("structures");
    const parsed = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: { structures: { rwb_structure_gradient: gradient } },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(
      findEffectForSlot(parsed.data, "structures", "rwb_structure_gradient")
        ?.name,
    ).toBe("rwb_structure_gradient");
  });

  it("shares trail attribute shapes but is not a trail effect", () => {
    const eff = EffectSchema.parse(gradient);
    // Renders through the structures palette block, not a trail block.
    expect(isTrailEffect(eff)).toBe(false);
    expect(effectMatchesSlot(eff, "structures")).toBe(true);
    expect(effectMatchesSlot(eff, "transportShipTrail")).toBe(false);
  });

  it("rejects a structures effect with an unknown attribute type", () => {
    expect(
      EffectSchema.safeParse({
        ...gradient,
        attributes: { type: "sparkle", colors: [] },
      }).success,
    ).toBe(false);
  });
});

describe("warship effects", () => {
  const gradient = {
    name: "patriotic_warshipo",
    effectType: "warship",
    attributes: {
      type: "gradient",
      colors: ["#f00000", "#e6e6e6", "#1100ff"],
      colorSize: 5,
      movementSpeed: 10,
    },
    affiliateCode: null,
    product: null,
    priceHard: 10,
    rarity: "common",
  };
  const transition = {
    name: "warship_transition",
    effectType: "warship",
    attributes: {
      type: "transition",
      colors: ["#ff0000", "#ffffff", "#00ff88"],
      frequency: 5,
    },
    affiliateCode: null,
    product: null,
    rarity: "common",
  };

  it("parses the gradient and transition catalog entries", () => {
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: {
        warship: {
          patriotic_warshipo: gradient,
          warship_transition: transition,
        },
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(
        result.data.effects?.warship?.patriotic_warshipo?.attributes.type,
      ).toBe("gradient");
      expect(
        result.data.effects?.warship?.warship_transition?.attributes.type,
      ).toBe("transition");
    }
  });

  it("resolves the warship slot (slot = effectType)", () => {
    expect(effectTypeForSlot("warship")).toBe("warship");
    const parsed = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: { warship: { patriotic_warshipo: gradient } },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(
      findEffectForSlot(parsed.data, "warship", "patriotic_warshipo")?.name,
    ).toBe("patriotic_warshipo");
  });

  it("shares trail attribute shapes but is not a trail effect", () => {
    const eff = EffectSchema.parse(gradient);
    // Renders through the warship palette block, not a trail block.
    expect(isTrailEffect(eff)).toBe(false);
    expect(effectMatchesSlot(eff, "warship")).toBe(true);
    expect(effectMatchesSlot(eff, "structures")).toBe(false);
    expect(effectMatchesSlot(eff, "transportShipTrail")).toBe(false);
  });

  it("rejects a warship effect with an unknown attribute type", () => {
    expect(
      EffectSchema.safeParse({
        ...gradient,
        attributes: { type: "sparkle", colors: [] },
      }).success,
    ).toBe(false);
  });
});

describe("train effects", () => {
  const gradient = {
    name: "train_gradient",
    effectType: "train",
    attributes: {
      type: "gradient",
      colors: ["#ff0000", "#0000ff"],
      colorSize: 2,
      movementSpeed: 1,
    },
    affiliateCode: null,
    product: null,
    priceHard: 10,
    rarity: "common",
  };
  const transition = {
    name: "train_transition",
    effectType: "train",
    attributes: {
      type: "transition",
      colors: ["#ff0000", "#ffffff", "#00ff88"],
      frequency: 3,
    },
    affiliateCode: null,
    product: null,
    rarity: "common",
  };

  it("parses the gradient and transition catalog entries", () => {
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: {
        train: {
          train_gradient: gradient,
          train_transition: transition,
        },
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.effects?.train?.train_gradient?.attributes.type).toBe(
        "gradient",
      );
      expect(
        result.data.effects?.train?.train_transition?.attributes.type,
      ).toBe("transition");
    }
  });

  it("resolves the train slot (slot = effectType)", () => {
    expect(effectTypeForSlot("train")).toBe("train");
    const parsed = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: { train: { train_gradient: gradient } },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(
      findEffectForSlot(parsed.data, "train", "train_gradient")?.name,
    ).toBe("train_gradient");
  });

  it("shares trail attribute shapes but is not a trail effect", () => {
    const eff = EffectSchema.parse(gradient);
    // Renders through the train palette block, not a trail block.
    expect(isTrailEffect(eff)).toBe(false);
    expect(effectMatchesSlot(eff, "train")).toBe(true);
    expect(effectMatchesSlot(eff, "warship")).toBe(false);
    expect(effectMatchesSlot(eff, "structures")).toBe(false);
    expect(effectMatchesSlot(eff, "transportShipTrail")).toBe(false);
  });

  it("rejects a train effect with an unknown attribute type", () => {
    expect(
      EffectSchema.safeParse({
        ...gradient,
        attributes: { type: "sparkle", colors: [] },
      }).success,
    ).toBe(false);
  });
});

describe("railroad effects", () => {
  const gradient = {
    name: "railroad_gradient",
    effectType: "railroad",
    attributes: {
      type: "gradient",
      colors: ["#ff0000", "#0000ff"],
      colorSize: 2,
      movementSpeed: 1,
    },
    affiliateCode: null,
    product: null,
    priceHard: 10,
    rarity: "common",
  };
  const transition = {
    name: "railroad_transition",
    effectType: "railroad",
    attributes: {
      type: "transition",
      colors: ["#ff0000", "#ffffff", "#00ff88"],
      frequency: 3,
    },
    affiliateCode: null,
    product: null,
    rarity: "common",
  };

  it("parses the gradient and transition catalog entries", () => {
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: {
        railroad: {
          railroad_gradient: gradient,
          railroad_transition: transition,
        },
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(
        result.data.effects?.railroad?.railroad_gradient?.attributes.type,
      ).toBe("gradient");
      expect(
        result.data.effects?.railroad?.railroad_transition?.attributes.type,
      ).toBe("transition");
    }
  });

  it("resolves the railroad slot (slot = effectType)", () => {
    expect(effectTypeForSlot("railroad")).toBe("railroad");
    const parsed = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: { railroad: { railroad_gradient: gradient } },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(
      findEffectForSlot(parsed.data, "railroad", "railroad_gradient")?.name,
    ).toBe("railroad_gradient");
  });

  it("shares trail attribute shapes but is not a trail effect", () => {
    const eff = EffectSchema.parse(gradient);
    // Renders through the railroad palette block, not a trail block.
    expect(isTrailEffect(eff)).toBe(false);
    expect(effectMatchesSlot(eff, "railroad")).toBe(true);
    expect(effectMatchesSlot(eff, "warship")).toBe(false);
    expect(effectMatchesSlot(eff, "structures")).toBe(false);
    expect(effectMatchesSlot(eff, "transportShipTrail")).toBe(false);
  });

  it("rejects a railroad effect with an unknown attribute type", () => {
    expect(
      EffectSchema.safeParse({
        ...gradient,
        attributes: { type: "sparkle", colors: [] },
      }).success,
    ).toBe(false);
  });
});

describe("isTrailEffect", () => {
  it("is true for a trail effect and false for a nukeExplosion", () => {
    const trail = EffectSchema.parse({
      name: "spectrum",
      effectType: "transportShipTrail",
      product: null,
      rarity: "common",
      attributes: {
        type: "gradient",
        colors: ["#fff"],
        colorSize: 16,
        movementSpeed: 0.15,
      },
    });
    const boom = EffectSchema.parse({
      name: "atom_shockwave_purple_red",
      effectType: "nukeExplosion",
      product: null,
      rarity: "common",
      attributes: {
        type: "shockwave",
        nukeType: "atom",
        colors: ["#f00"],
        size: 50,
        speed: 50,
        thickness: 4,
        transitionSpeed: 5,
      },
    });
    expect(isTrailEffect(trail)).toBe(true);
    expect(isTrailEffect(boom)).toBe(false);
  });
});

describe("effect selection slots", () => {
  const trail: Effect = EffectSchema.parse({
    name: "spectrum",
    effectType: "transportShipTrail",
    product: null,
    rarity: "common",
    attributes: {
      type: "gradient",
      colors: ["#fff"],
      colorSize: 16,
      movementSpeed: 0.15,
    },
  });
  const atomBoom: Effect = EffectSchema.parse({
    name: "atom_boom",
    effectType: "nukeExplosion",
    product: null,
    rarity: "common",
    attributes: {
      type: "shockwave",
      nukeType: "atom",
      colors: ["#f00"],
      size: 50,
      speed: 50,
      thickness: 4,
      transitionSpeed: 5,
    },
  });

  it("isNukeExplosionEffect narrows nukeExplosion effects", () => {
    expect(isNukeExplosionEffect(atomBoom)).toBe(true);
    expect(isNukeExplosionEffect(trail)).toBe(false);
  });

  it("effectTypeForSlot maps trail slots to themselves and nukeTypes to nukeExplosion", () => {
    expect(effectTypeForSlot("transportShipTrail")).toBe("transportShipTrail");
    expect(effectTypeForSlot("nukeTrail")).toBe("nukeTrail");
    expect(effectTypeForSlot("atom")).toBe("nukeExplosion");
    expect(effectTypeForSlot("hydro")).toBe("nukeExplosion");
    expect(effectTypeForSlot("mirvWarhead")).toBe("nukeExplosion");
    // A bare "nukeExplosion" is no longer a valid slot (selection is per nukeType).
    expect(effectTypeForSlot("nukeExplosion")).toBeUndefined();
    expect(effectTypeForSlot("bogus")).toBeUndefined();
  });

  it("effectMatchesSlot ties a nuke effect to its own nukeType slot", () => {
    expect(effectMatchesSlot(atomBoom, "atom")).toBe(true);
    expect(effectMatchesSlot(atomBoom, "hydro")).toBe(false);
    expect(effectMatchesSlot(atomBoom, "mirvWarhead")).toBe(false);
    // A trail matches its effectType slot, not a nukeType slot.
    expect(effectMatchesSlot(trail, "transportShipTrail")).toBe(true);
    expect(effectMatchesSlot(trail, "atom")).toBe(false);
  });

  it("findEffectForSlot resolves a slot + name against the catalog", () => {
    const parsed = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      effects: {
        transportShipTrail: { spectrum: trail },
        nukeExplosion: { atom_boom: atomBoom },
      },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const catalog = parsed.data;

    expect(findEffectForSlot(catalog, "atom", "atom_boom")?.name).toBe(
      "atom_boom",
    );
    expect(
      findEffectForSlot(catalog, "transportShipTrail", "spectrum")?.name,
    ).toBe("spectrum");
    // Slot mismatch: an atom effect can't fill the hydro slot.
    expect(findEffectForSlot(catalog, "hydro", "atom_boom")).toBeUndefined();
    // A bare effectType is not a nuke-explosion slot.
    expect(
      findEffectForSlot(catalog, "nukeExplosion", "atom_boom"),
    ).toBeUndefined();
    expect(findEffectForSlot(catalog, "atom", "missing")).toBeUndefined();
    expect(findEffectForSlot(catalog, "bogus", "atom_boom")).toBeUndefined();
    // No catalog (failed load) resolves nothing.
    expect(findEffectForSlot(null, "atom", "atom_boom")).toBeUndefined();
  });
});

describe("crowns in the cosmetics catalog", () => {
  const goldCrown = {
    name: "gold_crown",
    url: "http://localhost:8787/public/cosmetics/crown/gold",
    affiliateCode: null,
    product: null,
    priceHard: 5,
    artist: "sadfas",
    rarity: "common",
  };

  it("parses a crowns catalog entry", () => {
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      crowns: { gold_crown: goldCrown },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.crowns?.gold_crown?.name).toBe("gold_crown");
      expect(result.data.crowns?.gold_crown?.url).toBe(
        "http://localhost:8787/public/cosmetics/crown/gold",
      );
    }
  });

  it("parses a catalog without crowns (older cosmetics.json)", () => {
    const result = CosmeticsSchema.safeParse({ patterns: {}, flags: {} });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.crowns).toBeUndefined();
    }
  });

  it("rejects a crown without a url", () => {
    const noUrl = { ...goldCrown, url: undefined };
    expect(
      CosmeticsSchema.safeParse({
        patterns: {},
        flags: {},
        crowns: { gold_crown: noUrl },
      }).success,
    ).toBe(false);
  });
});

describe("SubscriptionSchema unlimitedRanked", () => {
  const base = {
    name: "gold",
    product: null,
    rarity: "epic",
    description: "Gold tier",
    priceMonthly: 5,
    dailySoftCurrency: 100,
    dailyHardCurrency: 10,
    hardCurrencySignupBonus: 100,
    canCreatePublicLobbies: false,
  };

  it("accepts a tier without unlimitedRanked", () => {
    expect(SubscriptionSchema.safeParse(base).success).toBe(true);
  });

  it("accepts a tier with unlimitedRanked", () => {
    const result = SubscriptionSchema.safeParse({
      ...base,
      unlimitedRanked: true,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.unlimitedRanked).toBe(true);
    }
  });

  it("rejects a non-boolean unlimitedRanked", () => {
    expect(
      SubscriptionSchema.safeParse({ ...base, unlimitedRanked: "yes" }).success,
    ).toBe(false);
  });
});

describe("SubscriptionSchema canCreatePublicLobbies", () => {
  const base = {
    name: "gold",
    product: null,
    rarity: "epic",
    description: "Gold tier",
    priceMonthly: 5,
    dailySoftCurrency: 100,
    dailyHardCurrency: 10,
    hardCurrencySignupBonus: 100,
    unlimitedRanked: false,
  };

  it("rejects a tier without canCreatePublicLobbies", () => {
    expect(SubscriptionSchema.safeParse(base).success).toBe(false);
  });

  it("accepts a tier with canCreatePublicLobbies", () => {
    const result = SubscriptionSchema.safeParse({
      ...base,
      canCreatePublicLobbies: true,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.canCreatePublicLobbies).toBe(true);
    }
  });

  it("rejects a non-boolean canCreatePublicLobbies", () => {
    expect(
      SubscriptionSchema.safeParse({ ...base, canCreatePublicLobbies: "yes" })
        .success,
    ).toBe(false);
  });
});

describe("SubscriptionSchema hardCurrencySignupBonus", () => {
  const base = {
    name: "gold",
    product: null,
    rarity: "epic",
    description: "Gold tier",
    priceMonthly: 5,
    dailySoftCurrency: 100,
    dailyHardCurrency: 10,
    unlimitedRanked: false,
    canCreatePublicLobbies: false,
  };

  it("rejects a tier without hardCurrencySignupBonus", () => {
    expect(SubscriptionSchema.safeParse(base).success).toBe(false);
  });

  it("accepts a tier with hardCurrencySignupBonus", () => {
    const result = SubscriptionSchema.safeParse({
      ...base,
      hardCurrencySignupBonus: 250,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.hardCurrencySignupBonus).toBe(250);
    }
  });

  it("rejects a non-number hardCurrencySignupBonus", () => {
    expect(
      SubscriptionSchema.safeParse({ ...base, hardCurrencySignupBonus: "250" })
        .success,
    ).toBe(false);
  });
});

describe("verified badge on cosmetics schemas", () => {
  it("accepts a verified claim on refs and resolved cosmetics", () => {
    const refs = PlayerCosmeticRefsSchema.safeParse({ verified: true });
    expect(refs.success).toBe(true);
    if (refs.success) {
      expect(refs.data.verified).toBe(true);
    }
    const resolved = PlayerCosmeticsSchema.safeParse({ verified: true });
    expect(resolved.success).toBe(true);
    if (resolved.success) {
      expect(resolved.data.verified).toBe(true);
    }
  });

  it("stays optional (old clients omit it)", () => {
    const refs = PlayerCosmeticRefsSchema.safeParse({});
    expect(refs.success).toBe(true);
    if (refs.success) {
      expect(refs.data.verified).toBeUndefined();
    }
  });

  it("rejects a non-boolean verified", () => {
    expect(
      PlayerCosmeticRefsSchema.safeParse({ verified: "yes" }).success,
    ).toBe(false);
    expect(PlayerCosmeticsSchema.safeParse({ verified: 1 }).success).toBe(
      false,
    );
  });
});

describe("CosmeticsSchema tribeNames pricing", () => {
  it("parses the tribeNames config block", () => {
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      tribeNames: {
        priceHard: 200,
        boostPriceHard: 100,
        boostDurationDays: 30,
      },
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.tribeNames?.boostPriceHard).toBe(100);
  });

  it("parses a cosmetics.json without tribeNames (older API)", () => {
    const result = CosmeticsSchema.safeParse({ patterns: {}, flags: {} });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.tribeNames).toBeUndefined();
  });

  it("rejects a tribeNames block missing the boost price", () => {
    expect(
      CosmeticsSchema.safeParse({
        patterns: {},
        flags: {},
        tribeNames: { priceHard: 200, boostDurationDays: 30 },
      }).success,
    ).toBe(false);
  });
});

describe("CosmeticsSchema lobbyQueue pricing", () => {
  it("parses the lobbyQueue config block", () => {
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      lobbyQueue: { priceHard: 5 },
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.lobbyQueue?.priceHard).toBe(5);
  });

  it("parses a cosmetics.json without lobbyQueue (older API)", () => {
    const result = CosmeticsSchema.safeParse({ patterns: {}, flags: {} });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.lobbyQueue).toBeUndefined();
  });

  it("rejects a lobbyQueue block missing the price", () => {
    expect(
      CosmeticsSchema.safeParse({ patterns: {}, flags: {}, lobbyQueue: {} })
        .success,
    ).toBe(false);
  });
});

describe("CosmeticsSchema mapBoost pricing", () => {
  it("parses the mapBoost config block", () => {
    const result = CosmeticsSchema.safeParse({
      patterns: {},
      flags: {},
      mapBoost: { priceHard: 3 },
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.mapBoost?.priceHard).toBe(3);
  });

  it("parses a cosmetics.json without mapBoost (older API)", () => {
    const result = CosmeticsSchema.safeParse({ patterns: {}, flags: {} });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.mapBoost).toBeUndefined();
  });
});

describe("Cosmetic pack schemas", () => {
  const base = { patterns: {}, flags: {} };
  const starter = {
    name: "starter",
    displayName: "Starter Pack",
    description: "",
    priceHard: 250,
    rarity: "common",
    items: [
      { type: "pattern", name: "camo" },
      { type: "flag", name: "pirate" },
      { type: "effect", name: "ship_trail_gradient" },
    ],
  };

  it("parses packs keyed by slug with their items in order", () => {
    const parsed = CosmeticsSchema.parse({ ...base, packs: { starter } });
    expect(parsed.packs).toEqual({ starter });
  });

  it("lets a pattern item name its colour palette", () => {
    const item = { type: "pattern", name: "camo", colorPalette: "red" };
    expect(CosmeticPackItemSchema.parse(item)).toEqual(item);
    // Legacy: a pattern item without a palette is the uncoloured variant.
    expect(
      CosmeticPackItemSchema.parse({ type: "pattern", name: "camo" }),
    ).toEqual({ type: "pattern", name: "camo" });
  });

  it("is optional — an older catalog without packs still parses", () => {
    expect(CosmeticsSchema.parse(base).packs).toBeUndefined();
  });

  it("drops a pack with an item type this client doesn't know, keeping the rest", () => {
    const parsed = CosmeticsSchema.parse({
      ...base,
      packs: {
        starter,
        future: {
          ...starter,
          name: "future",
          items: [{ type: "banner", name: "wave" }],
        },
      },
    });
    expect(Object.keys(parsed.packs ?? {})).toEqual(["starter"]);
  });

  it("requires the pack's own hard price and display name", () => {
    expect(
      CosmeticPackSchema.safeParse({ ...starter, priceHard: undefined })
        .success,
    ).toBe(false);
    expect(
      CosmeticPackSchema.safeParse({ ...starter, displayName: undefined })
        .success,
    ).toBe(false);
  });
});

describe("Starter pack schemas", () => {
  const base = { patterns: {}, flags: {} };
  const starterPack = {
    name: "starter_pack",
    displayName: "Starter Pack",
    rarity: "common",
    currency: "hard",
    amount: 500,
    bonusAmount: 0,
    product: null,
    items: [
      { type: "flag", name: "pirate" },
      { type: "pattern", name: "camo", colorPalette: "red" },
    ],
  };

  it("a catalogue without starterPacks parses", () => {
    const parsed = CosmeticsSchema.parse(base);
    expect(parsed.starterPacks).toBeUndefined();
  });

  it("parses a starter pack with its items and percentOff", () => {
    const parsed = CosmeticsSchema.parse({
      ...base,
      starterPacks: { starter_pack: { ...starterPack, percentOff: 40 } },
    });
    expect(parsed.starterPacks?.starter_pack.items).toHaveLength(2);
    expect(parsed.starterPacks?.starter_pack.percentOff).toBe(40);
  });

  it.each([
    [10, 10],
    [100, undefined],
    [10.5, undefined],
  ])("reads a percentOff of %s as %s", (sent, read) => {
    const parsed = CosmeticsSchema.parse({
      ...base,
      starterPacks: { starter_pack: { ...starterPack, percentOff: sent } },
    });
    expect(parsed.starterPacks?.starter_pack).toBeDefined();
    expect(parsed.starterPacks?.starter_pack.percentOff).toBe(read);
  });

  it("reads a percentOff below 10 as absent without dropping the pack", () => {
    const parsed = CosmeticsSchema.parse({
      ...base,
      starterPacks: { starter_pack: { ...starterPack, percentOff: 5 } },
    });
    expect(parsed.starterPacks?.starter_pack.percentOff).toBeUndefined();
  });

  it("one unreadable starter pack is dropped and the catalogue still parses", () => {
    const parsed = CosmeticsSchema.parse({
      ...base,
      starterPacks: {
        starter_pack: starterPack,
        empty: { ...starterPack, name: "empty", items: [] },
      },
    });
    expect(Object.keys(parsed.starterPacks ?? {})).toEqual(["starter_pack"]);
  });
});

describe("NukeExplosionAttributesSchema new styles", () => {
  const required = {
    nukeType: "atom",
    colors: ["#ffffff"],
    size: 60,
    speed: 70,
    transitionSpeed: 0,
  };

  it.each(NEW_EXPLOSION_STYLES)("accepts %s with only required fields", (t) => {
    const attrs = { ...required, type: t };
    expect(NukeExplosionAttributesSchema.parse(attrs)).toEqual(attrs);
  });

  it("keeps a new style whose settings are strings or out of range", () => {
    for (const patch of [
      { lobes: "many" },
      { burnout: 99 },
      { pixelSize: "big" },
      { size: "huge" },
      { speed: -5 },
      { transitionSpeed: null },
    ]) {
      const parsed = NukeExplosionAttributesSchema.safeParse({
        ...required,
        type: "boil",
        ...patch,
      });
      expect(parsed.success, JSON.stringify(patch)).toBe(true);
    }
  });

  it.each(["pixelsSplit", "pixelsSurge"])(
    "keeps a %s whose settings are strings, out of range or missing",
    (type) => {
      const attrs = { ...required, type, thickness: 4, density: 100 };
      for (const patch of [
        { thickness: -1 },
        { thickness: "big" },
        { density: 0 },
        { density: undefined },
        { dither: "lots" },
        { size: -10 },
      ]) {
        const parsed = NukeExplosionAttributesSchema.safeParse({
          ...attrs,
          ...patch,
        });
        expect(parsed.success, JSON.stringify(patch)).toBe(true);
      }
    },
  );

  it("still requires the required fields to be there", () => {
    for (const key of Object.keys(required)) {
      const attrs: Record<string, unknown> = { ...required, type: "boil" };
      delete attrs[key];
      expect(NukeExplosionAttributesSchema.safeParse(attrs).success, key).toBe(
        false,
      );
    }
  });

  it("still drops an unknown type", () => {
    expect(
      NukeExplosionAttributesSchema.safeParse({ ...required, type: "pixels" })
        .success,
    ).toBe(false);
  });
});
