import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

globalThis.window ??= {}; // common.jsx reads the preload bridge on import
const { BrokerResult, editRow } = await import("../../ui/ImportPreview.jsx");

const accounts = [
  { id: "demo-ibkr", name: "IBKR" },
  { id: "demo-webull", name: "Webull Australia" },
];
const buy = (n) => ({
  status: "new",
  date: `2026-10-${10 + n}`,
  type: "BUY",
  symbol: "AAPL",
  quantity: 2,
  unitPrice: 230 + n,
  currency: "USD",
});
const ibkr = {
  broker: "ibkr",
  account: "demo-ibkr",
  token: "t1",
  rows: [...[1, 2, 3, 4, 5, 6].map(buy), { status: "duplicate", date: "2026-10-01", type: "BUY", symbol: "IVV" }],
  amountEdits: [],
  priceEdits: [],
};
const render = (report) =>
  renderToStaticMarkup(
    <BrokerResult report={report} accounts={accounts} onConfirm={() => {}} onClose={() => {}} onRetry={() => {}} />,
  );
const bodyRows = (html) => (html.split("<tbody>")[1] || "").split("</tbody>")[0].match(/<tr/g)?.length || 0;

describe("broker result card", () => {
  it("previews one broker in its own card and offers to confirm only its new activities", () => {
    const html = render(ibkr);
    expect(html).toContain('aria-label="IBKR 同步结果"');
    expect(html).toMatch(/<h2>IBKR<\/h2><span class="tag">导入预览<\/span>/);
    expect(html).toContain("将新增 6 笔流水");
    expect(html).toContain(">确认导入 6 笔<");
    expect(bodyRows(html)).toBe(6);
    expect(html).not.toContain("IVV");
  });

  it("shows a failed sync with a retry for that broker alone and nothing to confirm", () => {
    const html = render({ broker: "webull", account: "demo-webull", sourceKind: "live", error: "Webull 授权已过期" });
    expect(html).toContain('aria-label="WEBULL 同步结果"');
    expect(html).toContain("Webull 授权已过期");
    expect(html).toContain(">单独重试<");
    expect(html).not.toContain("确认");
  });

  it("does not report no changes before the required Webull account verification", () => {
    const html = render({ broker: "webull", account: "demo-webull", rows: [], amountEdits: [],
      priceEdits: [], webullFundsStatus: "verification" });
    expect(html).toContain("入金和换汇尚未核对");
    expect(html).not.toContain("没有新变化");
  });

  it("explains how to reconcile missing FX and incomplete US profiles", () => {
    const html = render({ ...ibkr, broker: "webull", account: "demo-webull", rows: [{ ...buy(1), mic: "XNAS", kind: "ETF" }],
      webullFxCheck: true, webullProfileCheck: true });
    expect(html).toContain("XNAS · ETF");
    expect(html).toContain("换汇");
    expect(html).toContain("实际金额");
    expect(html).toContain("交易所");
    expect(render(ibkr)).not.toContain("换汇");
  });

  it("warns on repeat sync when deposits loaded but Webull did not return its cash ledger", () => {
    const html = render({ ...ibkr, broker: "webull", account: "demo-webull", rows: [],
      audit: { cashLedgerAvailable: false }, webullFundsStatus: "loaded" });
    expect(html).toContain("未取得完整现金流水");
    expect(html).toContain("换汇");
    expect(html).not.toContain("没有新变化");
  });

  it("reports exchanges read from the website even if the cash API is unavailable", () => {
    const html = render({ ...ibkr, broker: "webull", account: "demo-webull", rows: [],
      audit: { cashLedgerAvailable: false, webullExchangeCount: 1 }, webullFundsStatus: "loaded" });
    expect(html).toContain("官网已读取 1 笔已完成的换汇");
    expect(html).not.toContain("未取得完整现金流水");
    expect(html).not.toContain("手动记一笔");
  });

  it("preserves sub-cent FX amounts during confirmation", () => {
    const html = render({ ...ibkr, broker: "webull", account: "demo-webull", rows: [
      { status: "new", date: "2026-11-23", exchange: true, type: "TRANSFER_IN", currency: "USD", amount: 49.8765 },
    ] });
    expect(html).toContain("49.8765");
  });

  it("says the broker records are being read while the preview loads", () => {
    expect(render({ broker: "ibkr", loading: true })).toContain("正在读取券商记录…");
  });
});

describe("account data changes", () => {

  it("lists each changed balance, quantity and quote as a row with change, date, item and value", () => {
    const html = render({
      ...ibkr,
      rows: [],
      statement: { date: "2026-10-30" },
      amountEdits: [
        { label: "AUD 现金", before: null, after: 3000, format: "money", currency: "AUD" },
        { label: "AAPL 持仓数量", before: 100, after: 101, format: "quantity" },
      ],
      priceEdits: [{ label: "2026-10-29 IVV 持仓报价 · IBKR 结单报价", before: null, after: 310, format: "price", currency: "USD" }],
    });
    const table = html.split('<table class="edits">')[1].split("</table>")[0];
    const cells = [...table.matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));
    expect(cells.slice(0, 4)).toEqual(["变更", "日期", "项目", "变更内容"]);
    expect(cells.slice(4)).toEqual([
      "新增", "2026-10-30", "AUD 现金", "A$3,000.00",
      "更正", "2026-10-30", "AAPL 持仓数量", "100 → 101",
      "新增", "2026-10-29", "IVV 持仓报价 · IBKR 结单报价", "USD 310",
    ]);
  });

  it("takes the date from a dated label and the statement date otherwise", () => {
    expect(editRow({ label: "2026-10-30 AAPL 持仓报价", before: 1, after: 2 }, "2026-10-31")).toEqual({
      date: "2026-10-30", item: "AAPL 持仓报价", fresh: false,
    });
    expect(editRow({ label: "账户总额", after: 2 }, "2026-10-31")).toEqual({ date: "2026-10-31", item: "账户总额", fresh: true });
  });
});
