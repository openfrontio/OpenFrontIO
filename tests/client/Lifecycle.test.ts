import { LitElement } from "lit";
import { describe, expect, it, vi } from "vitest";
import { all, on, whileConnected } from "../../src/client/Lifecycle";

class Host extends LitElement {}
customElements.define("lifecycle-test-host", Host);

describe("whileConnected", () => {
  it("runs setup on each connect and its cleanup on each disconnect", () => {
    const host = new Host();
    const cleanup = vi.fn();
    const setup = vi.fn(() => cleanup);
    whileConnected(host, setup);
    expect(setup).not.toHaveBeenCalled();

    document.body.append(host);
    expect(setup).toHaveBeenCalledTimes(1);
    host.remove();
    expect(cleanup).toHaveBeenCalledTimes(1);

    document.body.append(host);
    expect(setup).toHaveBeenCalledTimes(2);
    host.remove();
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it("holds one subscription however often the host reconnects", () => {
    const host = new Host();
    const handler = vi.fn();
    whileConnected(host, () => on(window, "resize", handler));
    document.body.append(host);
    document.body.append(host);
    window.dispatchEvent(new Event("resize"));
    expect(handler).toHaveBeenCalledTimes(1);

    host.remove();
    window.dispatchEvent(new Event("resize"));
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("on", () => {
  it("removes the listener with the options it was added with", () => {
    const handler = vi.fn();
    const off = on(document, "click", handler, { capture: true });
    document.body.click();
    off();
    document.body.click();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("listens to nothing without a target", () => {
    const off = on(undefined, "abort", vi.fn());
    expect(off).not.toThrow();
  });
});

describe("all", () => {
  it("runs every cleanup once, even after one throws", () => {
    const first = vi.fn(() => {
      throw new Error("first");
    });
    const second = vi.fn();
    const cleanup = all(first, undefined, second);
    expect(cleanup).toThrow("first");
    cleanup();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
});
