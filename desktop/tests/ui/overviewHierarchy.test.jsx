import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

globalThis.window ??= {}; // common.jsx reads the preload bridge on import
const { FxCard } = await import("../../ui/MarketQuotes.jsx");
const { closeAttribution, OtherCloseMoves } = await import("../../ui/DailyOverviewDetails.jsx");
const { buildI18nContext } = await import("../../ui/i18n.jsx");
const { t } = buildI18nContext({ locale: "zh-CN" });

const text = (node) => renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const noop = () => {};

describe("FX card on the overview", () => {
  const fx = { periodEnd: { price: "1.5", day: "2026-10-30" }, periodRateChange: 0, impact: 24.8, rateChange: 0.0133,
    exposureShare: 0.633, exposureUsd: 53800, sensitivity: 807 };

  it("leads with the US dollar exposure and leaves the period FX gain to the gain breakdown", () => {
    const shown = text(<FxCard fx={fx} span="今年以来" open={noop} />);
    expect(shown).toMatch(/^美元资产 分账户明细 › 美元资产净额（占组合 63\.3%） US\$ 53,800\.00 美元兑澳元每变动 1%，组合约变动 ±A\$807/);
    expect(shown).not.toMatch(/期间汇率盈亏|今年以来汇率盈亏/);
    // The AUD effect of the latest close rate, then the rate's own move on a labelled line of its own.
    expect(shown).toMatch(/最近收盘汇率盈亏 ▲ \+A\$24\.80 USD\/AUD 最近收盘 ▲ \+1\.33%$/);
    expect(shown).not.toMatch(/（[+−]?[\d.]+%）/);
  });

  it("shows rate moves in neutral ink with their arrows and colours only the AUD amount", () => {
    const html = renderToStaticMarkup(<FxCard fx={{ ...fx, periodRateChange: -0.02 }} span="今年以来" open={noop} />);
    expect(html).toContain('<span class="rate-move">▼ −2.00%</span>');
    expect(html).toContain('<span class="rate-move">▲ +1.33%</span>');
    expect(html).toContain('<span class="delta gain"><i aria-hidden="true">▲</i>+A$24.80</span>');
  });

  it("can be focused when the breakdown's FX row leads to it", () => {
    expect(renderToStaticMarkup(<FxCard fx={fx} span="今年以来" open={noop} />)).toContain('tabindex="-1"');
  });
});

// The holdings table carries each listed holding's share of the close change; the block under it
// names only what the table does not show, and nothing is named unless every share adds up.
describe("close change contributors", () => {
  const day = (securities, change = securities.reduce((sum, row) => sum + row.change, 0)) => ({
    currentMarket: null, holdings: { securities: [] }, byAccount: [],
    today: { change, previous: "2026-10-29", date: "2026-10-30", securities },
  });
  const sample = [{ key: "IVV", label: "IVV", kind: "security", change: 150 },
    { key: "A200", label: "A200", kind: "security", change: 80 }, { key: "AAPL", label: "AAPL", kind: "security", change: 50 }];

  it("put every listed holding's share in the table and leave no block when nothing else moved", () => {
    const attribution = closeAttribution(day(sample), ["IVV", "AAPL", "A200", "BHP"], t);
    expect([...attribution.table]).toEqual([["IVV", 150], ["A200", 80], ["AAPL", 50]]);
    expect(attribution.others).toEqual([]);
    expect(attribution.peak).toBe(150);
    expect(renderToStaticMarkup(<OtherCloseMoves attribution={attribution} holdings />)).toBe("");
  });

  it("name cash and account items, holdings off the table as one line, and sub-cent moves as one group", () => {
    const rows = [...sample, { key: "VAS", label: "VAS", kind: "security", change: -20 }, { key: "NDQ", label: "NDQ", kind: "security", change: 5 },
      { key: "fx:USD", label: "USD 现金汇率盈亏", kind: "account", change: 30 },
      { key: "interest", label: "利息", kind: "account", change: 0.003 }, { key: "fee", label: "费用", kind: "account", change: 0.004 }];
    const attribution = closeAttribution(day(rows), ["IVV", "AAPL", "A200"], t);
    expect(attribution.others.map((row) => [row.label, Number(row.change.toFixed(3))])).toEqual([
      ["USD 现金汇率盈亏", 30], ["其余 2 项持仓", -15], ["细微变动合计", 0.007]]);
    expect(attribution.losses).toBe(true);
    expect(text(<OtherCloseMoves attribution={attribution} holdings />))
      .toBe("其他收盘变动 USD 现金汇率盈亏 ▲ +A$30.00 其余 2 项持仓 ▼ −A$15.00 细微变动合计 ▲ +A$0.01");
  });

  it("name no contributor when the shares do not add up to the close change", () => {
    expect(closeAttribution(day(sample, 300), ["IVV"], t)).toBeNull();
    expect(closeAttribution(day([...sample, { key: "unreconciled", label: "待核对", kind: "account", change: 0 }]), ["IVV"], t)).toBeNull();
    expect(text(<OtherCloseMoves attribution={null} holdings />)).toBe("缺少可核对的收盘数据。");
  });
});
