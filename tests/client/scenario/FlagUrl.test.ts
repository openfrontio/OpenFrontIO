import { describe, expect, it } from "vitest";
import { flagUrl } from "../../../src/client/scenario/FlagUrl";

describe("flagUrl", () => {
  it("is the flag's image", () => {
    expect(flagUrl("fr")).toContain("flags/fr");
    expect(flagUrl(null)).toBeNull();
  });

  it("is null, not an error, for a flag that makes no valid path", () => {
    // The document's schema refuses only literal slashes.
    expect(flagUrl("%2e%2e%2fx")).toBeNull();
  });
});
