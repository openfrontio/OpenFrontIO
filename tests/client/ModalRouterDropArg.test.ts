import { afterEach, describe, expect, it, vi } from "vitest";
import { modalRouter } from "../../src/client/ModalRouter";

// A one-shot arg (the Prestige link's `prestige=1`) dropped once read must
// stay gone: the router keeps the page's hash to restore when a popup over
// it closes.

class FakeAccountPage extends HTMLElement {
  open(args?: Record<string, unknown>) {
    // As AccountModal does: read it once, then drop it.
    if (args?.prestige !== undefined) modalRouter.dropArg("prestige");
  }
  isOpen() {
    return true;
  }
  close() {}
}
customElements.define("fake-drop-arg-account", FakeAccountPage);

class FakePopup extends HTMLElement {
  open() {}
  close() {}
}
customElements.define("fake-drop-arg-popup", FakePopup);

afterEach(() => {
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
});

describe("modalRouter.dropArg", () => {
  it("keeps a dropped arg out of the URL after a popup over the page closes", async () => {
    document.body.appendChild(document.createElement("fake-drop-arg-account"));
    document.body.appendChild(document.createElement("fake-drop-arg-popup"));
    modalRouter.register("account", {
      tag: "fake-drop-arg-account",
      pageId: "page-account",
    });
    modalRouter.register("account-settings", { tag: "fake-drop-arg-popup" });

    history.replaceState(null, "", "/#modal=account&prestige=1");
    modalRouter.routeFromHash();
    await vi.waitFor(() => expect(window.location.hash).toBe("#modal=account"));

    // A popup opens over the page, then closes: the page's hash comes back,
    // without the arg.
    modalRouter.syncOpened("account-settings");
    expect(window.location.hash).toBe("#modal=account-settings");
    modalRouter.syncClosed("account-settings");
    expect(window.location.hash).toBe("#modal=account");
  });

  it("leaves the URL alone when the arg isn't there", () => {
    history.replaceState(null, "", "/#modal=account&tab=stats");
    modalRouter.dropArg("prestige");
    expect(window.location.hash).toBe("#modal=account&tab=stats");
  });
});
