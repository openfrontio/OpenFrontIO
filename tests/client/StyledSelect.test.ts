import { render } from "lit";
import { afterEach, describe, expect, it } from "vitest";
import { styledSelect } from "../../src/client/components/ui/StyledSelect";

describe("styledSelect", () => {
  const root = document.createElement("div");
  afterEach(() => render(null, root));

  const show = (values: string[], value: string) => {
    render(
      styledSelect({
        ariaLabel: "Unit",
        value,
        options: values.map((v) => ({ value: v, label: v })),
        onChange: () => {},
      }),
      root,
    );
    return root.querySelector("select")!;
  };

  it("shows the value when the options before it change", () => {
    const all = ["city", "sam", "silo", "port"];
    // Each picked once, so the browser no longer goes by the attribute.
    for (const v of all) show(all, v).value = v;
    expect(show(all, "silo").value).toBe("silo");
    expect(show(all.slice(1), "silo").value).toBe("silo");
    expect(show(all, "silo").value).toBe("silo");
  });

  it("goes back to the value when a change is refused", () => {
    show(["a", "b"], "a").value = "b";
    expect(show(["a", "b"], "a").value).toBe("a");
  });
});
