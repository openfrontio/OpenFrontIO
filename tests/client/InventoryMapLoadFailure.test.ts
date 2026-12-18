import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { afterEach, expect, it, vi } from "vitest";
import { userAuth } from "../../src/client/Auth";
import { fetchCosmetics } from "../../src/client/Cosmetics";
import "../../src/client/InventoryModal";
import type { InventoryModal } from "../../src/client/InventoryModal";

// In a file of its own: the map's element stays registered once any test
// has loaded it.
vi.mock("../../src/client/components/inventory/InventoryMapLook", () => {
  throw new Error("chunk failed");
});

vi.mock("../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Auth")>()),
  userAuth: vi.fn(),
}));

vi.mock("../../src/client/Cosmetics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Cosmetics")>()),
  fetchCosmetics: vi.fn(),
}));

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

it("a map that fails to load offers Retry, and items can still be picked", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(userAuth).mockResolvedValue(false);
  vi.mocked(fetchCosmetics).mockResolvedValue({
    patterns: {},
    flags: {},
    crowns: {},
    skins: {},
    effects: {},
  } as unknown as Cosmetics);
  const modal = document.createElement("inventory-modal") as InventoryModal;
  modal.setAttribute("inline", "");
  document.body.appendChild(modal);
  modal.open({ tab: "skins" });
  await vi.waitFor(() =>
    expect(modal.querySelector("[data-inventory-map-failed]")).not.toBeNull(),
  );
  expect(modal.querySelector("[data-inventory-grid='skins']")).not.toBeNull();
  expect(modal.querySelector("[data-map-slots]")).not.toBeNull();
});
