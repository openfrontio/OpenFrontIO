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

// The credit asks the API for an author it wasn't given.
vi.mock("../../src/client/Api", async (original) => ({
  ...(await original<typeof import("../../src/client/Api")>()),
  getApiBase: () => "https://api.test",
}));

const track = vi.hoisted(() => vi.fn());
vi.mock("../../src/client/tracking/Analytics", () => ({
  analytics: () => ({ track }),
  analyticsPlatform: () => "web",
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

// jsdom has no IntersectionObserver: this one reports whether `onScreen` at
// once, as a real one first reports what is on screen, and again on look().
let onScreen = true;
let observers: (() => void)[] = [];
function look() {
  for (const report of observers) report();
}
beforeEach(() => {
  onScreen = true;
  observers = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private off = false;
      constructor(private readonly seen: IntersectionObserverCallback) {
        observers.push(() => this.report());
      }
      private report() {
        if (this.off) return;
        const box = onScreen
          ? { width: 200, height: 16 }
          : { width: 0, height: 0 };
        this.seen(
          [
            {
              intersectionRatio: onScreen ? 1 : 0,
              boundingClientRect: box,
            } as IntersectionObserverEntry,
          ],
          this as unknown as IntersectionObserver,
        );
      }
      observe() {
        queueMicrotask(() => this.report());
      }
      disconnect() {
        this.off = true;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { showPage?: unknown }).showPage;
  document.body.innerHTML = "";
  track.mockClear();
  confirm.mockReset();
  localStorage.clear();
  vi.restoreAllMocks();
});

const events = () => track.mock.calls.map(([e]) => e.event);

// A player with the editor's access: on the web it is on Steam; with the
// editor forced on, it opens here.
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
  it("links to Deluxe after the credit, tagged with its placement", async () => {
    const el = await mount();
    const link = el.querySelector<HTMLAnchorElement>("a[data-cta-trigger]")!;
    // The editor comes with Deluxe, whether or not the player owns the game.
    expect(link.dataset.ctaVariant).toBe("game_store");
    expect(link.href).toContain("store.steampowered.com/app/5037540");
    expect(link.href).toContain("utm_campaign=make_your_own_lobby_map");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.textContent).toContain("make_your_own.link");
    expect(el.querySelector("[data-make-your-own]")!.firstElementChild).toBe(
      el.querySelector("[data-cta-made]"),
    );
  });

  it("goes to the Deluxe page for a player who owns the game", async () => {
    const el = await mount();
    me({ steamLicence: true });
    await el.updateComplete;
    expect(
      el.querySelector<HTMLAnchorElement>("a[data-cta-trigger]")!.href,
    ).toContain("/app/5037540/");
  });

  it("counts a click on the link", async () => {
    const el = await mount();
    const link = el.querySelector<HTMLAnchorElement>("a[data-cta-trigger]")!;
    link.addEventListener("click", (e) => e.preventDefault());
    link.click();
    expect(track).toHaveBeenLastCalledWith({
      event: "editor_cta_click",
      placement: "lobby_map",
      variant: "game_store",
    });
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

  it("asks for the author itself, and shows once it has the answer", async () => {
    const answer = vi.fn(
      async () =>
        new Response(JSON.stringify({ name: "New World", author: "Ann.0007" })),
    );
    vi.stubGlobal("fetch", answer);
    try {
      const el = document.createElement("make-your-own-cta") as MakeYourOwnCta;
      el.scenarioId = "asks-itself";
      document.body.appendChild(el);
      me();
      await el.updateComplete;
      expect(el.querySelector("[data-make-your-own]")).toBeNull();
      await vi.waitFor(() =>
        expect(
          el.querySelector("[data-cta-made] .font-bold")?.textContent,
        ).toBe("Ann"),
      );
      expect(el.querySelector("[data-cta-made]")!.textContent).toContain(
        "#0007",
      );
      expect(answer).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("credits nothing it can't fetch", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    );
    try {
      const el = document.createElement("make-your-own-cta") as MakeYourOwnCta;
      el.scenarioId = "gone";
      document.body.appendChild(el);
      me();
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 0));
      await el.updateComplete;
      expect(el.querySelector("[data-make-your-own]")).toBeNull();
      expect(events()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("is empty on a game portal", async () => {
    vi.spyOn(gamePortal, "isOnGamePortal").mockReturnValue(true);
    const el = await mount();
    expect(el.querySelector("[data-make-your-own]")).toBeNull();
  });

  it("counts the impression of a signed-out player who answers after mounting", async () => {
    const el = document.createElement("make-your-own-cta") as MakeYourOwnCta;
    el.scenarioId = "abc";
    el.author = null;
    document.body.appendChild(el);
    await el.updateComplete;
    // Nothing to see or count before the account answers: its link is a guess.
    expect(el.querySelector("[data-make-your-own]")).toBeNull();
    expect(events()).toEqual([]);
    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: false }),
    );
    await el.updateComplete;
    expect(el.querySelector("[data-make-your-own]")).not.toBeNull();
    await Promise.resolve();
    expect(events()).toEqual(["editor_cta_impression"]);
  });

  it("counts the impression once it is back in view, not while hidden", async () => {
    // The end screen, put away to spectate before the credit came in.
    onScreen = false;
    const el = await mount();
    await Promise.resolve();
    expect(el.querySelector("[data-make-your-own]")).not.toBeNull();
    expect(events()).toEqual([]);
    onScreen = true;
    look();
    look();
    expect(events()).toEqual(["editor_cta_impression"]);
  });

  it("is the credit alone, uncounted, without its link", async () => {
    const el = document.createElement("make-your-own-cta") as MakeYourOwnCta;
    el.scenarioId = "abc";
    el.author = "VoltMaker";
    el.link = false;
    document.body.appendChild(el);
    me();
    await el.updateComplete;
    expect(el.querySelector("[data-cta-made]")).not.toBeNull();
    expect(el.querySelector("[data-cta-trigger]")).toBeNull();
    await Promise.resolve();
    expect(events()).toEqual([]);
  });

  it("links a web player with the editor's access to the game on Steam", async () => {
    const el = await mountWithAccess(false);
    const link = el.querySelector<HTMLAnchorElement>("a[data-cta-trigger]")!;
    expect(link.dataset.ctaVariant).toBe("web_access");
    expect(link.href).toContain("store.steampowered.com/app/3560670");
  });

  it("asks before leaving a lobby for the editor", async () => {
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

  it("closes its question when the lobby closes", async () => {
    const el = await mountWithAccess(true);
    const show = vi.fn();
    (window as unknown as { showPage: unknown }).showPage = show;
    let answer: (leave: boolean) => void = () => {};
    confirm.mockReturnValueOnce(new Promise((r) => (answer = r)));
    el.querySelector<HTMLButtonElement>("[data-cta-trigger]")!.click();
    const signal = confirm.mock.calls[0][2] as AbortSignal;
    expect(signal.aborted).toBe(false);
    el.remove();
    expect(signal.aborted).toBe(true);
    answer(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(show).not.toHaveBeenCalled();
  });

  it("asks once, however often it is clicked while asking", async () => {
    const el = await mountWithAccess(true);
    const button = el.querySelector<HTMLButtonElement>("[data-cta-trigger]")!;
    let answer: (leave: boolean) => void = () => {};
    confirm.mockReturnValueOnce(new Promise((r) => (answer = r)));
    button.click();
    button.click();
    expect(confirm).toHaveBeenCalledTimes(1);
    answer(false);
    await Promise.resolve();
    await Promise.resolve();
    confirm.mockResolvedValueOnce(false);
    button.click();
    expect(confirm).toHaveBeenCalledTimes(2);
  });
});
