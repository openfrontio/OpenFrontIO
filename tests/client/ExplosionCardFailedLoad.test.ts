/**
 * An explosion's card when the sheet of pictures won't load. In a file of its own: the
 * sheet is loaded once for the whole page, so other tests could have it already.
 */

import type { NukeExplosionAttributes } from "@openfront/shared/CosmeticSchemas";
import { expect, it, vi } from "vitest";
import "../../src/client/components/ExplosionCard";
import type { ExplosionCard } from "../../src/client/components/ExplosionCard";

vi.mock("@openfront/shared/EffectSettings", async (original) => ({
  ...(await original<object>()),
  REDRAWN_EXPLOSIONS_LIVE: true,
}));

it("keeps the old swatch, and the next card tries again", async () => {
  Element.prototype.animate ??= (() => ({
    cancel: () => {},
  })) as unknown as typeof Element.prototype.animate;
  const decode = vi.fn(() => Promise.reject(new Error("no picture")));
  vi.stubGlobal(
    "Image",
    class {
      decode = decode;
    },
  );
  // It can't draw a stand-in for a picture.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

  const card = async (type: string) => {
    const element = document.createElement("explosion-card") as ExplosionCard;
    element.explosion = {
      type,
      nukeType: "atom",
      colors: ["#ff0000"],
      size: 60,
      speed: 58,
      transitionSpeed: 0,
    } as unknown as NukeExplosionAttributes;
    document.body.appendChild(element);
    for (let i = 0; i < 5; i++) {
      await new Promise((done) => setTimeout(done));
      await element.updateComplete;
    }
    return element;
  };

  const boil = await card("boil");
  expect(boil.querySelector("shockwave-swatch")).toBeTruthy();
  expect(boil.querySelector("canvas")).toBeNull();
  const stars = await card("sparklesStars");
  expect(stars.querySelector("sparkles-swatch")).toBeTruthy();
  expect(decode).toHaveBeenCalledTimes(2);

  decode.mockResolvedValue(undefined as never);
  const next = await card("boil");
  expect(next.querySelector("canvas")).toBeTruthy();
  expect(next.querySelector("shockwave-swatch")).toBeNull();
});
