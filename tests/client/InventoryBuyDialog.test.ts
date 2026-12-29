import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../src/client/components/inventory/InventoryBuyDialog";
import type { InventoryBuyDialog } from "../../src/client/components/inventory/InventoryBuyDialog";
import type { PurchaseButton } from "../../src/client/components/PurchaseButton";
import type { ResolvedCosmetic } from "../../src/client/Cosmetics";

type Crown = NonNullable<Cosmetics["crowns"]>[string];

function crown(extra: object = {}): ResolvedCosmetic {
  return {
    type: "crown",
    cosmetic: {
      name: "sale_crown",
      rarity: "epic",
      url: "/crowns/sale.svg",
      affiliateCode: null,
      product: null,
      artist: "Grace",
      aiDisclosed: true,
      priceHard: 300,
      ...extra,
    } as unknown as Crown,
    colorPalette: null,
    relationship: "purchasable",
    key: "crown:sale_crown",
  } as ResolvedCosmetic;
}

const press = (key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", {
    key,
    cancelable: true,
    ...init,
  });
  window.dispatchEvent(event);
  return event;
};

describe("<inventory-buy-dialog>", () => {
  let opener: HTMLButtonElement;
  let dialog: InventoryBuyDialog;
  let onClose: ReturnType<typeof vi.fn<() => void>>;

  async function mount(resolved = crown()) {
    dialog = document.createElement(
      "inventory-buy-dialog",
    ) as InventoryBuyDialog;
    dialog.resolved = resolved;
    dialog.onClose = onClose;
    document.body.appendChild(dialog);
    await dialog.updateComplete;
  }

  beforeEach(() => {
    onClose = vi.fn<() => void>();
    opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("takes focus, traps Tab and gives focus back when it goes", async () => {
    await mount();
    expect(document.activeElement).toBe(
      dialog.querySelector("[data-buy-close]"),
    );
    const buttons = [
      ...dialog.querySelectorAll<HTMLButtonElement>("[data-buy-panel] button"),
    ].filter((b) => !b.disabled);
    buttons[buttons.length - 1].focus();
    press("Tab");
    expect(document.activeElement).toBe(buttons[0]);
    press("Tab", { shiftKey: true });
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);

    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
    dialog.remove();
    expect(document.activeElement).toBe(opener);
  });

  it("focus stays put when its item refreshes while focus is elsewhere", async () => {
    await mount();
    opener.focus();
    dialog.resolved = crown({ priceHard: 350 });
    await dialog.updateComplete;
    expect(document.activeElement).toBe(opener);
  });

  it("an alert over it keeps Tab and gets Escape", async () => {
    await mount();
    // The purchase flow's alerts (showInGameAlert) go on document.body.
    const alert = document.createElement("confirm-dialog");
    const cancelled = vi.fn();
    alert.addEventListener("cancel", cancelled);
    document.body.appendChild(alert);
    (document.activeElement as HTMLElement | null)?.blur();

    expect(press("Tab").defaultPrevented).toBe(false);
    expect(dialog.contains(document.activeElement)).toBe(false);
    press("Escape");
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Escape cancels the purchase confirm first, then closes", async () => {
    await mount();
    const button = dialog.querySelector<PurchaseButton>("purchase-button")!;
    button.requestCurrencyPurchase("hard");
    await button.updateComplete;
    expect(button.querySelector("confirm-dialog")).not.toBeNull();
    press("Escape");
    await button.updateComplete;
    expect(button.querySelector("confirm-dialog")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows the artist and AI disclosure", async () => {
    await mount();
    expect(dialog.querySelector("[data-buy-artist]")!.textContent).toContain(
      "Grace",
    );
    expect(dialog.querySelector("[data-buy-ai]")).not.toBeNull();
  });

  it("an earned item shows how to unlock it and no buy", async () => {
    await mount(
      crown({
        priceHard: undefined,
        unlockSource: { kind: "season", label: "Season 1 · free tier 20" },
      }),
    );
    expect(dialog.querySelector("[data-buy-unlock]")!.textContent).toContain(
      "Season 1 · free tier 20",
    );
    expect(dialog.querySelector("purchase-button")).toBeNull();
  });
});
