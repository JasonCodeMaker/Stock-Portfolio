import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

globalThis.window ??= {}; // common.jsx reads the preload bridge on import
const {
  HoldingEditor,
  PriceRangeHint,
  SecurityFields,
  applyCandidateToForm,
  filterLocalCandidates,
  isSecurityResolved,
  namesCandidate,
} = await import("../../ui/HoldingEditor.jsx");

const listings = [
  { id: "a-pmgold", symbol: "PMGOLD", name: "Perth Mint Gold", currency: "AUD", mic: "XASX", kind: "ETF" },
  { id: "a-ivv-us", symbol: "IVV", name: "iShares Core S&P 500 ETF", currency: "USD", mic: "ARCX", kind: "ETF" },
  { id: "a-ivv-au", symbol: "IVV.AX", name: "iShares S&P 500 ETF", currency: "AUD", mic: "XASX", kind: "ETF" },
];

const baseData = {
  date: "2026-10-15",
  selected: ["acc-1"],
  accounts: [{ id: "acc-1", name: "Stake", active: true }],
  listings,
  settings: { typeOverrides: {} },
};

describe("SecurityFields & lookup helpers", () => {
  it("auto-resolves a single local match for PMGOLD and collapses manual detail inputs into a pill", () => {
    const matches = filterLocalCandidates(listings, "pmgold");
    expect(matches).toHaveLength(1);
    const resolvedForm = applyCandidateToForm({ symbol: "PMGOLD", currency: "AUD" }, matches[0]);
    expect(resolvedForm).toMatchObject({
      symbol: "PMGOLD",
      assetId: "a-pmgold",
      mic: "XASX",
      currency: "AUD",
      name: "Perth Mint Gold",
      kind: "ETF",
    });
    expect(isSecurityResolved(resolvedForm)).toBe(true);

    const html = renderToStaticMarkup(
      <SecurityFields d={baseData} form={resolvedForm} setForm={() => {}} />,
    );
    expect(html).toContain('class="security-pill"');
    expect(html).toContain("PMGOLD · Perth Mint Gold · 澳大利亚 ASX · AUD · ETF");
    expect(html).toContain("编辑证券详情");
    expect(html).not.toContain("交易币种");
  });

  it("treats the feed spelling of a ticker as the same listing, so its type and name are applied", () => {
    const pmgold = { symbol: "PMGOLD", yahooSymbol: "PMGOLD.AX", name: "Perth Mint Gold Structured Product", currency: "AUD", mic: "XASX", kind: "ETF" };
    expect(namesCandidate("PMGOLD.AX", pmgold)).toBe(true);
    expect(namesCandidate("pmgold", pmgold)).toBe(true);
    expect(namesCandidate("BRK.B", { symbol: "BRK-B", yahooSymbol: "BRK-B" })).toBe(true);
    expect(namesCandidate("PMG", pmgold)).toBe(false);
    expect(applyCandidateToForm({ symbol: "PMGOLD.AX", currency: "AUD" }, pmgold)).toMatchObject({
      symbol: "PMGOLD", name: "Perth Mint Gold Structured Product", kind: "ETF", mic: "XASX",
    });
  });

  it("supports cross-market disambiguation between IVV (US) and IVV.AX (ASX)", () => {
    const matches = filterLocalCandidates(listings, "IVV");
    // Exact symbol match "IVV" comes first when exact match exists; prefix/partial matches work for "IVV."
    expect(matches.map((m) => m.symbol)).toEqual(["IVV"]);

    const allIvv = filterLocalCandidates(listings, "iShares");
    expect(allIvv.map((m) => `${m.symbol}:${m.mic}`)).toEqual(["IVV:ARCX", "IVV.AX:XASX"]);

    const asxForm = applyCandidateToForm({ symbol: "IVV", currency: "USD" }, allIvv[1]);
    expect(asxForm).toMatchObject({
      symbol: "IVV.AX",
      assetId: "a-ivv-au",
      mic: "XASX",
      currency: "AUD",
      kind: "ETF",
    });
  });

  it("expands manual fields when a detail validation error is present", () => {
    const html = renderToStaticMarkup(
      <SecurityFields
        d={baseData}
        form={{ symbol: "XYZ", currency: "AUD", mic: "", name: "", kind: "EQUITY" }}
        setForm={() => {}}
        error={{ field: "mic", message: "请选择上市市场" }}
      />,
    );
    expect(html).toContain("交易币种");
    expect(html).toContain("上市市场");
    expect(html).toContain("请选择上市市场");
  });
});

describe("PriceRangeHint", () => {
  const okRange = {
    status: "ok",
    date: "2026-10-15",
    low: 25.1,
    high: 26.4,
    currency: "AUD",
    splitAdjusted: false,
  };

  it("displays [Low, High] without warning when price is inside the range", () => {
    const html = renderToStaticMarkup(
      <PriceRangeHint symbol="PMGOLD" mic="XASX" currency="AUD" date="2026-10-15" price="25.8" initialRange={okRange} />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('class="range-hint"');
    expect(html).not.toContain("range-hint warn");
    expect(html).toContain("25.1");
    expect(html).toContain("26.4");
    expect(html).toContain("AUD");
  });

  it("shows a non-blocking soft warning when price is outside [Low, High]", () => {
    const html = renderToStaticMarkup(
      <PriceRangeHint
        symbol="PMGOLD"
        mic="XASX"
        currency="AUD"
        date="2026-10-15"
        price="35.0"
        initialRange={{ ...okRange, splitAdjusted: true }}
      />,
    );
    expect(html).toContain('class="range-hint warn"');
    expect(html).toContain('role="status"');
    expect(html).toContain("已按拆股调整");
    expect(html).toContain("不在当日成交价范围内");
  });

  it("shows non-trading-day and unavailable messages", () => {
    const nonTrading = renderToStaticMarkup(
      <PriceRangeHint
        symbol="PMGOLD"
        mic="XASX"
        currency="AUD"
        date="2026-10-18"
        price="25.5"
        initialRange={{ status: "non-trading-day" }}
      />,
    );
    expect(nonTrading).toContain("不是交易日");

    const unavailable = renderToStaticMarkup(
      <PriceRangeHint
        symbol="PMGOLD"
        mic="XASX"
        currency="AUD"
        date="2026-10-15"
        price="25.5"
        initialRange={{ status: "unavailable" }}
      />,
    );
    expect(unavailable).toContain("暂时取不到当日成交价");
  });
});

describe("HoldingEditor", () => {
  it("renders reference as optional and keeps submit button enabled", () => {
    const html = renderToStaticMarkup(
      <HoldingEditor d={baseData} run={async () => true} action="position" close={() => {}} />,
    );
    expect(html).toContain("备注（选填");
    // The reference input must not have the required attribute.
    const refSegment = html.split("备注（选填")[1].split("</label>")[0];
    expect(refSegment).not.toContain('required=""');
    expect(html).toContain('<button class="primary">保存持仓</button>');
  });
});
