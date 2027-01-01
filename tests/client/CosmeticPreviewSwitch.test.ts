// The preview's own Single / Salvo switch: there for the Store and any host that
// never calls setBlasts, gone for explosions once one does.

import { PREVIEW_BLASTS } from "../../src/client/cosmetic-preview/checks";
import { previewModule } from "../../src/client/cosmetic-preview/preview";

const { drawn } = vi.hoisted(() => ({
  /** What the renderer was last given, and asked for. */
  drawn: { salvo: undefined as boolean | undefined, blasts: [] as string[] },
}));

vi.mock("../../src/client/render/preview/loadPreviewMap", () => ({
  loadPreviewMap: async () => ({}),
}));
vi.mock("../../src/client/render/preview/CosmeticPreviewRenderer", () => ({
  CosmeticPreviewRenderer: class {
    setSpeed() {}
    setZoomLevel() {}
    render() {}
    dispose() {}
    setBlasts(blasts: string) {
      drawn.blasts.push(blasts);
    }
    setSalvoMode(on: boolean) {
      drawn.salvo = on;
    }
    updateCosmetic(config: { salvoMode?: boolean }) {
      drawn.salvo = config.salvoMode;
      return "reframe";
    }
  },
}));

const explosion = (nukeType: string) =>
  ({
    type: "effect",
    effect: {
      effectType: "nukeExplosion",
      name: "test_blast",
      product: null,
      rarity: "common",
      attributes: {
        type: "shockwaveRing",
        nukeType,
        colors: ["#ffffff"],
        size: 64,
        speed: 120,
        thickness: 2,
        transitionSpeed: 0,
      },
    },
  }) as const;

describe("the preview's own salvo switch", () => {
  let host: HTMLElement;
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", () => 1);
    drawn.salvo = undefined;
    drawn.blasts = [];
    host = document.createElement("div");
    document.body.append(host);
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  const settle = async () => {
    await (
      host.firstElementChild as unknown as { updateComplete: Promise<unknown> }
    ).updateComplete;
    await vi.waitFor(() => expect(drawn.salvo).toBeDefined());
  };
  const switchButton = () => host.querySelector("button");

  test("stays for a host that never chooses, and works", async () => {
    previewModule.mountCosmeticPreview(host, explosion("atom"));
    await settle();
    expect(drawn.blasts).toEqual([]);
    switchButton()!.click();
    await settle();
    expect(drawn.salvo).toBe(true);
  });

  test("goes once the host chooses, whatever it chooses and shows next", async () => {
    const { handle } = previewModule.mountCosmeticPreview(
      host,
      explosion("atom"),
    );
    await settle();
    expect(switchButton()).not.toBeNull();
    switchButton()!.click();
    await settle();

    handle.setBlasts("single");
    await settle();
    expect(switchButton()).toBeNull();
    expect(drawn.blasts).toEqual(["single"]);

    handle.show(explosion("hydro"));
    await settle();
    handle.show(explosion("atom"));
    await settle();
    expect(switchButton()).toBeNull();
    // What the switch was at no longer counts.
    expect(drawn.salvo).toBe(false);
  });

  test("a choice made before the renderer is there reaches it", async () => {
    const { handle } = previewModule.mountCosmeticPreview(
      host,
      explosion("atom"),
    );
    handle.setBlasts("salvo");
    await settle();
    expect(drawn.blasts).toEqual(["salvo"]);
    expect(switchButton()).toBeNull();
  });
});

test("every bomb can show one blast or a crowd, and all but a MIRV a salvo", () => {
  expect(PREVIEW_BLASTS).toEqual({
    atom: ["single", "salvo", "crowd"],
    hydro: ["single", "salvo", "crowd"],
    mirvWarhead: ["single", "crowd"],
  });
});
