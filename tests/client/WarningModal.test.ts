import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, string | number>) => {
    if (key === "ban_notice.category.brand_new_reason") return key;
    return params ? `[${key}] ${Object.values(params).join(",")}` : `[${key}]`;
  },
}));
const acknowledgeWarning = vi.hoisted(() => vi.fn());
vi.mock("../../src/client/Api", () => ({ acknowledgeWarning }));

import { OModal } from "../../src/client/components/baseComponents/Modal";
import { WarningModal } from "../../src/client/components/WarningModal";

const warning = (id: string, extra: object = {}) => ({
  id,
  category: "inappropriate_content",
  message: null,
  scenarioName: null,
  createdAt: "2026-12-17T12:00:00.000Z",
  ...extra,
});

function fireUserMe(detail: unknown) {
  document.dispatchEvent(new CustomEvent("userMeResponse", { detail }));
}

describe("warning-modal", () => {
  let el: WarningModal;

  beforeEach(async () => {
    if (!customElements.get("o-modal")) {
      customElements.define("o-modal", OModal);
    }
    if (!customElements.get("warning-modal")) {
      customElements.define("warning-modal", WarningModal);
    }
    acknowledgeWarning.mockReset().mockResolvedValue(true);
    el = document.createElement("warning-modal") as WarningModal;
    document.body.appendChild(el);
    await el.updateComplete;
  });

  afterEach(() => el.remove());

  async function text(): Promise<string> {
    await el.updateComplete;
    return (el.textContent ?? "").trim();
  }
  const modal = () => el.querySelector("o-modal") as OModal | null;
  async function clickAcknowledge() {
    el.querySelector("button")!.click();
    await vi.waitFor(() =>
      expect(el.querySelector("button")?.disabled ?? false).toBe(false),
    );
    await el.updateComplete;
  }

  it("shows nothing without a warning, signed out, or from an older API", async () => {
    for (const detail of [{ ban: null, pendingWarnings: [] }, false, {}]) {
      fireUserMe(detail);
      expect(await text()).toBe("");
    }
  });

  it("shows the category, the removed map and the message", async () => {
    fireUserMe({
      pendingWarnings: [
        warning("1", { message: "No explicit maps", scenarioName: "My map" }),
      ],
    });
    const t = await text();
    expect(t).toContain("ban_notice.category.inappropriate_content");
    expect(t).toContain("[warning_notice.map_removed] My map");
    expect(t).toContain("No explicit maps");
  });

  it("names an unknown category generically", async () => {
    fireUserMe({
      pendingWarnings: [warning("1", { category: "brand_new_reason" })],
    });
    expect(await text()).toContain("ban_notice.category.other");
  });

  it("can't be dismissed, only acknowledged", async () => {
    fireUserMe({ pendingWarnings: [warning("1")] });
    await el.updateComplete;
    const o = modal()!;
    await o.updateComplete;
    expect(o.isModalOpen).toBe(true);
    expect(o.shadowRoot!.textContent).not.toContain("✕");
    const backdrop = o.shadowRoot!.querySelector("aside")!;
    for (const type of ["mousedown", "mouseup", "click"]) {
      backdrop.dispatchEvent(new MouseEvent(type));
    }
    expect(o.isModalOpen).toBe(true);

    await clickAcknowledge();
    expect(acknowledgeWarning).toHaveBeenCalledExactlyOnceWith("1");
    expect(modal()).toBeNull();
    expect(OModal.openCount).toBe(0);
  });

  it("goes through several in order, and stays done on a stale broadcast", async () => {
    const detail = {
      pendingWarnings: [
        warning("1", { message: "first" }),
        warning("2", { message: "second" }),
      ],
    };
    fireUserMe(detail);
    expect(await text()).toContain("first");
    await clickAcknowledge();
    expect(await text()).toContain("second");
    expect(modal()!.isModalOpen).toBe(true);
    fireUserMe(detail);
    expect(await text()).toContain("second");
    await clickAcknowledge();
    expect(await text()).toBe("");
  });

  it("stays up and says so when acknowledging fails", async () => {
    acknowledgeWarning.mockResolvedValueOnce(false);
    fireUserMe({ pendingWarnings: [warning("1")] });
    await el.updateComplete;
    await clickAcknowledge();
    expect(await text()).toContain("warning_notice.failed");
    await clickAcknowledge();
    expect(await text()).toBe("");
  });

  it("leaves a banned player to the ban notice", async () => {
    fireUserMe({
      ban: { category: "other", reason: null, expiresAt: null },
      pendingWarnings: [warning("1")],
    });
    expect(await text()).toBe("");
  });

  it("is registered for re-translation in LangSelector", () => {
    const source = fs.readFileSync(
      path.join(__dirname, "../../src/client/LangSelector.ts"),
      "utf8",
    );
    expect(source).toContain('"warning-modal",');
  });
});
