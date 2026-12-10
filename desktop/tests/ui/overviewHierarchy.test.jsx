import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

globalThis.window ??= {}; // common.jsx reads the preload bridge on import
const { FxCard } = await import("../../ui/MarketQuotes.jsx");
const { CloseDrivers } = await import("../../ui/DailyOverviewDetails.jsx");

const text = (node) => renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const noop = () => {};

describe("FX card on the overview", () => {
  const fx = { periodEnd: { price: "1.5", day: "2026-10-30" }, periodRateChange: 0, impact: 24.8, rateChange: 0.0133,
    exposureShare: 0.633, exposureUsd: 53800, sensitivity: 807 };

  it("leads with the US dollar exposure and leaves the period FX gain to the gain breakdown", () => {
    const shown = text(<FxCard fx={fx} span="今年以来" open={noop} />);
    expect(shown).toMatch(/^汇率影响 分账户明细 › 美元资产净额（占组合 63\.3%） US\$ 53,800\.00 美元兑澳元每变动 1%，组合约变动 ±A\$807/);
    expect(shown).not.toContain("汇率盈亏");
    expect(shown).toMatch(/最近收盘汇率变动 ▲ \+A\$24\.80 （\+1\.33%）$/);
  });

  it("can be focused when the breakdown's FX row leads to it", () => {
    expect(renderToStaticMarkup(<FxCard fx={fx} span="今年以来" open={noop} />)).toContain('tabindex="-1"');
  });
});

describe("close drivers in the daily positions group", () => {
  const d = { currentMarket: null, holdings: { securities: [] }, byAccount: [], today: {
    change: 280, previous: "2026-10-29", date: "2026-10-30",
    securities: [{ key: "IVV", label: "IVV", change: 150 }, { key: "A200", label: "A200", change: 80 }, { key: "AAPL", label: "AAPL", change: 50 }],
  } };
  const saved = globalThis.localStorage;
  afterEach(() => { globalThis.localStorage = saved; });

  it("is open by default, so the day's contributors show without a click", () => {
    globalThis.localStorage = { getItem: () => null, setItem: noop };
    const html = renderToStaticMarkup(<CloseDrivers d={d} />);
    expect(html).toMatch(/^<details class="daily-close-drivers" open="">/);
    expect(text(<CloseDrivers d={d} />)).toContain("IVV +A$150.00 A200 +A$80.00 AAPL +A$50.00");
  });

  it("stays closed when the reader closed it before", () => {
    globalThis.localStorage = { getItem: (key) => key === "stock-portfolio.close-drivers.v1" ? "closed" : null, setItem: noop };
    expect(renderToStaticMarkup(<CloseDrivers d={d} />)).toMatch(/^<details class="daily-close-drivers">/);
  });

  it("opens by default when storage is unavailable", () => {
    globalThis.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: noop };
    expect(renderToStaticMarkup(<CloseDrivers d={d} />)).toMatch(/^<details class="daily-close-drivers" open="">/);
  });
});
