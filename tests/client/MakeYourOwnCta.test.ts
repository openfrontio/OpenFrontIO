import { afterEach, describe, expect, it, vi } from "vitest";
import { gamePortal } from "../../src/client/GamePortal";
import "../../src/client/scenario/MakeYourOwnCta";
import type { MakeYourOwnCta } from "../../src/client/scenario/MakeYourOwnCta";

// Strings come back as their key plus the name, so the sentence can be split.
vi.mock("../../src/client/Utils", async (original) => ({
  ...(await original<typeof import("../../src/client/Utils")>()),
  translateText: (key: string, params?: { author?: string }) =>
    `${key} ${params?.author ?? ""} end`,
}));

vi.mock("../../src/client/Analytics", () => ({
  analytics: () => ({ track: vi.fn() }),
}));

function me(over: { scenarioEditor?: boolean; steamLicence?: boolean } = {}) {
  document.dispatchEvent(
    new CustomEvent("userMeResponse", {
      detail: {
        player: { scenarioEditor: over.scenarioEditor ?? false, flares: [] },
        steamLicence: over.steamLicence ?? false,
      },
    }),
  );
}

async function mount(author: string | null | undefined = "VoltMaker") {
  const el = document.createElement("make-your-own-cta") as MakeYourOwnCta;
  el.placement = "lobby_map";
  el.kind = "map";
  el.scenarioId = "abc";
  el.author = author;
  document.body.appendChild(el);
  me();
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("<make-your-own-cta>", () => {
  it("links the button to the store, tagged with its placement", async () => {
    const el = await mount();
    const link = el.querySelector<HTMLAnchorElement>("a[data-cta-trigger]")!;
    expect(link.href).toContain("store.steampowered.com/app/3560670");
    expect(link.href).toContain("utm_campaign=make_your_own_lobby_map");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("goes to the Deluxe page for a player who owns the game", async () => {
    const el = await mount();
    me({ steamLicence: true });
    await el.updateComplete;
    expect(
      el.querySelector<HTMLAnchorElement>("a[data-cta-trigger]")!.href,
    ).toContain("/app/5037540/");
  });

  it("shows the author as its own bold element, never as markup", async () => {
    const el = await mount("<b>x</b>");
    const name = el.querySelector("[data-cta-made] span.font-bold")!;
    expect(name.textContent).toBe("<b>x</b>");
    expect(name.children).toHaveLength(0);
  });

  it("names no one when there is no author", async () => {
    const el = await mount(null);
    expect(el.querySelector("[data-cta-made] span.font-bold")).toBeNull();
  });

  it("has no second store link inside the card with a mouse", async () => {
    const el = await mount();
    expect(el.querySelectorAll("a")).toHaveLength(1);
  });

  it("is empty on a game portal", async () => {
    vi.spyOn(gamePortal, "isOnGamePortal").mockReturnValue(true);
    const el = await mount();
    expect(el.querySelector("[data-make-your-own]")).toBeNull();
    vi.restoreAllMocks();
  });
});
