import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

globalThis.window ??= {}; // common.jsx reads the preload bridge on import
const { Delta } = await import("../../ui/common.jsx");
const { PeriodControl } = await import("../../ui/FilterControls.jsx");
const { AssetComposition } = await import("../../ui/DailyOverviewDetails.jsx");

const text = (node) => renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const noop = () => {};

describe("daily overview figures", () => {
  it("keep A$ and cents on whole amounts", () => {
    const d = { valuation: { cash: 13040, total: 127400 }, securities: 114360, rows: [] };
    expect(text(<AssetComposition d={d} onDetails={noop} />)).toContain("现金 A$13,040.00 10.2% 证券持仓（含 ETF） A$114,360.00 89.8%");
  });

  it("mark a rate-only change so a KPI can keep its weight, and leave the rate after an amount light", () => {
    expect(renderToStaticMarkup(<Delta rate={0.0258} />)).toMatch(/^<span class="delta gain rate-only">/);
    expect(renderToStaticMarkup(<Delta amount={280} rate={0.0022} />)).toMatch(/^<span class="delta gain">/);
  });
});

describe("period presets", () => {
  const tabStops = (html) => [...html.matchAll(/tabindex="(-?\d)"/g)].map((m) => m[1]).join("");

  it("give one tab stop, on the chosen preset", () => {
    expect(tabStops(renderToStaticMarkup(<PeriodControl filters={{ period: "ytd" }} onChange={noop} />))).toBe("-1-1-1-1-10-1-1");
  });

  it("offer a custom range where the page asks for one, and put the tab stop on it while it is chosen", () => {
    const filters = { period: "ytd", from: "2026-10-01", to: "2026-10-30" };
    const html = renderToStaticMarkup(<PeriodControl filters={filters} valuationDate="2026-10-30" custom onChange={noop} />);
    expect(text(<PeriodControl filters={filters} valuationDate="2026-10-30" custom onChange={noop} />)).toContain("自定义…");
    expect(tabStops(html)).toBe("-1-1-1-1-1-1-1-10");
  });
});
