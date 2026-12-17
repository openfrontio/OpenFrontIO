import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gamePortal } from "../../src/client/GamePortal";
import "../../src/client/scenario/MakeYourOwnCta";
import type { MakeYourOwnCta } from "../../src/client/scenario/MakeYourOwnCta";

// Strings come back as their key plus the name, so the sentence can be split.
vi.mock("../../src/client/Utils", async (original) => ({
  ...(await original<typeof import("../../src/client/Utils")>()),
  translateText: (key: string, params?: { author?: string }) =>
    `${key} ${params?.author ?? ""} end`,
}));

// Nothing answered yet at mount, whatever an earlier test broadcast.
vi.mock("../../src/client/UserMeBroadcast", () => ({
  lastUserMeResponse: () => null,
}));

const track = vi.hoisted(() => vi.fn());
vi.mock("../../src/client/Analytics", () => ({
  analytics: () => ({ track }),
}));

const confirm = vi.hoisted(() => vi.fn());
vi.mock("../../src/client/InGameModal", () => ({
  showInGameConfirm: confirm,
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

// jsdom has no Popover API: say it does, as the browsers do.
beforeEach(() => {
  Object.assign(HTMLElement.prototype, {
    showPopover: vi.fn(),
    hidePopover: vi.fn(),
  });
});

afterEach(() => {
  delete (HTMLElement.prototype as { showPopover?: unknown }).showPopover;
  delete (HTMLElement.prototype as { hidePopover?: unknown }).hidePopover;
  delete (window as { showPage?: unknown }).showPage;
  delete (window as { matchMedia?: unknown }).matchMedia;
  document.body.innerHTML = "";
  track.mockClear();
  confirm.mockReset();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const events = () => track.mock.calls.map(([e]) => e.event);

// A player with the editor's access, on the web: the button is the Steam one
// that explains where to open it. With the editor forced on, it opens it.
async function mountWithAccess(editorHere: boolean) {
  if (editorHere) localStorage.setItem("scenario-editor", "1");
  const el = document.createElement("make-your-own-cta") as MakeYourOwnCta;
  el.placement = "lobby_map";
  el.scenarioId = "abc";
  el.author = null;
  document.body.appendChild(el);
  me({ scenarioEditor: true });
  await el.updateComplete;
  return el;
}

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

  it("counts the impression of a signed-out player who answers after mounting", async () => {
    // jsdom has no layout: say the button is on screen.
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
      {},
    ] as unknown as DOMRectList);
    const el = document.createElement("make-your-own-cta") as MakeYourOwnCta;
    el.scenarioId = "abc";
    el.author = null;
    document.body.appendChild(el);
    await el.updateComplete;
    expect(events()).toEqual([]);
    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: false }),
    );
    await el.updateComplete;
    expect(events()).toEqual(["editor_cta_impression"]);
  });

  it("closes the card, then asks before leaving a lobby for the editor", async () => {
    const el = await mountWithAccess(true);
    const button = el.querySelector<HTMLButtonElement>("[data-cta-trigger]")!;
    expect(button.dataset.ctaVariant).toBe("open_editor");
    const show = vi.fn();
    (window as unknown as { showPage: unknown }).showPage = show;

    confirm.mockResolvedValueOnce(false);
    button.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(show).not.toHaveBeenCalled();
    expect(events()).not.toContain("editor_cta_click");

    confirm.mockResolvedValueOnce(true);
    button.click();
    await vi.waitFor(() =>
      expect(show).toHaveBeenCalledWith("page-scenario-editor"),
    );
    expect(events()).toContain("editor_cta_click");
  });

  it("keeps a clicked web_access card open until the next click", async () => {
    vi.useFakeTimers();
    const el = await mountWithAccess(false);
    const button = el.querySelector<HTMLButtonElement>("[data-cta-trigger]")!;
    expect(button.dataset.ctaVariant).toBe("web_access");
    const wrap = el.querySelector("[data-make-your-own]")!;
    const mouse = (type: string) =>
      wrap.dispatchEvent(new PointerEvent(type, { pointerType: "mouse" }));

    mouse("pointerenter");
    vi.advanceTimersByTime(200);
    await el.updateComplete;
    expect(button.getAttribute("aria-expanded")).toBe("true");

    button.click();
    mouse("pointerleave");
    vi.advanceTimersByTime(500);
    await el.updateComplete;
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(events().filter((e) => e === "editor_cta_click")).toHaveLength(1);

    button.click();
    await el.updateComplete;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(events().filter((e) => e === "editor_cta_click")).toHaveLength(1);
  });

  it("opens the card on a first tap and follows the link on the second", async () => {
    window.matchMedia = ((q: string) => ({
      matches: q.includes("hover: none"),
    })) as typeof window.matchMedia;
    const el = await mount();
    const link = el.querySelector<HTMLAnchorElement>("a[data-cta-trigger]")!;
    const first = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(events()).not.toContain("editor_cta_click");
    await el.updateComplete;
    const second = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(second);
    expect(second.defaultPrevented).toBe(false);
    expect(events()).toContain("editor_cta_click");
  });

  it("offers nothing that only a card could say where there is no Popover API", async () => {
    delete (HTMLElement.prototype as { showPopover?: unknown }).showPopover;
    const el = await mountWithAccess(false);
    expect(el.querySelector("[data-cta-trigger]")).toBeNull();
  });

  it("follows the link on the first tap where there is no Popover API", async () => {
    delete (HTMLElement.prototype as { showPopover?: unknown }).showPopover;
    window.matchMedia = ((q: string) => ({
      matches: q.includes("hover: none"),
    })) as typeof window.matchMedia;
    const el = await mount();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    el.querySelector("a[data-cta-trigger]")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });
});
