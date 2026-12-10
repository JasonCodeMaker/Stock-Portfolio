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
    // One line: what is known and for how many holdings, then the holding that stops the total and why.
    expect(shown).toBe("持仓盈亏 已知 3/4 项持仓盈亏 ▲ +A$5,900.00 BHP 缺成本 ›");
    // One phrase, not "待补 成本待补".
    expect(shown).not.toContain("待补");
    const html = renderToStaticMarkup(<HoldingsGainGaps d={d} openHolding={noop} />);
    expect(html).toContain('data-gain-gap="BHP"');
    expect(html).toContain('aria-label="BHP 缺成本，打开持仓详情补录"');
    expect(html).toMatch(/<span class="daily-gain-known">.*<\/span><span><button/);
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
      .toBe("持仓盈亏 A 缺成本 › 、 B 缺成本 › 、 C 缺成本 › 等 1 项 ZZQ 缺报价 ›");
  });
});
