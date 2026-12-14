import { describe, expect, it } from "vitest";
import { parsePositiveAmount } from "../../src/client/components/clan/ClanFundShared";

describe("parsePositiveAmount", () => {
  it("parses ASCII digits as before", () => {
    expect(parsePositiveAmount("1234")).toBe(1234n);
    expect(parsePositiveAmount("  42 ")).toBe(42n);
    expect(parsePositiveAmount("007")).toBe(7n);
    expect(parsePositiveAmount("99999999999999999999")).toBe(
      99999999999999999999n,
    );
  });

  it("accepts Persian, Arabic-Indic, Bengali and Devanagari digits", () => {
    expect(parsePositiveAmount("۱۲۳۴")).toBe(1234n);
    expect(parsePositiveAmount("۰۱۲۳۴۵۶۷۸۹")).toBe(123456789n);
    expect(parsePositiveAmount("٠١٢٣٤٥٦٧٨٩")).toBe(123456789n);
    expect(parsePositiveAmount("০১২৩৪৫৬৭৮৯")).toBe(123456789n);
    expect(parsePositiveAmount("०१२३४५६७८९")).toBe(123456789n);
    expect(parsePositiveAmount("۱2৩")).toBe(123n);
  });

  it("rejects empty and zero", () => {
    expect(parsePositiveAmount("")).toBeNull();
    expect(parsePositiveAmount("   ")).toBeNull();
    expect(parsePositiveAmount("0")).toBeNull();
    expect(parsePositiveAmount("۰")).toBeNull();
    expect(parsePositiveAmount("০০")).toBeNull();
  });

  it("rejects signs, separators, decimals and other text", () => {
    for (const bad of [
      "-5",
      "+5",
      "1.5",
      "1,5",
      "1,234",
      "1.234",
      "۱٬۲۳۴",
      "১,২৩৪",
      "1\u00a0234",
      "1 234",
      "۱٫۵",
      "1e3",
      "abc",
      "12a",
      "0x10",
      "²",
      "Ⅻ",
    ]) {
      expect(parsePositiveAmount(bad), bad).toBeNull();
    }
  });
});
