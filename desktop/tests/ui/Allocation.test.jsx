import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { CASH_TARGET, STOCKS_TARGET } from "../../allocation/domain/rebalance";

globalThis.window ??= {};
const { Allocation } = await import("../../ui/Allocation.jsx");

function render(totalAud, { comparison = null, cash = -10, status = "valued", targets } = {}) {
  const rows = [
    { type: "cash", id: "a", accountName: "Local", localCurrency: "USD", ticker: "USD", rawQuantity: "-6.25", audValue: cash },
    { type: "stock", id: "b", accountName: "Local", ticker: "ABC", audValue: 110, status },
  ];
  const d = {
    selected: ["a"], byAccount: [{ id: "a", name: "Local", rows, cashComparison: comparison }], rows,
    portfolio: { totalAud }, valuation: { cash }, holdings: { securities: [] }, targetEtfs: [],
    targets: { targets: targets ?? { [CASH_TARGET]: 0.1, [STOCKS_TARGET]: 0.9 }, tolerance: 0.02 },
    exposure: { rows: rows.map(r => ({ ...r, key: r.id, label: r.ticker,
      directAud: r.audValue, viaEtfsAud: 0, totalAud: r.audValue, sources: [] })) },
  };
  return renderToStaticMarkup(<Allocation d={d} />);
}

it("never declares a target in range without a calculated drift", () => {
  for (const total of [null, 0, -1]) {
    const html = render(total);
    expect(html).toContain("暂时无法计算目标偏离");
    expect(html).not.toContain("都在允许范围内");
    expect(html).not.toContain("NaN");
  }
  expect(render(null, { status: "unsupported-position" })).toContain("ABC 空头持仓");
  expect(render(0)).toContain("总资产必须大于零");
  expect(render(null, { targets: {} })).toContain("未设当前范围目标");
});

it("keeps net weights above 100% and identifies the balance excluded from positive-area tiles", () => {
  const html = render(100);
  expect(html).toContain("110.0%");
  expect(html).toContain("-10.0%");
  expect(html).toContain("净现金 −A$10.00");
  expect(html).toContain("Local");
  expect(html).toContain("USD -6.25");
  expect(html).toContain("2 项超出允许范围");
});

it("shows the dated broker and ledger discrepancy and holds trade suggestions pending reconciliation", () => {
  const html = render(100, { comparison: { source: "Webull AU", date: "2026-11-23", differences: [
    { currency: "USD", ledger: "-6.25", broker: "0.25", delta: "6.5" },
  ] } });
  expect(html).toContain("Webull AU");
  expect(html).toContain("2026-11-23");
  expect(html).toContain("USD -6.25");
  expect(html).toContain("0.25");
  expect(html).toContain("核对现金");
  expect(html).not.toContain("买入 A$");
  expect(html).not.toContain("卖出 A$");
});
