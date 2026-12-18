import { Cell } from "@openfront/engine-api/game/GameTypes";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  alignClusterOrder,
  AttackingTroopsController,
  INCOMING_LABEL_SCALE,
  Slot,
} from "../../../../src/client/controllers/AttackingTroopsController";
import {
  GRAPHICS_KEY,
  USER_SETTINGS_CHANGED_EVENT,
} from "../../../../src/client/UserSettings";

// Slots only need the `dst` fields populated for `alignClusterOrder` — it
// compares the new positions against the previous targets to decide whether
// the worker reordered same-size clusters.
const slot = (x: number, y: number): Slot => ({
  curX: x,
  curY: y,
  srcX: x,
  srcY: y,
  dstX: x,
  dstY: y,
  startMs: 0,
});

describe("alignClusterOrder", () => {
  const c = (x: number, y: number) => new Cell(x, y);

  test("preserves order when direct mapping is closer", () => {
    const next = [c(10, 10), c(100, 100)];
    const prev = [slot(12, 11), slot(98, 102)];
    alignClusterOrder(next, prev);
    expect(next[0].x).toBe(10);
    expect(next[1].x).toBe(100);
  });

  test("swaps when the worker reordered same-size clusters", () => {
    // prev[0] is near (10,10), prev[1] is near (100,100); the worker returned
    // them in the opposite order. Expect swap so each label sticks to its front.
    const next = [c(101, 99), c(11, 12)];
    const prev = [slot(10, 10), slot(100, 100)];
    alignClusterOrder(next, prev);
    expect(next[0].x).toBe(11);
    expect(next[1].x).toBe(101);
  });

  test("does not swap on a tie (strict less-than)", () => {
    const next = [c(0, 0), c(10, 0)];
    const prev = [slot(5, 0), slot(5, 0)];
    alignClusterOrder(next, prev);
    expect(next[0].x).toBe(0);
    expect(next[1].x).toBe(10);
  });

  test("no-op when fewer than two new positions", () => {
    const single = [c(99, 99)];
    alignClusterOrder(single, [slot(0, 0), slot(1000, 1000)]);
    expect(single[0].x).toBe(99);

    const empty: Cell[] = [];
    alignClusterOrder(empty, [slot(0, 0), slot(1000, 1000)]);
    expect(empty.length).toBe(0);
  });

  test("no-op when fewer than two previous slots (initial render)", () => {
    const next = [c(100, 100), c(0, 0)];
    alignClusterOrder(next, [slot(0, 0)]);
    expect(next[0].x).toBe(100);
    expect(next[1].x).toBe(0);

    alignClusterOrder(next, []);
    expect(next[0].x).toBe(100);
    expect(next[1].x).toBe(0);
  });

  test("no-op when more than two new positions (assumed cap)", () => {
    const next = [c(100, 0), c(0, 0), c(50, 0)];
    alignClusterOrder(next, [slot(0, 0), slot(100, 0)]);
    expect(next.map((p) => p.x)).toEqual([100, 0, 50]);
  });
});

describe("pushLabels buffer reuse", () => {
  test("reuses the same labelBuf array and objects across frames", () => {
    let captured: unknown[] = [];
    const view = { setAttackTroopLabels: (l: unknown[]) => (captured = l) };
    const ctrl = new (AttackingTroopsController as any)({}, {}, {}, view);
    ctrl.attacks.set("a", {
      text: "1",
      isIncoming: true,
      slots: [
        { curX: 0, curY: 0, srcX: 0, srcY: 0, dstX: 1, dstY: 1, startMs: 0 },
      ],
    });
    ctrl.pushLabels();
    const firstBuf = captured;
    const firstItem = captured[0];
    ctrl.pushLabels();
    expect(captured).toBe(firstBuf);
    expect(captured[0]).toBe(firstItem);

    ctrl.attacks.clear();
    ctrl.pushLabels();
    expect(captured.length).toBe(0);

    ctrl.attacks.set("a", {
      text: "2",
      isIncoming: false,
      slots: [
        { curX: 1, curY: 1, srcX: 0, srcY: 0, dstX: 2, dstY: 2, startMs: 0 },
      ],
    });
    ctrl.pushLabels();
    expect(captured.length).toBe(1);
    expect(captured[0]).toBe(firstItem);
  });
});

describe("incoming labels", () => {
  type Label = {
    colorR: number;
    colorG: number;
    colorB: number;
    scale: number;
  };
  let palette: "default" | "colorblind" = "default";
  let disposers: (() => void)[] = [];

  afterEach(() => {
    for (const dispose of disposers) dispose();
    disposers = [];
    palette = "default";
    vi.unstubAllGlobals();
  });

  function controller() {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    let labels: Label[] = [];
    const view = { setAttackTroopLabels: (l: Label[]) => (labels = l) };
    const settings = {
      graphicsOverrides: vi.fn(() => ({ palette })),
    };
    const ctrl = new (AttackingTroopsController as any)(
      {},
      { on: () => {} },
      settings,
      view,
    );
    disposers.push(ctrl.init());
    const slots = () => [
      { curX: 0, curY: 0, srcX: 0, srcY: 0, dstX: 0, dstY: 0, startMs: 0 },
    ];
    ctrl.attacks.set("in", { text: "1", isIncoming: true, slots: slots() });
    ctrl.attacks.set("out", { text: "2", isIncoming: false, slots: slots() });
    return {
      settings,
      frame: () => {
        ctrl.pushLabels();
        return { incoming: labels[0], outgoing: labels[1] };
      },
    };
  }

  const hex = (l: Label) =>
    [l.colorR, l.colorG, l.colorB]
      .map((c) =>
        Math.round(c * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("");

  test("are drawn 1.3 times the size of mine", () => {
    const { incoming, outgoing } = controller().frame();
    expect(INCOMING_LABEL_SCALE).toBe(1.3);
    expect(incoming.scale).toBe(outgoing.scale * 1.3);
  });

  test("are red-400 by default and orange with the colourblind palette", () => {
    expect(hex(controller().frame().incoming)).toBe("f87171");

    palette = "colorblind";
    const { incoming, outgoing } = controller().frame();
    expect(hex(incoming)).toBe("d55e00");
    // Mine stay aquarius.
    expect(hex(outgoing)).toBe("3fa9f5");
  });

  test("read the settings once, not every frame, and again when they change", () => {
    const { settings, frame } = controller();
    for (let i = 0; i < 5; i++) frame();
    expect(settings.graphicsOverrides).toHaveBeenCalledTimes(1);

    palette = "colorblind";
    globalThis.dispatchEvent(
      new CustomEvent(`${USER_SETTINGS_CHANGED_EVENT}:${GRAPHICS_KEY}`),
    );
    expect(settings.graphicsOverrides).toHaveBeenCalledTimes(2);
    expect(hex(frame().incoming)).toBe("d55e00");
    expect(settings.graphicsOverrides).toHaveBeenCalledTimes(2);
  });

  test("stop listening for setting changes once disposed", () => {
    const { settings } = controller();
    for (const dispose of disposers) dispose();
    disposers = [];
    globalThis.dispatchEvent(
      new CustomEvent(`${USER_SETTINGS_CHANGED_EVENT}:${GRAPHICS_KEY}`),
    );
    expect(settings.graphicsOverrides).toHaveBeenCalledTimes(1);
  });
});
