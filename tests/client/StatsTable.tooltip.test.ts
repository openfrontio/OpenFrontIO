import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Utils", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/Utils")>();
  return {
    ...actual,
    translateText: (key: string): string => key,
  };
});

import { PlayerStats } from "../../src/client/hud/layers/PlayerStats";
import type { GameView } from "../../src/client/view";

function mousePointerEvent(
  type: string,
  options: { bubbles?: boolean } = {},
): Event {
  const event = new Event(type, options);
  Object.defineProperty(event, "pointerType", { value: "mouse" });
  return event;
}

async function mountTable(): Promise<PlayerStats> {
  const table = new PlayerStats();
  table.game = {
    myPlayer: () => null,
    playerViews: () => [],
    ticks: () => 1,
    numLandTiles: () => 100,
  } as unknown as GameView;
  table.visible = true;
  document.body.appendChild(table);
  await table.updateComplete;
  return table;
}

describe("StatsTable column tooltip dismissal", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("dismisses mouse tooltip on document pointermove outside header, pointercancel, and window blur", async () => {
    const table = await mountTable();
    const header = table.querySelector<HTMLElement>(
      '[role="columnheader"][data-column="gold"]',
    )!;
    expect(header).not.toBeNull();

    header.dispatchEvent(mousePointerEvent("pointerenter"));
    await table.updateComplete;
    expect(document.querySelector("[data-column-tooltip]")).not.toBeNull();

    // Moving mouse elsewhere in the document dismisses even if pointerleave was missed.
    document.body.dispatchEvent(
      mousePointerEvent("pointermove", { bubbles: true }),
    );
    await table.updateComplete;
    expect(document.querySelector("[data-column-tooltip]")).toBeNull();

    // pointercancel on the header also dismisses.
    header.dispatchEvent(mousePointerEvent("pointerenter"));
    await table.updateComplete;
    expect(document.querySelector("[data-column-tooltip]")).not.toBeNull();
    header.dispatchEvent(mousePointerEvent("pointercancel"));
    await table.updateComplete;
    expect(document.querySelector("[data-column-tooltip]")).toBeNull();

    // window blur dismisses.
    header.dispatchEvent(mousePointerEvent("pointerenter"));
    await table.updateComplete;
    expect(document.querySelector("[data-column-tooltip]")).not.toBeNull();
    window.dispatchEvent(new Event("blur"));
    await table.updateComplete;
    expect(document.querySelector("[data-column-tooltip]")).toBeNull();
  });

  it("keeps keyboard-focused tooltip open on document mouse pointermove", async () => {
    const table = await mountTable();
    const header = table.querySelector<HTMLElement>(
      '[role="columnheader"][data-column="gold"]',
    )!;
    const button = header.querySelector<HTMLButtonElement>("button")!;
    const origMatches = button.matches.bind(button);
    vi.spyOn(button, "matches").mockImplementation((selector: string) =>
      selector === ":focus-visible" ? true : origMatches(selector),
    );

    button.dispatchEvent(new FocusEvent("focus"));
    await table.updateComplete;
    expect(document.querySelector("[data-column-tooltip]")).not.toBeNull();

    document.body.dispatchEvent(
      mousePointerEvent("pointermove", { bubbles: true }),
    );
    await table.updateComplete;
    expect(document.querySelector("[data-column-tooltip]")).not.toBeNull();
  });

  it("removes its document and window listeners and clears the tooltip when disconnected", async () => {
    const table = await mountTable();
    const header = table.querySelector<HTMLElement>(
      '[role="columnheader"][data-column="gold"]',
    )!;
    header.dispatchEvent(mousePointerEvent("pointerenter"));
    await table.updateComplete;
    expect(document.querySelector("[data-column-tooltip]")).not.toBeNull();

    const docRemove = vi.spyOn(document, "removeEventListener");
    const winRemove = vi.spyOn(window, "removeEventListener");
    table.remove();

    expect(docRemove).toHaveBeenCalledWith(
      "pointermove",
      expect.any(Function),
      undefined,
    );
    expect(winRemove).toHaveBeenCalledWith(
      "blur",
      expect.any(Function),
      undefined,
    );
    await table.updateComplete;
    expect(document.querySelector("[data-column-tooltip]")).toBeNull();
    expect((table as unknown as { tip: unknown }).tip).toBeNull();
    docRemove.mockRestore();
    winRemove.mockRestore();
  });
});
