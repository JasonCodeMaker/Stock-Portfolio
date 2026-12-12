import { describe, expect, it } from "vitest";
import { createTranslator } from "../../i18n/index.js";

globalThis.window ??= {};
const { assetMix } = await import("../../ui/DailyOverviewDetails.jsx");
const t = createTranslator("zh-CN");

describe("daily total composition", () => {
  it("shows shares only when all the assets reconcile", () => {
    const d = { valuation: { cash: 13040, total: 127400 }, securities: 114360, rows: [] };
    expect(assetMix(d, t)).toBe("现金 10.2% · 证券 89.8%");
    expect(assetMix({ ...d, securities: 100000 }, t)).toBe("现金 A$13,040.00 · 证券 A$100,000.00");
  });

  it("does not present a priced subset or missing FX as a complete portfolio", () => {
    const d = { valuation: { cash: null, total: null }, securities: null,
      rows: [{ type: "cash", audValue: 100 }, { audValue: 5.25 }, { audValue: null }] };
    expect(assetMix(d, t)).toBe("现金 待估值 · 已计价证券 A$5.25");
    expect(assetMix({ ...d, rows: [] }, t)).toBe("现金 待估值 · 已计价证券 待估值");
  });
});
