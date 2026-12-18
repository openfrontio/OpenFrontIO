import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));

const activateBooster = vi.fn();
const refreshBoosters = vi.fn();
vi.mock("../../src/client/XpBoosterActivation", () => ({
  activateBooster: (id: string) => activateBooster(id),
  refreshBoosters: () => refreshBoosters(),
}));

let reducedMotion = false;
vi.mock("../../src/client/utilities/ReducedMotion", () => ({
  prefersReducedMotion: () => reducedMotion,
}));

import type { XpBooster } from "@openfront/shared/ApiSchemas";
import { HomeXpBooster } from "../../src/client/components/HomeXpBooster";
import { setPlacement } from "../../src/client/components/HomeXpBoosterPlacement";

if (!customElements.get("home-xp-booster")) {
  customElements.define("home-xp-booster", HomeXpBooster);
}

function booster(
  id: string,
  chargesTotal: number,
  state: XpBooster["state"],
  chargesLeft = chargesTotal,
  kind = "xp",
): XpBooster {
  return {
    id,
    kind,
    multiplierPermille: 2000,
    chargesTotal,
    chargesLeft,
    state,
    source: "steam_dlc",
    grantedAt: 0,
    activatedAt: state === "active" ? 1 : null,
  };
}

// The profile broadcast the card reads.
function sendProfile(boosters: XpBooster[] | undefined) {
  document.dispatchEvent(
    new CustomEvent("userMeResponse", {
      detail: { player: { publicId: "pub-a", xpBoosters: boosters } },
    }),
  );
}

const READY = [
  booster("a", 2, "unused"),
  booster("a2", 2, "unused"),
  booster("b", 5, "unused"),
  booster("c", 10, "unused"),
];

let wide = true;
const WIDTH = 1280;
const HEIGHT = 800;
const SIZE = 74;

// jsdom lays nothing out: the card's box comes from where its inline
// position puts it, in a 1280x800 window.
function boxOf(el: HTMLElement): DOMRect {
  const left =
    el.style.left && el.style.left !== "auto"
      ? parseFloat(el.style.left)
      : el.style.right && el.style.right !== "auto"
        ? WIDTH - parseFloat(el.style.right) - SIZE
        : WIDTH - 16 - SIZE;
  const bottom = el.style.bottom ? parseFloat(el.style.bottom) : 80;
  return new DOMRect(left, HEIGHT - bottom - SIZE, SIZE, SIZE);
}

async function mount(variant: "floating" | "column" = "floating") {
  const el = new HomeXpBooster();
  el.variant = variant;
  el.getBoundingClientRect = () => boxOf(el);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

async function settle(el: HomeXpBooster) {
  await new Promise((r) => setTimeout(r, 0));
  await el.updateComplete;
}

function pointer(type: string, x: number, y: number, target: EventTarget) {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      pointerId: 1,
      button: 0,
      clientX: x,
      clientY: y,
    }),
  );
}

const animate = vi.fn();

beforeEach(() => {
  wide = true;
  reducedMotion = false;
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query.includes("min-width: 640px") ? wide : false,
    })),
  );
  vi.stubGlobal("innerWidth", WIDTH);
  vi.stubGlobal("innerHeight", HEIGHT);
  Element.prototype.animate = animate as unknown as Element["animate"];
  refreshBoosters.mockResolvedValue({ kind: "failed" });
});

afterEach(() => {
  document.body.innerHTML = "";
  document.documentElement.className = "";
  localStorage.clear();
  setPlacement("corner");
  activateBooster.mockReset();
  refreshBoosters.mockReset();
  animate.mockReset();
  delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("<home-xp-booster>", () => {
  it("calls only a 2x booster Double XP", async () => {
    const el = await mount("column");
    setPlacement("column");
    const small = { ...booster("f", 10, "active"), multiplierPermille: 1100 };
    sendProfile([small]);
    await settle(el);
    expect(el.textContent).toContain("1.1x");
    expect(el.textContent).toContain("xp_booster.heading_one");
    expect(el.textContent).not.toContain("xp_booster.home_title");
    sendProfile([booster("a", 2, "active")]);
    await settle(el);
    expect(el.textContent).toContain("xp_booster.home_title");
  });

  it("renders nothing without an unused or running booster", async () => {
    const el = await mount();
    for (const list of [undefined, [], [booster("q", 5, "queued")]]) {
      sendProfile(list);
      await el.updateComplete;
      expect(el.childElementCount).toBe(0);
    }
  });

  it("still builds, opens and folds with storage blocked", async () => {
    const blocked = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    const get = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(blocked);
    const set = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(blocked);
    try {
      const el = await mount();
      sendProfile(READY);
      await el.updateComplete;
      el.querySelector<HTMLButtonElement>(
        "[data-home-xp-booster-expand]",
      )!.click();
      await el.updateComplete;
      expect(el.querySelector("[data-home-xp-booster-expand]")).toBeNull();
      el.querySelector<HTMLButtonElement>(
        "[data-home-xp-booster-collapse]",
      )!.click();
      await el.updateComplete;
      expect(el.querySelector("[data-home-xp-booster-expand]")).not.toBeNull();
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });

  it("starts folded to the ring on wide screens and remembers opening", async () => {
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    const ring = el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-expand]",
    )!;
    expect(ring).not.toBeNull();
    expect(el.querySelector("[data-home-xp-booster]")?.className).toContain(
      "sm:hidden",
    );
    ring.click();
    await el.updateComplete;
    expect(el.querySelector("[data-home-xp-booster-expand]")).toBeNull();
    expect(localStorage.getItem("xpBoosterCardExpanded")).toBe("true");
  });

  it("shows the ready state with the count in the inventory", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    const text = el.textContent ?? "";
    expect(text).toContain("xp_booster.home_status_ready");
    expect(text).toContain('xp_booster.home_ready:{"count":4}');
    expect(el.querySelector("[data-home-xp-booster-activate]")).not.toBeNull();
  });

  it("shows the active state: matches left, the rest waiting, one lit segment per match left", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    const el = await mount();
    sendProfile([
      booster("a", 5, "active", 3),
      booster("b", 10, "queued"),
      booster("c", 2, "unused"),
    ]);
    await el.updateComplete;
    const text = el.textContent ?? "";
    expect(text).toContain("xp_booster.home_status_active");
    expect(text).toContain('xp_booster.home_left:{"left":3}');
    expect(text).toContain('xp_booster.home_waiting:{"count":2}');
    expect(el.querySelector("[data-home-xp-booster-activate]")).toBeNull();
    const card = el.querySelector("[data-home-xp-booster]")!;
    expect(card.querySelectorAll("circle")).toHaveLength(5);
    expect(card.querySelectorAll("circle.stroke-aquarius")).toHaveLength(3);
  });

  it("handles a pack of five 3-match boosters: one ×5 tile, a 3-segment ring", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    const el = await mount();
    const pack = ["p1", "p2", "p3", "p4", "p5"].map((id) =>
      booster(id, 3, "unused"),
    );
    sendProfile(pack);
    await el.updateComplete;
    expect(el.textContent).toContain('xp_booster.home_ready:{"count":5}');
    const card = el.querySelector("[data-home-xp-booster]")!;
    expect(card.querySelectorAll("circle")).toHaveLength(3);
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    const tiles = el.querySelectorAll("[data-home-xp-booster-size]");
    expect(tiles).toHaveLength(1);
    expect(tiles[0].getAttribute("data-home-xp-booster-size")).toBe("3");
    expect(tiles[0].textContent).toContain("×5");

    // Started: the ring counts down from 3, the other four wait.
    sendProfile([booster("p1", 3, "active", 2), ...pack.slice(1)]);
    await el.updateComplete;
    expect(el.textContent).toContain('xp_booster.home_left:{"left":2}');
    expect(el.textContent).toContain('xp_booster.home_waiting:{"count":4}');
    expect(card.querySelectorAll("circle.stroke-aquarius")).toHaveLength(2);
  });

  it("shows an XP row and a Caps row, each with its own ring and status", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    const el = await mount();
    const caps = ["k1", "k2", "k3", "k4", "k5"].map((id) =>
      booster(id, 3, "unused", 3, "caps"),
    );
    sendProfile([booster("x", 3, "active", 2), ...caps]);
    await el.updateComplete;
    const xpRow = el.querySelector("[data-home-xp-booster-row='xp']")!;
    const capsRow = el.querySelector("[data-home-xp-booster-row='caps']")!;
    expect(xpRow.textContent).toContain("xp_booster.home_title");
    expect(xpRow.textContent).toContain('xp_booster.home_left:{"left":2}');
    expect(xpRow.querySelectorAll("circle.stroke-aquarius")).toHaveLength(2);
    expect(xpRow.querySelector("[data-home-xp-booster-activate]")).toBeNull();
    expect(capsRow.textContent).toContain("xp_booster.home_title_caps");
    expect(capsRow.textContent).toContain('xp_booster.home_ready:{"count":5}');
    expect(capsRow.textContent).toContain("xp_booster.kind_caps");
    expect(capsRow.querySelectorAll("circle")).toHaveLength(3);
    expect(capsRow.querySelectorAll("circle.stroke-amber-300")).toHaveLength(3);
    expect(
      capsRow.querySelector("[data-home-xp-booster-activate='caps']"),
    ).not.toBeNull();
  });

  it("counts a running Caps booster down in wins", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    const el = await mount();
    sendProfile([
      booster("k1", 3, "active", 2, "caps"),
      booster("k2", 3, "queued", 3, "caps"),
    ]);
    await el.updateComplete;
    expect(el.querySelector("[data-home-xp-booster-row='xp']")).toBeNull();
    const row = el.querySelector("[data-home-xp-booster-row='caps']")!;
    expect(row.textContent).toContain('xp_booster.home_left_caps:{"left":2}');
    expect(row.textContent).toContain('xp_booster.home_waiting:{"count":1}');
  });

  it("starts a Caps booster from its own picker while an XP one runs", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    activateBooster.mockResolvedValue({
      kind: "ok",
      boosters: [
        booster("x", 3, "active", 2),
        booster("k1", 3, "active", 3, "caps"),
      ],
    });
    const el = await mount();
    sendProfile([
      booster("x", 3, "active", 2),
      booster("k1", 3, "unused", 3, "caps"),
    ]);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate='caps']",
    )!.click();
    await el.updateComplete;
    const picker = el.querySelector("[data-home-xp-booster-picker]")!;
    expect(picker.textContent).toContain("xp_booster.home_pick_title_caps");
    expect(picker.textContent).toContain("xp_booster.home_pick_note_caps");
    expect(picker.textContent).toContain('xp_booster.home_wins:{"count":3}');
    const start = el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-start]",
    )!;
    expect(start.textContent).toContain(
      'xp_booster.home_start_size_caps:{"count":3}',
    );
    start.click();
    await settle(el);
    expect(activateBooster).toHaveBeenCalledWith("k1");
    expect(el.querySelector("[data-home-xp-booster-picker]")).toBeNull();
    expect(
      el.querySelector("[data-home-xp-booster-row='caps']")?.textContent,
    ).toContain('xp_booster.home_left_caps:{"left":3}');
  });

  it("folds to a ring per kind, with the dot while one is ready to start", async () => {
    const el = await mount();
    sendProfile([
      booster("x", 3, "active", 2),
      booster("k1", 3, "unused", 3, "caps"),
    ]);
    await el.updateComplete;
    const ring = el.querySelector("[data-home-xp-booster-expand]")!;
    expect(ring.querySelectorAll("[data-home-xp-booster-emblem]")).toHaveLength(
      2,
    );
    expect(ring.querySelector("[data-home-xp-booster-dot]")).not.toBeNull();
    sendProfile([
      booster("x", 3, "active", 2),
      booster("k1", 3, "active", 3, "caps"),
    ]);
    await el.updateComplete;
    expect(ring.querySelector("[data-home-xp-booster-dot]")).toBeNull();
  });

  it("leaves out a kind it doesn't know", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    const el = await mount();
    sendProfile([booster("g", 3, "unused", 3, "gold")]);
    await el.updateComplete;
    expect(el.querySelector("[data-home-xp-booster]")).toBeNull();
    sendProfile([
      booster("g", 3, "active", 3, "gold"),
      booster("a", 3, "unused"),
    ]);
    await el.updateComplete;
    expect(el.querySelectorAll("[data-home-xp-booster-row]")).toHaveLength(1);
    expect(el.textContent).toContain("xp_booster.home_status_ready");
  });

  it("the picker offers one tile per size, smallest first, and starts that size", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    activateBooster.mockResolvedValue({
      kind: "ok",
      boosters: [booster("b", 5, "active")],
    });
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    const tiles = [
      ...el.querySelectorAll<HTMLButtonElement>("[data-home-xp-booster-size]"),
    ];
    expect(tiles.map((t) => t.dataset.homeXpBoosterSize)).toEqual([
      "2",
      "5",
      "10",
    ]);
    tiles[1].click();
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-start]",
    )!.click();
    await settle(el);
    expect(activateBooster).toHaveBeenCalledWith("b");
    // The activation's own answer shows at once, the picker closes.
    expect(el.querySelector("[data-home-xp-booster-picker]")).toBeNull();
    expect(el.textContent).toContain("xp_booster.home_status_active");
  });

  it("says so when the activation fails, and nothing on a refusal", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    activateBooster.mockResolvedValueOnce({ kind: "error" });
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-start]",
    )!.click();
    await settle(el);
    expect(el.textContent).toContain("xp_booster.activate_failed");
    // A refusal whose refresh loads: the list is right, so no notice.
    activateBooster.mockResolvedValueOnce({ kind: "refused" });
    refreshBoosters.mockResolvedValueOnce({ kind: "loaded", boosters: READY });
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-start]",
    )!.click();
    await settle(el);
    expect(el.querySelector("[data-home-xp-booster-start]")).not.toBeNull();
    expect(el.textContent).not.toContain("xp_booster.activate_failed");
    expect(el.textContent).not.toContain("xp_booster.refresh_failed");
    expect(el.textContent).not.toContain("xp_booster.activate_signed_out");
  });

  it("shows the list its refresh loaded after a refusal", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    activateBooster.mockResolvedValue({ kind: "refused" });
    refreshBoosters.mockResolvedValue({
      kind: "loaded",
      boosters: [booster("a", 2, "active")],
    });
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-start]",
    )!.click();
    await settle(el);
    expect(el.textContent).toContain("xp_booster.home_status_active");
  });

  it("drops an answer for another account", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    activateBooster.mockResolvedValue({ kind: "stale" });
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-start]",
    )!.click();
    await settle(el);
    expect(refreshBoosters).not.toHaveBeenCalled();
    expect(el.textContent).toContain("xp_booster.home_status_ready");
    expect(el.textContent).not.toContain("xp_booster.activate_failed");
  });

  it("never renders the picker while folded", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-collapse]",
    )!.click();
    await el.updateComplete;
    expect(el.querySelector("[data-home-xp-booster-picker]")).toBeNull();
  });

  it("a press that moves under 5px is a click", async () => {
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    const ring = el.querySelector("[data-home-xp-booster-expand]")!;
    pointer("pointerdown", 1227, 683, ring);
    pointer("pointermove", 1230, 684, window);
    pointer("pointerup", 1230, 684, window);
    (ring as HTMLButtonElement).click();
    await el.updateComplete;
    expect(localStorage.getItem("xpBoosterCardPosition")).toBeNull();
    expect(localStorage.getItem("xpBoosterCardExpanded")).toBe("true");
  });

  it("a drag moves it and saves the spot, without opening it", async () => {
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    const ring = el.querySelector("[data-home-xp-booster-expand]")!;
    pointer("pointerdown", 1227, 683, ring);
    pointer("pointermove", 1100, 600, window);
    pointer("pointerup", 1100, 600, window);
    (ring as HTMLButtonElement).click();
    await el.updateComplete;
    expect(
      JSON.parse(localStorage.getItem("xpBoosterCardPosition")!),
    ).toMatchObject({
      side: "right",
    });
    expect(localStorage.getItem("xpBoosterCardExpanded")).toBeNull();
  });

  describe("with the footer", () => {
    let footer: HTMLElement;
    let top: number;

    const scrollTo = (y: number) => {
      top = y;
      window.dispatchEvent(new Event("scroll"));
    };
    const footerAway = () => scrollTo(HEIGHT + 50);
    const footerShown = () => scrollTo(HEIGHT - 100);
    const dragBy = (el: HTMLElement, dx: number, dy: number) => {
      pointer("pointerdown", 1200, 400, el);
      pointer("pointermove", 1200 + dx, 400 + dy, window);
      pointer("pointerup", 1200 + dx, 400 + dy, window);
    };
    const savedBottom = () =>
      JSON.parse(localStorage.getItem("xpBoosterCardPosition")!).bottom;

    beforeEach(() => {
      const wrapper = document.createElement("page-footer");
      footer = document.createElement("footer");
      wrapper.append(footer);
      document.body.append(wrapper);
      top = HEIGHT + 50;
      footer.getBoundingClientRect = () => new DOMRect(0, top, WIDTH, 100);
    });

    afterEach(() => {
      document.body.className = "";
    });

    async function card() {
      const el = await mount();
      sendProfile(READY);
      await el.updateComplete;
      return el;
    }

    it("rises above it as it scrolls into view, then goes back", async () => {
      const el = await card();
      expect(el.style.bottom).toBe("80px");
      footerShown();
      expect(el.style.bottom).toBe("108px");
      footerAway();
      expect(el.style.bottom).toBe("80px");

      dragBy(el, 0, 300);
      expect(el.style.bottom).toBe("8px");
      footerShown();
      expect(el.style.bottom).toBe("108px");
      footerAway();
      expect(el.style.bottom).toBe("8px");
    });

    it("moves when a theme's overhang comes with a body class", async () => {
      const el = await card();
      footerShown();
      footer.style.setProperty("--footer-overhang", "24px");
      document.body.classList.add("christmas-theme");
      await settle(el);
      expect(el.style.bottom).toBe("132px");
    });

    it("a drag along or onto it keeps the card's own lower spot", async () => {
      const el = await card();
      footerShown();
      // Sideways, with a little upwards drift.
      dragBy(el, -100, -3);
      expect(el.style.bottom).toBe("108px");
      expect(savedBottom()).toBe(80);
      dragBy(el, 0, 60);
      expect(el.style.bottom).toBe("108px");
      expect(savedBottom()).toBe(80);
      footerAway();
      expect(el.style.bottom).toBe("80px");
    });

    it("a drag clear of it, or down to it from above, saves where it lands", async () => {
      const el = await card();
      footerShown();
      dragBy(el, 0, -100);
      expect(savedBottom()).toBe(208);
      dragBy(el, 0, 300);
      expect(savedBottom()).toBe(108);
      footerAway();
      expect(el.style.bottom).toBe("108px");
    });
  });

  it("a drag ending off the card doesn't eat the next click", async () => {
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    const ring = el.querySelector("[data-home-xp-booster-expand]")!;
    pointer("pointerdown", 1227, 683, ring);
    pointer("pointermove", 1000, 500, window);
    pointer("pointerup", 1000, 500, window);
    // The click from that pointerup lands elsewhere; the next one is real.
    await new Promise((r) => setTimeout(r, 0));
    (
      el.querySelector("[data-home-xp-booster-expand]") as HTMLButtonElement
    ).click();
    await el.updateComplete;
    expect(localStorage.getItem("xpBoosterCardExpanded")).toBe("true");
  });

  it("draws mirrored on the left half and flips once when crossing", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    const card = el.querySelector("[data-home-xp-booster]")!;
    pointer("pointerdown", 1227, 683, card);
    for (let x = 1200; x >= 200; x -= 100)
      pointer("pointermove", x, 683, window);
    pointer("pointerup", 200, 683, window);
    await settle(el);
    expect(el.querySelector(".flex-row-reverse")).not.toBeNull();
    expect(el.style.right).toBe("auto");
    expect(animate).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(localStorage.getItem("xpBoosterCardPosition")!).side,
    ).toBe("left");
  });

  it("skips the flip under reduced motion", async () => {
    reducedMotion = true;
    localStorage.setItem("xpBoosterCardExpanded", "true");
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    const card = el.querySelector("[data-home-xp-booster]")!;
    pointer("pointerdown", 1227, 683, card);
    pointer("pointermove", 200, 683, window);
    pointer("pointerup", 200, 683, window);
    await settle(el);
    expect(el.querySelector(".flex-row-reverse")).not.toBeNull();
    expect(animate).not.toHaveBeenCalled();
  });

  it("flips for a player who turned motion back on, whatever the system says", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: query.includes("min-width: 640px") ? wide : true,
      })),
    );
    localStorage.setItem("xpBoosterCardExpanded", "true");
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    const card = el.querySelector("[data-home-xp-booster]")!;
    pointer("pointerdown", 1227, 683, card);
    pointer("pointermove", 200, 683, window);
    pointer("pointerup", 200, 683, window);
    await settle(el);
    expect(animate).toHaveBeenCalledTimes(1);
  });

  it("is never mirrored or placed by hand on phones", async () => {
    wide = false;
    localStorage.setItem(
      "xpBoosterCardPosition",
      JSON.stringify({ side: "left", x: 20, bottom: 100 }),
    );
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    expect(el.querySelector(".flex-row-reverse")).toBeNull();
    expect(el.style.left).toBe("");
    expect(el.style.right).toBe("");
    // The card itself is rendered; the breakpoint classes (sm:hidden on the
    // card, hidden sm:block on the ring) keep it open on phones.
    expect(el.querySelector("[data-home-xp-booster]")).not.toBeNull();
  });

  it("hides in the corner and shows the column copy while an ad covers it, and comes back", async () => {
    vi.useFakeTimers({ toFake: ["setInterval"] });
    const el = await mount();
    const column = await mount("column");
    sendProfile(READY);
    await el.updateComplete;
    await column.updateComplete;
    expect(column.childElementCount).toBe(0);

    const ad = document.createElement("div");
    ad.id = "pw-oop-right_rail";
    const img = document.createElement("img");
    img.getBoundingClientRect = () => new DOMRect(1119, 100, 160, 600);
    ad.appendChild(img);
    document.body.appendChild(ad);
    vi.advanceTimersByTime(1000);
    await el.updateComplete;
    await column.updateComplete;
    expect(el.style.visibility).toBe("hidden");
    expect(column.querySelector("[data-home-xp-booster]")).not.toBeNull();
    // In the page it's always open, with no fold button.
    expect(column.querySelector("[data-home-xp-booster-collapse]")).toBeNull();

    ad.remove();
    vi.advanceTimersByTime(1000);
    await el.updateComplete;
    await column.updateComplete;
    expect(el.style.visibility).toBe("");
    expect(column.childElementCount).toBe(0);
  });

  it("gives both cards the list an activation returned when the refresh after it fails", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    activateBooster.mockResolvedValue({
      kind: "ok",
      boosters: [booster("a", 2, "active"), ...READY.slice(1)],
    });
    refreshBoosters.mockResolvedValue({ kind: "failed" });
    const el = await mount();
    const column = await mount("column");
    sendProfile(READY);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-start]",
    )!.click();
    await settle(el);
    // An ad covers the corner: the stand-in shows it running, not ready.
    setPlacement("column");
    await column.updateComplete;
    expect(column.querySelector("[data-home-xp-booster]")).not.toBeNull();
    expect(column.querySelector("[data-home-xp-booster-activate]")).toBeNull();
  });

  it("keeps the other kind's picker shut while an activation is pending", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    let fail!: () => void;
    activateBooster.mockReturnValue(
      new Promise((resolve) => {
        fail = () => resolve({ kind: "error" });
      }),
    );
    const el = await mount();
    sendProfile([...READY, { ...booster("caps", 3, "unused"), kind: "caps" }]);
    await el.updateComplete;
    const activate = (kind: string) =>
      el.querySelector<HTMLButtonElement>(
        `[data-home-xp-booster-activate="${kind}"]`,
      )!;
    const open = () =>
      el
        .querySelector("[data-home-xp-booster-picker]")
        ?.getAttribute("data-home-xp-booster-picker");
    activate("xp").click();
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-start]",
    )!.click();
    await el.updateComplete;
    expect(activate("caps").disabled).toBe(true);
    activate("caps").click();
    await el.updateComplete;
    expect(open()).toBe("xp");
    // The failure shows where it happened; then the kinds switch again.
    fail();
    await settle(el);
    expect(open()).toBe("xp");
    expect(el.textContent).toContain("xp_booster.activate_failed");
    activate("caps").click();
    await el.updateComplete;
    expect(open()).toBe("caps");
  });

  it("ignores ads in a desktop shell", async () => {
    (window as { openfrontDesktop?: unknown }).openfrontDesktop = { steam: {} };
    vi.useFakeTimers({ toFake: ["setInterval"] });
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    const ad = document.createElement("div");
    ad.id = "pw-oop-right_rail";
    const img = document.createElement("img");
    img.getBoundingClientRect = () => new DOMRect(1119, 100, 160, 600);
    ad.appendChild(img);
    document.body.appendChild(ad);
    vi.advanceTimersByTime(3000);
    await el.updateComplete;
    expect(el.style.visibility).toBe("");
  });

  it("opens the picker on a phone that never opened the card on a wide screen", async () => {
    wide = false;
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    expect(el.querySelector("[data-home-xp-booster-picker]")).not.toBeNull();
  });

  // The open card, 100px tall, with its top at `top` in a `height` window.
  async function openPickerAt(top: number, height: number) {
    vi.stubGlobal("innerHeight", height);
    localStorage.setItem("xpBoosterCardExpanded", "true");
    const el = await mount();
    const at = (y: number) => {
      el.getBoundingClientRect = () => new DOMRect(900, y, 320, 100);
    };
    at(top);
    sendProfile(READY);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    const picker = () =>
      el.querySelector<HTMLElement>("[data-home-xp-booster-picker]")!;
    return { el, at, picker };
  }

  it("opens the picker above the card when it fits there", async () => {
    // More room below (400px), but above is enough.
    const { picker } = await openPickerAt(300, 800);
    expect(picker().className).toContain("bottom-full");
  });

  it("opens the picker on the side with more room, capped and scrolling, in a short window", async () => {
    // 360px tall, the card 80px off the bottom: 180px above, 80px below.
    const { picker } = await openPickerAt(180, 360);
    expect(picker().className).toContain("bottom-full");
    expect(picker().className).toContain("overflow-y-auto");
    // 8px between it and the card, 8px inside the window.
    expect(picker().style.maxHeight).toBe("164px");
  });

  it("opens the picker below the card when there's more room there", async () => {
    const { picker } = await openPickerAt(40, 360);
    expect(picker().className).toContain("top-full");
    expect(picker().style.maxHeight).toBe("204px");
  });

  it("places an open picker again when the window changes size", async () => {
    const { el, at, picker } = await openPickerAt(620, 800);
    expect(picker().style.maxHeight).toBe("604px");
    vi.stubGlobal("innerHeight", 360);
    at(180);
    window.dispatchEvent(new Event("resize"));
    await el.updateComplete;
    expect(picker().style.maxHeight).toBe("164px");
  });

  it("refreshes after an activation error, keeping the error while that booster is unused", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    activateBooster.mockResolvedValue({ kind: "error" });
    refreshBoosters.mockResolvedValue({ kind: "loaded", boosters: READY });
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-start]",
    )!.click();
    await settle(el);
    expect(refreshBoosters).toHaveBeenCalled();
    // The refresh's own broadcast arrives with the booster still unused.
    sendProfile(READY);
    await el.updateComplete;
    expect(el.textContent).toContain("xp_booster.activate_failed");
    // A profile with it running clears the error.
    sendProfile([booster("a", 2, "active"), ...READY.slice(1)]);
    await el.updateComplete;
    expect(el.textContent).not.toContain("xp_booster.activate_failed");
  });

  it("keeps quiet when a newer profile arrived before a refusal's refresh failed", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    activateBooster.mockResolvedValue({ kind: "refused" });
    let failRefresh!: () => void;
    refreshBoosters.mockReturnValue(
      new Promise((resolve) => {
        failRefresh = () => resolve({ kind: "failed" });
      }),
    );
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-start]",
    )!.click();
    await settle(el);
    // Another broadcast (Inventory, the lobby pill) brings the right list.
    sendProfile([booster("a", 2, "active"), ...READY.slice(1)]);
    failRefresh();
    await settle(el);
    // The broadcast closed the picker, so the notice can't be seen either
    // way; it must not be left set behind the newer list.
    expect((el as unknown as { failed: unknown }).failed).toBeNull();
  });

  it("keeps a profile that arrived while the activation ran", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    let answer!: () => void;
    activateBooster.mockReturnValue(
      new Promise((resolve) => {
        answer = () =>
          resolve({ kind: "ok", boosters: [booster("a", 2, "active", 2)] });
      }),
    );
    refreshBoosters.mockResolvedValue({ kind: "failed" });
    const el = await mount();
    const column = await mount("column");
    sendProfile(READY);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-start]",
    )!.click();
    // Newer than the answer: a match has already used a charge.
    const newer = [booster("a", 2, "active", 1)];
    sendProfile(newer);
    answer();
    await settle(el);
    for (const card of [el, column]) {
      expect((card as unknown as { boosters: unknown }).boosters).toBe(newer);
    }
  });

  it("keeps the activation's answer over a profile from before it", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    let answer!: () => void;
    activateBooster.mockReturnValue(
      new Promise((resolve) => {
        answer = () =>
          resolve({ kind: "ok", boosters: [booster("a", 2, "active")] });
      }),
    );
    refreshBoosters.mockResolvedValue({ kind: "failed" });
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-start]",
    )!.click();
    // Asked for before the activation went through: still unused.
    sendProfile([...READY]);
    answer();
    await settle(el);
    expect(el.querySelector("[data-home-xp-booster-activate]")).toBeNull();
  });

  it("says so when a refusal's refresh fails", async () => {
    localStorage.setItem("xpBoosterCardExpanded", "true");
    activateBooster.mockResolvedValue({ kind: "refused" });
    refreshBoosters.mockResolvedValue({ kind: "failed" });
    const el = await mount();
    sendProfile(READY);
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-activate]",
    )!.click();
    await el.updateComplete;
    el.querySelector<HTMLButtonElement>(
      "[data-home-xp-booster-start]",
    )!.click();
    await settle(el);
    expect(el.textContent).toContain("xp_booster.refresh_failed");
  });
});
