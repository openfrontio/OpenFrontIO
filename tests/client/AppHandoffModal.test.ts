import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openAndroidAppMock = vi.hoisted(() => vi.fn());
vi.mock("../../src/client/AppHandoff", () => ({
  openAndroidApp: openAndroidAppMock,
}));
vi.mock("../../src/client/Utils", () => ({
  translateText: vi.fn((key: string) => key),
}));

import "../../src/client/AppHandoffModal";
import type { AppHandoffModal } from "../../src/client/AppHandoffModal";

const LOBBY = "aB3xY9zQ12";
const APP = { packageName: "io.openfront.android", siteHost: "openfront.io" };

async function mount(): Promise<AppHandoffModal> {
  const modal = document.createElement("app-handoff-modal") as AppHandoffModal;
  document.body.appendChild(modal);
  await modal.updateComplete;
  return modal;
}

function click(modal: AppHandoffModal, selector: string): void {
  modal.querySelector<HTMLElement>(selector)!.click();
}

describe("AppHandoffModal", () => {
  let modal: AppHandoffModal;
  let replaceState: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    openAndroidAppMock.mockClear();
    replaceState = vi.spyOn(history, "replaceState");
    modal = await mount();
  });

  afterEach(() => {
    modal.remove();
    replaceState.mockRestore();
  });

  it("asks before opening anything", async () => {
    modal.offer(LOBBY, APP, vi.fn());
    await modal.updateComplete;
    expect(modal.isOpen()).toBe(true);
    expect(openAndroidAppMock).not.toHaveBeenCalled();
  });

  it("opens the app on request, and again on retry", async () => {
    const resume = vi.fn();
    modal.offer(LOBBY, APP, resume);
    await modal.updateComplete;
    click(modal, ".app-handoff-app-btn");
    await modal.updateComplete;
    click(modal, ".app-handoff-app-btn");
    expect(openAndroidAppMock).toHaveBeenCalledTimes(2);
    expect(openAndroidAppMock).toHaveBeenCalledWith(APP);
    expect(resume).not.toHaveBeenCalled();
    expect(modal.isOpen()).toBe(true);
  });

  it("resumes the browser join without touching the lobby URL", async () => {
    const resume = vi.fn();
    modal.offer(LOBBY, APP, resume);
    await modal.updateComplete;
    click(modal, ".app-handoff-browser-btn");
    expect(resume).toHaveBeenCalledTimes(1);
    expect(modal.isOpen()).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("drops the lobby URL when dismissed without a choice", async () => {
    const resume = vi.fn();
    history.pushState(null, "", `/w0/game/${LOBBY}`);
    replaceState.mockClear();
    modal.offer(LOBBY, APP, resume);
    await modal.updateComplete;
    modal.close();
    expect(resume).not.toHaveBeenCalled();
    expect(replaceState).toHaveBeenCalledWith(null, "", "/");
  });

  it("closes when the player navigates away from the lobby", async () => {
    const resume = vi.fn();
    history.pushState(null, "", `/w0/game/${LOBBY}`);
    modal.offer(LOBBY, APP, resume);
    await modal.updateComplete;
    history.pushState(null, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(modal.isOpen()).toBe(false);
    expect(resume).not.toHaveBeenCalled();
    expect(openAndroidAppMock).not.toHaveBeenCalled();
  });
});
