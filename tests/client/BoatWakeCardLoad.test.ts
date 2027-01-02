/**
 * The boat wakes' cards while the file that draws them can't be loaded. In a file of its
 * own: it is loaded once for the whole page, so other tests could have it already.
 */

import { expect, it, vi } from "vitest";
import "../../src/client/components/EffectPreview";
import type {
  EffectScene,
  SceneEffect,
} from "../../src/client/components/EffectPreview";

const file = vi.hoisted(() => ({
  loads: 0,
  /** It is there once this is done. */
  download: (): Promise<void> => Promise.reject(new Error("no connection")),
  /** The items that a card was drawn of. */
  drawn: [] as string[],
}));
vi.mock("../../src/client/render/preview/BoatWakeStill", async () => {
  file.loads++;
  await file.download();
  return {
    boatWakeStill: ({ type }: { type: string }) => {
      file.drawn.push(type);
      return { tiles: 24, boat: { x: 19, y: 12 }, layers: [], sides: [] };
    },
  };
});
vi.mock("@openfront/shared/EffectSettings", async (original) => ({
  ...(await original<object>()),
  BOAT_WAKES_LIVE: true,
}));

it("is tried again, and then draws the cards that are still there", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const wait = (seconds: number) =>
    vi.advanceTimersByTimeAsync(seconds * 1000 + 50);
  const show = async (type: string) => {
    const card = document.createElement("effect-scene") as EffectScene;
    card.effect = {
      effectType: "transportShipTrail",
      attributes: { type, colors: ["#ff0000", "#0000ff"] },
    } as unknown as SceneEffect;
    document.body.append(card);
    await card.updateComplete;
    return card;
  };
  const hasPicture = (card: EffectScene) =>
    card.querySelector("[data-wake-still]") !== null;

  // They are a line for now, and share each try.
  const flame = await show("wakeFlame");
  const plait = await show("wakePlait");
  await wait(0);
  for (const card of [flame, plait]) {
    expect(hasPicture(card)).toBe(false);
    expect(card.querySelector("[data-trail]")).toBeTruthy();
  }
  expect(file.loads).toBe(1);
  await wait(2);
  expect(file.loads).toBe(2);

  // One that goes meanwhile isn't drawn any more.
  let arrive = () => {};
  file.download = () => new Promise((done) => (arrive = done));
  await wait(5);
  expect(file.loads).toBe(3);
  plait.remove();
  arrive();
  await wait(0);
  expect(hasPicture(flame)).toBe(true);
  expect(file.drawn).toEqual(["wakeFlame"]);

  // Unless it is put back, as when the cards are sorted.
  document.body.append(plait);
  await plait.updateComplete;
  expect(hasPicture(plait)).toBe(true);

  const eddies = await show("wakeEddies");
  expect(hasPicture(eddies)).toBe(true);

  // A picture is made once for an item, however often and wherever it is drawn.
  eddies.requestUpdate();
  await eddies.updateComplete;
  const again = document.createElement("effect-scene") as EffectScene;
  again.effect = { ...eddies.effect } as SceneEffect;
  document.body.append(again);
  await again.updateComplete;
  expect(hasPicture(again)).toBe(true);
  expect(file.drawn).toEqual(["wakeFlame", "wakePlait", "wakeEddies"]);
  expect(file.loads).toBe(3);
  expect(warn).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});
