import { render } from "lit";
import { describe, expect, it, vi } from "vitest";

// English strings, as the game's <lang-selector> would give them.
vi.mock("../../src/client/Translate", async () => {
  const en = (await import("../../resources/lang/en.json")).default as any;
  return {
    translateText: (key: string) =>
      key.split(".").reduce((o: any, k) => o?.[k], en) ?? key,
  };
});

import { staffTagTemplate } from "../../src/client/components/StaffTag";

function mount(role: Parameters<typeof staffTagTemplate>[0], compact = false) {
  const host = document.createElement("div");
  render(staffTagTemplate(role, compact), host);
  return host.querySelector<HTMLElement>("[data-staff-tag]")!;
}

describe("staffTagTemplate", () => {
  it("draws a solid role in its colour, in brackets", () => {
    const tag = mount("mod");
    expect(tag.textContent).toBe("[MOD]");
    expect(tag.style.color).toBe("rgb(228, 127, 55)");
    expect(tag.style.backgroundImage).toBe("");
    expect(tag.dataset.staffTag).toBe("mod");
  });

  it("draws a gradient role as gradient text", () => {
    const tag = mount("admin");
    expect(tag.textContent).toBe("[CM]");
    expect(tag.style.backgroundImage).toBe(
      "linear-gradient(90deg, rgb(0, 241, 255), rgb(141, 0, 255))",
    );
    expect(tag.style.color).toBe("transparent");
    const style = tag.getAttribute("style")!;
    expect(style).toContain("-webkit-background-clip: text;");
    expect(style).toMatch(/(^|; )background-clip: text;/);
  });

  it("names each role", () => {
    expect(mount("jr_mod").textContent).toBe("[JR MOD]");
    expect(mount("lead_mod").textContent).toBe("[LEAD MOD]");
  });

  it("doesn't shrink beside a long name when compact", () => {
    expect(mount("mod", true).classList.contains("shrink-0")).toBe(true);
    expect(mount("mod", false).classList.contains("block")).toBe(true);
    // As wide as its text, so a gradient runs bracket to bracket.
    expect(mount("admin", false).classList.contains("w-fit")).toBe(true);
  });
});

describe("<player-name> staff tag (leaderboards)", () => {
  it("draws the staff tag before the name, and nothing without a role", async () => {
    await import("../../src/client/components/PlayerName");
    const el = document.createElement("player-name") as any;
    el.username = "bob";
    el.publicId = "pub-bob";
    el.staffRole = "lead_mod";
    document.body.append(el);
    await el.updateComplete;
    expect(el.querySelector("[data-staff-tag]")?.textContent).toBe(
      "[LEAD MOD]",
    );
    el.staffRole = null;
    await el.updateComplete;
    expect(el.querySelector("[data-staff-tag]")).toBeNull();
    el.remove();
  });
});
