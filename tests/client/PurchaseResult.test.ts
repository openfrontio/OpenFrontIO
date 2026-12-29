import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const track = vi.hoisted(() => vi.fn());
vi.mock("../../src/client/tracking/Analytics", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/client/tracking/Analytics")
  >()),
  analytics: () => ({ track }),
}));
vi.mock("../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn(async () => true),
}));
vi.mock("../../src/client/Utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Utils")>()),
  translateText: vi.fn((key: string) => key),
}));

import type { CheckoutQuestionDialog } from "../../src/client/components/CheckoutQuestionDialog";
import { showInGameAlert } from "../../src/client/InGameModal";
import type { PurchaseOutcome } from "../../src/client/Payments";
import {
  CHECKOUT_QUESTION_KEY,
  resetCheckoutQuestion,
  showPurchaseOutcome,
} from "../../src/client/PurchaseResult";
import { CHECKOUT_ANSWERS } from "../../src/client/tracking/CheckoutTracking";

const CANCELLED: PurchaseOutcome = {
  outcome: "cancelled",
  steamOrder: { item: "pack:starter", orderId: "1234" },
};
const ORDER = { item: "pack:starter", provider: "steam", order_id: "1234" };
const NOW = Date.UTC(2027, 0, 5);
const DAY = 24 * 60 * 60 * 1000;

const dialog = () =>
  document.querySelector<CheckoutQuestionDialog>("checkout-question-dialog");

async function cancel() {
  const closed = showPurchaseOutcome(CANCELLED, "store.ok");
  await dialog()?.updateComplete;
  return closed;
}

async function open() {
  const closed = showPurchaseOutcome(CANCELLED, "store.ok");
  await dialog()!.updateComplete;
  return { closed, dialog: dialog()! };
}

const press = (d: Element, selector: string) =>
  d.querySelector<HTMLElement>(selector)!.click();

const mouseDown = (d: Element, selector: string) =>
  d
    .querySelector(selector)!
    .dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));

describe("showPurchaseOutcome", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    localStorage.clear();
    resetCheckoutQuestion();
    track.mockClear();
    vi.mocked(showInGameAlert).mockClear();
  });
  afterEach(() => {
    dialog()?.remove();
    vi.restoreAllMocks();
  });

  it("asks what stopped a cancelled Steam purchase, and still says nothing was charged", async () => {
    const { closed, dialog: d } = await open();
    expect(d.textContent).toContain("store.steam_overlay_cancelled");
    expect(
      [...d.querySelectorAll<HTMLElement>("[data-checkout-answer]")].map(
        (b) => b.dataset.checkoutAnswer,
      ),
    ).toEqual([...CHECKOUT_ANSWERS]);

    press(d, "[data-checkout-answer=wallet_funds]");
    await closed;

    expect(dialog()).toBeNull();
    expect(showInGameAlert).not.toHaveBeenCalled();
    expect(track.mock.calls.map((c) => c[0])).toEqual([
      { event: "checkout_question_view", ...ORDER },
      {
        event: "checkout_question_answer",
        ...ORDER,
        answer: "wallet_funds",
      },
    ]);
  });

  it.each([
    ["Close", (d: Element) => press(d, "[data-checkout-skip]")],
    [
      "the backdrop",
      (d: Element) => {
        mouseDown(d, ".fixed");
        press(d, ".fixed");
      },
    ],
    [
      "Escape",
      (d: Element) =>
        d
          .querySelector("[role=dialog]")!
          .dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
          ),
    ],
  ])("closes with %s, counted as skipped once", async (_, close) => {
    const { closed, dialog: d } = await open();
    close(d);
    await closed;
    expect(dialog()).toBeNull();
    expect(track).toHaveBeenCalledTimes(2);
    expect(track).toHaveBeenLastCalledWith({
      event: "checkout_question_answer",
      ...ORDER,
      answer: "skipped",
    });
  });

  it("stays open when a press inside the panel ends on the backdrop", async () => {
    const { closed, dialog: d } = await open();
    mouseDown(d, "[role=dialog]");
    press(d, ".fixed");
    expect(dialog()).toBe(d);
    expect(track).toHaveBeenCalledTimes(1);

    press(d, "[data-checkout-skip]");
    await closed;
  });

  it("keeps Escape from the store underneath", async () => {
    const under = vi.fn();
    window.addEventListener("keydown", under);
    const { closed, dialog: d } = await open();
    d.querySelector("[role=dialog]")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await closed;
    window.removeEventListener("keydown", under);
    expect(under).not.toHaveBeenCalled();
  });

  it("keeps Shift+Tab in the dialog from where focus starts", async () => {
    const { closed, dialog: d } = await open();
    const box = d.querySelector<HTMLElement>("[role=dialog]")!;
    expect(document.activeElement).toBe(box);
    const back = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    box.dispatchEvent(back);
    expect(back.defaultPrevented).toBe(true);
    const skip = d.querySelector<HTMLElement>("[data-checkout-skip]")!;
    expect(document.activeElement).toBe(skip);
    skip.click();
    await closed;
  });

  it("asks at most once a week, and shows the plain line in between", async () => {
    const first = await open();
    press(first.dialog, "[data-checkout-skip]");
    await first.closed;

    for (const reload of [false, true]) {
      if (reload) resetCheckoutQuestion();
      await cancel();
      expect(dialog()).toBeNull();
      expect(showInGameAlert).toHaveBeenLastCalledWith(
        "store.steam_overlay_cancelled",
      );
    }

    vi.mocked(Date.now).mockReturnValue(NOW + 6 * DAY);
    await cancel();
    expect(dialog()).toBeNull();

    vi.mocked(Date.now).mockReturnValue(NOW + 7 * DAY);
    const again = await open();
    press(again.dialog, "[data-checkout-skip]");
    await again.closed;
  });

  it("isn't stopped for good by a bad saved time", async () => {
    for (const saved of ["nonsense", String(NOW + 400 * DAY)]) {
      resetCheckoutQuestion();
      localStorage.setItem(CHECKOUT_QUESTION_KEY, saved);
      const { closed, dialog: d } = await open();
      press(d, "[data-checkout-skip]");
      await closed;
    }
  });

  it("asks nothing about any other outcome", async () => {
    const cases: [PurchaseOutcome, string | null][] = [
      [{ outcome: "completed" }, "store.ok"],
      [{ outcome: "cancelled" }, "store.steam_overlay_cancelled"],
      [{ outcome: "cancelled", quiet: true }, null],
      [{ outcome: "pending" }, "store.purchase_pending"],
      [{ outcome: "redirecting" }, null],
    ];
    for (const [outcome, message] of cases) {
      vi.mocked(showInGameAlert).mockClear();
      await showPurchaseOutcome(outcome, "store.ok");
      expect(dialog()).toBeNull();
      if (message === null) expect(showInGameAlert).not.toHaveBeenCalled();
      else expect(showInGameAlert).toHaveBeenCalledWith(message);
    }
    expect(track).not.toHaveBeenCalled();
  });
});
