import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

globalThis.window ??= {}; // common.jsx reads the preload bridge on import
const { ExchangeDetails } = await import("../../ui/MarketQuotes.jsx");

const text = (node) => renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

it("distinguishes actual conversion costs and dated broker marks from shared price changes", () => {
  const shown = text(<ExchangeDetails fx={{ from: "2026-11-23", to: "2026-11-24", accounts: [
    { id: "ib", name: "IBKR", exchanges: [{ direction: "buy", count: 1, usd: 100, aud: 152, grossRate: 1.51, effectiveRate: 1.52, difference: -1, fees: 1 }],
      reportedRate: { day: "2026-11-24", price: 1.58, source: "IBKR 每日报表汇率" } },
    { id: "wb", name: "Webull", exchanges: [{ direction: "sell", count: 2, usd: 200, aud: 308, grossRate: 1.54, effectiveRate: 1.54 }],
      reportedValue: { day: "2026-11-23", nav: 1000, source: "Webull AU" } },
  ] }} />);
  expect(shown).toContain("IBKR 买入美元 × 1 152.00 100.00 1.510000 1.520000");
  expect(shown).toContain("另收费用 A$1.00");
  expect(shown).toContain("Webull 卖出美元 × 2 308.00 200.00 1.540000 1.540000");
  expect(shown).toContain("1 USD = 1.5800 AUD 2026-11-24");
  expect(shown).toContain("A$1,000.00 2026-11-23");
});
