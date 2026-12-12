import { afterEach, describe, expect, it, vi } from "vitest";
import type { NetworkResponse } from "../../networkTypes";
import {
  checkWebullToken,
  fetchWebullReport,
  fetchWebullAccountValue,
  generateWebullSignature,
  listWebullAccounts,
  parseWebullCashActivities,
  parseWebullOrderHistory,
  webullOrderFee,
  type WebullNetwork,
} from "../../brokers/webullOpenApi";

describe("Webull OpenAPI", () => {
  it("infers a Webull observation only when both AUD totals agree with currency balances", async () => {
    const rows = [{ currency: "AUD", cash_balance: "32", market_value: "80" },
      { currency: "USD", cash_balance: "10", market_value: "100" }];
    const balance = { total_asset_currency: "AUD", total_cash_balance: "47.30", total_market_value: "233", account_currency_assets: rows };
    const read = () => fetchWebullAccountValue({ request: async () => response(balance) }, CREDENTIALS, []);
    expect((await read()).observedUsdAud).toBe("1.53");
    balance.total_cash_balance = "47.9";
    expect((await read()).observedUsdAud).toBeUndefined();
    balance.total_cash_balance = "47.3";
    rows.push({ currency: "HKD", cash_balance: "50", market_value: "0" });
    expect((await read()).observedUsdAud).toBeUndefined();
  });

  it("reads AUD account totals and native marks and dates them when observed in Australia", async () => {
    const requests: Parameters<WebullNetwork["request"]>[0][] = [];
    const network: WebullNetwork = {
      request: async (request) => {
        requests.push(request);
        const data =
          requests.length === 1
            ? {
                total_asset_currency: "AUD",
                total_market_value: "30.60",
                total_cash_balance: "9.21",
                total_unrealized_profit_loss: "-1.20",
                account_currency_assets: [{ currency: "AUD", cash_balance: "9.21" }],
              }
            : [{ symbol: "ABC", currency: "AUD", quantity: "3", last_price: "10.20" }];
        return {
          status: 200,
          headers: { date: "Mon, 01 Jun 2026 17:00:00 GMT" },
          body: JSON.stringify(data),
        };
      },
    };
    const snapshot = await fetchWebullAccountValue(network, {
      appKey: "demo-key",
      appSecret: "demo-secret",
      accessToken: "demo",
      accountId: "sample",
    });
    expect(snapshot).toMatchObject({
      source: "Webull AU",
      date: "2026-06-02",
      cash: { AUD: "9.21" },
      securities: "30.60",
      cashTotal: "9.21",
      unrealized: "-1.20",
      positions: [{ symbol: "ABC", currency: "AUD", price: "10.20", quantity: "3" }],
    });
    expect(requests.every((r) => r.method === "GET")).toBe(true);
    expect(new URL(requests[0].url).searchParams.get("total_asset_currency")).toBe("AUD");
    expect(new URL(requests[1].url).pathname).toBe("/trading/assets/positions/list");
  });
  it("matches the current SDK HMAC-SHA256 algorithm", async () => {
    await expect(generateWebullSignature({
      path: "/trade/place_order",
      query: { a1: "webull", a2: "123", a3: "xxx", q1: "yyy" },
      body: JSON.stringify({ k1: 123, k2: "this is the api request body", k3: true, k4: { foo: [1, 2] } }),
      appKey: "776da210ab4a452795d74e726ebd74b6",
      appSecret: "0f50a2e853334a9aae1a783bee120c1f",
      host: "api.webull.com.sg",
      timestamp: "2022-01-04T03:55:31Z",
      nonce: "48ef5afed43d4d91ae514aaeafbc29ba",
    })).resolves.toBe("mafoLh6ZyyaOs0UAHUagoSH2yXTDzlkRUuCR/Xjo7UE=");
  });

  it("converts only completed orders into transaction activities", () => {
    const activities = parseWebullOrderHistory([
      { client_order_id: "group-1", orders: [
        { order_id: "order-1", symbol: "AAPL", currency: "USD", side: "BUY", status: "FILLED", filled_quantity: "2", filled_price: "190.25", filled_time_at: "2026-08-20T01:02:03.000Z" },
        { order_id: "order-2", symbol: "MSFT", side: "SELL", status: "CANCELLED", filled_quantity: "0", filled_price: "0", place_time_at: "2026-08-20T01:02:03.000Z" },
      ] },
    ]);
    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({ brokerRecordId: "order-1", activityType: "BUY", symbol: "AAPL", quantity: 2, unitPrice: 190.25, currency: "USD" });
  });

  it("uses the AUD position to identify an unqualified ASX order so Yahoo does not price the US ticker", () => {
    const [activity] = parseWebullOrderHistory([
      { client_order_id: "group-1", orders: [
        { order_id: "order-1", symbol: "IVV", side: "BUY", status: "FILLED", filled_quantity: "1", filled_price: "71.33", filled_time_at: "2026-09-01T05:01:35.000Z" },
      ] },
    ], [{ symbol: "IVV", currency: "AUD" }]);
    expect(activity).toMatchObject({
      symbol: "IVV",
      exchangeMic: "XASX",
      quoteCcy: "AUD",
      currency: "AUD",
      providerId: "YAHOO",
      providerSymbol: "IVV.AX",
    });
  });

  it("re-imports orders under a listing revision so an existing US-priced record is repaired", () => {
    const [activity] = parseWebullOrderHistory([
      { client_order_id: "group-1", orders: [
        { order_id: "order-1", symbol: "IVV", side: "BUY", status: "FILLED", filled_quantity: "1", filled_price: "71.33", filled_time_at: "2026-09-01T05:01:35.000Z" },
      ] },
    ], [{ symbol: "IVV", currency: "AUD" }]);
    expect(activity.importRevision).toBe("webull-listing-v2");
  });

  it("keeps an order that reports a non-AUD currency on its own listing", () => {
    const [activity] = parseWebullOrderHistory([
      { client_order_id: "group-2", orders: [
        { order_id: "order-2", symbol: "AAPL", side: "BUY", status: "FILLED", filled_quantity: "2", filled_price: "190.25", filled_time_at: "2026-08-20T01:02:03.000Z", currency: "USD" },
      ] },
    ]);
    expect(activity).toMatchObject({ symbol: "AAPL", quoteCcy: "USD", currency: "USD", providerSymbol: "AAPL" });
    expect(activity.exchangeMic).toBeUndefined();
    expect(activity.importRevision).toBe("webull-us-v3");
  });

  it("does not append a second listing suffix to a symbol Webull already qualified", () => {
    const [activity] = parseWebullOrderHistory([
      { client_order_id: "group-3", orders: [
        { order_id: "order-3", symbol: "ivv.ax", side: "BUY", status: "FILLED", filled_quantity: "1", filled_price: "71.33", filled_time_at: "2026-09-01T05:01:35.000Z" },
      ] },
    ]);
    expect(activity).toMatchObject({ symbol: "IVV", providerSymbol: "IVV.AX" });
  });

  it("uses actual commission and non-duplicate actual fee values", () => {
    expect(webullOrderFee({
      commission: { actual_commission: "1.00", receivable_commission: "1.50" },
      fees: [
        { type: "GST", actual_value: "0.10", receivable_value: "0.15" },
        { type: "COMMISSION", actual_value: "1.00" },
      ],
    })).toEqual({ total: 1.1, breakdown: { COMMISSION: 1, GST: 0.1 } });
  });

  it("signs token checks and account requests without exposing the app secret", async () => {
    const requests: Parameters<WebullNetwork["request"]>[0][] = [];
    const network: WebullNetwork = {
      request: async (request) => {
        requests.push(request);
        return requests.length === 1
          ? { status: 200, headers: {}, body: JSON.stringify({ token: "token-1", status: "NORMAL", expires_at: 1 }) }
          : { status: 200, headers: {}, body: JSON.stringify([{ account_id: "account-1", account_number: "WBA123", account_type: "CASH" }]) };
      },
    };
    const credentials = { appKey: "key-1", appSecret: "secret-1" };
    await expect(checkWebullToken(network, credentials, "token-1")).resolves.toMatchObject({ status: "NORMAL" });
    await expect(listWebullAccounts(network, { ...credentials, accessToken: "token-1" })).resolves.toEqual([
      { accountId: "account-1", accountNumber: "WBA123", accountType: "CASH" },
    ]);
    expect(requests[0].body).toBe(JSON.stringify({ token: "token-1" }));
    expect(requests[1].headers?.["x-access-token"]).toBe("token-1");
    expect(JSON.stringify(requests)).not.toContain("secret-1");
  });
});

const FILLED_ORDER_GROUPS = [{
  client_order_id: "group-1",
  orders: [{
    order_id: "order-1",
    client_order_id: "group-1",
    symbol: "IVV",
    market: "AU",
    side: "BUY",
    status: "FILLED",
    filled_quantity: "1",
    filled_price: "71.33",
    filled_time_at: "2026-08-21T00:00:00.000Z",
  }],
}];

function response(body: unknown, status = 200): NetworkResponse {
  return { status, headers: {}, body: JSON.stringify(body) };
}

function routedNetwork(routes: Array<[string, (url: string) => NetworkResponse]>): { network: WebullNetwork; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    network: {
      request: async (request) => {
        urls.push(request.url);
        const route = routes.find(([fragment]) => request.url.includes(fragment));
        if (!route) throw new Error(`Unexpected Webull request: ${request.url}`);
        return route[1](request.url);
      },
    },
  };
}

const CREDENTIALS = { appKey: "key-1", appSecret: "secret-1", accessToken: "token-1", accountId: "account-1" };

it("resolves a Webull US ETF fill without an order currency from the position and instrument profile", async () => {
  const { network } = routedNetwork([
    ["/historical-orders/list", () => response({ data: [{ client_order_id: "group", orders: [{
      order_id: "trade", client_order_id: "group", symbol: "ANTD", side: "BUY", status: "FILLED", instrument_type: "EQUITY",
      filled_quantity: "1", filled_price: "6.8755", filled_time_at: "2026-12-11T15:00:00Z",
    }] }] })],
    ["/orders/get", () => response({ data: [{ order_id: "trade" }] })],
    ["/positions/list", () => response([{ symbol: "ANTD", currency: "USD", quantity: "1" }])],
    ["/stocks/profiles/list", () => response({ data: [{
      symbol: "ANTD", category: "US_STOCK", sub_category: "ETF", currency: "USD", exchange_code: "NSQ",
      name: "Direxion Daily Anthropic Bear 2X ETF",
    }] })],
    ["cash-activities/list", () => response({ data: [] })],
  ]);
  const report = await fetchWebullReport(network, CREDENTIALS);
  expect(report.activities[0]).toMatchObject({
    instrumentType: "ETF", symbolName: "Direxion Daily Anthropic Bear 2X ETF",
    providerSymbol: "ANTD", currency: "USD", quoteCcy: "USD", exchangeMic: "XNAS", unitPrice: 6.8755,
  });
});

describe("Webull market evidence", () => {
  const fill = { order_id: "o1", symbol: "IVV", side: "BUY", status: "FILLED", filled_quantity: "0.15",
    filled_price: "500", filled_time: "2026-11-23T16:00:00.000Z" };
  const dual = [{ symbol: "IVV", currency: "AUD", instrument_id: "a" }, { symbol: "IVV", currency: "USD", instrument_id: "b" }];

  it("uses the Webull US 20:00 ET trade-date boundary in winter and summer and preserves fill time", () => {
    const [late, night, summer, explicit] = parseWebullOrderHistory([
      { ...fill, currency: "USD", filled_time: "2026-12-12T00:59:59Z" },
      { ...fill, currency: "USD", filled_time: "2026-12-15T01:00:00Z" },
      { ...fill, currency: "USD", filled_time: "2026-08-20T00:00:00Z" },
      { ...fill, currency: "USD", filled_time: "2026-12-12T00:00:00Z", trade_date: "2026-12-10" },
    ]);
    expect([late, night, summer, explicit].map(r => r.date.slice(0, 10))).toEqual([
      "2026-12-11", "2026-12-15", "2026-08-20", "2026-12-10",
    ]);
    expect(late.metadata?.webullFilledAt).toBe("2026-12-12T00:59:59Z");
  });

  it("keeps mixed-market trades separate and never assigns an ambiguous ticker by default", () => {
    expect(parseWebullOrderHistory([fill])).toEqual([]);
    expect(parseWebullOrderHistory([fill], dual)).toEqual([]);
    expect(parseWebullOrderHistory([{ ...fill, symbol: "IVV.AX", currency: "USD" }], dual)).toEqual([]);
    expect(parseWebullOrderHistory([{ ...fill, instrument_id: "b" }], dual)[0]).toMatchObject({
      symbol: "IVV", currency: "USD", quantity: 0.15,
    });
    expect(parseWebullOrderHistory([{ ...fill, market: "AU" }], dual)[0]).toMatchObject({ providerSymbol: "IVV.AX" });
    expect(parseWebullOrderHistory([{ ...fill, instrument_type: "OPTION", currency: "USD" }])).toEqual([]);
  });

  it("joins closed positions by instrument ID and isolates another IVV with the same ticker", () => {
    const trades = parseWebullOrderHistory([
      { ...fill, instrument_id: "us", currency: "USD" },
      { ...fill, instrument_id: "us", side: "SELL", order_id: "sale" },
      { ...fill, instrument_id: "other", order_id: "ambiguous" },
    ], [{ symbol: "IVV", currency: "AUD" }]);
    expect(trades.map(r => [r.brokerRecordId, r.currency])).toEqual([["o1", "USD"], ["sale", "USD"]]);
    expect(parseWebullOrderHistory([{ ...fill, currency: "USD", instrument_id: "a" }], dual)).toEqual([]);
  });

  it("uses order details for a sold US share class, including fees, even without positions", async () => {
    const { network, urls } = routedNetwork([
      ["/historical-orders/list", () => response({ data: [{ client_order_id: "client", orders: [
        { ...fill, symbol: "BRK.B", side: "SELL" },
      ] }] })],
      ["/orders/get", () => response({ orders: [{ order_id: "o1", trade_currency: "USD",
        fees: [{ type: "REG", actual_value: "0.02" }] }] })],
      ["/stocks/profiles/list", () => response({ data: [{ symbol: "BRK.B", sub_category: "COMMON_STOCK", currency: "USD",
        name: "Berkshire Hathaway Inc.", exchange_code: "NYS" }] })],
      ["cash-activities/list", () => response({ data: [] })],
    ]);
    const result = await fetchWebullReport(network, CREDENTIALS);
    expect(result.activities[0]).toMatchObject({ symbol: "BRK.B", providerSymbol: "BRK-B", instrumentType: "EQUITY",
      exchangeMic: "XNYS", activityType: "SELL", currency: "USD", fee: 0.02 });
    expect(urls.some(u => u.includes("category=US_STOCK&symbols=BRK.B"))).toBe(true);
  });

  it("keeps an unresolved order in review when both markets hold the symbol", async () => {
    const { network, urls } = routedNetwork([
      ["/historical-orders/list", () => response({ data: [{ client_order_id: "client", orders: [fill] }] })],
      ["/orders/get", () => response({ orders: [{ order_id: "o1" }] })],
      ["cash-activities/list", () => response({ data: [] })],
    ]);
    const result = await fetchWebullReport(network, CREDENTIALS, dual);
    expect(result.unknown).toMatchObject([{ symbol: "IVV" }]);
    expect(result.activities).toHaveLength(0);
    expect(urls.some(u => u.includes("/profiles"))).toBe(false);
  });
});

describe("Webull cash activities", () => {
  it("imports external cash transfers as deposits and withdrawals", () => {
    expect(parseWebullCashActivities({
      data: [
        { activity_id: "act-1", activity_type: "DEPOSIT", amount: "1000.00", currency: "AUD", activity_time_at: "2026-08-18T00:00:00.000Z", description: "Bank transfer in", status: "COMPLETED" },
        { activity_id: "act-2", activity_type: "WITHDRAWAL", amount: "-250.00", currency: "AUD", activity_time_at: "2026-08-19T00:00:00.000Z", description: "Bank transfer out", status: "COMPLETED" },
      ],
    })).toEqual([
      expect.objectContaining({ broker: "webull", brokerRecordId: "cash:act-1", activityType: "DEPOSIT", amount: 1000, currency: "AUD", symbol: "" }),
      expect.objectContaining({ broker: "webull", brokerRecordId: "cash:act-2", activityType: "WITHDRAWAL", amount: 250, currency: "AUD", symbol: "" }),
    ]);
  });

  it("classifies a debit-signed transfer row as a withdrawal even when the type is generic", () => {
    expect(parseWebullCashActivities([
      { activity_id: "act-3", activity_type: "TRANSFER", amount: "-400.00", currency: "USD", activity_time_at: "2026-08-19T00:00:00.000Z" },
    ])).toEqual([
      expect.objectContaining({ brokerRecordId: "cash:act-3", activityType: "WITHDRAWAL", amount: 400, currency: "USD" }),
    ]);
  });

  it("splits a currency exchange into a linked same-account transfer pair", () => {
    const [outgoing, incoming] = parseWebullCashActivities([{
      activity_id: "act-4",
      activity_type: "CURRENCY_EXCHANGE",
      from_currency: "AUD",
      from_amount: "1000.00",
      to_currency: "USD",
      to_amount: "652.30",
      activity_time_at: "2026-08-20T00:00:00.000Z",
      status: "COMPLETED",
    }]);
    expect(outgoing).toMatchObject({
      brokerRecordId: "cash:act-4:out",
      activityType: "TRANSFER_OUT",
      amount: 1000,
      currency: "AUD",
      sourceGroupId: "webull-fx:cash:act-4",
    });
    expect(incoming).toMatchObject({
      brokerRecordId: "cash:act-4:in",
      activityType: "TRANSFER_IN",
      amount: 652.3,
      currency: "USD",
      sourceGroupId: "webull-fx:cash:act-4",
    });
    expect(incoming.metadata?.fx).toMatchObject({
      sourceCurrency: "AUD",
      destinationCurrency: "USD",
      sourceAmount: "1000",
      destinationAmount: "652.3",
      impliedRate: "0.6523",
      rateSource: "implied_from_webull_activity",
    });
  });

  it("does not book a settlement debit or credit as external funding and preserves the direction of reverse FX", () => {
    const rows = parseWebullCashActivities([
      { activity_id: "s", activity_type: "TRADE_SETTLEMENT", amount: "-200", currency: "USD", date: "2026-12-11" },
      { activity_id: "c", activity_type: "SELL", amount: "220", currency: "USD", date: "2026-12-11" },
      { activity_id: "fx", activity_type: "CURRENCY_EXCHANGE", from_currency: "USD", from_amount: "200",
        to_currency: "AUD", to_amount: "306", date: "2026-12-11" },
    ]);
    expect(rows.map(r => [r.activityType, r.currency, r.amount])).toEqual([
      ["TRANSFER_OUT", "USD", 200], ["TRANSFER_IN", "AUD", 306],
    ]);
    expect(rows[0].metadata?.fx).toMatchObject({ impliedRate: "1.53" });
  });

  it("maps dividends, interest, fees, and withholding tax to their cash semantics", () => {
    expect(parseWebullCashActivities([
      { activity_id: "d-1", activity_type: "DIVIDEND", symbol: "IVV", amount: "12.40", currency: "USD", activity_time_at: "2026-08-22T00:00:00.000Z" },
      { activity_id: "d-2", activity_type: "DIVIDEND_WITHHOLDING_TAX", amount: "-1.86", currency: "USD", activity_time_at: "2026-08-22T00:00:00.000Z" },
      { activity_id: "i-1", activity_type: "INTEREST", amount: "0.55", currency: "USD", activity_time_at: "2026-08-23T00:00:00.000Z" },
      { activity_id: "f-1", activity_type: "PLATFORM_FEE", amount: "-2.00", currency: "USD", activity_time_at: "2026-08-24T00:00:00.000Z" },
    ]).map((activity) => [activity.activityType, activity.symbol, activity.amount])).toEqual([
      ["DIVIDEND", "IVV", 12.4],
      ["TAX", "", 1.86],
      ["INTEREST", "", 0.55],
      ["FEE", "", 2],
    ]);
  });

  it("skips activities that have not settled", () => {
    expect(parseWebullCashActivities([
      { activity_id: "p-1", activity_type: "DEPOSIT", amount: "500", currency: "AUD", activity_time_at: "2026-08-25T00:00:00.000Z", status: "PENDING" },
      { activity_id: "p-2", activity_type: "DEPOSIT", amount: "500", currency: "AUD", activity_time_at: "2026-08-25T00:00:00.000Z", status: "FAILED" },
    ])).toEqual([]);
  });

  it("fetches the cash ledger alongside order history", async () => {
    const { network } = routedNetwork([
      ["/historical-orders/list", () => response({ data: FILLED_ORDER_GROUPS })],
      ["/orders/get", () => response({ data: [{ order_id: "order-1", commission: { actual_commission: "0" } }] })],
      ["cash-activities/list", () => response({
        data: [{ activity_id: "act-1", activity_type: "DEPOSIT", amount: "1000.00", currency: "AUD", activity_time_at: "2026-08-18T00:00:00.000Z" }],
      })],
    ]);
    const report = await fetchWebullReport(network, CREDENTIALS);
    expect(report.audit).toMatchObject({ orders: 1, cashActivities: 1, cashLedgerAvailable: true });
    expect(report.activities.map((activity) => activity.activityType)).toEqual(["BUY", "DEPOSIT"]);
  });

  it("keeps available orders when the account has no cash ledger endpoint", async () => {
    const { network } = routedNetwork([
      ["/historical-orders/list", () => response({ data: FILLED_ORDER_GROUPS })],
      ["/orders/get", () => response({ data: [{ order_id: "order-1", commission: { actual_commission: "0" } }] })],
      ["activities", () => response({ message: "not found" }, 404)],
    ]);
    const report = await fetchWebullReport(network, CREDENTIALS);
    expect(report.activities.map((activity) => activity.activityType)).toEqual(["BUY"]);
    expect(report.audit.cashLedgerAvailable).toBe(false);
    expect(report.audit.warnings.join(" ")).toMatch(/cash/i);
  });

  it("keeps available orders when production returns an empty cash ledger", async () => {
    const { network } = routedNetwork([
      ["/historical-orders/list", () => response({ data: FILLED_ORDER_GROUPS })],
      ["/orders/get", () => response({ data: [{ order_id: "order-1", commission: { actual_commission: "0" } }] })],
      ["cash-activities/list", () => response({ data: [] })],
    ]);

    const report = await fetchWebullReport(network, CREDENTIALS);
    expect(report.activities.map((activity) => activity.activityType)).toEqual(["BUY"]);
    expect(report.audit).toMatchObject({ cashLedgerAvailable: true, cashActivities: 0 });
    expect(report.audit.warnings.join(" ")).toMatch(/empty cash activity ledger/i);
  });

  it("falls back to the legacy SDK cash activity path before giving up", async () => {
    const { network, urls } = routedNetwork([
      ["/historical-orders/list", () => response({ data: [] })],
      ["/trading/activities/cash-activities/list", () => response({ message: "not found" }, 404)],
      ["/openapi/trade/activities/cash", () => response({
        data: [{ activity_id: "act-9", activity_type: "DEPOSIT", amount: "10", currency: "AUD", activity_time_at: "2026-08-18T00:00:00.000Z" }],
      })],
    ]);
    const report = await fetchWebullReport(network, CREDENTIALS);
    expect(report.audit).toMatchObject({ cashActivities: 1, cashLedgerAvailable: true });
    expect(urls.some((url) => url.includes("/openapi/trade/activities/cash"))).toBe(true);
  });

  it("surfaces a real cash ledger failure instead of silently importing nothing", async () => {
    const { network } = routedNetwork([
      ["/historical-orders/list", () => response({ data: [] })],
      ["activities", () => response({ message: "token expired" }, 401)],
    ]);
    await expect(fetchWebullReport(network, CREDENTIALS)).rejects.toThrow(/cash activity/i);
  });
});

describe("Webull cash window", () => {
  it("retrieves an FX pair on a short second page using Webull's pagination key", async () => {
    const { network, urls } = routedNetwork([
      ["/historical-orders/list", () => response({ data: [] })],
      ["cash-activities/list", (url) => url.includes("pagination_key=")
        ? response({ data: [{ activity_id: "converted", date: "2026-11-23", activity_type: "CURRENCY_EXCHANGE",
          from_amount: "76", from_currency: "AUD", to_amount: "50.004", to_currency: "USD" }], pagination_key: "" })
        : response({ data: [], pagination_key: "next/page+" })],
    ]);
    const report = await fetchWebullReport(network, CREDENTIALS);
    expect(report.activities.map(r => [r.currency, r.amount])).toEqual([["AUD", 76], ["USD", 50.004]]);
    const page = new URL(urls.find(u => u.includes("pagination_key="))!);
    expect(page.searchParams.get("pagination_key")).toBe("next/page+");
    expect(page.searchParams.has("last_activity_id")).toBe(false);
    expect(page.searchParams.has("page_size")).toBe(false);
  });

  it("rejects an incomplete cash ledger when a cursor repeats", async () => {
    const { network } = routedNetwork([
      ["/historical-orders/list", () => response({ data: [] })],
      ["cash-activities/list", () => response({ data: [], pagination_key: "repeat" })],
    ]);
    await expect(fetchWebullReport(network, CREDENTIALS)).rejects.toThrow(/pagination/i);
  });

  it("retries with an epoch timestamp when Webull rejects the ISO start_time", async () => {
    const startTimes: string[] = [];
    const network: WebullNetwork = {
      request: async (request) => {
        if (request.url.includes("/historical-orders/list")) return response({ data: [] });
        const startTime = new URL(request.url).searchParams.get("start_time") ?? "";
        startTimes.push(startTime);
        if (startTime.includes("T")) return response({ message: "invalid start_time" }, 400);
        return response({ data: [{ activity_id: "act-1", activity_type: "DEPOSIT", amount: "10", currency: "AUD", activity_time_at: "2026-08-18T00:00:00.000Z" }] });
      },
    };
    const report = await fetchWebullReport(network, CREDENTIALS);
    expect(report.audit).toMatchObject({ cashActivities: 1, cashLedgerAvailable: true });
    expect(startTimes).toHaveLength(2);
    expect(Number(startTimes[1])).toBeGreaterThan(0);
  });
});

// Request signing awaits WebCrypto, which settles outside the microtask queue,
// so the clock is advanced in small steps with a real event-loop turn between
// them instead of in one jump that would run before the next timer exists.
async function settleWithFakeClock<T>(pending: Promise<T>): Promise<T> {
  let settled = false;
  pending.then(() => { settled = true; }, () => { settled = true; });
  while (!settled) {
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(50);
  }
  return pending;
}

function filledOrderGroup(index: number) {
  return {
    client_order_id: `group-${index}`,
    orders: [{
      order_id: `order-${index}`,
      client_order_id: `group-${index}`,
      symbol: "IVV",
      market: "AU",
      side: "BUY",
      status: "FILLED",
      filled_quantity: "1",
      filled_price: "71.33",
      filled_time_at: "2026-08-21T00:00:00.000Z",
    }],
  };
}

function orderDetailFor(url: string): NetworkResponse {
  const clientOrderId = new URL(url).searchParams.get("client_order_id") ?? "";
  return response({ data: [{ order_id: clientOrderId.replace("group", "order"), commission: { actual_commission: "1.50" } }] });
}

describe("Webull rate limits", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("follows a short page with a pagination key and keeps the legacy date query available", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const calls: URLSearchParams[] = [];
    const network: WebullNetwork = { request: async ({ url }) => {
      if (url.includes("/orders/get")) return orderDetailFor(url);
      if (!url.includes("/historical-orders/")) return response({ data: [] });
      calls.push(new URL(url).searchParams);
      if (calls.length === 1) return response({ message: "invalid start_time" }, 400);
      if (calls.length === 2) return response({ data: [filledOrderGroup(1)], pagination_key: "next+=" });
      return response({ data: [filledOrderGroup(2)] });
    }};
    const report = await settleWithFakeClock(fetchWebullReport(network, CREDENTIALS));
    expect(calls[0].has("start_time")).toBe(true);
    expect(calls[1].has("start_date")).toBe(true);
    expect(calls[2].get("pagination_key")).toBe("next+=");
    expect(report.activities.map(r => r.brokerRecordId)).toEqual(["order-1", "order-2"]);
  });

  it("spaces order detail requests to Webull's production limit of 2 per 2 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const detailTimes: number[] = [];
    const network: WebullNetwork = {
      request: async (request) => {
        if (request.url.includes("/historical-orders/list")) {
          return response({ data: [filledOrderGroup(1), filledOrderGroup(2), filledOrderGroup(3)] });
        }
        if (request.url.includes("/orders/get")) {
          detailTimes.push(Date.now());
          return orderDetailFor(request.url);
        }
        return response({ data: [] });
      },
    };

    const report = await settleWithFakeClock(fetchWebullReport(network, CREDENTIALS));
    expect(report.audit.orders).toBe(3);
    expect(detailTimes).toHaveLength(3);
    for (let index = 1; index < detailTimes.length; index += 1) {
      expect(detailTimes[index] - detailTimes[index - 1]).toBeGreaterThanOrEqual(1000);
    }
  });

  it("waits and retries an order detail request that Webull rate-limits", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const detailTimes: number[] = [];
    const network: WebullNetwork = {
      request: async (request) => {
        if (request.url.includes("/historical-orders/list")) return response({ data: [filledOrderGroup(1)] });
        if (request.url.includes("/orders/get")) {
          detailTimes.push(Date.now());
          return detailTimes.length === 1 ? response({ message: "to many requests" }, 429) : orderDetailFor(request.url);
        }
        return response({ data: [] });
      },
    };

    const report = await settleWithFakeClock(fetchWebullReport(network, CREDENTIALS));
    expect(report.activities[0]).toMatchObject({ activityType: "BUY", fee: 1.5 });
    expect(detailTimes).toHaveLength(2);
    expect(detailTimes[1] - detailTimes[0]).toBeGreaterThanOrEqual(2000);
  });

  it("treats a 'to many requests' body as rate limiting even without a 429 status", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let detailCalls = 0;
    const network: WebullNetwork = {
      request: async (request) => {
        if (request.url.includes("/historical-orders/list")) return response({ data: [filledOrderGroup(1)] });
        if (request.url.includes("/orders/get")) {
          detailCalls += 1;
          return detailCalls === 1 ? response({ message: "to many requests" }, 417) : orderDetailFor(request.url);
        }
        return response({ data: [] });
      },
    };

    const report = await settleWithFakeClock(fetchWebullReport(network, CREDENTIALS));
    expect(report.audit.orders).toBe(1);
    expect(detailCalls).toBe(2);
  });

  it("reports a persistent rate limit as a wait-and-retry problem instead of a failed order", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let detailCalls = 0;
    const network: WebullNetwork = {
      request: async (request) => {
        if (request.url.includes("/historical-orders/list")) return response({ data: [filledOrderGroup(1)] });
        detailCalls += 1;
        return response({ message: "to many requests" }, 429);
      },
    };

    await expect(settleWithFakeClock(fetchWebullReport(network, CREDENTIALS))).rejects.toThrow(/rate-limit.*wait a minute/i);
    expect(detailCalls).toBeGreaterThan(1);
  });
});
