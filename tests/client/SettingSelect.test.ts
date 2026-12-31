import { html, render } from "lit";
import { afterEach, describe, expect, it } from "vitest";
import "../../src/client/components/baseComponents/setting/SettingSelect";
import { hudScaleSetting } from "../../src/client/components/ui/HudScaleSetting";
import { UserSettings } from "../../src/client/UserSettings";

describe("setting-select", () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  async function mount(template: unknown) {
    host = document.createElement("div");
    document.body.append(host);
    render(template, host);
    const field = host.querySelector("setting-select") as HTMLElement & {
      updateComplete: Promise<unknown>;
    };
    await field.updateComplete;
    return host.querySelector("select")!;
  }

  it("emits exactly one change, with a detail, when the inner select changes", async () => {
    const seen: Event[] = [];
    const select = await mount(html`
      <setting-select
        .options=${[
          { value: 1, label: "one" },
          { value: 2, label: "two" },
        ]}
        .value=${"1"}
        @change=${(event: Event) => seen.push(event)}
      ></setting-select>
    `);

    // A real browser's native change bubbles; the component renders into
    // light DOM, so without stopping it the host saw it too, with no detail.
    select.value = "2";
    select.dispatchEvent(new Event("change", { bubbles: true }));

    expect(seen).toHaveLength(1);
    expect((seen[0] as CustomEvent).detail).toEqual({ value: 2 });
  });

  it("does not throw from the HUD scale setting on a native change", async () => {
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      errors.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", onError);
    Object.defineProperty(Element.prototype, "currentCSSZoom", {
      configurable: true,
      get: () => 1,
    });
    try {
      const settings = new UserSettings();
      const template = hudScaleSetting(settings);
      const select = await mount(template);
      select.value = select.options[select.options.length - 1].value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      expect(errors).toEqual([]);
      expect(new UserSettings().hudScale()).toBe(Number(select.value));
    } finally {
      window.removeEventListener("error", onError);
      delete (Element.prototype as { currentCSSZoom?: number }).currentCSSZoom;
    }
  });
});
