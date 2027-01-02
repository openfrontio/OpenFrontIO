import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameHealthIndicators } from "../../src/client/hud/layers/GameHealthIndicators";

vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string) => key,
}));

describe("GameHealthIndicators", () => {
  let element: GameHealthIndicators;
  let playerInfo: HTMLElement;
  let sidebar: HTMLElement;
  let rightHud: HTMLElement;
  let bottomHud: HTMLElement;

  beforeEach(async () => {
    playerInfo = document.createElement("player-info-overlay");
    document.body.appendChild(playerInfo);
    sidebar = document.createElement("game-left-sidebar");
    document.body.appendChild(sidebar);
    rightHud = document.createElement("div");
    rightHud.id = "game-right-hud";
    rightHud.innerHTML =
      "<game-right-sidebar><doomsday-clock-panel></doomsday-clock-panel><overtime-panel></overtime-panel></game-right-sidebar><replay-panel></replay-panel>";
    document.body.appendChild(rightHud);
    bottomHud = document.createElement("div");
    bottomHud.id = "game-bottom-hud";
    document.body.appendChild(bottomHud);
    element = new GameHealthIndicators();
    document.body.appendChild(element);
    await element.updateComplete;
  });

  afterEach(() => {
    element.remove();
    playerInfo.remove();
    sidebar.remove();
    rightHud.remove();
    bottomHud.remove();
    vi.restoreAllMocks();
  });

  const button = (key: string) =>
    element.shadowRoot!.querySelector<HTMLButtonElement>(
      `[data-warning="${key}"]`,
    )!;
  const tooltip = () =>
    element.shadowRoot!.querySelector<HTMLElement>('[role="tooltip"]');

  function expectTopHudOffsets(value: string): void {
    for (const panel of [playerInfo, rightHud]) {
      expect(panel.style.getPropertyValue("--game-health-offset")).toBe(value);
    }
  }

  async function warn() {
    element.status = {
      highLatency: true,
      connectionUnstable: true,
      performance: true,
    };
    await element.updateComplete;
  }

  it("shows no buttons or tooltip until a problem is detected", () => {
    expect(element.shadowRoot!.querySelectorAll("button")).toHaveLength(0);
    expect(tooltip()).toBeNull();
  });

  it("shows each warning independently with accessible translated labels", async () => {
    await warn();
    expect(element.shadowRoot!.querySelectorAll("button")).toHaveLength(3);
    expect(button("highLatency").getAttribute("aria-label")).toBe(
      "game_health.high_latency",
    );
    expect(button("connectionUnstable").getAttribute("aria-label")).toBe(
      "game_health.connection_unstable",
    );
    expect(button("performance").getAttribute("aria-label")).toBe(
      "game_health.performance",
    );
    // Pass-through HUD controls forward pointerdown to the map. These must
    // remain regular UI controls so tapping a warning never issues an action.
    expect(
      element.shadowRoot!.querySelector("[data-game-input-pass-through]"),
    ).toBeNull();
  });

  it("opens and closes explanatory text by tapping on mobile", async () => {
    await warn();
    button("highLatency").click();
    await element.updateComplete;
    expect(tooltip()?.textContent).toContain(
      "game_health.high_latency_description",
    );
    expect(button("highLatency").getAttribute("aria-describedby")).toBe(
      tooltip()?.id,
    );
    button("highLatency").click();
    await element.updateComplete;
    expect(tooltip()).toBeNull();
  });

  it("supports keyboard focus, Escape, and pointer hover", async () => {
    await warn();
    button("performance").focus();
    await element.updateComplete;
    expect(tooltip()?.textContent).toContain(
      "game_health.performance_description",
    );
    button("performance").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape" }),
    );
    await element.updateComplete;
    expect(tooltip()).toBeNull();
    button("connectionUnstable").dispatchEvent(new Event("mouseenter"));
    await element.updateComplete;
    expect(tooltip()?.textContent).toContain(
      "game_health.connection_unstable_description",
    );
    button("connectionUnstable").dispatchEvent(new Event("mouseleave"));
    await element.updateComplete;
    expect(tooltip()).toBeNull();
  });

  it("removes resolved warnings and clears stale explanations between games", async () => {
    await warn();
    button("highLatency").click();
    element.status = {
      highLatency: false,
      connectionUnstable: true,
      performance: false,
    };
    await element.updateComplete;
    expect(tooltip()).toBeNull();
    expect(element.shadowRoot!.querySelectorAll("button")).toHaveLength(1);
    element.clear();
    await element.updateComplete;
    await warn();
    expect(tooltip()).toBeNull();
  });

  it("positions warnings below overlapping top HUD menus and reserves room only on bottomHud", async () => {
    const card = document.createElement("div");
    playerInfo.appendChild(card);
    const centerX = window.innerWidth / 2;
    vi.spyOn(card, "getBoundingClientRect").mockReturnValue(
      new DOMRect(centerX - 150, 0, 300, 56),
    );
    // Side panels that do not overlap center should not affect icon position.
    vi.spyOn(sidebar, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 120, 400),
    );
    vi.spyOn(rightHud, "getBoundingClientRect").mockReturnValue(
      new DOMRect(window.innerWidth - 120, 0, 120, 200),
    );
    const indicatorBounds = vi.spyOn(element, "getBoundingClientRect");
    indicatorBounds.mockReturnValue(new DOMRect(centerX - 68, 64, 136, 44));

    expectTopHudOffsets("");
    expect(bottomHud.style.getPropertyValue("--game-health-offset")).toBe("");
    await warn();
    // Top HUD menus are never shifted down; bottomHud reserves room below the badge.
    expectTopHudOffsets("");
    expect(element.style.getPropertyValue("--game-health-top")).toBe("64px");
    expect(bottomHud.style.getPropertyValue("--game-health-offset")).toBe(
      "calc(116px / var(--hud-zoom, 1))",
    );

    // Opening a tooltip expands the reserved room on bottomHud.
    button("highLatency").click();
    await element.updateComplete;
    vi.spyOn(tooltip()!, "getBoundingClientRect").mockReturnValue(
      new DOMRect(centerX - 142, 114, 284, 72),
    );
    window.dispatchEvent(new Event("resize"));
    expect(bottomHud.style.getPropertyValue("--game-health-offset")).toBe(
      "calc(194px / var(--hud-zoom, 1))",
    );
    button("highLatency").click();
    await element.updateComplete;

    // Hiding the player card returns the indicator to the default top edge.
    card.innerHTML = '<div class="hud-panel invisible"></div>';
    window.dispatchEvent(new Event("resize"));
    expect(element.style.getPropertyValue("--game-health-top")).toBe("");

    // Tall open portrait leaderboard aside never gets --game-health-offset,
    // moves the warning badge below it so z-900 never covers the badge, and
    // does not push #game-bottom-hud down to follow the aside's height.
    const aside = document.createElement("aside");
    sidebar.appendChild(aside);
    vi.spyOn(aside, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, centerX + 100, 600),
    );
    window.dispatchEvent(new Event("resize"));
    expect(element.style.getPropertyValue("--game-health-top")).toBe("608px");
    expect(sidebar.style.getPropertyValue("--game-health-offset")).toBe("");
    // Badge height is 44px anchored at default top 8px (bottom 52px + 8px gap = 60px).
    expect(bottomHud.style.getPropertyValue("--game-health-offset")).toBe(
      "calc(60px / var(--hud-zoom, 1))",
    );
    aside.remove();

    // Showing the card again moves the indicator back below it, and HUD scale changes recalculate placement.
    card.innerHTML = '<div class="hud-panel"></div>';
    document.documentElement.style.setProperty("--hud-scale", "1.25");
    await Promise.resolve();
    expect(element.style.getPropertyValue("--game-health-top")).toBe("64px");

    element.clear();
    await element.updateComplete;
    expect(element.style.getPropertyValue("--game-health-top")).toBe("");
    expect(sidebar.style.getPropertyValue("--game-health-offset")).toBe("");
    expect(bottomHud.style.getPropertyValue("--game-health-offset")).toBe("");
    expectTopHudOffsets("");
  });

  it("updates indicator position on resize and clears it on game teardown", async () => {
    const card = document.createElement("div");
    playerInfo.appendChild(card);
    const centerX = window.innerWidth / 2;
    const bounds = vi.spyOn(card, "getBoundingClientRect");
    bounds.mockReturnValue(new DOMRect(centerX - 150, 0, 300, 56));
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
      new DOMRect(centerX - 68, 64, 136, 44),
    );
    await warn();
    expect(element.style.getPropertyValue("--game-health-top")).toBe("64px");

    bounds.mockReturnValue(new DOMRect(centerX - 150, 0, 300, 92));
    window.dispatchEvent(new Event("resize"));
    expect(element.style.getPropertyValue("--game-health-top")).toBe("100px");

    element.remove();
    expect(element.style.getPropertyValue("--game-health-top")).toBe("");
    expect(bottomHud.style.getPropertyValue("--game-health-offset")).toBe("");
    window.dispatchEvent(new Event("resize"));
    expect(element.style.getPropertyValue("--game-health-top")).toBe("");
    expect(bottomHud.style.getPropertyValue("--game-health-offset")).toBe("");
  });
});
