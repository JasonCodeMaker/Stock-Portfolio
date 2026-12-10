import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

globalThis.window ??= {}; // common.jsx reads the preload bridge on import
const { HoldingsGainGaps } = await import("../../ui/DailyOverviewDetails.jsx");

const text = (node) => renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const noop = () => {};
const holding = (ticker, fields) => ({ key: ticker, ticker, value: 1000, cost: 900, gain: 100, ...fields });
const holdings = (securities) => {
  const known = securities.filter((s) => s.gain != null);
  return { securities, count: known.length, gain: known.reduce((sum, s) => sum + s.gain, 0) };
};

describe("missing holdings gain in the daily positions head", () => {
  it("names the holding without a cost, links it to its inspector, and gives the known part", () => {
    const d = { holdings: holdings([
      holding("IVV", { gain: 3000 }), holding("VAS", { gain: 2000 }), holding("CBA", { gain: 900 }),
      holding("BHP", { cost: null, gain: null }),
    ]) };
    const shown = text(<HoldingsGainGaps d={d} openHolding={noop} />);
    expect(shown).toBe("持仓盈亏 1 项持仓缺成本： BHP › 3/4 项已知 ▲ +A$5,900.00");
    // One phrase, not "待补 成本待补".
    expect(shown).not.toContain("待补");
    const html = renderToStaticMarkup(<HoldingsGainGaps d={d} openHolding={noop} />);
    expect(html).toContain('data-gain-gap="BHP"');
    expect(html).toContain('aria-label="BHP，打开持仓详情补录"');
    // Body text, not a key figure.
    expect(html).not.toContain('class="v"');
  });

  it("separates missing costs from missing quotes and shortens long lists", () => {
    const d = { holdings: holdings([
      holding("A", { cost: null, gain: null }), holding("B", { cost: null, gain: null }),
      holding("C", { cost: null, gain: null }), holding("D", { cost: null, gain: null }),
      holding("ZZQ", { value: null, gain: null }),
    ]) };
    expect(text(<HoldingsGainGaps d={d} openHolding={noop} />))
      .toBe("持仓盈亏 4 项持仓缺成本： A › 、 B › 、 C › 等 1 项 1 项持仓缺报价： ZZQ ›");
  });
});
