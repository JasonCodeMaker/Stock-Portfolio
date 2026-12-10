import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

globalThis.window ??= {}; // common.jsx reads the preload bridge on import
const { PeriodControl, ValuationDate } = await import("../../ui/FilterControls.jsx");
const { LedgerStatus } = await import("../../ui/DailyOverviewDetails.jsx");

const text = (node) => renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const noop = () => {};
const ytd = { period: "ytd", date: "" };

describe("valuation date in the page head", () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-10T02:00:00Z") }));
  afterEach(() => vi.useRealTimers());

  it("names the valuation date instead of 'today' when the records end earlier", () => {
    const shown = text(<ValuationDate filters={ytd} value="2026-10-30" onChange={noop} />);
    expect(shown).toBe("估值日 10-30");
    expect(shown).not.toContain("今天");
  });

  it("keeps the year when the valuation date falls in another year", () => {
    expect(text(<ValuationDate filters={{ ...ytd, date: "2025-06-30" }} value="2025-06-30" onChange={noop} />)).toBe("估值日 2025-06-30");
  });
});

describe("period range", () => {
  it("says why a preset starts later than asked when the records begin inside it", () => {
    const range = { from: "2026-09-30", to: "2026-10-30", clipped: true };
    expect(text(<PeriodControl filters={ytd} range={range} valuationDate="2026-10-30" onChange={noop} />))
      .toContain("2026-09-30（记录起点） 至 2026-10-30");
  });

  it("adds nothing when the preset starts where it should", () => {
    const range = { from: "2026-10-01", to: "2026-10-30", clipped: false };
    expect(text(<PeriodControl filters={{ ...ytd, period: "mtd" }} range={range} valuationDate="2026-10-30" onChange={noop} />))
      .not.toContain("记录起点");
  });
});

describe("ledger status under the daily hero", () => {
  const account = (id, name, status) => ({ id, name, reconciledThrough: null, checkPending: false, recordsUpdated: null, ...status });

  it("states each account's reconciliation, open checks and last record update, and links to imports", () => {
    const d = {
      date: "2026-10-30",
      byAccount: [
        account("i", "IBKR", { reconciledThrough: "2026-10-30", recordsUpdated: "2026-10-31T04:05:00Z" }),
        account("w", "Webull", { reconciledThrough: "2026-10-16", checkPending: true, checkCount: 2 }),
        account("c", "Cash", {}),
      ],
    };
    const html = renderToStaticMarkup(<LedgerStatus d={d} onOpen={noop} />);
    const shown = text(<LedgerStatus d={d} onOpen={noop} />);
    // The import time is shown in Brisbane time.
    expect(shown).toContain("IBKR 已对账至 10-30 记录更新于 10-31 14:05");
    // The open checks are counted, and the amber phrase itself leads to that account's reconciliation.
    expect(shown).toContain("Webull 已对账至 10-16 2 项待核对 › 从未同步或导入");
    expect(html).toMatch(/<button type="button" class="overview-all warn daily-check-link" aria-label="Webull 2 项待核对，打开对账">/);
    // Every account says when its records last came in, or that they never did.
    expect(shown).toContain("Cash 未对账 从未同步或导入");
    expect(shown).not.toContain("有待核对项");
    expect(shown.endsWith("导入与对账 ›")).toBe(true);
  });

  it("shows nothing without accounts", () => {
    expect(renderToStaticMarkup(<LedgerStatus d={{ date: "2026-10-30", byAccount: [] }} onOpen={noop} />)).toBe("");
  });
});
