import { describe, expect, it, vi } from "vitest";
import { parseWebullFundsDeposits, parseWebullFundsExchanges, webullFundsPageStatus } from "../../brokers/webullFunds";

const deposit = {
  submitted: "23/11/2026 19:16:59 AEST",
  method: "PAYTO",
  amount: "AU$ 1,300.00",
  completed: "24/11/2026 00:10:04 AEST",
};

describe("Webull AU Funds Records", () => {
  it("uses the completed Australian calendar day and preserves the original timestamps", () => {
    expect(parseWebullFundsDeposits([deposit])).toEqual([{
      broker: "webull",
      brokerRecordId: expect.stringMatching(/^funds:[0-9a-f]{64}$/),
      activityType: "DEPOSIT",
      date: "2026-11-24T12:00:00Z",
      amount: 1300,
      currency: "AUD",
      symbol: "",
      metadata: { webullFunds: {
        submitted: "2026-11-23T19:16:59+10:00",
        completed: "2026-11-24T00:10:04+10:00",
        method: "PAYTO",
      } },
    }]);
  });

  it("keeps the source ID stable across later updates and distinguishes deposits of the same amount", () => {
    const [first] = parseWebullFundsDeposits([deposit]);
    const [updated, separate] = parseWebullFundsDeposits([
      { ...deposit, completed: "24/11/2026 00:15:04 AEST" },
      { ...deposit, submitted: "23/11/2026 19:16:58 AEST" },
    ]);
    expect(updated.brokerRecordId).toBe(first.brokerRecordId);
    expect(separate.brokerRecordId).not.toBe(first.brokerRecordId);
  });

  it("rejects invalid dates, unknown amounts and indistinguishable deposits", () => {
    expect(() => parseWebullFundsDeposits([{ ...deposit, completed: "31/11/2026 00:10:04 AEST" }])).toThrow();
    expect(() => parseWebullFundsDeposits([{ ...deposit, amount: "¥ 1300.00" }])).toThrow();
    expect(() => parseWebullFundsDeposits([deposit, deposit])).toThrow();
  });
});

describe("Webull Currency Exchange history", () => {
  const exchange = {
    id: "test-fx-01", pair: "AUD for USD", amount: "AU$ 1,500.00",
    sold: "AU$1,500.00", bought: "US$973.28", rate: "1AUD ≈ 0.6489USD",
    submitted: "19/10/2026 23:59:57 AEDT", completed: "20/10/2026 00:00:04 AEDT",
  };
  it("uses the actual credit, completion day and stable detail ID for two internal legs", () => {
    const legs = parseWebullFundsExchanges([exchange]);
    expect(legs.map(r => [r.brokerRecordId, r.activityType, r.currency, r.amount])).toEqual([
      ["cash:test-fx-01:out", "TRANSFER_OUT", "AUD", 1500],
      ["cash:test-fx-01:in", "TRANSFER_IN", "USD", 973.28],
    ]);
    for (const leg of legs) {
      expect(leg.date).toBe("2026-10-20T12:00:00Z");
      expect(leg.sourceGroupId).toBe("webull-fx:cash:test-fx-01");
      expect(leg.metadata).toMatchObject({ flow: { is_external: false },
        webullExchange: { submitted: "2026-10-19T23:59:57+11:00", completed: "2026-10-20T00:00:04+11:00", rate: exchange.rate } });
    }
    expect(parseWebullFundsExchanges([exchange, { ...exchange, id: "test-fx-02" }])).toHaveLength(4);
    const reverse = parseWebullFundsExchanges([{ ...exchange, pair: "USD for AUD", amount: "US$ 20.00",
      sold: "US$20.00", bought: "AU$31.10", rate: "1USD ≈ 1.555AUD" }]);
    expect(reverse.map(r => r.currency)).toEqual(["USD", "AUD"]);
  });

  it("rejects incomplete, inconsistent and repeated details without estimating a leg", () => {
    for (const invalid of [{ id: "" }, { pair: "USD for AUD" }, { bought: "" }, { bought: "US$0.00" },
      { bought: "AU$55.00" }, { sold: "AU$100.00" }, { completed: "19/10/2026 02:10:11 AEST" }])
      expect(() => parseWebullFundsExchanges([{ ...exchange, ...invalid }])).toThrow();
    expect(() => parseWebullFundsExchanges([exchange, exchange])).toThrow();
  });
});

describe("Webull funds verification", () => {
  it("keeps waiting for a trading password even if the funds heading is already visible", () => {
    const body = { innerText: "Please enter the trading password" };
    vi.stubGlobal("document", { body, querySelectorAll: () => [{ textContent: "Funds Records" }] });
    try {
      expect(webullFundsPageStatus()).toBe("verification");
      body.innerText = "Funds Records";
      expect(webullFundsPageStatus()).toBe("ready");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
