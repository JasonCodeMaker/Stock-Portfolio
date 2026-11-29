const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { createBook, createAccount } = require("../out/ledger.cjs");
const { lookupSecurity, dailyPriceRange } = require("../out/securityLookup.cjs");
const { refreshCloses } = require("../out/reviewMarket.cjs");
const { addManual, recordHolding } = require("../out/services.cjs");

const key = Buffer.from("raw:" + require("node:crypto").randomBytes(32).toString("hex"));

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp-sec-lookup-"));
  const book = path.join(dir, "portfolio.sqlite");
  const db = createBook(book, key);
  t.after(() => {
    if (db.open) db.close();
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
  });
  return { db };
}

function jsonResponse(body, status = 200) {
  return { status, body: JSON.stringify(body) };
}

test("lookupSecurity returns empty on blank query without network calls", async (t) => {
  const { db } = fixture(t);
  let called = false;
  const res = await lookupSecurity(db, "   ", async () => {
    called = true;
    return jsonResponse({});
  });
  assert.deepEqual(res, { candidates: [], error: null });
  assert.equal(called, false);
});

test("lookupSecurity queries local sp_assets (exact match first) and deduplicates with remote", async (t) => {
  const { db } = fixture(t);
  db.prepare(
    "INSERT INTO sp_assets(id,symbol,name,currency,mic,kind) VALUES(?,?,?,?,?,?)",
  ).run("asset-aapl-x", "AAPLX", "Apple Extended", "USD", "XNAS", "EQUITY");
  db.prepare(
    "INSERT INTO sp_assets(id,symbol,name,currency,mic,kind) VALUES(?,?,?,?,?,?)",
  ).run("asset-aapl", "AAPL", "Apple Inc.", "USD", "XNAS", "EQUITY");
  db.prepare(
    "INSERT INTO sp_assets(id,symbol,name,currency,mic,kind) VALUES(?,?,?,?,?,?)",
  ).run("asset-cash", "AAPL_CASH", "Apple Cash", "USD", "XNAS", "CASH");

  const urls = [];
  const request = async ({ url }) => {
    urls.push(url);
    if (url.includes("/AAPL?")) {
      return jsonResponse({
        chart: {
          result: [
            {
              meta: {
                symbol: "AAPL",
                exchangeName: "NMS",
                instrumentType: "EQUITY",
                currency: "USD",
                longName: "Apple Inc.",
              },
            },
          ],
        },
      });
    }
    if (url.includes("/AAPL.AX?")) {
      return jsonResponse({ chart: { result: null } }, 404);
    }
    throw new Error("unexpected url " + url);
  };

  const res = await lookupSecurity(db, "aapl", request);
  assert.equal(res.error, null);
  assert.equal(urls.length, 2);
  assert.equal(res.candidates.length, 2);
  assert.equal(res.candidates[0].symbol, "AAPL");
  assert.equal(res.candidates[0].source, "local");
  assert.equal(res.candidates[0].assetId, "asset-aapl");
  assert.equal(res.candidates[1].symbol, "AAPLX");
  assert.equal(res.candidates[1].source, "local");
});

test("lookupSecurity handles .AX probe with null currency (PMGOLD.AX)", async (t) => {
  const { db } = fixture(t);
  const urls = [];
  const request = async ({ url }) => {
    urls.push(url);
    return jsonResponse({
      chart: {
        result: [
          {
            meta: {
              symbol: "PMGOLD.AX",
              exchangeName: "ASX",
              instrumentType: "ETF",
              currency: null,
              shortName: "PERTH MINT GOLD",
            },
          },
        ],
      },
    });
  };

  const res = await lookupSecurity(db, "pmgold.ax", request);
  assert.equal(res.error, null);
  assert.equal(urls.length, 1);
  assert.match(urls[0], /PMGOLD\.AX\?range=5d&interval=1d/);
  assert.deepEqual(res.candidates, [
    {
      assetId: null,
      symbol: "PMGOLD",
      yahooSymbol: "PMGOLD.AX",
      name: "PERTH MINT GOLD",
      currency: "AUD",
      mic: "XASX",
      market: "ASX",
      kind: "ETF",
      source: "remote",
    },
  ]);
});

test("lookupSecurity falls back to search when chart probes miss and filters unsupported quotes", async (t) => {
  const { db } = fixture(t);
  const request = async ({ url }) => {
    if (url.includes("/v8/finance/chart/")) {
      return jsonResponse({}, 404);
    }
    if (url.includes("/v1/finance/search?")) {
      return jsonResponse({
        quotes: [
          {
            symbol: "BHP.AX",
            exchange: "ASX",
            quoteType: "EQUITY",
            shortname: "BHP Group",
          },
          {
            symbol: "NVDA",
            exchange: "NMS",
            quoteType: "EQUITY",
            longname: "NVIDIA Corporation",
            currency: "USD",
          },
          {
            symbol: "BTC-USD",
            exchange: "CCC",
            quoteType: "CRYPTOCURRENCY",
            shortname: "Bitcoin",
          },
          {
            symbol: "SAP.DE",
            exchange: "GER",
            quoteType: "EQUITY",
            shortname: "SAP SE",
          },
        ],
      });
    }
    throw new Error("unexpected url " + url);
  };

  const res = await lookupSecurity(db, "nvidia", request);
  assert.equal(res.error, null);
  assert.equal(res.candidates.length, 2);
  assert.deepEqual(res.candidates[0], {
    assetId: null,
    symbol: "BHP",
    yahooSymbol: "BHP.AX",
    name: "BHP Group",
    currency: "AUD",
    mic: "XASX",
    market: "ASX",
    kind: "EQUITY",
    source: "remote",
  });
  assert.deepEqual(res.candidates[1], {
    assetId: null,
    symbol: "NVDA",
    yahooSymbol: "NVDA",
    name: "NVIDIA Corporation",
    currency: "USD",
    mic: "XNAS",
    market: "US",
    kind: "EQUITY",
    source: "remote",
  });
});

test("lookupSecurity reports offline error while still returning local candidates", async (t) => {
  const { db } = fixture(t);
  db.prepare(
    "INSERT INTO sp_assets(id,symbol,name,currency,mic,kind) VALUES(?,?,?,?,?,?)",
  ).run("asset-cba", "CBA", "Commonwealth Bank", "AUD", "XASX", "EQUITY");

  const res = await lookupSecurity(db, "CBA", async () => {
    throw new Error("ENOTFOUND");
  });
  assert.equal(res.error, "offline");
  assert.equal(res.candidates.length, 1);
  assert.equal(res.candidates[0].symbol, "CBA");
  assert.equal(res.candidates[0].source, "local");
});

test("dailyPriceRange handles unsupported, non-trading-day, split adjustment, missing-ohlc, and offline", async (t) => {
  const unsupported = await dailyPriceRange(
    { symbol: "SAP", mic: "XETR", currency: "EUR", kind: "EQUITY" },
    "2026-10-15",
    async () => jsonResponse({}),
  );
  assert.deepEqual(unsupported, { status: "unsupported", date: "2026-10-15" });

  // 2026-10-17 is Saturday
  const weekend = await dailyPriceRange(
    { symbol: "AAPL", mic: "XNAS", currency: "USD", kind: "EQUITY" },
    "2026-10-17",
    async () => jsonResponse({}),
  );
  assert.deepEqual(weekend, { status: "non-trading-day", date: "2026-10-17" });

  const tradeDate = "2026-10-15";
  const tradeTs = Date.parse("2026-10-15T14:30:00Z") / 1000;
  const splitTs = Date.parse("2026-10-20T14:30:00Z") / 1000;

  const splitAdjusted = await dailyPriceRange(
    { symbol: "NVDA", mic: "XNAS", currency: "USD", kind: "EQUITY" },
    tradeDate,
    async () =>
      jsonResponse({
        chart: {
          result: [
            {
              meta: {
                symbol: "NVDA",
                exchangeName: "NMS",
                instrumentType: "EQUITY",
                currency: "USD",
                exchangeTimezoneName: "America/New_York",
              },
              timestamp: [tradeTs],
              indicators: {
                quote: [{ open: [100], high: [110], low: [95], close: [105] }],
              },
              events: {
                splits: {
                  [splitTs]: { date: splitTs, numerator: 10, denominator: 1 },
                },
              },
            },
          ],
        },
      }),
    { now: Date.parse("2026-10-25T00:00:00Z") },
  );
  assert.deepEqual(splitAdjusted, {
    status: "ok",
    date: "2026-10-15",
    low: 950,
    high: 1100,
    open: 1000,
    close: 1050,
    currency: "USD",
    splitAdjusted: true,
    splitFactor: 10,
  });

  const missingOhlc = await dailyPriceRange(
    { symbol: "NVDA", mic: "XNAS", currency: "USD", kind: "EQUITY" },
    tradeDate,
    async () =>
      jsonResponse({
        chart: {
          result: [
            {
              meta: {
                symbol: "NVDA",
                exchangeName: "NMS",
                instrumentType: "EQUITY",
                currency: "USD",
                exchangeTimezoneName: "America/New_York",
              },
              timestamp: [tradeTs],
              indicators: {
                quote: [{ open: [100], high: [null], low: [95], close: [105] }],
              },
            },
          ],
        },
      }),
  );
  assert.deepEqual(missingOhlc, {
    status: "unavailable",
    date: "2026-10-15",
    reason: "missing-ohlc",
  });

  const offline = await dailyPriceRange(
    { symbol: "NVDA", mic: "XNAS", currency: "USD", kind: "EQUITY" },
    tradeDate,
    async () => {
      throw new Error("network down");
    },
  );
  assert.deepEqual(offline, {
    status: "unavailable",
    date: "2026-10-15",
    reason: "offline",
  });
});

test("refreshCloses accepts ASX listings like PMGOLD.AX when meta.currency is null", async (t) => {
  const { db } = fixture(t);
  db.prepare(
    "INSERT INTO sp_assets(id,symbol,name,currency,mic,kind) VALUES(?,?,?,?,?,?)",
  ).run("asx-pmgold", "PMGOLD", "Perth Mint Gold", "AUD", "XASX", "ETF");

  const barTs = Date.parse("2026-10-15T00:00:00Z") / 1000;
  const results = await refreshCloses(
    db,
    [{ id: "asx-pmgold", symbol: "PMGOLD", currency: "AUD", mic: "XASX", kind: "ETF" }],
    { from: "2026-10-15", to: "2026-10-15", now: Date.parse("2026-10-16T10:00:00Z") },
    async () =>
      jsonResponse({
        chart: {
          result: [
            {
              meta: {
                symbol: "PMGOLD.AX",
                currency: null,
                instrumentType: "ETF",
                exchangeName: "ASX",
                dataGranularity: "1d",
                exchangeTimezoneName: "Australia/Sydney",
                currentTradingPeriod: { regular: { end: barTs + 21600 } },
              },
              timestamp: [barTs],
              indicators: { quote: [{ close: [38.45] }] },
            },
          ],
        },
      }),
  );

  assert.equal(results.length, 1);
  assert.equal(results[0].error, undefined);
  assert.equal(results[0].added, 1);
});

test("addManual and recordHolding generate references when omitted", (t) => {
  const { db } = fixture(t);
  const accId = createAccount(db, "Main", "AUD");

  const id1 = addManual(db, {
    account: accId,
    date: "2026-10-15",
    type: "DEPOSIT",
    currency: "AUD",
    amount: "1000",
  });
  const id2 = addManual(db, {
    account: accId,
    date: "2026-10-15",
    type: "DEPOSIT",
    currency: "AUD",
    amount: "500",
  });
  assert.notEqual(id1, id2);

  const assetId = recordHolding(db, {
    account: accId,
    date: "2026-10-15",
    symbol: "AAPL",
    mic: "XNAS",
    currency: "USD",
    kind: "EQUITY",
    quantity: "5",
    localCost: "1000",
  });
  assert.ok(assetId);
  const ev = db.prepare("SELECT reference FROM sp_holding_evidence WHERE account=? AND asset=?").get(accId, assetId);
  assert.match(ev.reference, /^manual-holding:/);
});
