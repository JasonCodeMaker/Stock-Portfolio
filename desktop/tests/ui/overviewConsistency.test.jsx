import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

globalThis.window ??= {}; // common.jsx reads the preload bridge on import
const { Delta, directedAud } = await import("../../ui/common.jsx");
const { PeriodControl } = await import("../../ui/FilterControls.jsx");
const { assetMix } = await import("../../ui/DailyOverviewDetails.jsx");
const { buildI18nContext } = await import("../../ui/i18n.jsx");
const { t } = buildI18nContext({ locale: "zh-CN" });

const text = (node) => renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const noop = () => {};

describe("daily overview figures", () => {
  it("state the asset mix as one line of shares when cash and securities add up to the total", () => {
    const d = { valuation: { cash: 13040, total: 127400 }, securities: 114360, rows: [] };
    expect(assetMix(d, t)).toBe("现金 10.2% · 证券 89.8%");
  });

  it("give the known amounts, with A$ and cents, when a quote is missing", () => {
    const d = { valuation: { cash: 13040, total: null }, securities: null,
      rows: [{ type: "stock", audValue: 100000 }, { type: "stock", audValue: null }] };
    expect(assetMix(d, t)).toBe("现金 A$13,040.00 · 已计价证券 A$100,000.00");
  });

  it("write a gain or loss in plain text (chart tooltips) with the arrow and sign Delta draws", () => {
    expect(directedAud(1234.5)).toBe("▲ +A$1,234.50");
    expect(directedAud(-80)).toBe("▼ −A$80.00");
    expect(directedAud(0.001)).toBe("A$0.00");
    expect(directedAud(null)).toBe("—");
    expect(text(<Delta amount={-80} />)).toBe("▼ −A$80.00");
  });

  it("mark a rate-only change so a KPI can keep its weight, and leave the rate after an amount light", () => {
    expect(renderToStaticMarkup(<Delta rate={0.0258} />)).toMatch(/^<span class="delta gain rate-only">/);
    expect(renderToStaticMarkup(<Delta amount={280} rate={0.0022} />)).toMatch(/^<span class="delta gain">/);
  });
});

describe("period presets", () => {
  const tabStops = (html) => [...html.matchAll(/tabindex="(-?\d)"/g)].map((m) => m[1]).join("");

  it("show four presets and 更多, with one tab stop on the chosen preset", () => {
    const control = <PeriodControl filters={{ period: "ytd" }} onChange={noop} />;
    expect(text(control)).toBe("本月 今年以来 近一年 全部 更多");
    expect(tabStops(renderToStaticMarkup(control))).toBe("-10-1-1-1");
    expect(renderToStaticMarkup(control)).toMatch(/aria-haspopup="menu" aria-expanded="false" aria-label="更多期间"/);
  });

  it("name a preset chosen from 更多 on its button, and put the tab stop there", () => {
    const html = renderToStaticMarkup(<PeriodControl filters={{ period: "3m" }} onChange={noop} />);
    expect(text(<PeriodControl filters={{ period: "3m" }} onChange={noop} />)).toBe("本月 今年以来 近一年 全部 近 3 月");
    expect(html).toContain('class="on" aria-haspopup="menu" aria-expanded="false" aria-label="更多期间，已选 近 3 月"');
    expect(tabStops(html)).toBe("-1-1-1-10");
  });

  it("put the tab stop on 更多 while a custom range is chosen, and show its dates", () => {
    const filters = { period: "ytd", from: "2026-10-01", to: "2026-10-30" };
    const control = <PeriodControl filters={filters} valuationDate="2026-10-30" custom onChange={noop} />;
    expect(text(control)).toMatch(/^本月 今年以来 近一年 全部 自定义 至/);
    expect(tabStops(renderToStaticMarkup(control))).toBe("-1-1-1-10");
  });
});
