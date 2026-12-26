import { afterEach, describe, expect, it, vi } from "vitest";
import "../../src/client/InventoryModal";
import type { InventoryModal } from "../../src/client/InventoryModal";

vi.mock("../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Auth")>()),
  userAuth: vi.fn(async () => false),
}));

vi.mock("../../src/client/Api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Api")>()),
  getApiBase: vi.fn(() => "/api"),
}));

describe("Inventory catalog retry", () => {
  let modal: InventoryModal | undefined;

  Element.prototype.animate ??= () => ({ cancel: () => {} }) as Animation;

  afterEach(() => {
    modal?.remove();
    modal = undefined;
    vi.unstubAllGlobals();
  });

  it("re-requests the real cosmetics cache after the first catalog response fails", async () => {
    // The map view makes requests of its own, at any time: only the catalog's
    // get these answers, and only they are counted.
    let catalogCalls = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.includes("/cosmetics.json")) {
        return new Response(null, { status: 404 });
      }
      catalogCalls++;
      return catalogCalls === 1
        ? new Response(null, { status: 503 })
        : new Response(JSON.stringify({ patterns: {}, flags: {} }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
    });
    vi.stubGlobal("fetch", fetchMock);

    modal = document.createElement("inventory-modal") as InventoryModal;
    modal.setAttribute("inline", "");
    document.body.appendChild(modal);
    modal.open();

    await vi.waitFor(() =>
      expect(
        modal!.querySelector('[data-inventory-state="error"]'),
      ).toBeTruthy(),
    );

    modal.querySelector<HTMLButtonElement>("[data-inventory-retry]")!.click();

    await vi.waitFor(() =>
      expect(modal!.querySelector("inventory-loadout-select")).toBeTruthy(),
    );
    expect(catalogCalls).toBe(2);
  });
});
