import { html, type ReactiveControllerHost, render } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Utils", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/Utils")>();
  return {
    ...actual,
    translateText: (key: string): string => key,
  };
});

import "../../src/client/components/CopyButton";
import { GameStartAlertController } from "../../src/client/components/GameStartAlertController";
import { modalHeader } from "../../src/client/components/ui/ModalHeader";

describe("lobby modalHeader and CopyButton layout", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("gives modalHeader left group min-w-fit max-w-full so rightContent wraps instead of overlapping", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    render(
      modalHeader({
        titleContent: html`<span>Join Lobby</span>`,
        onBack: () => {},
        rightContent: html`<copy-button lobby-id="abcd1234"></copy-button>`,
      }),
      host,
    );

    const wrapper = host.firstElementChild as HTMLElement;
    const leftGroup = wrapper.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain("flex-wrap");
    expect(leftGroup.className).toContain("min-w-fit");
    expect(leftGroup.className).toContain("max-w-full");
  });

  it("prevents CopyButton icon buttons and GameStartAlertController bell from shrinking", async () => {
    const copy = document.createElement("copy-button") as HTMLElement & {
      lobbyId: string;
      updateComplete: Promise<unknown>;
    };
    copy.lobbyId = "abcd1234";
    document.body.appendChild(copy);
    await copy.updateComplete;

    const buttons = Array.from(copy.querySelectorAll("button"));
    expect(buttons).toHaveLength(3);
    expect(buttons[0].className).toContain("shrink-0");
    expect(buttons[1].className).toContain("min-w-0");
    expect(buttons[1].className).toContain("flex-1");
    expect(buttons[2].className).toContain("shrink-0");

    const fakeHost: ReactiveControllerHost = {
      addController: vi.fn(),
      removeController: vi.fn(),
      requestUpdate: vi.fn(),
      updateComplete: Promise.resolve(true),
    };
    const alert = new GameStartAlertController(fakeHost, () => true);
    const bellHost = document.createElement("div");
    render(alert.renderBell(), bellHost);
    const bellBtn = bellHost.querySelector("button")!;
    expect(bellBtn.className).toContain("shrink-0");
  });
});
