// @vitest-environment jsdom
import en from "../resources/lang/en.json";
import { CosmeticInfo } from "../src/client/components/CosmeticInfo";

// The generative-AI line in a cosmetic's info bubble, beside the artist credit.
//
// The artist answers the question on their submission; staff carry that answer over when they add
// the cosmetic. Three states reach the client, and each says what it is: the artist said yes, the
// artist said no, or nobody asked (the whole catalogue, before the question existed). "Unknown"
// only shows beside an artist credit — under a pack or a subscription it would be noise.
//
// With no language loaded, translateText returns the key it was given — so the key itself is what
// these assertions look for, and the English strings are checked once, below.
const AI_KEY = "cosmetics.ai_label";
const NO_AI_KEY = "cosmetics.ai_none_label";
const UNKNOWN_KEY = "cosmetics.ai_unknown_label";

/** Renders a `<cosmetic-info>` with the given properties and waits for its first update. */
async function renderInfo(
  props: Partial<Pick<CosmeticInfo, "artist" | "aiDisclosed" | "rarity">>,
): Promise<CosmeticInfo> {
  const el = new CosmeticInfo();
  Object.assign(el, props);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

describe("CosmeticInfo — generative AI", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("says so when the artist declared generative AI", async () => {
    const el = await renderInfo({ artist: "jiizk", aiDisclosed: true });
    expect(el.textContent).toContain(AI_KEY);
    expect(el.textContent).not.toContain(NO_AI_KEY);
    // Beside the credit, not instead of it.
    expect(el.textContent).toContain("jiizk");
  });

  it("says no AI was used when the artist declared none", async () => {
    const el = await renderInfo({ artist: "jiizk", aiDisclosed: false });
    expect(el.textContent).toContain(NO_AI_KEY);
    expect(el.textContent).not.toContain(UNKNOWN_KEY);
  });

  it("says unknown when nobody asked the credited artist", async () => {
    const el = await renderInfo({ artist: "jiizk" });
    expect(el.textContent).toContain(UNKNOWN_KEY);
    expect(el.textContent).not.toContain(NO_AI_KEY);
  });

  it("says nothing about AI when there is no artist and nobody asked", async () => {
    const el = await renderInfo({ rarity: "rare" });
    expect(el.textContent).not.toContain(UNKNOWN_KEY);
    expect(el.textContent).not.toContain(AI_KEY);
  });

  it("does not open a bubble for the flag alone", async () => {
    // aiDisclosed is not one of the fields that makes an otherwise-empty bubble worth rendering:
    // a "?" that opens onto a single AI line and nothing else is noise.
    const el = await renderInfo({ aiDisclosed: true });
    expect(el.textContent?.trim()).toBe("");
  });

  it("has English strings to show", () => {
    expect(en.cosmetics.ai_label).toBeTruthy();
    expect(en.cosmetics.ai_none_label).toBeTruthy();
    expect(en.cosmetics.ai_unknown_label).toBeTruthy();
  });

  it("toggles open on ? click and closes on second ? click or tooltip click without bubbling", async () => {
    const parentClicks: number[] = [];
    const host = document.createElement("div");
    host.addEventListener("click", () => parentClicks.push(1));
    document.body.appendChild(host);

    const el = new CosmeticInfo();
    el.rarity = "rare";
    host.appendChild(el);
    await el.updateComplete;

    const btn = el.querySelector<HTMLButtonElement>("button")!;
    const tooltip = el.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(tooltip.classList.contains("hidden")).toBe(true);

    btn.click();
    await el.updateComplete;
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(tooltip.classList.contains("pointer-events-auto")).toBe(true);
    expect(tooltip.classList.contains("flex")).toBe(true);

    // Tapping the tooltip itself closes it without bubbling to the card behind it.
    tooltip.click();
    await el.updateComplete;
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(tooltip.classList.contains("hidden")).toBe(true);
    expect(parentClicks).toHaveLength(0);

    // Second tap on ? toggles open then closed.
    btn.click();
    await el.updateComplete;
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    btn.click();
    await el.updateComplete;
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(parentClicks).toHaveLength(0);
  });

  it("closes an open tooltip when another card's ? button is clicked", async () => {
    const first = await renderInfo({ rarity: "rare" });
    const second = await renderInfo({ rarity: "epic" });

    const firstBtn = first.querySelector<HTMLButtonElement>("button")!;
    const secondBtn = second.querySelector<HTMLButtonElement>("button")!;

    firstBtn.click();
    await first.updateComplete;
    expect(firstBtn.getAttribute("aria-expanded")).toBe("true");

    secondBtn.click();
    await first.updateComplete;
    await second.updateComplete;
    expect(firstBtn.getAttribute("aria-expanded")).toBe("false");
    expect(secondBtn.getAttribute("aria-expanded")).toBe("true");
  });

  it("suppresses hover and focus reveal after explicit dismissal until pointer leaves", async () => {
    const el = await renderInfo({ rarity: "rare" });
    const wrapper = el.querySelector<HTMLElement>("[data-cosmetic-info]")!;
    const btn = el.querySelector<HTMLButtonElement>("button")!;
    const tooltip = el.querySelector<HTMLElement>('[role="tooltip"]')!;

    btn.click();
    await el.updateComplete;
    btn.click();
    await el.updateComplete;

    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(tooltip.className).not.toContain(
      "pointer-fine:group-hover/cosmetic-info:flex",
    );
    expect(tooltip.className).not.toContain(
      "pointer-fine:group-focus-within/cosmetic-info:flex",
    );

    wrapper.dispatchEvent(new Event("pointerleave"));
    await el.updateComplete;
    expect(tooltip.className).toContain(
      "pointer-fine:group-hover/cosmetic-info:flex",
    );
    expect(tooltip.className).toContain(
      "pointer-fine:group-focus-within/cosmetic-info:flex",
    );
  });

  it("syncs aria-expanded with focus on fine-pointer devices and closes on focusout without blurring button", async () => {
    const origMatchMedia = window.matchMedia;
    let isFine = true;
    const changeListeners = new Set<(e: MediaQueryListEvent) => void>();
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: () => ({
        get matches() {
          return isFine;
        },
        addEventListener: (
          _type: string,
          fn: (e: MediaQueryListEvent) => void,
        ) => changeListeners.add(fn),
        removeEventListener: (
          _type: string,
          fn: (e: MediaQueryListEvent) => void,
        ) => changeListeners.delete(fn),
      }),
    });

    try {
      const el = await renderInfo({ rarity: "rare" });
      const wrapper = el.querySelector<HTMLElement>("[data-cosmetic-info]")!;
      const btn = el.querySelector<HTMLButtonElement>("button")!;
      const tooltip = el.querySelector<HTMLElement>('[role="tooltip"]')!;

      expect(tooltip.className).toContain(
        "pointer-fine:group-focus-within/cosmetic-info:pointer-events-auto",
      );

      btn.focus();
      wrapper.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      await el.updateComplete;
      expect(btn.getAttribute("aria-expanded")).toBe("true");

      // Keyboard activation (detail === 0) closes a focus-shown tooltip on the first press.
      btn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      await el.updateComplete;
      expect(btn.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(btn);

      // Moving the pointer away while still focused keeps the tooltip dismissed.
      wrapper.dispatchEvent(new Event("pointerleave"));
      await el.updateComplete;
      expect(btn.getAttribute("aria-expanded")).toBe("false");
      expect(tooltip.className).not.toContain(
        "pointer-fine:group-focus-within/cosmetic-info:flex",
      );

      // Re-open with keyboard, then tabbing away clears open and focused state.
      btn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      await el.updateComplete;
      expect(btn.getAttribute("aria-expanded")).toBe("true");
      wrapper.dispatchEvent(
        new FocusEvent("focusout", { relatedTarget: null }),
      );
      await el.updateComplete;
      expect(btn.getAttribute("aria-expanded")).toBe("false");

      // Media query change updates aria-expanded reactively while focused.
      wrapper.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      await el.updateComplete;
      expect(btn.getAttribute("aria-expanded")).toBe("true");
      isFine = false;
      changeListeners.forEach((fn) =>
        fn({ matches: false } as MediaQueryListEvent),
      );
      await el.updateComplete;
      expect(btn.getAttribute("aria-expanded")).toBe("false");
      btn.click();
      await el.updateComplete;
      expect(btn.getAttribute("aria-expanded")).toBe("true");
    } finally {
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: origMatchMedia,
      });
    }
  });
});
