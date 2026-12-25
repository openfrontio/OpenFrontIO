import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The homepage's Streaming Now slot under the home_store ui test: the
// treatment swaps the streams for the store row, every arm posts its exposure
// once the slot can be on screen, and no arm is Streaming Now with no exposure.

const experimentMocks = vi.hoisted(() => ({
  uiAssignment: vi.fn((key: string): unknown => null),
  recordExposure: vi.fn(async (key: string, surface: string) => false),
}));

vi.mock("../../src/client/Experiments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Experiments")>()),
  uiAssignment: experimentMocks.uiAssignment,
  recordExposure: experimentMocks.recordExposure,
}));

const viewport = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const query = {
    matches: false,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  };
  return {
    query,
    set(compact: boolean) {
      query.matches = compact;
      for (const fn of listeners) fn();
    },
  };
});

vi.mock("../../src/client/CompactViewport", () => ({
  compactViewportQuery: () => viewport.query,
  isCompactViewport: () => viewport.query.matches,
}));

// Streaming Now and the row stand alone; only which one is shown matters here.
vi.mock("../../src/client/components/StreamingNow", () => ({}));
vi.mock("../../src/client/components/LobbyStoreRow", () => ({}));

import type { HomeStoreSlot } from "../../src/client/components/HomeStoreSlot";
import "../../src/client/components/HomeStoreSlot";
import { EXPERIMENTS_CHANGED } from "../../src/client/Experiments";
import { gamePortal } from "../../src/client/GamePortal";

const arm = (variant: string) => ({
  key: "home_store",
  surface: "ui",
  variant,
  counted: true,
  params: {},
});

async function mount(): Promise<HomeStoreSlot> {
  const slot = document.createElement("home-store-slot") as HomeStoreSlot;
  document.body.appendChild(slot);
  await slot.updateComplete;
  return slot;
}

const shows = (slot: HomeStoreSlot) => ({
  store: slot.querySelector("lobby-store-row"),
  streams: slot.querySelector("streaming-now"),
});

async function groupsLand(slot: HomeStoreSlot, variant: string | null) {
  experimentMocks.uiAssignment.mockReturnValue(
    variant === null ? null : arm(variant),
  );
  document.dispatchEvent(new CustomEvent(EXPERIMENTS_CHANGED));
  await slot.updateComplete;
}

describe("<home-store-slot> home_store test", () => {
  beforeEach(() => {
    viewport.query.matches = false;
    experimentMocks.uiAssignment.mockReset().mockReturnValue(null);
    experimentMocks.recordExposure.mockReset().mockResolvedValue(true);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("shows the store row in the treatment, placed as home_store, and posts the exposure", async () => {
    experimentMocks.uiAssignment.mockReturnValue(arm("treatment"));
    const slot = await mount();
    expect(experimentMocks.uiAssignment).toHaveBeenCalledWith("home_store");
    const { store, streams } = shows(slot);
    expect(streams).toBeNull();
    expect((store as unknown as { placement: unknown }).placement).toEqual({
      kind: "home_store",
    });
    expect(store!.getAttribute("layout")).toBe("home");
    expect(experimentMocks.recordExposure).toHaveBeenCalledExactlyOnceWith(
      "home_store",
      "ui",
    );
  });

  it("shows Streaming Now in control, and still posts the exposure", async () => {
    experimentMocks.uiAssignment.mockReturnValue(arm("control"));
    const slot = await mount();
    expect(shows(slot).store).toBeNull();
    expect(shows(slot).streams).not.toBeNull();
    expect(experimentMocks.recordExposure).toHaveBeenCalledExactlyOnceWith(
      "home_store",
      "ui",
    );
  });

  it("shows Streaming Now and posts nothing without an arm, deciding once groups land", async () => {
    const slot = await mount();
    expect(shows(slot).streams).not.toBeNull();
    expect(experimentMocks.recordExposure).not.toHaveBeenCalled();
    await groupsLand(slot, "treatment");
    expect(shows(slot).store).not.toBeNull();
    expect(experimentMocks.recordExposure).toHaveBeenCalledOnce();
  });

  it("decides once per page load", async () => {
    experimentMocks.uiAssignment.mockReturnValue(arm("treatment"));
    const slot = await mount();
    await groupsLand(slot, "control");
    expect(shows(slot).store).not.toBeNull();
    expect(experimentMocks.recordExposure).toHaveBeenCalledOnce();
  });

  it("waits for a viewport where the slot shows", async () => {
    viewport.query.matches = true;
    experimentMocks.uiAssignment.mockReturnValue(arm("treatment"));
    const slot = await mount();
    expect(shows(slot).store).toBeNull();
    expect(experimentMocks.recordExposure).not.toHaveBeenCalled();
    viewport.set(false);
    await slot.updateComplete;
    expect(shows(slot).store).not.toBeNull();
    expect(experimentMocks.recordExposure).toHaveBeenCalledOnce();
    // Compact again (e.g. fullscreen off): the row goes, like Streaming Now.
    viewport.set(true);
    await slot.updateComplete;
    expect(shows(slot).store).toBeNull();
  });

  it("shows Streaming Now and posts nothing on a game portal, even with an arm", async () => {
    experimentMocks.uiAssignment.mockReturnValue(arm("treatment"));
    vi.spyOn(gamePortal, "isOnGamePortal").mockReturnValue(true);
    const slot = await mount();
    expect(shows(slot).store).toBeNull();
    expect(shows(slot).streams).not.toBeNull();
    expect(experimentMocks.recordExposure).not.toHaveBeenCalled();
  });
});
