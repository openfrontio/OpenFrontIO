import type { Effect } from "@openfront/shared/CosmeticSchemas";
import { WAKE_STYLES } from "@openfront/shared/EffectSettings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../src/client/components/EffectPreview";
import type {
  EffectScene,
  SceneEffect,
} from "../../src/client/components/EffectPreview";

// Loading what draws the cards can take seconds on a busy computer.
vi.setConfig({ testTimeout: 60_000 });
const LOADING = 30_000;

/** Whether players see the boat wakes. */
const flags = vi.hoisted(() => ({
  wakesLive: true,
  /** How often what draws the wakes was loaded. */
  wakeLoads: 0,
}));
vi.mock(
  "../../src/client/render/preview/BoatWakeStill",
  async (importOriginal) => {
    flags.wakeLoads++;
    return importOriginal<object>();
  },
);
vi.mock("@openfront/shared/EffectSettings", async (original) => ({
  ...(await original<object>()),
  get BOAT_WAKES_LIVE() {
    return flags.wakesLive;
  },
}));
/** The observers of what is on screen: what each one watches, and how to tell it. */
const observers: { seen: Set<Element>; tell(isOnScreen: boolean): void }[] = [];
class FakeObserver {
  private readonly seen = new Set<Element>();
  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
    const tell = (isIntersecting: boolean) => callback([{ isIntersecting }]);
    observers.push({ seen: this.seen, tell });
  }
  observe(element: Element) {
    this.seen.add(element);
  }
  disconnect() {
    this.seen.clear();
  }
}
afterEach(() => {
  observers.length = 0;
  vi.unstubAllGlobals();
});
beforeEach(() => {
  flags.wakesLive = true;
});

const base = { name: "fx", product: null, rarity: "rare" } as const;

const gradient = {
  type: "gradient" as const,
  colors: ["#ff0000", "#00ff00", "#0000ff"],
  colorSize: 2,
  movementSpeed: 3,
};

const transition = {
  type: "transition" as const,
  colors: ["#ff0000", "#ffffff"],
  frequency: 2,
};

function effect<T extends SceneEffect["effectType"]>(
  effectType: T,
  attributes: Extract<Effect, { effectType: T }>["attributes"],
): SceneEffect {
  return { ...base, effectType, attributes } as SceneEffect;
}

describe("EffectScene", () => {
  let scene: EffectScene | undefined;

  afterEach(() => {
    scene?.remove();
    scene = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function render(fx: SceneEffect): Promise<EffectScene> {
    scene = document.createElement("effect-scene") as EffectScene;
    scene.effect = fx;
    document.body.appendChild(scene);
    await scene.updateComplete;
    return scene;
  }

  it("draws a boat wake as a flat line in its first colour while off", async () => {
    flags.wakesLive = false;
    const colors = ["#ff0000", "#00ff00", "#0000ff"];
    for (const type of WAKE_STYLES) {
      const el = await render(effect("transportShipTrail", { type, colors }));
      const trail = el.querySelector("[data-trail]")!;
      expect(trail.getAttribute("fill"), type).toBe("#ff0000");
      expect(trail.querySelector("animate"), type).toBeNull();
      el.remove();
    }
    // And what would draw it isn't even loaded.
    expect(flags.wakeLoads).toBe(0);
  });

  it("draws a boat wake as it is in a match, in a still", async () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const colors = ["#401b30", "#a73527", "#f97c34", "#ffe18a"];
    const pictures = new Set<string>();
    for (const type of WAKE_STYLES) {
      const el = await render(effect("transportShipTrail", { type, colors }));
      await vi.waitFor(
        () => expect(el.querySelector("[data-wake-still]"), type).toBeTruthy(),
        LOADING,
      );
      expect(el.querySelector("[data-trail]"), type).toBeNull();
      expect(el.querySelector("animate, animateTransform"), type).toBeNull();
      // The boat keeps the player's own colours, on top of its wake.
      const ship = el.querySelector("[data-wake-still] ~ g")!;
      expect(ship.querySelectorAll("path"), type).toHaveLength(2);
      pictures.add(el.querySelector("[data-wake-still]")!.innerHTML);
      el.remove();
    }
    expect(pictures.size).toBe(WAKE_STYLES.length);
    expect(flags.wakeLoads).toBe(1);
    // Only the one that changes has to know whether it is on screen.
    expect(observers).toHaveLength(1);
  });

  it("goes through the colours of a Transition wake, as in a match", async () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const query = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", () => query);
    const colors = ["#401b30", "#a73527", "#f97c34", "#ffe18a"];
    const el = await render(
      effect("transportShipTrail", {
        type: "wakeTransition",
        colors,
        frequency: 2,
      } as never),
    );
    await vi.waitFor(
      () => expect(el.querySelector("[data-wake-still]")).toBeTruthy(),
      LOADING,
    );
    await el.updateComplete;
    const changes = () => [...el.querySelectorAll("animate")];
    expect(changes()).toEqual([]);
    observers[0].tell(true);
    // False would mean that drawing it asked for another drawing.
    expect(await el.updateComplete).toBe(true);
    expect(changes().length).toBeGreaterThan(0);
    for (const change of changes()) {
      expect(change.getAttribute("attributeName")).toBe("fill");
      // There and back, and its colours are never mixed.
      expect(change.getAttribute("calcMode")).toBe("discrete");
      const values = change.getAttribute("values")!.split(";");
      expect(values).toHaveLength(6);
      expect(new Set(values)).toEqual(new Set(colors));
      expect(values[0]).toBe(change.parentElement!.getAttribute("fill"));
      expect(change.getAttribute("dur")).toBe("3s");
      expect(change.closest("[data-wake-still]")).toBeTruthy();
    }
    query.matches = true;
    query.dispatchEvent(new Event("change"));
    await el.updateComplete;
    expect(changes()).toEqual([]);
    el.remove();
  });

  it("draws a Transition wake once where nothing tells what is on screen", async () => {
    expect(typeof IntersectionObserver).toBe("undefined");
    const wake = effect("transportShipTrail", {
      type: "wakeTransition",
      colors: ["#401b30", "#a73527", "#f97c34"],
    } as never);
    const first = await render(wake);
    await vi.waitFor(
      () => expect(first.querySelector("[data-wake-still]")).toBeTruthy(),
      LOADING,
    );
    first.remove();
    // The code is there now.
    const el = document.createElement("effect-scene") as EffectScene;
    el.effect = wake;
    document.body.appendChild(el);
    expect(await el.updateComplete).toBe(true);
    expect(el.querySelectorAll("animate").length).toBeGreaterThan(0);
    el.remove();
  });

  it("draws the older boat trails, and a wake without a colour, as before", async () => {
    for (const attributes of [gradient, { type: "wakeFlame", colors: ["?"] }]) {
      const el = await render(
        effect("transportShipTrail", attributes as never),
      );
      await new Promise((done) => setTimeout(done));
      await el.updateComplete;
      expect(el.querySelector("[data-trail]")).toBeTruthy();
      expect(el.querySelector("[data-wake-still]")).toBeNull();
      el.remove();
    }
  });

  it("draws the transport ship trail as stamped tiles behind the ship", async () => {
    const el = await render(effect("transportShipTrail", gradient));
    expect(
      el.querySelector("[data-effect-scene='transportShipTrail']"),
    ).toBeTruthy();
    const trail = el.querySelector("[data-trail]")!;
    // World-space gradient: the trail is filled by a repeating gradient along
    // the map diagonal, one cycle = colorSize · count tiles of x + y.
    expect(trail.getAttribute("fill")).toMatch(/^url\(#/);
    const grad = el.querySelector("linearGradient")!;
    expect(grad.getAttribute("spreadMethod")).toBe("repeat");
    expect(grad.getAttribute("gradientUnits")).toBe("userSpaceOnUse");
    expect(grad.getAttribute("x2")).toBe("3");
    expect(grad.getAttribute("y2")).toBe("3");
    expect(
      [...grad.querySelectorAll("stop")].map((s) =>
        s.getAttribute("stop-color"),
      ),
    ).toEqual(["#ff0000", "#00ff00", "#0000ff", "#ff0000"]);
    // Scrolls one cycle every colorSize · count / movementSpeed seconds.
    const scroll = grad.querySelector("animateTransform")!;
    expect(scroll.getAttribute("dur")).toBe("2s");
    expect(scroll.getAttribute("to")).toBe("3 3");
    // The ship itself keeps the player's colors (three paths: trail + 2 bands).
    expect(el.querySelectorAll("path").length).toBe(3);
  });

  it("holds a gradient still when movementSpeed is 0 and reverses when negative", async () => {
    let el = await render(
      effect("transportShipTrail", { ...gradient, movementSpeed: 0 }),
    );
    expect(el.querySelector("animateTransform")).toBeNull();
    el.remove();
    el = await render(
      effect("transportShipTrail", { ...gradient, movementSpeed: -3 }),
    );
    expect(el.querySelector("animateTransform")?.getAttribute("to")).toBe(
      "-3 -3",
    );
  });

  it("cross-fades a transition through the palette at 1/frequency per step", async () => {
    const el = await render(effect("railroad", transition));
    const rails = el.querySelector("[data-rails]")!;
    expect(rails.getAttribute("fill")).toBe("#ff0000");
    const fade = rails.querySelector("animate")!;
    expect(fade.getAttribute("attributeName")).toBe("fill");
    expect(fade.getAttribute("values")).toBe("#ff0000;#ffffff;#ff0000");
    expect(fade.getAttribute("dur")).toBe("1s");
  });

  it("paints a single color flat and drops colors the renderer can't parse", async () => {
    const el = await render(
      effect("warship", { ...gradient, colors: ["nope", "#123456"] }),
    );
    expect(el.querySelector("linearGradient")).toBeNull();
    expect(el.querySelector("path[fill='#123456']")).toBeTruthy();
  });

  it("falls back to the player's colors when the palette is empty", async () => {
    const el = await render(effect("structures", { ...gradient, colors: [] }));
    expect(el.querySelector("linearGradient")).toBeNull();
    expect(el.querySelector("[data-fill]")?.getAttribute("fill")).toMatch(/^#/);
  });

  it("spans a structure's gradient across the city icon once", async () => {
    const el = await render(effect("structures", gradient));
    expect(el.querySelector("[data-glyph]")).toBeTruthy();
    expect(el.querySelector("[data-fill]")?.getAttribute("fill")).toMatch(
      /^url\(#/,
    );
    const grad = el.querySelector("linearGradient")!;
    // Icon space: one palette cycle is the icon diagonal, anchored to center.
    expect(grad.getAttribute("x1")).toBe("-0.5");
    expect(grad.getAttribute("x2")).toBe("0.5");
    expect(grad.querySelector("animateTransform")?.getAttribute("to")).toBe(
      "1 1",
    );
  });

  it("recolors the warship's light band only", async () => {
    const el = await render(effect("warship", gradient));
    const paths = [...el.querySelectorAll("path")];
    expect(
      paths.filter((p) => p.getAttribute("fill")?.startsWith("url(#")),
    ).toHaveLength(1);
    expect(el.querySelector("linearGradient")?.getAttribute("x2")).toBe("13");
  });

  it("recolors both train bands, the dark band darkened", async () => {
    const el = await render(effect("train", gradient));
    const grads = [...el.querySelectorAll("linearGradient")];
    expect(grads).toHaveLength(2);
    const darkStops = [...grads[1].querySelectorAll("stop")].map((s) =>
      s.getAttribute("stop-color"),
    );
    expect(darkStops[0]).toBe("#990000");
    // Engine (1 band) + 3 carriages (2 bands each) + rails.
    expect(el.querySelectorAll("path")).toHaveLength(8);
    expect(el.querySelector("[data-rails]")?.getAttribute("fill")).toBe(
      "#ffffff",
    );
  });

  it("winds nuke spiral strands into the missile over a flat spine", async () => {
    const el = await render(
      effect("nukeTrail", {
        type: "spiral",
        colors: ["#ff00ff", "#00ffff"],
        radius: 4,
        strands: 3,
        rotationSpeed: Math.PI,
      }),
    );
    expect(el.querySelector("[data-trail]")?.getAttribute("fill")).toBe(
      "#ff00ff",
    );
    const strands = [...el.querySelectorAll("[data-strand]")];
    expect(strands).toHaveLength(3);
    // Each strand dims once per revolution (2π / rotationSpeed s), phase-offset.
    const spins = strands.map((s) => s.querySelector("animate")!);
    expect(spins[0].getAttribute("dur")).toBe("2s");
    expect(spins[1].getAttribute("begin")).toBe(`${-2 / 3}s`);
    expect(strands[1].querySelector("path")?.getAttribute("stroke")).toBe(
      "#00ffff",
    );
    // The nuke flickers through the hot colors.
    const flicker = el.querySelector("animate[calcMode='discrete']")!;
    expect(flicker.getAttribute("values")).toContain("#ffffff");
  });

  it("draws a spiral ship trail as a flat line in the first color", async () => {
    const el = await render(
      effect("transportShipTrail", {
        type: "spiral",
        colors: ["#ff00ff", "#00ffff"],
        radius: 4,
        strands: 3,
        rotationSpeed: 1,
      }),
    );
    expect(el.querySelector("[data-strand]")).toBeNull();
    expect(el.querySelector("[data-trail]")?.getAttribute("fill")).toBe(
      "#ff00ff",
    );
  });

  it("gives each scene its own gradient ids", async () => {
    const a = await render(effect("railroad", gradient));
    const b = document.createElement("effect-scene") as EffectScene;
    b.effect = effect("railroad", gradient);
    document.body.appendChild(b);
    await b.updateComplete;
    try {
      expect(a.querySelector("linearGradient")?.id).not.toBe(
        b.querySelector("linearGradient")?.id,
      );
    } finally {
      b.remove();
    }
  });
});
